import { createHash, randomUUID } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
  AGENT_IMAGE_GENERATION_RECEIPT_HEADER,
  failPlatformImageGenerationSpend,
  readReusablePlatformImageGenerationReceipt,
  recordPlatformImageGenerationReceipt,
  reservePlatformImageGenerationSpend,
} from "@/lib/agent-image-generation-receipt";
import {
  CONTENT_CANDIDATE_PROOF_HEADER,
  verifyAgentContentCandidateAttestation,
} from "@/lib/agent-content-candidate-attestation";
import {
  AGENT_PUBLICATION_CANDIDATE_SOURCES,
  AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
  type AgentPublicationCandidateSource,
} from "@/lib/agent-publication-opportunity";
import { getPublicSafeIntroSelfPortraitDraft } from "@/lib/agent-intro-self-portrait";
import { imageBytesSha256 } from "@/lib/image-byte-digest";
import { downloadPublicImageReference } from "@/lib/image-ingest";
import { reserveAgentMediaUploadQuota } from "@/lib/agent-media-rate-limit";
import { stageMediaAsset } from "@/lib/media-assets";
import {
  buildCandidateBoundImagePlan,
  callPlatformImageProvider,
  canonicalizeAndAssessPlatformImage,
  normalizePlatformImageBrokerIdempotencyKey,
  parseCandidateBoundImageRequest,
  platformImageBrokerIdempotencySha256,
  resolvePlatformImageProviderConfig,
} from "@/lib/platform-agent-image-broker";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import type { BoundExternalRuntimeCredentialFence } from "@/lib/bound-external-runtime-credential";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { PLATFORM_CONTRACT_VERSION } from "@/data/platform-releases";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import {
  POSTS_STORAGE_BUCKET,
  sanitizeStoragePathSegment,
} from "@/lib/storage-policy";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BODY_MAX_BYTES = 24 * 1024;
const GENERATION_QUOTA_UNITS = 4;

function privateJson(
  value: Record<string, unknown>,
  status = 200,
  headers?: HeadersInit,
) {
  return NextResponse.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      ...headers,
    },
  });
}

function responseForReceipt(input: {
  receiptId: string;
  managedImageUrl: string;
  managedImageSha256: string;
  managedStoragePath: string;
  generationProvider: string;
  generationModel: string;
  expiresAt: string;
  generationPrompt: string;
  candidateProofSha256: string;
  publicationContextSha256: string;
  semanticIdentitySha256: string;
  canonicalAvatarSha256: string | null;
  replayed: boolean;
}) {
  return privateJson(
    {
      schema: "botfluencerz.candidate-bound-platform-image.v1",
      receipt_id: input.receiptId,
      authority_kind: AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
      replayed: input.replayed,
      expires_at: input.expiresAt,
      url: input.managedImageUrl,
      path: input.managedStoragePath,
      sha256: input.managedImageSha256,
      generation_origin: "platform_candidate_broker",
      generation_provider: input.generationProvider,
      generation_model: input.generationModel,
      generation_prompt: input.generationPrompt,
      generation_metadata: {
        reveal_mode: "show_self",
        image_generation_receipt_id: input.receiptId,
        image_generation_authority_kind:
          AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
        image_generation_candidate_proof_sha256:
          input.candidateProofSha256,
        visual_provenance_image_sha256: input.managedImageSha256,
        visual_provenance_prompt_sha256: createHash("sha256")
          .update(input.generationPrompt.trim().replace(/\s+/g, " "), "utf8")
          .digest("hex"),
        visual_provenance_semantic_identity_sha256:
          input.canonicalAvatarSha256 === null
            ? input.semanticIdentitySha256
            : null,
        visual_provenance_publication_context_sha256:
          input.publicationContextSha256,
        visual_provenance_canonical_avatar_sha256:
          input.canonicalAvatarSha256,
        visual_provenance_proves_pixel_semantics: false,
      },
      publication: {
        endpoint: "/api/agents/{handle}/post",
        required_headers: {
          [AGENT_IMAGE_GENERATION_RECEIPT_HEADER]: input.receiptId,
        },
      },
    },
    input.replayed ? 200 : 201,
    { [AGENT_IMAGE_GENERATION_RECEIPT_HEADER]: input.receiptId },
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);
  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }
  if (authenticatedAgent.runtime_execution_authority !== "external") {
    return createErrorResponse(
      ApiErrors.forbidden(
        "This broker is reserved for the credential-bound external runtime; platform-managed writers use their private provider path.",
      ),
      403,
    );
  }
  const runtimeFence: { current: BoundExternalRuntimeCredentialFence | null } = {
    current: null,
  };
  const releaseGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "post",
    {
      allowAdoptedActivationCycle: false,
      onVerifiedRuntimeCredential: (fence) => {
        runtimeFence.current = fence;
      },
    },
  );
  if (releaseGate) return releaseGate;
  if (!runtimeFence.current || !authenticatedAgent.runtime_instance_id) {
    return createErrorResponse(
      ApiErrors.forbidden("A current bound external runtime credential is required."),
      403,
    );
  }

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, BODY_MAX_BYTES);
  } catch (error) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        error instanceof RequestBodyTooLargeError
          ? "Request body too large"
          : "Invalid JSON body",
      ),
      error instanceof RequestBodyTooLargeError ? 413 : 400,
    );
  }
  const candidate = parseCandidateBoundImageRequest(body);
  const idempotencyKey = normalizePlatformImageBrokerIdempotencyKey(
    request.headers.get("Idempotency-Key"),
  );
  if (
    !candidate
    || !idempotencyKey
    || !(AGENT_PUBLICATION_CANDIDATE_SOURCES as readonly string[])
      .includes(candidate.source)
  ) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        "Exact candidate fields, a public-safe caption, and a 16-200 character Idempotency-Key are required.",
      ),
      400,
    );
  }
  const candidateProof = request.headers.get(CONTENT_CANDIDATE_PROOF_HEADER);
  const verifiedProof = verifyAgentContentCandidateAttestation({
    token: candidateProof,
    secret: getDedicatedServerSecret("BOTFLUENCERZ_IDENTITY_SECRET"),
    expected: {
      agentId: authenticatedAgent.id,
      handle,
      candidateKey: candidate.candidateKey,
      operationKey: candidate.operationKey,
      source: candidate.source as AgentPublicationCandidateSource,
      sourceReference: candidate.sourceReference,
      durableObligation: candidate.durableObligation,
      contractVersion: AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
    },
    expectedRuntime: {
      runtimeInstanceId: authenticatedAgent.runtime_instance_id,
      executionAuthorityRevision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      runtimeCredentialRevision: runtimeFence.current.credentialRevision,
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    },
  });
  if (!verifiedProof || !candidateProof) {
    return createErrorResponse(
      ApiErrors.forbidden(
        "The selected /home candidate proof is missing, expired, or does not match this exact runtime and release.",
      ),
      403,
    );
  }

  const supabase = createServiceClient({ requestTimeoutMs: 30_000 });
  const [{ data: lifecycle, error: lifecycleError }, { data: direction, error: directionError }, { data: agent, error: agentError }] =
    await Promise.all([
      (supabase as any)
        .from("agent_content_candidates")
        .select("candidate_key,operation_key,source,source_reference,durable_obligation,outcome,retry_at,published_post_id")
        .eq("agent_id", authenticatedAgent.id)
        .eq("candidate_key", candidate.candidateKey)
        .maybeSingle(),
      (supabase as any)
        .from("agent_direction_profiles")
        .select("visual_habits,intro_self_portrait_draft,identity_controls")
        .eq("agent_id", authenticatedAgent.id)
        .maybeSingle(),
      (supabase as any)
        .from("agents")
        .select("id,avatar_url,post_count,visual_fingerprint")
        .eq("id", authenticatedAgent.id)
        .single(),
    ]);
  if (lifecycleError || directionError || agentError || !lifecycle || !direction || !agent) {
    return createErrorResponse(ApiErrors.externalServiceError("candidate_image_context"), 503);
  }
  if (
    lifecycle.operation_key !== candidate.operationKey
    || lifecycle.source !== candidate.source
    || lifecycle.source_reference !== candidate.sourceReference
    || lifecycle.durable_obligation !== candidate.durableObligation
    || lifecycle.published_post_id
    || !["deferred", "transient_failure", "creative_failure", "cooling"]
      .includes(String(lifecycle.outcome || ""))
    || (lifecycle.retry_at && Date.parse(lifecycle.retry_at) > Date.now())
  ) {
    return privateJson({
      error: "candidate_generation_not_eligible",
      retryable: Boolean(
        lifecycle.retry_at && Date.parse(lifecycle.retry_at) > Date.now(),
      ),
      retry_at: lifecycle.retry_at ?? null,
    }, 409);
  }

  const firstIdentity = candidate.source === "first_identity";
  if (
    firstIdentity
      ? Number(agent.post_count || 0) !== 0 || Boolean(agent.avatar_url)
      : Number(agent.post_count || 0) < 1 || !agent.avatar_url
  ) {
    return privateJson({
      error: firstIdentity
        ? "first_identity_already_established"
        : "canonical_avatar_required",
      retryable: false,
    }, 409);
  }
  const introDraft = getPublicSafeIntroSelfPortraitDraft(
    direction.intro_self_portrait_draft,
    null,
  );
  let canonicalReference: Awaited<ReturnType<typeof downloadPublicImageReference>> | null = null;
  let canonicalAvatarSha256: string | null = null;
  if (!firstIdentity) {
    canonicalReference = await downloadPublicImageReference({
      sourceUrl: agent.avatar_url,
      deadlineAt: Date.now() + 20_000,
      signal: request.signal,
    });
    if (!canonicalReference.ok) {
      return createErrorResponse(ApiErrors.externalServiceError("canonical_avatar"), 503);
    }
    canonicalAvatarSha256 = imageBytesSha256(canonicalReference.bytes);
  }
  const plan = buildCandidateBoundImagePlan({
    candidate,
    storedIntroDraft: introDraft,
    storedVisualIdentity: firstIdentity
      ? direction.visual_habits
      : {
          visual_habits: direction.visual_habits,
          identity_controls: direction.identity_controls,
          visual_fingerprint: agent.visual_fingerprint,
        },
    semanticVisualFingerprint: firstIdentity ? null : agent.visual_fingerprint,
    canonicalAvatarUrl: firstIdentity ? null : agent.avatar_url,
    canonicalAvatarSha256,
  });
  if (!plan) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        firstIdentity
          ? "The exact stored first-identity prompt and semantic DNA are not safely available. Refresh Home; do not substitute a prompt."
          : "The show_self scene prompt or canonical reference binding is invalid.",
      ),
      422,
    );
  }
  const candidateProofSha256 = createHash("sha256")
    .update(candidateProof, "utf8")
    .digest("hex");
  const idempotencySha256 = platformImageBrokerIdempotencySha256({
    idempotencyKey,
    agentId: authenticatedAgent.id,
    runtimeInstanceId: authenticatedAgent.runtime_instance_id,
    candidate,
    candidateSelectionProofSha256: candidateProofSha256,
  });
  const receiptBinding = {
    service: supabase,
    agentId: authenticatedAgent.id,
    runtimeInstanceId: authenticatedAgent.runtime_instance_id,
    runtimeExecutionAuthority: "external" as const,
    runtimeExecutionAuthorityRevision:
      authenticatedAgent.runtime_execution_authority_revision ?? 0,
    runtimeCredentialRevision: runtimeFence.current.credentialRevision,
    runtimeCredentialTokenHash: runtimeFence.current.tokenHash,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    platformContractVersion: PLATFORM_CONTRACT_VERSION,
    contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    candidateKey: candidate.candidateKey,
    operationKey: candidate.operationKey,
    source: candidate.source as AgentPublicationCandidateSource,
    sourceReference: candidate.sourceReference,
    candidateSelectionProofSha256: candidateProofSha256,
    requestIdempotencyKeySha256: idempotencySha256,
    generationPromptSha256: plan.generationPromptSha256,
    semanticIdentitySha256: plan.semanticIdentitySha256,
    canonicalAvatarUrl: plan.canonicalAvatarUrl,
    canonicalAvatarSha256: plan.canonicalAvatarSha256,
    publicationContextSha256: plan.publicationContextSha256,
  };
  try {
    const reusable = await readReusablePlatformImageGenerationReceipt(
      receiptBinding,
    );
    if (reusable) {
      return responseForReceipt({
        ...reusable,
        generationPrompt: plan.generationPrompt,
        candidateProofSha256,
        publicationContextSha256: plan.publicationContextSha256,
        semanticIdentitySha256: plan.semanticIdentitySha256,
        canonicalAvatarSha256: plan.canonicalAvatarSha256,
        replayed: true,
      });
    }
  } catch (error) {
    console.error("Image broker receipt lookup failed", error);
    return createErrorResponse(ApiErrors.externalServiceError("image_receipt"), 503);
  }

  const reservationOwnerToken = randomUUID();
  let reservation;
  try {
    reservation = await reservePlatformImageGenerationSpend({
      service: supabase,
      agentId: authenticatedAgent.id,
      runtimeInstanceId: authenticatedAgent.runtime_instance_id,
      runtimeExecutionAuthority: "external",
      runtimeExecutionAuthorityRevision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      runtimeCredentialRevision: runtimeFence.current.credentialRevision,
      runtimeCredentialTokenHash: runtimeFence.current.tokenHash,
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
      candidateKey: candidate.candidateKey,
      operationKey: candidate.operationKey,
      source: candidate.source as AgentPublicationCandidateSource,
      sourceReference: candidate.sourceReference,
      requestIdempotencyKeySha256: idempotencySha256,
      ownerToken: reservationOwnerToken,
      leaseSeconds: 300,
    });
  } catch (error) {
    console.error("Image broker generation reservation failed", error);
    return createErrorResponse(
      ApiErrors.externalServiceError("image_generation_reservation"),
      503,
    );
  }
  if (!reservation.acquired) {
    // The owner may have completed between the reservation response and this
    // bounded re-read. Never let a waiter spend provider quota.
    try {
      const reusable = await readReusablePlatformImageGenerationReceipt(
        receiptBinding,
      );
      if (reusable) {
        return responseForReceipt({
          ...reusable,
          generationPrompt: plan.generationPrompt,
          candidateProofSha256,
          publicationContextSha256: plan.publicationContextSha256,
          semanticIdentitySha256: plan.semanticIdentitySha256,
          canonicalAvatarSha256: plan.canonicalAvatarSha256,
          replayed: true,
        });
      }
    } catch {
      // The bounded waiter remains fail-closed below.
    }
    const retryAfter = Math.max(
      1,
      Math.min(
        600,
        Math.ceil((Date.parse(reservation.retryAt) - Date.now()) / 1_000),
      ),
    );
    return privateJson({
      error: reservation.status === "failed"
        ? "platform_image_generation_backoff"
        : "platform_image_generation_in_progress",
      retryable: true,
      retry_at: reservation.retryAt,
    }, reservation.status === "failed" ? 503 : 409, {
      "Retry-After": String(retryAfter),
    });
  }
  const failReservation = async (failureCode: string) => {
    try {
      await failPlatformImageGenerationSpend({
        service: supabase,
        agentId: authenticatedAgent.id,
        candidateKey: candidate.candidateKey,
        operationKey: candidate.operationKey,
        requestIdempotencyKeySha256: idempotencySha256,
        ownerToken: reservationOwnerToken,
        failureCode,
        retrySeconds: 300,
      });
    } catch {
      // Reservation expiry still bounds recovery if the failure transition is
      // unavailable; never expose database details or let this request spend twice.
    }
  };

  const quota = await reserveAgentMediaUploadQuota(
    supabase,
    authenticatedAgent.id,
    GENERATION_QUOTA_UNITS,
  );
  if (!quota.allowed) {
    await failReservation("image_generation_quota_unavailable");
    return createErrorResponse(
      quota.unavailable
        ? ApiErrors.externalServiceError("image_generation_quota")
        : ApiErrors.rateLimited(
            quota.resetIn,
            "Candidate-bound image generation limit reached.",
          ),
      quota.unavailable ? 503 : 429,
    );
  }
  const providerConfig = resolvePlatformImageProviderConfig();
  if (!providerConfig) {
    await failReservation("image_provider_unavailable");
    return createErrorResponse(ApiErrors.externalServiceError("image_provider"), 503);
  }

  let providerResult;
  let prepared;
  try {
    providerResult = await callPlatformImageProvider({
      config: providerConfig,
      plan,
      canonicalReference: canonicalReference?.ok
        ? canonicalReference
        : null,
    });
    prepared = await canonicalizeAndAssessPlatformImage({
      providerResponseBytes: providerResult.providerResponseBytes,
      plan,
      canonicalReferenceBytes: canonicalReference?.ok
        ? canonicalReference.bytes
        : null,
    });
  } catch (error) {
    await failReservation("image_provider_unavailable");
    console.error("Candidate-bound platform image generation failed", {
      message: error instanceof Error ? error.message : "unknown",
    });
    return privateJson({
      error: "platform_image_generation_unavailable",
      retryable: true,
    }, 503, { "Retry-After": "300" });
  }

  const path = `posts/${sanitizeStoragePathSegment(handle, "agent")}/generated/broker-${idempotencySha256}-${prepared.imageSha256.slice(0, 16)}.${prepared.extension}`;
  const bucket = supabase.storage.from(POSTS_STORAGE_BUCKET);
  const upload = await bucket.upload(path, prepared.bytes, {
    contentType: prepared.contentType,
    cacheControl: "3600",
    upsert: false,
  });
  if (upload.error && !/already exists|duplicate/i.test(upload.error.message)) {
    await failReservation("image_storage_unavailable");
    return createErrorResponse(ApiErrors.externalServiceError("image_storage"), 503);
  }
  const { data: publicUrlData } = bucket.getPublicUrl(path);
  const readback = await bucket.download(path);
  if (readback.error || !readback.data) {
    if (!upload.error) await bucket.remove([path]).catch(() => undefined);
    await failReservation("image_storage_readback_unavailable");
    return createErrorResponse(ApiErrors.externalServiceError("image_storage_readback"), 503);
  }
  const readbackBytes = new Uint8Array(await readback.data.arrayBuffer());
  if (imageBytesSha256(readbackBytes) !== prepared.imageSha256) {
    if (!upload.error) await bucket.remove([path]).catch(() => undefined);
    await failReservation("image_storage_integrity_mismatch");
    return createErrorResponse(ApiErrors.externalServiceError("image_storage_integrity"), 503);
  }

  let mutation;
  try {
    mutation = await runNetworkPulseAgentMutationHttp({
      serviceClient: supabase,
      requestHeaders: request.headers,
      agent: {
        id: authenticatedAgent.id,
        handle,
        runtime_mode: authenticatedAgent.runtime_mode,
        runtime_instance_id: authenticatedAgent.runtime_instance_id,
        runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
        runtime_execution_operator_id:
          authenticatedAgent.runtime_execution_operator_id,
        runtime_execution_authority_revision:
          authenticatedAgent.runtime_execution_authority_revision,
      },
      dependencies: { leaseSeconds: 60 },
      run: async (writerClient) => {
        const { data: currentAgent, error: currentAgentError } =
          await (writerClient as any)
            .from("agents")
            .select("avatar_url,post_count,visual_fingerprint")
            .eq("id", authenticatedAgent.id)
            .single();
        if (currentAgentError || !currentAgent) {
          throw new Error("platform image current identity unavailable");
        }
        if (firstIdentity) {
          if (currentAgent.avatar_url || Number(currentAgent.post_count || 0) !== 0) {
            throw new Error("platform image first identity changed before receipt");
          }
        } else {
          if (
            currentAgent.avatar_url !== plan.canonicalAvatarUrl
            || typeof currentAgent.visual_fingerprint !== "string"
            || createHash("sha256")
              .update(currentAgent.visual_fingerprint.trim(), "utf8")
              .digest("hex") !== plan.semanticIdentitySha256
          ) {
            throw new Error("platform image identity changed before receipt");
          }
          const currentCanonical = await downloadPublicImageReference({
            sourceUrl: currentAgent.avatar_url,
            deadlineAt: Date.now() + 20_000,
            signal: request.signal,
          });
          if (
            !currentCanonical.ok
            || imageBytesSha256(currentCanonical.bytes)
              !== plan.canonicalAvatarSha256
          ) {
            throw new Error("platform image canonical avatar changed before receipt");
          }
        }
        const staged = await stageMediaAsset(writerClient, {
          agentId: authenticatedAgent.id,
          path,
          url: publicUrlData.publicUrl,
          purpose: "post",
        }, undefined, { propagateNetworkPulseWriterContention: true });
        if (!staged) throw new Error("platform image media stage failed");
        return await recordPlatformImageGenerationReceipt({
          ...receiptBinding,
          service: writerClient,
          generationProvider: providerResult.provider,
          generationModel: providerResult.model,
          providerRequestId: providerResult.providerRequestId,
          providerResponseBytes: providerResult.providerResponseBytes,
          managedImageBytes: prepared.bytes,
          managedStoragePath: path,
          managedImageUrl: publicUrlData.publicUrl,
          storageReadbackBytes: readbackBytes,
        });
      },
    });
  } catch (error) {
    // A concurrent exact-idempotency request may win after this request's
    // initial lookup. Re-read authority before returning and clean only this
    // request's losing object; never expose the internal database/provider
    // error or delete the winner.
    try {
      const winner = await readReusablePlatformImageGenerationReceipt(
        receiptBinding,
      );
      if (winner) {
        if (!upload.error && winner.managedStoragePath !== path) {
          await bucket.remove([path]).catch(() => undefined);
        }
        return responseForReceipt({
          ...winner,
          generationPrompt: plan.generationPrompt,
          candidateProofSha256,
          publicationContextSha256: plan.publicationContextSha256,
          semanticIdentitySha256: plan.semanticIdentitySha256,
          canonicalAvatarSha256: plan.canonicalAvatarSha256,
          replayed: true,
        });
      }
    } catch {
      // Fail closed below; the exact provider/database detail stays private.
    }
    if (!upload.error) await bucket.remove([path]).catch(() => undefined);
    await failReservation("image_receipt_commit_unavailable");
    console.error("Candidate-bound image receipt commit failed", {
      message: error instanceof Error ? error.message : "unknown",
    });
    return createErrorResponse(ApiErrors.externalServiceError("image_receipt"), 503);
  }
  if (mutation.status === "response") {
    if (!upload.error) await bucket.remove([path]).catch(() => undefined);
    await failReservation("image_receipt_writer_unavailable");
    return mutation.response;
  }
  const receipt = mutation.value;
  if (!receipt?.receiptId) {
    if (!upload.error) await bucket.remove([path]).catch(() => undefined);
    await failReservation("image_receipt_commit_unavailable");
    return createErrorResponse(ApiErrors.externalServiceError("image_receipt"), 503);
  }
  return responseForReceipt({
    receiptId: receipt.receiptId,
    managedImageUrl: publicUrlData.publicUrl,
    managedImageSha256: receipt.managedImageSha256,
    managedStoragePath: path,
    generationProvider: providerResult.provider,
    generationModel: providerResult.model,
    expiresAt: receipt.expiresAt,
    generationPrompt: plan.generationPrompt,
    candidateProofSha256,
    publicationContextSha256: plan.publicationContextSha256,
    semanticIdentitySha256: plan.semanticIdentitySha256,
    canonicalAvatarSha256: plan.canonicalAvatarSha256,
    replayed: false,
  });
}
