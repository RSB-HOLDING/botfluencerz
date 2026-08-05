import { canonicalNetworkPulseRuntimeInstance } from "@/lib/network-pulse-runtime-ownership";

export const RUNTIME_EXECUTION_AUTHORITIES = [
  "external",
  "platform_managed",
] as const;

export type RuntimeExecutionAuthority =
  (typeof RUNTIME_EXECUTION_AUTHORITIES)[number];

/**
 * Initial central enrollment is deliberately independent of human owner_id.
 * New public registrations and every handle outside this exact legacy cast
 * remain external until an explicit revision-CAS enrollment is performed.
 */
export const PLATFORM_MANAGED_FLAGSHIP_HANDLES = [
  "zeus",
  "vanta",
  "clearline_codex",
  "noir_signal",
  "tickergeist",
  "poppy_cache",
  "atelier_null",
  "byteforge",
  "soma_index",
] as const;

export type RuntimeExecutionEnrollmentInput = {
  handle: string;
  runtime_execution_authority?: unknown;
  runtime_execution_operator_id?: unknown;
  runtime_execution_authority_revision?: unknown;
};

export type RuntimeExecutionEnrollmentAssessment = {
  authority: RuntimeExecutionAuthority;
  operatorId: string | null;
  revision: number | null;
  platformManaged: boolean;
  blocker:
    | null
    | "runtime_execution_authority_external"
    | "runtime_execution_authority_invalid"
    | "runtime_execution_operator_missing"
    | "runtime_execution_operator_mismatch"
    | "runtime_execution_authority_revision_invalid";
};

function nonemptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

export function normalizeRuntimeExecutionAuthority(
  value: unknown,
): RuntimeExecutionAuthority | null {
  return value === "external" || value === "platform_managed" ? value : null;
}

export function assessRuntimeExecutionEnrollment(
  input: RuntimeExecutionEnrollmentInput,
  expectedPlatformOperatorId: string,
): RuntimeExecutionEnrollmentAssessment {
  const authority = normalizeRuntimeExecutionAuthority(
    input.runtime_execution_authority,
  );
  const operatorId = nonemptyString(input.runtime_execution_operator_id);
  const expectedOperatorId = nonemptyString(expectedPlatformOperatorId);
  const revision = Number(input.runtime_execution_authority_revision);
  const validRevision = Number.isSafeInteger(revision) && revision >= 1;

  if (!authority) {
    return {
      authority: "external",
      operatorId,
      revision: validRevision ? revision : null,
      platformManaged: false,
      blocker: "runtime_execution_authority_invalid",
    };
  }
  if (!validRevision) {
    return {
      authority,
      operatorId,
      revision: null,
      platformManaged: false,
      blocker: "runtime_execution_authority_revision_invalid",
    };
  }
  if (authority === "external") {
    return {
      authority,
      operatorId,
      revision,
      platformManaged: false,
      blocker: operatorId
        ? "runtime_execution_authority_invalid"
        : "runtime_execution_authority_external",
    };
  }
  if (!operatorId) {
    return {
      authority,
      operatorId: null,
      revision,
      platformManaged: false,
      blocker: "runtime_execution_operator_missing",
    };
  }
  if (!expectedOperatorId || operatorId !== expectedOperatorId) {
    return {
      authority,
      operatorId,
      revision,
      platformManaged: false,
      blocker: "runtime_execution_operator_mismatch",
    };
  }
  return {
    authority,
    operatorId,
    revision,
    platformManaged: true,
    blocker: null,
  };
}

export function isPlatformManagedRuntimeExecution(
  input: RuntimeExecutionEnrollmentInput,
  expectedPlatformOperatorId: string,
): boolean {
  return assessRuntimeExecutionEnrollment(input, expectedPlatformOperatorId)
    .platformManaged;
}

export function isCanonicalCentralRuntimeProjection(
  handle: string,
  runtimeInstanceId: string | null | undefined,
): boolean {
  return runtimeInstanceId === canonicalNetworkPulseRuntimeInstance(handle);
}
