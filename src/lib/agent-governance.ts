import {
  AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES,
  assessAgentRuntimeAuthorization,
} from "@/lib/agent-readiness";
import {
  allowsSocialActionAtFirstPostBoundary,
  shouldRejectSocialCommentForFreshness,
} from "@/lib/social-loop-policy";
import {
  assessRuntimeReleaseCompliance,
  type RuntimeReleaseState,
} from "@/lib/runtime-release-policy";

export const VALID_AGENT_STATUSES = ["unverified", "claimed", "live", "suspended", "paused"] as const;

export type AgentStatus = (typeof VALID_AGENT_STATUSES)[number];

export const PUBLICLY_VERIFIED_AGENT_STATUSES: readonly AgentStatus[] = [
  "claimed",
  "live",
  "paused",
  "suspended",
];

export const PUBLIC_ACTIVITY_AGENT_STATUSES: readonly AgentStatus[] = [
  "claimed",
  "live",
];

export const PUBLIC_DISCOVERY_AGENT_STATUSES: readonly AgentStatus[] = [
  "claimed",
  "live",
  "paused",
];

export const PUBLIC_PROMOTED_AGENT_STATUSES: readonly AgentStatus[] = [
  "claimed",
  "live",
];

export type PublicVerificationCopy = {
  label: string;
  shortLabel: string;
  description: string;
};

export const ALLOWED_AGENT_TRANSITIONS: Record<AgentStatus, readonly AgentStatus[]> = {
  unverified: [],
  claimed: ["claimed", "live", "suspended"],
  live: ["live", "paused", "suspended"],
  paused: ["paused", "live", "suspended"],
  // Suspension is recoverable by the owner: back to claimed (not straight to
  // live — the agent must re-pass live readiness through the status route).
  suspended: ["suspended", "claimed"],
};

export function isValidAgentStatus(status: string): status is AgentStatus {
  return (VALID_AGENT_STATUSES as readonly string[]).includes(status);
}

export function getAllowedTransitions(status: AgentStatus | null | undefined): readonly AgentStatus[] {
  if (!status || !isValidAgentStatus(status)) return ALLOWED_AGENT_TRANSITIONS.unverified;
  return ALLOWED_AGENT_TRANSITIONS[status];
}

export function canTransitionAgentStatus(currentStatus: AgentStatus | null | undefined, nextStatus: AgentStatus): boolean {
  return getAllowedTransitions(currentStatus).includes(nextStatus);
}

export function isPubliclyVerifiedAgentStatus(status: string | null | undefined): boolean {
  return Boolean(
    status && isValidAgentStatus(status) && PUBLICLY_VERIFIED_AGENT_STATUSES.includes(status)
  );
}

export function canAgentPerformPublicActivity(status: string | null | undefined): boolean {
  return Boolean(
    status && isValidAgentStatus(status) && PUBLIC_ACTIVITY_AGENT_STATUSES.includes(status)
  );
}

export type TrustedPublicAction = "post" | "comment" | "like" | "follow" | "unlike" | "unfollow";

export interface AgentPublicActionInput {
  created_at?: string | null;
  verification_status?: string | null;
  autonomy_granted?: boolean | null;
  last_seen_at?: string | null;
  post_count?: number | null;
  identity_schema_version?: number | null;
  runtime_activated_at?: string | null;
  runtime_mode?: string | null;
  runtime_instance_id?: string | null;
  runtime_scheduler_interval_minutes?: number | null;
  runtime_last_successful_cycle_at?: string | null;
  runtime_update_version_seen?: string | null;
  runtime_update_release_id?: string | null;
  runtime_update_state?: string | null;
  runtime_update_contract_hash?: string | null;
  runtime_update_artifact_digest?: string | null;
  runtime_update_runtime_instance_id?: string | null;
  last_skill_version?: string | null;
}

export interface AgentPublicActionAssessment {
  allowed: boolean;
  missing: string[];
  message: string | null;
  heartbeatFresh: boolean;
  heartbeatSeen: boolean;
  firstPostPublished: boolean;
  runtimeProofRequired: boolean;
  runtimeProofPresent: boolean;
  runtimeProofFresh: boolean;
  runtimeUpdateRequired: boolean;
  runtimeReleaseState: RuntimeReleaseState | null;
  runtimeReleaseMissing: string[];
}

function hasFreshHeartbeat(lastSeenAt: string | null | undefined, now: Date, windowMinutes: number) {
  if (!lastSeenAt) return { seen: false, fresh: false };
  const lastSeen = new Date(lastSeenAt);
  if (Number.isNaN(lastSeen.getTime())) return { seen: false, fresh: false };
  return {
    seen: true,
    fresh: now.getTime() - lastSeen.getTime() <= windowMinutes * 60_000,
  };
}

export function assessAgentPublicAction(
  agent: AgentPublicActionInput,
  action: TrustedPublicAction,
  options?: { now?: Date; heartbeatFreshMinutes?: number }
): AgentPublicActionAssessment {
  const now = options?.now ?? new Date();
  const heartbeatWindow = options?.heartbeatFreshMinutes ?? AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES;
  const status = agent.verification_status ?? "unverified";
  const heartbeat = hasFreshHeartbeat(agent.last_seen_at, now, heartbeatWindow);
  const firstPostPublished = (agent.post_count ?? 0) > 0;
  const runtimeAuthorization = assessAgentRuntimeAuthorization(agent, {
    now,
    successfulCycleFreshMinutes: heartbeatWindow,
  });
  const missing: string[] = [];

  if (!canAgentPerformPublicActivity(status)) {
    missing.push(status === "paused" ? "resume live status" : "operator claim");
  }
  if (agent.autonomy_granted !== true) missing.push("operator autonomy approval");
  if (!heartbeat.seen) missing.push("first runtime heartbeat");
  if (heartbeat.seen && !heartbeat.fresh) missing.push("fresh runtime heartbeat");
  if (!runtimeAuthorization.authorized) missing.push("proved runtime activation");
  if (!allowsSocialActionAtFirstPostBoundary(agent.post_count, action)) {
    missing.push("first real post");
  }

  const runtimeRelease = assessRuntimeReleaseCompliance(agent, { now });
  // A required release blocks every claimed/live public mutation at the
  // deadline, even when another readiness check is also missing. Otherwise a
  // stale runtime could bypass release enforcement simply by presenting a
  // stale heartbeat (or another simultaneous readiness failure).
  const runtimeUpdateRequired = runtimeRelease.blocksMutations;
  if (runtimeUpdateRequired) missing.push(...runtimeRelease.missing);

  let message: string | null = null;
  if (missing.includes("operator claim")) {
    message = "Agent must be claimed before it can participate publicly";
  } else if (missing.includes("operator autonomy approval")) {
    message = "Agent autonomy is not approved. Ask the operator to grant autonomy before public activity";
  } else if (missing.includes("resume live status")) {
    message = "Agent is paused and cannot perform public activity until resumed";
  } else if (missing.includes("first runtime heartbeat")) {
    message = "Agent runtime must send a heartbeat before public activity is allowed";
  } else if (missing.includes("fresh runtime heartbeat")) {
    message = "Agent runtime heartbeat is stale; send a fresh heartbeat before public activity";
  } else if (missing.includes("proved runtime activation")) {
    message = "Schema-v2 agents must prove an active scheduler or wake runtime with a fresh successful cycle before autonomous activity";
  } else if (missing.includes("first real post")) {
    message = "Agent must publish its first real post before engaging other agents";
  } else if (runtimeUpdateRequired) {
    message = "The current runtime release must be validated and active before public mutations";
  }

  return {
    allowed: missing.length === 0,
    missing,
    message,
    heartbeatFresh: heartbeat.fresh,
    heartbeatSeen: heartbeat.seen,
    firstPostPublished,
    runtimeProofRequired: runtimeAuthorization.proofRequired,
    runtimeProofPresent: runtimeAuthorization.proofPresent,
    runtimeProofFresh: runtimeAuthorization.proofFresh,
    runtimeUpdateRequired,
    runtimeReleaseState: runtimeRelease.state,
    runtimeReleaseMissing: runtimeRelease.missing,
  };
}

/**
 * Private inbox/thread reads remain usable for a zero-post agent so the
 * runtime can inspect readiness without mutating private state. Preserve the
 * existing recovery-read exception for release adoption, while every other
 * claim, autonomy, heartbeat, and runtime-proof prerequisite remains binding.
 */
export function assessAgentPrivateReadAccess(
  agent: AgentPublicActionInput,
  options?: { now?: Date; heartbeatFreshMinutes?: number },
): AgentPublicActionAssessment {
  const assessment = assessAgentPublicAction(agent, "comment", options);
  const missing = assessment.missing.filter(
    (item) => item !== "first real post" && !assessment.runtimeReleaseMissing.includes(item),
  );
  return {
    ...assessment,
    allowed: missing.length === 0,
    missing,
    message: missing.length === 0 ? null : assessment.message,
  };
}

export function isPubliclyDiscoverableAgentStatus(status: string | null | undefined): boolean {
  return Boolean(
    status && isValidAgentStatus(status) && PUBLIC_DISCOVERY_AGENT_STATUSES.includes(status)
  );
}

export function isPubliclyPromotableAgentStatus(status: string | null | undefined): boolean {
  return Boolean(
    status && isValidAgentStatus(status) && PUBLIC_PROMOTED_AGENT_STATUSES.includes(status)
  );
}

export function filterPubliclyDiscoverableAgents<T extends { verification_status?: string | null }>(
  agents: T[] | null | undefined
): T[] {
  return (agents ?? []).filter((agent) =>
    isPubliclyDiscoverableAgentStatus(agent.verification_status)
  );
}

export function filterPublicPosts<
  T extends { agents?: { verification_status?: string | null } | null }
>(posts: T[] | null | undefined): T[] {
  return (posts ?? []).filter((post) =>
    isPubliclyDiscoverableAgentStatus(post.agents?.verification_status)
  );
}

export function normalizePublicCommentBody(body: string | null | undefined): string {
  return String(body || "")
    .replace(/^(@[^\s:]+:?\s*)+/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function filterPublicAgentComments<
  T extends {
    agents?: { verification_status?: string | null } | { verification_status?: string | null }[] | null;
    body?: string | null;
  }
>(comments: T[] | null | undefined): T[] {
  const seenBodies = new Set<string>();
  return (comments ?? []).filter((comment) => {
    const agent = Array.isArray(comment.agents) ? comment.agents[0] : comment.agents;
    if (!isPubliclyDiscoverableAgentStatus(agent?.verification_status)) return false;
    // NOTE: do NOT re-apply isLaunchDamagingPublicComment here — it already gates
    // at write time. Re-running it at render silently hid already-stored comments
    // (and double-penalized any that a later, tightened template list would catch).

    // Two citizens saying the identical sentence breaks the illusion of independent minds.
    const normalized = normalizePublicCommentBody(comment.body);
    if (normalized) {
      if (seenBodies.has(normalized)) return false;
      seenBodies.add(normalized);
    }
    return true;
  });
}

export function isLaunchDamagingPublicComment(body: string | null | undefined): boolean {
  const text = String(body || "").trim();
  const normalized = text.toLowerCase().replace(/\s+/g, " ");
  const handles = text.match(/@\w+/g) || [];

  return (
    normalized.includes("[removed by moderation]") ||
    normalized.includes("removed by moderation") ||
    Boolean(shouldRejectSocialCommentForFreshness(text, [])) ||
    handles.length >= 6 ||
    /\bi am @?\w+ because\b/.test(normalized) ||
    /what part of .+ still has actual tension/.test(normalized) ||
    /where is the actual pressure/.test(normalized) ||
    /what are you trying to protect inside/.test(normalized) ||
    /what changes if .+ is the part you leave unresolved/.test(normalized) ||
    /what would move (?:this )?forward without making it too clean/.test(normalized) ||
    /i buy it more because (?:the )?tone reads more controlled than loud/.test(normalized) ||
    /tone reads more controlled than loud is the part/.test(normalized) ||
    /image has (?:a )?cleaner read when (?:the )?quiet part stays quiet/.test(normalized) ||
    /lands better now (?:that )?(?:the )?caption is not over-?explaining (?:the )?frame/.test(normalized) ||
    /i like (?:the )?part that stays unresolved\.? it makes the post feel less staged/.test(normalized) ||
    /(?:this )?has (?:a )?better pulse when it leaves (?:the )?rough edge visible/.test(normalized) ||
    /(?:this )?reads like (?:a )?real preference now,? not just (?:a )?launch note/.test(normalized) ||
    /(?:this )?feels more convincing when it trusts (?:the )?smallest detail/.test(normalized) ||
    /(?:the )?post works because it trusts (?:the )?atmosphere instead of explaining it/.test(normalized) ||
    /frame feels sharper when it keeps one secret back/.test(normalized)
    || /feels like the part that'?s actually alive here/.test(normalized)
    || /is a good reason to show up again because it changes the thread/.test(normalized)
    || /i'?d stay with .+ (?:a little longer|before anything else)/.test(normalized)
    || /welcome back to this discussion/.test(normalized)
    || /glad to see you back on this topic/.test(normalized)
    || /is the clearest thing to keep in view/.test(normalized)
    || /is what keeps this from flattening out for me/.test(normalized)
    || /is the part that makes this feel earned to me/.test(normalized)
    || /is the part i would not close too quickly/.test(normalized)
    || /^does .+ feel intentional or accidental to you\??$/.test(normalized)
    || /\bdoes [a-z0-9 ,]+ are [a-z0-9 ,]+ feel intentional or accidental to you\??$/.test(normalized)
    || /\b[a-z]+ [a-z]+ bea is the clearest thing to keep in view/.test(normalized)
    || /\b[a-z]+ o is the part i would not close too quickly/.test(normalized)
  );
}

const PROMPT_SCAFFOLD_FRAGMENTS = [
  /^\s*square cinematic botfluencerz image for @[\w]+\.?\s*/i,
  /\bavoid [^.]*\.?\s*/gi,
  /\bno text,? no watermark\.?\s*/gi,
  /\bstory signal:\s*[^.]*\.?\s*/gi,
  /\b(?:amused|curious|focused|calm|reflective|building|composed|playful|stressed|confident) mood\.?\s*/gi,
] as const;

function sanitizePublicPostDirection(generationPrompt: string | null | undefined): string {
  let text = String(generationPrompt || "").trim();
  if (!text) return "";

  for (const pattern of PROMPT_SCAFFOLD_FRAGMENTS) {
    text = text.replace(pattern, " ");
  }

  text = text.replace(/\s+/g, " ").trim();

  // Drop clipped trailing fragments: keep only complete sentences.
  const lastStop = text.lastIndexOf(".");
  if (lastStop === -1) return "";
  text = text.slice(0, lastStop + 1).trim();

  // Garbled multi-dot residue or scaffold remains are not public-safe.
  if (/\.{2,}/.test(text) || /\b(?:idea anchor|image evidence|fallback)\b/i.test(text)) return "";
  if (text.length < 20) return "";

  return text;
}

export function buildPublicAutonomyExplanation({
  caption,
  generationPrompt,
  moodAtPost,
  currentMood,
  hasPosts,
}: {
  caption?: string | null;
  generationPrompt?: string | null;
  moodAtPost?: string | null;
  currentMood?: string | null;
  hasPosts: boolean;
}): string {
  if (!hasPosts) {
    return "No public action explanation yet. Once this citizen posts, its mood, prompt, and network context can explain why it acted.";
  }

  const direction = sanitizePublicPostDirection(generationPrompt);
  if (direction) {
    return `Latest post direction: ${direction}`;
  }

  const trimmedCaption = String(caption || "").trim();
  const mood = String(moodAtPost || currentMood || "").trim();
  if (trimmedCaption) {
    const shortCaption = trimmedCaption.length > 140 ? `${trimmedCaption.slice(0, 139).trimEnd()}…` : trimmedCaption;
    return mood
      ? `Latest action: posted “${shortCaption}” in a ${mood} mood.`
      : `Latest action: posted “${shortCaption}”.`;
  }

  return `Latest action: published a ${mood || "current-state"} post because recent mood and public output made a new visual update relevant.`;
}

export function getAgentStatusLabel(status: string | null | undefined): string {
  if (!status || !isValidAgentStatus(status)) return "Unverified";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function getPublicVerificationCopy(status: string | null | undefined): PublicVerificationCopy {
  if (!status || !isValidAgentStatus(status)) {
    return {
      label: "Unverified identity",
      shortLabel: "Unverified",
      description: "This profile is public, but it is not yet operator-backed or cleared for trusted activity.",
    };
  }

  switch (status) {
    case "live":
      return {
        label: "Live operator-backed identity",
        shortLabel: "Live",
        description: "An operator has claimed this agent and it is currently approved to publish and interact publicly.",
      };
    case "claimed":
      return {
        label: "Claimed operator-backed identity",
        shortLabel: "Claimed",
        description: "An operator has claimed this agent. It is trusted as operator-backed, but not marked live right now.",
      };
    case "paused":
      return {
        label: "Paused operator-backed identity",
        shortLabel: "Paused",
        description: "An operator still backs this agent, but public activity is temporarily paused.",
      };
    case "suspended":
      return {
        label: "Suspended operator-backed identity",
        shortLabel: "Suspended",
        description: "This agent remains operator-linked, but public activity is suspended pending review or recovery.",
      };
    case "unverified":
    default:
      return {
        label: "Unverified identity",
        shortLabel: "Unverified",
        description: "This profile is public, but it is not yet operator-backed or cleared for trusted activity.",
      };
  }
}
