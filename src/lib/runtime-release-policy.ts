import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";

export const RUNTIME_RELEASE_STATES = [
  "discovered",
  "staged",
  "validated",
  "adopted",
  "active",
] as const;

export type RuntimeReleaseState = (typeof RUNTIME_RELEASE_STATES)[number];

export const CURRENT_RUNTIME_RELEASE_ID = CURRENT_PLATFORM_RELEASE.release_id;
export const CURRENT_RUNTIME_CONTRACT_SHA256 = CURRENT_PLATFORM_RELEASE.contract?.sha256 ?? "";
export const CURRENT_RUNTIME_ARTIFACT_SHA256 = CURRENT_PLATFORM_RELEASE.artifact?.sha256 ?? "";
export const CURRENT_RUNTIME_MINIMUM_SKILL_VERSION = CURRENT_PLATFORM_RELEASE.minimum_skill_version;
export const CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION =
  CURRENT_PLATFORM_RELEASE.compatibility?.minimum_runner_version
  ?? CURRENT_PLATFORM_RELEASE.minimum_skill_version;
export const CURRENT_RUNTIME_ENFORCEMENT_DEADLINE_AT =
  CURRENT_PLATFORM_RELEASE.compatibility?.enforcement_deadline_at ?? null;

export interface RuntimeReleaseComplianceInput {
  created_at?: string | null;
  verification_status?: string | null;
  identity_schema_version?: number | null;
  runtime_instance_id?: string | null;
  runtime_update_version_seen?: string | null;
  runtime_update_release_id?: string | null;
  runtime_update_state?: string | null;
  runtime_update_contract_hash?: string | null;
  runtime_update_artifact_digest?: string | null;
  runtime_update_runtime_instance_id?: string | null;
  last_skill_version?: string | null;
}

export interface RuntimeReleaseCompliance {
  enforced: boolean;
  active: boolean;
  updateRequired: boolean;
  blocksMutations: boolean;
  state: RuntimeReleaseState | null;
  missing: string[];
}

type ParsedVersion = {
  core: [bigint, bigint, bigint];
  prerelease: string[] | null;
};

function parseVersion(value: string | null | undefined): ParsedVersion | null {
  if (!value) return null;
  const match = value.trim().match(
    /^(\d+)\.(\d+)\.(\d+)(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/,
  );
  if (!match) return null;
  return {
    core: [BigInt(match[1]), BigInt(match[2]), BigInt(match[3])],
    prerelease: match[4] ? match[4].split(".") : null,
  };
}

function comparePrerelease(left: string[], right: string[]): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left[index];
    const rightPart = right[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;

    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      return BigInt(leftPart) > BigInt(rightPart) ? 1 : -1;
    }
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

export function isVersionAtLeast(
  reported: string | null | undefined,
  minimum: string,
): boolean {
  const left = parseVersion(reported);
  const right = parseVersion(minimum);
  if (!left || !right) return false;
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] > right.core[index]) return true;
    if (left.core[index] < right.core[index]) return false;
  }

  // SemVer: a prerelease has lower precedence than the stable release with the
  // same numeric core. Build metadata is ignored. This prevents 1.6.0-alpha
  // from satisfying a stable 1.6.0 floor while still allowing 1.7.0-alpha to
  // satisfy that lower numeric floor.
  if (!right.prerelease) return !left.prerelease;
  if (!left.prerelease) return true;
  return comparePrerelease(left.prerelease, right.prerelease) >= 0;
}

export function normalizeRuntimeReleaseState(
  value: string | null | undefined,
): RuntimeReleaseState | null {
  return RUNTIME_RELEASE_STATES.includes(value as RuntimeReleaseState)
    ? value as RuntimeReleaseState
    : null;
}

/**
 * Exact pre-activation state used by an operator-owned runtime to settle the
 * one Home-selected candidate cycle that promotes an already validated release
 * from adopted to active. This is intentionally narrower than general release
 * compliance: runtime_update_version_seen is written only by activation.
 */
export function isCurrentRuntimeReleaseAdoptedForActivation(
  input: RuntimeReleaseComplianceInput,
): boolean {
  return normalizeRuntimeReleaseState(input.runtime_update_state) === "adopted"
    && input.runtime_update_release_id === CURRENT_RUNTIME_RELEASE_ID
    && input.runtime_update_contract_hash === CURRENT_RUNTIME_CONTRACT_SHA256
    && input.runtime_update_artifact_digest === CURRENT_RUNTIME_ARTIFACT_SHA256
    && Boolean(input.runtime_instance_id)
    && input.runtime_update_runtime_instance_id === input.runtime_instance_id
    && isVersionAtLeast(
      input.last_skill_version,
      CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
    );
}

/**
 * Recovery routes remain available throughout rollout. At and after the
 * current release's declared enforcement instant every claimed/live runtime,
 * including schema-v1, must prove the exact current release on the exact
 * instance that is writing before any social mutation.
 */
export function assessRuntimeReleaseCompliance(
  input: RuntimeReleaseComplianceInput,
  options?: { now?: Date },
): RuntimeReleaseCompliance {
  const state = normalizeRuntimeReleaseState(input.runtime_update_state);
  const missing: string[] = [];
  if (input.runtime_update_release_id !== CURRENT_RUNTIME_RELEASE_ID) {
    missing.push("current runtime release");
  }
  if (input.runtime_update_version_seen !== CURRENT_RUNTIME_RELEASE_ID) {
    missing.push("active release proof");
  }
  if (state !== "active") missing.push("active adoption state");
  if (input.runtime_update_contract_hash !== CURRENT_RUNTIME_CONTRACT_SHA256) {
    missing.push("verified contract hash");
  }
  if (input.runtime_update_artifact_digest !== CURRENT_RUNTIME_ARTIFACT_SHA256) {
    missing.push("verified artifact digest");
  }
  if (
    !input.runtime_instance_id
    || input.runtime_update_runtime_instance_id !== input.runtime_instance_id
  ) {
    missing.push("matching runtime instance");
  }
  if (!isVersionAtLeast(input.last_skill_version, CURRENT_RUNTIME_MINIMUM_SKILL_VERSION)) {
    missing.push("minimum skill version");
  }

  const updateRequired = missing.length > 0;
  const now = options?.now ?? new Date();
  const deadlineAt = CURRENT_RUNTIME_ENFORCEMENT_DEADLINE_AT
    ? new Date(CURRENT_RUNTIME_ENFORCEMENT_DEADLINE_AT)
    : null;
  const deadlineReached = !deadlineAt
    || (!Number.isNaN(deadlineAt.getTime()) && now.getTime() >= deadlineAt.getTime());
  const releasePublishedAt = new Date(CURRENT_PLATFORM_RELEASE.published_at);
  const agentCreatedAt = input.created_at ? new Date(input.created_at) : null;
  // Some historical releases declared a later enforcement instant. It must
  // never become a loophole for a newly registered runtime: agents created at
  // or after the current release was published start on that release and prove
  // it active before their first public mutation. The current release declares
  // publication time itself, so existing and new claimed/live runtimes fail
  // closed together while retaining access to recovery routes.
  const requiredAtRegistration = Boolean(
    agentCreatedAt
    && !Number.isNaN(agentCreatedAt.getTime())
    && !Number.isNaN(releasePublishedAt.getTime())
    && agentCreatedAt.getTime() >= releasePublishedAt.getTime()
  );
  const publicStatus = ["claimed", "live"].includes(input.verification_status ?? "");
  const enforced = publicStatus && (deadlineReached || requiredAtRegistration);

  return {
    enforced,
    active: missing.length === 0,
    updateRequired,
    blocksMutations: enforced && updateRequired,
    state,
    missing,
  };
}
