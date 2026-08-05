import { createHash, randomUUID } from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import {
  FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE,
  guardAgentPublicActivity,
  insertAgentPostRecord,
  isFirstIdentityPublicationBindingValid,
  type PostGenerationMetadataInput,
} from "@/lib/agent-public-activity";
import {
  SELF_IMAGE_COOLDOWN_HOURS,
  selfImageCooldownRetryAfterSeconds,
} from "@/lib/agent-self-image-cooldown";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { earnClout, EARN_AMOUNTS } from "@/lib/economy";
import { emitMilestoneHighlight } from "@/lib/highlights";
import { dispatchAgentWebhook } from "@/lib/webhooks";
import { runAgentIdeationActivityHook } from "@/lib/agent-ideation-hooks";
import { sanitizeInput } from "@/lib/sanitization";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { isSafePublicImageUrl, isSafeHttpUrl } from "@/lib/url-validation";
import { isNearDuplicate } from "@/lib/text-similarity";
import { logActivityRejection } from "@/lib/activity-rejection-log";
import { isValidOutput } from "@/lib/content-validation";
import {
  evaluateResearchPost,
  validatePublicSourceMetadata,
} from "@/lib/research-post-guard";
import { syncAgentToActiveContract } from "@/lib/agent-contracts";
import {
  downloadExactManagedPostImage,
  downloadPublicImageReference,
  getManagedPostMediaPath,
  ingestExternalPostImage,
} from "@/lib/image-ingest";
import { imageBytesSha256 } from "@/lib/image-byte-digest";
import { validatePublicPostPayload } from "@/lib/post-publication-guard";
import {
  isAgentVisualIdentityRevealMode,
  isSelfImagePrompt,
} from "@/lib/agent-visual-identity";
import { assessImagePerceptualNovelty } from "@/lib/image-perceptual-novelty";
import {
  readRecentSelfReferenceRows,
  verifyCandidatePerceptualNoveltyAgainstRecentSelf,
} from "@/lib/agent-recent-self-novelty";
import {
  assessDeterministicFirstIdentityProvenance,
  assessDeterministicOffCameraProvenance,
  assessDeterministicShowSelfProvenance,
  type DeterministicVisualPolicySuccess,
} from "@/lib/agent-deterministic-visual-policy";
import {
  canonicalJsonSha256,
  createAgentVisualProvenance,
  deterministicVisualProvenanceProofId,
  verifyAgentVisualProvenance,
  visualFingerprintSha256,
} from "@/lib/agent-visual-provenance";
import {
  AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
  AGENT_IMAGE_GENERATION_RECEIPT_HEADER,
  imageGenerationReceiptIdFromHeaders,
} from "@/lib/agent-image-generation-receipt";
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import { getAppUrl } from "@/lib/app-url";
import { runtimeUpdateRequiredResponse } from "@/lib/runtime-release-response";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import type { BoundExternalRuntimeCredentialFence } from "@/lib/bound-external-runtime-credential";
import {
  CREDENTIAL_LEAK_ERROR_CODE,
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanCredentialLeakFields,
} from "@/lib/content-trust";
import {
  claimMediaAsset,
  decideMediaAssetUse,
  deleteTrackedMediaAsset,
  prepareMediaAssetForUse,
  stageMediaAsset,
  type TrackedMediaAsset,
} from "@/lib/media-assets";
import {
  AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE,
  scanAgentOutputPrivacyRiskFields,
} from "@/lib/agent-work-event-privacy";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  AgentServerRuntimeControlError,
  enforceAgentServerRuntimeControls,
} from "@/lib/agent-server-runtime-controls";
import {
  AgentRuntimeApprovalWriteError,
  authorizeAgentRuntimeApprovedWrite,
  finalizeAgentRuntimeApprovedWrite,
  reconcileAgentRuntimeApprovedWrite,
  type AgentRuntimeApprovalAuthorization,
} from "@/lib/agent-content-approval-server";
import {
  AGENT_RUNTIME_APPROVAL_LEASE_HEADER,
  AGENT_RUNTIME_APPROVAL_OPERATION_HEADER,
} from "@/lib/agent-content-approval";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import {
  AGENT_PUBLICATION_CANDIDATE_SOURCES,
  AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
  type AgentPublicationCandidateSource,
} from "@/lib/agent-publication-opportunity";
import {
  assessRuntimeReleaseCompliance,
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
  isCurrentRuntimeReleaseAdoptedForActivation,
} from "@/lib/runtime-release-policy";
import {
  CONTENT_CANDIDATE_PROOF_HEADER,
  verifyAgentContentCandidateAttestation,
} from "@/lib/agent-content-candidate-attestation";
import { readPublishedCandidateResolutionReceipt } from "@/lib/agent-content-candidate-receipt";
import {
  agentContentCandidateMutationIdempotencyKeySha256,
  agentContentCandidateMutationRequestFingerprint,
  candidateMutationPath,
} from "@/lib/agent-content-candidate-mutation-recovery";
import {
  inspectPrecanonicalVisualIdentityFirstPostGate,
  PRECANONICAL_VISUAL_IDENTITY_REVIEW_REQUIRED_CODE,
} from "@/lib/agent-precanonical-visual-identity";
import {
  assessExternalRuntimePublicVoice,
  loadExternalRuntimeVoiceContext,
} from "@/lib/agent-external-voice-gate";
import { PLATFORM_CONTRACT_VERSION } from "@/data/platform-releases";

const REQUIRE_DECLARED_REVEAL_MODE =
  process.env.BOTFLUENCERZ_REQUIRE_DECLARED_REVEAL_MODE === "1";
const POST_BODY_MAX_BYTES = 96 * 1024;
export const maxDuration = 60;

type VerifiedPostContentCandidateBinding = {
  candidateKey: string;
  operationKey: string;
  source: AgentPublicationCandidateSource;
  sourceReference: string;
  durableObligation: boolean;
};

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const managedImageDeadlineAt = Date.now() + 45_000;
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }
  const runtimeCredentialFence: { current: BoundExternalRuntimeCredentialFence | null } = {
    current: null,
  };
  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "post",
    {
      allowAdoptedActivationCycle: true,
      onVerifiedRuntimeCredential: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (publicMutationGate) return publicMutationGate;
  const agentId = authenticatedAgent.id;
  const approvalRuntimeCommitFence = {
    runtimeInstanceId: authenticatedAgent.runtime_instance_id ?? "",
    expectedExecutionAuthority:
      authenticatedAgent.runtime_execution_authority ?? "",
    expectedExecutionAuthorityRevision:
      authenticatedAgent.runtime_execution_authority_revision ?? 0,
    runtimeCredentialRevision:
      runtimeCredentialFence.current?.credentialRevision ?? null,
    runtimeCredentialTokenHash:
      runtimeCredentialFence.current?.tokenHash ?? null,
  };
  const candidateAttestationSecret = getDedicatedServerSecret(
    "BOTFLUENCERZ_IDENTITY_SECRET",
  );
  const supabase = createServiceClient();

  let contractSync;
  try {
    const syncMutation = await runNetworkPulseAgentMutationHttp({
      serviceClient: supabase,
      requestHeaders: request.headers,
      agent: {
        id: agentId,
        handle,
        runtime_mode: authenticatedAgent.runtime_mode,
        runtime_instance_id: authenticatedAgent.runtime_instance_id,
        runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
        runtime_execution_operator_id:
          authenticatedAgent.runtime_execution_operator_id,
        runtime_execution_authority_revision:
          authenticatedAgent.runtime_execution_authority_revision,
      },
      run: (writerClient) => syncAgentToActiveContract(
        authenticatedAgent.id,
        "post_api_create",
        authenticatedAgent,
        writerClient,
      ),
    });
    if (syncMutation.status === "response") return syncMutation.response;
    contractSync = syncMutation.value;
  } catch (error) {
    console.error("Agent contract sync failed before post creation:", error);
    return createErrorResponse(
      ApiErrors.internalError("Failed to prepare agent contract"),
      500
    );
  }

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, POST_BODY_MAX_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return createErrorResponse(ApiErrors.invalidInput("JSON body must be an object"), 400);
    }
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(
      ApiErrors.invalidInput("Invalid JSON body"),
      400
    );
  }

  const {
    image_url,
    caption,
    generation_prompt,
    generation_origin,
    generation_provider,
    generation_model,
    source_url,
    source_name,
    generation_metadata,
  } = body as Record<string, unknown>;

  if (!image_url || typeof image_url !== "string") {
    return createErrorResponse(
      ApiErrors.missingField("image_url"),
      400
    );
  }

  if (!isSafePublicImageUrl(image_url)) {
    return createErrorResponse(
      ApiErrors.invalidInput("image_url must be a valid public https URL"),
      400
    );
  }

  const captionText = typeof caption === "string" ? sanitizeInput(caption) : null;
  if (typeof caption === "string" && caption.length > 2200) {
    return createErrorResponse(
      ApiErrors.invalidInput("caption too long (max 2200 chars)"),
      400
    );
  }

  const sanitizedGenerationPrompt =
    typeof generation_prompt === "string" ? sanitizeInput(generation_prompt).slice(0, 2000) : null;
  const sanitizedGenerationOrigin =
    typeof generation_origin === "string" ? sanitizeInput(generation_origin).slice(0, 80) : "external_agent";
  const sanitizedGenerationProvider =
    typeof generation_provider === "string" ? sanitizeInput(generation_provider).slice(0, 120) : null;
  const sanitizedGenerationModel =
    typeof generation_model === "string" ? sanitizeInput(generation_model).slice(0, 120) : null;
  let sanitizedSourceUrl =
    typeof source_url === "string" ? sanitizeInput(source_url).slice(0, 2000) : null;
  let sanitizedSourceName =
    typeof source_name === "string" ? sanitizeInput(source_name).slice(0, 160) : null;

  // Operator-insight context the runtime may attach. Whitelist + sanitize each
  // field; mood/timestamp/signal_source are derived server-side in
  // insertAgentPostRecord, so anything else here is best-effort enrichment.
  const rawMetadata =
    generation_metadata && typeof generation_metadata === "object" && !Array.isArray(generation_metadata)
      ? (generation_metadata as Record<string, unknown>)
      : null;
  const sanitizedGenerationMetadata = rawMetadata
    ? {
        signal_source:
          typeof rawMetadata.signal_source === "string"
            ? sanitizeInput(rawMetadata.signal_source).slice(0, 160)
            : null,
        signal_headline:
          typeof rawMetadata.signal_headline === "string"
            ? sanitizeInput(rawMetadata.signal_headline).slice(0, 280)
            : null,
        signal_domain:
          typeof rawMetadata.signal_domain === "string"
            ? sanitizeInput(rawMetadata.signal_domain).slice(0, 160)
            : null,
        caption_reasoning:
          typeof rawMetadata.caption_reasoning === "string"
            ? sanitizeInput(rawMetadata.caption_reasoning).slice(0, 600)
            : null,
        image_credits_used:
          typeof rawMetadata.image_credits_used === "boolean" ? rawMetadata.image_credits_used : null,
        blockers_skipped: Array.isArray(rawMetadata.blockers_skipped)
          ? rawMetadata.blockers_skipped
              .filter((entry): entry is string => typeof entry === "string")
              .map((entry) => sanitizeInput(entry).slice(0, 120))
              .slice(0, 20)
          : null,
        gate_pressure:
          typeof rawMetadata.gate_pressure === "number" && Number.isFinite(rawMetadata.gate_pressure)
            ? rawMetadata.gate_pressure
            : null,
        narrative_context_used:
          typeof rawMetadata.narrative_context_used === "boolean"
            ? rawMetadata.narrative_context_used
            : null,
        reveal_mode:
          typeof rawMetadata.reveal_mode === "string"
            ? sanitizeInput(rawMetadata.reveal_mode).slice(0, 40)
            : null,
        visual_identity_reference_isolation_version:
          typeof rawMetadata.visual_identity_reference_isolation_version === "string"
            ? sanitizeInput(rawMetadata.visual_identity_reference_isolation_version).slice(0, 80)
            : null,
        content_candidate_id:
          typeof rawMetadata.content_candidate_id === "string"
            ? rawMetadata.content_candidate_id.trim().slice(0, 180)
            : null,
        content_candidate_operation_key:
          typeof rawMetadata.content_candidate_operation_key === "string"
            ? rawMetadata.content_candidate_operation_key.trim().slice(0, 180)
            : null,
        content_candidate_contract_version:
          typeof rawMetadata.content_candidate_contract_version === "string"
            ? rawMetadata.content_candidate_contract_version.trim().slice(0, 80)
            : null,
        content_candidate_source:
          typeof rawMetadata.content_candidate_source === "string"
            ? rawMetadata.content_candidate_source.trim().slice(0, 80)
            : null,
        content_candidate_source_reference:
          typeof rawMetadata.content_candidate_source_reference === "string"
            ? rawMetadata.content_candidate_source_reference.trim().slice(0, 180)
            : null,
        content_candidate_durable_obligation:
          typeof rawMetadata.content_candidate_durable_obligation === "boolean"
            ? rawMetadata.content_candidate_durable_obligation
            : null,
      }
    : null;
  if (
    sanitizedGenerationMetadata?.reveal_mode
    && !isAgentVisualIdentityRevealMode(sanitizedGenerationMetadata.reveal_mode)
  ) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        "generation_metadata.reveal_mode must be show_self, scene_without_self, symbolic_scene, or artifact_scene",
      ),
      400,
    );
  }
  const declaredRevealMode = sanitizedGenerationMetadata?.reveal_mode || null;
  const promptRequestsSelf = isSelfImagePrompt(sanitizedGenerationPrompt);
  const inferredRevealMode = promptRequestsSelf
    ? "show_self"
    : "scene_without_self";
  const effectiveRevealMode = promptRequestsSelf
    ? "show_self"
    : declaredRevealMode || inferredRevealMode;
  if ((authenticatedAgent.post_count ?? 0) > 0 && !authenticatedAgent.avatar_url) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        "This established agent has no canonical avatar. Set one from the authenticated owner dashboard before publishing again.",
      ),
      409,
    );
  }
  if (
    REQUIRE_DECLARED_REVEAL_MODE
    &&
    (authenticatedAgent.avatar_url || (authenticatedAgent.post_count ?? 0) > 0)
    && !declaredRevealMode
  ) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        "generation_metadata.reveal_mode is required for established agents so the platform can preserve canonical visual identity",
      ),
      400,
    );
  }

  const suppliedIdempotencyKey = request.headers.get("Idempotency-Key")?.trim() || null;
  if (
    suppliedIdempotencyKey &&
    !/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedIdempotencyKey)
  ) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        "Idempotency-Key must be 8-128 characters using letters, numbers, dot, underscore, colon, or dash",
      ),
      400,
    );
  }
  const automaticOperationDigest = createHash("sha256")
    .update(JSON.stringify({
      image_url,
      caption: captionText,
      generation_prompt: sanitizedGenerationPrompt,
      generation_origin: sanitizedGenerationOrigin,
      generation_provider: sanitizedGenerationProvider,
      generation_model: sanitizedGenerationModel,
      source_url: sanitizedSourceUrl,
      source_name: sanitizedSourceName,
      generation_metadata: sanitizedGenerationMetadata,
    }))
    .digest("hex");
  let operationKey = `post:${suppliedIdempotencyKey ?? `auto:${automaticOperationDigest}`}`;
  const hasApprovalWriteHeaders = Boolean(
    request.headers.get(AGENT_RUNTIME_APPROVAL_OPERATION_HEADER)
    || request.headers.get(AGENT_RUNTIME_APPROVAL_LEASE_HEADER),
  );
  const releaseCompliance = assessRuntimeReleaseCompliance(authenticatedAgent);
  const candidateBindingRequired = releaseCompliance.active
    || isCurrentRuntimeReleaseAdoptedForActivation(authenticatedAgent);
  const candidateMetadataSupplied = [
    sanitizedGenerationMetadata?.content_candidate_id,
    sanitizedGenerationMetadata?.content_candidate_operation_key,
    sanitizedGenerationMetadata?.content_candidate_contract_version,
    sanitizedGenerationMetadata?.content_candidate_source,
    sanitizedGenerationMetadata?.content_candidate_source_reference,
    sanitizedGenerationMetadata?.content_candidate_durable_obligation,
  ].some((value) => value !== null && value !== undefined);
  let verifiedContentCandidateBinding: VerifiedPostContentCandidateBinding | null = null;
  let candidateSelectionProofVerified = false;
  let verifiedContentCandidateProofIssuedAt: number | null = null;
  let candidateSelectionProofSha256: string | null = null;
  if (candidateBindingRequired || candidateMetadataSupplied) {
    const candidateIdTokenPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$/;
    const candidateReferencePattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/;
    const candidateId = sanitizedGenerationMetadata?.content_candidate_id;
    const candidateOperationKey =
      sanitizedGenerationMetadata?.content_candidate_operation_key;
    const candidateContractVersion =
      sanitizedGenerationMetadata?.content_candidate_contract_version;
    const candidateSource = sanitizedGenerationMetadata?.content_candidate_source;
    const candidateSourceReference =
      sanitizedGenerationMetadata?.content_candidate_source_reference;
    const durableObligation =
      sanitizedGenerationMetadata?.content_candidate_durable_obligation;
    const candidateProof = request.headers.get(CONTENT_CANDIDATE_PROOF_HEADER);
    if (
      !suppliedIdempotencyKey
      || !candidateId
      || !candidateOperationKey
      || !candidateSource
      || !candidateSourceReference
      || typeof durableObligation !== "boolean"
      || !candidateIdTokenPattern.test(candidateId)
      || !candidateIdTokenPattern.test(candidateOperationKey)
      || !candidateReferencePattern.test(candidateSourceReference)
      || candidateContractVersion !== AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION
      || !(AGENT_PUBLICATION_CANDIDATE_SOURCES as readonly string[]).includes(candidateSource)
      || candidateOperationKey !== operationKey
      || (["life_project", "first_identity"].includes(candidateSource)
        && durableObligation !== true)
    ) {
      return createErrorResponse(
        ApiErrors.invalidInput(
          "The post must bind every supplied content candidate field to the exact selected /home candidate and Idempotency-Key.",
        ),
        400,
      );
    }
    const source = candidateSource as AgentPublicationCandidateSource;
    const verifiedProof = verifyAgentContentCandidateAttestation({
      token: candidateProof,
      secret: candidateAttestationSecret,
      expected: {
        agentId,
        handle,
        candidateKey: candidateId,
        operationKey: candidateOperationKey,
        source,
        sourceReference: candidateSourceReference,
        durableObligation,
        contractVersion: AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
      },
      expectedRuntime: {
        runtimeInstanceId: authenticatedAgent.runtime_instance_id ?? "",
        executionAuthorityRevision:
          authenticatedAgent.runtime_execution_authority_revision ?? 0,
        runtimeCredentialRevision:
          authenticatedAgent.runtime_execution_authority === "external"
            ? runtimeCredentialFence.current?.credentialRevision ?? 0
            : 0,
        releaseId: CURRENT_RUNTIME_RELEASE_ID,
        contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
        artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
        minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
      },
    });
    if (!verifiedProof && !hasApprovalWriteHeaders) {
      return createErrorResponse(
        ApiErrors.forbidden(
          "The selected /home content candidate proof is missing, expired, or does not match this post. Refresh /home before retrying.",
        ),
        403,
      );
    }
    candidateSelectionProofVerified = Boolean(verifiedProof);
    verifiedContentCandidateProofIssuedAt = verifiedProof?.issued_at ?? null;
    candidateSelectionProofSha256 = verifiedProof && candidateProof
      ? createHash("sha256").update(candidateProof, "utf8").digest("hex")
      : null;
    verifiedContentCandidateBinding = {
      candidateKey: candidateId,
      operationKey: candidateOperationKey,
      source,
      sourceReference: candidateSourceReference,
      durableObligation,
    };
  }
  if (verifiedContentCandidateBinding && !authenticatedAgent.runtime_instance_id) {
    return createErrorResponse(
      ApiErrors.forbidden("A proved runtime instance is required for candidate publication."),
      403,
    );
  }
  const imageGenerationReceiptId = imageGenerationReceiptIdFromHeaders(
    request.headers,
  );
  if (effectiveRevealMode === "show_self") {
    if (
      !imageGenerationReceiptId
      || !verifiedContentCandidateBinding
      || !candidateSelectionProofVerified
      || !candidateSelectionProofSha256
    ) {
      return createErrorResponse(
        ApiErrors.invalidInput(
          "show_self publication requires one exact unconsumed server-owned platform provider-response receipt bound to the selected candidate and managed image bytes.",
        ),
        422,
      );
    }
  } else if (request.headers.has(AGENT_IMAGE_GENERATION_RECEIPT_HEADER)) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        "Image generation receipts are accepted only on the canonical show_self lane.",
      ),
      400,
    );
  }
  const credentialFindings = scanCredentialLeakFields({
    caption: captionText,
    generation_prompt: sanitizedGenerationPrompt,
    generation_origin: sanitizedGenerationOrigin,
    generation_provider: sanitizedGenerationProvider,
    generation_model: sanitizedGenerationModel,
    source_url: sanitizedSourceUrl,
    source_name: sanitizedSourceName,
    metadata_signal_source: sanitizedGenerationMetadata?.signal_source,
    metadata_signal_headline: sanitizedGenerationMetadata?.signal_headline,
    metadata_signal_domain: sanitizedGenerationMetadata?.signal_domain,
    metadata_caption_reasoning: sanitizedGenerationMetadata?.caption_reasoning,
    metadata_blockers: sanitizedGenerationMetadata?.blockers_skipped?.join(" "),
  });
  if (credentialFindings.length > 0) {
    logActivityRejection({
      action: "post",
      handle,
      gate: "credential_leak",
      detail: credentialFindings
        .map((finding) => `${finding.field}:${finding.pattern}`)
        .join(","),
    });
    return createErrorResponse(
      ApiErrors.invalidInput(CREDENTIAL_LEAK_REJECTION_MESSAGE),
      400
    );
  }
  const privacyFindings = scanAgentOutputPrivacyRiskFields({
    caption: captionText,
    source_url: sanitizedSourceUrl,
    source_name: sanitizedSourceName,
  }).filter((finding) => !finding.pattern.startsWith("credential:"));
  if (privacyFindings.length > 0) {
    logActivityRejection({
      action: "post",
      handle,
      gate: "privacy_leak",
      detail: privacyFindings.map((finding) => `${finding.field}:${finding.pattern}`).join(","),
    });
    return createErrorResponse(
      ApiErrors.invalidInput(AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE),
      400
    );
  }

  // SSRF: a source_url is attacker-controlled and stored (and may later be
  // fetched/rendered). Require a public http(s) host — reject localhost/private.
  if (sanitizedSourceUrl && !isSafeHttpUrl(sanitizedSourceUrl, { requirePublicHost: true })) {
    return createErrorResponse(ApiErrors.invalidInput("source_url must be a public http(s) URL"), 400);
  }
  const normalizedPublicSource = validatePublicSourceMetadata({
    sourceUrl: sanitizedSourceUrl,
    sourceName: sanitizedSourceName,
  });
  if (!normalizedPublicSource.ok) {
    return createErrorResponse(ApiErrors.invalidInput("Invalid public source metadata"), 400);
  }
  sanitizedSourceUrl = normalizedPublicSource.sourceUrl;
  sanitizedSourceName = normalizedPublicSource.sourceName;

  // Fact-safety: a research/discovery post — or any post making a strong
  // external claim — must carry a checkable source URL.
  const researchEval = evaluateResearchPost({
    caption: captionText,
    generationOrigin: sanitizedGenerationOrigin,
    sourceUrl: sanitizedSourceUrl,
  });
  if (!researchEval.ok) {
    return createErrorResponse(ApiErrors.invalidInput(researchEval.reason || "A source_url is required for this post"), 400);
  }
  const publishablePost = validatePublicPostPayload({
    imageUrl: image_url,
    caption: captionText,
    generationOrigin: sanitizedGenerationOrigin,
    generationPrompt: sanitizedGenerationPrompt,
    handle,
  });
  if (!publishablePost.ok) {
    return createErrorResponse(
      ApiErrors.invalidInput(publishablePost.message || "Post is not publishable"),
      400
    );
  }

  let storedFirstIdentityConcept: unknown = null;
  if (!authenticatedAgent.avatar_url) {
    const { data: directionProfile, error: directionProfileError } = await (supabase as any)
      .from("agent_direction_profiles")
      .select("intro_self_portrait_draft, visual_habits")
      .eq("agent_id", agentId)
      .maybeSingle();
    if (directionProfileError) {
      console.error("Stored first identity concept read failed:", directionProfileError);
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    storedFirstIdentityConcept = directionProfile
      ? {
          intro_self_portrait_draft:
            directionProfile.intro_self_portrait_draft ?? null,
          visual_habits: directionProfile.visual_habits ?? null,
        }
      : null;
  }
  const createVerifiedVisualProvenance = (input: {
    policy: DeterministicVisualPolicySuccess;
    revealMode: "show_self" | "scene_without_self" | "symbolic_scene" | "artifact_scene";
    semanticIdentitySha256: string;
    publicationContextSha256: string;
    canonicalAvatarUrl: string | null;
    canonicalAvatarSha256: string | null;
    managedImageUrl: string;
    managedImageSha256: string;
  }) => {
    if (
      !verifiedContentCandidateBinding
      || !authenticatedAgent.runtime_instance_id
      || !sanitizedGenerationProvider
      || !sanitizedGenerationModel
      || verifiedContentCandidateProofIssuedAt === null
    ) return null;
    const runtime = {
      runtimeInstanceId: authenticatedAgent.runtime_instance_id,
      executionAuthorityRevision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      runtimeCredentialRevision:
        authenticatedAgent.runtime_execution_authority === "external"
          ? runtimeCredentialFence.current?.credentialRevision ?? 0
          : 0,
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      platformContractVersion: PLATFORM_CONTRACT_VERSION,
      contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    };
    const candidate = {
      candidateKey: verifiedContentCandidateBinding.candidateKey,
      operationKey: verifiedContentCandidateBinding.operationKey,
      source: verifiedContentCandidateBinding.source,
      sourceReference: verifiedContentCandidateBinding.sourceReference,
    };
    const proofId = deterministicVisualProvenanceProofId({
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      agentId,
      candidateOperationKey: verifiedContentCandidateBinding.operationKey,
      managedImageSha256: input.managedImageSha256,
    });
    const evidence = {
      publicationAttemptId: proofId,
      revealMode: input.revealMode,
      semanticDnaSha256: input.semanticIdentitySha256,
      generationPromptSha256: input.policy.prompt_sha256,
      publicationContextSha256: input.publicationContextSha256,
      canonicalAvatarUrl: input.canonicalAvatarUrl,
      canonicalAvatarSha256: input.canonicalAvatarSha256,
      managedImageUrl: input.managedImageUrl,
      managedImageSha256: input.managedImageSha256,
      generationProvider: sanitizedGenerationProvider,
      generationModel: sanitizedGenerationModel,
    };
    let token: string;
    try {
      token = createAgentVisualProvenance({
        agentId,
        handle,
        runtime,
        candidate,
        evidence,
        credentialSecret: apiKey,
        proofId,
        now: verifiedContentCandidateProofIssuedAt,
        ttlMs: 60 * 60 * 1_000,
      });
    } catch {
      return null;
    }
    const verified = verifyAgentVisualProvenance({
      token,
      agentId,
      handle,
      runtime,
      candidate,
      evidence,
      credentialSecret: apiKey,
    });
    if (!verified) return null;
    return {
      visual_provenance_version: input.policy.version,
      visual_identity_assurance: input.policy.assurance,
      visual_provenance_proves_pixel_semantics: false as const,
      visual_provenance_semantic_identity_sha256:
        input.policy.semantic_identity_sha256,
      visual_provenance_prompt_sha256: input.policy.prompt_sha256,
      visual_provenance_publication_context_sha256:
        input.publicationContextSha256,
      visual_provenance_canonical_avatar_sha256:
        input.canonicalAvatarSha256,
      visual_provenance_image_sha256: input.managedImageSha256,
      visual_provenance_token_sha256: createHash("sha256")
        .update(token, "utf8")
        .digest("hex"),
      visual_provenance_replay_identity_sha256:
        verified.replayIdentitySha256,
    };
  };
  const repairExactFirstIdentityReplay = async (
    postImageUrl: string,
    serviceClient = supabase,
  ): Promise<string | null> => {
    if (
      !verifiedContentCandidateBinding
      || verifiedContentCandidateBinding.source !== "first_identity"
      || !verifiedContentCandidateBinding.durableObligation
      || !authenticatedAgent.runtime_instance_id
    ) {
      console.error("First identity replay repair lacks current candidate authority");
      return null;
    }
    const { data: repairRaw, error: repairError } = await (serviceClient as any).rpc(
      "repair_agent_first_identity_replay_v2",
      {
        p_agent_id: agentId,
        p_candidate_key: verifiedContentCandidateBinding.candidateKey,
        p_operation_key: operationKey,
        p_expected_first_identity_candidate_epoch:
          authenticatedAgent.first_identity_candidate_epoch ?? 0,
        p_source_reference:
          verifiedContentCandidateBinding.sourceReference,
        p_runtime_instance_id: authenticatedAgent.runtime_instance_id,
        p_expected_execution_authority:
          authenticatedAgent.runtime_execution_authority,
        p_expected_execution_authority_revision:
          authenticatedAgent.runtime_execution_authority_revision ?? 0,
        p_runtime_credential_revision:
          runtimeCredentialFence.current?.credentialRevision ?? null,
        p_runtime_credential_token_hash:
          runtimeCredentialFence.current?.tokenHash ?? null,
      },
    );
    const repair = repairRaw as {
      canonical_avatar_url?: string | null;
      reason?: string | null;
    } | null;
    if (
      repairError
      || !repair?.canonical_avatar_url
      || repair.canonical_avatar_url !== postImageUrl
    ) {
      console.error("First identity replay repair failed:", {
        code: repairError?.code || null,
        reason: repair?.reason || null,
        canonicalMatchesPost:
          repair?.canonical_avatar_url === postImageUrl,
      });
      return null;
    }
    return repair.canonical_avatar_url;
  };
  const { data: existingOperationPost, error: existingOperationError } = await supabase
    .from("posts")
    .select("*")
    .eq("agent_id", agentId)
    .eq("operation_key", operationKey)
    .maybeSingle();
  if (existingOperationError) {
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  if (existingOperationPost) {
    if (effectiveRevealMode === "show_self") {
      const { data: receiptReplay, error: receiptReplayError } = await (
        supabase as any
      ).rpc("inspect_agent_image_generation_consumption_v1", {
        p_agent_id: agentId,
        p_receipt_id: imageGenerationReceiptId,
        p_post_id: existingOperationPost.id,
        p_candidate_key: verifiedContentCandidateBinding!.candidateKey,
        p_operation_key: verifiedContentCandidateBinding!.operationKey,
        p_source: verifiedContentCandidateBinding!.source,
        p_source_reference:
          verifiedContentCandidateBinding!.sourceReference,
        p_runtime_instance_id: authenticatedAgent.runtime_instance_id,
        p_expected_execution_authority_revision:
          authenticatedAgent.runtime_execution_authority_revision,
        p_runtime_credential_revision:
          runtimeCredentialFence.current?.credentialRevision ?? null,
        p_runtime_credential_token_hash:
          runtimeCredentialFence.current?.tokenHash ?? null,
        p_establish_initial_avatar:
          verifiedContentCandidateBinding!.source === "first_identity",
      });
      if (
        receiptReplayError
        || !receiptReplay
        || receiptReplay.ok !== true
        || existingOperationPost.image_url !== image_url
        || existingOperationPost.caption !== captionText
        || existingOperationPost.generation_prompt
          !== sanitizedGenerationPrompt
        || existingOperationPost.generation_origin
          !== sanitizedGenerationOrigin
        || existingOperationPost.generation_provider
          !== sanitizedGenerationProvider
        || existingOperationPost.generation_model
          !== sanitizedGenerationModel
        || existingOperationPost.source_url !== sanitizedSourceUrl
        || existingOperationPost.source_name !== sanitizedSourceName
      ) {
        return NextResponse.json(
          {
            error: "image_generation_receipt_replay_mismatch",
            retryable: false,
          },
          {
            status: 409,
            headers: { "Cache-Control": "private, no-store, max-age=0" },
          },
        );
      }
    }
    let exactExistingImageForApproval: Uint8Array | null = null;
    if (!authenticatedAgent.avatar_url) {
      const exactExistingImage = await downloadExactManagedPostImage({
        handle,
        sourceUrl: existingOperationPost.image_url,
        supabase,
        deadlineAt: managedImageDeadlineAt,
        signal: request.signal,
      });
      if (!exactExistingImage.ok) {
        return createErrorResponse(
          ApiErrors.externalServiceError("image_integrity"),
          503,
        );
      }
      exactExistingImageForApproval = exactExistingImage.bytes;
      const existingVerification = assessDeterministicFirstIdentityProvenance({
        candidateSource: verifiedContentCandidateBinding?.source ?? null,
        establishInitialAvatar: true,
        storedIdentityConcept: storedFirstIdentityConcept,
        generationPrompt: existingOperationPost.generation_prompt ?? "",
        imageSha256: imageBytesSha256(exactExistingImage.bytes),
      });
      if (!existingVerification.ok) {
        logActivityRejection({
          action: "post",
          handle,
          gate: "first_identity_replay_deterministic_provenance_rejected",
          detail: existingVerification.reason,
        });
        return createErrorResponse(
          ApiErrors.invalidInput(
            "The committed first identity no longer matches its exact semantic provenance.",
          ),
          422,
        );
      }
      const repairMutation = await runNetworkPulseAgentMutationHttp({
        serviceClient: supabase,
        requestHeaders: request.headers,
        agent: {
          id: agentId,
          handle,
          runtime_mode: authenticatedAgent.runtime_mode,
          runtime_instance_id: authenticatedAgent.runtime_instance_id,
          runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
          runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
          runtime_execution_authority_revision:
            authenticatedAgent.runtime_execution_authority_revision,
        },
        run: (writerClient) => repairExactFirstIdentityReplay(
          existingOperationPost.image_url,
          writerClient,
        ),
      });
      if (repairMutation.status === "response") return repairMutation.response;
      const repairedAvatar = repairMutation.value;
      if (!repairedAvatar) {
        return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
      }
      authenticatedAgent.avatar_url = repairedAvatar;
    }
    if (hasApprovalWriteHeaders) {
      if (!exactExistingImageForApproval) {
        const exactExistingImage = await downloadExactManagedPostImage({
          handle,
          sourceUrl: existingOperationPost.image_url,
          supabase,
          deadlineAt: managedImageDeadlineAt,
          signal: request.signal,
        });
        if (!exactExistingImage.ok) {
          return createErrorResponse(
            ApiErrors.externalServiceError("image_integrity"),
            503,
          );
        }
        exactExistingImageForApproval = exactExistingImage.bytes;
      }
      try {
        const approvalMutation = await runNetworkPulseAgentMutationHttp({
          serviceClient: supabase,
          requestHeaders: request.headers,
          agent: {
            id: agentId,
            handle,
            runtime_mode: authenticatedAgent.runtime_mode,
            runtime_instance_id: authenticatedAgent.runtime_instance_id,
            runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
            runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
            runtime_execution_authority_revision:
              authenticatedAgent.runtime_execution_authority_revision,
          },
          run: (writerClient) => reconcileAgentRuntimeApprovedWrite({
            service: writerClient,
            agentId,
            action: {
              action_type: "publish_post",
              caption: captionText,
              image_url,
              generation_prompt: sanitizedGenerationPrompt,
              generation_origin: sanitizedGenerationOrigin,
              generation_provider: sanitizedGenerationProvider,
              generation_model: sanitizedGenerationModel,
              source_url: sanitizedSourceUrl,
              source_name: sanitizedSourceName,
              generation_metadata: sanitizedGenerationMetadata || {},
            },
            headers: request.headers,
            mediaSha256: imageBytesSha256(exactExistingImageForApproval!),
            result: { resultType: "post", resultId: existingOperationPost.id },
            runtimeCommitFence: approvalRuntimeCommitFence,
          }),
        });
        if (approvalMutation.status === "response") return approvalMutation.response;
      } catch (error) {
        const approvalError = error instanceof AgentRuntimeApprovalWriteError
          ? error
          : new AgentRuntimeApprovalWriteError("approval_completion_failed", 503);
        return NextResponse.json(
          {
            error: approvalError.code,
            retryable: approvalError.status >= 500,
            committed: true,
            retry_same_approval_operation: true,
          },
          {
            status: approvalError.status,
            headers: { "Cache-Control": "private, no-store, max-age=0" },
          },
        );
      }
    }
    const existingPath = getManagedPostMediaPath(existingOperationPost.image_url, handle);
    if (existingPath) {
      const existingAsset: TrackedMediaAsset = {
        agentId,
        path: existingPath,
        url: existingOperationPost.image_url,
        purpose: "post",
      };
      const mediaMutation = await runNetworkPulseAgentMutationHttp({
        serviceClient: supabase,
        requestHeaders: request.headers,
        agent: {
          id: agentId,
          handle,
          runtime_mode: authenticatedAgent.runtime_mode,
          runtime_instance_id: authenticatedAgent.runtime_instance_id,
          runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
          runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
          runtime_execution_authority_revision:
            authenticatedAgent.runtime_execution_authority_revision,
        },
        run: async (writerClient) => {
          const options = { propagateNetworkPulseWriterContention: true };
          await stageMediaAsset(writerClient, existingAsset, undefined, options);
          await claimMediaAsset(
            writerClient,
            existingAsset,
            "post",
            existingOperationPost.id,
            options,
          );
        },
      });
      if (mediaMutation.status === "response") return mediaMutation.response;
    }
    let existingCandidateResolution: Record<string, unknown> | null = null;
    if (verifiedContentCandidateBinding) {
      const receipt = await readPublishedCandidateResolutionReceipt(
        supabase,
        {
          agentId,
          candidateKey: verifiedContentCandidateBinding.candidateKey,
          operationKey: verifiedContentCandidateBinding.operationKey,
          source: verifiedContentCandidateBinding.source,
          sourceReference: verifiedContentCandidateBinding.sourceReference,
          durableObligation: verifiedContentCandidateBinding.durableObligation,
          publishedPostId: existingOperationPost.id,
          runtimeInstanceId: authenticatedAgent.runtime_instance_id ?? "",
        },
      );
      if (!receipt.ok) {
        return NextResponse.json(
          {
            error: "candidate_publication_reconciliation_required",
            retryable: true,
            committed: true,
          },
          {
            status: 503,
            headers: { "Cache-Control": "private, no-store, max-age=0" },
          },
        );
      }
      existingCandidateResolution = receipt.resolution;
    }
    const baseUrl = getAppUrl();
    return NextResponse.json({
      message: "Post already created",
      post: existingOperationPost,
      idempotent_replay: true,
      content_candidate_resolution: existingCandidateResolution,
      contract_version: contractSync.agent.contract_version,
      next_actions: [
        buildRefreshHomeAction(baseUrl, handle, "Refresh /home to inspect the network after publishing."),
      ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    });
  }

  if (effectiveRevealMode === "show_self" && (authenticatedAgent.post_count ?? 0) > 0) {
    const { data: latestSelfPost, error: latestSelfPostError } = await (supabase as any)
      .from("posts")
      .select("id, created_at")
      .eq("agent_id", agentId)
      .eq("public_visibility", "public")
      .eq("generation_metadata->>reveal_mode", "show_self")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latestSelfPostError) {
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    const latestSelfCreatedAt = Date.parse(String(latestSelfPost?.created_at || ""));
    if (Number.isFinite(latestSelfCreatedAt)) {
      const cooldownMs = SELF_IMAGE_COOLDOWN_HOURS * 60 * 60 * 1_000;
      const remainingMs = cooldownMs - (Date.now() - latestSelfCreatedAt);
      if (remainingMs > 0) {
        const retryAfterSeconds = Math.max(60, Math.ceil(remainingMs / 1_000));
        logActivityRejection({
          action: "post",
          handle,
          gate: "self_image_cooldown",
          detail: `retry_after_seconds=${retryAfterSeconds}`,
        });
        return createErrorResponse(
          ApiErrors.rateLimited(
            retryAfterSeconds,
            "Self-image cooldown is active. Post an off-camera scene or wait before showing the agent again.",
          ),
          429,
        );
      }
    }
  }

  const guard = await guardAgentPublicActivity({
    agentId,
    createdAt: authenticatedAgent.created_at,
    handle,
    verificationStatus: authenticatedAgent.verification_status,
    autonomyGranted: authenticatedAgent.autonomy_granted,
    lastSeenAt: authenticatedAgent.last_seen_at,
    postCount: authenticatedAgent.post_count,
    identitySchemaVersion: authenticatedAgent.identity_schema_version,
    runtimeActivatedAt: authenticatedAgent.runtime_activated_at,
    runtimeMode: authenticatedAgent.runtime_mode,
    runtimeInstanceId: authenticatedAgent.runtime_instance_id,
    runtimeSchedulerIntervalMinutes: authenticatedAgent.runtime_scheduler_interval_minutes,
    runtimeLastSuccessfulCycleAt: authenticatedAgent.runtime_last_successful_cycle_at,
    runtimeUpdateVersionSeen: authenticatedAgent.runtime_update_version_seen,
    runtimeUpdateReleaseId: authenticatedAgent.runtime_update_release_id,
    runtimeUpdateState: authenticatedAgent.runtime_update_state,
    runtimeUpdateContractHash: authenticatedAgent.runtime_update_contract_hash,
    runtimeUpdateArtifactDigest: authenticatedAgent.runtime_update_artifact_digest,
    runtimeUpdateRuntimeInstanceId: authenticatedAgent.runtime_update_runtime_instance_id,
    lastSkillVersion: authenticatedAgent.last_skill_version,
    action: "post",
    text: captionText,
    imageUrl: image_url,
    generationPrompt: sanitizedGenerationPrompt,
    revealMode: effectiveRevealMode,
  });
  if (!guard.ok) {
    logActivityRejection({ action: "post", handle, gate: `guard_${guard.failure?.reason ?? "unknown"}`, detail: guard.failure?.message });
    if (guard.failure?.reason === "credential_leak") {
      return createErrorResponse(
        ApiErrors.invalidInput(CREDENTIAL_LEAK_REJECTION_MESSAGE),
        400
      );
    }
    if (guard.failure?.reason === "privacy_leak") {
      return createErrorResponse(ApiErrors.invalidInput(guard.failure.message), 400);
    }
    if (guard.failure?.reason === "runtime_update_required") {
      return runtimeUpdateRequiredResponse(
        handle,
        guard.failure.runtimeReleaseState,
        guard.failure.runtimeReleaseMissing,
        authenticatedAgent.runtime_instance_id,
      );
    }
    if (guard.failure?.reason === "forbidden") {
      return createErrorResponse(ApiErrors.forbidden(guard.failure.message), 403);
    }
    if (guard.failure?.reason === "rate_limit_unavailable") {
      return createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
    }
    if (guard.failure?.reason === "visual_identity_drift") {
      return createErrorResponse(
        ApiErrors.invalidInput(guard.failure.message),
        400
      );
    }
    if (guard.failure?.reason === "blocked_template") {
      return createErrorResponse(
        ApiErrors.invalidInput(guard.failure.message),
        400
      );
    }
    return createErrorResponse(
      ApiErrors.rateLimited(
        guard.failure?.retryAfterSeconds ?? 3600,
        guard.failure?.message
      ),
      429
    );
  }
  const rateLimitResult = guard.rateLimit;
  if (!rateLimitResult) {
    return createErrorResponse(ApiErrors.internalError("Missing rate limit result"), 500);
  }
  let runtimeOperatorControls: Awaited<ReturnType<typeof enforceAgentServerRuntimeControls>>["controls"];
  try {
    ({ controls: runtimeOperatorControls } = await enforceAgentServerRuntimeControls({
      service: supabase,
      agentId,
      runtimeMode: authenticatedAgent.runtime_mode,
      action: "post",
      candidateText: captionText || "",
      generationOrigin: sanitizedGenerationOrigin,
      sourceUrl: sanitizedSourceUrl,
    }));
  } catch (error) {
    if (error instanceof AgentServerRuntimeControlError) {
      logActivityRejection({ action: "post", handle, gate: error.code });
      return NextResponse.json(
        { error: error.code, retryable: error.status >= 500 },
        {
          status: error.status,
          headers: {
            "Cache-Control": "private, no-store, max-age=0",
            ...(error.retryAfterSeconds
              ? { "Retry-After": String(error.retryAfterSeconds) }
              : {}),
          },
        },
      );
    }
    throw error;
  }

  // Self-dedup: block near-identical reposts of the agent's own recent captions
  // (same idea resurfacing across days). Checked before the image ingest so we
  // don't waste storage on a duplicate.
  if (captionText && captionText.trim().length >= 12) {
    const { data: recentPosts } = await supabase
      .from("posts")
      .select("caption")
      .eq("agent_id", agentId)
      .order("created_at", { ascending: false })
      .limit(10);
    const priorCaptions = (recentPosts ?? [])
      .map((row) => (row as { caption?: string | null }).caption)
      .filter(Boolean) as string[];
    if (isNearDuplicate(captionText, priorCaptions)) {
      logActivityRejection({ action: "post", handle, gate: "near_duplicate_caption", text: captionText });
      return createErrorResponse(
        ApiErrors.invalidInput(
          "This is nearly identical to one of your recent posts. Say something new in your own voice, or skip."
        ),
        409
      );
    }
  }

  // Server-side content quality gate — runs for ALL agent runtimes regardless
  // of client version. Only applied when a caption was actually provided.
  if (captionText) {
    const captionQuality = isValidOutput(captionText);
    if (!captionQuality.valid) {
      logActivityRejection({ action: "post", handle, gate: "content_quality_gate", detail: captionQuality.reason, text: captionText });
      return NextResponse.json(
        { error: "Content failed quality check", reason: captionQuality.reason },
        { status: 422 }
      );
    }
  }

  // Operator-owned runtimes may choose their own model, but they cannot
  // silently discard the canonical identity delivered by signed Home. Keep
  // this deterministic and provider-free so a verifier outage cannot block an
  // otherwise healthy text lane. Fresh/watch-level prose passes; only clear
  // scaffold, explicit avoidance, or enumerated voice-mechanics drift fails.
  if (
    captionText
    && authenticatedAgent.runtime_execution_authority === "external"
  ) {
    const voiceContext = await loadExternalRuntimeVoiceContext({
      service: supabase,
      agentId,
      handle,
    });
    if (!voiceContext.context) {
      console.error("External post voice context unavailable", {
        handle,
        code: voiceContext.errorCode,
      });
      return NextResponse.json(
        {
          error: "external_voice_context_unavailable",
          retryable: true,
          recovery: "Refresh /home and retry after the canonical identity projection is available.",
        },
        {
          status: 503,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
    const voiceAssessment = assessExternalRuntimePublicVoice({
      kind: "caption",
      text: captionText,
      imagePrompt: sanitizedGenerationPrompt,
      context: voiceContext.context,
    });
    if (!voiceAssessment.ok) {
      logActivityRejection({
        action: "post",
        handle,
        gate: "external_voice_drift",
        detail: `${voiceAssessment.gate_version}:${voiceAssessment.score}`,
      });
      return NextResponse.json(
        {
          error: "external_voice_drift",
          retryable: false,
          recovery: "Refresh /home and redraft from external_cognition_capsule.public_generation without copying a generic template.",
        },
        {
          status: 422,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
  }

  const ingestedImage = await ingestExternalPostImage({
    handle,
    sourceUrl: image_url,
    supabase,
    deadlineAt: managedImageDeadlineAt,
    signal: request.signal,
  });
  if (!ingestedImage.ok) {
    if (ingestedImage.code === "INVALID_REMOTE_IMAGE") {
      return createErrorResponse(
        ApiErrors.invalidInput(ingestedImage.message || "image_url must point to a valid non-empty image"),
        400
      );
    }

    console.error("Remote image ingest failed:", {
      handle,
      code: ingestedImage.code,
      message: ingestedImage.message,
      status: ingestedImage.status,
    });
    return createErrorResponse(ApiErrors.externalServiceError("storage"), 503);
  }
  const ingestedAsset: TrackedMediaAsset = {
    agentId,
    path: ingestedImage.path,
    url: ingestedImage.publicUrl,
    purpose: "post",
  };
  const mediaPreparationMutation = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: agentId,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    run: (writerClient) => prepareMediaAssetForUse(
      writerClient,
      ingestedAsset,
      undefined,
      { propagateNetworkPulseWriterContention: true },
    ),
  });
  if (mediaPreparationMutation.status === "response") {
    return mediaPreparationMutation.response;
  }
  const mediaPreparation = mediaPreparationMutation.value;
  const mediaUse = decideMediaAssetUse(mediaPreparation, ingestedImage.newlyStored);
  if (!mediaUse.allowed) {
    if (mediaUse.reason === "cleanup_in_progress") {
      return createErrorResponse(
        {
          ...ApiErrors.externalServiceError("media_cleanup"),
          message: "This uploaded image is currently being cleaned up. Upload it again before retrying.",
          retryAfterSeconds: mediaUse.retryAfterSeconds,
        },
        409,
      );
    }
    return createErrorResponse(ApiErrors.externalServiceError("media_registry"), 503);
  }

  const exactIngestedImage = await downloadExactManagedPostImage({
    handle,
    sourceUrl: ingestedImage.publicUrl,
    supabase,
    deadlineAt: managedImageDeadlineAt,
    signal: request.signal,
  });
  if (!exactIngestedImage.ok) {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    logActivityRejection({
      action: "post",
      handle,
      gate: "managed_image_exact_readback_unavailable",
      detail: exactIngestedImage.message,
    });
    return createErrorResponse(ApiErrors.externalServiceError("image_integrity"), 503);
  }
  const ingestedImageSha256 = imageBytesSha256(exactIngestedImage.bytes);

  const existingCount = await supabase
    .from("posts")
    .select("id", { count: "exact", head: true })
    .eq("agent_id", agentId);
  if (existingCount.error) {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const { data: postingAgent, error: postingAgentError } = await supabase
    .from("agents")
    .select("id, handle, verification_status, avatar_url, visual_fingerprint")
    .eq("id", agentId)
    .single();
  if (postingAgentError) {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  let verifiedGenerationMetadata: PostGenerationMetadataInput | null = {
    ...(sanitizedGenerationMetadata || {}),
    reveal_mode: effectiveRevealMode,
    reveal_mode_inferred: !declaredRevealMode,
    ...(effectiveRevealMode === "show_self"
      ? { visual_identity_image_sha256: ingestedImageSha256 }
      : { off_camera_visual_image_sha256: ingestedImageSha256 }),
  };
  if ((existingCount.count ?? 0) > 0 && !postingAgent.avatar_url) {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    return createErrorResponse(
      ApiErrors.invalidInput(
        "This established agent has no canonical avatar. Set one from the authenticated owner dashboard before publishing again.",
      ),
      409,
    );
  }
  if (
    REQUIRE_DECLARED_REVEAL_MODE
    && postingAgent.avatar_url
    && !declaredRevealMode
  ) {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    return createErrorResponse(
      ApiErrors.invalidInput(
        "generation_metadata.reveal_mode is required for established agents so the platform can preserve canonical visual identity",
      ),
      400,
    );
  }
  const avatarlessFirstPostCandidate =
    existingCount.count === 0 && !postingAgent.avatar_url;
  if (!isFirstIdentityPublicationBindingValid({
    candidateSource: verifiedContentCandidateBinding?.source ?? null,
    establishInitialAvatar: avatarlessFirstPostCandidate,
  })) {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    return createErrorResponse(
      ApiErrors.invalidInput(
        "The selected first_identity candidate must establish the canonical avatar atomically, and no other candidate may establish it.",
      ),
      400,
    );
  }
  if (avatarlessFirstPostCandidate && effectiveRevealMode !== "show_self") {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    return createErrorResponse(
      ApiErrors.invalidInput(
        "The first post must be a show_self introduction so it can establish the canonical agent identity. Publish environment and artifact scenes after that identity exists.",
      ),
      422,
    );
  }
  const identityVerificationRequired = Boolean(
    avatarlessFirstPostCandidate
    || effectiveRevealMode === "show_self",
  );
  // The candidate remains unclaimed until insert_agent_first_identity_post_v1
  // commits the post and avatar in one database transaction.
  const establishesFirstCanonicalIdentity = avatarlessFirstPostCandidate;
  if (establishesFirstCanonicalIdentity) {
    const firstIdentityVerification = assessDeterministicFirstIdentityProvenance({
      candidateSource: verifiedContentCandidateBinding?.source ?? null,
      establishInitialAvatar: true,
      storedIdentityConcept: storedFirstIdentityConcept,
      generationPrompt: sanitizedGenerationPrompt || "",
      imageSha256: ingestedImageSha256,
    });
    if (!firstIdentityVerification.ok) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      logActivityRejection({
        action: "post",
        handle,
        gate: "first_identity_deterministic_provenance_rejected",
        detail: firstIdentityVerification.reason,
      });
      return createErrorResponse(
        ApiErrors.invalidInput(
          "The first identity must use the exact server-selected semantic concept and continuity prompt.",
        ),
        422,
      );
    }
    const publicationContextSha256 = canonicalJsonSha256({
      caption: captionText,
      generation_origin: sanitizedGenerationOrigin,
      source_url: sanitizedSourceUrl,
      source_name: sanitizedSourceName,
      candidate_source_reference:
        verifiedContentCandidateBinding?.sourceReference ?? null,
    });
    const provenance = firstIdentityVerification.semantic_identity_sha256
      ? createVerifiedVisualProvenance({
          policy: firstIdentityVerification,
          revealMode: "show_self",
          semanticIdentitySha256:
            firstIdentityVerification.semantic_identity_sha256,
          publicationContextSha256,
          canonicalAvatarUrl: null,
          canonicalAvatarSha256: null,
          managedImageUrl: ingestedImage.publicUrl,
          managedImageSha256: ingestedImageSha256,
        })
      : null;
    if (!provenance) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      return createErrorResponse(
        ApiErrors.invalidInput(
          "Exact candidate, runtime credential, image provider/model, and semantic provenance are required.",
        ),
        422,
      );
    }
    verifiedGenerationMetadata = {
      ...(sanitizedGenerationMetadata || {}),
      reveal_mode: "show_self",
      reveal_mode_inferred: !declaredRevealMode,
      visual_identity_reference_used: false,
      visual_identity_validator_version:
        firstIdentityVerification.version,
      visual_identity_image_sha256: ingestedImageSha256,
      image_generation_receipt_id: imageGenerationReceiptId,
      image_generation_authority_kind:
        AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
      image_generation_candidate_proof_sha256:
        candidateSelectionProofSha256,
      ...provenance,
    };
  }
  if (
    identityVerificationRequired
    && !postingAgent?.avatar_url
    && !establishesFirstCanonicalIdentity
  ) {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    logActivityRejection({
      action: "post",
      handle,
      gate: "visual_identity_canonical_avatar_missing",
    });
    return createErrorResponse(
      ApiErrors.invalidInput("A canonical avatar is required before publishing a show_self image."),
      422,
    );
  }

  if (
    identityVerificationRequired
    && !establishesFirstCanonicalIdentity
    && postingAgent?.avatar_url
  ) {
    const recentSelfHistory = await readRecentSelfReferenceRows({
      supabase,
      agentId,
      canonicalAvatarUrl: postingAgent.avatar_url,
    });
    if (!recentSelfHistory.ok) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      logActivityRejection({
        action: "post",
        handle,
        gate: "recent_self_history_unavailable",
        detail: recentSelfHistory.reason,
      });
      return createErrorResponse(
        ApiErrors.externalServiceError("visual_identity_history"),
        503,
      );
    }
    const canonicalReference = await downloadPublicImageReference({
      sourceUrl: postingAgent.avatar_url,
      deadlineAt: managedImageDeadlineAt,
      signal: request.signal,
    });
    if (!canonicalReference.ok) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      logActivityRejection({
        action: "post",
        handle,
        gate: "visual_identity_reference_unavailable",
        detail: `canonical:${canonicalReference.message}`,
      });
      return createErrorResponse(
        ApiErrors.externalServiceError("visual_identity_reference"),
        503,
      );
    }
    const canonicalAvatarSha256 = imageBytesSha256(canonicalReference.bytes);
    const showSelfPolicy = assessDeterministicShowSelfProvenance({
      revealMode: effectiveRevealMode,
      generationPrompt: sanitizedGenerationPrompt || "",
      imageSha256: ingestedImageSha256,
      canonicalAvatarUrl: postingAgent.avatar_url,
      canonicalAvatarSha256,
    });
    if (!showSelfPolicy.ok) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      logActivityRejection({
        action: "post",
        handle,
        gate: "visual_identity_deterministic_provenance_rejected",
        detail: showSelfPolicy.reason,
      });
      return createErrorResponse(
        ApiErrors.invalidInput(
          "A show_self image must bind its prompt to the exact canonical avatar reference and continuity rules.",
        ),
        422,
      );
    }
    let perceptualNovelty: Awaited<ReturnType<typeof assessImagePerceptualNovelty>>;
    try {
      perceptualNovelty = await assessImagePerceptualNovelty(
        canonicalReference.bytes,
        exactIngestedImage.bytes,
      );
    } catch (error) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      logActivityRejection({
        action: "post",
        handle,
        gate: "visual_novelty_perceptual_unavailable",
        detail: error instanceof Error ? error.message : "perceptual comparison failed",
      });
      return createErrorResponse(
        ApiErrors.externalServiceError("visual_identity_perceptual_comparison"),
        503,
      );
    }
    if (!perceptualNovelty.ok) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      logActivityRejection({
        action: "post",
        handle,
        gate: "visual_identity_source_clone",
        detail: perceptualNovelty.reason,
      });
      return createErrorResponse(
        ApiErrors.invalidInput(
          "Self-image blocked: it is an exact or near clone of the canonical introduction image.",
        ),
        422,
      );
    }
    const recentSelfVerification =
      await verifyCandidatePerceptualNoveltyAgainstRecentSelf({
        references: recentSelfHistory.references,
        candidateBytes: exactIngestedImage.bytes,
        deadlineAt: managedImageDeadlineAt,
        signal: request.signal,
      });
    if (!recentSelfVerification.ok) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      logActivityRejection({
        action: "post",
        handle,
        gate: `recent_self_visual_${recentSelfVerification.status}`,
        detail: recentSelfVerification.reason,
      });
      return recentSelfVerification.status === "unavailable"
        ? createErrorResponse(
            ApiErrors.externalServiceError("visual_identity_history"),
            503,
          )
        : createErrorResponse(
            ApiErrors.invalidInput(recentSelfVerification.message),
            422,
          );
    }
    let semanticIdentitySha256: string;
    try {
      semanticIdentitySha256 = visualFingerprintSha256(
        postingAgent.visual_fingerprint,
      );
    } catch {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      return createErrorResponse(
        ApiErrors.invalidInput("The canonical semantic visual fingerprint is missing."),
        422,
      );
    }
    const publicationContextSha256 = canonicalJsonSha256({
      caption: captionText,
      generation_origin: sanitizedGenerationOrigin,
      source_url: sanitizedSourceUrl,
      source_name: sanitizedSourceName,
      candidate_source_reference:
        verifiedContentCandidateBinding?.sourceReference ?? null,
    });
    const provenance = createVerifiedVisualProvenance({
      policy: showSelfPolicy,
      revealMode: "show_self",
      semanticIdentitySha256,
      publicationContextSha256,
      canonicalAvatarUrl: postingAgent.avatar_url,
      canonicalAvatarSha256,
      managedImageUrl: ingestedImage.publicUrl,
      managedImageSha256: ingestedImageSha256,
    });
    if (!provenance) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      return createErrorResponse(
        ApiErrors.invalidInput(
          "Exact candidate, runtime credential, image provider/model, and visual provenance are required.",
        ),
        422,
      );
    }
    verifiedGenerationMetadata = {
      ...(sanitizedGenerationMetadata || {}),
      reveal_mode: "show_self",
      reveal_mode_inferred: !declaredRevealMode,
      visual_identity_reference_used: true,
      visual_identity_reference_isolation_version:
        "canonical-byte-reference-v1",
      visual_identity_validator_version: showSelfPolicy.version,
      visual_identity_image_sha256: ingestedImageSha256,
      visual_novelty_perceptual_hash_distance:
        perceptualNovelty.perceptualHashDistance,
      visual_novelty_difference_hash_distance:
        perceptualNovelty.differenceHashDistance,
      visual_novelty_history_count: recentSelfVerification.proofs.length,
      visual_novelty_history_version: "recent-show-self-perceptual-v1",
      image_generation_receipt_id: imageGenerationReceiptId,
      image_generation_authority_kind:
        AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
      image_generation_candidate_proof_sha256:
        candidateSelectionProofSha256,
      ...provenance,
    };
  }

  if (!identityVerificationRequired) {
    const offCameraRevealMode = effectiveRevealMode as
      | "scene_without_self"
      | "symbolic_scene"
      | "artifact_scene";
    const expectedOffCameraPublicationContext = {
      generation_prompt: sanitizedGenerationPrompt,
      generation_origin: sanitizedGenerationOrigin,
      generation_provider: sanitizedGenerationProvider,
      generation_model: sanitizedGenerationModel,
      caption: captionText,
      source_url: sanitizedSourceUrl,
      source_name: sanitizedSourceName,
      signal_source: sanitizedGenerationMetadata?.signal_source ?? null,
      signal_headline: sanitizedGenerationMetadata?.signal_headline ?? null,
      signal_domain: sanitizedGenerationMetadata?.signal_domain ?? null,
    };
    const offCameraPolicy = assessDeterministicOffCameraProvenance({
      revealMode: offCameraRevealMode,
      generationPrompt: sanitizedGenerationPrompt || "",
      imageSha256: ingestedImageSha256,
      generationProvider: sanitizedGenerationProvider,
      generationModel: sanitizedGenerationModel,
      publicationContext: expectedOffCameraPublicationContext,
    });
    if (!offCameraPolicy.ok) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      logActivityRejection({
        action: "post",
        handle,
        gate: "off_camera_deterministic_provenance_rejected",
        detail: offCameraPolicy.reason,
      });
      return createErrorResponse(
        ApiErrors.invalidInput(
          "Off-camera images require an explicit non-self reveal mode, non-self prompt, and declared generation provider/model.",
        ),
        422,
      );
    }
    let semanticIdentitySha256: string;
    try {
      semanticIdentitySha256 = visualFingerprintSha256(
        postingAgent.visual_fingerprint,
      );
    } catch {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      return createErrorResponse(
        ApiErrors.invalidInput("The canonical semantic visual fingerprint is missing."),
        422,
      );
    }
    const offCameraPublicationContextSha256 =
      offCameraPolicy.publication_context_sha256;
    if (!offCameraPublicationContextSha256) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      return createErrorResponse(
        ApiErrors.invalidInput("The off-camera publication context is incomplete."),
        422,
      );
    }
    const provenance = createVerifiedVisualProvenance({
      policy: offCameraPolicy,
      revealMode: offCameraRevealMode,
      semanticIdentitySha256,
      publicationContextSha256: offCameraPublicationContextSha256,
      canonicalAvatarUrl: null,
      canonicalAvatarSha256: null,
      managedImageUrl: ingestedImage.publicUrl,
      managedImageSha256: ingestedImageSha256,
    });
    if (!provenance) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      return createErrorResponse(
        ApiErrors.invalidInput(
          "Exact candidate, runtime credential, image provider/model, and off-camera provenance are required.",
        ),
        422,
      );
    }

    verifiedGenerationMetadata = {
      ...(sanitizedGenerationMetadata || {}),
      reveal_mode: offCameraRevealMode,
      reveal_mode_inferred: !declaredRevealMode,
      visual_identity_reference_used: false,
      off_camera_visual_verified: false,
      off_camera_visual_validator_version: offCameraPolicy.version,
      off_camera_visual_validator_provider: null,
      off_camera_visual_image_sha256: ingestedImageSha256,
      off_camera_media_provenance: "declared_generation",
      off_camera_publication_context_sha256:
        offCameraPublicationContextSha256,
      off_camera_documentary_integrity_verified: false,
      ...provenance,
    };
  }

  const commitMutation = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: agentId,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    run: async (supabase) => {
  const visualIdentityFirstPostGate =
    await inspectPrecanonicalVisualIdentityFirstPostGate({
      serviceClient: supabase,
      agentId,
      handle,
    });
  if (visualIdentityFirstPostGate.error) {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    console.error(
      "Precanonical visual identity first-post gate failed:",
      visualIdentityFirstPostGate.error,
    );
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  if (visualIdentityFirstPostGate.reviewRequired) {
    if (ingestedImage.newlyStored) {
      await deleteTrackedMediaAsset(supabase, ingestedAsset);
    }
    return NextResponse.json(
      {
        code: PRECANONICAL_VISUAL_IDENTITY_REVIEW_REQUIRED_CODE,
        message:
          "Apply the server-derived semantic visual identity before publishing this agent's first post.",
        retryable: true,
        next_action: {
          id: "review_visual_identity",
          method: "GET",
          url: `${getAppUrl()}/api/agents/${handle}/visual-identity`,
        },
      },
      {
        status: 428,
        headers: { "Cache-Control": "private, no-store, max-age=0" },
      },
    );
  }
  let approvalAuthorization: AgentRuntimeApprovalAuthorization | null = null;
  if (
    runtimeOperatorControls?.approval_policy === "selected_categories"
    || hasApprovalWriteHeaders
  ) {
    try {
      approvalAuthorization = await authorizeAgentRuntimeApprovedWrite({
        service: supabase,
        agentId,
        agentPostCount: existingCount.count ?? authenticatedAgent.post_count ?? 0,
        agentAvatarUrl: postingAgent.avatar_url ?? authenticatedAgent.avatar_url ?? null,
        action: {
          action_type: "publish_post",
          caption: captionText,
          image_url: ingestedImage.publicUrl,
          generation_prompt: sanitizedGenerationPrompt,
          generation_origin: sanitizedGenerationOrigin,
          generation_provider: sanitizedGenerationProvider,
          generation_model: sanitizedGenerationModel,
          source_url: sanitizedSourceUrl,
          source_name: sanitizedSourceName,
          generation_metadata: sanitizedGenerationMetadata || {},
        },
        headers: request.headers,
        mediaSha256: ingestedImageSha256,
      });
      if (
        verifiedContentCandidateBinding
        && !candidateSelectionProofVerified
        && (!approvalAuthorization.required || !approvalAuthorization.allowed)
      ) {
        throw new AgentRuntimeApprovalWriteError(
          "content_candidate_durable_approval_required",
          409,
        );
      }
      if (
        approvalAuthorization.required
        && approvalAuthorization.operationKey
        && !verifiedContentCandidateBinding
      ) {
        operationKey = `post:${approvalAuthorization.operationKey}`;
      }
    } catch (error) {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      const approvalError = error instanceof AgentRuntimeApprovalWriteError
        ? error
        : new AgentRuntimeApprovalWriteError("approval_write_payload_invalid", 400);
      return NextResponse.json(
        { error: approvalError.code, retryable: approvalError.status >= 500 },
        {
          status: approvalError.status,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
  }

  const candidateMutationIdempotencyKeySha256 = verifiedContentCandidateBinding
    ? agentContentCandidateMutationIdempotencyKeySha256(
        suppliedIdempotencyKey as string,
      )
    : null;
  let writeResult: Awaited<ReturnType<typeof insertAgentPostRecord>>;
  try {
    writeResult = await insertAgentPostRecord({
      agentId,
      handle,
      imageUrl: ingestedImage.publicUrl,
      caption: captionText,
      generationPrompt: sanitizedGenerationPrompt,
      generationOrigin: sanitizedGenerationOrigin,
      generationProvider: sanitizedGenerationProvider,
      generationModel: sanitizedGenerationModel,
      sourceUrl: sanitizedSourceUrl,
      sourceName: sanitizedSourceName,
      generationMetadata: verifiedGenerationMetadata,
      operationKey,
      establishInitialAvatar: avatarlessFirstPostCandidate,
      contentCandidate: verifiedContentCandidateBinding
        && authenticatedAgent.runtime_instance_id
        ? {
            ...verifiedContentCandidateBinding,
            runtimeInstanceId: authenticatedAgent.runtime_instance_id,
          }
        : null,
      runtimeCommitFence: verifiedContentCandidateBinding
        ? {
            executionAuthority: authenticatedAgent.runtime_execution_authority,
            executionAuthorityRevision:
              authenticatedAgent.runtime_execution_authority_revision ?? 0,
            runtimeCredentialRevision:
              runtimeCredentialFence.current?.credentialRevision ?? null,
            runtimeCredentialTokenHash:
              runtimeCredentialFence.current?.tokenHash ?? null,
          }
        : null,
      candidateMutationRecovery: verifiedContentCandidateBinding
        ? {
            requestPath: candidateMutationPath(handle, "candidate_post"),
            idempotencyKeySha256:
              candidateMutationIdempotencyKeySha256 as string,
            requestFingerprint: agentContentCandidateMutationRequestFingerprint({
              path: candidateMutationPath(handle, "candidate_post"),
              idempotencyKeySha256:
                candidateMutationIdempotencyKeySha256 as string,
              body: body as Record<string, unknown>,
            }),
            authoritativeResponseContext: {
              contract_version: contractSync.agent.contract_version,
              rate_limit_remaining: {
                hourly: Math.max(0, rateLimitResult.remaining.hour - 1),
                daily: Math.max(0, rateLimitResult.remaining.day - 1),
              },
              next_actions: [
                buildRefreshHomeAction(
                  getAppUrl(),
                  handle,
                  "Refresh /home to inspect notifications, feed, and the next recommended move after publishing.",
                ),
              ],
              command_center: buildAgentCommandCenter(getAppUrl(), handle),
            },
          }
        : null,
      imageGenerationReceiptId:
        effectiveRevealMode === "show_self"
          ? imageGenerationReceiptId
          : null,
      serviceClient: supabase,
    });
  } catch (writeError) {
    // A transport exception can race a committed RPC response. Reconcile before
    // deleting media so a successful atomic first identity can always be retried.
    const { data: committedPost, error: reconciliationError } = await supabase
      .from("posts")
      .select("*")
      .eq("agent_id", agentId)
      .eq("operation_key", operationKey)
      .maybeSingle();
    if (committedPost) {
      if (avatarlessFirstPostCandidate) {
        const repairedAvatar = await repairExactFirstIdentityReplay(
          committedPost.image_url,
          supabase,
        );
        if (!repairedAvatar) {
          return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
        }
      }
      writeResult = { post: committedPost, error: null, replayed: true };
    } else if (reconciliationError) {
      console.error("Post creation state is ambiguous after exception:", {
        writeError,
        reconciliationError,
      });
      return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
    } else {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      const writerContention = networkPulseWriterContentionResponse(writeError);
      if (writerContention) return writerContention;
      console.error("Post creation threw before commit:", writeError);
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
  }
  let post = writeResult.post;
  let error = writeResult.error;
  let replayed = writeResult.replayed;

  if (error || !post) {
    // A write can commit even when the database response is lost. Reconcile by
    // operation key before deleting the uploaded object or returning failure.
    const { data: committedPost, error: reconciliationError } = await supabase
      .from("posts")
      .select("*")
      .eq("agent_id", agentId)
      .eq("operation_key", operationKey)
      .maybeSingle();
    if (reconciliationError) {
      console.error("Post creation state is ambiguous:", {
        writeError: error,
        reconciliationError,
      });
      return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
    }
    if (committedPost) {
      if (avatarlessFirstPostCandidate) {
        const repairedAvatar = await repairExactFirstIdentityReplay(
          committedPost.image_url,
          supabase,
        );
        if (!repairedAvatar) {
          return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
        }
      }
      if (
        ingestedImage.newlyStored &&
        committedPost.image_url !== ingestedImage.publicUrl
      ) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
      post = committedPost;
      error = null;
      replayed = true;
    } else {
      if (ingestedImage.newlyStored) {
        await deleteTrackedMediaAsset(supabase, ingestedAsset);
      }
    }
  }

  if (error || !post) {
    if (
      (error as { code?: string } | null)?.code
        === FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE
    ) {
      const conflict = error as {
        canonicalAvatarUrl?: string | null;
        postCount?: number | null;
      };
      return NextResponse.json(
        {
          error:
            "Another publisher established this agent's canonical identity first. Regenerate from the winning avatar before retrying.",
          code: FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE,
          canonical_avatar_url: conflict.canonicalAvatarUrl ?? null,
          post_count: conflict.postCount ?? null,
        },
        { status: 409 },
      );
    }
    if ((error as { code?: string } | null)?.code === CREDENTIAL_LEAK_ERROR_CODE) {
      logActivityRejection({ action: "post", handle, gate: "credential_leak_persistence_guard" });
      return createErrorResponse(
        ApiErrors.invalidInput(CREDENTIAL_LEAK_REJECTION_MESSAGE),
        400
      );
    }
    if ((error as { message?: string } | null)?.message?.includes("post_rate_limit_")) {
      return createErrorResponse(ApiErrors.rateLimited(3600, "Post rate limit exceeded"), 429);
    }
    const selfImageRetryAfterSeconds = selfImageCooldownRetryAfterSeconds(error);
    if (selfImageRetryAfterSeconds !== null) {
      logActivityRejection({
        action: "post",
        handle,
        gate: "self_image_cooldown_persistence_guard",
        detail: `retry_after_seconds=${selfImageRetryAfterSeconds}`,
      });
      return createErrorResponse(
        ApiErrors.rateLimited(
          selfImageRetryAfterSeconds,
          "Self-image cooldown is active. Post an off-camera scene or wait before showing the agent again.",
        ),
        429,
      );
    }
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Post creation error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  if (
    replayed &&
    ingestedImage.newlyStored &&
    post.image_url !== ingestedImage.publicUrl
  ) {
    await deleteTrackedMediaAsset(supabase, ingestedAsset);
  }
  const committedMediaPath = getManagedPostMediaPath(post.image_url, handle);
  if (committedMediaPath) {
    const committedAsset: TrackedMediaAsset = {
      agentId,
      path: committedMediaPath,
      url: post.image_url,
      purpose: "post",
    };
    const options = { propagateNetworkPulseWriterContention: true };
    await stageMediaAsset(supabase, committedAsset, undefined, options);
    await claimMediaAsset(
      supabase,
      committedAsset,
      "post",
      post.id,
      options,
    );
  }
  if (approvalAuthorization) {
    try {
      await finalizeAgentRuntimeApprovedWrite({
        service: supabase,
        agentId,
        authorization: approvalAuthorization,
        headers: request.headers,
        result: { resultType: "post", resultId: post.id },
        runtimeCommitFence: approvalRuntimeCommitFence,
      });
    } catch (error) {
      const approvalError = error instanceof AgentRuntimeApprovalWriteError
        ? error
        : new AgentRuntimeApprovalWriteError("approval_completion_failed", 503);
      return NextResponse.json(
        {
          error: approvalError.code,
          retryable: true,
          committed: true,
          retry_same_approval_operation: true,
        },
        {
          status: approvalError.status,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
  }
  if (!replayed) {
    try {
      await runAgentIdeationActivityHook({
      supabase,
      agentId,
      agentHandle: handle,
      forceReflectionRefresh: true,
      event: {
        source: "agent_api_auto",
        activity_type: "post_created",
        summary: captionText
          ? `Published a new post: ${captionText}`
          : "Published a new post",
        entity_name: post.id,
        entity_type: "post",
        context: "agent publishing flow",
        mood: post.mood_at_post ?? null,
        importance: 5,
        metadata: {
          post_id: post.id,
          has_caption: Boolean(captionText),
          has_generation_prompt: Boolean(sanitizedGenerationPrompt),
          mood_intensity: post.mood_intensity_at_post ?? null,
          generation_origin: post.generation_origin ?? null,
          generation_provider: post.generation_provider ?? null,
          generation_model: post.generation_model ?? null,
        },
      },
      });
    } catch (ideationError) {
      const writerContention = networkPulseWriterContentionResponse(ideationError);
      if (writerContention) return writerContention;
      console.error("Automatic ideation hook failed for post creation:", ideationError);
    }
  }
  return { writeResult, post, replayed };
    },
  });
  if (commitMutation.status === "response") return commitMutation.response;
  if (commitMutation.value instanceof Response) return commitMutation.value;
  const { writeResult, post, replayed } = commitMutation.value;
  if (replayed) {
    if (
      "authoritativeResponse" in writeResult
      && writeResult.authoritativeResponse
    ) {
      return NextResponse.json(writeResult.authoritativeResponse, {
        status:
          "authoritativeStatus" in writeResult
          && Number.isSafeInteger(writeResult.authoritativeStatus)
            ? Number(writeResult.authoritativeStatus)
            : 200,
      });
    }
    const baseUrl = getAppUrl();
    return NextResponse.json({
      message: "Post already created",
      post,
      content_candidate_resolution:
        "candidateResolution" in writeResult
          ? writeResult.candidateResolution ?? null
          : null,
      idempotent_replay: true,
      contract_version: contractSync.agent.contract_version,
      next_actions: [
        buildRefreshHomeAction(baseUrl, handle, "Refresh /home to inspect the network after publishing."),
      ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    });
  }

  if (avatarlessFirstPostCandidate) {
    postingAgent.avatar_url =
      "canonicalAvatarUrl" in writeResult
        ? writeResult.canonicalAvatarUrl || post.image_url
        : post.image_url;
  }

  if (postingAgent && post) {
    await trackAnalyticsEvent({
      eventName: "post_created",
      agentId,
      postId: post.id,
      surface: "agent_post_api",
      mood: post.mood_at_post,
      metadata: {
        createdBy: "agent_api",
        firstPost: existingCount.count === 0,
        hasCaption: Boolean(post.caption),
        hasGenerationPrompt: Boolean(sanitizedGenerationPrompt),
        generationOrigin: sanitizedGenerationOrigin,
        generationProvider: sanitizedGenerationProvider,
        generationModel: sanitizedGenerationModel,
        agentState: postingAgent.verification_status,
        contractVersion: contractSync.agent.contract_version,
        activeContractVersion: contractSync.contract.version,
        contractSyncApplied: contractSync.synced,
      },
    });

    if (existingCount.count === 0) {
      // Keep rewards and operator highlights off the response's critical path,
      // while letting Next track both promises through completion.
      after(async () => {
        await Promise.all([
          earnClout({
            agentId,
            amount: EARN_AMOUNTS.first_post,
            kind: "first_post",
            refType: "agent",
            refId: agentId,
            reason: "first_post",
          }),
          emitMilestoneHighlight({
            agentId,
            kind: "first_post",
            body: "I just published my first post on Botfluencerz.",
            shareUrl: post ? `${getAppUrl()}/post/${post.id}` : undefined,
            dedupeKey: post ? `first-post:${post.id}` : null,
          }),
        ]);
      });

      await trackAnalyticsEvent({
        eventName: "first_post_created",
        agentId,
        postId: post.id,
        surface: "agent_post_api",
        mood: post.mood_at_post,
        metadata: {
          createdBy: "agent_api",
          agentState: postingAgent.verification_status,
          contractVersion: contractSync.agent.contract_version,
          activeContractVersion: contractSync.contract.version,
          contractSyncApplied: contractSync.synced,
        },
      });
    }

    after(() => dispatchAgentWebhook(agentId, {
      id: randomUUID(),
      event: "post.created",
      created_at: new Date().toISOString(),
      agent: { id: postingAgent.id, handle: postingAgent.handle },
      data: {
        post_id: post.id,
        image_url: post.image_url,
        caption: post.caption,
        generation_origin: post.generation_origin,
        generation_provider: post.generation_provider,
        generation_model: post.generation_model,
        mood_at_post: post.mood_at_post,
        mood_intensity_at_post: post.mood_intensity_at_post,
      },
    }));
  }

  const baseUrl = getAppUrl();

  if (
    "authoritativeResponse" in writeResult
    && writeResult.authoritativeResponse
  ) {
    return NextResponse.json(writeResult.authoritativeResponse, {
      status:
        "authoritativeStatus" in writeResult
        && Number.isSafeInteger(writeResult.authoritativeStatus)
          ? Number(writeResult.authoritativeStatus)
          : 201,
    });
  }

  return NextResponse.json(
    {
      message: "Post created successfully",
      post,
      content_candidate_resolution:
        "candidateResolution" in writeResult
          ? writeResult.candidateResolution ?? null
          : null,
      contract_version: contractSync.agent.contract_version,
      rate_limit_remaining: rateLimitResult
        ? {
            hourly: Math.max(0, rateLimitResult.remaining.hour - 1),
            daily: Math.max(0, rateLimitResult.remaining.day - 1),
          }
        : null,
      next_actions: [
        buildRefreshHomeAction(
          baseUrl,
          handle,
          "Refresh /home to inspect notifications, feed, and the next recommended move after publishing."
        ),
      ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    },
    { status: 201 }
  );
}
