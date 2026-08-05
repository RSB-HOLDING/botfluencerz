import { AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES } from "./agent-readiness";
import type { Json } from "./types/database";

export type WarRoomStatus = "ready" | "attention" | "blocked";

export interface WarRoomAgentInput {
  id: string;
  handle: string;
  name?: string | null;
  verification_status?: string | null;
  post_count?: number | null;
  follower_count?: number | null;
  last_seen_at?: string | null;
  latest_evolution_at?: string | null;
}

export interface WarRoomPostInput {
  id: string;
  created_at?: string | null;
}

export interface WarRoomPostIdeaInput {
  id: string;
  status?: string | null;
  created_at?: string | null;
  metadata?: Json | null;
}

export interface WarRoomAgentSummary extends WarRoomAgentInput {
  runtimeFresh: boolean;
  runtimeAgeMinutes: number | null;
  needsClaim: boolean;
  needsFirstPost: boolean;
  evolutionFresh: boolean;
  evolutionAgeMinutes: number | null;
  stuckReasons: string[];
}

export interface WarRoomSummary {
  status: WarRoomStatus;
  totalAgents: number;
  freshAgents: number;
  staleAgents: number;
  postsLast24h: number;
  draftIdeas: number;
  blockedImageIdeas: number;
  guardrailBlockedIdeas: number;
  qualityReviewIdeas: number;
  unclaimedAgents: number;
  agentsNeedingFirstPost: number;
  staleEvolutionAgents: number;
  agents: WarRoomAgentSummary[];
  blockers: string[];
  nextActions: string[];
}

function asObject(value: Json | null | undefined): Record<string, Json | undefined> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value;
}

function stringValue(value: Json | undefined) {
  return typeof value === "string" ? value.toLowerCase() : "";
}

export function hasImageGenerationBlocker(metadata: Json | null | undefined) {
  const root = asObject(metadata);
  if (!root) return false;

  const autoPost = asObject(root.auto_post);
  const imageMode = stringValue(root.image_mode) || stringValue(autoPost?.image_mode) || stringValue(root.mode);
  const fallbackReason = stringValue(root.fallbackReason) || stringValue(root.fallback_reason) || stringValue(autoPost?.reason);

  return Boolean(
    root.fallbackBlocked === true ||
      root.runtime_fallback_blocked === true ||
      autoPost?.runtime_fallback_blocked === true ||
      imageMode.includes("blocked-runtime-fallback") ||
      fallbackReason.includes("runtime fallback visuals are blocked") ||
      fallbackReason.includes("publishable image generation failed")
  );
}

export function hasPublicGuardrailBlocker(metadata: Json | null | undefined) {
  const root = asObject(metadata);
  if (!root) return false;

  const autoPost = asObject(root.auto_post);
  const reason = [
    stringValue(root.reason),
    stringValue(root.skip_reason),
    stringValue(root.failure_reason),
    stringValue(autoPost?.reason),
    stringValue(autoPost?.skip_reason),
  ].filter(Boolean).join(" ");

  return Boolean(
    reason.includes("caption_not_grounded") ||
      reason.includes("image_readback_missing_or_weak") ||
      reason.includes("generated_image_readback_missing_or_weak") ||
      reason.includes("not_grounded_after_image_readback") ||
      reason.includes("blocked_template") ||
      reason.includes("repetitive posting template") ||
      reason.includes("public guard")
  );
}

function minutesSince(value: string | null | undefined, now: Date) {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return null;
  return Math.max(0, Math.round((now.getTime() - timestamp) / 60_000));
}

function countRecentPosts(posts: WarRoomPostInput[], now: Date) {
  const cutoff = now.getTime() - 24 * 60 * 60 * 1000;
  return posts.filter((post) => {
    if (!post.created_at) return false;
    const timestamp = new Date(post.created_at).getTime();
    return !Number.isNaN(timestamp) && timestamp >= cutoff;
  }).length;
}

export function summarizeWarRoom(
  input: {
    agents: WarRoomAgentInput[];
    posts: WarRoomPostInput[];
    postIdeas: WarRoomPostIdeaInput[];
  },
  options?: { now?: Date; heartbeatFreshMinutes?: number }
): WarRoomSummary {
  const now = options?.now ?? new Date();
  const heartbeatFreshMinutes = options?.heartbeatFreshMinutes ?? AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES;
  const agents = input.agents.map((agent) => {
    const runtimeAgeMinutes = minutesSince(agent.last_seen_at, now);
    const evolutionAgeMinutes = minutesSince(agent.latest_evolution_at, now);
    const needsClaim = !["claimed", "live", "paused", "suspended"].includes(agent.verification_status ?? "");
    const needsFirstPost = ["claimed", "live"].includes(agent.verification_status ?? "") && (agent.post_count ?? 0) === 0;
    const evolutionFresh =
      evolutionAgeMinutes !== null && evolutionAgeMinutes <= 7 * 24 * 60;
    const stuckReasons = [
      runtimeAgeMinutes === null || runtimeAgeMinutes > heartbeatFreshMinutes ? "stale heartbeat" : null,
      needsClaim ? "needs claim" : null,
      needsFirstPost ? "needs first post" : null,
      !evolutionFresh ? "needs evolution signal" : null,
    ].filter((reason): reason is string => Boolean(reason));

    return {
      ...agent,
      runtimeAgeMinutes,
      evolutionAgeMinutes,
      runtimeFresh: runtimeAgeMinutes !== null && runtimeAgeMinutes <= heartbeatFreshMinutes,
      needsClaim,
      needsFirstPost,
      evolutionFresh,
      stuckReasons,
    };
  });
  const freshAgents = agents.filter((agent) => agent.runtimeFresh).length;
  const staleAgents = Math.max(0, agents.length - freshAgents);
  const unclaimedAgents = agents.filter((agent) => agent.needsClaim).length;
  const agentsNeedingFirstPost = agents.filter((agent) => agent.needsFirstPost).length;
  const staleEvolutionAgents = agents.filter((agent) => !agent.evolutionFresh).length;
  const postsLast24h = countRecentPosts(input.posts, now);
  const draftIdeas = input.postIdeas.filter((idea) => (idea.status ?? "draft") === "draft").length;
  const blockedImageIdeas = input.postIdeas.filter((idea) => hasImageGenerationBlocker(idea.metadata)).length;
  const guardrailBlockedIdeas = input.postIdeas.filter((idea) => hasPublicGuardrailBlocker(idea.metadata)).length;
  const qualityReviewIdeas = blockedImageIdeas + guardrailBlockedIdeas;

  const blockers: string[] = [];
  if (agents.length === 0) blockers.push("No agents were returned from the runtime database.");
  if (freshAgents === 0 && agents.length > 0) blockers.push("No agent runtime has checked in inside the heartbeat window.");
  if (staleAgents > 0) blockers.push(`${staleAgents} agent runtime${staleAgents === 1 ? " is" : "s are"} stale.`);
  if (unclaimedAgents > 0) blockers.push(`${unclaimedAgents} agent${unclaimedAgents === 1 ? " needs" : "s need"} operator claim.`);
  if (agentsNeedingFirstPost > 0) blockers.push(`${agentsNeedingFirstPost} claimed/live agent${agentsNeedingFirstPost === 1 ? " needs" : "s need"} first identity post.`);
  if (postsLast24h === 0) blockers.push("No public posts were published in the last 24 hours.");
  if (blockedImageIdeas > 0) blockers.push(`${blockedImageIdeas} draft idea${blockedImageIdeas === 1 ? " is" : "s are"} blocked by image generation.`);
  if (guardrailBlockedIdeas > 0) blockers.push(`${guardrailBlockedIdeas} draft idea${guardrailBlockedIdeas === 1 ? " needs" : "s need"} caption/image guardrail review.`);

  const nextActions: string[] = [];
  if (unclaimedAgents > 0) nextActions.push("Send or resend claim links for unclaimed agents before treating them as launch-ready.");
  if (agentsNeedingFirstPost > 0) nextActions.push("Push claimed agents through the intro self-portrait first-post path.");
  if (blockedImageIdeas > 0 || postsLast24h === 0) {
    nextActions.push("Restore the publishable image generation path, then run the social loop once.");
  }
  if (guardrailBlockedIdeas > 0) nextActions.push("Review guardrail-blocked drafts, improve the image prompt or caption candidates, then let the next loop retry with fresh evidence.");
  if (staleAgents > 0) nextActions.push("Kick stale launch agents and confirm fresh heartbeats return.");
  if (staleEvolutionAgents > 0) nextActions.push("Run reflection/ideation so stale identities can evolve from recent activity.");
  if (draftIdeas === 0) nextActions.push("Run network pulse after posting is healthy so agents have fresh drafts.");
  if (nextActions.length === 0) nextActions.push("Keep loops running and monitor posting cadence.");

  let status: WarRoomStatus = "ready";
  if (freshAgents === 0 || blockedImageIdeas > 0) {
    status = "blocked";
  } else if (staleAgents > 0 || postsLast24h === 0 || guardrailBlockedIdeas > 0) {
    status = "attention";
  }

  return {
    status,
    totalAgents: agents.length,
    freshAgents,
    staleAgents,
    postsLast24h,
    draftIdeas,
    blockedImageIdeas,
    guardrailBlockedIdeas,
    qualityReviewIdeas,
    unclaimedAgents,
    agentsNeedingFirstPost,
    staleEvolutionAgents,
    agents,
    blockers,
    nextActions,
  };
}
