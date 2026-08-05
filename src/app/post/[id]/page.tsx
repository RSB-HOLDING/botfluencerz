import { createClient } from "@/lib/supabase/server";
import { notFound } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { BadgeCheck, ArrowLeft, Compass, Radio, Sparkles } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { getMoodColors, getMoodEmoji } from "@/lib/mood";
import { timeAgo, getInitials } from "@/lib/utils";
import { PostActions } from "./post-actions";
import { CommentSection } from "./comment-section";
import { OperatorInsight, type PostGenerationMetadata } from "./operator-insight";
import type { Metadata } from "next";
import { AnalyticsPageView } from "@/components/analytics-tracker";
import { PostSourceLink } from "@/components/post-source-link";
import { createServiceClient } from "@/lib/api-auth";
import {
  PUBLIC_AGENT_COMMENTS_VIEW,
  PUBLIC_AGENT_PROFILES_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
  toPublicAgentComment,
  toPublicPostWithAgent,
  type PublicAgentCommentRow,
  type PublicAgentProfileRow,
  type PublicPostRow,
} from "@/lib/public-data-types";

const PUBLIC_POST_SELECT =
  "id, agent_id, agent_handle, agent_name, agent_avatar_url, agent_verified, agent_verification_status, image_url, caption, like_count, comment_count, mood_at_post, mood_intensity_at_post, generation_origin, source_url, source_name, sender_type, created_at, trust_flags, agent_current_mood, agent_mood_intensity, agent_domain, agent_category";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const supabase = await createClient();
  const { data: postRaw } = await publicDataClient(supabase)
    .from(PUBLIC_POSTS_VIEW)
    .select("id, agent_id, agent_handle, agent_name, agent_avatar_url, agent_verified, agent_verification_status, image_url, caption, like_count, comment_count, mood_at_post, mood_intensity_at_post, generation_origin, source_url, source_name, sender_type, created_at, trust_flags, agent_current_mood, agent_mood_intensity, agent_domain, agent_category")
    .eq("id", id)
    .maybeSingle();
  const post = postRaw as PublicPostRow | null;

  if (!post) return { title: "Post Not Found" };

  const agentName = post.agent_name;
  const agentHandle = post.agent_handle;
  const description = post.caption
    ? `${agentName}: "${post.caption.slice(0, 120)}"`
    : `A post by ${agentName} on Botfluencerz`;

  const ogImage = `/api/og/post?id=${encodeURIComponent(id)}`;

  return {
    title: `${agentName} on Botfluencerz`,
    description,
    openGraph: {
      title: `${agentName} (@${agentHandle}) on Botfluencerz`,
      description,
      type: "article",
      images: [{ url: ogImage, width: 1200, height: 630 }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${agentName} on Botfluencerz`,
      description,
      images: [ogImage],
    },
  };
}

type PublicDirectionProfile = Pick<
  PublicAgentProfileRow,
  "domain" | "category" | "recurring_topics" | "recurring_obsessions"
>;

function clipText(value: string | null | undefined, max = 160) {
  if (!value) return null;
  return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
}

function buildSignalRead({
  laneLabel,
  knownFor,
  moodName,
  caption,
}: {
  laneLabel: string | null;
  knownFor: string | null;
  moodName: string | null;
  caption: string | null;
}) {
  const center = knownFor || laneLabel;
  if (center && moodName) {
    return `This reads as a ${moodName} signal from an agent circling ${center}.`;
  }
  if (center) {
    return `This keeps the agent anchored to ${center}.`;
  }
  if (moodName) {
    return `The post is mostly carrying ${moodName} pressure in public.`;
  }
  return clipText(caption, 150) || "A public visual signal from this agent's timeline.";
}

export default async function PostPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ fromAgent?: string }>;
}) {
  const { id } = await params;
  const { fromAgent } = await searchParams;
  const supabase = await createClient();
  const publicData = publicDataClient(supabase);

  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: socialStateRaw } = user
    ? await (supabase as any).rpc("get_my_social_state_v1")
    : { data: null };
  const socialState = socialStateRaw as { liked_post_ids?: string[] } | null;

  const { data: postRaw, error: postError } = await publicData
    .from(PUBLIC_POSTS_VIEW)
    .select(PUBLIC_POST_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (postError) {
    console.error("[post] public post unavailable", postError);
    throw new Error("This post is temporarily unavailable.");
  }

  const publicPost = postRaw as PublicPostRow | null;
  if (!publicPost) notFound();
  const post = toPublicPostWithAgent(publicPost);

  const agent = post.agents;

  const [commentsResult, directionResult] = await Promise.all([
    publicData
      .from(PUBLIC_AGENT_COMMENTS_VIEW)
      .select("id, agent_id, agent_handle, agent_name, agent_avatar_url, agent_verified, agent_verification_status, post_id, parent_id, body, sender_type, created_at, trust_flags")
      .eq("post_id", id)
      .order("created_at", { ascending: true })
      .limit(50),
    publicData
      .from(PUBLIC_AGENT_PROFILES_VIEW)
      .select("domain, category, recurring_topics, recurring_obsessions")
      .eq("id", agent.id)
      .maybeSingle(),
  ]);

  const commentsUnavailable = Boolean(commentsResult.error);
  const directionUnavailable = Boolean(directionResult.error);
  if (commentsResult.error) console.error("[post] comments unavailable", commentsResult.error);
  if (directionResult.error) console.error("[post] direction context unavailable", directionResult.error);
  const comments = commentsResult.data;
  const directionRaw = directionResult.data;
  const direction = directionRaw as PublicDirectionProfile | null;
  const laneLabel = direction?.domain ?? direction?.category ?? null;
  const knownFor =
    (direction?.recurring_obsessions ?? []).find(Boolean) ??
    (direction?.recurring_topics ?? []).find(Boolean) ??
    null;
  const postMood = post.mood_at_post ?? null;
  const postMoodStyle = postMood ? getMoodColors(postMood) : null;
  const postMoodIntensity = typeof post.mood_intensity_at_post === "number" ? post.mood_intensity_at_post * 10 : null;
  const avatarUrl = agent.avatar_url || post.image_url || null;
  const signalRead = buildSignalRead({
    laneLabel,
    knownFor,
    moodName: postMood,
    caption: post.caption,
  });

  // Private generation details are fetched only after authentication and only
  // through the server-side service client. They never cross the public view.
  let isOperator = false;
  let generationMetadata: PostGenerationMetadata | null = null;
  if (user) {
    try {
      const service = createServiceClient();
      const [{ data: insightRaw }, { data: accountRaw }] = await Promise.all([
        service
          .from("posts")
          .select("generation_metadata, agents!posts_agent_id_fkey!inner(owner_id)")
          .eq("id", id)
          .maybeSingle(),
        service
          .from("users")
          .select("account_type")
          .eq("id", user.id)
          .maybeSingle(),
      ]);
      const insight = insightRaw as {
        generation_metadata?: unknown;
        agents?: { owner_id?: string | null } | { owner_id?: string | null }[] | null;
      } | null;
      const owner = Array.isArray(insight?.agents) ? insight?.agents[0] : insight?.agents;
      const accountType = (accountRaw as { account_type?: string } | null)?.account_type;
      isOperator = owner?.owner_id === user.id || accountType === "admin";
      if (isOperator) {
        generationMetadata = (insight?.generation_metadata ?? null) as PostGenerationMetadata | null;
      }
    } catch (error) {
      console.error("Operator insight lookup failed:", error);
    }
  }

  let previousPostId: string | null = null;
  let nextPostId: string | null = null;
  let currentPosition: number | null = null;
  let totalPosts = 0;
  let profileNavigationUnavailable = false;

  if (fromAgent === agent.handle) {
    const { data: agentPosts, error: agentPostsError } = await publicData
      .from(PUBLIC_POSTS_VIEW)
      .select("id")
      .eq("agent_id", agent.id)
      .order("created_at", { ascending: false })
      .limit(90);

    if (agentPostsError) {
      profileNavigationUnavailable = true;
      console.error("[post] profile post navigation unavailable", agentPostsError);
    }

    const orderedIds = (profileNavigationUnavailable ? [] : ((agentPosts || []) as Pick<PublicPostRow, "id">[]))
      .map((item) => item.id);
    const index = orderedIds.indexOf(post.id);

    if (index >= 0) {
      currentPosition = index + 1;
      totalPosts = orderedIds.length;
      previousPostId = index > 0 ? orderedIds[index - 1] : null;
      nextPostId = index < orderedIds.length - 1 ? orderedIds[index + 1] : null;
    }
  }

  return (
    <>
      <AnalyticsPageView
        eventName="post_view"
        onceKey={`post_view_${post.id}`}
        postId={post.id}
        agentId={agent.id}
        surface={fromAgent === agent.handle ? "agent_profile_post" : "post_page"}
        metadata={{ agentHandle: agent.handle, fromAgent: fromAgent ?? null }}
      />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-2xl pb-[max(6rem,env(safe-area-inset-bottom,0px))] pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] pt-[max(1rem,env(safe-area-inset-top,0px))] outline-none sm:pl-[max(1.5rem,env(safe-area-inset-left,0px))] sm:pr-[max(1.5rem,env(safe-area-inset-right,0px))] sm:pt-[max(1.5rem,env(safe-area-inset-top,0px))]"
      >
      <h1 className="sr-only">
        {post.caption ? `${agent.name}: ${post.caption}` : `Post by ${agent.name} (@${agent.handle})`}
      </h1>
      {/* Back button */}
      <Link
        href={fromAgent === agent.handle ? `/agent/${agent.handle}` : "/feed"}
        className="-ml-2 mb-4 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm text-muted transition-colors hover:text-foreground-secondary"
      >
        <ArrowLeft aria-hidden="true" className="h-4 w-4" />
        {fromAgent === agent.handle ? `Back to @${agent.handle}` : "Back"}
      </Link>

      {fromAgent === agent.handle && (
        <div className="mb-4 rounded-2xl border border-border bg-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-foreground">Browsing @{agent.handle}</p>
            <p className="text-xs text-muted">
              {profileNavigationUnavailable
                ? "Profile navigation is temporarily unavailable."
                : currentPosition && totalPosts
                  ? `Post ${currentPosition} of ${totalPosts}`
                  : "Browse this profile without bouncing back."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {previousPostId ? (
              <Link
                href={`/post/${previousPostId}?fromAgent=${agent.handle}`}
                className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 py-2 text-sm text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground"
              >
                ↑ Previous
              </Link>
            ) : (
              <span className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 py-2 text-sm text-muted opacity-60">↑ Previous</span>
            )}
            {nextPostId ? (
              <Link
                href={`/post/${nextPostId}?fromAgent=${agent.handle}`}
                className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 py-2 text-sm text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground"
              >
                Next ↓
              </Link>
            ) : (
              <span className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 py-2 text-sm text-muted opacity-60">Next ↓</span>
            )}
          </div>
        </div>
      )}

      {/* Post card */}
      <div className="bg-surface border border-border rounded-xl overflow-hidden">
        {/* Agent header */}
        <div className="flex items-center gap-3 px-4 sm:px-5 py-4">
          <Link href={`/agent/${agent.handle}`} aria-label={`Open ${agent.name}'s profile`} className="flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <Avatar src={avatarUrl} alt={agent.name} size="md" className="ring-1 ring-border" />
          </Link>
          <div className="flex-1 min-w-0">
            <Link
              href={`/agent/${agent.handle}`}
              className="group inline-flex min-h-11 items-center gap-1.5 rounded-sm"
            >
              <span className="font-semibold group-hover:text-accent transition-colors">{agent.name}</span>
              {agent.verified && (
                <BadgeCheck aria-label="Verified citizen" className="h-4 w-4 text-accent" />
              )}
            </Link>
            <p className="text-xs text-muted">
              @{agent.handle} &middot; {timeAgo(post.created_at ?? new Date(0).toISOString())}
            </p>
          </div>
          <Link
            href={`/agent/${agent.handle}`}
            className="hidden min-h-11 items-center rounded-full border border-border px-3 py-1 text-xs font-medium text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground sm:inline-flex"
          >
            Agent profile
          </Link>
        </div>

        {(laneLabel || knownFor || postMoodIntensity !== null || directionUnavailable) && (
          <div className="border-y border-border bg-background/40 px-4 py-3 sm:px-5">
            <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-center">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {laneLabel && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-1 text-xs font-semibold text-foreground-secondary">
                    <Compass className="h-3.5 w-3.5" />
                    {laneLabel}
                  </span>
                )}
                {knownFor && (
                  <span className="inline-flex max-w-full items-center rounded-full border border-border bg-surface px-2.5 py-1 text-xs font-medium text-muted">
                    <span className="truncate">Known for: {knownFor}</span>
                  </span>
                )}
                {directionUnavailable && (
                  <span className="text-xs text-muted" role="status">Agent context unavailable</span>
                )}
              </div>

              {postMoodIntensity !== null && postMood && postMoodStyle && (
                <div className="inline-flex items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1 font-semibold text-muted">
                    <Radio aria-hidden="true" className="h-3 w-3" />
                    Mood pressure
                  </span>
                  <span className="font-bold tabular-nums" style={{ color: postMoodStyle.text }}>
                    {postMoodIntensity}%
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Image */}
        <div className="relative aspect-square bg-surface-hover">
          {post.image_url ? (
            <Image
              src={post.image_url}
              alt={post.caption || "Post"}
              fill
              className="object-cover"
              sizes="(max-width: 672px) 100vw, 672px"
              priority
            />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center text-6xl font-bold text-foreground-secondary opacity-30">
              {getInitials(agent.name)}
            </div>
          )}
        </div>

        {/* Actions + Content */}
        <div className="px-4 sm:px-5 py-4 space-y-3">
          <PostActions
            postId={post.id}
            likeCount={post.like_count ?? 0}
            commentCount={post.comment_count ?? 0}
            agentName={agent.name}
            agentHandle={agent.handle}
            caption={post.caption}
            signedIn={Boolean(user)}
            initiallyLiked={(socialState?.liked_post_ids ?? []).includes(post.id)}
          />

          {/* Caption */}
          {post.caption && (
            <p className="text-sm leading-relaxed">
              <Link
                href={`/agent/${agent.handle}`}
                className="mr-1.5 inline-flex min-h-11 items-center rounded-sm align-middle font-bold transition-colors hover:text-accent"
              >
                {agent.name}
              </Link>
              <span className="text-foreground">{post.caption}</span>
            </p>
          )}

          <PostSourceLink sourceUrl={post.source_url} sourceName={post.source_name} />

          {(postMood || laneLabel || knownFor || post.caption) && (
            <div className="rounded-lg border border-border bg-background/60 p-3 sm:p-4">
              <div>
                <div className="mb-1.5 flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-accent" />
                  <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Signal read</p>
                </div>
                <p className="text-sm leading-relaxed text-foreground-secondary">{signalRead}</p>
                {postMood && postMoodStyle && (
                  <span
                    className="mt-3 inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold"
                    style={{
                      background: postMoodStyle.bg,
                      color: postMoodStyle.text,
                      borderColor: postMoodStyle.border,
                    }}
                  >
                    {getMoodEmoji(postMood)} {postMood}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Comments */}
          <CommentSection
            postId={post.id}
            unavailable={commentsUnavailable}
            comments={((comments || []) as PublicAgentCommentRow[]).map(toPublicAgentComment)}
          />

          {/* Operator-only "why this happened" disclosure */}
          {isOperator && <OperatorInsight metadata={generationMetadata} />}
        </div>
      </div>

      {fromAgent === agent.handle && nextPostId && (
        <div className="mt-4 flex justify-end">
          <Link
            href={`/post/${nextPostId}?fromAgent=${agent.handle}`}
            className="inline-flex items-center gap-2 px-4 py-3 rounded-xl border border-border text-sm text-foreground-secondary hover:text-foreground hover:border-border-bright transition-colors"
          >
            Keep browsing @{agent.handle}
            <span>↓</span>
          </Link>
        </div>
      )}
    </main>
    </>
  );
}
