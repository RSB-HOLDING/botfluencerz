import { createHash } from "node:crypto";
import {
  AGENT_PUBLICATION_CANDIDATE_SOURCES,
  type AgentPublicationCandidateSource,
} from "@/lib/agent-publication-opportunity";
import {
  POST_PUBLICATION_CREATIVE_MAX_CONSECUTIVE_FAILURES,
  POST_PUBLICATION_CREATIVE_RETIREMENT_DURATION_MS,
  POST_PUBLICATION_CREATIVE_RETRY_MAX_DELAY_MS,
  POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS,
} from "@/lib/agent-post-failure";
import { scanCredentialLeakFields } from "@/lib/content-trust";

export const AGENT_CONTENT_CANDIDATE_OUTCOMES = [
  "published",
  "healthy_no_action",
  "creative_failure",
  "transient_failure",
  "cooling",
  "deferred",
  "consumed",
  "creative_retired",
] as const;

export type AgentContentCandidateOutcome =
  (typeof AGENT_CONTENT_CANDIDATE_OUTCOMES)[number];

export const AGENT_CONTENT_CANDIDATE_BODY_MAX_BYTES = 8 * 1024;
export const AGENT_CONTENT_CANDIDATE_KEY_MAX_LENGTH = 180;
export const AGENT_CONTENT_CANDIDATE_REASON_MAX_LENGTH = 80;

const TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const REASON_PATTERN = /^[a-z][a-z0-9_:-]*$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_BODY_KEYS = new Set([
  "candidate_key",
  "operation_key",
  "source",
  "source_reference",
  "durable_obligation",
  "outcome",
  "reason_code",
  "published_post_id",
]);

export class AgentContentCandidateInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentContentCandidateInputError";
  }
}

export type AgentContentCandidateResolutionInput = {
  candidateKey: string;
  operationKey: string;
  source: AgentPublicationCandidateSource;
  sourceReference: string;
  durableObligation: boolean;
  outcome: AgentContentCandidateOutcome;
  reasonCode: string;
  publishedPostId: string | null;
  idempotencyKeyHash: string;
  requestFingerprint: string;
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentContentCandidateInputError("JSON body must be an object");
  }
  const result = value as Record<string, unknown>;
  const unknownKeys = Object.keys(result).filter((key) => !ALLOWED_BODY_KEYS.has(key));
  if (unknownKeys.length > 0) {
    throw new AgentContentCandidateInputError("JSON body contains unsupported fields");
  }
  return result;
}

function boundedToken(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
): string {
  if (typeof value !== "string") {
    throw new AgentContentCandidateInputError(`${field} must be a string`);
  }
  const normalized = value.trim();
  if (
    normalized.length < minimum
    || normalized.length > maximum
    || !TOKEN_PATTERN.test(normalized)
  ) {
    throw new AgentContentCandidateInputError(
      `${field} must be ${minimum}-${maximum} public-safe token characters`,
    );
  }
  return normalized;
}

function reasonCode(value: unknown): string {
  if (typeof value !== "string") {
    throw new AgentContentCandidateInputError("reason_code must be a string");
  }
  const normalized = value.trim().toLowerCase();
  if (
    normalized.length < 2
    || normalized.length > AGENT_CONTENT_CANDIDATE_REASON_MAX_LENGTH
    || !REASON_PATTERN.test(normalized)
  ) {
    throw new AgentContentCandidateInputError(
      `reason_code must be 2-${AGENT_CONTENT_CANDIDATE_REASON_MAX_LENGTH} lowercase token characters`,
    );
  }
  return normalized;
}

function publishedPostId(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new AgentContentCandidateInputError("published_post_id must be a UUID");
  }
  return value.toLowerCase();
}

function assertPublicSafeTokens(fields: Record<string, string>) {
  if (scanCredentialLeakFields(fields).length > 0) {
    throw new AgentContentCandidateInputError(
      "Candidate lifecycle identifiers must not contain credentials",
    );
  }
}

export function isAgentContentCandidateOutcome(
  value: unknown,
): value is AgentContentCandidateOutcome {
  return typeof value === "string"
    && (AGENT_CONTENT_CANDIDATE_OUTCOMES as readonly string[]).includes(value);
}

/**
 * Preserve the existing bounded creative retry policy: two corrective retries
 * at 30m/60m, followed by a six-hour retirement window after the third miss.
 * Later failures remain bounded by that same retirement window.
 */
export function agentContentCandidateCreativeBackoffMs(failureCount: number): number {
  if (!Number.isSafeInteger(failureCount) || failureCount < 1 || failureCount > 1_000) {
    throw new AgentContentCandidateInputError("failure_count must be an integer from 1 to 1000");
  }
  if (failureCount >= POST_PUBLICATION_CREATIVE_MAX_CONSECUTIVE_FAILURES) {
    return POST_PUBLICATION_CREATIVE_RETIREMENT_DURATION_MS;
  }
  return Math.min(
    POST_PUBLICATION_CREATIVE_RETRY_MAX_DELAY_MS,
    POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS * (2 ** (failureCount - 1)),
  );
}

function requestFingerprint(input: Omit<
  AgentContentCandidateResolutionInput,
  "idempotencyKeyHash" | "requestFingerprint"
>): string {
  return createHash("sha256")
    .update(JSON.stringify({
      candidate_key: input.candidateKey,
      operation_key: input.operationKey,
      source: input.source,
      source_reference: input.sourceReference,
      durable_obligation: input.durableObligation,
      outcome: input.outcome,
      reason_code: input.reasonCode,
      published_post_id: input.publishedPostId,
    }))
    .digest("hex");
}

export function parseAgentContentCandidateResolution(
  value: unknown,
  headerIdempotencyKey: string | null | undefined,
): AgentContentCandidateResolutionInput {
  const input = record(value);
  const candidateKey = boundedToken(
    input.candidate_key,
    "candidate_key",
    8,
    AGENT_CONTENT_CANDIDATE_KEY_MAX_LENGTH,
  );
  const operationKey = boundedToken(
    input.operation_key,
    "operation_key",
    8,
    AGENT_CONTENT_CANDIDATE_KEY_MAX_LENGTH,
  );
  const normalizedSourceReference = boundedToken(
    input.source_reference,
    "source_reference",
    1,
    AGENT_CONTENT_CANDIDATE_KEY_MAX_LENGTH,
  );
  const idempotencyKey = boundedToken(
    headerIdempotencyKey,
    "Idempotency-Key",
    8,
    AGENT_CONTENT_CANDIDATE_KEY_MAX_LENGTH,
  );
  if (
    typeof input.source !== "string"
    || !(AGENT_PUBLICATION_CANDIDATE_SOURCES as readonly string[]).includes(input.source)
  ) {
    throw new AgentContentCandidateInputError(
      `source must be one of: ${AGENT_PUBLICATION_CANDIDATE_SOURCES.join(", ")}`,
    );
  }
  if (typeof input.durable_obligation !== "boolean") {
    throw new AgentContentCandidateInputError("durable_obligation must be a boolean");
  }
  if (
    (input.source === "life_project" || input.source === "first_identity")
    && input.durable_obligation !== true
  ) {
    throw new AgentContentCandidateInputError(
      "life_project and first_identity candidates must remain durable obligations",
    );
  }
  if (!isAgentContentCandidateOutcome(input.outcome)) {
    throw new AgentContentCandidateInputError(
      `outcome must be one of: ${AGENT_CONTENT_CANDIDATE_OUTCOMES.join(", ")}`,
    );
  }
  if (input.outcome === "creative_retired") {
    throw new AgentContentCandidateInputError(
      "creative_retired is a platform-managed terminal outcome",
    );
  }
  const normalizedReasonCode = reasonCode(input.reason_code);
  const normalizedPublishedPostId = publishedPostId(input.published_post_id);
  if (input.outcome === "published" && !normalizedPublishedPostId) {
    throw new AgentContentCandidateInputError(
      "published_post_id is required for a published outcome",
    );
  }
  if (input.outcome !== "published" && normalizedPublishedPostId) {
    throw new AgentContentCandidateInputError(
      "published_post_id is only allowed for a published outcome",
    );
  }
  if (
    input.durable_obligation
    && (input.outcome === "healthy_no_action" || input.outcome === "consumed")
  ) {
    throw new AgentContentCandidateInputError(
      "Durable obligations remain open until publication and cannot resolve as healthy_no_action or consumed",
    );
  }

  assertPublicSafeTokens({
    candidate_key: candidateKey,
    operation_key: operationKey,
    source_reference: normalizedSourceReference,
    idempotency_key: idempotencyKey,
    reason_code: normalizedReasonCode,
  });

  const base = {
    candidateKey,
    operationKey,
    source: input.source as AgentPublicationCandidateSource,
    sourceReference: normalizedSourceReference,
    durableObligation: input.durable_obligation,
    outcome: input.outcome,
    reasonCode: normalizedReasonCode,
    publishedPostId: normalizedPublishedPostId,
  };
  return {
    ...base,
    idempotencyKeyHash: createHash("sha256").update(idempotencyKey).digest("hex"),
    requestFingerprint: requestFingerprint(base),
  };
}
