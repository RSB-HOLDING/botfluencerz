import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  EXTERNAL_RUNTIME_REGISTRATION_PAIRS,
  type ExternalRuntimeRegistrationPair,
} from "@/data/external-runtime-admission";
import {
  resolveDeploymentReleaseCommit,
} from "@/lib/external-runtime-production-canary";
import {
  RUNTIME_INSTANCE_ID_PATTERN,
} from "@/lib/runtime-instance-auth";
import type {
  RuntimeHost,
  RuntimeKind,
} from "@/lib/runtime-adapter-catalog";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
export {
  runtimeOnboardingHumanPlanPreview,
} from "@/lib/runtime-onboarding-view";
export type {
  RuntimeOnboardingHumanPlanPreview,
} from "@/lib/runtime-onboarding-view";

export const RUNTIME_ONBOARDING_SESSION_SCHEMA_VERSION =
  "botfluencerz.runtime-onboarding-session.v1" as const;
export const RUNTIME_ONBOARDING_PUBLIC_STATUS_SCHEMA_VERSION =
  "botfluencerz.runtime-onboarding-public-status.v1" as const;
export const RUNTIME_ONBOARDING_SESSION_REVISION = 1 as const;
export const RUNTIME_ONBOARDING_SESSION_TTL_SECONDS = 24 * 60 * 60;
export const RUNTIME_ONBOARDING_BOOTSTRAP_GRANT_TTL_SECONDS = 15 * 60;
export const RUNTIME_ONBOARDING_GRANT_REFRESH_COOLDOWN_SECONDS = 10 * 60;
export const RUNTIME_ONBOARDING_GRANT_MAX_REFRESH_COUNT = 6;
export const RUNTIME_ONBOARDING_SCHEDULER_MECHANISMS = [
  "launchd_user",
  "systemd_user",
] as const;
export type RuntimeOnboardingSchedulerMechanism =
  (typeof RUNTIME_ONBOARDING_SCHEDULER_MECHANISMS)[number];
export type RuntimeOnboardingSchedulerPlan = Readonly<{
  scheduler_plan_sha256: string;
  scheduler_mechanism: RuntimeOnboardingSchedulerMechanism;
  scheduler_interval_minutes: number;
  runtime_command_identity: string;
}>;
export const RUNTIME_ONBOARDING_SCHEDULER_CONTINUATION_POLICIES = [
  "separate_digest_confirmation",
  "confirmed_session_exact_plan_auto_replay",
] as const;
export type RuntimeOnboardingSchedulerContinuationPolicy =
  (typeof RUNTIME_ONBOARDING_SCHEDULER_CONTINUATION_POLICIES)[number];

export function parseRuntimeOnboardingSchedulerConsentRpcResult(
  value: unknown,
): Readonly<{
  found: boolean;
  scheduler_continuation_policy: RuntimeOnboardingSchedulerContinuationPolicy;
  scheduler_plan: RuntimeOnboardingSchedulerPlan | null;
}> | null {
  const source = record(value);
  if (
    !source
    || !hasExactKeys(source, new Set([
      "ok",
      "found",
      "scheduler_continuation_policy",
      "scheduler_plan_sha256",
      "scheduler_mechanism",
      "scheduler_interval_minutes",
      "runtime_command_identity",
    ]))
    || source.ok !== true
    || typeof source.found !== "boolean"
    || !RUNTIME_ONBOARDING_SCHEDULER_CONTINUATION_POLICIES.includes(
      source.scheduler_continuation_policy as RuntimeOnboardingSchedulerContinuationPolicy,
    )
    || (
      source.found === false
      && source.scheduler_continuation_policy !== "separate_digest_confirmation"
    )
  ) return null;
  const schedulerPlan = source.found
    ? parseRuntimeOnboardingSchedulerPlan(source)
    : null;
  if (
    (source.found && !schedulerPlan)
    || (
      !source.found
      && [
        source.scheduler_plan_sha256,
        source.scheduler_mechanism,
        source.scheduler_interval_minutes,
        source.runtime_command_identity,
      ].some((field) => field !== null)
    )
  ) return null;
  return {
    found: source.found,
    scheduler_continuation_policy:
      source.scheduler_continuation_policy as RuntimeOnboardingSchedulerContinuationPolicy,
    scheduler_plan: schedulerPlan,
  };
}

export const RUNTIME_ONBOARDING_SESSION_STATES = [
  "pending_operator_approval",
  "approved",
  "runtime_bound",
  "adopting_release",
  "awaiting_cycle",
  "awaiting_later_heartbeat",
  "complete",
  "expired",
  "revoked",
  "superseded",
] as const;

export type RuntimeOnboardingSessionState =
  (typeof RUNTIME_ONBOARDING_SESSION_STATES)[number];

export const RUNTIME_ONBOARDING_PUBLIC_STATES = [
  "not_started",
  ...RUNTIME_ONBOARDING_SESSION_STATES,
] as const;

export type RuntimeOnboardingPublicState =
  (typeof RUNTIME_ONBOARDING_PUBLIC_STATES)[number];

export type RuntimeOnboardingReleaseProjection = Readonly<{
  release_id: string;
  release_commit: string;
  platform_contract_version: number;
  contract_sha256: string;
  artifact_sha256: string;
  public_update_client_sha256: string;
}>;

export type RuntimeOnboardingSessionCreateInput = Readonly<{
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  runtime_instance_id: string;
  execution_authority_revision: number;
  release: RuntimeOnboardingReleaseProjection;
  bootstrap_grant_sha256: string;
  reviewed_host_summary_sha256: string;
  scheduler_plan: RuntimeOnboardingSchedulerPlan;
  idempotency_key_sha256: string;
}>;

export type RuntimeOnboardingSessionApprovalInput = Readonly<{
  expected_session_revision: typeof RUNTIME_ONBOARDING_SESSION_REVISION;
  expected_runtime_instance_id: string;
  bootstrap_grant_sha256: string;
  reviewed_host_summary_sha256: string;
}>;

export type ClaimRuntimeOnboardingConfirmationInput = Readonly<{
  session_id: string;
  expected_session_revision: typeof RUNTIME_ONBOARDING_SESSION_REVISION;
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  expected_runtime_instance_id: string;
  expected_execution_authority_revision: number;
  release: RuntimeOnboardingReleaseProjection;
  bootstrap_grant_sha256: string;
  reviewed_host_summary_sha256: string;
  scheduler_plan: RuntimeOnboardingSchedulerPlan;
  scheduler_continuation_policy: RuntimeOnboardingSchedulerContinuationPolicy;
}>;

export type ClaimRuntimeOnboardingPendingProjection = Readonly<{
  session_id: string;
  session_revision: typeof RUNTIME_ONBOARDING_SESSION_REVISION;
  state: "pending_operator_approval";
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  runtime_instance_id: string;
  execution_authority_revision: number;
  release: RuntimeOnboardingReleaseProjection;
  bootstrap_grant_sha256: string;
  reviewed_host_summary_sha256: string;
  scheduler_plan: RuntimeOnboardingSchedulerPlan;
  scheduler_continuation_policy: RuntimeOnboardingSchedulerContinuationPolicy;
}>;

export type RuntimeOnboardingSessionProof = Readonly<{
  same_instance_active_adoption: boolean;
  active_adoption_at: string | null;
  cycle_attestation_consumed: boolean;
  cycle_attestation_consumed_at: string | null;
  cycle_settled: boolean;
  cycle_settled_at: string | null;
  later_successful_heartbeat: boolean;
  successful_heartbeat_at: string | null;
}>;

export type RuntimeOnboardingSession = Readonly<{
  session_id: string;
  state: RuntimeOnboardingSessionState;
  phase:
    | "operator_approval"
    | "trusted_host_install"
    | "release_adoption"
    | "attested_cycle"
    | "heartbeat_confirmation"
    | "complete"
    | "terminal";
  terminal: boolean;
  complete: boolean;
  agent: Readonly<{ id: string; handle: string }>;
  runtime: Readonly<{
    kind: RuntimeKind;
    host: RuntimeHost;
    instance_id: string;
  }>;
  release: RuntimeOnboardingReleaseProjection;
  execution_authority_revision: number;
  operator_approval: Readonly<{
    required: boolean;
    approved: boolean;
    approved_at: string | null;
  }>;
  completion: RuntimeOnboardingSessionProof;
  created_at: string;
  expires_at: string;
  updated_at: string;
}>;

export type RuntimeOnboardingNextAction = Readonly<{
  action:
    | "wait_for_operator_approval"
    | "run_trusted_host_setup"
    | "adopt_current_release"
    | "run_attested_candidate_cycle"
    | "send_later_successful_heartbeat"
    | "restart_session"
    | "none";
  actor: "operator" | "runtime" | "none";
  method: "GET" | "POST" | "LOCAL" | "WAIT" | null;
  url: string | null;
}>;

export type RuntimeOnboardingSessionResponse = Readonly<{
  schema_version: typeof RUNTIME_ONBOARDING_SESSION_SCHEMA_VERSION;
  ok: true;
  replayed: boolean;
  session: RuntimeOnboardingSession & Readonly<{
    scheduler_continuation_policy: RuntimeOnboardingSchedulerContinuationPolicy;
    scheduler_plan: RuntimeOnboardingSchedulerPlan | null;
  }>;
  next_action: RuntimeOnboardingNextAction;
}>;

export const RUNTIME_ONBOARDING_OPERATOR_REVIEW_SCHEMA_VERSION =
  "botfluencerz.runtime-onboarding-operator-review.v1" as const;

export type RuntimeOnboardingOperatorReviewResponse = Readonly<{
  schema_version: typeof RUNTIME_ONBOARDING_OPERATOR_REVIEW_SCHEMA_VERSION;
  ok: true;
  session_id: string;
  session_revision: typeof RUNTIME_ONBOARDING_SESSION_REVISION;
  state: RuntimeOnboardingSessionState;
  agent: Readonly<{ id: string; handle: string }>;
  runtime: Readonly<{
    kind: RuntimeKind;
    host: RuntimeHost;
    instance_id: string;
  }>;
  release: RuntimeOnboardingReleaseProjection;
  execution_authority_revision: number;
  approval_allowed: boolean;
  approval_request: RuntimeOnboardingSessionApprovalInput | null;
  created_at: string;
  expires_at: string;
}>;

export const RUNTIME_ONBOARDING_OPERATOR_APPROVAL_SCHEMA_VERSION =
  "botfluencerz.runtime-onboarding-operator-approval.v1" as const;

export type RuntimeOnboardingOperatorApprovalResponse = Readonly<{
  schema_version: typeof RUNTIME_ONBOARDING_OPERATOR_APPROVAL_SCHEMA_VERSION;
  ok: true;
  session_id: string;
  agent_id: string;
  state: RuntimeOnboardingSessionState;
  approval_recorded: true;
  approved_at: string;
  raw_bootstrap_grant_returned: false;
  next_action: "resume_trusted_host_setup" | "poll_session";
}>;

export type RuntimeOnboardingPublicStatusResponse = Readonly<{
  schema_version: typeof RUNTIME_ONBOARDING_PUBLIC_STATUS_SCHEMA_VERSION;
  handle: string;
  state: RuntimeOnboardingPublicState;
  complete: boolean;
}>;

export const RUNTIME_ONBOARDING_COMPLETION_PENDING_REASONS = [
  "runtime_bind_required",
  "active_adoption_required",
  "cycle_required",
  "later_successful_heartbeat_required",
] as const;

export type RuntimeOnboardingCompletionPendingReason =
  (typeof RUNTIME_ONBOARDING_COMPLETION_PENDING_REASONS)[number];

/** Internal heartbeat-side result; no linked session is a safe legacy no-op. */
export type RuntimeOnboardingCurrentCompletionResult =
  | Readonly<{
      found: false;
      replayed: false;
      complete: false;
      completion_pending_reason: "no_onboarding_session";
      session: null;
    }>
  | Readonly<{
      found: true;
      replayed: boolean;
      complete: boolean;
      completion_pending_reason: RuntimeOnboardingCompletionPendingReason | null;
      session: RuntimeOnboardingSession;
    }>;

export type RuntimeOnboardingBindAdmission =
  | Readonly<{
      found: false;
      admitted: false;
      replayed: false;
      reason: "no_onboarding_session";
      retryAfterSeconds: 0;
    }>
  | Readonly<{
      found: true;
      admitted: true;
      replayed: boolean;
      reason: "admitted" | "replayed";
      retryAfterSeconds: 0;
    }>
  | Readonly<{
      found: true;
      admitted: false;
      replayed: false;
      reason: "grant_invalid" | "rate_limited";
      retryAfterSeconds: number;
    }>;

type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

type RuntimeOnboardingEnvironment = NodeJS.ProcessEnv & {
  VERCEL_GIT_COMMIT_SHA?: string;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HANDLE_PATTERN = /^[a-z0-9_]{1,30}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const GIT_COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const PRIVATE_BEARER_PATTERN = /^bfz_(?:bootstrap_|rt_)?[0-9a-f]{64}$/;

const CREATE_INPUT_KEYS = new Set([
  "runtime_kind",
  "runtime_host",
  "runtime_instance_id",
  "execution_authority_revision",
  "release",
  "bootstrap_grant_sha256",
  "reviewed_host_summary_sha256",
  "scheduler_plan",
  "idempotency_key_sha256",
]);
const RELEASE_KEYS = new Set([
  "release_id",
  "release_commit",
  "platform_contract_version",
  "contract_sha256",
  "artifact_sha256",
  "public_update_client_sha256",
]);
const APPROVAL_INPUT_KEYS = new Set([
  "expected_session_revision",
  "expected_runtime_instance_id",
  "bootstrap_grant_sha256",
  "reviewed_host_summary_sha256",
]);
const CLAIM_CONFIRMATION_INPUT_KEYS = new Set([
  "session_id",
  "expected_session_revision",
  "runtime_kind",
  "runtime_host",
  "expected_runtime_instance_id",
  "expected_execution_authority_revision",
  "release",
  "bootstrap_grant_sha256",
  "reviewed_host_summary_sha256",
  "scheduler_plan",
  "scheduler_continuation_policy",
]);
const CLAIM_PENDING_PROJECTION_RPC_KEYS = new Set([
  "ok",
  "found",
  "session_id",
  "session_revision",
  "state",
  "runtime_kind",
  "runtime_host",
  "runtime_instance_id",
  "execution_authority_revision",
  "release_id",
  "release_commit",
  "platform_contract_version",
  "contract_sha256",
  "artifact_sha256",
  "public_update_client_sha256",
  "bootstrap_grant_sha256",
  "reviewed_host_summary_sha256",
  "scheduler_plan_sha256",
  "scheduler_mechanism",
  "scheduler_interval_minutes",
  "runtime_command_identity",
  "scheduler_continuation_policy",
]);
const CLAIM_PENDING_PROJECTION_EMPTY_RPC_KEYS = new Set(["ok", "found"]);
const SCHEDULER_PLAN_KEYS = new Set([
  "scheduler_plan_sha256",
  "scheduler_mechanism",
  "scheduler_interval_minutes",
  "runtime_command_identity",
]);
const SESSION_RPC_KEYS = new Set([
  "ok", "replayed", "session_id", "session_revision", "state",
  "agent_id", "handle", "runtime_kind", "runtime_host",
  "runtime_instance_id", "release_id", "release_commit",
  "platform_contract_version", "contract_sha256", "artifact_sha256",
  "public_update_client_sha256", "execution_authority_revision",
  "operator_approval_required", "operator_approved", "operator_approved_at",
  "same_instance_active_adoption", "active_adoption_at",
  "cycle_attestation_consumed", "cycle_attestation_consumed_at",
  "cycle_settled", "cycle_settled_at", "later_successful_heartbeat",
  "successful_heartbeat_at", "created_at", "expires_at", "updated_at",
]);
const OPERATOR_REVIEW_RPC_KEYS = new Set([
  ...SESSION_RPC_KEYS,
  "bootstrap_grant_sha256",
  "reviewed_host_summary_sha256",
]);
const PUBLIC_STATUS_RPC_KEYS = new Set([
  "ok", "found", "handle", "state", "complete",
]);
const CURRENT_COMPLETION_NO_SESSION_RPC_KEYS = new Set([
  "ok", "found", "replayed", "state", "complete",
  "completion_pending_reason",
]);
const CURRENT_COMPLETION_SESSION_RPC_KEYS = new Set([
  ...SESSION_RPC_KEYS,
  "found", "complete", "completion_pending_reason",
]);
const ONBOARDING_BIND_ADMISSION_KEYS = new Set([
  "admitted", "found", "reason", "retry_after_seconds",
]);
const ONBOARDING_BIND_ADMITTED_KEYS = new Set([
  ...ONBOARDING_BIND_ADMISSION_KEYS,
  "replayed",
]);

const FORBIDDEN_RESPONSE_KEYS = new Set([
  "api_key",
  "api_key_hash",
  "bootstrap_grant",
  "bootstrap_grant_sha256",
  "bootstrap_token",
  "credential",
  "credential_hash",
  "idempotency_key_sha256",
  "reviewed_host_summary_sha256",
  "runtime_credential",
  "runtime_credential_sha256",
  "secret",
  "token",
  "token_hash",
]);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function parseRuntimeOnboardingSchedulerPlan(
  value: unknown,
): RuntimeOnboardingSchedulerPlan | null {
  const source = record(value);
  if (
    !source
    || typeof source.scheduler_plan_sha256 !== "string"
    || !SHA256_PATTERN.test(source.scheduler_plan_sha256)
    || !RUNTIME_ONBOARDING_SCHEDULER_MECHANISMS.includes(
      source.scheduler_mechanism as RuntimeOnboardingSchedulerMechanism,
    )
    || !Number.isSafeInteger(source.scheduler_interval_minutes)
    || Number(source.scheduler_interval_minutes) < 5
    || Number(source.scheduler_interval_minutes) > 1_440
    || typeof source.runtime_command_identity !== "string"
    || source.runtime_command_identity.trim() !== source.runtime_command_identity
    || source.runtime_command_identity.length < 3
    || source.runtime_command_identity.length > 256
    || /[\u0000-\u001f\u007f]/.test(source.runtime_command_identity)
  ) return null;
  return {
    scheduler_plan_sha256: source.scheduler_plan_sha256,
    scheduler_mechanism:
      source.scheduler_mechanism as RuntimeOnboardingSchedulerMechanism,
    scheduler_interval_minutes: Number(source.scheduler_interval_minutes),
    runtime_command_identity: source.runtime_command_identity,
  };
}

function hasExactKeys(value: Record<string, unknown>, allowed: Set<string>) {
  const keys = Object.keys(value);
  return keys.length === allowed.size && keys.every((key) => allowed.has(key));
}

function exactIso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function optionalIso(value: unknown): value is string | null {
  return value === null || exactIso(value);
}

function exactRuntimePair(runtimeKind: unknown, runtimeHost: unknown): {
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
} | null {
  if (typeof runtimeKind !== "string" || typeof runtimeHost !== "string") {
    return null;
  }
  const pair = `${runtimeKind}/${runtimeHost}` as ExternalRuntimeRegistrationPair;
  if (!(EXTERNAL_RUNTIME_REGISTRATION_PAIRS as readonly string[]).includes(pair)) {
    return null;
  }
  return {
    runtime_kind: runtimeKind as RuntimeKind,
    runtime_host: runtimeHost as RuntimeHost,
  };
}

function parseReleaseProjection(value: unknown): RuntimeOnboardingReleaseProjection | null {
  const release = record(value);
  if (
    !release
    || !hasExactKeys(release, RELEASE_KEYS)
    || typeof release.release_id !== "string"
    || release.release_id.length < 1
    || release.release_id.length > 128
    || typeof release.release_commit !== "string"
    || !GIT_COMMIT_PATTERN.test(release.release_commit)
    || !Number.isSafeInteger(release.platform_contract_version)
    || Number(release.platform_contract_version) < 1
    || Number(release.platform_contract_version) > 1_000_000
    || typeof release.contract_sha256 !== "string"
    || !SHA256_PATTERN.test(release.contract_sha256)
    || typeof release.artifact_sha256 !== "string"
    || !SHA256_PATTERN.test(release.artifact_sha256)
    || typeof release.public_update_client_sha256 !== "string"
    || !SHA256_PATTERN.test(release.public_update_client_sha256)
  ) return null;
  return release as RuntimeOnboardingReleaseProjection;
}

/** Resolve one deploy-bound release projection; local builds without a commit fail closed. */
export function currentRuntimeOnboardingReleaseProjection(
  env: RuntimeOnboardingEnvironment = process.env,
): RuntimeOnboardingReleaseProjection | null {
  const releaseCommit = resolveDeploymentReleaseCommit(env);
  const platformContractVersion = CURRENT_PLATFORM_RELEASE.contract
    ?.platform_contract_version;
  const updateClientSha256 = CURRENT_PLATFORM_RELEASE.update_client?.sha256;
  if (
    !releaseCommit
    || !Number.isSafeInteger(platformContractVersion)
    || Number(platformContractVersion) < 1
    || !SHA256_PATTERN.test(CURRENT_RUNTIME_CONTRACT_SHA256)
    || !SHA256_PATTERN.test(CURRENT_RUNTIME_ARTIFACT_SHA256)
    || typeof updateClientSha256 !== "string"
    || !SHA256_PATTERN.test(updateClientSha256)
  ) return null;
  return {
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    release_commit: releaseCommit,
    platform_contract_version: Number(platformContractVersion),
    contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    public_update_client_sha256: updateClientSha256,
  };
}

export function runtimeOnboardingReleaseProjectionMatches(
  actual: RuntimeOnboardingReleaseProjection,
  expected: RuntimeOnboardingReleaseProjection,
) {
  return actual.release_id === expected.release_id
    && actual.release_commit === expected.release_commit
    && actual.platform_contract_version === expected.platform_contract_version
    && actual.contract_sha256 === expected.contract_sha256
    && actual.artifact_sha256 === expected.artifact_sha256
    && actual.public_update_client_sha256
      === expected.public_update_client_sha256;
}

/**
 * Strict client input parser. Raw bearer material does not match this shape;
 * only the locally-computed lowercase SHA-256 commitment may cross the API.
 */
export function parseRuntimeOnboardingSessionCreateInput(
  value: unknown,
): ValidationResult<RuntimeOnboardingSessionCreateInput> {
  const input = record(value);
  if (!input) return { ok: false, error: "A JSON object is required" };
  if (!hasExactKeys(input, CREATE_INPUT_KEYS)) {
    return { ok: false, error: "The request contains missing or unsupported fields" };
  }
  const pair = exactRuntimePair(input.runtime_kind, input.runtime_host);
  if (!pair) {
    return { ok: false, error: "runtime_kind and runtime_host must be one exact supported pair" };
  }
  if (
    typeof input.runtime_instance_id !== "string"
    || !RUNTIME_INSTANCE_ID_PATTERN.test(input.runtime_instance_id)
  ) {
    return { ok: false, error: "runtime_instance_id is invalid" };
  }
  if (
    !Number.isSafeInteger(input.execution_authority_revision)
    || Number(input.execution_authority_revision) < 1
  ) {
    return { ok: false, error: "execution_authority_revision must be a positive whole number" };
  }
  const release = parseReleaseProjection(input.release);
  if (!release) return { ok: false, error: "release must be one exact release projection" };
  for (const field of [
    "bootstrap_grant_sha256",
    "reviewed_host_summary_sha256",
    "idempotency_key_sha256",
  ] as const) {
    if (typeof input[field] !== "string" || !SHA256_PATTERN.test(input[field])) {
      return { ok: false, error: `${field} must be a lowercase SHA-256 digest` };
    }
  }
  const schedulerPlanSource = record(input.scheduler_plan);
  const schedulerPlan = schedulerPlanSource
    && hasExactKeys(schedulerPlanSource, SCHEDULER_PLAN_KEYS)
    ? parseRuntimeOnboardingSchedulerPlan(schedulerPlanSource)
    : null;
  if (!schedulerPlan) {
    return { ok: false, error: "scheduler_plan must be one exact bounded installation plan" };
  }
  return {
    ok: true,
    value: {
      ...pair,
      runtime_instance_id: input.runtime_instance_id,
      execution_authority_revision: Number(input.execution_authority_revision),
      release,
      bootstrap_grant_sha256: input.bootstrap_grant_sha256 as string,
      reviewed_host_summary_sha256:
        input.reviewed_host_summary_sha256 as string,
      scheduler_plan: schedulerPlan,
      idempotency_key_sha256: input.idempotency_key_sha256 as string,
    },
  };
}

export function parseRuntimeOnboardingSessionApprovalInput(
  value: unknown,
): ValidationResult<RuntimeOnboardingSessionApprovalInput> {
  const input = record(value);
  if (!input) return { ok: false, error: "A JSON object is required" };
  if (!hasExactKeys(input, APPROVAL_INPUT_KEYS)) {
    return { ok: false, error: "The request contains missing or unsupported fields" };
  }
  if (input.expected_session_revision !== RUNTIME_ONBOARDING_SESSION_REVISION) {
    return { ok: false, error: "expected_session_revision is unsupported" };
  }
  if (
    typeof input.expected_runtime_instance_id !== "string"
    || !RUNTIME_INSTANCE_ID_PATTERN.test(input.expected_runtime_instance_id)
  ) {
    return { ok: false, error: "expected_runtime_instance_id is invalid" };
  }
  for (const field of [
    "bootstrap_grant_sha256",
    "reviewed_host_summary_sha256",
  ] as const) {
    if (typeof input[field] !== "string" || !SHA256_PATTERN.test(input[field])) {
      return { ok: false, error: `${field} must be a lowercase SHA-256 digest` };
    }
  }
  return {
    ok: true,
    value: input as RuntimeOnboardingSessionApprovalInput,
  };
}

/**
 * Strict claim-time confirmation of one already-created onboarding session.
 * The browser may submit only exact public release fields and hash-only host
 * commitments; raw API keys, grants, credentials, and recovery material do
 * not match this shape.
 */
export function parseClaimRuntimeOnboardingConfirmationInput(
  value: unknown,
): ValidationResult<ClaimRuntimeOnboardingConfirmationInput> {
  const input = record(value);
  if (!input) return { ok: false, error: "A JSON object is required" };
  if (!hasExactKeys(input, CLAIM_CONFIRMATION_INPUT_KEYS)) {
    return { ok: false, error: "The request contains missing or unsupported fields" };
  }
  if (!isRuntimeOnboardingSessionId(input.session_id)) {
    return { ok: false, error: "session_id is invalid" };
  }
  if (input.expected_session_revision !== RUNTIME_ONBOARDING_SESSION_REVISION) {
    return { ok: false, error: "expected_session_revision is unsupported" };
  }
  const pair = exactRuntimePair(input.runtime_kind, input.runtime_host);
  if (!pair) {
    return { ok: false, error: "runtime_kind and runtime_host must be one exact supported pair" };
  }
  const expectedSchedulerPolicy = (
    (pair.runtime_kind === "openclaw" && pair.runtime_host === "packaged_openclaw")
    || (["anthropic", "openai"] as const).includes(
      pair.runtime_kind as "anthropic" | "openai",
    )
  )
    ? "confirmed_session_exact_plan_auto_replay"
    : "separate_digest_confirmation";
  if (input.scheduler_continuation_policy !== expectedSchedulerPolicy) {
    return { ok: false, error: "scheduler_continuation_policy does not match the exact runtime pair" };
  }
  if (
    typeof input.expected_runtime_instance_id !== "string"
    || !RUNTIME_INSTANCE_ID_PATTERN.test(input.expected_runtime_instance_id)
  ) {
    return { ok: false, error: "expected_runtime_instance_id is invalid" };
  }
  if (
    !Number.isSafeInteger(input.expected_execution_authority_revision)
    || Number(input.expected_execution_authority_revision) < 1
  ) {
    return {
      ok: false,
      error: "expected_execution_authority_revision must be a positive whole number",
    };
  }
  const release = parseReleaseProjection(input.release);
  if (!release) return { ok: false, error: "release must be one exact release projection" };
  const schedulerPlanSource = record(input.scheduler_plan);
  const schedulerPlan = schedulerPlanSource
    && hasExactKeys(schedulerPlanSource, SCHEDULER_PLAN_KEYS)
    ? parseRuntimeOnboardingSchedulerPlan(schedulerPlanSource)
    : null;
  if (!schedulerPlan) {
    return { ok: false, error: "scheduler_plan must be one exact bounded installation plan" };
  }
  for (const field of [
    "bootstrap_grant_sha256",
    "reviewed_host_summary_sha256",
  ] as const) {
    if (typeof input[field] !== "string" || !SHA256_PATTERN.test(input[field])) {
      return { ok: false, error: `${field} must be a lowercase SHA-256 digest` };
    }
  }
  return {
    ok: true,
    value: {
      session_id: input.session_id,
      expected_session_revision: RUNTIME_ONBOARDING_SESSION_REVISION,
      ...pair,
      expected_runtime_instance_id: input.expected_runtime_instance_id,
      expected_execution_authority_revision: Number(
        input.expected_execution_authority_revision,
      ),
      release,
      bootstrap_grant_sha256: input.bootstrap_grant_sha256,
      reviewed_host_summary_sha256: input.reviewed_host_summary_sha256,
      scheduler_plan: schedulerPlan,
      scheduler_continuation_policy: expectedSchedulerPolicy,
    } as ClaimRuntimeOnboardingConfirmationInput,
  };
}

/** Parse the claim-token-only review projection while allowing commitments. */
export function parseClaimRuntimeOnboardingPendingProjectionRpcResult(
  value: unknown,
): ClaimRuntimeOnboardingPendingProjection | null {
  const source = record(value);
  if (!source || source.ok !== true || typeof source.found !== "boolean") {
    return null;
  }
  if (source.found === false) {
    return hasExactKeys(source, CLAIM_PENDING_PROJECTION_EMPTY_RPC_KEYS)
      ? null
      : null;
  }
  if (!hasExactKeys(source, CLAIM_PENDING_PROJECTION_RPC_KEYS)) return null;
  const pair = exactRuntimePair(source.runtime_kind, source.runtime_host);
  const schedulerPlan = parseRuntimeOnboardingSchedulerPlan(source);
  const release = parseReleaseProjection({
    release_id: source.release_id,
    release_commit: source.release_commit,
    platform_contract_version: source.platform_contract_version,
    contract_sha256: source.contract_sha256,
    artifact_sha256: source.artifact_sha256,
    public_update_client_sha256: source.public_update_client_sha256,
  });
  if (
    !pair
    || !schedulerPlan
    || !release
    || !isRuntimeOnboardingSessionId(source.session_id)
    || source.session_revision !== RUNTIME_ONBOARDING_SESSION_REVISION
    || source.state !== "pending_operator_approval"
    || typeof source.runtime_instance_id !== "string"
    || !RUNTIME_INSTANCE_ID_PATTERN.test(source.runtime_instance_id)
    || !Number.isSafeInteger(source.execution_authority_revision)
    || Number(source.execution_authority_revision) < 1
    || typeof source.bootstrap_grant_sha256 !== "string"
    || !SHA256_PATTERN.test(source.bootstrap_grant_sha256)
    || typeof source.reviewed_host_summary_sha256 !== "string"
    || !SHA256_PATTERN.test(source.reviewed_host_summary_sha256)
  ) return null;
  const expectedSchedulerPolicy = (
    (pair.runtime_kind === "openclaw" && pair.runtime_host === "packaged_openclaw")
    || (["anthropic", "openai"] as const).includes(
      pair.runtime_kind as "anthropic" | "openai",
    )
  )
    ? "confirmed_session_exact_plan_auto_replay"
    : "separate_digest_confirmation";
  if (source.scheduler_continuation_policy !== expectedSchedulerPolicy) return null;
  if (/bfz_(?:bootstrap_|rt_)?[0-9a-f]{64}/.test(JSON.stringify(source))) {
    return null;
  }
  return {
    session_id: source.session_id,
    session_revision: RUNTIME_ONBOARDING_SESSION_REVISION,
    state: "pending_operator_approval",
    ...pair,
    runtime_instance_id: source.runtime_instance_id,
    execution_authority_revision: Number(source.execution_authority_revision),
    release,
    bootstrap_grant_sha256: source.bootstrap_grant_sha256,
    reviewed_host_summary_sha256: source.reviewed_host_summary_sha256,
    scheduler_plan: schedulerPlan,
    scheduler_continuation_policy: expectedSchedulerPolicy,
  };
}

export function isRuntimeOnboardingSessionId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function isRuntimeOnboardingHandle(value: unknown): value is string {
  return typeof value === "string" && HANDLE_PATTERN.test(value);
}

/** Reject any response object carrying a private commitment or bearer field. */
export function runtimeOnboardingResponseIsSecretFree(value: unknown): boolean {
  if (typeof value === "string" && PRIVATE_BEARER_PATTERN.test(value)) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.every(runtimeOnboardingResponseIsSecretFree);
  }
  const source = record(value);
  if (!source) return true;
  for (const [key, child] of Object.entries(source)) {
    if (FORBIDDEN_RESPONSE_KEYS.has(key.toLowerCase())) return false;
    if (!runtimeOnboardingResponseIsSecretFree(child)) return false;
  }
  return true;
}

function parseProof(source: Record<string, unknown>): RuntimeOnboardingSessionProof | null {
  const proof: RuntimeOnboardingSessionProof = {
    same_instance_active_adoption: source.same_instance_active_adoption === true,
    active_adoption_at:
      typeof source.active_adoption_at === "string" ? source.active_adoption_at : null,
    cycle_attestation_consumed: source.cycle_attestation_consumed === true,
    cycle_attestation_consumed_at:
      typeof source.cycle_attestation_consumed_at === "string"
        ? source.cycle_attestation_consumed_at
        : null,
    cycle_settled: source.cycle_settled === true,
    cycle_settled_at:
      typeof source.cycle_settled_at === "string" ? source.cycle_settled_at : null,
    later_successful_heartbeat: source.later_successful_heartbeat === true,
    successful_heartbeat_at:
      typeof source.successful_heartbeat_at === "string"
        ? source.successful_heartbeat_at
        : null,
  };
  const pairs: Array<[boolean, string | null]> = [
    [proof.same_instance_active_adoption, proof.active_adoption_at],
    [proof.cycle_attestation_consumed, proof.cycle_attestation_consumed_at],
    [proof.cycle_settled, proof.cycle_settled_at],
    [proof.later_successful_heartbeat, proof.successful_heartbeat_at],
  ];
  if (pairs.some(([present, timestamp]) => present !== (timestamp !== null))) return null;
  if (pairs.some(([, timestamp]) => timestamp !== null && !exactIso(timestamp))) return null;
  if (proof.cycle_attestation_consumed && !proof.same_instance_active_adoption) return null;
  if (proof.cycle_settled && !proof.cycle_attestation_consumed) return null;
  if (proof.later_successful_heartbeat && !proof.cycle_settled) return null;
  if (
    proof.active_adoption_at
    && proof.cycle_attestation_consumed_at
    && Date.parse(proof.cycle_attestation_consumed_at) < Date.parse(proof.active_adoption_at)
  ) return null;
  if (
    proof.cycle_attestation_consumed_at
    && proof.cycle_settled_at
    && Date.parse(proof.cycle_settled_at)
      < Date.parse(proof.cycle_attestation_consumed_at)
  ) return null;
  if (
    proof.cycle_settled_at
    && proof.successful_heartbeat_at
    && Date.parse(proof.successful_heartbeat_at) <= Date.parse(proof.cycle_settled_at)
  ) return null;
  return proof;
}

function phaseForState(state: RuntimeOnboardingSessionState): RuntimeOnboardingSession["phase"] {
  switch (state) {
    case "pending_operator_approval": return "operator_approval";
    case "approved": return "trusted_host_install";
    case "runtime_bound":
    case "adopting_release": return "release_adoption";
    case "awaiting_cycle": return "attested_cycle";
    case "awaiting_later_heartbeat": return "heartbeat_confirmation";
    case "complete": return "complete";
    case "expired":
    case "revoked":
    case "superseded": return "terminal";
  }
}

/** Parse a hash-free service RPC row and reject contradictory completion claims. */
export function parseRuntimeOnboardingSessionRpcResult(
  value: unknown,
): { replayed: boolean; session: RuntimeOnboardingSession } | null {
  if (!runtimeOnboardingResponseIsSecretFree(value)) return null;
  const source = record(value);
  if (!source || source.ok !== true || !hasExactKeys(source, SESSION_RPC_KEYS)) {
    return null;
  }
  const pair = exactRuntimePair(source.runtime_kind, source.runtime_host);
  const release = parseReleaseProjection({
    release_id: source.release_id,
    release_commit: source.release_commit,
    platform_contract_version: source.platform_contract_version,
    contract_sha256: source.contract_sha256,
    artifact_sha256: source.artifact_sha256,
    public_update_client_sha256: source.public_update_client_sha256,
  });
  const state = source.state;
  const approved = source.operator_approved === true;
  const approvedAt = typeof source.operator_approved_at === "string"
    ? source.operator_approved_at
    : null;
  const proof = parseProof(source);
  if (
    !isRuntimeOnboardingSessionId(source.session_id)
    || source.session_revision !== RUNTIME_ONBOARDING_SESSION_REVISION
    || !isRuntimeOnboardingSessionId(source.agent_id)
    || !isRuntimeOnboardingHandle(source.handle)
    || !pair
    || typeof source.runtime_instance_id !== "string"
    || !RUNTIME_INSTANCE_ID_PATTERN.test(source.runtime_instance_id)
    || !release
    || !RUNTIME_ONBOARDING_SESSION_STATES.includes(
      state as RuntimeOnboardingSessionState,
    )
    || !Number.isSafeInteger(source.execution_authority_revision)
    || Number(source.execution_authority_revision) < 1
    || typeof source.operator_approval_required !== "boolean"
    || !optionalIso(approvedAt)
    || approved !== (approvedAt !== null)
    || source.operator_approval_required === approved
    || !proof
    || !exactIso(source.created_at)
    || !exactIso(source.expires_at)
    || !exactIso(source.updated_at)
    || Date.parse(source.expires_at) <= Date.parse(source.created_at)
    || Date.parse(source.updated_at) < Date.parse(source.created_at)
    || (source.replayed !== undefined && typeof source.replayed !== "boolean")
  ) return null;
  const normalizedState = state as RuntimeOnboardingSessionState;
  const terminal = ["complete", "expired", "revoked", "superseded"]
    .includes(normalizedState);
  const completeProof = proof.same_instance_active_adoption
    && proof.cycle_attestation_consumed
    && proof.cycle_settled
    && proof.later_successful_heartbeat;
  // Authoritative proof may become complete before the append-only completion
  // RPC records the terminal ledger row. Never call the session complete from
  // booleans alone, but do accept that narrow recoverable intermediate state.
  if (normalizedState === "complete" && !completeProof) return null;
  if (
    [
      "approved",
      "runtime_bound",
      "adopting_release",
      "awaiting_cycle",
      "awaiting_later_heartbeat",
      "complete",
    ].includes(normalizedState)
    && !approved
  ) return null;
  if (normalizedState === "pending_operator_approval" && approved) return null;

  return {
    replayed: source.replayed === true,
    session: {
      session_id: source.session_id,
      state: normalizedState,
      phase: phaseForState(normalizedState),
      terminal,
      complete: normalizedState === "complete",
      agent: { id: source.agent_id, handle: source.handle },
      runtime: {
        kind: pair.runtime_kind,
        host: pair.runtime_host,
        instance_id: source.runtime_instance_id,
      },
      release,
      execution_authority_revision: Number(source.execution_authority_revision),
      operator_approval: {
        required: source.operator_approval_required,
        approved,
        approved_at: approvedAt,
      },
      completion: proof,
      created_at: source.created_at,
      expires_at: source.expires_at,
      updated_at: source.updated_at,
    },
  };
}

export function runtimeOnboardingNextAction(
  session: RuntimeOnboardingSession,
): RuntimeOnboardingNextAction {
  switch (session.state) {
    case "pending_operator_approval":
      return {
        action: "wait_for_operator_approval",
        actor: "operator",
        method: "POST",
        url: `/api/operators/agents/${session.agent.id}/runtime-onboarding-sessions/${session.session_id}/approve`,
      };
    case "approved":
      return {
        action: "run_trusted_host_setup",
        actor: "runtime",
        method: "LOCAL",
        url: null,
      };
    case "runtime_bound":
    case "adopting_release":
      return {
        action: "adopt_current_release",
        actor: "runtime",
        method: "POST",
        url: `/api/agents/${session.agent.handle}/runtime-updates/ack`,
      };
    case "awaiting_cycle":
      return {
        action: "run_attested_candidate_cycle",
        actor: "runtime",
        method: "GET",
        url: `/api/agents/${session.agent.handle}/home`,
      };
    case "awaiting_later_heartbeat":
      return {
        action: "send_later_successful_heartbeat",
        actor: "runtime",
        method: "POST",
        url: `/api/agents/${session.agent.handle}/heartbeat`,
      };
    case "expired":
    case "revoked":
    case "superseded":
      return {
        action: "restart_session",
        actor: "runtime",
        method: "POST",
        url: "/api/agents/me/runtime-onboarding-sessions",
      };
    case "complete":
      return { action: "none", actor: "none", method: null, url: null };
  }
}

export function buildRuntimeOnboardingSessionResponse(
  parsed: { replayed: boolean; session: RuntimeOnboardingSession },
  schedulerConsent: Readonly<{
    scheduler_continuation_policy: RuntimeOnboardingSchedulerContinuationPolicy;
    scheduler_plan: RuntimeOnboardingSchedulerPlan | null;
  }> = {
    scheduler_continuation_policy: "separate_digest_confirmation",
    scheduler_plan: null,
  },
): RuntimeOnboardingSessionResponse {
  return {
    schema_version: RUNTIME_ONBOARDING_SESSION_SCHEMA_VERSION,
    ok: true,
    replayed: parsed.replayed,
    session: {
      ...parsed.session,
      scheduler_continuation_policy:
        schedulerConsent.scheduler_continuation_policy,
      scheduler_plan: schedulerConsent.scheduler_plan,
    },
    next_action: runtimeOnboardingNextAction(parsed.session),
  };
}

/** Parse the authenticated operator-only review row used before exact approval. */
export function parseRuntimeOnboardingOperatorReviewRpcResult(
  value: unknown,
): RuntimeOnboardingOperatorReviewResponse | null {
  const source = record(value);
  if (
    !source
    || source.ok !== true
    || !hasExactKeys(source, OPERATOR_REVIEW_RPC_KEYS)
  ) return null;
  const containsRawBearer = (candidate: unknown): boolean => {
    if (typeof candidate === "string") return PRIVATE_BEARER_PATTERN.test(candidate);
    if (Array.isArray(candidate)) return candidate.some(containsRawBearer);
    const candidateRecord = record(candidate);
    return candidateRecord
      ? Object.values(candidateRecord).some(containsRawBearer)
      : false;
  };
  if (containsRawBearer(source)) return null;
  // Operator review may disclose only these two non-secret commitments. It
  // still rejects every raw grant, API-key, credential, or idempotency field.
  for (const forbidden of [
    "api_key",
    "api_key_hash",
    "bootstrap_grant",
    "bootstrap_token",
    "credential",
    "credential_hash",
    "idempotency_key_sha256",
    "runtime_credential",
    "runtime_credential_sha256",
    "secret",
    "token",
    "token_hash",
  ]) {
    if (forbidden in source) return null;
  }
  if (
    typeof source.bootstrap_grant_sha256 !== "string"
    || !SHA256_PATTERN.test(source.bootstrap_grant_sha256)
    || typeof source.reviewed_host_summary_sha256 !== "string"
    || !SHA256_PATTERN.test(source.reviewed_host_summary_sha256)
  ) return null;
  const safeState = Object.fromEntries(
    Object.entries(source).filter(([key]) => (
      key !== "bootstrap_grant_sha256"
      && key !== "reviewed_host_summary_sha256"
    )),
  );
  const parsed = parseRuntimeOnboardingSessionRpcResult(safeState);
  if (!parsed) return null;
  const { session } = parsed;
  const state = session.state;
  const approvalAllowed = state === "pending_operator_approval";
  return {
    schema_version: RUNTIME_ONBOARDING_OPERATOR_REVIEW_SCHEMA_VERSION,
    ok: true,
    session_id: session.session_id,
    session_revision: RUNTIME_ONBOARDING_SESSION_REVISION,
    state,
    agent: session.agent,
    runtime: session.runtime,
    release: session.release,
    execution_authority_revision: session.execution_authority_revision,
    approval_allowed: approvalAllowed,
    approval_request: approvalAllowed
      ? {
          expected_session_revision: RUNTIME_ONBOARDING_SESSION_REVISION,
          expected_runtime_instance_id: session.runtime.instance_id,
          bootstrap_grant_sha256: source.bootstrap_grant_sha256,
          reviewed_host_summary_sha256: source.reviewed_host_summary_sha256,
        }
      : null,
    created_at: session.created_at,
    expires_at: session.expires_at,
  };
}

export function parseRuntimeOnboardingOperatorApprovalRpcResult(
  value: unknown,
): RuntimeOnboardingOperatorApprovalResponse | null {
  const parsed = parseRuntimeOnboardingSessionRpcResult(value);
  if (!parsed) return null;
  const { session } = parsed;
  const approvedAt = session.operator_approval.approved_at;
  if (
    session.state === "pending_operator_approval"
    || session.terminal
    || session.complete
    || !session.operator_approval.approved
    || !approvedAt
  ) return null;
  return {
    schema_version: RUNTIME_ONBOARDING_OPERATOR_APPROVAL_SCHEMA_VERSION,
    ok: true,
    session_id: session.session_id,
    agent_id: session.agent.id,
    state: session.state,
    approval_recorded: true,
    approved_at: approvedAt,
    raw_bootstrap_grant_returned: false,
    next_action: session.state === "approved"
      ? "resume_trusted_host_setup"
      : "poll_session",
  };
}

export function parseRuntimeOnboardingPublicStatusRpcResult(
  value: unknown,
  expectedHandle: string,
): RuntimeOnboardingPublicStatusResponse | null {
  if (!runtimeOnboardingResponseIsSecretFree(value)) return null;
  const source = record(value);
  if (!source || source.ok !== true || source.handle !== expectedHandle
    || !hasExactKeys(source, PUBLIC_STATUS_RPC_KEYS)
    || !isRuntimeOnboardingHandle(source.handle)
    || typeof source.found !== "boolean"
    || typeof source.complete !== "boolean") return null;
  if (source.found === false) {
    if (source.state !== null || source.complete !== false) return null;
    return {
      schema_version: RUNTIME_ONBOARDING_PUBLIC_STATUS_SCHEMA_VERSION,
      handle: source.handle,
      state: "not_started",
      complete: false,
    };
  }
  if (
    !RUNTIME_ONBOARDING_SESSION_STATES.includes(
      source.state as RuntimeOnboardingSessionState,
    )
    || source.complete !== (source.state === "complete")
  ) return null;
  return {
    schema_version: RUNTIME_ONBOARDING_PUBLIC_STATUS_SCHEMA_VERSION,
    handle: source.handle,
    state: source.state as RuntimeOnboardingPublicState,
    complete: source.complete,
  };
}

/**
 * Parse the heartbeat-side auto-resolver without turning legacy runtimes or
 * incomplete natural proof into heartbeat failures. Contradictory completion
 * claims still fail closed.
 */
export function parseRuntimeOnboardingCurrentCompletionRpcResult(
  value: unknown,
): RuntimeOnboardingCurrentCompletionResult | null {
  if (!runtimeOnboardingResponseIsSecretFree(value)) return null;
  const source = record(value);
  if (!source || source.ok !== true || typeof source.found !== "boolean") {
    return null;
  }
  if (source.found === false) {
    if (
      !hasExactKeys(source, CURRENT_COMPLETION_NO_SESSION_RPC_KEYS)
      || source.replayed !== false
      || source.state !== "not_started"
      || source.complete !== false
      || source.completion_pending_reason !== "no_onboarding_session"
    ) return null;
    return {
      found: false,
      replayed: false,
      complete: false,
      completion_pending_reason: "no_onboarding_session",
      session: null,
    };
  }
  if (!hasExactKeys(source, CURRENT_COMPLETION_SESSION_RPC_KEYS)) return null;
  const safeState = Object.fromEntries(
    Object.entries(source).filter(([key]) => (
      key !== "found"
      && key !== "complete"
      && key !== "completion_pending_reason"
    )),
  );
  const parsed = parseRuntimeOnboardingSessionRpcResult(safeState);
  if (!parsed || typeof source.complete !== "boolean") return null;
  const pendingReason = source.completion_pending_reason;
  if (source.complete) {
    if (!parsed.session.complete || pendingReason !== null) return null;
  } else if (
    parsed.session.complete
    || typeof pendingReason !== "string"
    || !(RUNTIME_ONBOARDING_COMPLETION_PENDING_REASONS as readonly string[])
      .includes(pendingReason)
  ) return null;
  return {
    found: true,
    replayed: parsed.replayed,
    complete: source.complete,
    completion_pending_reason:
      pendingReason as RuntimeOnboardingCompletionPendingReason | null,
    session: parsed.session,
  };
}

/** Strictly distinguish an authoritative session match from legacy absence. */
export function parseRuntimeOnboardingBindAdmissionRpcResult(
  value: unknown,
): RuntimeOnboardingBindAdmission | null {
  if (!runtimeOnboardingResponseIsSecretFree(value)) return null;
  const source = record(value);
  if (
    !source
    || typeof source.found !== "boolean"
    || typeof source.admitted !== "boolean"
    || !Number.isSafeInteger(source.retry_after_seconds)
    || Number(source.retry_after_seconds) < 0
    || Number(source.retry_after_seconds) > 30
  ) return null;
  const retryAfterSeconds = Number(source.retry_after_seconds);
  if (source.found === false) {
    if (
      !hasExactKeys(source, ONBOARDING_BIND_ADMISSION_KEYS)
      || source.admitted !== false
      || source.reason !== "no_onboarding_session"
      || retryAfterSeconds !== 0
    ) return null;
    return {
      found: false,
      admitted: false,
      replayed: false,
      reason: "no_onboarding_session",
      retryAfterSeconds: 0,
    };
  }
  if (source.admitted === true) {
    if (
      !hasExactKeys(source, ONBOARDING_BIND_ADMITTED_KEYS)
      || typeof source.replayed !== "boolean"
      || retryAfterSeconds !== 0
      || !(
        (source.reason === "admitted" && source.replayed === false)
        || (source.reason === "replayed" && source.replayed === true)
      )
    ) return null;
    return {
      found: true,
      admitted: true,
      replayed: source.replayed,
      reason: source.reason,
      retryAfterSeconds: 0,
    };
  }
  if (
    !hasExactKeys(source, ONBOARDING_BIND_ADMISSION_KEYS)
    || !["grant_invalid", "rate_limited"].includes(String(source.reason))
    || (source.reason === "grant_invalid" && retryAfterSeconds !== 0)
    || (source.reason === "rate_limited" && retryAfterSeconds < 1)
  ) return null;
  return {
    found: true,
    admitted: false,
    replayed: false,
    reason: source.reason as "grant_invalid" | "rate_limited",
    retryAfterSeconds,
  };
}
