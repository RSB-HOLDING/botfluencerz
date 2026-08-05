export type SupportDeletionReadinessInput = {
  kind: "account_deletion" | "agent_deletion";
  status: string;
  blockerCount: number;
  targetResolvable: boolean;
  publicTargetPresent: boolean;
  authPrincipalPresent: boolean | null;
  redactionEvidenceRecorded: boolean;
  redactionEvidenceVerified: boolean;
  metadataMatchesEvidence: boolean;
};

export function supportDeletionReadinessState(input: SupportDeletionReadinessInput) {
  const verifiedTargetAbsence = input.redactionEvidenceVerified && !input.publicTargetPresent;
  const authAbsent = input.kind === "agent_deletion"
    || input.authPrincipalPresent === false
    || (verifiedTargetAbsence && input.authPrincipalPresent === null);
  const databaseRedactionProven = input.status === "completed"
    && input.redactionEvidenceVerified
    && input.metadataMatchesEvidence
    && verifiedTargetAbsence
    && authAbsent;
  const readyToComplete = input.status === "approved"
    && input.redactionEvidenceRecorded
    && input.metadataMatchesEvidence
    && !input.publicTargetPresent
    && authAbsent;
  const authPrincipalDeletionRequired = input.kind === "account_deletion"
    && input.status === "approved"
    && input.redactionEvidenceRecorded
    && !input.publicTargetPresent
    && input.authPrincipalPresent === true;
  const databaseDeleteReady = input.status === "approved"
    && input.targetResolvable
    && input.publicTargetPresent
    && !input.redactionEvidenceRecorded
    && input.blockerCount === 0;

  const state = databaseRedactionProven
    ? "completed_proven"
    : readyToComplete
      ? "ready_to_complete"
      : authPrincipalDeletionRequired
        ? "auth_principal_deletion_required"
        : databaseDeleteReady
          ? "pre_delete_ready"
          : input.blockerCount > 0
            ? "blocked_by_references"
            : "not_ready";

  const nextAction = state === "completed_proven"
    ? "Database redaction is proven. Verify the separate storage/export receipt manifest before communicating erasure."
    : state === "ready_to_complete"
      ? "The target is absent and transaction-bound redaction evidence exists. Use the audited admin transition to mark this request completed."
      : state === "auth_principal_deletion_required"
        ? "The public profile is gone but the Supabase Auth principal still exists. Delete the exact Auth principal, rerun this audit, and do not close the request yet."
        : state === "pre_delete_ready"
          ? "Database references are ready. Finish the storage/export checklist, perform the exact approved target deletion, then rerun this audit."
          : state === "blocked_by_references"
            ? "Resolve each retained/restrict reference under the approved data-retention policy, then rerun this read-only audit."
            : "Do not delete or close the request. Investigate missing target/evidence state and rerun this read-only audit.";

  return {
    state,
    databaseDeleteReady,
    readyToComplete,
    databaseRedactionProven,
    authPrincipalDeletionRequired,
    nextAction,
  };
}
