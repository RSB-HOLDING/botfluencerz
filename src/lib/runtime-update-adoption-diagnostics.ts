export const RUNTIME_UPDATE_ACK_REJECTION_REASONS = [
  "invalid_body",
  "body_too_large",
  "legacy_runtime_upgrade_required",
  "version_mismatch",
  "state_invalid",
  "runtime_instance_mismatch",
  "runtime_selection_invalid",
  "runtime_selection_mismatch",
  "contract_hash_mismatch",
  "artifact_hash_mismatch",
  "skill_version_below_minimum",
  "runner_version_below_minimum",
  "evidence_incomplete",
  "evidence_invalid",
  "transition_out_of_order",
  "transition_regression",
  "manifest_mismatch",
  "transition_rejected",
] as const;

export type RuntimeUpdateAckRejectionReason =
  (typeof RUNTIME_UPDATE_ACK_REJECTION_REASONS)[number];

export function isLegacyRuntimeUpdateVersionOnlyAckBody(
  value: unknown,
): value is { version: unknown } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value as Record<string, unknown>);
  return keys.length === 1 && keys[0] === "version";
}

export const RUNTIME_UPDATE_EXTERNAL_ADOPTION_STATES = [
  "discovered",
  "staged",
  "validated",
  "adopted",
] as const;

export type RuntimeUpdateExternalAdoptionState =
  (typeof RUNTIME_UPDATE_EXTERNAL_ADOPTION_STATES)[number];

export type RuntimeUpdateNextRequiredState =
  | RuntimeUpdateExternalAdoptionState
  | "complete_healthy_cycle"
  | null;

export function isRuntimeUpdateAckRejectionReason(
  value: unknown,
): value is RuntimeUpdateAckRejectionReason {
  return typeof value === "string"
    && (RUNTIME_UPDATE_ACK_REJECTION_REASONS as readonly string[]).includes(value);
}

export function normalizeRuntimeUpdateExternalAdoptionState(
  value: unknown,
): RuntimeUpdateExternalAdoptionState | null {
  return typeof value === "string"
    && (RUNTIME_UPDATE_EXTERNAL_ADOPTION_STATES as readonly string[]).includes(value)
    ? value as RuntimeUpdateExternalAdoptionState
    : null;
}

export function nextRuntimeUpdateAdoptionState(
  state: string | null | undefined,
): RuntimeUpdateNextRequiredState {
  switch (state) {
    case "discovered":
      return "staged";
    case "staged":
      return "validated";
    case "validated":
      return "adopted";
    case "adopted":
      return "complete_healthy_cycle";
    case "active":
      return null;
    default:
      return "discovered";
  }
}

export function classifyRuntimeUpdateAdoptionRpcError(
  message: string,
): RuntimeUpdateAckRejectionReason {
  if (message.includes("out_of_order")) return "transition_out_of_order";
  if (message.includes("regression")) return "transition_regression";
  if (message.includes("instance_mismatch")) return "runtime_instance_mismatch";
  if (message.includes("runtime_selection_attestation_invalid")) {
    return "runtime_selection_invalid";
  }
  if (message.includes("runtime_selection_attestation_mismatch")) {
    return "runtime_selection_mismatch";
  }
  if (message.includes("manifest_mismatch")) return "manifest_mismatch";
  if (message.includes("validation_evidence_incomplete")) return "evidence_incomplete";
  if (message.includes("runtime_host_installation_evidence_")) {
    return "evidence_incomplete";
  }
  if (message.includes("runtime_external_public_update_client_evidence_required")) {
    return "evidence_incomplete";
  }
  if (message.includes("evidence_invalid")) return "evidence_invalid";
  if (message.includes("minimum_runner_version")) return "runner_version_below_minimum";
  if (message.includes("transition_invalid")) return "state_invalid";
  return "transition_rejected";
}

const REJECTION_MESSAGES: Record<RuntimeUpdateAckRejectionReason, string> = {
  invalid_body: "The adoption request body must be a JSON object.",
  body_too_large: "The adoption request body is too large.",
  legacy_runtime_upgrade_required:
    "This legacy runtime can discover the release, but its operator must install and verify the current runtime_bootstrap CLI bundle before the CLI can submit evidence-backed adoption. Direct updater invocation or hand-authored adoption JSON is not supported.",
  version_mismatch: "The adoption version does not match the current release.",
  state_invalid: "The adoption state is invalid.",
  runtime_instance_mismatch: "The adoption runtime instance does not match the active runtime proof.",
  runtime_selection_invalid:
    "The adoption runtime adapter attestation is missing or noncanonical.",
  runtime_selection_mismatch:
    "The adoption runtime adapter does not match the immutable registration selection.",
  contract_hash_mismatch: "The contract digest does not match the current release.",
  artifact_hash_mismatch: "The artifact digest does not match the current release.",
  skill_version_below_minimum: "The reported skill version is below the current minimum.",
  runner_version_below_minimum: "The reported runner version is below the current minimum.",
  evidence_incomplete: "The required release evidence is incomplete.",
  evidence_invalid: "The release evidence is invalid.",
  transition_out_of_order: "The adoption transition is out of order.",
  transition_regression: "The adoption transition would regress durable state.",
  manifest_mismatch: "The adoption manifest does not match the current release.",
  transition_rejected: "The adoption transition was rejected.",
};

export function runtimeUpdateAckRejectionMessage(
  reason: RuntimeUpdateAckRejectionReason,
) {
  return REJECTION_MESSAGES[reason];
}

export function buildRuntimeUpdateAckDiagnostic(input: {
  reason: RuntimeUpdateAckRejectionReason;
  requestedState?: unknown;
  expectedNextState?: RuntimeUpdateNextRequiredState;
  runtimeInstanceMatches?: boolean | null;
  status: number;
}) {
  return {
    reason_code: input.reason,
    requested_state: normalizeRuntimeUpdateExternalAdoptionState(input.requestedState),
    expected_next_state: input.expectedNextState ?? null,
    runtime_instance_matches:
      typeof input.runtimeInstanceMatches === "boolean"
        ? input.runtimeInstanceMatches
        : null,
    status: input.status,
  } as const;
}

export function buildRuntimeUpdateDeliveryDiagnostic(input: {
  channel: "home" | "heartbeat";
  currentReleaseId: string;
  seenReleaseId?: string | null;
  currentReleaseState?: string | null;
}) {
  return {
    channel: input.channel,
    current_release_id: input.currentReleaseId,
    seen_release_id: input.seenReleaseId ?? null,
    current_release_state: input.currentReleaseState ?? null,
    update_required: true,
  } as const;
}
