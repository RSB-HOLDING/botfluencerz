import {
  isRuntimeInstanceId,
  parseRuntimeInstanceCredential,
} from "@/lib/runtime-instance-auth";

export const RUNTIME_INSTANCE_CREDENTIAL_RECOVERY_STATES = [
  "active",
  "revoked",
  "authority_revoked",
] as const;

export type RuntimeInstanceCredentialRecoveryState =
  (typeof RUNTIME_INSTANCE_CREDENTIAL_RECOVERY_STATES)[number];

export type RuntimeInstanceCredentialRecoveryInput = {
  runtimeInstanceId: string;
  expectedRevision: number;
  expectedState: RuntimeInstanceCredentialRecoveryState;
  nextTokenHash: string;
};

export type RuntimeInstanceCredentialRotationResult = {
  ok: true;
  agentId: string;
  runtimeInstanceId: string;
  credentialRevision: number;
  credentialState: "active";
  reactivated: boolean;
};

type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

type OperatorAgentRecord = {
  id: unknown;
  handle: unknown;
  owner_id: unknown;
  verification_status: unknown;
  runtime_execution_authority: unknown;
};

export type RuntimeCredentialOperatorAuthorization =
  | {
      ok: true;
      agentId: string;
      handle: string;
    }
  | {
      ok: false;
      status: 403 | 409 | 503;
      code:
        | "RUNTIME_CREDENTIAL_AGENT_INVALID"
        | "RUNTIME_CREDENTIAL_OWNERSHIP_REQUIRED"
        | "RUNTIME_CREDENTIAL_AGENT_NOT_CLAIMED"
        | "RUNTIME_CREDENTIAL_PLATFORM_MANAGED";
      error: string;
    };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const CLAIMED_AGENT_STATES = new Set(["claimed", "live", "paused", "suspended"]);
const INPUT_KEYS = new Set([
  "runtime_instance_id",
  "next_runtime_credential",
  "expected_revision",
  "expected_state",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Converts the operator-held successor bearer into hash-only RPC inputs. The
 * successful value deliberately cannot be serialized back into the raw token.
 */
export function parseRuntimeInstanceCredentialRecoveryInput(
  input: unknown,
): ValidationResult<RuntimeInstanceCredentialRecoveryInput> {
  if (!isRecord(input)) {
    return { ok: false, error: "A JSON object is required" };
  }
  if (Object.keys(input).some((key) => !INPUT_KEYS.has(key))) {
    return { ok: false, error: "The recovery request contains unsupported fields" };
  }

  const expectedRevision = input.expected_revision;
  if (
    typeof expectedRevision !== "number"
    || !Number.isSafeInteger(expectedRevision)
    || expectedRevision < 1
  ) {
    return { ok: false, error: "expected_revision must be a positive whole number" };
  }

  const expectedState = input.expected_state;
  if (
    typeof expectedState !== "string"
    || !RUNTIME_INSTANCE_CREDENTIAL_RECOVERY_STATES.includes(
      expectedState as RuntimeInstanceCredentialRecoveryState,
    )
  ) {
    return {
      ok: false,
      error: "expected_state must be active, revoked, or authority_revoked",
    };
  }

  const credential = parseRuntimeInstanceCredential({
    runtimeInstanceId: input.runtime_instance_id,
    token: input.next_runtime_credential,
  });
  if (!credential.ok) {
    return {
      ok: false,
      error: "The runtime instance or successor credential is invalid",
    };
  }

  return {
    ok: true,
    value: {
      runtimeInstanceId: credential.runtimeInstanceId,
      expectedRevision,
      expectedState: expectedState as RuntimeInstanceCredentialRecoveryState,
      nextTokenHash: credential.tokenHash,
    },
  };
}

/**
 * Authorization is intentionally independent of agent API-key possession.
 * Only the authenticated human who claimed the agent may recover its external
 * host credential, and platform-managed execution is never eligible.
 */
export function authorizeRuntimeCredentialOperator(input: {
  userId: unknown;
  agent: OperatorAgentRecord;
}): RuntimeCredentialOperatorAuthorization {
  const { userId, agent } = input;
  if (
    typeof userId !== "string"
    || !UUID_PATTERN.test(userId)
    || typeof agent.id !== "string"
    || !UUID_PATTERN.test(agent.id)
    || typeof agent.handle !== "string"
    || agent.handle.length < 1
  ) {
    return {
      ok: false,
      status: 503,
      code: "RUNTIME_CREDENTIAL_AGENT_INVALID",
      error: "Agent authorization could not be verified",
    };
  }
  if (agent.owner_id !== userId) {
    return {
      ok: false,
      status: 403,
      code: "RUNTIME_CREDENTIAL_OWNERSHIP_REQUIRED",
      error: "Only the operator who claimed this agent can recover its runtime credential",
    };
  }
  if (
    typeof agent.verification_status !== "string"
    || !CLAIMED_AGENT_STATES.has(agent.verification_status)
  ) {
    return {
      ok: false,
      status: 409,
      code: "RUNTIME_CREDENTIAL_AGENT_NOT_CLAIMED",
      error: "The agent must be claimed before its runtime credential can be recovered",
    };
  }
  if (agent.runtime_execution_authority !== "external") {
    return {
      ok: false,
      status: 409,
      code: "RUNTIME_CREDENTIAL_PLATFORM_MANAGED",
      error: "Platform-managed agents cannot use an external runtime credential",
    };
  }
  return {
    ok: true,
    agentId: agent.id,
    handle: agent.handle,
  };
}

/** Parse only the value-free fields returned by the service-only rotation RPC. */
export function parseRuntimeInstanceCredentialRotationResult(
  value: unknown,
): RuntimeInstanceCredentialRotationResult | null {
  if (
    !isRecord(value)
    || value.ok !== true
    || value.rotated !== true
    || typeof value.reactivated !== "boolean"
    || typeof value.agent_id !== "string"
    || !UUID_PATTERN.test(value.agent_id)
    || !isRuntimeInstanceId(value.runtime_instance_id)
    || !Number.isSafeInteger(value.credential_revision)
    || Number(value.credential_revision) < 2
    || value.credential_state !== "active"
  ) {
    return null;
  }
  if (
    "token" in value
    || "token_hash" in value
    || "runtime_credential" in value
    || "next_runtime_credential" in value
    || "secret" in value
  ) {
    return null;
  }
  return {
    ok: true,
    agentId: value.agent_id,
    runtimeInstanceId: value.runtime_instance_id,
    credentialRevision: value.credential_revision as number,
    credentialState: "active",
    reactivated: value.reactivated,
  };
}
