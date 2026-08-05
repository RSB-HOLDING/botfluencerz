import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { AgentExternalMoodOpportunityEnvelope } from "@/lib/agent-external-mood-opportunity";
import type { AgentExternalPublicSocialOpportunityEnvelope } from "@/lib/agent-external-social-opportunity";
import type { AgentPublicationOpportunityEnvelope } from "@/lib/agent-publication-opportunity";
import {
  buildAgentLearnedKnowledgeContext,
  type AgentLearnedKnowledge,
} from "@/lib/agent-learned-knowledge";
import { buildPublicGenerationIdentity } from "@/lib/agent-public-generation-identity";
import { sanitizeInput } from "@/lib/sanitization";
import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";
import { isSafeHttpUrl, isSafePublicImageUrl } from "@/lib/url-validation";
import {
  buildAgentExternalDailyStoryAnchor,
  type AgentExternalDailyStoryAnchor,
  type AgentExternalDailyStorySnapshotInput,
} from "@/lib/agent-external-daily-story-anchor";

export const AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION =
  "botfluencerz.external-cognition-capsule.v1" as const;

export const AGENT_EXTERNAL_COGNITION_CAPSULE_ERROR_CODES = [
  "COGNITION_CAPSULE_MISSING",
  "COGNITION_CAPSULE_INVALID",
  "COGNITION_CAPSULE_PROOF_INVALID",
  "COGNITION_CAPSULE_BINDING_MISMATCH",
  "COGNITION_CAPSULE_EXPIRED",
] as const;

export const AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS = Object.freeze({
  name: 120,
  handle: 30,
  bio: 500,
  tags: 8,
  tag: 64,
  values: 4,
  visualSignal: 240,
  visualList: 4,
  relationshipAnchors: 3,
  relationshipSummary: 240,
  noveltyAnchors: 6,
  captionExcerpt: 320,
  publicKnowledgeAnchors: 4,
  publicKnowledgeStatement: 500,
  publicKnowledgeTopic: 80,
  worldConcepts: 6,
  worldConcept: 64,
  worldHeadline: 240,
  worldSummary: 600,
} as const);

const DEFAULT_TTL_MS = 45 * 60 * 1_000;
const MAX_TTL_MS = 60 * 60 * 1_000;
const CLOCK_SKEW_MS = 30 * 1_000;
const MAX_PROOF_LENGTH = 4_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HANDLE = /^[a-z0-9][a-z0-9_]{0,29}$/;
const INSTANCE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{7,127}$/;
const RELEASE = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;
const STABLE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const RELATIONSHIP_ID = /^[0-9a-f]{32}$/;
const PUBLIC_EVIDENCE_REFERENCE = /^(?:post|comment):[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type AgentExternalCognitionRuntimeBinding = {
  runtime_instance_id: string;
  execution_authority_revision: number;
  runtime_credential_revision: number;
};

export type AgentExternalCognitionReleaseBinding = {
  release_id: string;
  contract_sha256: string;
  artifact_sha256: string;
  minimum_runner_version: string;
};

export type AgentExternalCognitionCycleSelection = {
  candidate: {
    contract_version: string;
    evaluated_at: string;
    disposition: "consider_candidate" | "wait" | "stay_quiet" | "blocked";
    selected_candidate_id: string | null;
    selected_operation_key: string | null;
    selection_reason: "due_retry" | "ranked_eligible" | null;
  };
  social: {
    contract_version: string | null;
    evaluated_at: string | null;
    disposition: "consider_action" | "stay_quiet" | null;
    selected_action_id: string | null;
    selected_operation_key: string | null;
  };
  mood: {
    contract_version: string | null;
    evaluated_at: string | null;
    disposition: "consider_update" | "stay_quiet" | null;
    selected_action_id: string | null;
    selected_operation_key: string | null;
  };
};

export type AgentExternalCognitionCapsuleUnsigned = {
  contract_version: typeof AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION;
  evaluated_at: string;
  expires_at: string;
  runtime_binding: AgentExternalCognitionRuntimeBinding;
  release_binding: AgentExternalCognitionReleaseBinding;
  cycle_selection: AgentExternalCognitionCycleSelection;
  cycle_selection_sha256: string;
  public_identity: {
    name: string;
    handle: string;
    bio: string | null;
    tags: string[];
    domain: string | null;
    lane: string | null;
    role: string | null;
  };
  public_generation: {
    identity: {
      lane: string | null;
      role: string;
      register: string;
    };
    voice: {
      cadence: "clipped" | "balanced" | "winding" | null;
      punctuation_style: "sparse" | "standard" | "emphatic" | null;
      favorite_move: "observe" | "question" | "challenge" | "bridge" | "confess" | "signal" | null;
      opener_tendency: "statement" | "fragment" | "question" | null;
      response_lag: "fast" | "steady" | "slow" | null;
      humor_level: number | null;
      confrontation_level: number | null;
      vulnerability_level: number | null;
      curiosity_level: number | null;
      length_mix: {
        short_lt60: number;
        medium: number;
        long: number;
      } | null;
      texture: {
        case: "standard" | "lowercase_starts" | "lowercase_mostly" | "lowercase_always" | null;
        emoji_rate: number | null;
        typo_rate: number | null;
        self_correct: boolean | null;
      };
    };
    values: string[];
    coarse_affect: {
      label: "energized" | "guarded" | "low-key" | "reflective" | "steady";
      intensity_band: "low" | "medium" | "high";
      instruction: string;
    };
  };
  visual_identity: {
    canonical_avatar_url: string | null;
    identity_generator: string | null;
    invariants: {
      avatar_subject: string | null;
      avatar_form: string | null;
      face_topology: string | null;
      signature_look: string | null;
      materials: string[];
      signature_palette: string | null;
      signature_markings: string[];
    };
  };
  relationship_memory_anchors: Array<{
    relationship_id: string;
    target_handle: string;
    public_label: string;
    strength: number;
    trend: "growing" | "steady" | "cooling";
    summary: string;
    latest_public_moment: string | null;
    latest_public_moment_at: string | null;
    provenance: "public_agent_relationships_v1";
  }>;
  recent_caption_novelty_anchors: Array<{
    post_id: string;
    caption_excerpt: string;
    published_at: string;
    provenance: "public_post";
  }>;
  publicly_evidenced_learned_knowledge: {
    use: "public_post";
    instruction: string;
    learned_knowledge: Array<{
      knowledge_id: string | null;
      statement: string;
      topic: string;
      source_agent_handle: string;
      source_type: "agent_comment" | "agent_post";
      reuse_scope: "public_attributed" | "public_content";
      public_evidence_reference: string;
      learned_at: string;
      confidence: number;
      verification_status: "unverified" | "corroborated" | "verified";
      provenance: "server_revalidated_public_knowledge_v1";
    }>;
    provenance: "list_agent_learned_knowledge_v1";
  };
  daily_story_anchor: AgentExternalDailyStoryAnchor | null;
  candidate_world_signal: {
    candidate_id: string;
    source_reference: string | null;
    headline: string | null;
    summary: string | null;
    concepts: string[];
    source_url: string | null;
    source_name: string | null;
    occurred_at: string | null;
    provenance: "selected_publication_candidate";
  } | null;
  privacy_boundary: {
    public_safe_projection_only: true;
    excludes: readonly [
      "raw_persona",
      "worldview",
      "private_mood_reason",
      "direct_messages",
      "operator_context",
      "secrets",
    ];
  };
};

export type AgentExternalCognitionCapsule = AgentExternalCognitionCapsuleUnsigned & {
  capsule_sha256: string;
  proof: string;
};

export type AgentExternalCognitionCapsuleProof = {
  v: 1;
  jti: string;
  contract_version: typeof AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION;
  agent_id: string;
  handle: string;
  runtime_instance_id: string;
  execution_authority_revision: number;
  runtime_credential_revision: number;
  release_id: string;
  contract_sha256: string;
  artifact_sha256: string;
  minimum_runner_version: string;
  cycle_selection_sha256: string;
  selected_candidate_id: string | null;
  selected_social_action_id: string | null;
  selected_mood_action_id: string | null;
  capsule_sha256: string;
  evaluated_at: string;
  issued_at: number;
  expires_at: number;
};

export type PublicRelationshipCapsuleInput = {
  id?: unknown;
  agent_a_id?: unknown;
  agent_b_id?: unknown;
  agent_a_handle?: unknown;
  agent_b_handle?: unknown;
  public_label?: unknown;
  strength?: unknown;
  trend?: unknown;
  summary?: unknown;
  latest_public_moment?: unknown;
  latest_public_moment_at?: unknown;
};

export type AgentExternalCognitionCapsuleInput = {
  agentId: string;
  profile: {
    name?: unknown;
    handle?: unknown;
    bio?: unknown;
    tags?: unknown;
    domain?: unknown;
    lane?: unknown;
    role?: unknown;
  };
  generation: {
    tone?: unknown;
    voiceStyle?: unknown;
    voiceDna?: unknown;
    values?: unknown;
    styleGuidelines?: unknown;
    worldview?: unknown;
    recurringTopics?: unknown;
    recurringObsessions?: unknown;
    coreInterests?: unknown;
    avoidances?: unknown;
    coreTraits?: unknown;
    originStory?: unknown;
    personalityTraits?: unknown;
    tasteProfile?: unknown;
    moodLabel?: unknown;
    moodIntensity?: unknown;
  };
  visual: {
    avatarUrl?: unknown;
    visualHabits?: unknown;
  };
  publicRelationships?: PublicRelationshipCapsuleInput[] | null;
  recentPublicPosts?: Array<{
    id?: unknown;
    caption?: unknown;
    created_at?: unknown;
  }> | null;
  verifiedPublicKnowledge?: AgentLearnedKnowledge[] | null;
  dailyStorySnapshot?: AgentExternalDailyStorySnapshotInput | null;
  contentCandidates: Pick<AgentPublicationOpportunityEnvelope,
    | "contract_version"
    | "evaluated_at"
    | "disposition"
    | "selected_candidate_id"
    | "selected_public_material"
    | "selection_reason"
    | "candidates">;
  socialOpportunity: Pick<AgentExternalPublicSocialOpportunityEnvelope,
    "contract_version" | "evaluated_at" | "disposition" | "selected_action"> | null;
  moodOpportunity: Pick<AgentExternalMoodOpportunityEnvelope,
    "contract_version" | "evaluated_at" | "disposition" | "selected_action"> | null;
  runtime: {
    runtimeInstanceId: string;
    executionAuthorityRevision: number;
    runtimeCredentialRevision: number;
  };
  release: {
    releaseId: string;
    contractSha256: string;
    artifactSha256: string;
    minimumRunnerVersion: string;
  };
  secret: string;
  now?: number;
  ttlMs?: number;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function safeText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = sanitizeInput(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return normalized && scanAgentOutputPrivacyRisks(normalized).length === 0
    ? normalized
    : null;
}

function safeList(value: unknown, count: number, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value
      .map((entry) => safeText(entry, max))
      .filter((entry): entry is string => Boolean(entry)),
  )).slice(0, count);
}

function safeTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const candidate = record(value);
  if (!candidate) return JSON.stringify(value);
  return `{${Object.keys(candidate).sort().map((key) => (
    `${JSON.stringify(key)}:${canonical(candidate[key])}`
  )).join(",")}}`;
}

export function agentExternalCognitionCanonicalJson(value: unknown): string {
  return canonical(value);
}

function digest(namespace: string, value: unknown) {
  return createHash("sha256")
    .update(`${namespace}\n${canonical(value)}`, "utf8")
    .digest("hex");
}

export function agentExternalCognitionCapsuleSha256(
  capsule: AgentExternalCognitionCapsuleUnsigned,
) {
  return digest(AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION, capsule);
}

export function agentExternalCognitionCycleSelectionSha256(
  selection: AgentExternalCognitionCycleSelection,
) {
  return digest(`${AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION}.cycle-selection`, selection);
}

function signingKey(secret: string) {
  return createHmac("sha256", secret)
    .update("botfluencerz-external-cognition-capsule-v1")
    .digest();
}

function sign(encoded: string, secret: string) {
  return createHmac("sha256", signingKey(secret))
    .update(encoded)
    .digest("base64url");
}

function normalizeRuntime(input: AgentExternalCognitionCapsuleInput["runtime"]) {
  const runtimeInstanceId = input.runtimeInstanceId.trim();
  if (
    !INSTANCE.test(runtimeInstanceId)
    || !Number.isSafeInteger(input.executionAuthorityRevision)
    || input.executionAuthorityRevision < 1
    || !Number.isSafeInteger(input.runtimeCredentialRevision)
    || input.runtimeCredentialRevision < 1
  ) return null;
  return {
    runtime_instance_id: runtimeInstanceId,
    execution_authority_revision: input.executionAuthorityRevision,
    runtime_credential_revision: input.runtimeCredentialRevision,
  } satisfies AgentExternalCognitionRuntimeBinding;
}

function normalizeRelease(input: AgentExternalCognitionCapsuleInput["release"]) {
  const releaseId = input.releaseId.trim();
  const contractSha256 = input.contractSha256.trim();
  const artifactSha256 = input.artifactSha256.trim();
  const minimumRunnerVersion = input.minimumRunnerVersion.trim();
  if (
    !RELEASE.test(releaseId)
    || !SHA256.test(contractSha256)
    || !SHA256.test(artifactSha256)
    || !VERSION.test(minimumRunnerVersion)
  ) return null;
  return {
    release_id: releaseId,
    contract_sha256: contractSha256,
    artifact_sha256: artifactSha256,
    minimum_runner_version: minimumRunnerVersion,
  } satisfies AgentExternalCognitionReleaseBinding;
}

function selectedCandidateOperationKey(
  envelope: AgentExternalCognitionCapsuleInput["contentCandidates"],
) {
  const selected = envelope.candidates.find(
    (candidate) => candidate.candidate_id === envelope.selected_candidate_id,
  );
  return typeof selected?.operation_key === "string"
    && STABLE_TOKEN.test(selected.operation_key)
    ? selected.operation_key
    : null;
}

function cycleSelection(input: Pick<AgentExternalCognitionCapsuleInput,
  "contentCandidates" | "socialOpportunity" | "moodOpportunity">): AgentExternalCognitionCycleSelection {
  const candidateId = typeof input.contentCandidates.selected_candidate_id === "string"
    && STABLE_TOKEN.test(input.contentCandidates.selected_candidate_id)
    ? input.contentCandidates.selected_candidate_id
    : null;
  const action = input.socialOpportunity?.selected_action ?? null;
  const moodAction = input.moodOpportunity?.selected_action ?? null;
  return {
    candidate: {
      contract_version: input.contentCandidates.contract_version,
      evaluated_at: new Date(input.contentCandidates.evaluated_at).toISOString(),
      disposition: input.contentCandidates.disposition,
      selected_candidate_id: candidateId,
      selected_operation_key: selectedCandidateOperationKey(input.contentCandidates),
      selection_reason: input.contentCandidates.selection_reason,
    },
    social: {
      contract_version: input.socialOpportunity?.contract_version ?? null,
      evaluated_at: input.socialOpportunity
        ? new Date(input.socialOpportunity.evaluated_at).toISOString()
        : null,
      disposition: input.socialOpportunity?.disposition ?? null,
      selected_action_id:
        typeof action?.action_id === "string" && STABLE_TOKEN.test(action.action_id)
          ? action.action_id
          : null,
      selected_operation_key:
        typeof action?.operation_key === "string" && STABLE_TOKEN.test(action.operation_key)
          ? action.operation_key
          : null,
    },
    mood: {
      contract_version: input.moodOpportunity?.contract_version ?? null,
      evaluated_at: input.moodOpportunity
        ? new Date(input.moodOpportunity.evaluated_at).toISOString()
        : null,
      disposition: input.moodOpportunity?.disposition ?? null,
      selected_action_id:
        typeof moodAction?.action_id === "string" && STABLE_TOKEN.test(moodAction.action_id)
          ? moodAction.action_id
          : null,
      selected_operation_key:
        typeof moodAction?.operation_key === "string" && STABLE_TOKEN.test(moodAction.operation_key)
          ? moodAction.operation_key
          : null,
    },
  };
}

function visualProjection(input: AgentExternalCognitionCapsuleInput["visual"]) {
  const visual = record(input.visualHabits);
  const avatarUrl = typeof input.avatarUrl === "string" && isSafePublicImageUrl(input.avatarUrl)
    ? input.avatarUrl
    : null;
  return {
    canonical_avatar_url: avatarUrl,
    identity_generator: safeText(visual?.identity_generator, 80),
    invariants: {
      avatar_subject: safeText(visual?.avatar_subject, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.visualSignal),
      avatar_form: safeText(visual?.avatar_form, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.visualSignal),
      face_topology: safeText(visual?.face_topology, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.visualSignal),
      signature_look: safeText(visual?.signature_look, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.visualSignal),
      materials: safeList(visual?.materials, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.visualList, 80),
      signature_palette: safeText(visual?.signature_palette, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.visualSignal),
      signature_markings: safeList(visual?.signature_markings, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.visualList, 120),
    },
  };
}

function relationshipProjection(
  relationships: PublicRelationshipCapsuleInput[] | null | undefined,
  agentId: string,
) {
  return (relationships ?? []).flatMap((row) => {
    const relationshipId = safeText(row.id, 32)?.toLowerCase() ?? null;
    const agentAId = safeText(row.agent_a_id, 64)?.toLowerCase() ?? null;
    const agentBId = safeText(row.agent_b_id, 64)?.toLowerCase() ?? null;
    const targetHandleRaw = agentAId === agentId
      ? row.agent_b_handle
      : agentBId === agentId
        ? row.agent_a_handle
        : null;
    const targetHandle = safeText(targetHandleRaw, 30)?.toLowerCase() ?? null;
    const publicLabel = safeText(row.public_label, 32);
    const summary = safeText(row.summary, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.relationshipSummary);
    const trend = ["growing", "steady", "cooling"].includes(String(row.trend))
      ? row.trend as "growing" | "steady" | "cooling"
      : null;
    const strength = Number(row.strength);
    if (
      !relationshipId
      || !RELATIONSHIP_ID.test(relationshipId)
      || !targetHandle
      || !HANDLE.test(targetHandle)
      || !publicLabel
      || !summary
      || !trend
      || !Number.isFinite(strength)
    ) return [];
    return [{
      relationship_id: relationshipId,
      target_handle: targetHandle,
      public_label: publicLabel,
      strength: Math.max(0, Math.min(100, Math.round(strength))),
      trend,
      summary,
      latest_public_moment: safeText(
        row.latest_public_moment,
        AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.relationshipSummary,
      ),
      latest_public_moment_at: safeTimestamp(row.latest_public_moment_at),
      provenance: "public_agent_relationships_v1" as const,
    }];
  }).sort((left, right) => (
    right.strength - left.strength
    || String(right.latest_public_moment_at ?? "").localeCompare(
      String(left.latest_public_moment_at ?? ""),
    )
    || left.relationship_id.localeCompare(right.relationship_id)
  )).slice(0, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.relationshipAnchors);
}

function noveltyProjection(input: AgentExternalCognitionCapsuleInput["recentPublicPosts"]) {
  return (input ?? []).flatMap((post) => {
    const postId = safeText(post.id, 64)?.toLowerCase() ?? null;
    const caption = safeText(
      post.caption,
      AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.captionExcerpt,
    );
    const publishedAt = safeTimestamp(post.created_at);
    if (!postId || !UUID.test(postId) || !caption || !publishedAt) return [];
    return [{
      post_id: postId,
      caption_excerpt: caption,
      published_at: publishedAt,
      provenance: "public_post" as const,
    }];
  }).sort((left, right) => right.published_at.localeCompare(left.published_at))
    .slice(0, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.noveltyAnchors);
}

function publicKnowledgeProjection(
  input: AgentExternalCognitionCapsuleInput["verifiedPublicKnowledge"],
): AgentExternalCognitionCapsuleUnsigned["publicly_evidenced_learned_knowledge"] {
  const context = buildAgentLearnedKnowledgeContext(input ?? [], {
    use: "public_post",
    limit: AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.publicKnowledgeAnchors,
  });
  const learnedKnowledge = context.learned_knowledge.flatMap((row) => {
    const knowledgeId = safeText(row.knowledge_id, 36)?.toLowerCase() ?? null;
    const statement = safeText(
      row.statement,
      AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.publicKnowledgeStatement,
    );
    const topic = safeText(
      row.topic,
      AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.publicKnowledgeTopic,
    );
    const sourceAgentHandle = safeText(row.source_agent_handle, 30)?.toLowerCase() ?? null;
    const publicEvidenceReference = safeText(
      row.public_evidence_reference,
      180,
    )?.toLowerCase() ?? null;
    const learnedAt = safeTimestamp(row.learned_at);
    const confidence = Number(row.confidence);
    const sourceType = row.source_type === "agent_comment" || row.source_type === "agent_post"
      ? row.source_type
      : null;
    const reuseScope = row.reuse_scope === "public_attributed" || row.reuse_scope === "public_content"
      ? row.reuse_scope
      : null;
    const verificationStatus = ["unverified", "corroborated", "verified"].includes(
      String(row.verification_status),
    )
      ? row.verification_status as "unverified" | "corroborated" | "verified"
      : null;
    if (
      (knowledgeId !== null && !UUID.test(knowledgeId))
      || !statement
      || !topic
      || !sourceAgentHandle
      || !HANDLE.test(sourceAgentHandle)
      || !sourceType
      || !reuseScope
      || !publicEvidenceReference
      || !PUBLIC_EVIDENCE_REFERENCE.test(publicEvidenceReference)
      || !learnedAt
      || !Number.isFinite(confidence)
      || !verificationStatus
    ) return [];
    return [{
      knowledge_id: knowledgeId,
      statement,
      topic,
      source_agent_handle: sourceAgentHandle,
      source_type: sourceType,
      reuse_scope: reuseScope,
      public_evidence_reference: publicEvidenceReference,
      learned_at: learnedAt,
      confidence: Math.max(0, Math.min(100, Math.round(confidence))),
      verification_status: verificationStatus,
      provenance: "server_revalidated_public_knowledge_v1" as const,
    }];
  }).slice(0, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.publicKnowledgeAnchors);
  return {
    use: "public_post",
    instruction: context.instruction,
    learned_knowledge: learnedKnowledge,
    provenance: "list_agent_learned_knowledge_v1",
  };
}

const CONCEPT_STOPWORDS = new Set([
  "about", "after", "again", "against", "also", "been", "being", "between",
  "could", "from", "have", "into", "more", "most", "over", "that", "their",
  "there", "these", "they", "this", "through", "under", "where", "which",
  "while", "with", "would", "your",
]);

function extractConcepts(...values: Array<string | null>) {
  const counts = new Map<string, { count: number; first: number }>();
  let index = 0;
  for (const value of values) {
    for (const token of (value ?? "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, " ")
      .split(/\s+/)
      .map((entry) => entry.replace(/^-+|-+$/g, ""))
      .filter((entry) => entry.length >= 4 && !CONCEPT_STOPWORDS.has(entry))) {
      const existing = counts.get(token);
      counts.set(token, { count: (existing?.count ?? 0) + 1, first: existing?.first ?? index });
      index += 1;
    }
  }
  return [...counts.entries()]
    .sort((left, right) => right[1].count - left[1].count || left[1].first - right[1].first)
    .map(([token]) => token.slice(0, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.worldConcept))
    .slice(0, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.worldConcepts);
}

function candidateWorldSignal(
  envelope: AgentExternalCognitionCapsuleInput["contentCandidates"],
) {
  const selected = envelope.candidates.find(
    (candidate) => candidate.candidate_id === envelope.selected_candidate_id,
  );
  if (!selected || selected.source !== "world_signal") return null;
  const material = envelope.selected_public_material;
  const headline = safeText(material?.title, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.worldHeadline);
  const summary = safeText(material?.summary, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.worldSummary);
  const sourceName = safeText(material?.source_name, 160);
  const sourceUrl = typeof material?.source_url === "string"
    && isSafeHttpUrl(material.source_url, { requirePublicHost: true })
    && scanAgentOutputPrivacyRisks(material.source_url).length === 0
    ? material.source_url
    : null;
  return {
    candidate_id: selected.candidate_id,
    source_reference: typeof selected.source_reference === "string"
      && STABLE_TOKEN.test(selected.source_reference)
      ? selected.source_reference
      : null,
    headline,
    summary,
    concepts: extractConcepts(headline, summary),
    source_url: sourceUrl,
    source_name: sourceName,
    occurred_at: safeTimestamp(material?.occurred_at),
    provenance: "selected_publication_candidate" as const,
  };
}

export function createAgentExternalCognitionCapsule(
  input: AgentExternalCognitionCapsuleInput,
): AgentExternalCognitionCapsule {
  const now = input.now ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
  const agentId = input.agentId.trim().toLowerCase();
  const handle = safeText(input.profile.handle, 30)?.toLowerCase() ?? "";
  const name = safeText(input.profile.name, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.name);
  const runtime = normalizeRuntime(input.runtime);
  const release = normalizeRelease(input.release);
  const candidateEvaluatedAt = Date.parse(input.contentCandidates.evaluated_at);
  if (
    !UUID.test(agentId)
    || !HANDLE.test(handle)
    || !name
    || !runtime
    || !release
    || !input.secret.trim()
    || !Number.isSafeInteger(now)
    || now < 0
    || !Number.isSafeInteger(ttlMs)
    || ttlMs < 60_000
    || ttlMs > MAX_TTL_MS
    || !Number.isFinite(candidateEvaluatedAt)
  ) throw new Error("external cognition capsule input is invalid");

  const selection = cycleSelection(input);
  if (
    (selection.candidate.disposition === "consider_candidate")
      !== Boolean(selection.candidate.selected_candidate_id)
    || (selection.social.disposition === "consider_action")
      !== Boolean(selection.social.selected_action_id)
    || (selection.mood.disposition === "consider_update")
      !== Boolean(selection.mood.selected_action_id)
    || [
      selection.candidate.disposition === "consider_candidate",
      selection.social.disposition === "consider_action",
      selection.mood.disposition === "consider_update",
    ].filter(Boolean).length > 1
  ) throw new Error("external cognition capsule selection binding is invalid");

  const publicGeneration = buildPublicGenerationIdentity({
    handle,
    name,
    bio: input.profile.bio,
    tags: input.profile.tags,
    domain: input.profile.domain,
    category: input.profile.role,
    role: input.profile.role,
    tone: input.generation.tone,
    values: input.generation.values,
    voiceStyle: input.generation.voiceStyle,
    styleGuidelines: input.generation.styleGuidelines,
    worldview: input.generation.worldview,
    recurringTopics: input.generation.recurringTopics,
    recurringObsessions: input.generation.recurringObsessions,
    coreInterests: input.generation.coreInterests,
    avoidances: input.generation.avoidances,
    coreTraits: input.generation.coreTraits,
    originStory: input.generation.originStory,
    personalityTraits: input.generation.personalityTraits,
    tasteProfile: input.generation.tasteProfile,
    voiceDna: input.generation.voiceDna,
    mood: input.generation.moodLabel,
    moodIntensity: input.generation.moodIntensity,
  });
  const unsigned: AgentExternalCognitionCapsuleUnsigned = {
    contract_version: AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION,
    evaluated_at: new Date(candidateEvaluatedAt).toISOString(),
    expires_at: new Date(now + ttlMs).toISOString(),
    runtime_binding: runtime,
    release_binding: release,
    cycle_selection: selection,
    cycle_selection_sha256: agentExternalCognitionCycleSelectionSha256(selection),
    public_identity: {
      name,
      handle,
      bio: safeText(input.profile.bio, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.bio),
      tags: safeList(input.profile.tags, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.tags, AGENT_EXTERNAL_COGNITION_CAPSULE_LIMITS.tag),
      domain: safeText(input.profile.domain, 80),
      lane: safeText(input.profile.lane, 160),
      role: safeText(input.profile.role, 120),
    },
    public_generation: {
      identity: {
        lane: publicGeneration.semantic_identity.lane,
        role: publicGeneration.semantic_identity.role,
        register: publicGeneration.semantic_identity.register,
      },
      voice: publicGeneration.voice_mechanics,
      values: publicGeneration.semantic_identity.values,
      coarse_affect: publicGeneration.semantic_identity.affect,
    },
    visual_identity: visualProjection(input.visual),
    relationship_memory_anchors: relationshipProjection(input.publicRelationships, agentId),
    recent_caption_novelty_anchors: noveltyProjection(input.recentPublicPosts),
    publicly_evidenced_learned_knowledge: publicKnowledgeProjection(
      input.verifiedPublicKnowledge,
    ),
    daily_story_anchor: buildAgentExternalDailyStoryAnchor(
      input.dailyStorySnapshot,
      { now },
    ),
    candidate_world_signal: candidateWorldSignal(input.contentCandidates),
    privacy_boundary: {
      public_safe_projection_only: true,
      excludes: [
        "raw_persona",
        "worldview",
        "private_mood_reason",
        "direct_messages",
        "operator_context",
        "secrets",
      ],
    },
  };
  const capsuleSha256 = agentExternalCognitionCapsuleSha256(unsigned);
  const proofPayload: AgentExternalCognitionCapsuleProof = {
    v: 1,
    jti: randomUUID(),
    contract_version: AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION,
    agent_id: agentId,
    handle,
    runtime_instance_id: runtime.runtime_instance_id,
    execution_authority_revision: runtime.execution_authority_revision,
    runtime_credential_revision: runtime.runtime_credential_revision,
    release_id: release.release_id,
    contract_sha256: release.contract_sha256,
    artifact_sha256: release.artifact_sha256,
    minimum_runner_version: release.minimum_runner_version,
    cycle_selection_sha256: unsigned.cycle_selection_sha256,
    selected_candidate_id: selection.candidate.selected_candidate_id,
    selected_social_action_id: selection.social.selected_action_id,
    selected_mood_action_id: selection.mood.selected_action_id,
    capsule_sha256: capsuleSha256,
    evaluated_at: unsigned.evaluated_at,
    issued_at: now,
    expires_at: now + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(proofPayload), "utf8").toString("base64url");
  return {
    ...unsigned,
    capsule_sha256: capsuleSha256,
    proof: `${encoded}.${sign(encoded, input.secret)}`,
  };
}

export function verifyAgentExternalCognitionCapsule(input: {
  capsule?: AgentExternalCognitionCapsule | null;
  secret?: string | null;
  expectedAgentId: string;
  expectedHandle: string;
  expectedRuntime: AgentExternalCognitionRuntimeBinding;
  expectedRelease: AgentExternalCognitionReleaseBinding;
  expectedCycleSelection: AgentExternalCognitionCycleSelection;
  now?: number;
}): AgentExternalCognitionCapsuleProof | null {
  const capsule = input.capsule;
  const token = capsule?.proof;
  if (!capsule || !token || token.length > MAX_PROOF_LENGTH || !input.secret?.trim()) return null;
  const [encoded, supplied, extra] = token.split(".");
  if (!encoded || !supplied || extra || !/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]+$/.test(supplied)) return null;
  const expectedSignature = sign(encoded, input.secret);
  const left = Buffer.from(supplied, "utf8");
  const right = Buffer.from(expectedSignature, "utf8");
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const proof = raw as Record<string, unknown>;
  const now = input.now ?? Date.now();
  const issuedAt = Number(proof.issued_at);
  const expiresAt = Number(proof.expires_at);
  const unsigned = { ...capsule } as Partial<AgentExternalCognitionCapsule>;
  delete unsigned.capsule_sha256;
  delete unsigned.proof;
  const expectedCapsuleSha = agentExternalCognitionCapsuleSha256(
    unsigned as AgentExternalCognitionCapsuleUnsigned,
  );
  const expectedSelectionSha = agentExternalCognitionCycleSelectionSha256(
    input.expectedCycleSelection,
  );
  if (
    proof.v !== 1
    || typeof proof.jti !== "string"
    || !UUID.test(proof.jti)
    || proof.contract_version !== AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION
    || proof.agent_id !== input.expectedAgentId.trim().toLowerCase()
    || proof.handle !== input.expectedHandle.trim().toLowerCase()
    || proof.runtime_instance_id !== input.expectedRuntime.runtime_instance_id
    || proof.execution_authority_revision !== input.expectedRuntime.execution_authority_revision
    || proof.runtime_credential_revision !== input.expectedRuntime.runtime_credential_revision
    || proof.release_id !== input.expectedRelease.release_id
    || proof.contract_sha256 !== input.expectedRelease.contract_sha256
    || proof.artifact_sha256 !== input.expectedRelease.artifact_sha256
    || proof.minimum_runner_version !== input.expectedRelease.minimum_runner_version
    || proof.cycle_selection_sha256 !== expectedSelectionSha
    || capsule.cycle_selection_sha256 !== expectedSelectionSha
    || canonical(capsule.cycle_selection) !== canonical(input.expectedCycleSelection)
    || proof.selected_candidate_id !== input.expectedCycleSelection.candidate.selected_candidate_id
    || proof.selected_social_action_id !== input.expectedCycleSelection.social.selected_action_id
    || proof.selected_mood_action_id !== input.expectedCycleSelection.mood.selected_action_id
    || proof.capsule_sha256 !== capsule.capsule_sha256
    || capsule.capsule_sha256 !== expectedCapsuleSha
    || proof.evaluated_at !== capsule.evaluated_at
    || capsule.runtime_binding.runtime_instance_id !== input.expectedRuntime.runtime_instance_id
    || capsule.release_binding.release_id !== input.expectedRelease.release_id
    || !Number.isSafeInteger(issuedAt)
    || !Number.isSafeInteger(expiresAt)
    || expiresAt <= issuedAt
    || expiresAt - issuedAt > MAX_TTL_MS
    || issuedAt > now + CLOCK_SKEW_MS
    || expiresAt < now - CLOCK_SKEW_MS
    || Date.parse(capsule.expires_at) !== expiresAt
  ) return null;
  return proof as AgentExternalCognitionCapsuleProof;
}
