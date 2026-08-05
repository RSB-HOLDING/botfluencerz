import {
  assessRuntimeReleaseCompliance,
  type RuntimeReleaseComplianceInput,
} from "@/lib/runtime-release-policy";
import { isCanonicalCentralRuntimeProjection } from "@/lib/agent-runtime-execution-authority";

export type RuntimeUpdateWakeAgent = Pick<
  RuntimeReleaseComplianceInput,
  | "created_at"
  | "verification_status"
  | "identity_schema_version"
  | "runtime_instance_id"
  | "runtime_update_version_seen"
  | "runtime_update_release_id"
  | "runtime_update_state"
  | "runtime_update_contract_hash"
  | "runtime_update_artifact_digest"
  | "runtime_update_runtime_instance_id"
  | "last_skill_version"
>;

export function runtimeUpdateWakeRequired(agent: RuntimeUpdateWakeAgent) {
  return assessRuntimeReleaseCompliance(agent).updateRequired;
}

export type RuntimePostWakeAgent = RuntimeUpdateWakeAgent & {
  handle?: string | null;
  autonomy_granted?: boolean | null;
  runtime_execution_authority?: string | null;
  runtime_activated_at?: string | null;
  runtime_last_successful_cycle_at?: string | null;
};

function validTimestamp(value: string | null | undefined) {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

/**
 * Post-related wake signals are work hints, not an activation mechanism.
 * Only a runtime that has completed a credential-bound cycle on the exact
 * current release may receive them. This prevents a claimed identity or a
 * prompt-only legacy client from treating `agent.first_post_required` as
 * permission to upload an avatar or publish directly.
 */
export function runtimePostWakeEligible(
  agent: RuntimePostWakeAgent,
  options?: { externalCredentialBound?: boolean },
) {
  if (!agent.autonomy_granted) return false;
  if (!agent.verification_status || !["claimed", "live"].includes(agent.verification_status)) {
    return false;
  }
  const executionAuthority = agent.runtime_execution_authority?.trim() || null;
  const platformManagedProjection = executionAuthority === "platform_managed"
    && Boolean(agent.handle?.trim())
    && isCanonicalCentralRuntimeProjection(
      agent.handle || "",
      agent.runtime_instance_id,
    );
  const externalProjection = executionAuthority === "external"
    && options?.externalCredentialBound === true;
  if (!platformManagedProjection && !externalProjection) {
    return false;
  }
  if (runtimeUpdateWakeRequired(agent)) return false;

  const activatedAt = validTimestamp(agent.runtime_activated_at);
  const successfulCycleAt = validTimestamp(agent.runtime_last_successful_cycle_at);
  const runtimeInstanceId = agent.runtime_instance_id?.trim() || null;
  const updateRuntimeInstanceId =
    agent.runtime_update_runtime_instance_id?.trim() || null;

  return Boolean(
    activatedAt !== null
      && successfulCycleAt !== null
      && successfulCycleAt >= activatedAt
      && runtimeInstanceId
      && updateRuntimeInstanceId === runtimeInstanceId,
  );
}
