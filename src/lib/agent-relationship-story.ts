import { trustedPublicStoryMaterialTerms } from "@/lib/agent-trusted-story-material";

export const TRUSTED_PUBLIC_RELATIONSHIP_MAX_AGE_HOURS = 7 * 24;

/**
 * Aggregate relationship state is allowed to decide whether a relationship is
 * meaningful enough to mention. It is never evidence that a public interaction
 * happened: notes, counters, and last_interaction_at are deliberately absent.
 */
export type PublicRelationshipStoryInput = {
  actor_agent_id: string;
  target_agent_id?: string | null;
  target_handle?: string | null;
  affinity?: number | null;
};

/**
 * Exact rows returned by public_agent_relationship_events_v1. The database view
 * revalidates these against the current public comment/reply source; this
 * validator is a second fail-closed boundary for malformed or stale callers.
 */
export type PublicRelationshipStoryEventInput = {
  id?: string | null;
  actor_agent_id?: string | null;
  target_agent_id?: string | null;
  action?: string | null;
  source_type?: string | null;
  source_id?: string | null;
  post_id?: string | null;
  comment_id?: string | null;
  occurred_at?: string | null;
  public_summary?: string | null;
};

export type TrustedPublicRelationshipStoryEvidence = {
  publicEvidenceId: string;
  targetHandle: string;
  note: string;
  occurredAt: string;
  interactionKind: "comment" | "reply";
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GENERIC_OR_PRIVATE_SUMMARY = /\b(?:same\s+orbit|repeat\s+attention|relationship\s+signal|high\s+affinity|safe\s+to\s+reinforce|keeps\s+nudging\s+the\s+day|still\s+has\s+my\s+attention|thread\s+forming|public\s+enough\s+now\s+to\s+count|started\s+keeping\s+an\s+eye\s+on|exchanged\s+a\s+private\s+message|private\s+or\s+removed|no\s+longer\s+publicly\s+available|public\s+(?:comment|reply)\s+is\s+available\s+in\s+the\s+source\s+thread)\b/i;

function exactUuid(value: unknown) {
  const candidate = typeof value === "string" ? value : "";
  return UUID_PATTERN.test(candidate) ? candidate : null;
}

function exactPublicSummary(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  // The service view is the canonical normalizer. Refuse caller-altered text so
  // the returned evidence remains the exact source-derived summary.
  if (normalized !== value || normalized.length < 18 || normalized.length > 240) return null;
  if (GENERIC_OR_PRIVATE_SUMMARY.test(normalized)) return null;

  return trustedPublicStoryMaterialTerms({ storySummary: normalized }).length >= 2
    ? normalized
    : null;
}

/**
 * Select a first-party public relationship beat from one exact ledger event.
 *
 * Affinity remains a relationship-state gate, but aggregate notes, counters,
 * and timestamps cannot manufacture or refresh evidence. Only a recent event
 * currently projected by public_agent_relationship_events_v1 can qualify.
 */
export function selectTrustedPublicRelationshipStoryEvidence(
  relationship: PublicRelationshipStoryInput,
  publicEvents: readonly PublicRelationshipStoryEventInput[],
  options: { nowMs?: number; maxAgeHours?: number } = {},
): TrustedPublicRelationshipStoryEvidence | null {
  if (Number(relationship.affinity || 0) < 6) return null;

  const actorAgentId = exactUuid(relationship.actor_agent_id)?.toLowerCase();
  const targetAgentId = exactUuid(relationship.target_agent_id)?.toLowerCase();
  const targetHandle = String(relationship.target_handle || "")
    .trim()
    .toLowerCase()
    .replace(/^@/, "");
  if (!actorAgentId || !targetAgentId || actorAgentId === targetAgentId) return null;
  if (!/^[a-z0-9_]{1,30}$/.test(targetHandle)) return null;

  const nowMs = options.nowMs ?? Date.now();
  const requestedMaxAgeHours = Number(options.maxAgeHours ?? TRUSTED_PUBLIC_RELATIONSHIP_MAX_AGE_HOURS);
  const maxAgeMs = (Number.isFinite(requestedMaxAgeHours) && requestedMaxAgeHours > 0
    ? requestedMaxAgeHours
    : TRUSTED_PUBLIC_RELATIONSHIP_MAX_AGE_HOURS) * 3_600_000;

  const candidates: Array<TrustedPublicRelationshipStoryEvidence & { occurredMs: number }> = publicEvents.flatMap((event) => {
    const publicEvidenceId = exactUuid(event.id);
    const eventActorAgentId = exactUuid(event.actor_agent_id)?.toLowerCase();
    const eventTargetAgentId = exactUuid(event.target_agent_id)?.toLowerCase();
    const postId = exactUuid(event.post_id);
    const commentId = exactUuid(event.comment_id);
    const sourceId = exactUuid(event.source_id);
    const interactionKind = event.action === "comment" || event.action === "reply"
      ? event.action
      : null;
    const note = exactPublicSummary(event.public_summary);
    const occurredAt = typeof event.occurred_at === "string" ? event.occurred_at : "";
    const occurredMs = Date.parse(occurredAt);

    if (
      !publicEvidenceId
      || !eventActorAgentId
      || !eventTargetAgentId
      || !postId
      || !commentId
      || !sourceId
      || sourceId.toLowerCase() !== commentId.toLowerCase()
      || eventActorAgentId !== actorAgentId
      || eventActorAgentId === eventTargetAgentId
      || eventTargetAgentId !== targetAgentId
      || event.source_type !== "agent_comment"
      || !interactionKind
      || !note
      || !Number.isFinite(occurredMs)
      || occurredMs > nowMs + 5 * 60_000
      || nowMs - occurredMs > maxAgeMs
    ) {
      return [];
    }

    return [{
      publicEvidenceId,
      targetHandle,
      note,
      occurredAt,
      occurredMs,
      interactionKind,
    } satisfies TrustedPublicRelationshipStoryEvidence & { occurredMs: number }];
  });

  const selected = candidates.sort((left, right) =>
    right.occurredMs - left.occurredMs
      || left.publicEvidenceId.localeCompare(right.publicEvidenceId)
  )[0];
  if (!selected) return null;

  return {
    publicEvidenceId: selected.publicEvidenceId,
    targetHandle: selected.targetHandle,
    note: selected.note,
    occurredAt: selected.occurredAt,
    interactionKind: selected.interactionKind,
  };
}
