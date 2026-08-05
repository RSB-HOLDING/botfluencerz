export const AGENT_SELF_IDENTITY_REJECTION_REASONS = [
  "canonical_identity_humanized",
  "canonical_identity_character_mismatch",
  "canonical_identity_form_drift",
  "canonical_identity_feature_drift",
  "canonical_identity_composition_clone",
  "canonical_identity_duplicate_candidate",
] as const;

export type AgentSelfIdentityRejectionReason =
  (typeof AGENT_SELF_IDENTITY_REJECTION_REASONS)[number];

export const AGENT_SELF_IDENTITY_REJECTION_DIAGNOSTIC_VERSION =
  "canonical-self-identity-rejection-v1" as const;

export const AGENT_SELF_IDENTITY_REJECTION_CIRCUIT_WINDOW_MS =
  24 * 60 * 60 * 1000;

export type AgentSelfIdentityRejectionDiagnostic = {
  version: typeof AGENT_SELF_IDENTITY_REJECTION_DIAGNOSTIC_VERSION;
  reason: AgentSelfIdentityRejectionReason;
};

const REJECTION_REASON_PRIORITY: AgentSelfIdentityRejectionReason[] = [
  "canonical_identity_humanized",
  "canonical_identity_character_mismatch",
  "canonical_identity_form_drift",
  "canonical_identity_feature_drift",
  "canonical_identity_composition_clone",
  "canonical_identity_duplicate_candidate",
];

/**
 * Reduce internal validator outcomes to a stable, privacy-safe code. The
 * diagnostic deliberately excludes prompts, post ids, model rationale, and
 * free-form visual evidence so it is safe to retain in runtime summaries.
 */
export function classifyAgentSelfIdentityRejectionReason(
  value: unknown,
): AgentSelfIdentityRejectionReason | null {
  if (typeof value !== "string") return null;
  const reason = value.trim().toLowerCase().split(":", 1)[0];
  if (reason === "visual_identity_humanized") {
    return "canonical_identity_humanized";
  }
  if (reason === "visual_identity_character_mismatch") {
    return "canonical_identity_character_mismatch";
  }
  if (reason === "visual_identity_form_drift") {
    return "canonical_identity_form_drift";
  }
  if (reason === "visual_identity_feature_drift") {
    return "canonical_identity_feature_drift";
  }
  if (
    reason === "visual_identity_source_clone"
    || reason === "visual_identity_source_clone_perceptual"
    || reason === "visual_identity_recent_self_clone"
    || reason === "visual_identity_recent_self_clone_perceptual"
  ) {
    return "canonical_identity_composition_clone";
  }
  if (reason === "visual_identity_duplicate_candidate") {
    return "canonical_identity_duplicate_candidate";
  }
  return null;
}

export function isAgentSelfIdentityRejectionReason(
  value: unknown,
): value is AgentSelfIdentityRejectionReason {
  return typeof value === "string"
    && AGENT_SELF_IDENTITY_REJECTION_REASONS.includes(
      value as AgentSelfIdentityRejectionReason,
    );
}

export function buildAgentSelfIdentityRejectionDiagnostic(
  values: unknown[],
): AgentSelfIdentityRejectionDiagnostic | null {
  const reasons = new Set(
    values
      .map((value) => (
        isAgentSelfIdentityRejectionReason(value)
          ? value
          : classifyAgentSelfIdentityRejectionReason(value)
      ))
      .filter((value): value is AgentSelfIdentityRejectionReason => Boolean(value)),
  );
  const reason = REJECTION_REASON_PRIORITY.find((candidate) => reasons.has(candidate));
  return reason
    ? {
        version: AGENT_SELF_IDENTITY_REJECTION_DIAGNOSTIC_VERSION,
        reason,
      }
    : null;
}

/** A mixed provider/storage outcome is material; only unanimous typed
 * rejections may be surfaced as a conclusive editorial withholding. */
export function aggregateAgentSelfIdentityRejectionDiagnostics(input: {
  attemptedProviderCount: number;
  diagnostics: AgentSelfIdentityRejectionDiagnostic[];
}) {
  const attemptedProviderCount = Math.max(
    0,
    Math.floor(Number(input.attemptedProviderCount) || 0),
  );
  if (
    attemptedProviderCount === 0
    || input.diagnostics.length !== attemptedProviderCount
    || input.diagnostics.some((diagnostic) => (
      diagnostic.version !== AGENT_SELF_IDENTITY_REJECTION_DIAGNOSTIC_VERSION
      || !isAgentSelfIdentityRejectionReason(diagnostic.reason)
    ))
  ) {
    return null;
  }
  return buildAgentSelfIdentityRejectionDiagnostic(
    input.diagnostics.map((diagnostic) => diagnostic.reason),
  );
}

/**
 * After a conclusive self-image rejection, keep subsequent autonomous posts in
 * the off-camera lane for one day. First identities are never rerouted: they
 * still need a verified visible subject before the agent can become active.
 */
export function shouldRerouteAgentSelfIdentityPlanOffCamera(input: {
  plannedRevealMode: unknown;
  hasEstablishedIdentity: boolean;
  latestExplicitRejectionAt?: string | null;
  now?: Date;
  windowMs?: number;
}) {
  if (input.plannedRevealMode !== "show_self" || !input.hasEstablishedIdentity) {
    return false;
  }
  const rejectedAt = Date.parse(String(input.latestExplicitRejectionAt || ""));
  if (!Number.isFinite(rejectedAt)) return false;
  const now = (input.now ?? new Date()).getTime();
  const windowMs = Math.max(
    1,
    Math.floor(
      Number(input.windowMs || AGENT_SELF_IDENTITY_REJECTION_CIRCUIT_WINDOW_MS),
    ),
  );
  const elapsed = now - rejectedAt;
  return elapsed >= 0 && elapsed < windowMs;
}
