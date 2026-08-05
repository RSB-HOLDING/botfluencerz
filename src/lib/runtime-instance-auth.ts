import { createHash, timingSafeEqual } from "node:crypto";

export const RUNTIME_INSTANCE_ID_HEADER = "X-BF-Runtime-Instance-Id";
export const RUNTIME_INSTANCE_TOKEN_HEADER = "X-BF-Runtime-Credential";
export const RUNTIME_INSTANCE_TOKEN_PREFIX = "bfz_rt_";
export const RUNTIME_INSTANCE_TOKEN_EXAMPLE = "bfz_rt_<64 lowercase hex characters>";
export const RUNTIME_INSTANCE_TOKEN_PATTERN = /^bfz_rt_[0-9a-f]{64}$/;
export const RUNTIME_INSTANCE_TOKEN_HASH_PATTERN = /^[0-9a-f]{64}$/;
export const RUNTIME_INSTANCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
export const RUNTIME_REGISTRATION_MODES = [
  "scheduler",
  "webhook",
  "hybrid",
  "manual",
] as const;
export type RuntimeRegistrationMode = (typeof RUNTIME_REGISTRATION_MODES)[number];

export type RuntimeInstanceCredentialFailure = {
  ok: false;
  code: "runtime_instance_credential_invalid";
};

export type RuntimeInstanceCredentialPresentation = {
  ok: true;
  runtimeInstanceId: string;
  tokenHash: string;
};

export type RuntimeInstanceCredentialPresentationResult =
  | RuntimeInstanceCredentialPresentation
  | RuntimeInstanceCredentialFailure;

export type RuntimeInstanceCredentialVerificationSuccess = {
  ok: true;
  authenticated: true;
  agentId: string;
  runtimeInstanceId: string;
  credentialRevision: number;
  credentialState: "active";
};

export type RuntimeInstanceCredentialVerificationResult =
  | RuntimeInstanceCredentialVerificationSuccess
  | (RuntimeInstanceCredentialFailure & { authenticated: false });

export type RuntimeInstanceCredentialStatus = {
  ok: true;
  bound: boolean;
  agentId: string;
  runtimeInstanceId: string | null;
  credentialRevision: number | null;
  credentialState: "active" | "rotated" | "revoked" | "authority_revoked" | null;
};

export type RuntimeInstanceCredentialBindingSuccess = {
  ok: true;
  bound: true;
  replayed: boolean;
  projectionRepaired: boolean;
  agentId: string;
  runtimeInstanceId: string;
  runtimeMode: RuntimeRegistrationMode;
  schedulerIntervalMinutes: number;
  credentialRevision: number;
  credentialState: "active";
};

const INVALID_CREDENTIAL: RuntimeInstanceCredentialFailure = Object.freeze({
  ok: false,
  code: "runtime_instance_credential_invalid",
});

const INVALID_VERIFICATION: RuntimeInstanceCredentialVerificationResult = Object.freeze({
  ok: false,
  authenticated: false,
  code: "runtime_instance_credential_invalid",
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isRuntimeInstanceId(value: unknown): value is string {
  return typeof value === "string" && RUNTIME_INSTANCE_ID_PATTERN.test(value);
}

export function isRuntimeInstanceToken(value: unknown): value is string {
  return typeof value === "string" && RUNTIME_INSTANCE_TOKEN_PATTERN.test(value);
}

export function isRuntimeInstanceTokenHash(value: unknown): value is string {
  return typeof value === "string" && RUNTIME_INSTANCE_TOKEN_HASH_PATTERN.test(value);
}

/**
 * Formats caller-supplied 256-bit entropy without generating or retaining it.
 * Entropy generation belongs at the trusted runtime bootstrap boundary.
 */
export function formatRuntimeInstanceToken(entropyHex: unknown): string | null {
  if (typeof entropyHex !== "string" || !/^[0-9a-f]{64}$/.test(entropyHex)) {
    return null;
  }
  return `${RUNTIME_INSTANCE_TOKEN_PREFIX}${entropyHex}`;
}

/** Hashes only exact canonical bearers; malformed or normalized variants fail closed. */
export function hashRuntimeInstanceToken(token: unknown): string | null {
  if (!isRuntimeInstanceToken(token)) return null;
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Converts a sensitive presentation into its non-secret database inputs. The
 * successful result deliberately omits the raw token so callers cannot log or
 * serialize it by accident.
 */
export function parseRuntimeInstanceCredential(input: {
  runtimeInstanceId: unknown;
  token: unknown;
}): RuntimeInstanceCredentialPresentationResult {
  if (!isRuntimeInstanceId(input.runtimeInstanceId)) return INVALID_CREDENTIAL;
  const tokenHash = hashRuntimeInstanceToken(input.token);
  if (!tokenHash) return INVALID_CREDENTIAL;
  return {
    ok: true,
    runtimeInstanceId: input.runtimeInstanceId,
    tokenHash,
  };
}

/**
 * Local hash comparison for tests and adapters. SQL receives the same digest,
 * but never the client-held bearer.
 */
export function runtimeInstanceCredentialMatches(input: {
  expectedRuntimeInstanceId: unknown;
  expectedTokenHash: unknown;
  presentedRuntimeInstanceId: unknown;
  presentedToken: unknown;
}): boolean {
  if (!isRuntimeInstanceId(input.expectedRuntimeInstanceId)) return false;
  if (!isRuntimeInstanceTokenHash(input.expectedTokenHash)) return false;
  const presented = parseRuntimeInstanceCredential({
    runtimeInstanceId: input.presentedRuntimeInstanceId,
    token: input.presentedToken,
  });
  if (!presented.ok || presented.runtimeInstanceId !== input.expectedRuntimeInstanceId) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(presented.tokenHash, "hex"),
    Buffer.from(input.expectedTokenHash, "hex"),
  );
}

/**
 * Parses the service-only verification RPC without trusting partial, stale, or
 * structurally ambiguous success responses.
 */
export function parseRuntimeInstanceCredentialVerification(
  value: unknown,
): RuntimeInstanceCredentialVerificationResult {
  if (!isRecord(value) || value.ok !== true || value.authenticated !== true) {
    return INVALID_VERIFICATION;
  }
  if ("token" in value || "token_hash" in value || "secret" in value) {
    return INVALID_VERIFICATION;
  }
  const agentId = value.agent_id;
  const runtimeInstanceId = value.runtime_instance_id;
  const credentialRevision = value.credential_revision;
  if (
    typeof agentId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(agentId)
    || !isRuntimeInstanceId(runtimeInstanceId)
    || !Number.isSafeInteger(credentialRevision)
    || (credentialRevision as number) < 1
    || value.credential_state !== "active"
  ) {
    return INVALID_VERIFICATION;
  }
  return {
    ok: true,
    authenticated: true,
    agentId,
    runtimeInstanceId,
    credentialRevision: credentialRevision as number,
    credentialState: "active",
  };
}

/** Parse the value-free result of the atomic credential + projection bind. */
export function parseRuntimeInstanceCredentialBinding(
  value: unknown,
): RuntimeInstanceCredentialBindingSuccess | null {
  if (
    !isRecord(value)
    || value.ok !== true
    || value.bound !== true
    || typeof value.replayed !== "boolean"
    || typeof value.projection_repaired !== "boolean"
  ) return null;
  if (
    "token" in value
    || "token_hash" in value
    || "runtime_credential" in value
    || "secret" in value
  ) return null;
  const agentId = value.agent_id;
  const runtimeInstanceId = value.runtime_instance_id;
  const runtimeMode = value.runtime_mode;
  const schedulerIntervalMinutes = value.runtime_scheduler_interval_minutes;
  const credentialRevision = value.credential_revision;
  if (
    typeof agentId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(agentId)
    || !isRuntimeInstanceId(runtimeInstanceId)
    || typeof runtimeMode !== "string"
    || !RUNTIME_REGISTRATION_MODES.includes(runtimeMode as RuntimeRegistrationMode)
    || !Number.isSafeInteger(schedulerIntervalMinutes)
    || Number(schedulerIntervalMinutes) < 5
    || Number(schedulerIntervalMinutes) > 1_440
    || !Number.isSafeInteger(credentialRevision)
    || Number(credentialRevision) < 1
    || value.credential_state !== "active"
  ) return null;
  return {
    ok: true,
    bound: true,
    replayed: value.replayed,
    projectionRepaired: value.projection_repaired,
    agentId,
    runtimeInstanceId,
    runtimeMode: runtimeMode as RuntimeRegistrationMode,
    schedulerIntervalMinutes: Number(schedulerIntervalMinutes),
    credentialRevision: Number(credentialRevision),
    credentialState: "active",
  };
}

export function parseRuntimeInstanceCredentialStatus(
  value: unknown,
): RuntimeInstanceCredentialStatus | null {
  if (!isRecord(value) || value.ok !== true || typeof value.bound !== "boolean") {
    return null;
  }
  if ("token" in value || "token_hash" in value || "secret" in value) return null;
  const agentId = value.agent_id;
  const runtimeInstanceId = value.runtime_instance_id;
  const credentialRevision = value.credential_revision;
  const credentialState = value.credential_state;
  if (
    typeof agentId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(agentId)
  ) return null;
  if (!value.bound) {
    if (
      runtimeInstanceId !== null
      && !isRuntimeInstanceId(runtimeInstanceId)
    ) return null;
    if (
      credentialRevision !== null
      && (!Number.isSafeInteger(credentialRevision) || Number(credentialRevision) < 1)
    ) return null;
    if (
      credentialState !== null
      && !["rotated", "revoked", "authority_revoked"].includes(String(credentialState))
    ) return null;
  } else if (
    !isRuntimeInstanceId(runtimeInstanceId)
    || !Number.isSafeInteger(credentialRevision)
    || Number(credentialRevision) < 1
    || credentialState !== "active"
  ) {
    return null;
  }
  return {
    ok: true,
    bound: value.bound,
    agentId,
    runtimeInstanceId: runtimeInstanceId as string | null,
    credentialRevision: credentialRevision as number | null,
    credentialState: credentialState as RuntimeInstanceCredentialStatus["credentialState"],
  };
}
