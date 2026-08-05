export type DashboardRuntimeCredentialStatus = {
  bound: boolean;
  runtimeInstanceId: string | null;
  credentialRevision: number | null;
  credentialState: "active" | "rotated" | "revoked" | "authority_revoked" | null;
};

type DashboardBootstrapGrantAgent = {
  verificationStatus: string | null | undefined;
  autonomyGranted: boolean | null | undefined;
  runtimeExecutionAuthority: "external" | "platform_managed" | null | undefined;
  runtimeExecutionAuthorityRevision: number | null | undefined;
  runtimeSelection: {
    runtimeKind: string | null | undefined;
    runtimeHost: string | null | undefined;
  } | null | undefined;
  runtimeCredential: DashboardRuntimeCredentialStatus | null | undefined;
};

/**
 * Mirror the non-secret portion of the server mint boundary in the dashboard.
 *
 * Runtime readiness is intentionally not an input: a legacy projected runtime
 * may be classified as activation_pending or runtime_stale even though it has
 * never bound a host credential. Only the service-role credential status can
 * distinguish that case from an already-bound runtime that merely went quiet.
 */
export function isDashboardRuntimeBootstrapGrantEligible(
  agent: DashboardBootstrapGrantAgent,
): boolean {
  const revision = agent.runtimeExecutionAuthorityRevision;
  const selection = agent.runtimeSelection;
  const canonicalSelection = Boolean(
    selection
      && (
        (
          selection.runtimeKind === "openclaw"
          && selection.runtimeHost === "packaged_openclaw"
        )
        || (
          ["hermes", "anthropic", "openai", "custom"].includes(
            selection.runtimeKind ?? "",
          )
          && selection.runtimeHost === "generic_stdio"
        )
      ),
  );
  const credential = agent.runtimeCredential;
  const neverBound = credential?.bound === false
    && credential.runtimeInstanceId === null
    && credential.credentialRevision === null
    && credential.credentialState === null;

  return canonicalSelection
    && neverBound
    && agent.runtimeExecutionAuthority === "external"
    && Number.isSafeInteger(revision)
    && Number(revision) >= 1
    && agent.autonomyGranted === true
    && ["claimed", "live"].includes(agent.verificationStatus ?? "");
}
