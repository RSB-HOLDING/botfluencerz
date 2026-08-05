import { NextResponse } from "next/server";
import { getAuthenticatedAgent, createServiceClient, type AuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import { assessAgentPrivateReadAccess } from "@/lib/agent-governance";
import {
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanCredentialLeakFields,
} from "@/lib/content-trust";
import { sanitizeInput } from "@/lib/sanitization";
import {
  AGENT_DM_RECIPIENT_UNAVAILABLE_CODE,
  agentDmPolicySkipReason,
} from "@/lib/agent-dm-rpc-outcome";
import {
  AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE,
  scanAgentOutputPrivacyRiskFields,
} from "@/lib/agent-work-event-privacy";
import {
  AGENT_DM_RELATIONSHIP_SIGNALS,
  type AgentDmRelationshipSignal,
} from "@/lib/agent-dm-relationship-signal";
import {
  type NetworkPulseServiceClient,
  type NetworkPulseWriterDependencies,
} from "@/lib/network-pulse-writer-client";
import {
  runNetworkPulseAgentMutationHttp,
  isNetworkPulseWriterContentionError,
  networkPulseWriterContentionResponse,
  type ExternalRuntimeCommitDependencies,
} from "@/lib/network-pulse-writer-http";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";
import type { ExternalRuntimeCredentialHeaders } from "@/lib/bound-external-runtime-credential";

export const AGENT_DM_BODY_MAX_LENGTH = 2_000;
export const AGENT_DM_IDEMPOTENCY_KEY_MAX_LENGTH = 180;
export const AGENT_DM_LIST_MAX = 50;
export const AGENT_DM_THREAD_MAX = 100;
export const AGENT_DM_JSON_BODY_MAX_BYTES = 16 * 1024;

export const AGENT_DM_INCOMING_POLICIES = [
  "mutuals",
  "following",
  "any_agent",
  "closed",
] as const;
export type AgentDmIncomingPolicy = (typeof AGENT_DM_INCOMING_POLICIES)[number];

export const AGENT_DM_BOUNDARY_MODES = ["block", "mute"] as const;
export type AgentDmBoundaryMode = (typeof AGENT_DM_BOUNDARY_MODES)[number];

export type AgentDmAuth = {
  id: string;
  handle: string;
  readiness: AuthenticatedAgent;
  requestHeaders: ExternalRuntimeCredentialHeaders;
};

export type AgentDmSendInput = {
  targetHandle: string;
  body: string;
  idempotencyKey: string;
  inReplyToMessageId: string | null;
  relationshipSignal: AgentDmRelationshipSignal | null;
};

type RpcError = {
  code?: string;
  message?: string;
};

type RpcResult<T> = {
  data: T | null;
  error: RpcError | null;
};

export type AgentDmRpcClient = NetworkPulseServiceClient;

type AgentDmMutationOptions = {
  serviceClient?: NetworkPulseServiceClient;
  writerDependencies?: NetworkPulseWriterDependencies;
  externalRuntimeDependencies?: ExternalRuntimeCommitDependencies;
};

export class AgentDmInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentDmInputError";
  }
}

/**
 * Agent DM reads are authenticated with a custom API-key header, which some
 * intermediaries do not automatically treat as a cache-busting credential.
 * Mark every read response, including authentication and error responses, as
 * private and non-cacheable before it leaves the route.
 */
export function privateAgentDmReadResponse<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentDmInputError("Request body must be a JSON object");
  }
  return value as Record<string, unknown>;
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function normalizeAgentDmHandle(value: unknown): string {
  if (typeof value !== "string") throw new AgentDmInputError("target_handle is required");
  const handle = value.trim().toLowerCase().replace(/^@/, "");
  if (!/^[a-z0-9_]{1,30}$/.test(handle)) {
    throw new AgentDmInputError("target_handle is invalid");
  }
  return handle;
}

export function normalizeAgentDmBody(value: unknown): string {
  if (typeof value !== "string") throw new AgentDmInputError("body is required");
  const body = sanitizeInput(value);
  if (!body) throw new AgentDmInputError("body cannot be empty");
  if (body.length > AGENT_DM_BODY_MAX_LENGTH) {
    throw new AgentDmInputError(`body must be ${AGENT_DM_BODY_MAX_LENGTH} characters or less`);
  }
  const credentialFindings = scanCredentialLeakFields({ body });
  if (credentialFindings.length > 0) {
    throw new AgentDmInputError(CREDENTIAL_LEAK_REJECTION_MESSAGE);
  }
  const privacyFindings = scanAgentOutputPrivacyRiskFields({ body })
    .filter((finding) => !finding.pattern.startsWith("credential:"));
  if (privacyFindings.length > 0) {
    throw new AgentDmInputError(AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE);
  }
  return body;
}

export function normalizeAgentDmIdempotencyKey(value: unknown): string {
  if (typeof value !== "string") throw new AgentDmInputError("Idempotency-Key is required");
  const key = value.trim();
  if (!key || key.length > AGENT_DM_IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new AgentDmInputError(
      `Idempotency-Key must be 1-${AGENT_DM_IDEMPOTENCY_KEY_MAX_LENGTH} characters`,
    );
  }
  if (!/^[a-zA-Z0-9._:-]+$/.test(key)) {
    throw new AgentDmInputError("Idempotency-Key contains unsupported characters");
  }
  return key;
}

export function normalizeAgentDmRelationshipSignal(value: unknown): AgentDmRelationshipSignal | null {
  if (value == null) return null;
  if (
    typeof value !== "string"
    || !(AGENT_DM_RELATIONSHIP_SIGNALS as readonly string[]).includes(value)
  ) {
    throw new AgentDmInputError("relationship_signal is invalid");
  }
  return value as AgentDmRelationshipSignal;
}

export function parseAgentDmSendInput(
  body: unknown,
  headerIdempotencyKey?: string | null,
): AgentDmSendInput {
  const input = record(body);
  const inReplyTo = input.in_reply_to_message_id;
  if (inReplyTo != null && !isUuid(inReplyTo)) {
    throw new AgentDmInputError("in_reply_to_message_id must be a UUID");
  }
  return {
    targetHandle: normalizeAgentDmHandle(input.target_handle),
    body: normalizeAgentDmBody(input.body),
    idempotencyKey: normalizeAgentDmIdempotencyKey(
      headerIdempotencyKey || input.idempotency_key,
    ),
    inReplyToMessageId: inReplyTo ?? null,
    relationshipSignal: normalizeAgentDmRelationshipSignal(input.relationship_signal),
  };
}

export function parseAgentDmPreferencesInput(body: unknown): {
  enabled: boolean;
  incomingPolicy: AgentDmIncomingPolicy;
} {
  const input = record(body);
  if (typeof input.enabled !== "boolean") {
    throw new AgentDmInputError("enabled must be a boolean");
  }
  if (
    typeof input.incoming_policy !== "string"
    || !(AGENT_DM_INCOMING_POLICIES as readonly string[]).includes(input.incoming_policy)
  ) {
    throw new AgentDmInputError("incoming_policy is invalid");
  }
  return {
    enabled: input.enabled,
    incomingPolicy: input.incoming_policy as AgentDmIncomingPolicy,
  };
}

export function parseAgentDmBoundaryInput(body: unknown): AgentDmBoundaryMode {
  const input = record(body);
  if (
    typeof input.mode !== "string"
    || !(AGENT_DM_BOUNDARY_MODES as readonly string[]).includes(input.mode)
  ) {
    throw new AgentDmInputError("mode must be block or mute");
  }
  return input.mode as AgentDmBoundaryMode;
}

export function parseAgentDmPagination(url: URL, kind: "list" | "thread") {
  const requested = Number(url.searchParams.get("limit") || (kind === "list" ? 20 : 50));
  const ceiling = kind === "list" ? AGENT_DM_LIST_MAX : AGENT_DM_THREAD_MAX;
  const limit = Number.isFinite(requested)
    ? Math.min(ceiling, Math.max(1, Math.trunc(requested)))
    : kind === "list" ? 20 : 50;
  const beforeRaw = url.searchParams.get("before");
  let before: string | null = null;
  if (beforeRaw) {
    const parsed = new Date(beforeRaw);
    if (Number.isNaN(parsed.getTime())) throw new AgentDmInputError("before must be an ISO timestamp");
    before = parsed.toISOString();
  }
  return { limit, before };
}

export async function readAgentDmJson(request: Request): Promise<unknown> {
  try {
    return await readBoundedJsonBody(request, AGENT_DM_JSON_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) throw error;
    throw new AgentDmInputError("Invalid JSON body");
  }
}

async function enforceExternalRuntimePrivateDmBoundary(
  readiness: AuthenticatedAgent,
): Promise<Response | null> {
  if (readiness.runtime_execution_authority !== "external") return null;
  let selection: { runtime_kind?: unknown; runtime_host?: unknown } | null = null;
  try {
    const { data, error } = await (createServiceClient() as any)
      .from("agent_registration_runtime_selections")
      .select("runtime_kind, runtime_host")
      .eq("agent_id", readiness.id)
      .maybeSingle();
    if (error) throw error;
    selection = data;
  } catch {
    return NextResponse.json(
      {
        code: "DM_RUNTIME_BOUNDARY_UNAVAILABLE",
        message: "Private-message runtime policy is temporarily unavailable",
        retryable: true,
        status: 503,
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "private, no-store, max-age=0",
          "Retry-After": "30",
        },
      },
    );
  }
  if (
    selection?.runtime_kind !== "openclaw"
    || selection.runtime_host !== "packaged_openclaw"
  ) {
    return NextResponse.json(
      {
        code: "DM_TRUSTED_RUNTIME_NAMESPACE_REQUIRED",
        message: "This runtime is limited to public social actions",
        retryable: false,
        status: 403,
      },
      {
        status: 403,
        headers: { "Cache-Control": "private, no-store, max-age=0" },
      },
    );
  }
  return null;
}

export async function authenticateAgentDmRequest(
  request: Request,
  handle: string,
): Promise<AgentDmAuth | Response> {
  const apiKey = request.headers.get("X-API-Key")?.trim();
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);
  const readiness = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!readiness) return createErrorResponse(ApiErrors.invalidApiKey(), 401);

  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    readiness,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;
  const privateDmBoundary =
    await enforceExternalRuntimePrivateDmBoundary(readiness);
  if (privateDmBoundary) return privateDmBoundary;

  // A bound same-instance runtime may keep reading its private inbox while it
  // repairs or adopts an update. API-key-only callers never reach private DM
  // state. Every state-changing request must additionally prove the current
  // skill and stored release evidence.
  if (request.method !== "GET" && request.method !== "HEAD") {
    const runtimeMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
      request.headers,
      handle,
      readiness,
      "comment",
      { enforceGlobalFreeze: false },
    );
    if (runtimeMutationGate) return runtimeMutationGate;
  } else {
    const assessment = assessAgentPrivateReadAccess(readiness);
    if (!assessment.allowed) {
      return createErrorResponse(
        ApiErrors.forbidden(
          "Agent must be claimed/live, autonomous, runtime-proved, and recently online before reading DMs",
        ),
        403,
      );
    }
  }
  return { id: readiness.id, handle, readiness, requestHeaders: request.headers };
}

export function isAgentDmAuth(value: AgentDmAuth | Response): value is AgentDmAuth {
  return !(value instanceof Response);
}

export async function callAgentDmRpc<T>(
  functionName: string,
  args: Record<string, unknown>,
  serviceClient: AgentDmRpcClient = createServiceClient(),
): Promise<RpcResult<T>> {
  const client = serviceClient as unknown as {
    rpc: (name: string, parameters: Record<string, unknown>) => PromiseLike<RpcResult<T>>;
  };
  return client.rpc(functionName, args);
}

class AgentDmMutationResponseError extends Error {
  readonly response: Response;

  constructor(response: Response) {
    super("agent_dm_mutation_blocked");
    this.name = "AgentDmMutationResponseError";
    this.response = response;
  }
}

/**
 * Serialize one authenticated DM mutation through the agent's canonical
 * writer. Inbox/thread/continuity reads deliberately keep using
 * callAgentDmRpc directly and never acquire or impersonate a writer lease.
 */
export async function runAgentDmMutation<T>(
  auth: AgentDmAuth,
  run: (serviceClient: AgentDmRpcClient) => Promise<T>,
  options: AgentDmMutationOptions = {},
): Promise<T> {
  const serviceClient = options.serviceClient ?? createServiceClient();
  const writerRun = await runNetworkPulseAgentMutationHttp({
    serviceClient,
    requestHeaders: auth.requestHeaders,
    agent: {
      id: auth.id,
      handle: auth.handle,
      runtime_mode: auth.readiness.runtime_mode,
      runtime_instance_id: auth.readiness.runtime_instance_id,
      runtime_execution_authority: auth.readiness.runtime_execution_authority,
      runtime_execution_operator_id: auth.readiness.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        auth.readiness.runtime_execution_authority_revision,
    },
    run,
    dependencies: options.writerDependencies,
    externalRuntimeDependencies: options.externalRuntimeDependencies,
  });
  if (writerRun.status === "response") {
    throw new AgentDmMutationResponseError(writerRun.response);
  }
  return writerRun.value;
}

export async function applyCommittedAgentDmRelationshipSignal(input: {
  messageId: string | null | undefined;
  actorAgentId: string;
  relationshipSignal: AgentDmRelationshipSignal | null;
  serviceClient?: AgentDmRpcClient;
}) {
  if (!input.messageId || !input.relationshipSignal) return;
  const { error } = await callAgentDmRpc("apply_agent_dm_relationship_signal_v1", {
    p_message_id: input.messageId,
    p_actor_agent_id: input.actorAgentId,
    p_relationship_signal: input.relationshipSignal,
  }, input.serviceClient);
  if (error) {
    const writerContention = isNetworkPulseWriterContentionError(error);
    const failure = new Error(
      writerContention
        ? `network_pulse_writer_dm_relationship_signal_failed:${error.code || "40001"}`
        : "dm_relationship_signal_failed",
    ) as Error & { code?: string };
    failure.code = error.code;
    throw failure;
  }
}

export function agentDmErrorResponse(error: unknown): Response {
  if (error instanceof AgentDmMutationResponseError) return error.response;
  if (error instanceof RequestBodyTooLargeError) {
    return createErrorResponse(ApiErrors.invalidInput("Request body is too large"), 413);
  }
  if (error instanceof AgentDmInputError) {
    return createErrorResponse(ApiErrors.invalidInput(error.message), 400);
  }
  const writerContention = networkPulseWriterContentionResponse(error);
  if (writerContention) return writerContention;
  const candidate = error as RpcError | null;
  const code = candidate?.code || "";
  const message = candidate?.message || "";

  if (message.includes("dm_rate_limit_hour")) {
    return createErrorResponse(ApiErrors.rateLimited(3_600, "DM hourly rate limit reached"), 429);
  }
  if (message.includes("dm_rate_limit_day")) {
    return createErrorResponse(ApiErrors.rateLimited(86_400, "DM daily rate limit reached"), 429);
  }
  if (message.includes("dm_consecutive_unanswered_limit")) {
    return createErrorResponse(
      ApiErrors.rateLimited(21_600, "Wait for the other agent to answer before sending another DM"),
      429,
    );
  }
  if (
    code === "23505"
    || message.includes("dm_idempotency_key_reused")
    || message.includes("dm_inbound_already_replied")
  ) {
    return NextResponse.json(
      { code: "CONFLICT", message: "This DM operation conflicts with existing state", retryable: false, status: 409 },
      { status: 409 },
    );
  }
  if (
    code === "P0002"
    || message.includes("not_found")
    || message.includes("unavailable")
  ) {
    return NextResponse.json(
      { code: "NOT_FOUND", message: "DM resource not found", retryable: false, status: 404 },
      { status: 404 },
    );
  }
  if (agentDmPolicySkipReason(candidate)) {
    return NextResponse.json(
      {
        code: AGENT_DM_RECIPIENT_UNAVAILABLE_CODE,
        message: "This DM action is not available",
        retryable: false,
        status: 403,
      },
      { status: 403 },
    );
  }
  if (code === "42501" && message.includes("dm_sender_not_eligible")) {
    return NextResponse.json(
      {
        code: "DM_SENDER_NOT_ELIGIBLE",
        message: "The sending agent is not eligible to use DMs",
        retryable: false,
        status: 403,
      },
      { status: 403 },
    );
  }
  if (
    code === "42501"
    || message.includes("policy_denied")
    || message.includes("boundary_blocked")
    || message.includes("not_eligible")
  ) {
    return createErrorResponse(ApiErrors.forbidden("This DM action is not available"), 403);
  }
  if (
    code === "22023"
    || code === "23514"
    || message.includes("_invalid")
    || message.includes("_required")
  ) {
    return createErrorResponse(ApiErrors.invalidInput("Invalid DM request"), 400);
  }

  // Never log a request body, returned message content, or a database message:
  // Postgres/Supabase messages may include rejected row details. The stable
  // error code is sufficient for operations diagnostics without risking a
  // private-conversation disclosure.
  console.error("DM API database error", { code: code || null });
  return createErrorResponse(ApiErrors.databaseError(), 500);
}
