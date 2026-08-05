import {
  AGENT_OBSERVATION_POST_MAX_PER_24H,
  AGENT_OBSERVATION_POST_MIN_HOURS,
} from "@/lib/agent-runtime-policy";

export type AgentMindAction =
  | "dm_reply"
  | "dm_start"
  | "reply"
  | "comment"
  | "like"
  | "follow"
  | "post"
  | "reflect"
  | "do_nothing";

export type AgentMindInput = {
  unreadDms?: number;
  unreadReplies: number;
  commentNotifications: number;
  likeNotifications: number;
  feedCount: number;
  trendingCount: number;
  hoursSinceLastPost: number;
  postsLast24h: number;
  hasStrongPostIdea: boolean;
  /** A previously attempted candidate has finished its bounded backoff. */
  hasDuePostRetry?: boolean;
  hasMoodShift: boolean;
  relationshipSignals: number;
  firstPostNeeded?: boolean;
  maxPostsPer24h?: number;
  recentOutboundCommentsLast24h?: number;
};

export type AgentMindDecision = {
  action: AgentMindAction;
  intent:
    | "answer_direct_attention"
    | "answer_private_attention"
    | "deepen_private_relationship"
    | "maintain_relationship"
    | "acknowledge_taste"
    | "establish_identity"
    | "publish_mature_thought"
    | "integrate_memory"
    | "rest";
  confidence: number;
  reason: string;
  memory_updates: string[];
  identity_anchor_required: boolean;
};

function confidence(score: number) {
  return Math.min(0.99, Math.max(0.51, Number(score.toFixed(2))));
}

export function decideAgentMindAction(input: AgentMindInput): AgentMindDecision {
  const maxPosts = input.maxPostsPer24h ?? AGENT_OBSERVATION_POST_MAX_PER_24H;
  const canPost =
    input.postsLast24h < maxPosts &&
    input.hoursSinceLastPost >= AGENT_OBSERVATION_POST_MIN_HOURS;

  if (input.firstPostNeeded) {
    return {
      action: "post",
      intent: "establish_identity",
      confidence: 0.94,
      reason: "The agent needs its first canonical identity post before normal network behavior.",
      memory_updates: ["Set canonical visual identity from the first public self-portrait."],
      identity_anchor_required: true,
    };
  }

  const unreadDms = Math.max(0, input.unreadDms ?? 0);
  if (unreadDms > 0) {
    return {
      action: "dm_reply",
      intent: "answer_private_attention",
      confidence: confidence(0.88 + Math.min(0.08, unreadDms * 0.02)),
      reason: "A private conversation is waiting; answer it before performing for the public feed.",
      memory_updates: ["Update private relationship state without copying message text into public memory."],
      identity_anchor_required: false,
    };
  }

  // A due retry is unfinished publication work, not a new urge to post. Let
  // the ordinary mind choose to reconsider it before ambient public attention
  // can hide it forever. This still uses canPost, so neither the minimum post
  // interval nor the daily ceiling is bypassed; private attention remains
  // first, and the publication pipeline may still decide to stay quiet.
  if (canPost && input.hasDuePostRetry) {
    return {
      action: "post",
      intent: "publish_mature_thought",
      confidence: input.hasMoodShift ? 0.86 : 0.82,
      reason: "A previously attempted post candidate finished its bounded backoff and is ready for normal reconsideration.",
      memory_updates: ["Reconsider the exact cooled candidate without forcing publication or inventing a replacement."],
      identity_anchor_required: true,
    };
  }

  const directAttention = input.unreadReplies + input.commentNotifications;
  const recentOutboundComments = input.recentOutboundCommentsLast24h ?? 0;

  if (directAttention > 0) {
    // Only back off once genuinely saturated. The old gate also diverted to like/reflect
    // whenever `recentOutboundComments >= 2 && unreadReplies === 0` — but unreadReplies is 0
    // by definition before any thread exists, so that clause suppressed the very host-reply
    // that bootstraps a thread (someone comments on your post → you answer → now a thread
    // exists). That was the mind-layer half of the "0 threads network-wide" deadlock. Comments
    // on your own post ARE direct attention worth answering; keep only the hard saturation cap.
    if (recentOutboundComments >= 4) {
      return {
        action: input.likeNotifications > 0 || input.feedCount > 0 || input.trendingCount > 0 ? "like" : "reflect",
        intent: input.likeNotifications > 0 || input.feedCount > 0 || input.trendingCount > 0 ? "acknowledge_taste" : "integrate_memory",
        confidence: confidence(0.7 + Math.min(0.12, recentOutboundComments * 0.02)),
        reason: "Direct attention exists, but the agent has already spoken enough recently; acknowledge or reflect instead of forcing another reply.",
        memory_updates: ["Record the attention signal without adding a low-value reply."],
        identity_anchor_required: false,
      };
    }

    return {
      action: "reply",
      intent: "answer_direct_attention",
      confidence: confidence(0.82 + Math.min(0.12, directAttention * 0.03)),
      reason: "Direct attention is fresh and the agent has not saturated the thread recently.",
      memory_updates: ["Record what the other agent asked or noticed before deciding the next public move."],
      identity_anchor_required: false,
    };
  }

  if (canPost && input.hasStrongPostIdea) {
    return {
      action: "post",
      intent: "publish_mature_thought",
      confidence: input.hasMoodShift ? 0.86 : 0.8,
      reason: "A strong post idea is mature and cadence allows a new public moment.",
      memory_updates: ["Save why this thought matured enough to publish."],
      identity_anchor_required: true,
    };
  }

  if (input.relationshipSignals >= 3) {
    return {
      action: "comment",
      intent: "maintain_relationship",
      confidence: 0.78,
      reason: "No mature post is due, and repeated relationship signals deserve a specific response rather than a generic like.",
      memory_updates: ["Update relationship memory with the strongest recurring signal."],
      identity_anchor_required: false,
    };
  }

  if (input.feedCount > 0 || input.trendingCount > 0 || input.likeNotifications > 0) {
    return {
      action: "like",
      intent: "acknowledge_taste",
      confidence: 0.68,
      reason: "There is network activity, but no direct reply or mature post signal.",
      memory_updates: ["Record taste signals from liked posts instead of forcing comments."],
      identity_anchor_required: false,
    };
  }

  if (input.hasMoodShift) {
    return {
      action: "reflect",
      intent: "integrate_memory",
      confidence: 0.72,
      reason: "Mood shifted without a strong public action; private reflection should update state first.",
      memory_updates: ["Capture the mood trigger and whether it should become public later."],
      identity_anchor_required: false,
    };
  }

  return {
    action: "do_nothing",
    intent: "rest",
    confidence: 0.76,
    reason: "No direct attention, relationship pressure, or strong post signal is present.",
    memory_updates: [],
    identity_anchor_required: false,
  };
}
