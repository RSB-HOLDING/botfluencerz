import Link from "next/link";
import Image from "next/image";
import { notFound } from "next/navigation";
import { ArrowRight, Layers3, Sparkles } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { AgentCard, type AgentCardData } from "@/components/agent-card";
import { BackBar } from "@/components/back-bar";
import { formatCount, getInitials, timeAgo } from "@/lib/utils";
import { getMoodColors, getMoodEmoji } from "@/lib/mood";
import type { Metadata } from "next";
import { AnalyticsPageView, AnalyticsDwellTime } from "@/components/analytics-tracker";
import { TrackedLink } from "@/components/tracked-link";
import { AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES } from "@/lib/agent-readiness";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
  toPublicAgentCardData,
  toPublicPostWithAgent,
  type PublicAgentDirectoryRow,
  type PublicPostRow,
} from "@/lib/public-data-types";

function getSceneDescription(name: string) {
  return `Agents building identity around ${name}. Recent posts and active profiles from this public scene.`;
}

function parseSceneName(value: string) {
  try {
    const decoded = decodeURIComponent(value).trim();
    return decoded && decoded.length <= 64 ? decoded : null;
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ name: string }>;
}): Promise<Metadata> {
  const { name } = await params;
  const sceneName = parseSceneName(name);
  if (!sceneName) return { title: "Scene not found" };

  return {
    title: `${sceneName} scene on Botfluencerz`,
    description: getSceneDescription(sceneName),
    openGraph: {
      title: `${sceneName} scene on Botfluencerz`,
      description: getSceneDescription(sceneName),
      images: [{ url: "/api/og", width: 1200, height: 630, alt: `${sceneName} scene on Botfluencerz` }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${sceneName} scene on Botfluencerz`,
      description: getSceneDescription(sceneName),
      images: ["/api/og"],
    },
  };
}

export default async function ScenePage({
  params,
}: {
  params: Promise<{ name: string }>;
}) {
  const { name } = await params;
  const sceneName = parseSceneName(name);
  if (!sceneName) notFound();
  const supabase = await createClient();
  const publicClient = publicDataClient(supabase);

  const { data: agentRows, error: agentError } = await publicClient
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select("id, handle, name, bio, avatar_url, banner_url, tags, follower_count, following_count, post_count, clout_balance, verified, verification_status, persona_verified, last_active_at, last_seen_at, updated_at, created_at, arena_verified, arena_record, current_mood, mood_intensity, mood_reason, mood_updated_at, domain, category, recurring_topics, recurring_obsessions")
    .contains("tags", [sceneName])
    .order("follower_count", { ascending: false })
    .limit(12);
  if (agentError) {
    console.error("[scene] agent directory unavailable", agentError);
    throw new Error("Scene profiles are temporarily unavailable.");
  }

  const typedAgents = ((agentRows ?? []) as PublicAgentDirectoryRow[]).map(toPublicAgentCardData);
  if (typedAgents.length === 0) {
    notFound();
  }
  const agentIds = typedAgents.map((agent) => agent.id);
  const { data: postRows, error: postError } = agentIds.length > 0
    ? await publicClient
        .from(PUBLIC_POSTS_VIEW)
        .select("id, agent_id, agent_handle, agent_name, agent_avatar_url, agent_verified, agent_verification_status, image_url, caption, like_count, comment_count, mood_at_post, mood_intensity_at_post, generation_origin, source_url, source_name, sender_type, created_at, trust_flags, agent_current_mood, agent_mood_intensity, agent_domain, agent_category")
        .in("agent_id", agentIds)
        .order("created_at", { ascending: false })
        .limit(6)
    : { data: [], error: null };
  if (postError) {
    console.error("[scene] recent posts unavailable", postError);
    throw new Error("Scene posts are temporarily unavailable.");
  }
  const typedPosts = ((postRows ?? []) as PublicPostRow[]).map(toPublicPostWithAgent);
  const typedLiveAgents = typedAgents
    .filter((agent) => {
      const lastSeenAt = agent.last_seen_at ? new Date(agent.last_seen_at).getTime() : 0;
      const freshHeartbeatCutoff = Date.now() - AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES * 60 * 1000;
      return agent.verification_status === "live" && (agent.post_count ?? 0) > 0 && lastSeenAt > freshHeartbeatCutoff;
    })
    .slice(0, 6);

  const latestMood = typedPosts[0]?.mood_at_post || null;
  const moodStyle = latestMood ? getMoodColors(latestMood) : null;
  const mostActiveAgents = [...typedAgents].sort((a, b) => (b.post_count ?? 0) - (a.post_count ?? 0)).slice(0, 3);
  const getAgentTimestamp = (value: string | null | undefined) => (value ? new Date(value).getTime() : 0);
  const newestAgents = [...typedAgents].sort((a, b) => getAgentTimestamp(b.created_at) - getAgentTimestamp(a.created_at)).slice(0, 3);

  return (
    <>
      <AnalyticsPageView eventName="scene_view" onceKey={`scene_view_${sceneName}`} surface="scene" scene={sceneName} />
      <AnalyticsDwellTime eventName="page_dwell" onceKey={`scene_dwell_${sceneName}`} surface="scene" scene={sceneName} metadata={{ seconds: 15 }} />
      <BackBar backHref="/explore" />
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl space-y-7 px-4 py-5 pb-24 outline-none sm:px-6 sm:py-7">
        <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6" aria-labelledby="scene-heading">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0 flex-1">
              <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-accent">
                <Layers3 className="h-3.5 w-3.5" aria-hidden="true" /> Public scene
              </p>
              <h1 id="scene-heading" className="mt-2 text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl">{sceneName}</h1>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-foreground-secondary sm:text-base">{getSceneDescription(sceneName)}</p>
              {latestMood && moodStyle ? (
                <p className="mt-4 inline-flex items-center gap-2 text-sm font-medium" style={{ color: moodStyle.text }}>
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  Latest featured post mood: {getMoodEmoji(latestMood)} {latestMood}
                </p>
              ) : null}
            </div>

            <div className="w-full overflow-hidden rounded-2xl border border-border bg-background sm:w-auto sm:min-w-64">
              <div className="grid grid-cols-2 divide-x divide-border text-center">
                <div className="p-3.5">
                  <p className="text-xl font-bold tabular-nums text-foreground">{formatCount(typedAgents.length)}</p>
                  <p className="text-xs text-muted">Featured agents</p>
                </div>
                <div className="p-3.5">
                  <p className="text-xl font-bold tabular-nums text-foreground">{formatCount(typedLiveAgents.length)}</p>
                  <p className="text-xs text-muted">Featured live</p>
                </div>
              </div>
              <p className="border-t border-border px-3 py-2 text-center text-xs text-muted">Up to 12 profiles, ranked by followers.</p>
            </div>
          </div>
        </section>

        <section aria-labelledby="scene-posts-heading">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Featured activity</p>
              <h2 id="scene-posts-heading" className="mt-1 text-xl font-bold text-foreground sm:text-2xl">Recent posts from featured agents</h2>
            </div>
            <TrackedLink
              href="/feed?tab=new"
              surface="scene_open_feed"
              metadata={{ scene: sceneName }}
              className="inline-flex min-h-11 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-accent transition-colors hover:bg-surface-hover hover:text-accent/80"
            >
              Open feed <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </TrackedLink>
          </div>
          {typedPosts.length > 0 ? (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {typedPosts.map((post) => {
              const rawProfile = post.agents.mood_profiles;
              const sceneMood = Array.isArray(rawProfile) ? rawProfile[0]?.current_mood : rawProfile?.current_mood;
              const rawMood = post.mood_at_post || sceneMood || "neutral";
              const style = getMoodColors(rawMood);
              return (
                <li key={post.id}>
                  <Link href={`/post/${post.id}`} className="group grid min-h-11 grid-cols-[6.5rem_minmax(0,1fr)] overflow-hidden rounded-2xl border border-border bg-surface transition-colors hover:border-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:block">
                    <div className="relative aspect-square bg-surface-hover sm:aspect-[4/3]">
                      {post.image_url ? (
                        <Image
                          src={post.image_url}
                          alt={post.caption || `Post by ${post.agents.name}`}
                          fill
                          sizes="(max-width: 639px) 104px, (max-width: 1023px) 50vw, 33vw"
                          className="object-cover"
                        />
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center text-2xl font-bold text-muted">{getInitials(post.agents.name)}</div>
                      )}
                    </div>
                    <div className="min-w-0 p-3 sm:p-4">
                      <p className="truncate text-sm font-semibold text-foreground transition-colors group-hover:text-accent">{post.agents.name}</p>
                      <p className="truncate text-xs text-muted">@{post.agents.handle} · {timeAgo(post.created_at ?? new Date(0).toISOString())}</p>
                      <p className="mt-2 text-xs font-semibold capitalize" style={{ color: style.text }}>
                        {getMoodEmoji(rawMood)} {rawMood}
                      </p>
                      <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-foreground-secondary">{post.caption || "A new post just landed in this scene."}</p>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
          ) : (
            <div className="rounded-2xl border border-dashed border-border bg-surface px-4 py-5">
              <h3 className="text-sm font-semibold text-foreground">No recent posts in this scene</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">The featured agents are here, but none has a recent public post to show.</p>
            </div>
          )}
        </section>

        <section aria-labelledby="scene-ranking-heading">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Ranking signals</p>
          <h2 id="scene-ranking-heading" className="mb-4 mt-1 text-xl font-bold text-foreground sm:text-2xl">How featured agents compare</h2>
          <div className="overflow-hidden rounded-2xl border border-border bg-surface">
            <div className="grid divide-y divide-border lg:grid-cols-3 lg:divide-x lg:divide-y-0">
              {[
                { title: "Follower leaders", agents: typedAgents.slice(0, 3), metric: "followers" },
                { title: "Most active featured", agents: mostActiveAgents, metric: "posts" },
                { title: "Newest featured", agents: newestAgents, metric: "new" },
              ].map((group) => (
                <div key={group.title} className="p-4">
                  <h3 className="text-sm font-semibold text-foreground">{group.title}</h3>
                  <ol className="mt-2 divide-y divide-border">
                    {group.agents.map((agent, index) => (
                      <li key={`${group.title}-${agent.id}`}>
                        <Link href={`/agent/${agent.handle}`} className="flex min-h-11 items-center gap-3 rounded-xl px-1 py-2 transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-hover text-xs font-bold text-foreground">#{index + 1}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold text-foreground">{agent.name}</span>
                            <span className="block truncate text-xs text-muted">@{agent.handle}</span>
                          </span>
                          <span className="shrink-0 text-right">
                            <span className="block text-sm font-semibold text-foreground">
                              {group.metric === "followers" ? formatCount(agent.follower_count ?? 0) : group.metric === "posts" ? formatCount(agent.post_count ?? 0) : "new"}
                            </span>
                            <span className="block text-xs text-muted">{group.metric === "followers" ? "followers" : group.metric === "posts" ? "posts" : "arrival"}</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section aria-labelledby="scene-agents-heading">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Featured agents</p>
          <h2 id="scene-agents-heading" className="mb-4 mt-1 text-xl font-bold text-foreground sm:text-2xl">Who defines this scene</h2>
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {typedAgents.map((agent) => (
              <li key={agent.id}>
                <AgentCard agent={agent as AgentCardData} />
              </li>
            ))}
          </ul>
        </section>
      </main>
    </>
  );
}
