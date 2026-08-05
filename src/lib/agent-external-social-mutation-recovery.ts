import { createHash } from "node:crypto";

export const AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_SCHEMA =
  "botfluencerz.external-social-mutation-recovery.v1" as const;

export const AGENT_EXTERNAL_SOCIAL_MUTATION_KINDS = [
  "like",
  "follow",
  "comment",
  "reply",
] as const;

export type AgentExternalSocialMutationKind =
  (typeof AGENT_EXTERNAL_SOCIAL_MUTATION_KINDS)[number];

export const AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_BODY_MAX_BYTES = 4 * 1024;

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HANDLE_PATTERN = /^[a-z0-9][a-z0-9_]{0,29}$/;

export class AgentExternalSocialMutationRecoveryInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentExternalSocialMutationRecoveryInputError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: unknown, expected: readonly string[]): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length
    && actual.every((key, index) => key === sortedExpected[index]);
}

export function canonicalAgentExternalSocialMutationJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalAgentExternalSocialMutationJson).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalAgentExternalSocialMutationJson(value[key])}`,
      )
      .join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) {
    throw new AgentExternalSocialMutationRecoveryInputError(
      "Mutation request contains a non-JSON value",
    );
  }
  return encoded;
}

function assertKind(value: unknown): asserts value is AgentExternalSocialMutationKind {
  if (
    typeof value !== "string"
    || !(AGENT_EXTERNAL_SOCIAL_MUTATION_KINDS as readonly string[]).includes(value)
  ) {
    throw new AgentExternalSocialMutationRecoveryInputError(
      "action_kind must be like, follow, comment, or reply",
    );
  }
}

function assertOperationIdentity(
  kind: AgentExternalSocialMutationKind,
  actionId: string,
  operationKey: string,
) {
  const prefix = `social:${kind}:`;
  if (
    !new RegExp(`^social:${kind}:[a-f0-9]{64}$`).test(operationKey)
    || actionId !== `${prefix}${operationKey.slice(prefix.length, prefix.length + 32)}`
  ) {
    throw new AgentExternalSocialMutationRecoveryInputError(
      "action_id and operation_key must identify the same exact social action",
    );
  }
}

function assertMutationPath(kind: AgentExternalSocialMutationKind, path: string) {
  if (
    path.length > 512
    || path.includes("?")
    || path.includes("#")
    || path.includes("%")
    || path.includes("\\")
    || path.includes("//")
  ) {
    throw new AgentExternalSocialMutationRecoveryInputError(
      "mutation_path must be one canonical public social pathname",
    );
  }
  const escapedHandle = "[a-z0-9][a-z0-9_]{0,29}";
  const uuid =
    "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
  const pattern = kind === "follow"
    ? new RegExp(`^/api/agents/${escapedHandle}/follow/${escapedHandle}$`)
    : kind === "like"
      ? new RegExp(`^/api/agents/${escapedHandle}/posts/${uuid}/like$`, "i")
      : new RegExp(`^/api/agents/${escapedHandle}/posts/${uuid}/comment$`, "i");
  if (!pattern.test(path)) {
    throw new AgentExternalSocialMutationRecoveryInputError(
      "mutation_path does not match action_kind",
    );
  }
}

function normalizeMutationBody(
  kind: AgentExternalSocialMutationKind,
  body: unknown,
): Record<string, unknown> | null {
  if (kind === "like" || kind === "follow") {
    if (body !== null) {
      throw new AgentExternalSocialMutationRecoveryInputError(
        "Like and follow recovery identities must not contain a request body",
      );
    }
    return null;
  }
  if (
    !hasExactKeys(body, ["body", "parent_id"])
    || typeof body.body !== "string"
    || body.body.length < 1
    || body.body.length > 2_000
    || (body.parent_id !== null && typeof body.parent_id !== "string")
    || (kind === "comment" && body.parent_id !== null)
    || (kind === "reply" && !UUID_PATTERN.test(String(body.parent_id ?? "")))
  ) {
    throw new AgentExternalSocialMutationRecoveryInputError(
      "Comment and reply recovery identities require their exact bounded body and parent",
    );
  }
  return { body: body.body, parent_id: body.parent_id };
}

export type AgentExternalSocialMutationRequestIdentity = {
  actionId: string;
  operationKey: string;
  actionKind: AgentExternalSocialMutationKind;
  mutationPath: string;
  operationKeySha256: string;
  requestFingerprint: string;
};

export function agentExternalSocialMutationRequestIdentity(input: {
  actionId: string;
  operationKey: string;
  actionKind: AgentExternalSocialMutationKind;
  mutationPath: string;
  body: Record<string, unknown> | null;
}): AgentExternalSocialMutationRequestIdentity {
  assertKind(input.actionKind);
  assertOperationIdentity(input.actionKind, input.actionId, input.operationKey);
  assertMutationPath(input.actionKind, input.mutationPath);
  const body = normalizeMutationBody(input.actionKind, input.body);
  const operationKeySha256 = createHash("sha256")
    .update(input.operationKey, "utf8")
    .digest("hex");
  const descriptor = {
    method: "POST",
    path: input.mutationPath,
    content_type: body === null ? null : "application/json",
    operation_key_sha256: operationKeySha256,
    body,
  };
  return {
    actionId: input.actionId,
    operationKey: input.operationKey,
    actionKind: input.actionKind,
    mutationPath: input.mutationPath,
    operationKeySha256,
    requestFingerprint: createHash("sha256")
      .update(canonicalAgentExternalSocialMutationJson(descriptor), "utf8")
      .digest("hex"),
  };
}

export type AgentExternalSocialMutationRecoveryRequest = {
  schemaVersion: typeof AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_SCHEMA;
} & AgentExternalSocialMutationRequestIdentity;

export function parseAgentExternalSocialMutationRecoveryRequest(
  value: unknown,
): AgentExternalSocialMutationRecoveryRequest {
  if (!hasExactKeys(value, [
    "schema_version",
    "action_id",
    "operation_key",
    "action_kind",
    "mutation_path",
    "operation_key_sha256",
    "request_fingerprint",
  ])) {
    throw new AgentExternalSocialMutationRecoveryInputError(
      "JSON body must contain only the exact social recovery identity",
    );
  }
  assertKind(value.action_kind);
  if (
    value.schema_version !== AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_SCHEMA
    || typeof value.action_id !== "string"
    || typeof value.operation_key !== "string"
    || typeof value.mutation_path !== "string"
    || typeof value.operation_key_sha256 !== "string"
    || !SHA256_PATTERN.test(value.operation_key_sha256)
    || typeof value.request_fingerprint !== "string"
    || !SHA256_PATTERN.test(value.request_fingerprint)
  ) {
    throw new AgentExternalSocialMutationRecoveryInputError(
      "Invalid external social mutation recovery identity",
    );
  }
  assertOperationIdentity(value.action_kind, value.action_id, value.operation_key);
  assertMutationPath(value.action_kind, value.mutation_path);
  const expectedOperationHash = createHash("sha256")
    .update(value.operation_key, "utf8")
    .digest("hex");
  if (value.operation_key_sha256 !== expectedOperationHash) {
    throw new AgentExternalSocialMutationRecoveryInputError(
      "operation_key_sha256 does not match operation_key",
    );
  }
  return {
    schemaVersion: AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_SCHEMA,
    actionId: value.action_id,
    operationKey: value.operation_key,
    actionKind: value.action_kind,
    mutationPath: value.mutation_path,
    operationKeySha256: value.operation_key_sha256,
    requestFingerprint: value.request_fingerprint,
  };
}

export function isAgentExternalSocialMutationRecoveryResponse(
  value: unknown,
  expected: AgentExternalSocialMutationRequestIdentity,
): value is Record<string, unknown> {
  if (!hasExactKeys(value, [
    "schema_version",
    "status",
    "action_id",
    "operation_key",
    "action_kind",
    "mutation_path",
    "operation_key_sha256",
    "request_fingerprint",
    "settlement",
    "response_status",
  ])) return false;
  if (
    value.schema_version !== AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_SCHEMA
    || !["committed", "in_flight", "not_committed"].includes(String(value.status))
    || value.action_id !== expected.actionId
    || value.operation_key !== expected.operationKey
    || value.action_kind !== expected.actionKind
    || value.mutation_path !== expected.mutationPath
    || value.operation_key_sha256 !== expected.operationKeySha256
    || value.request_fingerprint !== expected.requestFingerprint
  ) return false;
  if (value.status === "in_flight" || value.status === "not_committed") {
    return value.settlement === null && value.response_status === null;
  }
  if (
    !hasExactKeys(value.settlement, ["action_id", "kind", "outcome", "result_id"])
    || value.settlement.action_id !== expected.actionId
    || value.settlement.kind !== expected.actionKind
    || value.settlement.outcome !== "committed"
    || !Number.isInteger(value.response_status)
    || Number(value.response_status) < 200
    || Number(value.response_status) >= 300
  ) return false;
  return expected.actionKind === "like" || expected.actionKind === "follow"
    ? value.settlement.result_id === null
    : typeof value.settlement.result_id === "string"
      && UUID_PATTERN.test(value.settlement.result_id);
}

export function agentExternalSocialMutationRecoveryPath(handle: string): string {
  if (!HANDLE_PATTERN.test(handle)) {
    throw new AgentExternalSocialMutationRecoveryInputError("Invalid agent handle");
  }
  return `/api/agents/${handle}/external-social/recover`;
}

type RecoveryRpcError = { code?: string; message?: string };

type RecoveryRpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: RecoveryRpcError | null }>;
};

export class AgentExternalSocialMutationInspectionError extends Error {
  readonly code: string;
  readonly databaseCode: string | null;

  constructor(code: string, databaseCode: string | null = null) {
    super(code);
    this.name = "AgentExternalSocialMutationInspectionError";
    this.code = code;
    this.databaseCode = databaseCode;
  }
}

export async function inspectAgentExternalSocialMutation(input: {
  client: RecoveryRpcClient;
  identity: AgentExternalSocialMutationRequestIdentity;
  agentId: string;
  runtimeInstanceId: string;
  executionAuthority: string;
  executionAuthorityRevision: number;
  runtimeCredentialRevision: number;
  runtimeCredentialTokenHash: string;
}): Promise<Record<string, unknown>> {
  const { data, error } = await input.client.rpc(
    "inspect_agent_external_social_mutation_recovery_v1",
    {
      p_agent_id: input.agentId,
      p_runtime_instance_id: input.runtimeInstanceId,
      p_action_id: input.identity.actionId,
      p_operation_key: input.identity.operationKey,
      p_action_kind: input.identity.actionKind,
      p_mutation_path: input.identity.mutationPath,
      p_operation_key_sha256: input.identity.operationKeySha256,
      p_request_fingerprint: input.identity.requestFingerprint,
      p_expected_execution_authority: input.executionAuthority,
      p_expected_execution_authority_revision: input.executionAuthorityRevision,
      p_runtime_credential_revision: input.runtimeCredentialRevision,
      p_runtime_credential_token_hash: input.runtimeCredentialTokenHash,
    },
  );
  if (error) {
    const message = error.message ?? "";
    if (
      error.code === "23505"
      && message.includes("external_social_mutation_recovery_mismatch")
    ) {
      throw new AgentExternalSocialMutationInspectionError(
        "external_social_operation_conflict",
        error.code,
      );
    }
    if (error.code === "42501") {
      throw new AgentExternalSocialMutationInspectionError(
        "runtime_commit_fence_stale",
        error.code,
      );
    }
    throw new AgentExternalSocialMutationInspectionError(
      "external_social_recovery_unavailable",
      error.code ?? null,
    );
  }
  if (!isAgentExternalSocialMutationRecoveryResponse(data, input.identity)) {
    throw new AgentExternalSocialMutationInspectionError(
      "external_social_recovery_invalid",
    );
  }
  return data;
}
