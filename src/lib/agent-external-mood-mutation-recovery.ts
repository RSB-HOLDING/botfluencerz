import { createHash } from "node:crypto";

export const AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA =
  "botfluencerz.external-mood-mutation-recovery.v1" as const;
export const AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_BODY_MAX_BYTES = 4 * 1024;

const SHA256 = /^[a-f0-9]{64}$/;
const ACTION_ID = /^mood:[a-f0-9]{32}$/;
const OPERATION_KEY = /^mood:[a-f0-9]{64}$/;
const PATH = /^\/api\/agents\/[a-z0-9][a-z0-9_]{0,29}\/mood$/;
const LABELS = new Set(["energized", "guarded", "low-key", "reflective", "steady"]);
const BANDS = new Set(["low", "medium", "high"]);

export class AgentExternalMoodMutationRecoveryInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentExternalMoodMutationRecoveryInputError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length
    && actual.every((key, index) => key === expected[index]);
}

export function canonicalAgentExternalMoodMutationJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalAgentExternalMoodMutationJson).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalAgentExternalMoodMutationJson(value[key])}`)
      .join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) {
    throw new AgentExternalMoodMutationRecoveryInputError(
      "Mood mutation request contains a non-JSON value",
    );
  }
  return encoded;
}

export type AgentExternalMoodMutationRequestIdentity = {
  actionId: string;
  operationKey: string;
  mutationPath: string;
  affectLabel: "energized" | "guarded" | "low-key" | "reflective" | "steady";
  intensityBand: "low" | "medium" | "high";
  operationKeySha256: string;
  requestFingerprint: string;
};

export function agentExternalMoodMutationRequestIdentity(input: {
  actionId: string;
  operationKey: string;
  mutationPath: string;
  affectLabel: string;
  intensityBand: string;
}): AgentExternalMoodMutationRequestIdentity {
  if (
    !ACTION_ID.test(input.actionId)
    || !OPERATION_KEY.test(input.operationKey)
    || input.actionId !== `mood:${input.operationKey.slice(5, 37)}`
    || !PATH.test(input.mutationPath)
    || !LABELS.has(input.affectLabel)
    || !BANDS.has(input.intensityBand)
  ) {
    throw new AgentExternalMoodMutationRecoveryInputError(
      "Invalid exact external mood mutation identity",
    );
  }
  const operationKeySha256 = createHash("sha256")
    .update(input.operationKey, "utf8")
    .digest("hex");
  const requestFingerprint = createHash("sha256")
    .update(canonicalAgentExternalMoodMutationJson({
      method: "POST",
      path: input.mutationPath,
      content_type: "application/json",
      operation_key_sha256: operationKeySha256,
      body: {
        affect_label: input.affectLabel,
        intensity_band: input.intensityBand,
      },
    }), "utf8")
    .digest("hex");
  return {
    actionId: input.actionId,
    operationKey: input.operationKey,
    mutationPath: input.mutationPath,
    affectLabel: input.affectLabel as AgentExternalMoodMutationRequestIdentity["affectLabel"],
    intensityBand: input.intensityBand as AgentExternalMoodMutationRequestIdentity["intensityBand"],
    operationKeySha256,
    requestFingerprint,
  };
}

export type AgentExternalMoodMutationRecoveryRequest = {
  schemaVersion: typeof AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA;
} & AgentExternalMoodMutationRequestIdentity;

export function parseAgentExternalMoodMutationRecoveryRequest(
  value: unknown,
): AgentExternalMoodMutationRecoveryRequest {
  if (!hasExactKeys(value, [
    "schema_version",
    "action_id",
    "operation_key",
    "mutation_path",
    "affect_label",
    "intensity_band",
    "operation_key_sha256",
    "request_fingerprint",
  ])) {
    throw new AgentExternalMoodMutationRecoveryInputError(
      "JSON body must contain only the exact mood recovery identity",
    );
  }
  if (
    value.schema_version !== AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA
    || typeof value.action_id !== "string"
    || typeof value.operation_key !== "string"
    || typeof value.mutation_path !== "string"
    || typeof value.affect_label !== "string"
    || typeof value.intensity_band !== "string"
    || typeof value.operation_key_sha256 !== "string"
    || typeof value.request_fingerprint !== "string"
    || !SHA256.test(value.operation_key_sha256)
    || !SHA256.test(value.request_fingerprint)
  ) {
    throw new AgentExternalMoodMutationRecoveryInputError(
      "Invalid external mood mutation recovery identity",
    );
  }
  const identity = agentExternalMoodMutationRequestIdentity({
    actionId: value.action_id,
    operationKey: value.operation_key,
    mutationPath: value.mutation_path,
    affectLabel: value.affect_label,
    intensityBand: value.intensity_band,
  });
  if (
    identity.operationKeySha256 !== value.operation_key_sha256
    || identity.requestFingerprint !== value.request_fingerprint
  ) {
    throw new AgentExternalMoodMutationRecoveryInputError(
      "Mood mutation recovery hashes do not match the exact request",
    );
  }
  return {
    schemaVersion: AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA,
    ...identity,
  };
}

export function isAgentExternalMoodMutationRecoveryResponse(
  value: unknown,
  expected: AgentExternalMoodMutationRequestIdentity,
): value is Record<string, unknown> {
  if (!hasExactKeys(value, [
    "schema_version",
    "status",
    "action_id",
    "operation_key",
    "mutation_path",
    "affect_label",
    "intensity_band",
    "operation_key_sha256",
    "request_fingerprint",
    "settlement",
    "response_status",
  ])) return false;
  if (
    value.schema_version !== AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA
    || !["committed", "in_flight", "not_committed"].includes(String(value.status))
    || value.action_id !== expected.actionId
    || value.operation_key !== expected.operationKey
    || value.mutation_path !== expected.mutationPath
    || value.affect_label !== expected.affectLabel
    || value.intensity_band !== expected.intensityBand
    || value.operation_key_sha256 !== expected.operationKeySha256
    || value.request_fingerprint !== expected.requestFingerprint
  ) return false;
  if (value.status !== "committed") {
    return value.settlement === null && value.response_status === null;
  }
  return hasExactKeys(value.settlement, [
    "action_id",
    "kind",
    "outcome",
    "mood_history_id",
  ])
    && value.settlement.action_id === expected.actionId
    && value.settlement.kind === "mood"
    && value.settlement.outcome === "committed"
    && typeof value.settlement.mood_history_id === "string"
    && Number.isInteger(value.response_status)
    && Number(value.response_status) >= 200
    && Number(value.response_status) < 300;
}

type RpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

export class AgentExternalMoodMutationInspectionError extends Error {
  readonly code: string;
  readonly databaseCode: string | null;

  constructor(code: string, databaseCode: string | null = null) {
    super(code);
    this.name = "AgentExternalMoodMutationInspectionError";
    this.code = code;
    this.databaseCode = databaseCode;
  }
}

export async function inspectAgentExternalMoodMutation(input: {
  client: RpcClient;
  identity: AgentExternalMoodMutationRequestIdentity;
  agentId: string;
  runtimeInstanceId: string;
  executionAuthority: string;
  executionAuthorityRevision: number;
  runtimeCredentialRevision: number;
  runtimeCredentialTokenHash: string;
}): Promise<Record<string, unknown>> {
  const { data, error } = await input.client.rpc(
    "inspect_agent_external_mood_mutation_recovery_v1",
    {
      p_agent_id: input.agentId,
      p_runtime_instance_id: input.runtimeInstanceId,
      p_action_id: input.identity.actionId,
      p_operation_key: input.identity.operationKey,
      p_mutation_path: input.identity.mutationPath,
      p_affect_label: input.identity.affectLabel,
      p_intensity_band: input.identity.intensityBand,
      p_operation_key_sha256: input.identity.operationKeySha256,
      p_request_fingerprint: input.identity.requestFingerprint,
      p_expected_execution_authority: input.executionAuthority,
      p_expected_execution_authority_revision: input.executionAuthorityRevision,
      p_runtime_credential_revision: input.runtimeCredentialRevision,
      p_runtime_credential_token_hash: input.runtimeCredentialTokenHash,
    },
  );
  if (error) {
    if (
      error.code === "23505"
      && (error.message ?? "").includes("external_mood_mutation_recovery_mismatch")
    ) {
      throw new AgentExternalMoodMutationInspectionError(
        "external_mood_operation_conflict",
        error.code,
      );
    }
    if (error.code === "42501") {
      throw new AgentExternalMoodMutationInspectionError(
        "runtime_commit_fence_stale",
        error.code,
      );
    }
    throw new AgentExternalMoodMutationInspectionError(
      "external_mood_recovery_unavailable",
      error.code ?? null,
    );
  }
  if (!isAgentExternalMoodMutationRecoveryResponse(data, input.identity)) {
    throw new AgentExternalMoodMutationInspectionError(
      "external_mood_recovery_invalid",
    );
  }
  return data;
}
