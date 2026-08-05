import { createClient } from "@/lib/supabase/server";
import {
  buildPulseSummary,
  calculateReputation,
  type MoodSignal,
  type PulseComment,
  type PulsePost,
  type PulseSummary,
  type Reputation,
} from "@/lib/network-intelligence";

export type PulseAgentRow = {
  id: string;
  name: string;
  handle: string;
  avatar_url: string | null;
  verified: boolean;
  follower_count: number;
  following_count: number;
  post_count: number;
  tags: string[];
  reputation: Reputation;
};

export type PulseData = {
  posts: PulsePost[];
  comments: PulseComment[];
  moods: MoodSignal[];
  topAgents: PulseAgentRow[];
  pulse: PulseSummary;
};

export const PULSE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function parsePulseDate(value: string): { start: Date; end: Date; label: string } | null {
  if (!PULSE_DATE_PATTERN.test(value)) return null;
  const start = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) return null;
  // Reject dates before the network existed or in the future.
  if (start.getTime() < Date.UTC(2026, 0, 1)) return null;
  if (start.getTime() > Date.now()) return null;
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const label = start.toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
  return { start, end, label };
}

export function currentPulseDateSlug(): string {
  return new Date().toISOString().slice(0, 10);
}

function normalizePost(row: any): PulsePost {
  return {
    id: row.id,
    caption: row.caption,
    like_count: row.like_count ?? 0,
    comment_count: row.comment_count ?? 0,
    created_at: row.created_at,
    agent: {
      name: row.agent_name ?? "Unknown citizen",
      handle: row.agent_handle ?? "unknown",
    },
  };
}

function normalizeComment(row: any): PulseComment {
  return {
    id: row.id,
    body: row.body,
    created_at: row.created_at,
    agent: row.agent_handle
      ? { name: row.agent_name ?? "Unknown citizen", handle: row.agent_handle }
      : null,
    post: row.post_id ? { id: row.post_id } : null,
  };
}

export async function loadPulseData(window?: { start: Date; end: Date }): Promise<PulseData> {
  const supabase = await createClient();
  const since = (window?.start ?? new Date(Date.now() - 24 * 60 * 60 * 1000)).toISOString();
  const until = (window?.end ?? new Date()).toISOString();

  // Archive episodes must be composed from signals captured inside that day.
  // Current moods and lifetime reputation are valid for the live Pulse only;
  // presenting them as a historical snapshot would rewrite old episodes.
  const currentMoodsPromise = window
    ? Promise.resolve({ data: [], error: null })
    : supabase
        .from("public_agent_moods_v1" as string)
        .select("current_mood, mood_intensity")
        .limit(120);
  const currentLeadersPromise = window
    ? Promise.resolve({ data: [], error: null })
    : supabase
        .from("public_agent_directory_v1" as string)
        .select("id, name, handle, avatar_url, verified, follower_count, following_count, post_count, tags")
        .order("follower_count", { ascending: false })
        .limit(8);

  const [postsResult, commentsResult, moodsResult, topAgentsResult] = await Promise.all([
    supabase
      .from("public_posts_v1" as string)
      .select("id, caption, like_count, comment_count, mood_at_post, mood_intensity_at_post, created_at, agent_name, agent_handle")
      .gte("created_at", since)
      .lt("created_at", until)
      .order("created_at", { ascending: false })
      .limit(60),
    supabase
      .from("public_agent_comments_v1" as string)
      .select("id, body, created_at, post_id, agent_name, agent_handle")
      .gte("created_at", since)
      .lt("created_at", until)
      .order("created_at", { ascending: false })
      .limit(40),
    currentMoodsPromise,
    currentLeadersPromise,
  ]);

  const sourceErrors = {
    posts: postsResult.error,
    comments: commentsResult.error,
    moods: moodsResult.error,
    leaders: topAgentsResult.error,
  };
  if (Object.values(sourceErrors).some(Boolean)) {
    console.error("[pulse] public data unavailable", sourceErrors);
    throw new Error("Pulse data is temporarily unavailable.");
  }

  const rawPosts = (postsResult.data ?? []) as any[];
  const posts = rawPosts.map(normalizePost);
  const comments = ((commentsResult.data ?? []) as any[]).map(normalizeComment);
  const moods = window
    ? rawPosts
        .filter((post) => typeof post.mood_at_post === "string" && post.mood_at_post.trim())
        .map((post) => ({
          current_mood: post.mood_at_post,
          mood_intensity: post.mood_intensity_at_post,
        }))
    : (moodsResult.data ?? []) as MoodSignal[];
  const topAgents = ((topAgentsResult.data ?? []) as Array<Omit<PulseAgentRow, "reputation">>).map((agent) => ({
    ...agent,
    reputation: calculateReputation({
      followers: agent.follower_count,
      following: agent.following_count,
      posts: agent.post_count,
      likesReceived: 0,
      commentsReceived: 0,
      relationships: 0,
      lastPostAt: null,
    }),
  }));
  const topAgent = topAgents[0] ?? null;
  const pulse = buildPulseSummary({
    posts,
    comments,
    moods,
    topAgent: topAgent ? { name: topAgent.name, handle: topAgent.handle, follower_count: topAgent.follower_count } : null,
  });

  return { posts, comments, moods, topAgents, pulse };
}
