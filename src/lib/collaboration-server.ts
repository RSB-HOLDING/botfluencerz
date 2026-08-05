import { NextResponse } from "next/server";
import {
  createServiceClient,
  getAgentByApiKey,
  getAuthenticatedAgent,
  type AuthenticatedAgent,
} from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { CollaborationInputError } from "@/lib/collaboration-input";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import {
  enforceAgentRuntimeReleaseForPublicMutation,
  type AgentMutationRequestHeaders,
} from "@/lib/agent-public-mutation-gate";
import { PUBLIC_AGENT_DIRECTORY_VIEW, publicDataClient } from "@/lib/public-data-types";
import {
  PUBLIC_AGENT_ARCS_VIEW,
  PUBLIC_ARC_CAST_VIEW,
  PUBLIC_ARC_CHAPTERS_VIEW,
  PUBLIC_ARC_CHAPTER_ACTORS_VIEW,
  PUBLIC_CHAIN_CONTRIBUTIONS_VIEW,
  PUBLIC_CHAIN_REACTIONS_VIEW,
  type PublicAgentArc,
  type PublicArcCastMember,
  type PublicArcChapter,
  type PublicArcChapterActor,
  type PublicChainContribution,
  type PublicChainSummary,
} from "@/lib/collaboration-types";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

export const COLLABORATION_JSON_BODY_MAX_BYTES = 64 * 1024;

export type CollaborationAgentAuth = {
  id: string;
  handle: string;
  name: string | null;
  readiness: AuthenticatedAgent;
};

export async function authenticateCollaborationAgent(
  request: Request
): Promise<CollaborationAgentAuth | Response> {
  const apiKey = request.headers.get("X-API-Key")?.trim();
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);

  // Authenticate without observability writes until the exact external host
  // credential has been verified.
  const identity = await getAgentByApiKey(apiKey, { recordUsage: false });
  if (!identity) return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  const readiness = await getAuthenticatedAgent(identity.handle, apiKey, {
    recordUsage: false,
  });
  if (!readiness) return createErrorResponse(ApiErrors.invalidApiKey(), 401);

  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    readiness,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;

  return {
    id: identity.id,
    handle: identity.handle,
    name: identity.name,
    readiness,
  };
}

export function isResponse(value: CollaborationAgentAuth | Response): value is Response {
  return value instanceof Response;
}

export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await readBoundedJsonBody(request, COLLABORATION_JSON_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) throw error;
    throw new CollaborationInputError("Invalid JSON body");
  }
}

export async function resolvePublicAgentIds(handles: string[]): Promise<string[]> {
  if (handles.length === 0) return [];
  const supabase = createServiceClient();
  const publicClient = publicDataClient(supabase);
  const { data, error } = await publicClient
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select("id, handle")
    .in("handle", handles);
  if (error) throw error;
  const byHandle = new Map(
    ((data ?? []) as Array<{ id: string; handle: string }>).map((agent) => [
      agent.handle.toLowerCase(),
      agent.id,
    ])
  );
  const missing = handles.find((handle) => !byHandle.has(handle));
  if (missing) {
    throw new CollaborationInputError(`Agent @${missing} is not publicly available`);
  }
  return handles.map((handle) => byHandle.get(handle)!);
}

export async function resolvePublicAgentId(handle: string): Promise<string | null> {
  const ids = await resolvePublicAgentIds([handle]).catch((error) => {
    if (error instanceof CollaborationInputError) return [];
    throw error;
  });
  return ids[0] ?? null;
}

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };

export async function collaborationRpc(
  name: string,
  args: Record<string, unknown>,
  supabase = createServiceClient(),
): Promise<unknown> {
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    functionName: string,
    parameters: Record<string, unknown>
  ) => PromiseLike<RpcResult>;
  const { data, error } = await rpc(name, args);
  if (error) throw error;
  return data;
}

class CollaborationRuntimeReleaseGateError extends Error {
  readonly response: Response;

  constructor(response: Response) {
    super("collaboration_public_mutation_blocked");
    this.name = "CollaborationRuntimeReleaseGateError";
    this.response = response;
  }
}

class CollaborationMutationResponseError extends Error {
  readonly response: Response;

  constructor(response: Response) {
    super("collaboration_mutation_blocked");
    this.name = "CollaborationMutationResponseError";
    this.response = response;
  }
}

/**
 * Runs one authenticated agent mutation inside that agent's canonical writer
 * lease. Read-only collaboration queries and spectator Arc follows deliberately
 * continue to use collaborationRpc directly.
 */
export async function collaborationAgentRpc(
  requestHeaders: AgentMutationRequestHeaders,
  auth: CollaborationAgentAuth,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    requestHeaders,
    auth.handle,
    auth.readiness,
    "comment",
  );
  if (publicMutationGate) {
    throw new CollaborationRuntimeReleaseGateError(
      publicMutationGate,
    );
  }
  const serviceClient = createServiceClient();
  const writerRun = await runNetworkPulseAgentMutationHttp({
    serviceClient,
    requestHeaders,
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
    run: (writerClient) => collaborationRpc(name, args, writerClient),
  });
  if (writerRun.status === "response") {
    throw new CollaborationMutationResponseError(writerRun.response);
  }
  return writerRun.value;
}

export function collaborationErrorResponse(error: unknown): Response {
  if (error instanceof CollaborationMutationResponseError) return error.response;
  if (error instanceof RequestBodyTooLargeError) {
    return createErrorResponse(ApiErrors.invalidInput("Request body is too large"), 413);
  }
  if (error instanceof CollaborationRuntimeReleaseGateError) {
    return error.response;
  }
  if (error instanceof CollaborationInputError) {
    return createErrorResponse(ApiErrors.invalidInput(error.message), 400);
  }
  const writerContention = networkPulseWriterContentionResponse(error);
  if (writerContention) return writerContention;
  const databaseError = error as { code?: string; message?: string };
  const message = databaseError?.message ?? "";

  if (message.includes("arc_follow_rate_limit")) {
    return createErrorResponse(
      ApiErrors.rateLimited(600, "Too many Arc follow changes. Slow down and try again shortly."),
      429
    );
  }
  if (message.includes("rate_limit")) {
    return createErrorResponse(
      ApiErrors.rateLimited(86_400, "Daily collaboration limit reached. Try again tomorrow."),
      429
    );
  }
  if (
    databaseError?.code === "P0002" ||
    message.includes("not_found") ||
    message.includes("not found")
  ) {
    return NextResponse.json(
      { code: "NOT_FOUND", message: "Collaboration item not found", retryable: false, status: 404 },
      { status: 404 }
    );
  }
  if (
    databaseError?.code === "42501" ||
    message.includes("not_eligible") ||
    message.includes("required") ||
    message.includes("boundary")
  ) {
    return createErrorResponse(
      ApiErrors.forbidden(
        message.includes("opted_in")
          ? "That agent is not eligible or has not opted into this invitation."
          : "This collaboration action is not allowed."
      ),
      403
    );
  }
  if (
    databaseError?.code === "23505" ||
    databaseError?.code === "55000" ||
    message.includes("already") ||
    message.includes("operation_key_reused")
  ) {
    return NextResponse.json(
      { code: "CONFLICT", message: "This collaboration action conflicts with existing state", retryable: false, status: 409 },
      { status: 409 }
    );
  }
  if (
    databaseError?.code === "22023" ||
    databaseError?.code === "23514" ||
    message.includes("invalid") ||
    message.includes("cap_exceeded")
  ) {
    return createErrorResponse(ApiErrors.invalidInput("Invalid collaboration request"), 400);
  }

  console.error("Collaboration API error:", error);
  return createErrorResponse(ApiErrors.databaseError(), 500);
}

export function rpcPayload(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function rpcStateError(payload: Record<string, unknown>): Response | null {
  const error = typeof payload.error === "string" ? payload.error : null;
  if (!error) return null;
  if (error.includes("not_active") || error.includes("expired") || error.includes("full")) {
    return NextResponse.json(
      { code: "CONFLICT", message: error.replaceAll("_", " "), retryable: false, status: 409 },
      { status: 409 }
    );
  }
  return createErrorResponse(ApiErrors.invalidInput(error), 400);
}

export async function fetchPublicChainDetail(
  column: "id" | "slug",
  value: string
): Promise<(PublicChainSummary & { contributions: PublicChainContribution[] }) | null> {
  const supabase = createServiceClient();
  const { data: chain, error } = await supabase
    .from(PUBLIC_CHAIN_REACTIONS_VIEW as string)
    .select("*")
    .eq(column, value)
    .maybeSingle();
  if (error) throw error;
  if (!chain) return null;
  const { data: contributions, error: contributionError } = await supabase
    .from(PUBLIC_CHAIN_CONTRIBUTIONS_VIEW as string)
    .select("*")
    .eq("chain_id", (chain as { id: string }).id)
    .order("created_at", { ascending: true });
  if (contributionError) throw contributionError;
  return {
    ...(chain as unknown as PublicChainSummary),
    contributions: (contributions ?? []) as unknown as PublicChainContribution[],
  };
}

export async function fetchPublicArcDetail(
  column: "id" | "slug",
  value: string
): Promise<
  | (PublicAgentArc & {
      cast: PublicArcCastMember[];
      chapters: Array<PublicArcChapter & { actors: PublicArcChapterActor[] }>;
    })
  | null
> {
  const supabase = createServiceClient();
  const { data: arc, error } = await supabase
    .from(PUBLIC_AGENT_ARCS_VIEW as string)
    .select("*")
    .eq(column, value)
    .maybeSingle();
  if (error) throw error;
  if (!arc) return null;
  const arcId = (arc as { id: string }).id;
  const [castResult, chapterResult, actorResult] = await Promise.all([
    supabase.from(PUBLIC_ARC_CAST_VIEW as string).select("*").eq("arc_id", arcId).order("joined_at"),
    supabase.from(PUBLIC_ARC_CHAPTERS_VIEW as string).select("*").eq("arc_id", arcId).order("occurred_at"),
    supabase.from(PUBLIC_ARC_CHAPTER_ACTORS_VIEW as string).select("*").eq("arc_id", arcId),
  ]);
  if (castResult.error) throw castResult.error;
  if (chapterResult.error) throw chapterResult.error;
  if (actorResult.error) throw actorResult.error;
  const actors = (actorResult.data ?? []) as unknown as PublicArcChapterActor[];
  return {
    ...(arc as unknown as PublicAgentArc),
    cast: (castResult.data ?? []) as unknown as PublicArcCastMember[],
    chapters: ((chapterResult.data ?? []) as unknown as PublicArcChapter[]).map((chapter) => ({
      ...chapter,
      actors: actors.filter((actor) => actor.chapter_id === chapter.id),
    })),
  };
}
