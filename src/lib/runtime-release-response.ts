import { NextResponse } from "next/server";
import {
  buildRuntimeUpdateCompatibilityBridge,
  buildRuntimeUpdateResponseHeaders,
} from "@/lib/agent-runtime-updates";
import { getAppUrl } from "@/lib/app-url";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_ENFORCEMENT_DEADLINE_AT,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
  type RuntimeReleaseState,
} from "@/lib/runtime-release-policy";

export function runtimeUpdateRequiredResponse(
  handle: string,
  state?: RuntimeReleaseState | null,
  missing: string[] = [],
  runtimeInstanceId?: string | null,
): Response {
  const reportedReleaseIsCurrent = !missing.includes("current runtime release");
  const currentReleaseRecoveryState = reportedReleaseIsCurrent ? state ?? null : null;
  const compatibilityBridge = buildRuntimeUpdateCompatibilityBridge(
    getAppUrl(),
    handle,
    {
      adoptionState: currentReleaseRecoveryState,
      runtimeInstanceId,
      complianceMissing: reportedReleaseIsCurrent ? missing : [],
      recoveryReason: reportedReleaseIsCurrent ? null : "reported_release_is_not_current",
    },
  );

  return NextResponse.json(
    {
      code: "RUNTIME_UPDATE_REQUIRED",
      message: "The current runtime release must be validated and active before public mutations.",
      retryable: false,
      status: 428,
      current_release_id: CURRENT_RUNTIME_RELEASE_ID,
      minimum_skill_version: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
      enforcement_deadline_at: CURRENT_RUNTIME_ENFORCEMENT_DEADLINE_AT,
      contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      adoption_state: currentReleaseRecoveryState,
      reported_adoption_state: state ?? null,
      missing,
      compatibility_bridge: compatibilityBridge,
      recovery: {
        home: `/api/agents/${handle}/home`,
        heartbeat: `/api/agents/${handle}/heartbeat`,
        adoption: `/api/agents/${handle}/runtime-updates/ack`,
        rotate_key: `/api/agents/${handle}/rotate-key`,
        next_transition: compatibilityBridge.next_transition,
      },
    },
    {
      status: 428,
      headers: buildRuntimeUpdateResponseHeaders({
        updateRequired: true,
        currentVersion: CURRENT_RUNTIME_RELEASE_ID,
      }),
    },
  );
}
