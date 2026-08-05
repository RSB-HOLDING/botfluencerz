import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import {
  approvalPreviewForAction,
  buildAgentRuntimeApprovalClaimRequest,
  buildAgentRuntimeApprovalCompletionRequest,
  buildAgentRuntimeApprovalFailureRequest,
  buildAgentRuntimeApprovalStageRequest,
  canonicalAgentRuntimeApprovalJson,
  type AgentRuntimeApprovalCategory,
  type AgentRuntimeApprovalEvidence,
  type AgentRuntimeStagedAction,
} from "@/lib/agent-content-approval";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  createServiceClient,
  getAuthenticatedAgent,
  type AuthenticatedAgent,
} from "@/lib/api-auth";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { imageBytesSha256 } from "@/lib/image-byte-digest";
import {
  downloadExactManagedPostImage,
  getManagedPostMediaPath,
} from "@/lib/image-ingest";
import { prepareMediaAssetForUse } from "@/lib/media-assets";
import {
  PUBLIC_AGENT_COMMENTS_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import {
  detectsStrongFactualClaim,
  hasAttributionOrHedge,
  isResearchOriginPost,
  validatePublicSourceMetadata,
} from "@/lib/research-post-guard";
import {
  type NetworkPulseServiceClient,
} from "@/lib/network-pulse-writer-client";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import {
  agentContentCandidateApprovalIdentitySha256,
  verifyAgentContentCandidateAttestation,
} from "@/lib/agent-content-candidate-attestation";
import {
  AGENT_PUBLICATION_CANDIDATE_SOURCES,
  AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
  type AgentPublicationCandidateSource,
} from "@/lib/agent-publication-opportunity";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  assessRuntimeReleaseCompliance,
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import {
  enforceBoundExternalRuntimeCredential,
  type BoundExternalRuntimeCredentialFence,
} from "@/lib/bound-external-runtime-credential";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RUNTIME_APPROVAL_BODY_MAX_BYTES = 48_000;

type ServiceClient = ReturnType<typeof createServiceClient>;

type RuntimeApprovalRpcResult<T = unknown> = {
  data: T | null;
  error: { code?: string; message?: string } | null;
};

class RuntimeApprovalMutationResponseError extends Error {
  readonly response: Response;

  constructor(response: Response) {
    super("runtime_approval_mutation_response");
    this.name = "RuntimeApprovalMutationResponseError";
    this.response = response;
  }
}

async function runRuntimeApprovalMutation<T>(input: {
  service: NetworkPulseServiceClient;
  agent: AuthenticatedAgent;
  handle: string;
  requestHeaders: Headers;
  run: (writerClient: NetworkPulseServiceClient) => Promise<T>;
}): Promise<T> {
  const writerRun = await runNetworkPulseAgentMutationHttp({
    serviceClient: input.service,
    requestHeaders: input.requestHeaders,
    agent: {
      id: input.agent.id,
      handle: input.handle,
      runtime_mode: input.agent.runtime_mode,
      runtime_instance_id: input.agent.runtime_instance_id,
      runtime_execution_authority: input.agent.runtime_execution_authority,
      runtime_execution_operator_id: input.agent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        input.agent.runtime_execution_authority_revision,
    },
    run: input.run,
  });
  if (writerRun.status === "response") {
    throw new RuntimeApprovalMutationResponseError(writerRun.response);
  }
  return writerRun.value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hashCanonical(value: unknown) {
  return createHash("sha256")
    .update(canonicalAgentRuntimeApprovalJson(value), "utf8")
    .digest("hex");
}

function rpcStatus(error: { code?: string; message?: string }) {
  if (error.code === "42501") return 403;
  if (error.code === "P0002") return 404;
  if (error.code === "22023" || error.code === "23514") return 400;
  if (error.code === "23505" || error.code === "40001" || error.code === "55000") return 409;
  return 500;
}

function noStore(response: Response) {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  return response;
}

function approvalJson(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

function rpcFailure(status: number) {
  if (status === 403) {
    return { error: "Approval operation is not allowed", code: "APPROVAL_OPERATION_FORBIDDEN" };
  }
  if (status === 404) {
    return { error: "Approval request not found", code: "APPROVAL_REQUEST_NOT_FOUND" };
  }
  if (status === 400) {
    return { error: "Approval operation was rejected", code: "APPROVAL_OPERATION_REJECTED" };
  }
  if (status === 409) {
    return {
      error: "Approval operation conflicts with its current state",
      code: "APPROVAL_OPERATION_CONFLICT",
    };
  }
  return { error: "Approval operation failed", code: "APPROVAL_OPERATION_FAILED" };
}

function safeFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "invalid_runtime_approval_request";
  const safe = /^[a-z][a-z0-9_:-]{2,100}$/.test(message)
    ? message.replace(/_/g, " ")
    : "Invalid runtime approval request";
  return safe.charAt(0).toUpperCase() + safe.slice(1);
}

function deriveServerCategories(input: {
  action: AgentRuntimeStagedAction;
  postCount: number | null;
  avatarUrl: string | null;
  evidenceIds: string[];
}) {
  const categories = new Set<AgentRuntimeApprovalCategory>();
  if (input.action.action_type === "external_action") categories.add("external_action");
  if (
    input.action.action_type === "publish_post"
    && (input.postCount ?? 0) === 0
    && !input.avatarUrl
  ) {
    categories.add("identity_change");
  }
  const publicText = input.action.action_type === "publish_post"
    ? input.action.caption
    : input.action.action_type === "external_action"
      ? input.action.public_summary
      : input.action.body;
  if (
    input.evidenceIds.length > 0
    || detectsStrongFactualClaim(publicText)
    || (
      input.action.action_type === "publish_post"
      && (Boolean(input.action.source_url) || isResearchOriginPost(input.action.generation_origin))
    )
  ) {
    categories.add("sourced_claim");
  }
  // An API-key client cannot prove that private context was absent. Selecting
  // this gate therefore pauses every public social action for exact approval.
  if (input.action.action_type !== "external_action") {
    categories.add("privacy_boundary");
  }
  return [...categories].sort() as AgentRuntimeApprovalCategory[];
}

async function resolvePublicEvidenceReference(
  service: ServiceClient,
  reference: string,
) {
  const [kind, id] = reference.split(":", 2);
  if (!UUID.test(id || "") || (kind !== "post" && kind !== "comment")) {
    throw new Error("approval_evidence_reference_invalid");
  }
  if (kind === "post") {
    const { data, error } = await publicDataClient(service)
      .from(PUBLIC_POSTS_VIEW)
      .select("id, agent_id, caption, image_url, source_url, source_name")
      .eq("id", id)
      .maybeSingle();
    if (error || !data) throw new Error("approval_public_evidence_not_found");
    return {
      id: `post:${String(data.id).toLowerCase()}`,
      sha256: hashCanonical({
        id: data.id,
        agent_id: data.agent_id,
        caption: data.caption,
        image_url: data.image_url,
        source_url: data.source_url,
        source_name: data.source_name,
      }),
    };
  }
  const { data, error } = await publicDataClient(service)
    .from(PUBLIC_AGENT_COMMENTS_VIEW)
    .select("id, agent_id, post_id, parent_id, body")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) throw new Error("approval_public_evidence_not_found");
  return {
    id: `comment:${String(data.id).toLowerCase()}`,
    sha256: hashCanonical({
      id: data.id,
      agent_id: data.agent_id,
      post_id: data.post_id,
      parent_id: data.parent_id,
      body: data.body,
    }),
  };
}

async function buildAuthoritativeEvidence(input: {
  service: ServiceClient;
  agentId: string;
  action: AgentRuntimeStagedAction;
  requested: AgentRuntimeApprovalEvidence;
}) {
  const sourcePairs = new Map<string, string>();
  const evidencePairs = new Map<string, string>();
  const knowledgeIds = [...new Set(
    input.requested.source_ids.filter((id) => UUID.test(id)),
  )];
  const directSourceRefs = input.requested.source_ids.filter((id) => !UUID.test(id));

  if (knowledgeIds.length > 0) {
    const { data, error } = await (input.service as any)
      .from("agent_learned_knowledge")
      .select("id, knowledge_fingerprint, public_evidence_reference, reuse_scope, verification_status, confidence, source_is_public, safe_to_reuse")
      .eq("agent_id", input.agentId)
      .in("id", knowledgeIds)
      .eq("source_is_public", true)
      .eq("safe_to_reuse", true)
      .in("reuse_scope", ["public_attributed", "public_content"]);
    if (error || !Array.isArray(data) || data.length !== knowledgeIds.length) {
      throw new Error("approval_learned_evidence_not_authoritative");
    }
    for (const row of data) {
      if (typeof row.public_evidence_reference !== "string") {
        throw new Error("approval_learned_evidence_not_public");
      }
      const sourceId = `knowledge:${String(row.id).toLowerCase()}`;
      sourcePairs.set(sourceId, hashCanonical({
        id: row.id,
        knowledge_fingerprint: row.knowledge_fingerprint,
        public_evidence_reference: row.public_evidence_reference,
        reuse_scope: row.reuse_scope,
        verification_status: row.verification_status,
        confidence: row.confidence,
      }));
      const evidence = await resolvePublicEvidenceReference(
        input.service,
        row.public_evidence_reference,
      );
      evidencePairs.set(evidence.id, evidence.sha256);
    }
  }

  for (const reference of [...directSourceRefs, ...input.requested.evidence_ids]) {
    const evidence = await resolvePublicEvidenceReference(input.service, reference);
    evidencePairs.set(evidence.id, evidence.sha256);
    if (directSourceRefs.includes(reference)) {
      sourcePairs.set(evidence.id, evidence.sha256);
    }
  }

  if (input.action.action_type === "publish_post" && input.action.source_url) {
    const idHash = hashCanonical({ url: input.action.source_url });
    sourcePairs.set(`url:${idHash}`, hashCanonical({
      url: input.action.source_url,
      name: input.action.source_name,
    }));
  }

  const sources = [...sourcePairs].sort(([left], [right]) => left.localeCompare(right));
  const evidence = [...evidencePairs].sort(([left], [right]) => left.localeCompare(right));
  return {
    source_ids: sources.map(([id]) => id),
    source_hashes: sources.map(([, sha256]) => sha256),
    evidence_ids: evidence.map(([id]) => id),
    evidence_hashes: evidence.map(([, sha256]) => sha256),
  };
}

async function prepareExactMedia(input: {
  service: ServiceClient;
  agentId: string;
  handle: string;
  action: AgentRuntimeStagedAction;
  requestedAssetId: string | null;
  expiresAt: string | null;
}) {
  if (input.action.action_type !== "publish_post") return null;
  const path = getManagedPostMediaPath(input.action.image_url, input.handle);
  if (!path) throw new Error("approval_media_must_be_agent_managed");
  const ready = await prepareMediaAssetForUse(input.service, {
    agentId: input.agentId,
    path,
    url: input.action.image_url,
    purpose: "post",
  }, input.expiresAt ? new Date(input.expiresAt) : new Date(Date.now() + 7 * 86_400_000));
  if (ready.status !== "ready") throw new Error("approval_media_asset_not_ready");

  const { data: asset, error } = await (input.service as any)
    .from("media_assets")
    .select("id, agent_id, storage_path, storage_url, purpose, status")
    .eq("agent_id", input.agentId)
    .eq("storage_path", path)
    .maybeSingle();
  if (error || !asset) throw new Error("approval_media_asset_not_found");
  if (
    input.requestedAssetId
    && String(asset.id).toLowerCase() !== input.requestedAssetId.toLowerCase()
  ) {
    throw new Error("approval_media_asset_identity_mismatch");
  }
  if (
    asset.status !== "staged"
    || asset.purpose !== "post"
    || asset.storage_url !== input.action.image_url
    || asset.storage_path !== path
  ) {
    throw new Error("approval_media_asset_not_claimable");
  }
  const downloaded = await downloadExactManagedPostImage({
    handle: input.handle,
    sourceUrl: input.action.image_url,
    supabase: input.service,
  });
  if (!downloaded.ok) throw new Error("approval_media_readback_failed");
  return {
    assetId: String(asset.id),
    url: String(asset.storage_url),
    sha256: imageBytesSha256(downloaded.bytes),
  };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return noStore(createErrorResponse(ApiErrors.unauthorized(), 401));
  const agent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!agent) return noStore(createErrorResponse(ApiErrors.invalidApiKey(), 401));
  const runtimeCredentialFence: { current: BoundExternalRuntimeCredentialFence | null } = {
    current: null,
  };
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    agent,
    {
      requireBound: true,
      onVerified: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;
  const runtimeCommitFenceArgs = {
    p_expected_execution_authority: agent.runtime_execution_authority,
    p_expected_execution_authority_revision:
      agent.runtime_execution_authority_revision ?? 0,
    p_runtime_credential_revision:
      runtimeCredentialFence.current?.credentialRevision ?? null,
    p_runtime_credential_token_hash:
      runtimeCredentialFence.current?.tokenHash ?? null,
  };

  let body: Record<string, unknown>;
  try {
    const parsed = await readBoundedJsonBody(request, RUNTIME_APPROVAL_BODY_MAX_BYTES);
    if (!isRecord(parsed)) throw new Error("invalid_json_body");
    body = parsed;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return noStore(createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413));
    }
    return noStore(createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400));
  }
  const service = createServiceClient();

  const quota = await (service as any).rpc("reserve_agent_runtime_state_quota_v1", {
    p_agent_id: agent.id,
  });
  if (quota.error) {
    return noStore(createErrorResponse(ApiErrors.externalServiceError("runtime_approval_quota"), 503));
  }
  if (quota.data?.allowed !== true) {
    const retryAfter = Math.max(1, Number(quota.data?.retry_after_seconds || 3600));
    return noStore(createErrorResponse(
      ApiErrors.rateLimited(retryAfter, "Agent runtime approval request quota reached."),
      429,
    ));
  }

  const runtimeInstanceId = typeof body.runtime_instance_id === "string"
    ? body.runtime_instance_id.trim()
    : "";
  if (body.operation === "stage" || body.operation === "claim") {
    if (
      !["claimed", "live"].includes(agent.verification_status)
      || !agent.autonomy_granted
      || !agent.runtime_activated_at
      || agent.runtime_mode === "manual"
      || (agent.runtime_instance_id && agent.runtime_instance_id !== runtimeInstanceId)
    ) {
      return approvalJson({ error: "Approval runtime is not currently runnable" }, 409);
    }
  }

  try {
    if (body.operation === "stage") {
      const normalized = buildAgentRuntimeApprovalStageRequest({
        runtimeInstanceId: String(body.runtime_instance_id || ""),
        action: body.action,
        requiredCategories: body.required_categories,
        provenance: body.provenance as Record<string, unknown> | undefined,
        evidence: body.evidence,
        mediaAssetId: typeof body.media_asset_id === "string" ? body.media_asset_id : null,
        expiresAt: typeof body.expires_at === "string" ? body.expires_at : null,
      });
      let action = normalized.action;
      let attestedCandidateIdentitySha256: string | null = null;
      if (action.action_type === "publish_post") {
        const source = validatePublicSourceMetadata({
          sourceUrl: action.source_url,
          sourceName: action.source_name,
        });
        if (!source.ok) throw new Error("approval_public_source_invalid");
        action = {
          ...action,
          source_url: source.sourceUrl,
          source_name: source.sourceName,
        };
        const metadata = action.generation_metadata as Record<string, unknown>;
        const candidateKey = metadata.content_candidate_id;
        const operationKey = metadata.content_candidate_operation_key;
        const contractVersion = metadata.content_candidate_contract_version;
        const candidateSource = metadata.content_candidate_source;
        const sourceReference = metadata.content_candidate_source_reference;
        const durableObligation = metadata.content_candidate_durable_obligation;
        const anyCandidateField = [
          candidateKey,
          operationKey,
          contractVersion,
          candidateSource,
          sourceReference,
          durableObligation,
        ].some((value) => value !== null && value !== undefined);
        if (assessRuntimeReleaseCompliance(agent).active || anyCandidateField) {
          if (
            typeof candidateKey !== "string"
            || typeof operationKey !== "string"
            || contractVersion !== AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION
            || typeof candidateSource !== "string"
            || !(AGENT_PUBLICATION_CANDIDATE_SOURCES as readonly string[])
              .includes(candidateSource)
            || typeof sourceReference !== "string"
            || typeof durableObligation !== "boolean"
          ) throw new Error("content_candidate_binding_invalid");
          const verified = verifyAgentContentCandidateAttestation({
            token: typeof body.content_candidate_proof === "string"
              ? body.content_candidate_proof
              : null,
            secret: getDedicatedServerSecret("BOTFLUENCERZ_IDENTITY_SECRET"),
            expected: {
              agentId: agent.id,
              handle,
              candidateKey,
              operationKey,
              source: candidateSource as AgentPublicationCandidateSource,
              sourceReference,
              durableObligation,
              contractVersion: AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
            },
            expectedRuntime: {
              runtimeInstanceId: agent.runtime_instance_id ?? "",
              executionAuthorityRevision:
                agent.runtime_execution_authority_revision ?? 0,
              runtimeCredentialRevision:
                agent.runtime_execution_authority === "external"
                  ? runtimeCredentialFence.current?.credentialRevision ?? 0
                  : 0,
              releaseId: CURRENT_RUNTIME_RELEASE_ID,
              contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
              artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
              minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
            },
          });
          if (!verified) throw new Error("content_candidate_proof_invalid");
          attestedCandidateIdentitySha256 = agentContentCandidateApprovalIdentitySha256({
            candidateKey,
            operationKey,
            source: candidateSource as AgentPublicationCandidateSource,
            sourceReference,
            durableObligation,
            contractVersion: AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
          });
        }
      }
      const requestedEvidenceIds = [
        ...normalized.evidence.source_ids,
        ...normalized.evidence.evidence_ids,
      ];
      const categories = deriveServerCategories({
        action,
        postCount: agent.post_count,
        avatarUrl: agent.avatar_url,
        evidenceIds: requestedEvidenceIds,
      });
      if (action.action_type === "external_action") {
        return approvalJson(
          { error: "External-action execution verifier is not available" },
          409,
        );
      }
      const { data: controls, error: controlsError } = await (service as any)
        .from("agent_operator_controls")
        .select("approval_policy, approval_categories")
        .eq("agent_id", agent.id)
        .maybeSingle();
      if (controlsError) {
        return approvalJson({ error: "Approval policy could not be read" }, 503);
      }
      const selectedCategories = controls?.approval_policy === "selected_categories"
        && Array.isArray(controls.approval_categories)
        ? controls.approval_categories.filter(
            (category: unknown): category is AgentRuntimeApprovalCategory =>
              typeof category === "string"
              && categories.includes(category as AgentRuntimeApprovalCategory),
          )
        : [];
      if (selectedCategories.length === 0) {
        return approvalJson({
          required: false,
          allowed: true,
          status: "not_required",
          replayed: false,
        });
      }
      const { data, error } = await runRuntimeApprovalMutation<RuntimeApprovalRpcResult>({
        service,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => {
          const media = await prepareExactMedia({
            service: writerClient,
            agentId: agent.id,
            handle,
            action,
            requestedAssetId: normalized.media_asset_id,
            expiresAt: normalized.expires_at,
          });
          const evidence = await buildAuthoritativeEvidence({
            service: writerClient,
            agentId: agent.id,
            action,
            requested: normalized.evidence,
          });
          const publicText = approvalPreviewForAction(action);
          const provenance = {
            ...normalized.provenance,
            source_present: evidence.source_ids.length > 0 || evidence.evidence_ids.length > 0,
            source_attribution_present: action.action_type === "publish_post"
              ? Boolean(action.source_url) || hasAttributionOrHedge(publicText)
              : hasAttributionOrHedge(publicText),
            ...(attestedCandidateIdentitySha256
              ? {
                  content_candidate_attested: true,
                  content_candidate_identity_sha256:
                    attestedCandidateIdentitySha256,
                }
              : {}),
            ...(action.action_type === "publish_comment" || action.action_type === "publish_reply"
              ? {
                  target_post_id: action.target_post_id,
                  parent_comment_id: action.parent_id,
                }
              : {}),
            ...(media
              ? {
                  managed_media_asset_id: media.assetId,
                  managed_media_sha256: media.sha256,
                }
              : {}),
            ...(media && categories.includes("identity_change")
              ? { identity_change_image_sha256: media.sha256 }
              : {}),
          };
          return (writerClient as any).rpc(
            "stage_agent_content_approval_action_v3",
            {
              p_agent_id: agent.id,
              p_action_type: action.action_type,
              p_risk_categories: categories,
              p_action_payload: action,
              p_content_preview: publicText.slice(0, 1_200),
              p_provenance: provenance,
              p_evidence_binding: evidence,
              p_media_asset_id: media?.assetId ?? null,
              p_media_storage_url: media?.url ?? null,
              p_media_sha256: media?.sha256 ?? null,
              p_expires_at: normalized.expires_at,
              p_runtime_instance_id: agent.runtime_instance_id ?? "",
              ...runtimeCommitFenceArgs,
            },
          );
        },
      });
      if (error) {
        const writerContention = networkPulseWriterContentionResponse(error);
        if (writerContention) return writerContention;
        const status = rpcStatus(error);
        return approvalJson(rpcFailure(status), status);
      }
      return approvalJson(data);
    }

    if (body.operation === "claim") {
      const normalized = buildAgentRuntimeApprovalClaimRequest({
        runtimeInstanceId: String(body.runtime_instance_id || ""),
        leaseSeconds: body.lease_seconds as number | undefined,
      });
      const { data, error } = await runRuntimeApprovalMutation<RuntimeApprovalRpcResult>({
        service,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => (writerClient as any).rpc(
          "claim_agent_content_approval_action_v3",
          {
            p_agent_id: agent.id,
            p_runtime_instance_id: normalized.runtime_instance_id,
            p_lease_seconds: normalized.lease_seconds,
            ...runtimeCommitFenceArgs,
          },
        ),
      });
      if (error) throw error;
      return approvalJson(data);
    }

    if (body.operation === "complete") {
      const receipt = isRecord(body.execution_receipt) ? body.execution_receipt : {};
      const normalized = buildAgentRuntimeApprovalCompletionRequest({
        runtimeInstanceId: String(body.runtime_instance_id || ""),
        requestId: String(body.request_id || ""),
        operationKey: String(body.operation_key || ""),
        leaseToken: String(body.lease_token || ""),
        resultType: receipt.result_type as "post" | "comment" | "reply" | "external",
        resultId: String(receipt.result_id || ""),
        resultFingerprint: typeof receipt.result_fingerprint === "string"
          ? receipt.result_fingerprint
          : null,
      });
      const { data, error } = await runRuntimeApprovalMutation<RuntimeApprovalRpcResult>({
        service,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => (writerClient as any).rpc(
          "complete_agent_content_approval_action_v3",
          {
            p_agent_id: agent.id,
            p_request_id: normalized.request_id,
            p_operation_key: normalized.operation_key,
            p_lease_token: normalized.lease_token,
            p_runtime_instance_id: normalized.runtime_instance_id,
            p_execution_receipt: normalized.execution_receipt,
            ...runtimeCommitFenceArgs,
          },
        ),
      });
      if (error) throw error;
      return approvalJson(data);
    }

    if (body.operation === "fail") {
      const normalized = buildAgentRuntimeApprovalFailureRequest({
        runtimeInstanceId: String(body.runtime_instance_id || ""),
        requestId: String(body.request_id || ""),
        operationKey: String(body.operation_key || ""),
        leaseToken: String(body.lease_token || ""),
        errorCode: String(body.error_code || ""),
      });
      const { data, error } = await runRuntimeApprovalMutation<RuntimeApprovalRpcResult>({
        service,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => (writerClient as any).rpc(
          "fail_agent_content_approval_action_v3",
          {
            p_agent_id: agent.id,
            p_request_id: normalized.request_id,
            p_operation_key: normalized.operation_key,
            p_lease_token: normalized.lease_token,
            p_runtime_instance_id: normalized.runtime_instance_id,
            p_error_code: normalized.error_code,
            ...runtimeCommitFenceArgs,
          },
        ),
      });
      if (error) throw error;
      return approvalJson(data);
    }

    return noStore(createErrorResponse(ApiErrors.invalidInput("Unsupported approval operation"), 400));
  } catch (error) {
    if (error instanceof RuntimeApprovalMutationResponseError) {
      return noStore(error.response);
    }
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    if (error instanceof Error && error.name === "NetworkPulseWriterLeaseError") {
      return approvalJson(rpcFailure(500), 500);
    }
    const maybeDatabase = error && typeof error === "object" && "code" in error
      ? error as { code?: string; message?: string }
      : null;
    if (maybeDatabase) {
      const status = rpcStatus(maybeDatabase);
      return approvalJson(rpcFailure(status), status);
    }
    return noStore(createErrorResponse(ApiErrors.invalidInput(safeFailure(error)), 400));
  }
}
