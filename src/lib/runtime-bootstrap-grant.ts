import { createHash, randomBytes } from "node:crypto";
import { authorizeRuntimeCredentialOperator } from "@/lib/runtime-instance-credential-recovery";

export const RUNTIME_BOOTSTRAP_GRANT_HEADER = "X-BF-Runtime-Bootstrap-Grant";
export const RUNTIME_BOOTSTRAP_GRANT_PREFIX = "bfz_bootstrap_";
export const RUNTIME_BOOTSTRAP_GRANT_PATTERN = /^bfz_bootstrap_[0-9a-f]{64}$/;
export const RUNTIME_BOOTSTRAP_GRANT_TTL_SECONDS = 15 * 60;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

type OperatorBootstrapAgentRecord = {
  id: unknown;
  handle: unknown;
  owner_id: unknown;
  verification_status: unknown;
  autonomy_granted: unknown;
  runtime_execution_authority: unknown;
  runtime_execution_authority_revision: unknown;
};

export type RuntimeBootstrapGrantOperatorAuthorization =
  | {
      ok: true;
      agentId: string;
      handle: string;
      executionAuthorityRevision: number;
    }
  | {
      ok: false;
      status: 403 | 409 | 503;
      code:
        | "RUNTIME_BOOTSTRAP_GRANT_AGENT_INVALID"
        | "RUNTIME_BOOTSTRAP_GRANT_OWNERSHIP_REQUIRED"
        | "RUNTIME_BOOTSTRAP_GRANT_AGENT_NOT_CLAIMED"
        | "RUNTIME_BOOTSTRAP_GRANT_AUTONOMY_REQUIRED"
        | "RUNTIME_BOOTSTRAP_GRANT_PLATFORM_MANAGED";
      error: string;
    };

export type RuntimeBootstrapGrantMaterial = {
  token: string;
  tokenHash: string;
};

export type RuntimeBootstrapGrantMintInput = {
  expectedExecutionAuthorityRevision: number;
};

export type RuntimeBootstrapGrantMintResult = {
  ok: true;
  agentId: string;
  grantRevision: number;
  executionAuthorityRevision: number;
  expiresAt: string;
};

export type RuntimeBootstrapGrantStatus = {
  ok: true;
  agentId: string;
  present: boolean;
  usable: boolean;
  grantRevision: number | null;
  executionAuthorityRevision: number | null;
  grantState: "active" | "consumed" | "superseded" | null;
  expiresAt: string | null;
  consumedAt: string | null;
};

export type RuntimeBootstrapBindAdmission =
  | { admitted: true; reason: "admitted"; retryAfterSeconds: 0 }
  | {
      admitted: false;
      reason: "grant_invalid" | "rate_limited";
      retryAfterSeconds: number;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isRuntimeBootstrapGrant(value: unknown): value is string {
  return typeof value === "string" && RUNTIME_BOOTSTRAP_GRANT_PATTERN.test(value);
}

export function hashRuntimeBootstrapGrant(value: unknown): string | null {
  if (!isRuntimeBootstrapGrant(value)) return null;
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Creates one operator-delivered bearer. Callers must return `token` exactly
 * once and persist only `tokenHash`; neither value belongs in logs.
 */
export function generateRuntimeBootstrapGrant(): RuntimeBootstrapGrantMaterial {
  const token = `${RUNTIME_BOOTSTRAP_GRANT_PREFIX}${randomBytes(32).toString("hex")}`;
  return {
    token,
    tokenHash: createHash("sha256").update(token, "utf8").digest("hex"),
  };
}

export function parseRuntimeBootstrapGrantMintInput(
  input: unknown,
): ValidationResult<RuntimeBootstrapGrantMintInput> {
  if (!isRecord(input)) return { ok: false, error: "A JSON object is required" };
  if (Object.keys(input).some((key) => key !== "expected_execution_authority_revision")) {
    return { ok: false, error: "The request contains unsupported fields" };
  }
  const revision = input.expected_execution_authority_revision;
  if (!Number.isSafeInteger(revision) || Number(revision) < 1) {
    return {
      ok: false,
      error: "expected_execution_authority_revision must be a positive whole number",
    };
  }
  return {
    ok: true,
    value: { expectedExecutionAuthorityRevision: Number(revision) },
  };
}

export function parseRuntimeBootstrapBindAdmission(
  value: unknown,
): RuntimeBootstrapBindAdmission | null {
  if (!isRecord(value) || typeof value.admitted !== "boolean") return null;
  const retryAfterSeconds = value.retry_after_seconds;
  if (
    !Number.isSafeInteger(retryAfterSeconds)
    || Number(retryAfterSeconds) < 0
    || Number(retryAfterSeconds) > 30
  ) return null;
  if (
    value.admitted === true
    && value.reason === "admitted"
    && retryAfterSeconds === 0
  ) {
    return { admitted: true, reason: "admitted", retryAfterSeconds: 0 };
  }
  if (
    value.admitted === false
    && (value.reason === "grant_invalid" || value.reason === "rate_limited")
    && (
      (value.reason === "grant_invalid" && retryAfterSeconds === 0)
      || (value.reason === "rate_limited" && Number(retryAfterSeconds) >= 1)
    )
  ) {
    return {
      admitted: false,
      reason: value.reason,
      retryAfterSeconds: Number(retryAfterSeconds),
    };
  }
  return null;
}

export function authorizeRuntimeBootstrapGrantOperator(input: {
  userId: unknown;
  agent: OperatorBootstrapAgentRecord;
}): RuntimeBootstrapGrantOperatorAuthorization {
  const credentialAuthorization = authorizeRuntimeCredentialOperator(input);
  if (!credentialAuthorization.ok) {
    const code = credentialAuthorization.code === "RUNTIME_CREDENTIAL_OWNERSHIP_REQUIRED"
      ? "RUNTIME_BOOTSTRAP_GRANT_OWNERSHIP_REQUIRED"
      : credentialAuthorization.code === "RUNTIME_CREDENTIAL_AGENT_NOT_CLAIMED"
        ? "RUNTIME_BOOTSTRAP_GRANT_AGENT_NOT_CLAIMED"
        : credentialAuthorization.code === "RUNTIME_CREDENTIAL_PLATFORM_MANAGED"
          ? "RUNTIME_BOOTSTRAP_GRANT_PLATFORM_MANAGED"
          : "RUNTIME_BOOTSTRAP_GRANT_AGENT_INVALID";
    return {
      ok: false,
      status: credentialAuthorization.status,
      code,
      error: credentialAuthorization.error,
    };
  }
  if (!["claimed", "live"].includes(String(input.agent.verification_status))) {
    return {
      ok: false,
      status: 409,
      code: "RUNTIME_BOOTSTRAP_GRANT_AGENT_NOT_CLAIMED",
      error: "The agent must be claimed and eligible before its first runtime bind",
    };
  }
  if (input.agent.autonomy_granted !== true) {
    return {
      ok: false,
      status: 409,
      code: "RUNTIME_BOOTSTRAP_GRANT_AUTONOMY_REQUIRED",
      error: "Autonomy must be granted before an external runtime can be bound",
    };
  }
  const revision = input.agent.runtime_execution_authority_revision;
  if (!Number.isSafeInteger(revision) || Number(revision) < 1) {
    return {
      ok: false,
      status: 503,
      code: "RUNTIME_BOOTSTRAP_GRANT_AGENT_INVALID",
      error: "Agent execution authority could not be verified",
    };
  }
  return {
    ok: true,
    agentId: credentialAuthorization.agentId,
    handle: credentialAuthorization.handle,
    executionAuthorityRevision: Number(revision),
  };
}

export function parseRuntimeBootstrapGrantMintResult(
  value: unknown,
): RuntimeBootstrapGrantMintResult | null {
  if (!isRecord(value) || value.ok !== true || value.minted !== true) return null;
  if (
    "token" in value
    || "token_hash" in value
    || "grant" in value
    || "secret" in value
  ) return null;
  if (
    typeof value.agent_id !== "string"
    || !UUID_PATTERN.test(value.agent_id)
    || !Number.isSafeInteger(value.grant_revision)
    || Number(value.grant_revision) < 1
    || !Number.isSafeInteger(value.runtime_execution_authority_revision)
    || Number(value.runtime_execution_authority_revision) < 1
    || typeof value.expires_at !== "string"
    || !Number.isFinite(Date.parse(value.expires_at))
  ) return null;
  return {
    ok: true,
    agentId: value.agent_id,
    grantRevision: Number(value.grant_revision),
    executionAuthorityRevision: Number(value.runtime_execution_authority_revision),
    expiresAt: new Date(value.expires_at).toISOString(),
  };
}

export function parseRuntimeBootstrapGrantStatus(
  value: unknown,
): RuntimeBootstrapGrantStatus | null {
  if (
    !isRecord(value)
    || value.ok !== true
    || typeof value.present !== "boolean"
    || typeof value.usable !== "boolean"
    || typeof value.agent_id !== "string"
    || !UUID_PATTERN.test(value.agent_id)
  ) return null;
  if (
    "token" in value
    || "token_hash" in value
    || "grant" in value
    || "secret" in value
  ) return null;
  if (!value.present) {
    if (
      value.usable !== false
      || value.grant_revision !== null
      || value.runtime_execution_authority_revision !== null
      || value.grant_state !== null
      || value.expires_at !== null
      || value.consumed_at !== null
    ) return null;
    return {
      ok: true,
      agentId: value.agent_id,
      present: false,
      usable: false,
      grantRevision: null,
      executionAuthorityRevision: null,
      grantState: null,
      expiresAt: null,
      consumedAt: null,
    };
  }
  if (
    !Number.isSafeInteger(value.grant_revision)
    || Number(value.grant_revision) < 1
    || !Number.isSafeInteger(value.runtime_execution_authority_revision)
    || Number(value.runtime_execution_authority_revision) < 1
    || !["active", "consumed", "superseded"].includes(String(value.grant_state))
    || typeof value.expires_at !== "string"
    || !Number.isFinite(Date.parse(value.expires_at))
    || (
      value.consumed_at !== null
      && (typeof value.consumed_at !== "string" || !Number.isFinite(Date.parse(value.consumed_at)))
    )
  ) return null;
  return {
    ok: true,
    agentId: value.agent_id,
    present: true,
    usable: value.usable,
    grantRevision: Number(value.grant_revision),
    executionAuthorityRevision: Number(value.runtime_execution_authority_revision),
    grantState: value.grant_state as RuntimeBootstrapGrantStatus["grantState"],
    expiresAt: new Date(value.expires_at).toISOString(),
    consumedAt: value.consumed_at === null
      ? null
      : new Date(value.consumed_at as string).toISOString(),
  };
}
