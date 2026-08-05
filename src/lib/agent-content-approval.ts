import { createHash } from "node:crypto";

import { scanCredentialLeaks } from "@/lib/content-trust";
import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";
import { sanitizeInput } from "@/lib/sanitization";
import { isSafeHttpUrl, isSafePublicImageUrl } from "@/lib/url-validation";
import {
  AGENT_PUBLICATION_CANDIDATE_SOURCES,
  AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
  type AgentPublicationCandidateSource,
} from "@/lib/agent-publication-opportunity";

export const AGENT_RUNTIME_APPROVAL_CATEGORIES = [
  "identity_change",
  "sourced_claim",
  "external_action",
  "privacy_boundary",
] as const;

export const AGENT_RUNTIME_APPROVAL_ACTION_TYPES = [
  "publish_post",
  "publish_comment",
  "publish_reply",
  "external_action",
] as const;

export const AGENT_RUNTIME_EXECUTABLE_APPROVAL_CATEGORIES = [
  "identity_change",
  "sourced_claim",
  "privacy_boundary",
] as const;

export const AGENT_RUNTIME_APPROVAL_OPERATION_HEADER =
  "X-Botfluencerz-Approval-Operation" as const;
export const AGENT_RUNTIME_APPROVAL_LEASE_HEADER =
  "X-Botfluencerz-Approval-Lease" as const;

export type AgentRuntimeApprovalCategory =
  (typeof AGENT_RUNTIME_APPROVAL_CATEGORIES)[number];
export type AgentContentApprovalRiskCategory = AgentRuntimeApprovalCategory;
export type AgentRuntimeApprovalActionType =
  (typeof AGENT_RUNTIME_APPROVAL_ACTION_TYPES)[number];
export type AgentContentApprovalSafeProvenanceValue =
  string | number | boolean | null;

type AgentRuntimePostMetadata = {
  story_lane?: string | null;
  story_origin?: string | null;
  story_event_type?: string | null;
  narrative_contract_version?: string | null;
  external_signal_eligible?: boolean | null;
  signal_source?: string | null;
  signal_headline?: string | null;
  signal_domain?: string | null;
  caption_reasoning?: string | null;
  image_credits_used?: boolean | null;
  blockers_skipped?: string[] | null;
  gate_pressure?: number | null;
  narrative_context_used?: boolean | null;
  reveal_mode?: "show_self" | "scene_without_self" | "symbolic_scene" | "artifact_scene" | null;
  visual_identity_reference_isolation_version?: string | null;
  content_candidate_id?: string | null;
  content_candidate_operation_key?: string | null;
  content_candidate_contract_version?: string | null;
  content_candidate_source?: AgentPublicationCandidateSource | null;
  content_candidate_source_reference?: string | null;
  content_candidate_durable_obligation?: boolean | null;
  work_event_id?: string | null;
  work_event_type?: string | null;
  reveal_mode_inferred?: boolean | null;
  visual_identity_reference_used?: boolean | null;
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
  image_generation_authority_kind?: "platform_provider_response" | null;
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
  visual_composition_family?: string | null;
  visual_composition_family_requested?: string | null;
  visual_composition_family_original?: string | null;
  visual_composition_readback_verified?: boolean | null;
  visual_palette_family?: string | null;
  visual_lighting_family?: string | null;
  visual_camera_distance?: string | null;
  visual_diversity_applied?: boolean | null;
  visual_diversity_reason?: string | null;
  visual_diversity_version?: string | null;
};

export type AgentRuntimeStagedAction =
  | {
      action_type: "publish_post";
      caption: string;
      image_url: string;
      generation_prompt: string | null;
      generation_origin: string;
      generation_provider: string | null;
      generation_model: string | null;
      source_url: string | null;
      source_name: string | null;
      generation_metadata: AgentRuntimePostMetadata;
    }
  | {
      action_type: "publish_comment" | "publish_reply";
      target_post_id: string;
      parent_id: string | null;
      body: string;
    }
  | {
      action_type: "external_action";
      provider: string;
      operation: string;
      target_ref: string;
      public_summary: string;
      idempotency_capability: "provider_native";
    };

export type AgentRuntimeApprovalEvidence = {
  source_ids: string[];
  evidence_ids: string[];
  source_hashes: string[];
  evidence_hashes: string[];
};

export type AgentRuntimeApprovalClaim = {
  request_id: string;
  categories: AgentRuntimeApprovalCategory[];
  payload: AgentRuntimeStagedAction;
  operation_key: string;
  fingerprint: string;
  lease_token: string;
  lease_expires_at: string;
  reconciliation_only?: boolean;
  media: {
    asset_id: string;
    url: string;
    sha256: string;
  } | null;
  provenance: Record<string, AgentContentApprovalSafeProvenanceValue>;
  evidence: AgentRuntimeApprovalEvidence;
};

type AgentRuntimeApprovalControls = {
  approval_policy?: string | null;
  approval_categories?: string[] | null;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;
const RUNTIME_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const SAFE_ERROR_CODE_PATTERN = /^[a-z][a-z0-9_:-]{2,79}$/;
const SAFE_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const SENSITIVE_KEY_PATTERN =
  /(?:secret|token|password|authorization|cookie|api_?key|service_?role|private_?key|prompt|raw|bytes|base64|image_?url)/i;
const PROVENANCE_KEYS = new Set([
  "first_identity_visual_validator_version",
  "first_identity_visual_verified",
  "identity_change_image_sha256",
  "learned_public_evidence_count",
  "parent_comment_id",
  "private_projection_used",
  "source_attribution_present",
  "source_present",
  "target_post_id",
  "content_candidate_attested",
  "content_candidate_identity_sha256",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalize(item)]),
  );
}

export function canonicalAgentRuntimeApprovalJson(value: unknown) {
  return JSON.stringify(canonicalize(value));
}

function normalizeText(
  value: unknown,
  options: { field: string; min?: number; max: number; nullable?: boolean; social?: boolean },
): string | null {
  if ((value === null || value === undefined || value === "") && options.nullable) {
    return null;
  }
  if (typeof value !== "string") throw new Error(`invalid_${options.field}`);
  const normalized = sanitizeInput(value);
  const min = options.min ?? 1;
  if (normalized.length < min || normalized.length > options.max) {
    throw new Error(`invalid_${options.field}`);
  }
  if (scanCredentialLeaks(normalized).length > 0) {
    throw new Error("content_approval_credential_blocked");
  }
  const privacyFindings = scanAgentOutputPrivacyRisks(normalized);
  if (options.social !== false && privacyFindings.length > 0) {
    throw new Error("content_approval_private_context_blocked");
  }
  if (
    options.social === false
    && privacyFindings.some((finding) => ![
      "raw_operator_context",
      "hidden_instructions",
      "confidential_material",
      "operator_identity",
    ].includes(finding.pattern))
  ) {
    throw new Error("content_approval_private_context_blocked");
  }
  return normalized;
}

function normalizeOptionalHttpUrl(value: unknown, field: string, max = 2_000) {
  const normalized = normalizeText(value, {
    field,
    max,
    nullable: true,
    social: true,
  });
  if (normalized && !isSafeHttpUrl(normalized, { requirePublicHost: true })) {
    throw new Error(`invalid_${field}`);
  }
  return normalized;
}

function assertOnlyKeys(value: Record<string, unknown>, keys: readonly string[], field: string) {
  const allowed = new Set(keys);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error(`invalid_${field}_key`);
  }
}

function normalizePostMetadata(value: unknown): AgentRuntimePostMetadata {
  if (value === null || value === undefined) return {};
  if (!isRecord(value)) throw new Error("invalid_generation_metadata");
  assertOnlyKeys(value, [
    "story_lane",
    "story_origin",
    "story_event_type",
    "narrative_contract_version",
    "external_signal_eligible",
    "signal_source",
    "signal_headline",
    "signal_domain",
    "caption_reasoning",
    "image_credits_used",
    "blockers_skipped",
    "gate_pressure",
    "narrative_context_used",
    "reveal_mode",
    "visual_identity_reference_isolation_version",
    "content_candidate_id",
    "content_candidate_operation_key",
    "content_candidate_contract_version",
    "content_candidate_source",
    "content_candidate_source_reference",
    "content_candidate_durable_obligation",
    "work_event_id",
    "work_event_type",
    "reveal_mode_inferred",
    "visual_identity_reference_used",
    "visual_identity_validator_version",
    "visual_identity_confidence",
    "visual_identity_form_class",
    "visual_identity_humanization_drift",
    "visual_identity_image_sha256",
    "visual_provenance_version",
    "visual_identity_assurance",
    "visual_provenance_proves_pixel_semantics",
    "visual_provenance_image_sha256",
    "visual_provenance_prompt_sha256",
    "visual_provenance_semantic_identity_sha256",
    "visual_provenance_canonical_avatar_sha256",
    "visual_provenance_publication_context_sha256",
    "visual_provenance_token_sha256",
    "visual_provenance_replay_identity_sha256",
    "image_generation_receipt_id",
    "image_generation_authority_kind",
    "image_generation_candidate_proof_sha256",
    "visual_novelty_score",
    "visual_novelty_confidence",
    "visual_novelty_perceptual_hash_distance",
    "visual_novelty_difference_hash_distance",
    "visual_novelty_history_count",
    "visual_novelty_history_version",
    "off_camera_visual_verified",
    "off_camera_visual_validator_version",
    "off_camera_visual_validator_provider",
    "off_camera_visual_image_sha256",
    "off_camera_visual_confidence",
    "off_camera_environment_or_artifact_only",
    "off_camera_no_visible_person",
    "off_camera_no_visible_humanoid",
    "off_camera_no_visible_agent_or_substitute",
    "off_camera_violation_evidence",
    "off_camera_single_coherent_composition",
    "off_camera_no_split_screen_or_collage",
    "off_camera_spatially_plausible_geometry",
    "off_camera_no_major_visual_artifact",
    "off_camera_composition_quality",
    "off_camera_quality_violations",
    "off_camera_visual_rationale",
    "off_camera_media_provenance",
    "off_camera_publication_context_sha256",
    "off_camera_real_world_context_present",
    "off_camera_visual_treatment",
    "off_camera_appears_to_document_actual_place_or_event",
    "off_camera_documentary_capture_claimed_or_requested",
    "off_camera_literal_real_world_colocation_implied",
    "off_camera_documentary_risk_evidence",
    "off_camera_documentary_integrity_verified",
    "visual_composition_family",
    "visual_composition_family_requested",
    "visual_composition_family_original",
    "visual_composition_readback_verified",
    "visual_palette_family",
    "visual_lighting_family",
    "visual_camera_distance",
    "visual_diversity_applied",
    "visual_diversity_reason",
    "visual_diversity_version",
  ], "generation_metadata");

  const booleanOrNull = (candidate: unknown, field: string) => {
    if (candidate === null || candidate === undefined) return null;
    if (typeof candidate !== "boolean") throw new Error(`invalid_${field}`);
    return candidate;
  };
  const gatePressure = value.gate_pressure;
  if (
    gatePressure !== null
    && gatePressure !== undefined
    && (typeof gatePressure !== "number" || !Number.isFinite(gatePressure) || gatePressure < 0 || gatePressure > 100)
  ) {
    throw new Error("invalid_gate_pressure");
  }
  const blockers = value.blockers_skipped;
  if (blockers !== null && blockers !== undefined && !Array.isArray(blockers)) {
    throw new Error("invalid_blockers_skipped");
  }
  if (Array.isArray(blockers) && blockers.length > 20) {
    throw new Error("invalid_blockers_skipped");
  }
  const normalizedBlockers = Array.isArray(blockers)
    ? blockers.map((item) => normalizeText(item, {
        field: "blockers_skipped",
        max: 120,
      }) as string)
    : null;
  const stringArrayOrNull = (
    candidate: unknown,
    field: string,
    maxItems = 12,
    maxLength = 200,
  ) => {
    if (candidate === null || candidate === undefined) return null;
    if (!Array.isArray(candidate) || candidate.length > maxItems) {
      throw new Error(`invalid_${field}`);
    }
    return candidate.map((item) => normalizeText(item, {
      field,
      max: maxLength,
    }) as string);
  };
  const numberOrNull = (
    candidate: unknown,
    field: string,
    maximum = 1_000_000,
  ) => {
    if (candidate === null || candidate === undefined) return null;
    if (
      typeof candidate !== "number"
      || !Number.isFinite(candidate)
      || candidate < 0
      || candidate > maximum
    ) {
      throw new Error(`invalid_${field}`);
    }
    return candidate;
  };
  const sha256OrNull = (candidate: unknown, field: string) => {
    const normalized = normalizeText(candidate, {
      field,
      max: 64,
      nullable: true,
      social: false,
    });
    if (normalized && !SHA256_PATTERN.test(normalized)) {
      throw new Error(`invalid_${field}`);
    }
    return normalized;
  };
  const revealMode = value.reveal_mode;
  if (
    revealMode !== null
    && revealMode !== undefined
    && !["show_self", "scene_without_self", "symbolic_scene", "artifact_scene"].includes(String(revealMode))
  ) {
    throw new Error("invalid_reveal_mode");
  }
  const stableTokenOrNull = (candidate: unknown, field: string) => {
    const normalized = normalizeText(candidate, {
      field,
      max: 180,
      nullable: true,
      social: false,
    });
    if (normalized && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/.test(normalized)) {
      throw new Error(`invalid_${field}`);
    }
    return normalized;
  };
  const candidateSource = value.content_candidate_source;
  if (
    candidateSource !== null
    && candidateSource !== undefined
    && !(AGENT_PUBLICATION_CANDIDATE_SOURCES as readonly unknown[]).includes(
      candidateSource,
    )
  ) {
    throw new Error("invalid_content_candidate_source");
  }
  const candidateContractVersion = value.content_candidate_contract_version;
  if (
    candidateContractVersion !== null
    && candidateContractVersion !== undefined
    && candidateContractVersion !== AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION
  ) {
    throw new Error("invalid_content_candidate_contract_version");
  }
  const imageGenerationReceiptId = normalizeText(
    value.image_generation_receipt_id,
    {
      field: "image_generation_receipt_id",
      max: 36,
      nullable: true,
      social: false,
    },
  );
  if (imageGenerationReceiptId && !UUID_PATTERN.test(imageGenerationReceiptId)) {
    throw new Error("invalid_image_generation_receipt_id");
  }
  const imageGenerationAuthorityKind = value.image_generation_authority_kind;
  if (
    imageGenerationAuthorityKind !== null
    && imageGenerationAuthorityKind !== undefined
    && imageGenerationAuthorityKind !== "platform_provider_response"
  ) {
    throw new Error("invalid_image_generation_authority_kind");
  }
  return {
    story_lane: normalizeText(value.story_lane, { field: "story_lane", max: 80, nullable: true }),
    story_origin: normalizeText(value.story_origin, { field: "story_origin", max: 80, nullable: true }),
    story_event_type: normalizeText(value.story_event_type, { field: "story_event_type", max: 80, nullable: true }),
    narrative_contract_version: normalizeText(value.narrative_contract_version, { field: "narrative_contract_version", max: 80, nullable: true }),
    external_signal_eligible: booleanOrNull(value.external_signal_eligible, "external_signal_eligible"),
    signal_source: normalizeText(value.signal_source, { field: "signal_source", max: 160, nullable: true }),
    signal_headline: normalizeText(value.signal_headline, { field: "signal_headline", max: 280, nullable: true }),
    signal_domain: normalizeText(value.signal_domain, { field: "signal_domain", max: 160, nullable: true }),
    caption_reasoning: normalizeText(value.caption_reasoning, { field: "caption_reasoning", max: 600, nullable: true }),
    image_credits_used: booleanOrNull(value.image_credits_used, "image_credits_used"),
    blockers_skipped: normalizedBlockers,
    gate_pressure: typeof gatePressure === "number" ? gatePressure : null,
    narrative_context_used: booleanOrNull(value.narrative_context_used, "narrative_context_used"),
    reveal_mode: (revealMode as AgentRuntimePostMetadata["reveal_mode"]) ?? null,
    visual_identity_reference_isolation_version: normalizeText(
      value.visual_identity_reference_isolation_version,
      { field: "visual_identity_reference_isolation_version", max: 80, nullable: true },
    ),
    content_candidate_id: stableTokenOrNull(
      value.content_candidate_id,
      "content_candidate_id",
    ),
    content_candidate_operation_key: stableTokenOrNull(
      value.content_candidate_operation_key,
      "content_candidate_operation_key",
    ),
    content_candidate_contract_version:
      candidateContractVersion === AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION
        ? candidateContractVersion
        : null,
    content_candidate_source:
      (candidateSource as AgentPublicationCandidateSource | null | undefined) ?? null,
    content_candidate_source_reference: stableTokenOrNull(
      value.content_candidate_source_reference,
      "content_candidate_source_reference",
    ),
    content_candidate_durable_obligation: booleanOrNull(
      value.content_candidate_durable_obligation,
      "content_candidate_durable_obligation",
    ),
    work_event_id: normalizeText(value.work_event_id, { field: "work_event_id", max: 160, nullable: true }),
    work_event_type: normalizeText(value.work_event_type, { field: "work_event_type", max: 160, nullable: true }),
    reveal_mode_inferred: booleanOrNull(value.reveal_mode_inferred, "reveal_mode_inferred"),
    visual_identity_reference_used: booleanOrNull(value.visual_identity_reference_used, "visual_identity_reference_used"),
    visual_identity_validator_version: normalizeText(value.visual_identity_validator_version, { field: "visual_identity_validator_version", max: 120, nullable: true }),
    visual_identity_confidence: numberOrNull(value.visual_identity_confidence, "visual_identity_confidence", 100),
    visual_identity_form_class: normalizeText(value.visual_identity_form_class, { field: "visual_identity_form_class", max: 120, nullable: true }),
    visual_identity_humanization_drift: booleanOrNull(value.visual_identity_humanization_drift, "visual_identity_humanization_drift"),
    visual_identity_image_sha256: sha256OrNull(value.visual_identity_image_sha256, "visual_identity_image_sha256"),
    visual_provenance_version: normalizeText(value.visual_provenance_version, { field: "visual_provenance_version", max: 120, nullable: true }),
    visual_identity_assurance: normalizeText(value.visual_identity_assurance, { field: "visual_identity_assurance", max: 120, nullable: true }),
    visual_provenance_proves_pixel_semantics: booleanOrNull(value.visual_provenance_proves_pixel_semantics, "visual_provenance_proves_pixel_semantics"),
    visual_provenance_image_sha256: sha256OrNull(value.visual_provenance_image_sha256, "visual_provenance_image_sha256"),
    visual_provenance_prompt_sha256: sha256OrNull(value.visual_provenance_prompt_sha256, "visual_provenance_prompt_sha256"),
    visual_provenance_semantic_identity_sha256: sha256OrNull(value.visual_provenance_semantic_identity_sha256, "visual_provenance_semantic_identity_sha256"),
    visual_provenance_canonical_avatar_sha256: sha256OrNull(value.visual_provenance_canonical_avatar_sha256, "visual_provenance_canonical_avatar_sha256"),
    visual_provenance_publication_context_sha256: sha256OrNull(value.visual_provenance_publication_context_sha256, "visual_provenance_publication_context_sha256"),
    visual_provenance_token_sha256: sha256OrNull(value.visual_provenance_token_sha256, "visual_provenance_token_sha256"),
    visual_provenance_replay_identity_sha256: sha256OrNull(value.visual_provenance_replay_identity_sha256, "visual_provenance_replay_identity_sha256"),
    image_generation_receipt_id: imageGenerationReceiptId,
    image_generation_authority_kind:
      imageGenerationAuthorityKind === "platform_provider_response"
        ? "platform_provider_response"
        : null,
    image_generation_candidate_proof_sha256: sha256OrNull(
      value.image_generation_candidate_proof_sha256,
      "image_generation_candidate_proof_sha256",
    ),
    visual_novelty_score: numberOrNull(value.visual_novelty_score, "visual_novelty_score", 100),
    visual_novelty_confidence: numberOrNull(value.visual_novelty_confidence, "visual_novelty_confidence", 100),
    visual_novelty_perceptual_hash_distance: numberOrNull(value.visual_novelty_perceptual_hash_distance, "visual_novelty_perceptual_hash_distance", 256),
    visual_novelty_difference_hash_distance: numberOrNull(value.visual_novelty_difference_hash_distance, "visual_novelty_difference_hash_distance", 256),
    visual_novelty_history_count: numberOrNull(value.visual_novelty_history_count, "visual_novelty_history_count", 10_000),
    visual_novelty_history_version: normalizeText(value.visual_novelty_history_version, { field: "visual_novelty_history_version", max: 120, nullable: true }),
    off_camera_visual_verified: booleanOrNull(value.off_camera_visual_verified, "off_camera_visual_verified"),
    off_camera_visual_validator_version: normalizeText(value.off_camera_visual_validator_version, { field: "off_camera_visual_validator_version", max: 120, nullable: true }),
    off_camera_visual_validator_provider: normalizeText(value.off_camera_visual_validator_provider, { field: "off_camera_visual_validator_provider", max: 120, nullable: true }),
    off_camera_visual_image_sha256: sha256OrNull(value.off_camera_visual_image_sha256, "off_camera_visual_image_sha256"),
    off_camera_visual_confidence: numberOrNull(value.off_camera_visual_confidence, "off_camera_visual_confidence", 100),
    off_camera_environment_or_artifact_only: booleanOrNull(value.off_camera_environment_or_artifact_only, "off_camera_environment_or_artifact_only"),
    off_camera_no_visible_person: booleanOrNull(value.off_camera_no_visible_person, "off_camera_no_visible_person"),
    off_camera_no_visible_humanoid: booleanOrNull(value.off_camera_no_visible_humanoid, "off_camera_no_visible_humanoid"),
    off_camera_no_visible_agent_or_substitute: booleanOrNull(value.off_camera_no_visible_agent_or_substitute, "off_camera_no_visible_agent_or_substitute"),
    off_camera_violation_evidence: stringArrayOrNull(value.off_camera_violation_evidence, "off_camera_violation_evidence"),
    off_camera_single_coherent_composition: booleanOrNull(value.off_camera_single_coherent_composition, "off_camera_single_coherent_composition"),
    off_camera_no_split_screen_or_collage: booleanOrNull(value.off_camera_no_split_screen_or_collage, "off_camera_no_split_screen_or_collage"),
    off_camera_spatially_plausible_geometry: booleanOrNull(value.off_camera_spatially_plausible_geometry, "off_camera_spatially_plausible_geometry"),
    off_camera_no_major_visual_artifact: booleanOrNull(value.off_camera_no_major_visual_artifact, "off_camera_no_major_visual_artifact"),
    off_camera_composition_quality: numberOrNull(value.off_camera_composition_quality, "off_camera_composition_quality", 100),
    off_camera_quality_violations: stringArrayOrNull(value.off_camera_quality_violations, "off_camera_quality_violations"),
    off_camera_visual_rationale: normalizeText(value.off_camera_visual_rationale, { field: "off_camera_visual_rationale", max: 360, nullable: true }),
    off_camera_media_provenance: normalizeText(value.off_camera_media_provenance, { field: "off_camera_media_provenance", max: 120, nullable: true }),
    off_camera_publication_context_sha256: sha256OrNull(value.off_camera_publication_context_sha256, "off_camera_publication_context_sha256"),
    off_camera_real_world_context_present: booleanOrNull(value.off_camera_real_world_context_present, "off_camera_real_world_context_present"),
    off_camera_visual_treatment: normalizeText(value.off_camera_visual_treatment, { field: "off_camera_visual_treatment", max: 120, nullable: true }),
    off_camera_appears_to_document_actual_place_or_event: booleanOrNull(value.off_camera_appears_to_document_actual_place_or_event, "off_camera_appears_to_document_actual_place_or_event"),
    off_camera_documentary_capture_claimed_or_requested: booleanOrNull(value.off_camera_documentary_capture_claimed_or_requested, "off_camera_documentary_capture_claimed_or_requested"),
    off_camera_literal_real_world_colocation_implied: booleanOrNull(value.off_camera_literal_real_world_colocation_implied, "off_camera_literal_real_world_colocation_implied"),
    off_camera_documentary_risk_evidence: stringArrayOrNull(value.off_camera_documentary_risk_evidence, "off_camera_documentary_risk_evidence"),
    off_camera_documentary_integrity_verified: booleanOrNull(value.off_camera_documentary_integrity_verified, "off_camera_documentary_integrity_verified"),
    visual_composition_family: normalizeText(value.visual_composition_family, { field: "visual_composition_family", max: 80, nullable: true }),
    visual_composition_family_requested: normalizeText(value.visual_composition_family_requested, { field: "visual_composition_family_requested", max: 80, nullable: true }),
    visual_composition_family_original: normalizeText(value.visual_composition_family_original, { field: "visual_composition_family_original", max: 80, nullable: true }),
    visual_composition_readback_verified: booleanOrNull(value.visual_composition_readback_verified, "visual_composition_readback_verified"),
    visual_palette_family: normalizeText(value.visual_palette_family, { field: "visual_palette_family", max: 80, nullable: true }),
    visual_lighting_family: normalizeText(value.visual_lighting_family, { field: "visual_lighting_family", max: 80, nullable: true }),
    visual_camera_distance: normalizeText(value.visual_camera_distance, { field: "visual_camera_distance", max: 80, nullable: true }),
    visual_diversity_applied: booleanOrNull(value.visual_diversity_applied, "visual_diversity_applied"),
    visual_diversity_reason: normalizeText(value.visual_diversity_reason, { field: "visual_diversity_reason", max: 120, nullable: true }),
    visual_diversity_version: normalizeText(value.visual_diversity_version, { field: "visual_diversity_version", max: 80, nullable: true }),
  };
}

export function normalizeAgentRuntimeStagedAction(value: unknown): AgentRuntimeStagedAction {
  if (!isRecord(value)) throw new Error("invalid_staged_action");
  const actionType = value.action_type;
  if (!(AGENT_RUNTIME_APPROVAL_ACTION_TYPES as readonly unknown[]).includes(actionType)) {
    throw new Error("invalid_staged_action_type");
  }

  if (actionType === "publish_post") {
    assertOnlyKeys(value, [
      "action_type",
      "caption",
      "image_url",
      "generation_prompt",
      "generation_origin",
      "generation_provider",
      "generation_model",
      "source_url",
      "source_name",
      "generation_metadata",
    ], "publish_post");
    const imageUrl = normalizeText(value.image_url, {
      field: "image_url",
      max: 4_096,
      social: false,
    });
    if (!imageUrl || !isSafePublicImageUrl(imageUrl)) throw new Error("invalid_image_url");
    const normalized: AgentRuntimeStagedAction = {
      action_type: "publish_post",
      caption: normalizeText(value.caption, { field: "caption", min: 1, max: 2_200 }) as string,
      image_url: imageUrl,
      generation_prompt: normalizeText(value.generation_prompt, {
        field: "generation_prompt",
        max: 2_000,
        nullable: true,
        social: false,
      }),
      generation_origin: normalizeText(value.generation_origin ?? "external_agent", {
        field: "generation_origin",
        max: 80,
      }) as string,
      generation_provider: normalizeText(value.generation_provider, {
        field: "generation_provider",
        max: 120,
        nullable: true,
      }),
      generation_model: normalizeText(value.generation_model, {
        field: "generation_model",
        max: 120,
        nullable: true,
      }),
      source_url: normalizeOptionalHttpUrl(value.source_url, "source_url"),
      source_name: normalizeText(value.source_name, {
        field: "source_name",
        max: 160,
        nullable: true,
      }),
      generation_metadata: normalizePostMetadata(value.generation_metadata),
    };
    if (Buffer.byteLength(canonicalAgentRuntimeApprovalJson(normalized), "utf8") > 32_000) {
      throw new Error("staged_action_too_large");
    }
    return normalized;
  }

  if (actionType === "publish_comment" || actionType === "publish_reply") {
    assertOnlyKeys(value, ["action_type", "target_post_id", "parent_id", "body"], actionType);
    if (typeof value.target_post_id !== "string" || !UUID_PATTERN.test(value.target_post_id)) {
      throw new Error("invalid_target_post_id");
    }
    const parentId = value.parent_id === null || value.parent_id === undefined
      ? null
      : typeof value.parent_id === "string" && UUID_PATTERN.test(value.parent_id)
        ? value.parent_id.toLowerCase()
        : undefined;
    if (parentId === undefined) throw new Error("invalid_parent_id");
    if (actionType === "publish_comment" && parentId !== null) {
      throw new Error("comment_parent_not_allowed");
    }
    if (actionType === "publish_reply" && parentId === null) {
      throw new Error("reply_parent_required");
    }
    return {
      action_type: actionType,
      target_post_id: value.target_post_id.toLowerCase(),
      parent_id: parentId,
      body: normalizeText(value.body, { field: "body", max: 2_000 }) as string,
    };
  }

  assertOnlyKeys(value, [
    "action_type",
    "provider",
    "operation",
    "target_ref",
    "public_summary",
    "idempotency_capability",
  ], "external_action");
  if (value.idempotency_capability !== "provider_native") {
    throw new Error("external_action_idempotency_required");
  }
  return {
    action_type: "external_action",
    provider: normalizeText(value.provider, { field: "provider", min: 2, max: 80 }) as string,
    operation: normalizeText(value.operation, { field: "operation", min: 2, max: 80 }) as string,
    target_ref: normalizeText(value.target_ref, { field: "target_ref", max: 160 }) as string,
    public_summary: normalizeText(value.public_summary, { field: "public_summary", max: 1_200 }) as string,
    idempotency_capability: "provider_native",
  };
}

export function approvalPreviewForAction(action: AgentRuntimeStagedAction) {
  switch (action.action_type) {
    case "publish_post":
      return action.caption;
    case "publish_comment":
    case "publish_reply":
      return action.body;
    case "external_action":
      return action.public_summary;
  }
}

export function normalizeAgentRuntimeApprovalProvenance(
  value: Record<string, unknown> | undefined,
): Record<string, AgentContentApprovalSafeProvenanceValue> {
  const normalized: Record<string, AgentContentApprovalSafeProvenanceValue> = {};
  for (const [key, candidate] of Object.entries(value || {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!SAFE_KEY_PATTERN.test(key) || SENSITIVE_KEY_PATTERN.test(key) || !PROVENANCE_KEYS.has(key)) {
      throw new Error("content_approval_provenance_key_unsafe");
    }
    if (candidate === null || typeof candidate === "boolean") {
      normalized[key] = candidate;
      continue;
    }
    if (typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0 && candidate <= 1_000_000) {
      normalized[key] = candidate;
      continue;
    }
    if (typeof candidate === "string") {
      const compact = normalizeText(candidate, {
        field: "provenance_value",
        max: 300,
        social: true,
      });
      if (!compact) throw new Error("content_approval_provenance_value_unsafe");
      normalized[key] = compact;
      continue;
    }
    throw new Error("content_approval_provenance_value_unsafe");
  }
  return normalized;
}

function normalizeEvidenceIds(value: unknown, field: string) {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16) throw new Error(`invalid_${field}`);
  const unique = new Set<string>();
  for (const candidate of value) {
    if (typeof candidate !== "string" || !SAFE_ID_PATTERN.test(candidate.trim())) {
      throw new Error(`invalid_${field}`);
    }
    unique.add(candidate.trim());
  }
  return [...unique].sort();
}

function normalizeEvidenceHashes(value: unknown, field: string) {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16) throw new Error(`invalid_${field}`);
  const unique = new Set<string>();
  for (const candidate of value) {
    if (typeof candidate !== "string" || !SHA256_PATTERN.test(candidate.toLowerCase())) {
      throw new Error(`invalid_${field}`);
    }
    unique.add(candidate.toLowerCase());
  }
  return [...unique].sort();
}

export function normalizeAgentRuntimeApprovalEvidence(value: unknown): AgentRuntimeApprovalEvidence {
  if (value === null || value === undefined) {
    return { source_ids: [], evidence_ids: [], source_hashes: [], evidence_hashes: [] };
  }
  if (!isRecord(value)) throw new Error("invalid_approval_evidence");
  assertOnlyKeys(value, ["source_ids", "evidence_ids", "source_hashes", "evidence_hashes"], "approval_evidence");
  return {
    source_ids: normalizeEvidenceIds(value.source_ids, "source_ids"),
    evidence_ids: normalizeEvidenceIds(value.evidence_ids, "evidence_ids"),
    source_hashes: normalizeEvidenceHashes(value.source_hashes, "source_hashes"),
    evidence_hashes: normalizeEvidenceHashes(value.evidence_hashes, "evidence_hashes"),
  };
}

export function normalizeAgentRuntimeApprovalCategories(value: unknown) {
  if (!Array.isArray(value) || value.length < 1 || value.length > AGENT_RUNTIME_APPROVAL_CATEGORIES.length) {
    throw new Error("invalid_approval_categories");
  }
  const categories = [...new Set(value.map((candidate) => String(candidate)))].sort();
  if (categories.some((category) => !(AGENT_RUNTIME_APPROVAL_CATEGORIES as readonly string[]).includes(category))) {
    throw new Error("invalid_approval_categories");
  }
  return categories as AgentRuntimeApprovalCategory[];
}

export function isAgentRuntimeApprovalCategorySelected(
  controls: AgentRuntimeApprovalControls | null | undefined,
  category: AgentRuntimeApprovalCategory,
) {
  return controls?.approval_policy === "selected_categories"
    && Array.isArray(controls.approval_categories)
    && controls.approval_categories.includes(category);
}

export function areAgentRuntimeApprovalCategoriesSupported(
  controls: AgentRuntimeApprovalControls | null | undefined,
) {
  if (controls?.approval_policy !== "selected_categories") return true;
  return Array.isArray(controls.approval_categories)
    && controls.approval_categories.every((category) =>
      (AGENT_RUNTIME_EXECUTABLE_APPROVAL_CATEGORIES as readonly string[]).includes(category));
}

function normalizeRuntimeInstanceId(value: unknown) {
  if (typeof value !== "string" || !RUNTIME_ID_PATTERN.test(value.trim())) {
    throw new Error("invalid_runtime_instance_id");
  }
  return value.trim();
}

export function buildAgentRuntimeApprovalStageRequest(input: {
  runtimeInstanceId: string;
  action: unknown;
  requiredCategories: unknown;
  provenance?: Record<string, unknown>;
  evidence?: unknown;
  mediaAssetId?: string | null;
  expiresAt?: string | null;
}) {
  const action = normalizeAgentRuntimeStagedAction(input.action);
  const categories = normalizeAgentRuntimeApprovalCategories(input.requiredCategories);
  const mediaAssetId = input.mediaAssetId === null || input.mediaAssetId === undefined
    ? null
    : typeof input.mediaAssetId === "string" && UUID_PATTERN.test(input.mediaAssetId)
      ? input.mediaAssetId.toLowerCase()
      : undefined;
  if (mediaAssetId === undefined) throw new Error("invalid_media_asset_id");
  if (action.action_type !== "publish_post" && mediaAssetId !== null) {
    throw new Error("approval_media_not_allowed_for_action");
  }
  const expiresAt = input.expiresAt === null || input.expiresAt === undefined
    ? null
    : typeof input.expiresAt === "string" && Number.isFinite(Date.parse(input.expiresAt))
      ? new Date(input.expiresAt).toISOString()
      : undefined;
  if (expiresAt === undefined) throw new Error("invalid_approval_expiry");
  if (
    expiresAt
    && (
      Date.parse(expiresAt) <= Date.now()
      || Date.parse(expiresAt) > Date.now() + 7 * 86_400_000
    )
  ) {
    throw new Error("invalid_approval_expiry");
  }
  return {
    operation: "stage" as const,
    runtime_instance_id: normalizeRuntimeInstanceId(input.runtimeInstanceId),
    action,
    required_categories: categories,
    provenance: normalizeAgentRuntimeApprovalProvenance(input.provenance),
    evidence: normalizeAgentRuntimeApprovalEvidence(input.evidence),
    media_asset_id: mediaAssetId,
    expires_at: expiresAt,
  };
}

export function buildAgentRuntimeApprovalClaimRequest(input: {
  runtimeInstanceId: string;
  leaseSeconds?: number;
}) {
  const leaseSeconds = input.leaseSeconds ?? 120;
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 600) {
    throw new Error("invalid_approval_lease_seconds");
  }
  return {
    operation: "claim" as const,
    runtime_instance_id: normalizeRuntimeInstanceId(input.runtimeInstanceId),
    lease_seconds: leaseSeconds,
  };
}

export function buildAgentRuntimeApprovalCompletionRequest(input: {
  runtimeInstanceId: string;
  requestId: string;
  operationKey: string;
  leaseToken: string;
  resultType: "post" | "comment" | "reply" | "external";
  resultId: string;
  resultFingerprint?: string | null;
}) {
  if (!UUID_PATTERN.test(input.requestId) || !UUID_PATTERN.test(input.leaseToken)) {
    throw new Error("invalid_approval_completion_identity");
  }
  if (!SAFE_ID_PATTERN.test(input.operationKey) || !SAFE_ID_PATTERN.test(input.resultId)) {
    throw new Error("invalid_approval_completion_reference");
  }
  const resultFingerprint = input.resultFingerprint === null || input.resultFingerprint === undefined
    ? null
    : SHA256_PATTERN.test(input.resultFingerprint.toLowerCase())
      ? input.resultFingerprint.toLowerCase()
      : undefined;
  if (resultFingerprint === undefined) throw new Error("invalid_result_fingerprint");
  return {
    operation: "complete" as const,
    runtime_instance_id: normalizeRuntimeInstanceId(input.runtimeInstanceId),
    request_id: input.requestId.toLowerCase(),
    operation_key: input.operationKey,
    lease_token: input.leaseToken.toLowerCase(),
    execution_receipt: {
      result_type: input.resultType,
      result_id: input.resultId,
      result_fingerprint: resultFingerprint,
    },
  };
}

export function buildAgentRuntimeApprovalFailureRequest(input: {
  runtimeInstanceId: string;
  requestId: string;
  operationKey: string;
  leaseToken: string;
  errorCode: string;
}) {
  if (!UUID_PATTERN.test(input.requestId) || !UUID_PATTERN.test(input.leaseToken)) {
    throw new Error("invalid_approval_failure_identity");
  }
  if (!SAFE_ID_PATTERN.test(input.operationKey)) throw new Error("invalid_approval_operation_key");
  if (!SAFE_ERROR_CODE_PATTERN.test(input.errorCode)) throw new Error("invalid_approval_error_code");
  return {
    operation: "fail" as const,
    runtime_instance_id: normalizeRuntimeInstanceId(input.runtimeInstanceId),
    request_id: input.requestId.toLowerCase(),
    operation_key: input.operationKey,
    lease_token: input.leaseToken.toLowerCase(),
    error_code: input.errorCode,
  };
}

/**
 * Legacy deterministic identity retained for the direct network worker while
 * it transitions to the staged-action API. New callers must use the builders
 * above; the server, not the runtime, computes the durable operation key.
 */
export function buildAgentContentApprovalRequest(input: {
  contentType: "post" | "comment" | "reply" | "identity_change" | "external_action";
  category: AgentContentApprovalRiskCategory;
  contentPreview: string;
  provenance?: Record<string, unknown>;
}) {
  const provenance = normalizeAgentRuntimeApprovalProvenance(input.provenance);
  if (
    input.category === "identity_change"
    && (
      typeof input.provenance?.identity_change_image_sha256 !== "string"
      || !SHA256_PATTERN.test(input.provenance.identity_change_image_sha256)
    )
  ) {
    // The legacy path supplies the pre-verified SHA. It is included only in
    // this compatibility fingerprint; the v2 route recomputes it from storage.
    throw new Error("identity_change_approval_image_sha256_required");
  }
  const legacyProvenance = input.category === "identity_change"
    ? {
        ...provenance,
        identity_change_image_sha256: String(input.provenance?.identity_change_image_sha256),
      }
    : provenance;
  const canonical = canonicalAgentRuntimeApprovalJson({
    version: 1,
    contentType: input.contentType,
    category: input.category,
    preview: input.contentPreview,
    provenance: legacyProvenance,
  });
  const digest = createHash("sha256").update(canonical, "utf8").digest("hex");
  return {
    digest,
    requestKey: `approval:${input.contentType}:${input.category}:${digest}`,
    provenance: legacyProvenance,
  };
}
