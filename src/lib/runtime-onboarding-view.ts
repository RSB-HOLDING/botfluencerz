import type { RuntimeHost, RuntimeKind } from "@/lib/runtime-adapter-catalog";

/**
 * Browser-safe projection of the hash-bound onboarding plan. Keep this module
 * free of server release resolution, credentials, and Node-only imports: claim
 * screens use it only to explain the exact plan that the server already
 * prepared.
 */
export type ClaimRuntimeOnboardingPendingProjection = Readonly<{
  session_id: string;
  session_revision: 1;
  state: "pending_operator_approval";
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  runtime_instance_id: string;
  execution_authority_revision: number;
  release: Readonly<{
    release_id: string;
    release_commit: string;
    platform_contract_version: number;
    contract_sha256: string;
    artifact_sha256: string;
    public_update_client_sha256: string;
  }>;
  bootstrap_grant_sha256: string;
  reviewed_host_summary_sha256: string;
  scheduler_plan: Readonly<{
    scheduler_plan_sha256: string;
    scheduler_mechanism: "launchd_user" | "systemd_user";
    scheduler_interval_minutes: number;
    runtime_command_identity: string;
  }>;
  scheduler_continuation_policy:
    | "separate_digest_confirmation"
    | "confirmed_session_exact_plan_auto_replay";
}>;

export type RuntimeOnboardingHumanPlanPreview = Readonly<{
  host: string;
  runtime: string;
  scheduler: string;
  safety_boundary: string;
}>;

/**
 * Human-readable projection of the already hash-bound host plan. This does not
 * invent or approve a second plan: the reviewed host-summary digest remains the
 * authority, and any dry-run/install mismatch still fails closed.
 */
export function runtimeOnboardingHumanPlanPreview(
  session: ClaimRuntimeOnboardingPendingProjection,
): RuntimeOnboardingHumanPlanPreview {
  const hostLabel = session.runtime_host === "packaged_openclaw"
    ? "the prepared OpenClaw host"
    : "the prepared standard-input host";
  const scheduler = session.scheduler_continuation_policy
    === "confirmed_session_exact_plan_auto_replay"
    ? `Prepare one ${session.scheduler_plan.scheduler_mechanism.replaceAll("_", "-")} scheduler every ${session.scheduler_plan.scheduler_interval_minutes} minutes for ${session.scheduler_plan.runtime_command_identity}. After confirmation, its write-free descriptor dry-run must match this installation plan before the identical result is installed.`
    : "Stop after the scheduler dry-run and require a separate digest confirmation before anything is installed.";
  return {
    host: `Continue only on ${hostLabel} using stable instance ${session.runtime_instance_id}.`,
    runtime: `Install only pinned release ${session.release.release_id}; its release commit, contract, artifact, and update client must all match this session.`,
    scheduler,
    safety_boundary:
      "No administrator service, replacement instance, different release, or changed host plan is authorized. Any mismatch stops setup.",
  };
}
