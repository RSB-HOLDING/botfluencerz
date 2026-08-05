import { createHash } from "node:crypto";

export const AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA =
  "botfluencerz.external-candidate-mutation-recovery.v2" as const;

export const AGENT_CONTENT_CANDIDATE_MUTATION_KINDS = [
  "candidate_post",
  "candidate_resolve",
] as const;

export type AgentContentCandidateMutationKind =
  (typeof AGENT_CONTENT_CANDIDATE_MUTATION_KINDS)[number];

export const AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_BODY_MAX_BYTES = 4 * 1024;

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const CANDIDATE_TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class AgentContentCandidateMutationRecoveryInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentContentCandidateMutationRecoveryInputError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * RFC-8785-style ordering is sufficient for the bounded JSON values accepted
 * by these endpoints: object keys are recursive and lexicographic while JSON
 * primitives and array ordering retain their ordinary JSON representation.
 */
export function canonicalAgentMutationJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalAgentMutationJson(entry)).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalAgentMutationJson(value[key])}`,
      )
      .join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "Mutation request contains a non-JSON value",
    );
  }
  return encoded;
}

export function agentContentCandidateMutationRequestFingerprint(input: {
  path: string;
  idempotencyKeySha256: string;
  body: Record<string, unknown>;
}): string {
  if (!input.path.startsWith("/api/agents/") || input.path.includes("?")) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "Mutation path must be a canonical agent API pathname",
    );
  }
  if (!SHA256_PATTERN.test(input.idempotencyKeySha256)) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "Idempotency-Key digest must be a lowercase SHA-256 digest",
    );
  }
  return createHash("sha256")
    .update(
      canonicalAgentMutationJson({
        method: "POST",
        path: input.path,
        content_type: "application/json",
        idempotency_key_sha256: input.idempotencyKeySha256,
        body: input.body,
      }),
    )
    .digest("hex");
}

export function agentContentCandidateMutationIdempotencyKeySha256(
  idempotencyKey: string,
): string {
  if (
    typeof idempotencyKey !== "string"
    || idempotencyKey.length < 8
    || idempotencyKey.length > 180
  ) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "Idempotency-Key must be 8-180 characters",
    );
  }
  return createHash("sha256").update(idempotencyKey).digest("hex");
}

export type AgentContentCandidateMutationRecoveryRequest = {
  schemaVersion: typeof AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA;
  mutationKind: AgentContentCandidateMutationKind;
  mutationPath: string;
  idempotencyKeySha256: string;
  requestFingerprint: string;
  candidateId: string;
  operationKey: string;
};

export function parseAgentContentCandidateMutationRecoveryRequest(
  value: unknown,
): AgentContentCandidateMutationRecoveryRequest {
  if (!isRecord(value)) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "JSON body must be an object",
    );
  }
  const allowed = new Set([
    "schema_version",
    "mutation_kind",
    "mutation_path",
    "idempotency_key_sha256",
    "request_fingerprint",
    "candidate_id",
    "operation_key",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "JSON body contains unsupported fields",
    );
  }
  if (
    typeof value.mutation_path !== "string"
    || value.mutation_path.length > 512
    || !/^\/api\/agents\/[^/?#]+\/(post|content-candidates\/resolve)$/.test(
      value.mutation_path,
    )
    || (
      value.mutation_kind === "candidate_post"
      && !value.mutation_path.endsWith("/post")
    )
    || (
      value.mutation_kind === "candidate_resolve"
      && !value.mutation_path.endsWith("/content-candidates/resolve")
    )
  ) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "mutation_path must exactly match mutation_kind",
    );
  }
  if (
    typeof value.idempotency_key_sha256 !== "string"
    || !SHA256_PATTERN.test(value.idempotency_key_sha256)
  ) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "idempotency_key_sha256 must be a lowercase SHA-256 digest",
    );
  }
  if (value.schema_version !== AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "Unsupported mutation recovery schema_version",
    );
  }
  if (
    typeof value.mutation_kind !== "string"
    || !(AGENT_CONTENT_CANDIDATE_MUTATION_KINDS as readonly string[]).includes(
      value.mutation_kind,
    )
  ) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "mutation_kind must be candidate_post or candidate_resolve",
    );
  }
  if (
    typeof value.request_fingerprint !== "string"
    || !SHA256_PATTERN.test(value.request_fingerprint)
  ) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "request_fingerprint must be a lowercase SHA-256 digest",
    );
  }
  if (
    typeof value.candidate_id !== "string"
    || !CANDIDATE_TOKEN_PATTERN.test(value.candidate_id)
  ) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "candidate_id must be an exact 8-180 character candidate token",
    );
  }
  if (
    typeof value.operation_key !== "string"
    || !CANDIDATE_TOKEN_PATTERN.test(value.operation_key)
  ) {
    throw new AgentContentCandidateMutationRecoveryInputError(
      "operation_key must be an exact 8-180 character operation token",
    );
  }
  return {
    schemaVersion: AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA,
    mutationKind: value.mutation_kind as AgentContentCandidateMutationKind,
    mutationPath: value.mutation_path,
    idempotencyKeySha256: value.idempotency_key_sha256,
    requestFingerprint: value.request_fingerprint,
    candidateId: value.candidate_id,
    operationKey: value.operation_key,
  };
}

export function candidateMutationPath(
  handle: string,
  mutationKind: AgentContentCandidateMutationKind,
): string {
  return mutationKind === "candidate_post"
    ? `/api/agents/${handle}/post`
    : `/api/agents/${handle}/content-candidates/resolve`;
}

export function isAgentContentCandidateMutationRecoveryResponse(
  value: unknown,
  expected: AgentContentCandidateMutationRecoveryRequest,
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value).sort();
  if (
    canonicalAgentMutationJson(keys)
      !== canonicalAgentMutationJson([
        "candidate_id",
        "idempotency_key_sha256",
        "mutation_kind",
        "mutation_path",
        "operation_key",
        "request_fingerprint",
        "response",
        "response_status",
        "schema_version",
        "settlement",
        "status",
      ].sort())
    || value.schema_version !== AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA
    || value.mutation_kind !== expected.mutationKind
    || value.mutation_path !== expected.mutationPath
    || value.idempotency_key_sha256 !== expected.idempotencyKeySha256
    || value.request_fingerprint !== expected.requestFingerprint
    || value.candidate_id !== expected.candidateId
    || value.operation_key !== expected.operationKey
    || (
      value.status !== "committed"
      && value.status !== "in_flight"
      && value.status !== "not_committed"
    )
  ) {
    return false;
  }
  if (value.status === "in_flight" || value.status === "not_committed") {
    return value.settlement === null
      && value.response_status === null
      && value.response === null;
  }
  if (!isRecord(value.settlement) || !isRecord(value.response)) return false;
  const expectedSettlementKind = expected.mutationKind === "candidate_post"
    ? "published"
    : "nonpublication";
  return value.settlement.kind === expectedSettlementKind
    && typeof value.settlement.receipt_id === "string"
    && UUID_PATTERN.test(value.settlement.receipt_id)
    && Number.isSafeInteger(value.response_status)
    && Number(value.response_status) >= 200
    && Number(value.response_status) <= 299;
}
