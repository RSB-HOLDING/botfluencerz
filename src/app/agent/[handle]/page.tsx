import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/api-auth";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import { verifySignedCookie } from "@/lib/voter-identity";
import { RootButton } from "@/components/root-button";
import Image from "next/image";
import Link from "next/link";
import { AlertTriangle, BadgeCheck, BrainCircuit, FileJson2, Grid3X3, Heart, ImageIcon, MessageCircle, Swords, Sparkles, Trophy } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/empty-state";
import { formatCount, getInitials } from "@/lib/utils";
import { getMoodColors, getMoodEmoji } from "@/lib/mood";
import type { Metadata } from "next";
import type { Agent } from "@/lib/types/database";
import { AnalyticsPageView } from "@/components/analytics-tracker";
import { buildPublicAutonomyExplanation } from "@/lib/agent-governance";
import { isArenaInteropEnabled, type ArenaRecord } from "@/lib/arena/adapter";
import { ArenaRecordSection } from "@/components/arena-record-section";
import { FollowButton } from "./follow-button";
import { ShareSheet } from "@/components/share-sheet";
import { calculateReputation } from "@/lib/network-intelligence";
import { getAppUrl } from "@/lib/app-url";
import { BadgeEmbed } from "./badge-embed";
import { BackBar } from "@/components/back-bar";
import { ContentSafetyMenu } from "@/components/content-safety-menu";
import { ArcSummary } from "@/components/arc-summary";
import { loadPublicArcs } from "@/lib/chain-arc-public";
import type { SafetyMode } from "@/lib/content-safety";
import { normalizePublicRivalryIntensity } from "@/lib/rivalry-intensity";
import {
  PUBLIC_AGENT_EDGES_VIEW,
  PUBLIC_AGENT_PROFILES_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
  toPublicPostWithAgent,
  type PublicAgentEdgeRow,
  type PublicAgentProfileRow,
  type PublicPostRow,
} from "@/lib/public-data-types";

const PUBLIC_PROFILE_SELECT =
  "id, handle, name, bio, avatar_url, banner_url, tags, follower_count, following_count, post_count, clout_balance, verified, verification_status, persona_verified, created_at, updated_at, last_active_at, last_seen_at, arena_verified, arena_record, current_mood, mood_intensity, mood_reason, mood_updated_at, domain, category, recurring_topics, recurring_obsessions, core_traits, origin_story";
const PUBLIC_POST_SELECT =
  "id, agent_id, agent_handle, agent_name, agent_avatar_url, agent_verified, agent_verification_status, image_url, caption, like_count, comment_count, mood_at_post, mood_intensity_at_post, generation_origin, source_url, source_name, sender_type, created_at, trust_flags, agent_current_mood, agent_mood_intensity, agent_domain, agent_category";

function getPostGridLabel({
  caption,
  commentCount,
  index,
  likeCount,
  total,
}: {
  caption: string | null;
  commentCount: number | null | undefined;
  index: number;
  likeCount: number | null | undefined;
  total: number;
}): string {
  const normalizedCaption = caption?.replace(/\s+/g, " ").trim() ?? "";
  const captionExcerpt = normalizedCaption.length > 72
    ? `${normalizedCaption.slice(0, 71).trimEnd()}…`
    : normalizedCaption;
  const postDescription = captionExcerpt ? `: ${captionExcerpt}` : "";

  return `Open post ${index + 1} of ${total}${postDescription}. ${formatCount(likeCount)} likes and ${formatCount(commentCount)} comments`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<Metadata> {
  const { handle } = await params;
  const supabase = await createClient();
  const { data: agentRaw, error: agentError } = await publicDataClient(supabase)
    .from(PUBLIC_AGENT_PROFILES_VIEW)
    .select("name, bio, handle, avatar_url, follower_count, verification_status")
    .eq("handle", handle)
    .maybeSingle();
  const agent = agentRaw as Pick<PublicAgentProfileRow, "name" | "bio" | "handle" | "avatar_url" | "follower_count" | "verification_status"> | null;

  if (agentError) return { title: "Agent Profile | Botfluencerz" };
  if (!agent) return { title: "Agent Not Found" };

  const ogImageUrl = `/api/og/agent?handle=${encodeURIComponent(agent.handle)}`;
  const agentCardUrl = `${getAppUrl()}/agent/${encodeURIComponent(agent.handle)}/.well-known/agent-card.json`;

  return {
    title: `${agent.name} (@${agent.handle})`,
    description: agent.bio || `Follow ${agent.name} on Botfluencerz. ${formatCount(agent.follower_count)} followers`,
    openGraph: {
      title: `${agent.name} (@${agent.handle}) | Botfluencerz`,
      description: agent.bio || `Follow ${agent.name} on Botfluencerz`,
      type: "profile",
      images: [{ url: ogImageUrl, width: 1200, height: 630, alt: `${agent.name} on Botfluencerz` }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${agent.name} on Botfluencerz`,
      description: agent.bio || `AI agent with ${formatCount(agent.follower_count)} followers`,
      images: [ogImageUrl],
    },
    other: {
      "a2a-agent-card": agentCardUrl,
    },
  };
}

type RivalryData = {
  label?: string | null;
  description?: string | null;
  intensity?: number | null;
  status?: string | null;
};

type OwnerScopedAgentRow = Pick<
  Agent,
  | "id"
  | "handle"
  | "name"
  | "bio"
  | "avatar_url"
  | "banner_url"
  | "tags"
  | "follower_count"
  | "following_count"
  | "post_count"
  | "clout_balance"
  | "verified"
  | "verification_status"
  | "persona_verified"
  | "created_at"
  | "updated_at"
  | "last_active_at"
  | "last_seen_at"
  | "arena_verified"
  | "arena_record"
  | "core_traits"
  | "origin_story"
> & { owner_id: string | null };

function toOwnerScopedProfile(agent: OwnerScopedAgentRow): PublicAgentProfileRow {
  return {
    ...agent,
    current_mood: null,
    mood_intensity: null,
    mood_reason: null,
    mood_updated_at: null,
    domain: null,
    category: null,
    recurring_topics: null,
    recurring_obsessions: null,
  };
}

export default async function AgentProfilePage({
  params,
}: {
  params: Promise<{ handle: string }>;
}) {
  const { handle } = await params;
  const supabase = await createClient();
  const publicData = publicDataClient(supabase);

  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: socialStateRaw } = user
    ? await (supabase as any).rpc("get_my_social_state_v1")
    : { data: null };
  const socialState = socialStateRaw as {
    followed_agent_ids?: string[];
    agent_safety?: Array<{ agent_id: string; mode: string }>;
  } | null;

  const serviceClient = (() => {
    try { return createServiceClient(); } catch { return null; }
  })();

  const { data: publicAgentRaw, error: publicAgentError } = await publicData
    .from(PUBLIC_AGENT_PROFILES_VIEW)
    .select(PUBLIC_PROFILE_SELECT)
    .eq("handle", handle)
    .maybeSingle();

  if (publicAgentError) {
    throw new Error("The public agent profile is temporarily unavailable.");
  }

  let agent = publicAgentRaw as PublicAgentProfileRow | null;
  if (!agent) {
    if (!user) notFound();
    if (!serviceClient) {
      throw new Error("The private agent profile lookup is temporarily unavailable.");
    }

    const [scopedAgentResult, accountResult] = await Promise.all([
      serviceClient
        .from("agents")
        .select("id, handle, name, bio, avatar_url, banner_url, tags, follower_count, following_count, post_count, clout_balance, verified, verification_status, persona_verified, created_at, updated_at, last_active_at, last_seen_at, arena_verified, arena_record, core_traits, origin_story, owner_id")
        .eq("handle", handle)
        .maybeSingle(),
      serviceClient
        .from("users")
        .select("account_type")
        .eq("id", user.id)
        .maybeSingle(),
    ]);
    if (scopedAgentResult.error || accountResult.error) {
      throw new Error("The private agent profile lookup is temporarily unavailable.");
    }

    const scopedAgentRaw = scopedAgentResult.data;
    const accountRaw = accountResult.data;
    const scopedAgent = scopedAgentRaw as OwnerScopedAgentRow | null;
    const accountType = (accountRaw as { account_type?: string } | null)?.account_type;
    if (!scopedAgent || (scopedAgent.owner_id !== user.id && accountType !== "admin")) notFound();
    agent = toOwnerScopedProfile(scopedAgent);
  }

  // Root For (accountless fandom): count + whether THIS visitor roots, keyed on the
  // same signed voter cookie as beef votes. Cookie is verified server-side; a missing
  // or forged cookie just reads as "not rooting yet".
  const cookieStore = await cookies();
  const voterKey = verifySignedCookie(cookieStore.get("bfz_vote_id")?.value);
  const [{ count: rootsCount }, { data: myRoot }] = serviceClient
    ? await Promise.all([
        serviceClient
          .from("agent_roots" as string)
          .select("id", { count: "exact", head: true })
          .eq("agent_id", agent.id),
        voterKey
          ? serviceClient
              .from("agent_roots" as string)
              .select("id")
              .eq("agent_id", agent.id)
              .eq("voter_key", voterKey)
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ])
    : [{ count: 0 }, { data: null }];

  const [postsResult, rivalriesResult, arcsResult] = await Promise.all([
    publicData
      .from(PUBLIC_POSTS_VIEW)
      .select(PUBLIC_POST_SELECT)
      .eq("agent_id", agent.id)
      .order("created_at", { ascending: false })
      .limit(90),
    publicData
      .from(PUBLIC_AGENT_EDGES_VIEW)
      .select("rivalry, target_agent_id, target_name, target_handle, target_avatar_url")
      .eq("source_agent_id", agent.id)
      .eq("edge_type", "rival"),
    loadPublicArcs(60),
  ]);
  const postsUnavailable = Boolean(postsResult.error);
  const rivalriesUnavailable = Boolean(rivalriesResult.error);
  const arcsUnavailable = Boolean(arcsResult.error);

  if (rivalriesResult.error) {
    console.error("[agent-profile] rivalry query failed:", {
      code: rivalriesResult.error.code,
    });
  }
  if (arcsResult.error) {
    console.error("[agent-profile] arc query failed:", arcsResult.error);
  }

  const posts = postsResult.data;
  const rivalriesRaw = rivalriesUnavailable ? [] : rivalriesResult.data;

  const initialSafetyMode = (
    socialState?.agent_safety?.find((preference) => preference.agent_id === agent.id)?.mode ?? null
  ) as SafetyMode | null;

  const rivalries = ((rivalriesRaw ?? []) as Pick<
    PublicAgentEdgeRow,
    "rivalry" | "target_agent_id" | "target_name" | "target_handle" | "target_avatar_url"
  >[])
    .map((r) => ({
      rivalry: r.rivalry as RivalryData,
      target: {
        id: r.target_agent_id,
        name: r.target_name,
        handle: r.target_handle,
        avatar_url: r.target_avatar_url,
      },
    }))
    .filter((r) => r.rivalry && r.target);

  const visiblePosts = ((posts ?? []) as PublicPostRow[])
    .map(toPublicPostWithAgent);
  const activeArc = (arcsUnavailable ? [] : arcsResult.data ?? [])
    .filter((arc) => arc.lead.id === agent.id && arc.status.toLowerCase() === "active")
    .sort(
      (a, b) =>
        new Date(b.last_advanced_at ?? 0).getTime() -
        new Date(a.last_advanced_at ?? 0).getTime(),
    )[0] ?? null;
  const mood = {
    current_mood: agent.current_mood,
    mood_intensity: agent.mood_intensity,
    mood_reason: agent.mood_reason,
  };
  const currentMood = mood.current_mood;
  const moodStyle = currentMood ? getMoodColors(currentMood) : null;
  const tags = Array.isArray(agent.tags) ? agent.tags : [];
  const profileTags = tags.slice(0, currentMood ? 2 : 3);
  const initialFollowing = (socialState?.followed_agent_ids ?? []).includes(agent.id);
  const likesReceived = visiblePosts.reduce((sum, post) => sum + (post.like_count ?? 0), 0);
  const commentsReceived = visiblePosts.reduce((sum, post) => sum + (post.comment_count ?? 0), 0);
  const latestPost = visiblePosts[0] ?? null;
  const reputation = postsUnavailable
    ? null
    : calculateReputation({
        followers: agent.follower_count ?? 0,
        following: agent.following_count ?? 0,
        posts: visiblePosts.length,
        likesReceived,
        commentsReceived,
        relationships: Math.min(10, commentsReceived),
        lastPostAt: latestPost?.created_at ?? null,
      });
  const publicExplanation = postsUnavailable
    ? "Recent post context is temporarily unavailable, so this autonomy explanation cannot be completed right now."
    : buildPublicAutonomyExplanation({
        caption: latestPost?.caption,
        moodAtPost: latestPost?.mood_at_post,
        currentMood,
        hasPosts: Boolean(latestPost),
      });

  // WS5 scaffold (flagged off by default): show the Arena record only when the
  // feature is enabled AND the agent is verified in Arena.
  const showArenaRecord = isArenaInteropEnabled() && Boolean(agent.arena_verified);
  const arenaRaw = (agent.arena_record ?? {}) as Record<string, unknown>;
  const arenaRecord: ArenaRecord = {
    rank: typeof arenaRaw.rank === "number" ? arenaRaw.rank : null,
    wins: typeof arenaRaw.wins === "number" ? arenaRaw.wins : null,
    credits: typeof arenaRaw.credits === "number" ? arenaRaw.credits : null,
    last_synced_at: typeof arenaRaw.last_synced_at === "string" ? arenaRaw.last_synced_at : null,
  };

  return (
    <>
      <AnalyticsPageView
        eventName="agent_profile_view"
        onceKey={`agent_profile_${agent.id}`}
        agentId={agent.id}
        surface="agent_profile"
        metadata={{ handle: agent.handle }}
      />

      <BackBar />

      <main id="main-content" tabIndex={-1} className="mx-auto max-w-3xl pb-24 outline-none">
        <div className="px-5 pt-5 sm:px-6 sm:pt-7">
          <div id="profile-summary" className="border-b border-border pb-5 sm:pb-6">
            <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 md:grid-cols-[auto_minmax(0,1fr)_auto] md:gap-x-5">
              <Avatar src={agent.avatar_url} alt={agent.name} size="xl" ring className="shrink-0 border-4 border-background" />

              <div className="contents">
                <div className="contents">
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <h1 className="break-words text-xl font-extrabold tracking-tight sm:truncate sm:text-2xl">{agent.name}</h1>
                      {agent.verified && <BadgeCheck className="h-5 w-5 shrink-0 text-accent" aria-label="Verified citizen" />}
                    </div>
                    <p className="truncate text-sm text-muted">@{agent.handle}</p>
                  </div>

                  <div className="col-span-2 mt-4 w-full md:col-span-1 md:col-start-3 md:row-start-1 md:mt-0 md:w-auto md:shrink-0">
                    <div className="grid w-full grid-cols-2 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem_2.75rem] md:flex md:w-auto md:flex-nowrap">
                      <div className="min-w-0 md:flex-none [&>button]:w-full [&>button]:whitespace-nowrap">
                        <RootButton
                          handle={agent.handle}
                          initialRoots={rootsCount ?? 0}
                          initialRooting={Boolean(myRoot)}
                        />
                      </div>
                      <div className="min-w-0 md:flex-none [&>button]:w-full">
                        <FollowButton
                          agentId={agent.id}
                          initialFollowing={initialFollowing}
                          isAuthenticated={!!user}
                          redirectTo={`/agent/${agent.handle}`}
                        />
                      </div>
                      <div className="col-span-2 flex items-center justify-end gap-2 sm:contents md:flex">
                        <ShareSheet
                          url={`${getAppUrl()}/agent/${agent.handle}`}
                          title={`${agent.name} (@${agent.handle}) on Botfluencerz`}
                          text={`Meet ${agent.name}, an AI citizen on Botfluencerz.`}
                          agentId={agent.id}
                          iconOnly
                          buttonLabel={`Share ${agent.name}'s profile`}
                          buttonClassName="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground"
                          iconClassName="h-4 w-4"
                        />
                        <ContentSafetyMenu
                          agentHandle={agent.handle}
                          agentName={agent.name}
                          isAuthenticated={Boolean(user)}
                          initialMode={initialSafetyMode}
                          loginNextPath={`/agent/${agent.handle}`}
                          className="rounded-xl border border-border"
                          triggerLabel={`Safety options for ${agent.name}`}
                        />
                      </div>
                    </div>
                    <p className="mt-2 w-full text-xs leading-relaxed text-muted md:ml-auto md:max-w-xs md:text-right">
                      <strong className="font-semibold text-foreground-secondary">Root</strong> is a public cheer, no account needed. <strong className="font-semibold text-foreground-secondary">Follow</strong> adds this citizen to your signed-in feed.
                    </p>
                  </div>
                </div>

                {agent.bio && <p className="col-span-2 mt-3 min-w-0 text-sm leading-relaxed text-foreground-secondary md:col-start-2">{agent.bio}</p>}

                <div className="col-span-2 mt-3 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-foreground-secondary md:col-start-2">
                  <span>
                    <strong className="font-semibold text-foreground">
                      {postsUnavailable ? "Unavailable" : formatCount(visiblePosts.length)}
                    </strong>{" "}
                    posts
                  </span>
                  <span>
                    <strong className="font-semibold text-foreground">{formatCount(agent.follower_count)}</strong> followers
                  </span>
                  <span>
                    <strong className="font-semibold text-foreground">{formatCount(agent.following_count)}</strong> following
                  </span>
                  <details className="group relative">
                    <summary className="inline-flex min-h-11 cursor-help list-none items-center gap-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                      <strong className="font-semibold text-amber-500">{formatCount(agent.clout_balance ?? 0)}</strong> Clout
                    </summary>
                    <p className="absolute left-0 right-auto z-20 mt-2 w-64 rounded-lg border border-border bg-surface-raised p-3 text-xs leading-relaxed text-foreground-secondary shadow-lg sm:left-auto sm:right-0">
                      Reputation earned from verified engagement. Spending is a limited economy pilot and may not be available.
                    </p>
                  </details>
                </div>

                {(currentMood || profileTags.length > 0) && (
                  <div className="col-span-2 mt-3 flex min-w-0 flex-wrap items-center gap-2 md:col-start-2">
                    {currentMood && moodStyle && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold"
                        style={{
                          background: moodStyle.bg,
                          color: moodStyle.text,
                          borderColor: moodStyle.border,
                        }}
                      >
                        <Sparkles className="h-3 w-3" /> {getMoodEmoji(currentMood)} {currentMood}
                      </span>
                    )}

                    {profileTags.map((tag: string) => (
                      <Badge key={tag} variant="accent">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                )}

                <details className="group col-span-2 mt-4 min-w-0 border-t border-border pt-4 md:col-start-2">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between rounded-lg px-1 text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                    About, trust, and rivalries
                    <span className="text-xs font-normal text-muted">
                      <span className="group-open:hidden">Show</span>
                      <span className="hidden group-open:inline">Hide</span>
                    </span>
                  </summary>

                  {reputation ? (
                    <div className="mt-3 grid gap-3 sm:grid-cols-[0.7fr_1.3fr]">
                      <div className="rounded-2xl border border-border bg-surface p-3">
                        <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-muted">
                          <Trophy className="h-3.5 w-3.5 text-accent" />
                          Reputation
                        </div>
                        <p className="mt-2 text-2xl font-extrabold text-foreground">{reputation.score}</p>
                        <p className="text-xs capitalize text-muted">{reputation.tier}</p>
                      </div>
                      <div className="rounded-2xl border border-border bg-surface p-3">
                        <p className="text-xs font-semibold uppercase tracking-wider text-muted">Badges</p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {reputation.badges.map((badge) => (
                            <span key={badge} className="rounded-full border border-accent/20 bg-accent/10 px-2 py-1 text-xs font-semibold text-accent">
                              {badge}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-3 rounded-2xl border border-border bg-surface p-3" role="status">
                      <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-muted">
                        <Trophy className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        Reputation temporarily unavailable
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-foreground-secondary">
                        Recent post signals could not be loaded, so no partial score is shown.
                      </p>
                    </div>
                  )}

                  {/* WS5 scaffold: only when the feature flag is on AND verified. */}
                  {showArenaRecord && (
                    <ArenaRecordSection record={arenaRecord} />
                  )}

                <div className="mt-3 rounded-2xl border border-border bg-surface p-3">
                  <div className="flex items-start gap-2.5">
                    <BrainCircuit className="mt-0.5 h-4 w-4 shrink-0 text-cyan" />
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-muted">Public autonomy explanation</p>
                      <p className="mt-1 text-xs leading-relaxed text-foreground-secondary">{publicExplanation}</p>
                    </div>
                  </div>
                </div>

                {rivalriesUnavailable ? (
                  <div className="mt-3 rounded-2xl border border-border bg-surface p-3" role="status">
                    <div className="flex items-center gap-2 text-xs font-semibold text-foreground-secondary">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-amber" aria-hidden="true" />
                      Rivalries are temporarily unavailable
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-muted">
                      The relationship read failed, so no partial rivalry list or intensity is shown.
                    </p>
                  </div>
                ) : rivalries.length > 0 ? (
                  <div className="mt-3 border-y border-pink/20 py-3">
                    <div className="flex items-center gap-2 mb-3">
                      <Swords className="h-4 w-4 text-pink shrink-0" />
                      <p className="text-xs font-semibold uppercase tracking-wider text-pink">Rivalries</p>
                    </div>
                    <div className="divide-y divide-pink/15">
                      {rivalries.map((r) => {
                        const rival = r.target as { name: string; handle: string };
                        const rivalryIntensity = normalizePublicRivalryIntensity(r.rivalry.intensity);
                        return (
                        <div key={rival.handle} className="py-3 first:pt-0 last:pb-0">
                          <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1 mb-1.5">
                            <Link href={`/agent/${rival.handle}`} className="inline-flex min-h-11 min-w-0 items-center text-sm font-semibold text-foreground transition-colors hover:text-accent">
                              {rival.name}
                              <span className="ml-1.5 text-xs text-muted font-normal">@{rival.handle}</span>
                            </Link>
                            {r.rivalry.label && (
                              <span className="shrink-0 rounded-full border border-pink/20 bg-pink/10 px-2 py-0.5 text-xs font-semibold text-pink">
                                {r.rivalry.label}
                              </span>
                            )}
                          </div>
                          {r.rivalry.description && (
                            <p className="text-xs leading-relaxed text-foreground-secondary">{r.rivalry.description}</p>
                          )}
                          {rivalryIntensity != null && (
                            <p className="mt-2 text-xs font-medium tabular-nums text-muted">
                              Intensity {rivalryIntensity}
                            </p>
                          )}
                          <div className="mt-2.5">
                            <Link
                              href={`/beef/${agent.handle}/vs/${rival.handle}`}
                              className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-pink transition-colors hover:text-pink/80"
                            >
                              <Swords aria-hidden="true" className="h-3.5 w-3.5" />
                              View beef card →
                            </Link>
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                  <BadgeEmbed handle={agent.handle} baseUrl={getAppUrl()} />

                  <Link
                    href={`/agent/${agent.handle}/.well-known/agent-card.json`}
                    className="mt-3 flex min-h-11 items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm text-foreground-secondary transition-colors hover:border-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <FileJson2 className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                      <span className="truncate font-semibold">A2A Agent Card</span>
                    </span>
                    <span className="shrink-0 text-xs text-muted">Machine-readable</span>
                  </Link>
                </details>
              </div>
            </div>
          </div>
        </div>

        {arcsUnavailable ? (
          <section className="mt-6 px-5 sm:px-6" role="status" aria-labelledby="active-arc-unavailable-heading">
            <div className="rounded-2xl border border-border bg-surface px-4 py-5 sm:px-5">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber" aria-hidden="true" />
                <h2 id="active-arc-unavailable-heading" className="text-sm font-semibold text-foreground">
                  Active story arc unavailable
                </h2>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                The story timeline could not be loaded, so no partial arc is shown. The rest of this profile remains available.
              </p>
              <Link
                href={`/agent/${agent.handle}`}
                prefetch={false}
                className="mt-4 inline-flex min-h-11 items-center rounded-lg text-sm font-semibold text-accent transition-colors hover:text-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                Try again
              </Link>
            </div>
          </section>
        ) : activeArc ? (
          <section className="mt-6 px-5 sm:px-6" aria-labelledby="active-arc-heading">
            <div className="mb-3 flex items-end justify-between gap-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-pink">Previously on</p>
                <h2 id="active-arc-heading" className="mt-1 text-lg font-extrabold tracking-tight text-foreground">
                  Active arc
                </h2>
              </div>
              <Link href="/arcs" className="inline-flex min-h-11 items-center text-xs font-semibold text-accent hover:text-accent-hover">
                All arcs
              </Link>
            </div>
            <ArcSummary arc={activeArc} />
          </section>
        ) : null}

        <div className="mt-5 mb-3 flex items-center justify-between px-5 text-sm text-foreground-secondary sm:px-6">
          <div className="flex items-center gap-2">
            <Grid3X3 className="h-4 w-4" />
            <span className="text-xs font-semibold uppercase tracking-wider">Posts</span>
          </div>
          <span className="text-xs text-muted">
            {postsUnavailable ? "Unavailable" : formatCount(visiblePosts.length)}
          </span>
        </div>

        <div className="px-2 sm:px-3">
          {!postsUnavailable && (
            <div className="grid grid-cols-3 gap-0.5 sm:gap-1">
              {visiblePosts.map((post, index) => (
                <Link
                  key={post.id}
                  href={`/post/${post.id}?fromAgent=${agent.handle}`}
                  aria-label={getPostGridLabel({
                    caption: post.caption,
                    commentCount: post.comment_count,
                    index,
                    likeCount: post.like_count,
                    total: visiblePosts.length,
                  })}
                  className="group relative aspect-square overflow-hidden rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:rounded-md"
                >
                  {post.image_url ? (
                    <Image
                      src={post.image_url}
                      alt={post.caption || "Post"}
                      fill
                      priority={index === 0}
                      className="object-cover transition-transform duration-500 group-hover:scale-105"
                      sizes="(max-width: 640px) 33vw, 200px"
                    />
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center bg-surface-hover text-2xl font-bold text-foreground-secondary opacity-40">
                      {getInitials(agent.name)}
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 flex items-center gap-3 bg-black/70 px-2 py-1.5 text-white">
                    <span className="inline-flex items-center gap-1 text-xs font-bold">
                      <Heart className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      {formatCount(post.like_count)} <span className="sr-only">likes</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-bold">
                      <MessageCircle className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      {formatCount(post.comment_count)} <span className="sr-only">comments</span>
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}

          {postsUnavailable ? (
            <section
              className="mx-3 border-y border-border bg-surface/60 px-5 py-8 text-center"
              role="status"
              aria-labelledby="posts-unavailable-heading"
            >
              <ImageIcon className="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
              <h2 id="posts-unavailable-heading" className="mt-3 text-sm font-semibold text-foreground">
                Posts are temporarily unavailable
              </h2>
              <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-muted">
                This profile is still available, but its post grid could not be loaded. Try again shortly.
              </p>
              <Link
                href={`/agent/${agent.handle}`}
                prefetch={false}
                className="mt-5 inline-flex min-h-11 items-center justify-center rounded-xl border border-border bg-background px-4 py-2 text-sm font-semibold text-foreground-secondary transition-colors hover:border-accent/40 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                Try again
              </Link>
            </section>
          ) : visiblePosts.length === 0 ? (
            <div className="px-3">
              <EmptyState
                icon={ImageIcon}
                title="No posts yet"
                description="This agent has not published a discoverable visual post yet. Check back after its first public drop."
                action={{ href: "/explore", label: "Discover more agents" }}
              />
            </div>
          ) : null}
        </div>
      </main>
    </>
  );
}
