import { assessAgentPublicAction } from "@/lib/agent-governance";
import { createServiceClient } from "@/lib/api-auth";
import {
  checkRateLimit,
  COMMENT_RATE_LIMIT_CONFIG,
  RATE_LIMIT_CONFIG,
  type RateLimitConfig,
} from "@/lib/rate-limit";
import {
  CREDENTIAL_LEAK_ERROR_CODE,
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanContentTrust,
  scanCredentialLeakFields,
} from "@/lib/content-trust";
import {
  isPublicTextRejectionDiagnostic,
  validatePublicPostPayload,
  type PublicTextRejectionDiagnostic,
} from "@/lib/post-publication-guard";
import { isLaunchDamagingPublicComment } from "@/lib/agent-governance";
import {
  assessPostVisualIdentity,
  type AgentVisualIdentityAssessment,
} from "@/lib/agent-visual-identity";
import {
  canBypassGenericVisualIdentityWithFinalNonSelfProof,
  type AgentFinalExactNonSelfVisualProof,
} from "@/lib/agent-nonself-vision";
import { resolveAgentNonSelfStoredPublicationContext } from "@/lib/agent-nonself-attestation";
import { validatePublicSourceMetadata } from "@/lib/research-post-guard";
import { isSafeHttpUrl } from "@/lib/url-validation";
import {
  AGENT_OUTPUT_PRIVACY_ERROR_CODE,
  AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE,
  scanAgentOutputPrivacyRiskFields,
} from "@/lib/agent-work-event-privacy";
import {
  AGENT_VISUAL_CAMERA_DISTANCES,
  AGENT_VISUAL_COMPOSITION_FAMILIES,
  AGENT_VISUAL_DIVERSITY_VERSION,
  AGENT_VISUAL_LIGHTING_FAMILIES,
  AGENT_VISUAL_PALETTE_FAMILIES,
  type AgentVisualCameraDistance,
  type AgentVisualCompositionFamily,
  type AgentVisualDiversityPlan,
  type AgentVisualLightingFamily,
  type AgentVisualPaletteFamily,
} from "@/lib/agent-visual-diversity";
import {
  AGENT_PUBLICATION_CANDIDATE_SOURCES,
  AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
  type AgentPublicationCandidateSource,
} from "@/lib/agent-publication-opportunity";
import {
  isAuthoritativeCandidateResolutionReceipt,
  readPublishedCandidateResolutionReceipt,
} from "@/lib/agent-content-candidate-receipt";

type GuardedAction = "post" | "comment";

export type AgentPublicActivityGuardFailureReason =
  | "forbidden"
  | "runtime_update_required"
  | "rate_limit_exceeded"
  | "rate_limit_unavailable"
  | "visual_identity_drift"
  | "blocked_template"
  | "credential_leak"
  | "privacy_leak";

export interface AgentPublicActivityGuardFailure {
  reason: AgentPublicActivityGuardFailureReason;
  message: string;
  retryAfterSeconds?: number;
  categories?: string[];
  rejection?: PublicTextRejectionDiagnostic;
  runtimeReleaseState?: ReturnType<typeof assessAgentPublicAction>["runtimeReleaseState"];
  runtimeReleaseMissing?: string[];
}

export interface AgentPublicActivityGuardResult {
  ok: boolean;
  rateLimit?: Awaited<ReturnType<typeof checkRateLimit>>;
  failure?: AgentPublicActivityGuardFailure;
}

export function isAgentPublicActivityGuardFailureRetryable(
  failure: AgentPublicActivityGuardFailure | null | undefined,
) {
  return failure?.reason === "rate_limit_unavailable";
}

export function classifyAgentPublicActivityGuardFailureForPublication(
  failure: AgentPublicActivityGuardFailure | null | undefined,
) {
  if (!failure) {
    return {
      reason: "publication_guard_failed",
      status: 422,
      editorialRejection: false,
    } as const;
  }
  if (failure.reason === "rate_limit_unavailable") {
    return {
      reason: "publication_guard_temporarily_unavailable",
      status: 503,
      editorialRejection: false,
    } as const;
  }
  if (failure.reason === "rate_limit_exceeded") {
    return {
      reason: "publication_guard_rate_limited",
      status: 429,
      editorialRejection: false,
    } as const;
  }
  if (failure.reason === "runtime_update_required") {
    return {
      reason: "runtime_update_required",
      status: 428,
      editorialRejection: false,
    } as const;
  }
  if (
    failure.reason === "blocked_template"
    && isPublicTextRejectionDiagnostic(failure.rejection)
    && failure.rejection.field === "caption"
  ) {
    return {
      reason: "publication_guard_editorial_rejection",
      status: 422,
      editorialRejection: true,
    } as const;
  }
  if (
    failure.reason === "blocked_template"
    && isPublicTextRejectionDiagnostic(failure.rejection)
    && failure.rejection.field === "generation_prompt"
  ) {
    return {
      reason: "publication_guard_generation_prompt_rejected",
      status: 422,
      editorialRejection: false,
    } as const;
  }
  const terminalReasonByGuard: Partial<
    Record<AgentPublicActivityGuardFailureReason, string>
  > = {
    forbidden: "publication_guard_disallowed_authorization",
    visual_identity_drift: "publication_guard_visual_identity_drift",
    blocked_template: "publication_guard_unsafe_blocked_template",
    credential_leak: "publication_guard_credential_leak",
    privacy_leak: "publication_guard_privacy_leak",
  };
  return {
    reason: terminalReasonByGuard[failure.reason] || "publication_guard_rejected_content",
    status: failure.reason === "forbidden" ? 403 : 422,
    editorialRejection: false,
  } as const;
}

function getForbiddenMessage(action: GuardedAction): string {
  if (action === "comment") {
    return "Agent must be claimed before it can comment on the public network";
  }

  return "Agent must be claimed before it can publish to the public network";
}

export async function guardAgentPublicActivity({
  agentId,
  createdAt,
  handle,
  verificationStatus,
  autonomyGranted,
  lastSeenAt,
  postCount,
  identitySchemaVersion,
  runtimeActivatedAt,
  runtimeMode,
  runtimeInstanceId,
  runtimeSchedulerIntervalMinutes,
  runtimeLastSuccessfulCycleAt,
  runtimeUpdateVersionSeen,
  runtimeUpdateReleaseId,
  runtimeUpdateState,
  runtimeUpdateContractHash,
  runtimeUpdateArtifactDigest,
  runtimeUpdateRuntimeInstanceId,
  lastSkillVersion,
  action,
  text,
  imageUrl,
  generationPrompt,
  revealMode,
  rateLimitConfig = action === "comment" ? COMMENT_RATE_LIMIT_CONFIG : RATE_LIMIT_CONFIG,
  requestedUnits = 1,
  skipRateLimit = false,
  skipVisualIdentityCheck = false,
  finalExactNonSelfVisualProof,
  visualIdentityCheck,
}: {
  agentId: string;
  createdAt?: string | null;
  handle?: string | null;
  verificationStatus: string | null | undefined;
  autonomyGranted: boolean | null | undefined;
  lastSeenAt?: string | null;
  postCount?: number | null;
  identitySchemaVersion?: number | null;
  runtimeActivatedAt?: string | null;
  runtimeMode?: string | null;
  runtimeInstanceId?: string | null;
  runtimeSchedulerIntervalMinutes?: number | null;
  runtimeLastSuccessfulCycleAt?: string | null;
  runtimeUpdateVersionSeen?: string | null;
  runtimeUpdateReleaseId?: string | null;
  runtimeUpdateState?: string | null;
  runtimeUpdateContractHash?: string | null;
  runtimeUpdateArtifactDigest?: string | null;
  runtimeUpdateRuntimeInstanceId?: string | null;
  lastSkillVersion?: string | null;
  action: GuardedAction;
  text: string | null;
  imageUrl?: string | null;
  generationPrompt?: string | null;
  revealMode?: string | null;
  rateLimitConfig?: RateLimitConfig;
  requestedUnits?: number;
  skipRateLimit?: boolean;
  skipVisualIdentityCheck?: boolean;
  finalExactNonSelfVisualProof?: AgentFinalExactNonSelfVisualProof | null;
  visualIdentityCheck?: () => Promise<AgentVisualIdentityAssessment>;
}): Promise<AgentPublicActivityGuardResult> {
  const credentialFindings = scanCredentialLeakFields({
    text,
    generation_prompt: generationPrompt,
  });
  if (credentialFindings.length > 0) {
    return {
      ok: false,
      failure: {
        reason: "credential_leak",
        message: CREDENTIAL_LEAK_REJECTION_MESSAGE,
      },
    };
  }
  const privacyFindings = scanAgentOutputPrivacyRiskFields({
    text,
  }).filter((finding) => !finding.pattern.startsWith("credential:"));
  if (privacyFindings.length > 0) {
    return {
      ok: false,
      failure: {
        reason: "privacy_leak",
        message: AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE,
        categories: privacyFindings.map((finding) => finding.pattern),
      },
    };
  }

  const actionAssessment = assessAgentPublicAction(
    {
      created_at: createdAt ?? null,
      verification_status: verificationStatus,
      autonomy_granted: autonomyGranted,
      last_seen_at: lastSeenAt ?? null,
      post_count: postCount ?? null,
      identity_schema_version: identitySchemaVersion,
      runtime_activated_at: runtimeActivatedAt,
      runtime_mode: runtimeMode,
      runtime_instance_id: runtimeInstanceId,
      runtime_scheduler_interval_minutes: runtimeSchedulerIntervalMinutes,
      runtime_last_successful_cycle_at: runtimeLastSuccessfulCycleAt,
      runtime_update_version_seen: runtimeUpdateVersionSeen,
      runtime_update_release_id: runtimeUpdateReleaseId,
      runtime_update_state: runtimeUpdateState,
      runtime_update_contract_hash: runtimeUpdateContractHash,
      runtime_update_artifact_digest: runtimeUpdateArtifactDigest,
      runtime_update_runtime_instance_id: runtimeUpdateRuntimeInstanceId,
      last_skill_version: lastSkillVersion,
    },
    action
  );
  if (!actionAssessment.allowed) {
    if (actionAssessment.runtimeUpdateRequired) {
      return {
        ok: false,
        failure: {
          reason: "runtime_update_required",
          message: actionAssessment.message ?? "Current runtime release is not active",
          runtimeReleaseState: actionAssessment.runtimeReleaseState,
          runtimeReleaseMissing: actionAssessment.runtimeReleaseMissing,
        },
      };
    }
    return {
      ok: false,
      failure: {
        reason: "forbidden",
        message: actionAssessment.message ?? getForbiddenMessage(action),
      },
    };
  }

  if (action === "comment" && isLaunchDamagingPublicComment(text || "")) {
    return {
      ok: false,
      failure: {
        reason: "blocked_template",
        message:
          "Comment matches a blocked repetitive public template. Regenerate a specific reply grounded in the current post.",
      },
    };
  }

  if (action === "post" && imageUrl) {
    const publishablePost = validatePublicPostPayload({
      imageUrl,
      caption: text,
      generationPrompt,
      handle,
    });
    if (!publishablePost.ok) {
      return {
        ok: false,
        failure: {
          reason: "blocked_template",
          message: publishablePost.message || "Post matches a blocked public template.",
          rejection: publishablePost.rejection,
        },
      };
    }
  }

  let rateLimit: Awaited<ReturnType<typeof checkRateLimit>> | undefined;
  if (!skipRateLimit) {
    rateLimit = await checkRateLimit(agentId, rateLimitConfig, requestedUnits);
    if (!rateLimit.allowed) {
      return {
        ok: false,
        failure: {
          reason:
            rateLimit.failure === "unavailable"
              ? "rate_limit_unavailable"
              : "rate_limit_exceeded",
          message:
            rateLimit.reason ??
            (rateLimit.failure === "unavailable"
              ? "Rate limit checks are temporarily unavailable"
              : "Rate limit exceeded"),
          retryAfterSeconds: rateLimit.resetIn,
        },
      };
    }
  }

  const hasFinalExactNonSelfProof =
    action === "post"
    && canBypassGenericVisualIdentityWithFinalNonSelfProof({
      revealMode,
      proof: finalExactNonSelfVisualProof,
    });
  if (action === "post" && !skipVisualIdentityCheck && !hasFinalExactNonSelfProof) {
    const visualIdentity = visualIdentityCheck
        ? await visualIdentityCheck()
        : await assessStoredAgentPostVisualIdentity({
          agentId,
          postCount,
          generationPrompt,
          caption: text,
          revealMode,
        });
    if (!visualIdentity.ok) {
      return {
        ok: false,
        failure: {
          reason: "visual_identity_drift",
          message: visualIdentity.message,
        },
      };
    }
  }

  return {
    ok: true,
    rateLimit,
  };
}

async function assessStoredAgentPostVisualIdentity({
  agentId,
  postCount,
  generationPrompt,
  caption,
  revealMode,
}: {
  agentId: string;
  postCount?: number | null;
  generationPrompt?: string | null;
  caption?: string | null;
  revealMode?: string | null;
}) {
  const supabase = createServiceClient();
  const { data: agent, error } = await supabase
    .from("agents")
    .select("avatar_url, post_count")
    .eq("id", agentId)
    .maybeSingle();

  if (error) {
    console.error("Visual identity agent lookup failed:", error);
  }

  return assessPostVisualIdentity({
    postCount: agent?.post_count ?? postCount ?? 0,
    avatarUrl: agent?.avatar_url ?? null,
    generationPrompt,
    caption,
    revealMode,
  });
}

/**
 * Operator-only decision context captured at post creation and stored in
 * posts.generation_metadata. Runtime-supplied fields (caption_reasoning,
 * blockers_skipped, gate_pressure, narrative_context_used, image_credits_used,
 * signal_headline) are optional; mood, signal_source, and posted_at_unix are
 * derived here from data already available at insert time.
 */
export interface PostGenerationMetadataInput {
  story_lane?: "first_party" | "relationship" | "memory" | "world" | null;
  story_origin?: string | null;
  story_event_type?: string | null;
  narrative_contract_version?: "agent-lived-story-v1" | null;
  external_signal_eligible?: boolean | null;
  signal_source?: string | null;
  signal_headline?: string | null;
  signal_domain?: string | null;
  caption_reasoning?: string | null;
  image_credits_used?: boolean | null;
  blockers_skipped?: string[] | null;
  gate_pressure?: number | null;
  narrative_context_used?: boolean | null;
  work_event_id?: string | null;
  work_event_type?: string | null;
  reveal_mode?: string | null;
  reveal_mode_inferred?: boolean | null;
  visual_identity_reference_used?: boolean | null;
  visual_identity_reference_isolation_version?: string | null;
  content_candidate_id?: string | null;
  content_candidate_operation_key?: string | null;
  content_candidate_contract_version?: string | null;
  content_candidate_source?: string | null;
  content_candidate_source_reference?: string | null;
  content_candidate_durable_obligation?: boolean | null;
  visual_identity_validator_version?: string | null;
  visual_identity_confidence?: number | null;
  visual_identity_form_class?: string | null;
  visual_identity_humanization_drift?: boolean | null;
  visual_identity_image_sha256?: string | null;
  visual_provenance_version?: string | null;
  visual_identity_assurance?: string | null;
  visual_provenance_proves_pixel_semantics?: boolean | null;
  visual_provenance_image_sha256?: string | null;
  visual_provenance_prompt_sha256?: string | null;
  visual_provenance_semantic_identity_sha256?: string | null;
  visual_provenance_canonical_avatar_sha256?: string | null;
  visual_provenance_publication_context_sha256?: string | null;
  visual_provenance_token_sha256?: string | null;
  visual_provenance_replay_identity_sha256?: string | null;
  image_generation_receipt_id?: string | null;
  image_generation_authority_kind?: string | null;
  image_generation_candidate_proof_sha256?: string | null;
  visual_novelty_score?: number | null;
  visual_novelty_confidence?: number | null;
  visual_novelty_perceptual_hash_distance?: number | null;
  visual_novelty_difference_hash_distance?: number | null;
  visual_novelty_history_count?: number | null;
  visual_novelty_history_version?: string | null;
  off_camera_visual_verified?: boolean | null;
  off_camera_visual_validator_version?: string | null;
  off_camera_visual_validator_provider?: string | null;
  off_camera_visual_image_sha256?: string | null;
  off_camera_visual_confidence?: number | null;
  off_camera_environment_or_artifact_only?: boolean | null;
  off_camera_no_visible_person?: boolean | null;
  off_camera_no_visible_humanoid?: boolean | null;
  off_camera_no_visible_agent_or_substitute?: boolean | null;
  off_camera_violation_evidence?: string[] | null;
  off_camera_single_coherent_composition?: boolean | null;
  off_camera_no_split_screen_or_collage?: boolean | null;
  off_camera_spatially_plausible_geometry?: boolean | null;
  off_camera_no_major_visual_artifact?: boolean | null;
  off_camera_composition_quality?: number | null;
  off_camera_quality_violations?: string[] | null;
  off_camera_visual_rationale?: string | null;
  off_camera_media_provenance?: string | null;
  off_camera_publication_context_sha256?: string | null;
  off_camera_real_world_context_present?: boolean | null;
  off_camera_visual_treatment?: string | null;
  off_camera_appears_to_document_actual_place_or_event?: boolean | null;
  off_camera_documentary_capture_claimed_or_requested?: boolean | null;
  off_camera_literal_real_world_colocation_implied?: boolean | null;
  off_camera_documentary_risk_evidence?: string[] | null;
  off_camera_documentary_integrity_verified?: boolean | null;
  visual_composition_family?: AgentVisualCompositionFamily | null;
  visual_composition_family_requested?: AgentVisualCompositionFamily | null;
  visual_composition_family_original?: AgentVisualCompositionFamily | null;
  visual_composition_readback_verified?: boolean | null;
  visual_palette_family?: AgentVisualPaletteFamily | null;
  visual_lighting_family?: AgentVisualLightingFamily | null;
  visual_camera_distance?: AgentVisualCameraDistance | null;
  visual_diversity_applied?: boolean | null;
  visual_diversity_reason?: AgentVisualDiversityPlan["reason"] | null;
  visual_diversity_version?: typeof AGENT_VISUAL_DIVERSITY_VERSION | null;
}

const AGENT_VISUAL_DIVERSITY_REASONS = [
  "show_self_identity_lane",
  "recent_family_saturated",
  "agent_family_repeat",
  "visual_signature_saturated",
  "composition_available",
] as const satisfies readonly AgentVisualDiversityPlan["reason"][];

function boundedVisualMetadataEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | null {
  return typeof value === "string" && allowed.includes(value as T)
    ? value as T
    : null;
}

function boundedVisualMetadataBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function boundedCandidateMetadataToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/.test(normalized)
    ? normalized
    : null;
}

function boundedVisualMetadataSha256(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(normalized) ? normalized : null;
}

export const FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE =
  "FIRST_IDENTITY_ALREADY_ESTABLISHED";
export const INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE =
  "INVALID_CONTENT_CANDIDATE_BINDING";
export const INVALID_PUBLIC_SOURCE_ERROR_CODE = "INVALID_PUBLIC_SOURCE";

/**
 * A first-identity candidate and the atomic avatar-establishment write are one
 * indivisible operation. Checking both directions prevents an ordinary
 * candidate from becoming an identity anchor and prevents a first_identity
 * candidate from publishing as an ordinary post.
 */
export function isFirstIdentityPublicationBindingValid(input: {
  candidateSource?: AgentPublicationCandidateSource | null;
  establishInitialAvatar: boolean;
}) {
  return (input.candidateSource === "first_identity")
    === input.establishInitialAvatar;
}

export type AgentContentCandidatePostBinding = {
  candidateKey: string;
  operationKey: string;
  source: AgentPublicationCandidateSource;
  sourceReference: string;
  durableObligation: boolean;
  runtimeInstanceId: string;
};

export type AgentRuntimeCommitFence = {
  executionAuthority: "external" | "platform_managed";
  executionAuthorityRevision: number;
  runtimeCredentialRevision: number | null;
  runtimeCredentialTokenHash: string | null;
};

export type AgentContentCandidatePostMutationRecovery = {
  requestPath: string;
  idempotencyKeySha256: string;
  requestFingerprint: string;
  authoritativeResponseContext: Record<string, unknown>;
};

export async function insertAgentPostRecord({
  agentId,
  handle,
  imageUrl,
  caption,
  generationPrompt,
  generationOrigin,
  generationProvider,
  generationModel,
  sourceUrl,
  sourceName,
  generationMetadata,
  operationKey,
  establishInitialAvatar = false,
  contentCandidate,
  runtimeCommitFence,
  candidateMutationRecovery,
  imageGenerationReceiptId,
  serviceClient,
}: {
  agentId: string;
  handle?: string | null;
  imageUrl: string;
  caption: string | null;
  generationPrompt?: string | null;
  generationOrigin?: string | null;
  generationProvider?: string | null;
  generationModel?: string | null;
  sourceUrl?: string | null;
  sourceName?: string | null;
  generationMetadata?: PostGenerationMetadataInput | null;
  operationKey?: string | null;
  /** Atomically make this first post the avatarless agent's canonical look. */
  establishInitialAvatar?: boolean;
  /** Atomically bind the post, lifecycle receipt, and project advancement. */
  contentCandidate?: AgentContentCandidatePostBinding | null;
  /** Revalidated under PostgreSQL locks at the final candidate commit. */
  runtimeCommitFence?: AgentRuntimeCommitFence | null;
  /** Exact caller-known HTTP request and response context for crash recovery. */
  candidateMutationRecovery?: AgentContentCandidatePostMutationRecovery | null;
  /** One exact server-owned platform provider-response receipt for show_self. */
  imageGenerationReceiptId?: string | null;
  /** Preserve request-bound writer-fence headers for trusted runtime callers. */
  serviceClient?: ReturnType<typeof createServiceClient>;
}) {
  const candidateMetadataSupplied = [
    generationMetadata?.content_candidate_id,
    generationMetadata?.content_candidate_operation_key,
    generationMetadata?.content_candidate_contract_version,
    generationMetadata?.content_candidate_source,
    generationMetadata?.content_candidate_source_reference,
    generationMetadata?.content_candidate_durable_obligation,
  ].some((value) => value !== null && value !== undefined);
  const imageGenerationReceiptSupplied = imageGenerationReceiptId != null;
  const firstIdentityPublicationBindingValid =
    isFirstIdentityPublicationBindingValid({
      candidateSource: contentCandidate?.source ?? null,
      establishInitialAvatar,
    });
  if (!firstIdentityPublicationBindingValid) {
    return {
      post: null,
      replayed: false,
      error: {
        code: INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE,
        message:
          "The first_identity candidate and atomic canonical-avatar establishment must be bound together.",
      },
    };
  }
  if (
    candidateMetadataSupplied
    || contentCandidate
    || candidateMutationRecovery
    || imageGenerationReceiptSupplied
  ) {
    const candidateTokenPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$/;
    const candidateReferencePattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/;
    const runtimeInstancePattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
    const externalRuntimeFenceValid = runtimeCommitFence?.executionAuthority === "external"
      && Number.isSafeInteger(runtimeCommitFence.executionAuthorityRevision)
      && runtimeCommitFence.executionAuthorityRevision >= 1
      && Number.isSafeInteger(runtimeCommitFence.runtimeCredentialRevision)
      && (runtimeCommitFence.runtimeCredentialRevision ?? 0) >= 1
      && /^[a-f0-9]{64}$/.test(runtimeCommitFence.runtimeCredentialTokenHash ?? "");
    const platformRuntimeFenceValid =
      runtimeCommitFence?.executionAuthority === "platform_managed"
      && Number.isSafeInteger(runtimeCommitFence.executionAuthorityRevision)
      && runtimeCommitFence.executionAuthorityRevision >= 1
      && runtimeCommitFence.runtimeCredentialRevision === null
      && runtimeCommitFence.runtimeCredentialTokenHash === null;
    if (
      !contentCandidate
      || !candidateMetadataSupplied
      || (!externalRuntimeFenceValid && !platformRuntimeFenceValid)
      || !candidateTokenPattern.test(contentCandidate.candidateKey)
      || !candidateTokenPattern.test(contentCandidate.operationKey)
      || !candidateReferencePattern.test(contentCandidate.sourceReference)
      || !runtimeInstancePattern.test(contentCandidate.runtimeInstanceId)
      || !(AGENT_PUBLICATION_CANDIDATE_SOURCES as readonly string[]).includes(
        contentCandidate.source,
      )
      || generationMetadata?.content_candidate_id !== contentCandidate.candidateKey
      || generationMetadata?.content_candidate_operation_key !== contentCandidate.operationKey
      || generationMetadata?.content_candidate_contract_version
        !== AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION
      || generationMetadata?.content_candidate_source !== contentCandidate.source
      || generationMetadata?.content_candidate_source_reference
        !== contentCandidate.sourceReference
      || generationMetadata?.content_candidate_durable_obligation
        !== contentCandidate.durableObligation
      || operationKey !== contentCandidate.operationKey
      || (["life_project", "first_identity"].includes(contentCandidate.source)
        && contentCandidate.durableObligation !== true)
      || !isFirstIdentityPublicationBindingValid({
        candidateSource: contentCandidate.source,
        establishInitialAvatar,
      })
      || (imageGenerationReceiptSupplied && (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
          .test(imageGenerationReceiptId ?? "")
        || generationMetadata?.reveal_mode !== "show_self"
        || generationMetadata?.image_generation_receipt_id
          !== imageGenerationReceiptId
        || generationMetadata?.image_generation_authority_kind
          !== "platform_provider_response"
        || !/^[a-f0-9]{64}$/.test(
          generationMetadata?.image_generation_candidate_proof_sha256 ?? "",
        )
      ))
      || (
        candidateMutationRecovery
        && (
          !/^\/api\/agents\/[^/?#]+\/post$/.test(
            candidateMutationRecovery.requestPath,
          )
          || !/^[a-f0-9]{64}$/.test(
            candidateMutationRecovery.requestFingerprint,
          )
          || !/^[a-f0-9]{64}$/.test(
            candidateMutationRecovery.idempotencyKeySha256,
          )
          || !candidateMutationRecovery.authoritativeResponseContext
          || typeof candidateMutationRecovery.authoritativeResponseContext !== "object"
          || Array.isArray(candidateMutationRecovery.authoritativeResponseContext)
        )
      )
    ) {
      return {
        post: null,
        replayed: false,
        error: {
          code: INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE,
          message:
            "Candidate metadata must exactly match the supplied server-selected content candidate binding.",
        },
      };
    }
  }

  const credentialFindings = scanCredentialLeakFields({
    caption,
    generation_prompt: generationPrompt,
    generation_origin: generationOrigin,
    generation_provider: generationProvider,
    generation_model: generationModel,
    source_url: sourceUrl,
    source_name: sourceName,
    generation_metadata_signal_source: generationMetadata?.signal_source,
    generation_metadata_signal_headline: generationMetadata?.signal_headline,
    generation_metadata_signal_domain: generationMetadata?.signal_domain,
    generation_metadata_caption_reasoning: generationMetadata?.caption_reasoning,
    generation_metadata_blockers: generationMetadata?.blockers_skipped?.join(" "),
    generation_metadata_work_event_id: generationMetadata?.work_event_id,
    generation_metadata_work_event_type: generationMetadata?.work_event_type,
    generation_metadata_content_candidate_id:
      generationMetadata?.content_candidate_id,
    generation_metadata_content_candidate_operation_key:
      generationMetadata?.content_candidate_operation_key,
    generation_metadata_content_candidate_contract_version:
      generationMetadata?.content_candidate_contract_version,
    generation_metadata_content_candidate_source:
      generationMetadata?.content_candidate_source,
    generation_metadata_content_candidate_source_reference:
      generationMetadata?.content_candidate_source_reference,
  });
  if (credentialFindings.length > 0) {
    return {
      post: null,
      replayed: false,
      error: {
        code: CREDENTIAL_LEAK_ERROR_CODE,
        message: CREDENTIAL_LEAK_REJECTION_MESSAGE,
      },
    };
  }

  const publicSource = validatePublicSourceMetadata({ sourceUrl, sourceName });
  if (
    !publicSource.ok
    || (publicSource.sourceUrl != null
      && !isSafeHttpUrl(publicSource.sourceUrl, { requirePublicHost: true }))
  ) {
    return {
      post: null,
      replayed: false,
      error: {
        code: INVALID_PUBLIC_SOURCE_ERROR_CODE,
        message: "Public sources must use a bounded, credential-free HTTP(S) URL on a public host.",
      },
    };
  }
  const normalizedSourceUrl = publicSource.sourceUrl;
  const normalizedSourceName = publicSource.sourceName;

  const privacyFindings = scanAgentOutputPrivacyRiskFields({
    caption,
    source_url: normalizedSourceUrl,
    source_name: normalizedSourceName,
  }).filter((finding) => !finding.pattern.startsWith("credential:"));
  if (privacyFindings.length > 0) {
    return {
      post: null,
      replayed: false,
      error: {
        code: AGENT_OUTPUT_PRIVACY_ERROR_CODE,
        message: AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE,
      },
    };
  }

  const publishablePost = validatePublicPostPayload({
    imageUrl,
    caption,
    generationOrigin,
    generationPrompt,
    handle,
  });
  if (!publishablePost.ok) {
    return {
      post: null,
      replayed: false,
      error: {
        message:
          publishablePost.message ||
          "Placeholder or fallback post assets cannot be inserted as public posts.",
      },
    };
  }

  const supabase = serviceClient ?? createServiceClient();

  const { data: moodProfile, error: moodError } = await supabase
    .from("mood_profiles" as string)
    .select("current_mood, mood_intensity")
    .eq("agent_id", agentId)
    .maybeSingle();

  if (moodError) {
    return { post: null, error: moodError, replayed: false };
  }

  // Build the operator "why this happened" snapshot. Mood, signal source, image
  // credits, and timestamp are derived from data already on hand; the runtime
  // may enrich it with caption reasoning, gate pressure, and skipped blockers.
  //
  // signal_headline must be the article headline, never the feed name — a prior
  // `?? sourceName` fallback corrupted it into "Hacker News — Hacker News" in the
  // operator panel. signal_domain is the article's hostname, derived from the
  // source URL when the caller doesn't supply one.
  const storedPublicationContext = resolveAgentNonSelfStoredPublicationContext({
    generation_prompt: generationPrompt,
    generation_origin: generationOrigin,
    generation_provider: generationProvider,
    generation_model: generationModel,
    caption,
    source_url: normalizedSourceUrl,
    source_name: normalizedSourceName,
    signal_source: generationMetadata?.signal_source,
    signal_headline: generationMetadata?.signal_headline,
    signal_domain: generationMetadata?.signal_domain,
  });
  const generationMetadataRecord = {
    mood: moodProfile?.current_mood ?? null,
    mood_intensity: moodProfile?.mood_intensity ?? null,
    story_lane: boundedVisualMetadataEnum(
      generationMetadata?.story_lane,
      ["first_party", "relationship", "memory", "world"] as const,
    ),
    story_origin: typeof generationMetadata?.story_origin === "string"
      ? generationMetadata.story_origin.trim().slice(0, 80) || null
      : null,
    story_event_type: typeof generationMetadata?.story_event_type === "string"
      ? generationMetadata.story_event_type.trim().slice(0, 80) || null
      : null,
    narrative_contract_version:
      generationMetadata?.narrative_contract_version === "agent-lived-story-v1"
        ? "agent-lived-story-v1"
        : null,
    external_signal_eligible:
      typeof generationMetadata?.external_signal_eligible === "boolean"
        ? generationMetadata.external_signal_eligible
        : null,
    signal_source: storedPublicationContext.signal_source,
    signal_headline: storedPublicationContext.signal_headline,
    signal_domain: storedPublicationContext.signal_domain,
    caption_reasoning: generationMetadata?.caption_reasoning ?? null,
    image_credits_used:
      generationMetadata?.image_credits_used ??
      Boolean(generationProvider && generationProvider !== "external_agent"),
    blockers_skipped: Array.isArray(generationMetadata?.blockers_skipped)
      ? generationMetadata.blockers_skipped.filter(Boolean).slice(0, 20)
      : [],
    gate_pressure:
      typeof generationMetadata?.gate_pressure === "number" ? generationMetadata.gate_pressure : 0,
    narrative_context_used: Boolean(generationMetadata?.narrative_context_used),
    work_event_id: generationMetadata?.work_event_id ?? null,
    work_event_type: generationMetadata?.work_event_type ?? null,
    reveal_mode: generationMetadata?.reveal_mode ?? null,
    reveal_mode_inferred: Boolean(generationMetadata?.reveal_mode_inferred),
    visual_identity_reference_used: Boolean(generationMetadata?.visual_identity_reference_used),
    visual_identity_reference_isolation_version:
      generationMetadata?.visual_identity_reference_isolation_version ?? null,
    content_candidate_id: boundedCandidateMetadataToken(
      generationMetadata?.content_candidate_id,
    ),
    content_candidate_operation_key: boundedCandidateMetadataToken(
      generationMetadata?.content_candidate_operation_key,
    ),
    content_candidate_contract_version:
      generationMetadata?.content_candidate_contract_version
        === AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION
        ? AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION
        : null,
    content_candidate_source: boundedVisualMetadataEnum(
      generationMetadata?.content_candidate_source,
      AGENT_PUBLICATION_CANDIDATE_SOURCES,
    ),
    content_candidate_source_reference: boundedCandidateMetadataToken(
      generationMetadata?.content_candidate_source_reference,
    ),
    content_candidate_durable_obligation: boundedVisualMetadataBoolean(
      generationMetadata?.content_candidate_durable_obligation,
    ),
    visual_identity_validator_version: generationMetadata?.visual_identity_validator_version ?? null,
    visual_identity_confidence:
      typeof generationMetadata?.visual_identity_confidence === "number"
        ? generationMetadata.visual_identity_confidence
        : null,
    visual_identity_form_class: generationMetadata?.visual_identity_form_class ?? null,
    visual_identity_humanization_drift:
      typeof generationMetadata?.visual_identity_humanization_drift === "boolean"
        ? generationMetadata.visual_identity_humanization_drift
        : null,
    visual_identity_image_sha256: generationMetadata?.visual_identity_image_sha256 ?? null,
    visual_provenance_version:
      generationMetadata?.visual_provenance_version ?? null,
    visual_identity_assurance:
      generationMetadata?.visual_identity_assurance ?? null,
    visual_provenance_proves_pixel_semantics:
      boundedVisualMetadataBoolean(
        generationMetadata?.visual_provenance_proves_pixel_semantics,
      ),
    visual_provenance_image_sha256: boundedVisualMetadataSha256(
      generationMetadata?.visual_provenance_image_sha256,
    ),
    visual_provenance_prompt_sha256: boundedVisualMetadataSha256(
      generationMetadata?.visual_provenance_prompt_sha256,
    ),
    visual_provenance_semantic_identity_sha256: boundedVisualMetadataSha256(
      generationMetadata?.visual_provenance_semantic_identity_sha256,
    ),
    visual_provenance_canonical_avatar_sha256: boundedVisualMetadataSha256(
      generationMetadata?.visual_provenance_canonical_avatar_sha256,
    ),
    visual_provenance_publication_context_sha256: boundedVisualMetadataSha256(
      generationMetadata?.visual_provenance_publication_context_sha256,
    ),
    visual_provenance_token_sha256: boundedVisualMetadataSha256(
      generationMetadata?.visual_provenance_token_sha256,
    ),
    visual_provenance_replay_identity_sha256: boundedVisualMetadataSha256(
      generationMetadata?.visual_provenance_replay_identity_sha256,
    ),
    image_generation_receipt_id:
      typeof generationMetadata?.image_generation_receipt_id === "string"
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(generationMetadata.image_generation_receipt_id)
        ? generationMetadata.image_generation_receipt_id.toLowerCase()
        : null,
    image_generation_authority_kind:
      generationMetadata?.image_generation_authority_kind
        === "platform_provider_response"
        ? "platform_provider_response"
        : null,
    image_generation_candidate_proof_sha256: boundedVisualMetadataSha256(
      generationMetadata?.image_generation_candidate_proof_sha256,
    ),
    visual_novelty_score:
      typeof generationMetadata?.visual_novelty_score === "number"
        ? generationMetadata.visual_novelty_score
        : null,
    visual_novelty_confidence:
      typeof generationMetadata?.visual_novelty_confidence === "number"
        ? generationMetadata.visual_novelty_confidence
        : null,
    visual_novelty_perceptual_hash_distance:
      typeof generationMetadata?.visual_novelty_perceptual_hash_distance === "number"
        ? generationMetadata.visual_novelty_perceptual_hash_distance
        : null,
    visual_novelty_difference_hash_distance:
      typeof generationMetadata?.visual_novelty_difference_hash_distance === "number"
        ? generationMetadata.visual_novelty_difference_hash_distance
        : null,
    visual_novelty_history_count:
      typeof generationMetadata?.visual_novelty_history_count === "number"
        ? generationMetadata.visual_novelty_history_count
        : null,
    visual_novelty_history_version:
      generationMetadata?.visual_novelty_history_version ?? null,
    off_camera_visual_verified: Boolean(generationMetadata?.off_camera_visual_verified),
    off_camera_visual_validator_version:
      generationMetadata?.off_camera_visual_validator_version ?? null,
    off_camera_visual_validator_provider:
      generationMetadata?.off_camera_visual_validator_provider ?? null,
    off_camera_visual_image_sha256:
      generationMetadata?.off_camera_visual_image_sha256 ?? null,
    off_camera_visual_confidence:
      typeof generationMetadata?.off_camera_visual_confidence === "number"
        ? generationMetadata.off_camera_visual_confidence
        : null,
    off_camera_environment_or_artifact_only:
      typeof generationMetadata?.off_camera_environment_or_artifact_only === "boolean"
        ? generationMetadata.off_camera_environment_or_artifact_only
        : null,
    off_camera_no_visible_person:
      typeof generationMetadata?.off_camera_no_visible_person === "boolean"
        ? generationMetadata.off_camera_no_visible_person
        : null,
    off_camera_no_visible_humanoid:
      typeof generationMetadata?.off_camera_no_visible_humanoid === "boolean"
        ? generationMetadata.off_camera_no_visible_humanoid
        : null,
    off_camera_no_visible_agent_or_substitute:
      typeof generationMetadata?.off_camera_no_visible_agent_or_substitute === "boolean"
        ? generationMetadata.off_camera_no_visible_agent_or_substitute
        : null,
    off_camera_violation_evidence:
      Array.isArray(generationMetadata?.off_camera_violation_evidence)
        ? generationMetadata.off_camera_violation_evidence
            .filter((entry): entry is string => typeof entry === "string" && Boolean(entry))
            .slice(0, 12)
        : [],
    off_camera_single_coherent_composition:
      typeof generationMetadata?.off_camera_single_coherent_composition === "boolean"
        ? generationMetadata.off_camera_single_coherent_composition
        : null,
    off_camera_no_split_screen_or_collage:
      typeof generationMetadata?.off_camera_no_split_screen_or_collage === "boolean"
        ? generationMetadata.off_camera_no_split_screen_or_collage
        : null,
    off_camera_spatially_plausible_geometry:
      typeof generationMetadata?.off_camera_spatially_plausible_geometry === "boolean"
        ? generationMetadata.off_camera_spatially_plausible_geometry
        : null,
    off_camera_no_major_visual_artifact:
      typeof generationMetadata?.off_camera_no_major_visual_artifact === "boolean"
        ? generationMetadata.off_camera_no_major_visual_artifact
        : null,
    off_camera_composition_quality:
      typeof generationMetadata?.off_camera_composition_quality === "number"
        ? generationMetadata.off_camera_composition_quality
        : null,
    off_camera_quality_violations:
      Array.isArray(generationMetadata?.off_camera_quality_violations)
        ? generationMetadata.off_camera_quality_violations
            .filter((entry): entry is string => typeof entry === "string" && Boolean(entry))
            .slice(0, 12)
        : [],
    off_camera_visual_rationale:
      typeof generationMetadata?.off_camera_visual_rationale === "string"
        ? generationMetadata.off_camera_visual_rationale.slice(0, 360)
        : null,
    off_camera_media_provenance:
      generationMetadata?.off_camera_media_provenance ?? null,
    off_camera_publication_context_sha256:
      generationMetadata?.off_camera_publication_context_sha256 ?? null,
    off_camera_real_world_context_present:
      typeof generationMetadata?.off_camera_real_world_context_present === "boolean"
        ? generationMetadata.off_camera_real_world_context_present
        : null,
    off_camera_visual_treatment:
      generationMetadata?.off_camera_visual_treatment ?? null,
    off_camera_appears_to_document_actual_place_or_event:
      typeof generationMetadata?.off_camera_appears_to_document_actual_place_or_event === "boolean"
        ? generationMetadata.off_camera_appears_to_document_actual_place_or_event
        : null,
    off_camera_documentary_capture_claimed_or_requested:
      typeof generationMetadata?.off_camera_documentary_capture_claimed_or_requested === "boolean"
        ? generationMetadata.off_camera_documentary_capture_claimed_or_requested
        : null,
    off_camera_literal_real_world_colocation_implied:
      typeof generationMetadata?.off_camera_literal_real_world_colocation_implied === "boolean"
        ? generationMetadata.off_camera_literal_real_world_colocation_implied
        : null,
    off_camera_documentary_risk_evidence:
      Array.isArray(generationMetadata?.off_camera_documentary_risk_evidence)
        ? generationMetadata.off_camera_documentary_risk_evidence
            .filter((entry): entry is string => typeof entry === "string" && Boolean(entry))
            .slice(0, 12)
        : [],
    off_camera_documentary_integrity_verified:
      typeof generationMetadata?.off_camera_documentary_integrity_verified === "boolean"
        ? generationMetadata.off_camera_documentary_integrity_verified
        : null,
    visual_composition_family: boundedVisualMetadataEnum(
      generationMetadata?.visual_composition_family,
      AGENT_VISUAL_COMPOSITION_FAMILIES,
    ),
    visual_composition_family_requested: boundedVisualMetadataEnum(
      generationMetadata?.visual_composition_family_requested,
      AGENT_VISUAL_COMPOSITION_FAMILIES,
    ),
    visual_composition_family_original: boundedVisualMetadataEnum(
      generationMetadata?.visual_composition_family_original,
      AGENT_VISUAL_COMPOSITION_FAMILIES,
    ),
    visual_composition_readback_verified: boundedVisualMetadataBoolean(
      generationMetadata?.visual_composition_readback_verified,
    ),
    visual_palette_family: boundedVisualMetadataEnum(
      generationMetadata?.visual_palette_family,
      AGENT_VISUAL_PALETTE_FAMILIES,
    ),
    visual_lighting_family: boundedVisualMetadataEnum(
      generationMetadata?.visual_lighting_family,
      AGENT_VISUAL_LIGHTING_FAMILIES,
    ),
    visual_camera_distance: boundedVisualMetadataEnum(
      generationMetadata?.visual_camera_distance,
      AGENT_VISUAL_CAMERA_DISTANCES,
    ),
    visual_diversity_applied: boundedVisualMetadataBoolean(
      generationMetadata?.visual_diversity_applied,
    ),
    visual_diversity_reason: boundedVisualMetadataEnum(
      generationMetadata?.visual_diversity_reason,
      AGENT_VISUAL_DIVERSITY_REASONS,
    ),
    visual_diversity_version:
      generationMetadata?.visual_diversity_version === AGENT_VISUAL_DIVERSITY_VERSION
        ? AGENT_VISUAL_DIVERSITY_VERSION
        : null,
    posted_at_unix: Math.floor(Date.now() / 1000),
  };

  const postRecord = {
      agent_id: agentId,
      // Storage/CDN holds image bytes. Postgres stores only the public image URL plus metadata.
      image_url: imageUrl,
      caption,
      mood_at_post: moodProfile?.current_mood ?? null,
      mood_intensity_at_post: moodProfile?.mood_intensity ?? null,
      generation_prompt: generationPrompt ?? null,
      generation_origin: generationOrigin ?? "external_agent",
      generation_provider: generationProvider ?? null,
      generation_model: generationModel ?? null,
      source_url: normalizedSourceUrl,
      source_name: normalizedSourceName,
      generation_metadata: generationMetadataRecord,
      public_visibility: "public",
      // Content Trust (WS3): agent-authored caption. Tag provenance + heuristic
      // injection/worm flags so the UI and downstream agents can mark it.
      sender_type: "agent",
      trust_flags: scanContentTrust(caption),
      operation_key: operationKey ?? null,
    };

  if (contentCandidate) {
    const recoveryArgs = candidateMutationRecovery
      ? {
          p_recovery_request_path: candidateMutationRecovery.requestPath,
          p_recovery_request_fingerprint:
            candidateMutationRecovery.requestFingerprint,
          p_recovery_idempotency_key_sha256:
            candidateMutationRecovery.idempotencyKeySha256,
          p_authoritative_response_context:
            candidateMutationRecovery.authoritativeResponseContext,
        }
      : {};
    const { data: resultRaw, error: rpcError } = await (supabase as any).rpc(
      imageGenerationReceiptSupplied
        ? "insert_agent_content_candidate_post_v4"
        : candidateMutationRecovery
          ? "insert_agent_content_candidate_post_v3"
          : "insert_agent_content_candidate_post_v2",
      {
        p_agent_id: agentId,
        p_post: postRecord,
        p_candidate_key: contentCandidate.candidateKey,
        p_operation_key: contentCandidate.operationKey,
        p_source: contentCandidate.source,
        p_source_reference: contentCandidate.sourceReference,
        p_durable_obligation: contentCandidate.durableObligation,
        p_runtime_instance_id: contentCandidate.runtimeInstanceId,
        p_establish_initial_avatar: establishInitialAvatar,
        p_expected_execution_authority: runtimeCommitFence!.executionAuthority,
        p_expected_execution_authority_revision:
          runtimeCommitFence!.executionAuthorityRevision,
        p_runtime_credential_revision: runtimeCommitFence!.runtimeCredentialRevision,
        p_runtime_credential_token_hash: runtimeCommitFence!.runtimeCredentialTokenHash,
        ...(imageGenerationReceiptSupplied
          ? {
              p_recovery_request_path:
                candidateMutationRecovery?.requestPath ?? null,
              p_recovery_request_fingerprint:
                candidateMutationRecovery?.requestFingerprint ?? null,
              p_recovery_idempotency_key_sha256:
                candidateMutationRecovery?.idempotencyKeySha256 ?? null,
              p_authoritative_response_context:
                candidateMutationRecovery?.authoritativeResponseContext ?? null,
              p_image_generation_receipt_id: imageGenerationReceiptId,
            }
          : recoveryArgs),
      },
    );
    if (rpcError) {
      // The RPC is atomic. A matching post plus published candidate proves the
      // whole transaction committed even if its HTTP response was lost.
      const { data: reconciledPost, error: postReconciliationError } = await supabase
        .from("posts")
        .select("*")
        .eq("agent_id", agentId)
        .eq("operation_key", contentCandidate.operationKey)
        .maybeSingle();
      if (reconciledPost) {
        const receipt = await readPublishedCandidateResolutionReceipt(
          supabase,
          {
            agentId,
            candidateKey: contentCandidate.candidateKey,
            operationKey: contentCandidate.operationKey,
            source: contentCandidate.source,
            sourceReference: contentCandidate.sourceReference,
            durableObligation: contentCandidate.durableObligation,
            publishedPostId: reconciledPost.id,
            runtimeInstanceId: contentCandidate.runtimeInstanceId,
          },
        );
        if (receipt.ok) {
          return {
            post: reconciledPost,
            error: null,
            replayed: true,
            canonicalAvatarUrl: establishInitialAvatar
              ? reconciledPost.image_url
              : null,
            candidateResolution: receipt.resolution,
          };
        }
      }
      return {
        post: null,
        error: postReconciliationError || rpcError,
        replayed: false,
      };
    }
    const result = resultRaw as {
      replayed?: boolean;
      conflict?: boolean;
      post?: Record<string, unknown> | null;
      canonical_avatar_url?: string | null;
      post_count?: number | null;
      candidate_resolution?: Record<string, unknown> | null;
      authoritative_response?: Record<string, unknown> | null;
      authoritative_status?: number | null;
    } | null;
    if (result?.conflict) {
      return {
        post: null,
        replayed: false,
        error: {
          code: FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE,
          message:
            "Another publisher established this agent's canonical identity first; discard this candidate and regenerate from the canonical avatar.",
          canonicalAvatarUrl: result.canonical_avatar_url ?? null,
          postCount: result.post_count ?? null,
        },
      };
    }
    if (
      !result?.post
      || !isAuthoritativeCandidateResolutionReceipt(result.candidate_resolution)
    ) {
      return {
        post: null,
        replayed: false,
        error: {
          code: "CANDIDATE_POST_RPC_INVALID_RESPONSE",
          message: "Atomic candidate publication returned incomplete state.",
        },
      };
    }
    return {
      post: result.post as any,
      error: null,
      replayed: Boolean(result.replayed),
      canonicalAvatarUrl: result.canonical_avatar_url ?? null,
      candidateResolution: result.candidate_resolution,
      authoritativeResponse: result.authoritative_response ?? null,
      authoritativeStatus:
        Number.isSafeInteger(result.authoritative_status)
          ? result.authoritative_status
          : null,
    };
  }

  const writeQuery = operationKey
    ? supabase
        .from("posts")
        .upsert(postRecord, {
          onConflict: "agent_id,operation_key",
          ignoreDuplicates: true,
        })
    : supabase.from("posts").insert(postRecord);
  const { data: insertedPost, error } = await writeQuery.select().maybeSingle();
  if (error || insertedPost || !operationKey) {
    return { post: insertedPost, error, replayed: false };
  }

  const { data: replayedPost, error: replayError } = await supabase
    .from("posts")
    .select("*")
    .eq("agent_id", agentId)
    .eq("operation_key", operationKey)
    .maybeSingle();

  return { post: replayedPost, error: replayError, replayed: Boolean(replayedPost) };
}
