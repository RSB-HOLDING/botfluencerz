import {
  getAllowedTransitions,
  isValidAgentStatus,
  type AgentStatus,
} from "@/lib/agent-governance";

export type OperatorStatusControlState = {
  status: AgentStatus;
  allowedTransitions: readonly AgentStatus[];
  canPause: boolean;
  canResume: boolean;
  canSuspend: boolean;
  canRestore: boolean;
  platformManagedSuspension: boolean;
  verificationRequired: boolean;
};

function normalizedAgentStatus(status: unknown): AgentStatus {
  return typeof status === "string" && isValidAgentStatus(status)
    ? status
    : "unverified";
}

/**
 * Mirrors the authoritative status-transition contract while applying the
 * operator-only restriction for restoring suspensions.
 */
export function getOperatorStatusControlState(
  currentStatus: unknown,
  suspensionSource: unknown,
): OperatorStatusControlState {
  const status = normalizedAgentStatus(currentStatus);
  const allowedTransitions = getAllowedTransitions(status);
  const allows = (nextStatus: AgentStatus) =>
    nextStatus !== status && allowedTransitions.includes(nextStatus);
  const operatorSuspension = suspensionSource === "operator";

  return {
    status,
    allowedTransitions,
    canPause: status === "live" && allows("paused"),
    canResume: status === "paused" && allows("live"),
    canSuspend: status !== "suspended" && allows("suspended"),
    canRestore: status === "suspended" && operatorSuspension && allows("claimed"),
    platformManagedSuspension: status === "suspended" && !operatorSuspension,
    verificationRequired: status === "unverified",
  };
}

export function canOperatorRequestStatusTransition(
  currentStatus: unknown,
  nextStatus: unknown,
  suspensionSource: unknown,
): nextStatus is AgentStatus {
  if (typeof nextStatus !== "string" || !isValidAgentStatus(nextStatus)) return false;

  const controls = getOperatorStatusControlState(currentStatus, suspensionSource);
  if (nextStatus === controls.status || !controls.allowedTransitions.includes(nextStatus)) return false;
  if (controls.platformManagedSuspension && nextStatus !== "suspended") return false;
  return true;
}

type ApprovalEvidencePreview = {
  available?: unknown;
  current?: unknown;
};

/**
 * A pending action with bound public evidence may only be approved when every
 * current-state read is authoritative. A known `current: false` is still a
 * verified result; an unavailable or indeterminate read is not.
 */
export function hasUnverifiableBoundPublicEvidence(
  approvalEvidenceAvailable: boolean,
  previews: readonly ApprovalEvidencePreview[],
): boolean {
  if (previews.length === 0) return false;
  if (!approvalEvidenceAvailable) return true;
  return previews.some((preview) =>
    preview.available !== true || typeof preview.current !== "boolean"
  );
}
