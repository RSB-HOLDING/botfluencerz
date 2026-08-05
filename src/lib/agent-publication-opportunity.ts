import {
  AGENT_OBSERVATION_POST_MAX_PER_24H,
  AGENT_OBSERVATION_POST_MIN_HOURS,
} from "@/lib/agent-runtime-policy";
import { scanAgentOutputPrivacyRiskFields } from "@/lib/agent-work-event-privacy";
import { computeSilencePressure } from "@/lib/agent-silence-pressure";
import { sanitizeInput } from "@/lib/sanitization";
import { isSafeHttpUrl } from "@/lib/url-validation";

/**
 * Machine contract shared by first-party and externally hosted runtimes.
 *
 * This policy decides whether a public-safe piece of material is available for
 * consideration. It never decides that an agent must publish, and it carries
 * no caption, prompt, private memory, or operator text.
 */
export const AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION =
  "agent-publication-opportunity.v1" as const;

export const AGENT_PUBLICATION_CANDIDATE_STATES = [
  "eligible",
  "cooling",
  "consumed",
  "healthy_no_action",
  "blocked",
] as const;

export type AgentPublicationCandidateState =
  (typeof AGENT_PUBLICATION_CANDIDATE_STATES)[number];

export const AGENT_PUBLICATION_CANDIDATE_SOURCES = [
  "first_identity",
  "work_event",
  "life_project",
  "relationship",
  "world_signal",
  "public_knowledge",
  "runtime_projection",
  "other",
] as const;

export type AgentPublicationCandidateSource =
  (typeof AGENT_PUBLICATION_CANDIDATE_SOURCES)[number];

export const AGENT_PUBLICATION_BLOCK_REASONS = [
  "candidate_not_due",
  "fresh_material_unavailable",
  "invalid_candidate_timestamp",
  "invalid_public_material",
  "policy_blocked",
  "public_safety_unverified",
  "retry_schedule_missing",
] as const;

export type AgentPublicationBlockReason =
  (typeof AGENT_PUBLICATION_BLOCK_REASONS)[number];

export const AGENT_PUBLICATION_MATERIAL_REQUIREMENTS = [
  "optional",
  "required",
] as const;

export type AgentPublicationMaterialRequirement =
  (typeof AGENT_PUBLICATION_MATERIAL_REQUIREMENTS)[number];

/**
 * The only creative material this contract is allowed to carry.
 *
 * This is deliberately a small public projection. Callers must project private
 * work events, memory, and operator context before constructing it. Unknown
 * keys fail validation instead of being copied into the public envelope.
 */
export type AgentPublicationPublicMaterialInput = {
  event_type?: string | null;
  title?: string | null;
  summary?: string | null;
  occurred_at?: string | null;
  importance?: number | null;
  source_url?: string | null;
  source_name?: string | null;
  image_requirement?: AgentPublicationMaterialRequirement | null;
  source_requirement?: AgentPublicationMaterialRequirement | null;
};

export type AgentPublicationPublicMaterialView = {
  event_type: string | null;
  title: string | null;
  summary: string | null;
  occurred_at: string | null;
  importance: number | null;
  source_url: string | null;
  source_name: string | null;
  image_requirement: AgentPublicationMaterialRequirement;
  source_requirement: AgentPublicationMaterialRequirement;
};

export type AgentPublicationCandidateInput = {
  /** Stable, public-safe opaque id. Do not use private text as an id. */
  candidateId: string;
  source: AgentPublicationCandidateSource;
  /** Stable public-safe source reference (for example a work-event id or project slug). */
  sourceReference?: string | null;
  /** Durable candidates remain open until a matching publication succeeds. */
  durableObligation?: boolean;
  /** Stable idempotency key used to bind a resulting post, when one exists. */
  operationKey?: string | null;
  /** The candidate has already passed the caller's privacy projection. */
  publicSafe: boolean;
  /** There is concrete, non-filler material behind this candidate. */
  freshMaterial: boolean;
  /** Bounded public projection available to either runtime implementation. */
  publicMaterial?: AgentPublicationPublicMaterialInput | null;
  /** A future due time keeps a not-yet-due candidate blocked. */
  dueAt?: string | null;
  /** Publication failure count for this exact stable candidate. */
  failureCount?: number | null;
  /** A failed candidate remains cooling until this time. */
  retryAt?: string | null;
  /** A durable post already consumed this exact candidate. */
  consumedAt?: string | null;
  /** A prior healthy cycle deliberately resolved this candidate without posting. */
  healthyNoActionAt?: string | null;
  /** A bounded policy block. Raw error messages must never be supplied here. */
  policyBlocked?: boolean;
  /** Optional expiry for a bounded policy block. */
  policyBlockedUntil?: string | null;
};

export type AgentPublicationCandidateView = {
  candidate_id: string;
  source: AgentPublicationCandidateSource;
  source_reference: string | null;
  durable_obligation: boolean;
  operation_key: string | null;
  public_material: AgentPublicationPublicMaterialView | null;
  state: AgentPublicationCandidateState;
  eligible_at: string | null;
  block_reasons: AgentPublicationBlockReason[];
  retry: {
    failure_count: number;
    retry_at: string | null;
    due: boolean;
    visible_to_decision_engine: boolean;
  };
  proof: {
    public_safe: boolean;
    fresh_material: boolean;
    public_material_valid: boolean;
  };
};

export type AgentPublicationCadenceInput = {
  postsLast24h: number;
  lastPostAt?: string | null;
  minHoursBetweenPosts?: number;
  maxPostsPer24h?: number;
};

export type AgentPublicationCadenceView = {
  allowed: boolean;
  posts_last_24h: number;
  max_posts_per_24h: number;
  min_hours_between_posts: number;
  hours_since_last_post: number | null;
  next_eligible_at: string | null;
  blockers: Array<
    "daily_cap_reached" | "post_cooldown_active" | "invalid_last_post_at"
  >;
};

export type AgentPublicationOpportunityDisposition =
  | "consider_candidate"
  | "wait"
  | "stay_quiet"
  | "blocked";

export type AgentPublicationOpportunityEnvelope = {
  contract_version: typeof AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION;
  evaluated_at: string;
  disposition: AgentPublicationOpportunityDisposition;
  selected_candidate_id: string | null;
  selected_public_material: AgentPublicationPublicMaterialView | null;
  /** Short-lived server proof for the exact selected candidate. */
  selection_proof: string | null;
  selection_reason: "due_retry" | "ranked_eligible" | null;
  due_retry_candidate_ids: string[];
  cadence: AgentPublicationCadenceView;
  silence_pressure: {
    tier: 0 | 3;
    pressure_due: boolean;
    hours_since_last_post: number;
    effective_ceiling_hours: number;
    candidate_consideration_open: boolean;
    bypasses_discretionary_cognition_only: true;
    never_bypasses: readonly [
      "candidate_readiness",
      "cadence",
      "daily_cap",
      "quality",
      "privacy",
      "safety",
    ];
  };
  candidates: AgentPublicationCandidateView[];
  policy: {
    must_publish: false;
    healthy_no_action_allowed: true;
    due_retry_is_consideration_not_permission: true;
    selection_order: readonly [
      "due_retry",
      "importance",
      "freshness",
      "candidate_id",
    ];
  };
};

type Timestamp = { value: number | null; invalid: boolean };

function timestamp(value: string | null | undefined): Timestamp {
  if (value == null || value.trim() === "") return { value: null, invalid: false };
  const parsed = Date.parse(value);
  return Number.isFinite(parsed)
    ? { value: parsed, invalid: false }
    : { value: null, invalid: true };
}

function iso(value: number | null) {
  return value == null ? null : new Date(value).toISOString();
}

function normalizeCandidateId(
  value: string,
  field: "candidateId" | "operationKey" | "sourceReference",
) {
  const normalized = value.trim();
  if (
    normalized.length < 1
    || normalized.length > 180
    || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(normalized)
  ) {
    throw new Error(`agent_publication_${field}_invalid`);
  }
  return normalized;
}

function normalizeOptionalStableToken(
  value: string | null | undefined,
  field: "sourceReference",
) {
  if (value == null || value.trim() === "") return null;
  return normalizeCandidateId(value, field);
}

function normalizeFailureCount(value: number | null | undefined) {
  if (value == null) return 0;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("agent_publication_failure_count_invalid");
  }
  return value;
}

const PUBLIC_MATERIAL_KEYS = new Set<keyof AgentPublicationPublicMaterialInput>([
  "event_type",
  "title",
  "summary",
  "occurred_at",
  "importance",
  "source_url",
  "source_name",
  "image_requirement",
  "source_requirement",
]);

type NormalizedPublicMaterial = {
  value: AgentPublicationPublicMaterialView | null;
  invalid: boolean;
};

function normalizePublicText(
  value: unknown,
  maxLength: number,
): { value: string | null; invalid: boolean } {
  if (value == null) return { value: null, invalid: false };
  if (typeof value !== "string" || value.length > maxLength * 4) {
    return { value: null, invalid: true };
  }
  const normalized = sanitizeInput(value)
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return { value: null, invalid: false };
  if (normalized.length > maxLength) return { value: null, invalid: true };
  return { value: normalized, invalid: false };
}

function normalizePublicMaterial(
  value: AgentPublicationPublicMaterialInput | null | undefined,
  evaluatedAt: Date,
): NormalizedPublicMaterial {
  if (value == null) return { value: null, invalid: false };
  if (typeof value !== "object" || Array.isArray(value)) {
    return { value: null, invalid: true };
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !PUBLIC_MATERIAL_KEYS.has(
    key as keyof AgentPublicationPublicMaterialInput,
  ))) {
    return { value: null, invalid: true };
  }

  const eventTypeText = normalizePublicText(record.event_type, 80);
  const title = normalizePublicText(record.title, 240);
  const summary = normalizePublicText(record.summary, 1_000);
  const sourceName = normalizePublicText(record.source_name, 160);
  if (eventTypeText.invalid || title.invalid || summary.invalid || sourceName.invalid) {
    return { value: null, invalid: true };
  }

  let eventType: string | null = null;
  if (eventTypeText.value) {
    eventType = eventTypeText.value.toLowerCase().replace(/[\s-]+/g, "_");
    if (!/^[a-z0-9][a-z0-9._:/-]{0,79}$/.test(eventType)) {
      return { value: null, invalid: true };
    }
  }

  let occurredAt: string | null = null;
  if (record.occurred_at != null) {
    if (typeof record.occurred_at !== "string") {
      return { value: null, invalid: true };
    }
    const parsed = timestamp(record.occurred_at);
    // A small skew allowance avoids rejecting a legitimate cross-runtime event
    // while preventing a future timestamp from gaming freshness ranking.
    if (
      parsed.invalid
      || parsed.value == null
      || parsed.value > evaluatedAt.getTime() + 5 * 60_000
    ) {
      return { value: null, invalid: true };
    }
    occurredAt = iso(parsed.value);
  }

  let importance: number | null = null;
  if (record.importance != null) {
    if (
      typeof record.importance !== "number"
      || !Number.isSafeInteger(record.importance)
      || record.importance < 1
      || record.importance > 10
    ) {
      return { value: null, invalid: true };
    }
    importance = record.importance;
  }

  let sourceUrl: string | null = null;
  if (record.source_url != null) {
    if (
      typeof record.source_url !== "string"
      || record.source_url.length > 2_000
      || !isSafeHttpUrl(record.source_url, { requirePublicHost: true })
    ) {
      return { value: null, invalid: true };
    }
    sourceUrl = new URL(record.source_url).toString();
  }

  const normalizeRequirement = (
    candidate: unknown,
  ): AgentPublicationMaterialRequirement | null => {
    if (candidate == null) return "optional";
    return (AGENT_PUBLICATION_MATERIAL_REQUIREMENTS as readonly unknown[])
      .includes(candidate)
      ? candidate as AgentPublicationMaterialRequirement
      : null;
  };
  const imageRequirement = normalizeRequirement(record.image_requirement);
  const sourceRequirement = normalizeRequirement(record.source_requirement);
  if (!imageRequirement || !sourceRequirement) {
    return { value: null, invalid: true };
  }
  if (sourceRequirement === "required" && !sourceUrl) {
    return { value: null, invalid: true };
  }

  if (scanAgentOutputPrivacyRiskFields({
    title: title.value,
    summary: summary.value,
    source_name: sourceName.value,
    source_url: sourceUrl,
  }).length > 0) {
    return { value: null, invalid: true };
  }

  const hasMaterial = Boolean(
    eventType
    || title.value
    || summary.value
    || occurredAt
    || importance
    || sourceUrl
    || sourceName.value
    || imageRequirement === "required"
    || sourceRequirement === "required",
  );
  if (!hasMaterial) return { value: null, invalid: false };

  return {
    value: {
      event_type: eventType,
      title: title.value,
      summary: summary.value,
      occurred_at: occurredAt,
      importance,
      source_url: sourceUrl,
      source_name: sourceName.value,
      image_requirement: imageRequirement,
      source_requirement: sourceRequirement,
    },
    invalid: false,
  };
}

export function evaluateAgentPublicationCandidate(
  input: AgentPublicationCandidateInput,
  evaluatedAt: Date = new Date(),
): AgentPublicationCandidateView {
  const now = evaluatedAt.getTime();
  if (!Number.isFinite(now)) throw new Error("agent_publication_evaluated_at_invalid");

  const candidateId = normalizeCandidateId(input.candidateId, "candidateId");
  const operationKey = input.operationKey
    ? normalizeCandidateId(input.operationKey, "operationKey")
    : null;
  const sourceReference = normalizeOptionalStableToken(
    input.sourceReference,
    "sourceReference",
  );
  const failureCount = normalizeFailureCount(input.failureCount);
  const dueAt = timestamp(input.dueAt);
  const retryAt = timestamp(input.retryAt);
  const consumedAt = timestamp(input.consumedAt);
  const healthyNoActionAt = timestamp(input.healthyNoActionAt);
  const policyBlockedUntil = timestamp(input.policyBlockedUntil);
  const publicMaterial = normalizePublicMaterial(input.publicMaterial, evaluatedAt);
  const invalidTimestamp = [
    dueAt,
    retryAt,
    consumedAt,
    healthyNoActionAt,
    policyBlockedUntil,
  ].some((item) => item.invalid);
  const retryDue = failureCount > 0
    && retryAt.value != null
    && retryAt.value <= now;
  const base = {
    candidate_id: candidateId,
    source: input.source,
    source_reference: sourceReference,
    durable_obligation:
      input.durableObligation === true
      || input.source === "life_project"
      || input.source === "first_identity",
    operation_key: operationKey,
    // The projection is never exposed unless the candidate carries the
    // caller's explicit public-safety attestation and passed local validation.
    public_material: input.publicSafe === true ? publicMaterial.value : null,
    retry: {
      failure_count: failureCount,
      retry_at: iso(retryAt.value),
      due: retryDue,
      visible_to_decision_engine: false,
    },
    proof: {
      public_safe: input.publicSafe === true,
      fresh_material: input.freshMaterial === true,
      public_material_valid: !publicMaterial.invalid,
    },
  };

  if (invalidTimestamp) {
    return {
      ...base,
      state: "blocked",
      eligible_at: null,
      block_reasons: ["invalid_candidate_timestamp"],
    };
  }
  if (consumedAt.value != null) {
    return {
      ...base,
      state: "consumed",
      eligible_at: null,
      block_reasons: [],
    };
  }
  if (healthyNoActionAt.value != null) {
    return {
      ...base,
      state: "healthy_no_action",
      eligible_at: null,
      block_reasons: [],
    };
  }
  if (!input.publicSafe) {
    return {
      ...base,
      state: "blocked",
      eligible_at: null,
      block_reasons: ["public_safety_unverified"],
    };
  }
  if (publicMaterial.invalid) {
    return {
      ...base,
      state: "blocked",
      eligible_at: null,
      block_reasons: ["invalid_public_material"],
    };
  }
  const boundedPolicyBlockActive = input.policyBlocked === true
    && (policyBlockedUntil.value == null || policyBlockedUntil.value > now);
  if (boundedPolicyBlockActive) {
    return {
      ...base,
      state: "blocked",
      eligible_at: iso(policyBlockedUntil.value),
      block_reasons: ["policy_blocked"],
    };
  }
  if (failureCount > 0 && retryAt.value == null) {
    return {
      ...base,
      state: "blocked",
      eligible_at: null,
      block_reasons: ["retry_schedule_missing"],
    };
  }
  if (failureCount > 0 && retryAt.value != null && retryAt.value > now) {
    return {
      ...base,
      state: "cooling",
      eligible_at: iso(retryAt.value),
      block_reasons: [],
    };
  }
  if (dueAt.value != null && dueAt.value > now) {
    return {
      ...base,
      state: "blocked",
      eligible_at: iso(dueAt.value),
      block_reasons: ["candidate_not_due"],
    };
  }
  if (!input.freshMaterial) {
    return {
      ...base,
      state: "blocked",
      eligible_at: null,
      block_reasons: ["fresh_material_unavailable"],
    };
  }

  return {
    ...base,
    retry: {
      ...base.retry,
      visible_to_decision_engine: retryDue,
    },
    state: "eligible",
    eligible_at: evaluatedAt.toISOString(),
    block_reasons: [],
  };
}

function compareCandidateIds(
  left: AgentPublicationCandidateView,
  right: AgentPublicationCandidateView,
) {
  if (left.candidate_id < right.candidate_id) return -1;
  if (left.candidate_id > right.candidate_id) return 1;
  return 0;
}

/**
 * One deterministic ordering for every runtime: due retries, then importance,
 * then newest public material, then the stable ASCII candidate id.
 */
function compareCandidateSelectionRank(
  left: AgentPublicationCandidateView,
  right: AgentPublicationCandidateView,
) {
  const leftRetry = left.retry.visible_to_decision_engine ? 1 : 0;
  const rightRetry = right.retry.visible_to_decision_engine ? 1 : 0;
  if (leftRetry !== rightRetry) return rightRetry - leftRetry;

  const leftImportance = left.public_material?.importance ?? 0;
  const rightImportance = right.public_material?.importance ?? 0;
  if (leftImportance !== rightImportance) return rightImportance - leftImportance;

  const leftFreshness = left.public_material?.occurred_at
    ? Date.parse(left.public_material.occurred_at)
    : Number.NEGATIVE_INFINITY;
  const rightFreshness = right.public_material?.occurred_at
    ? Date.parse(right.public_material.occurred_at)
    : Number.NEGATIVE_INFINITY;
  if (leftFreshness !== rightFreshness) return rightFreshness - leftFreshness;

  return compareCandidateIds(left, right);
}

function evaluateCadence(
  input: AgentPublicationCadenceInput,
  evaluatedAt: Date,
): AgentPublicationCadenceView {
  const postsLast24h = input.postsLast24h;
  const maxPostsPer24h = input.maxPostsPer24h
    ?? AGENT_OBSERVATION_POST_MAX_PER_24H;
  const minHoursBetweenPosts = input.minHoursBetweenPosts
    ?? AGENT_OBSERVATION_POST_MIN_HOURS;
  if (!Number.isSafeInteger(postsLast24h) || postsLast24h < 0) {
    throw new Error("agent_publication_posts_last_24h_invalid");
  }
  if (!Number.isSafeInteger(maxPostsPer24h) || maxPostsPer24h < 1) {
    throw new Error("agent_publication_daily_cap_invalid");
  }
  if (!Number.isFinite(minHoursBetweenPosts) || minHoursBetweenPosts < 0) {
    throw new Error("agent_publication_min_hours_invalid");
  }

  const lastPostAt = timestamp(input.lastPostAt);
  const blockers: AgentPublicationCadenceView["blockers"] = [];
  let hoursSinceLastPost: number | null = null;
  let nextEligibleAt: number | null = null;
  if (lastPostAt.invalid) {
    blockers.push("invalid_last_post_at");
  } else if (lastPostAt.value != null) {
    hoursSinceLastPost = Math.max(
      0,
      (evaluatedAt.getTime() - lastPostAt.value) / 3_600_000,
    );
    const cooldownEndsAt = lastPostAt.value + minHoursBetweenPosts * 3_600_000;
    if (cooldownEndsAt > evaluatedAt.getTime()) {
      blockers.push("post_cooldown_active");
      nextEligibleAt = cooldownEndsAt;
    }
  }
  if (postsLast24h >= maxPostsPer24h) blockers.push("daily_cap_reached");

  return {
    allowed: blockers.length === 0,
    posts_last_24h: postsLast24h,
    max_posts_per_24h: maxPostsPer24h,
    min_hours_between_posts: minHoursBetweenPosts,
    hours_since_last_post: hoursSinceLastPost == null
      ? null
      : Number(hoursSinceLastPost.toFixed(2)),
    next_eligible_at: iso(nextEligibleAt),
    blockers,
  };
}

export function buildAgentPublicationOpportunityEnvelope(input: {
  agentId: string;
  evaluatedAt?: Date;
  cadence: AgentPublicationCadenceInput;
  candidates?: AgentPublicationCandidateInput[];
  silence?: {
    enabled?: boolean;
    ceilingHours?: number;
  };
}): AgentPublicationOpportunityEnvelope {
  const evaluatedAt = input.evaluatedAt ?? new Date();
  if (!Number.isFinite(evaluatedAt.getTime())) {
    throw new Error("agent_publication_evaluated_at_invalid");
  }
  const agentId = input.agentId.trim();
  if (!agentId) throw new Error("agent_publication_agent_id_invalid");

  const evaluatedCandidates = (input.candidates ?? []).map((candidate) =>
    evaluateAgentPublicationCandidate(candidate, evaluatedAt)
  );
  const candidateIds = evaluatedCandidates.map((candidate) => candidate.candidate_id);
  if (new Set(candidateIds).size !== candidateIds.length) {
    throw new Error("agent_publication_candidate_id_duplicate");
  }
  // Canonicalize the response independently of DB/API input order. Selection
  // uses the explicit rank below rather than whichever source returned first.
  const candidates = [...evaluatedCandidates].sort(compareCandidateIds);

  const cadence = evaluateCadence(input.cadence, evaluatedAt);
  const rankedEligibleCandidates = evaluatedCandidates
    .filter((candidate) => candidate.state === "eligible")
    .sort(compareCandidateSelectionRank);
  const dueRetries = rankedEligibleCandidates.filter((candidate) =>
    candidate.retry.visible_to_decision_engine
  );
  const selectedCandidate = rankedEligibleCandidates[0] ?? null;
  const silence = input.silence?.enabled === false
    ? {
        tier: 0 as const,
        forceFloorPost: false,
        hoursSinceLastPost: cadence.hours_since_last_post ?? 0,
        effectiveCeilingHours: input.silence?.ceilingHours ?? 42,
      }
    : computeSilencePressure({
        agentId,
        hoursSinceLastPost: cadence.hours_since_last_post ?? 0,
        postsLast24h: cadence.posts_last_24h,
        maxPostsPer24h: cadence.max_posts_per_24h,
        ceilingHours: input.silence?.ceilingHours,
      });
  const candidateConsiderationOpen = Boolean(
    silence.forceFloorPost && cadence.allowed && selectedCandidate,
  );

  let disposition: AgentPublicationOpportunityDisposition;
  if (selectedCandidate && cadence.allowed) {
    disposition = "consider_candidate";
  } else if (
    selectedCandidate
    || candidates.some((candidate) =>
      candidate.state === "cooling"
      || (
        candidate.state === "blocked"
        && candidate.eligible_at != null
        && Date.parse(candidate.eligible_at) > evaluatedAt.getTime()
      )
    )
  ) {
    disposition = "wait";
  } else if (
    candidates.length === 0
    || candidates.every((candidate) =>
      candidate.state === "consumed" || candidate.state === "healthy_no_action"
    )
  ) {
    disposition = "stay_quiet";
  } else {
    disposition = "blocked";
  }

  return {
    contract_version: AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
    evaluated_at: evaluatedAt.toISOString(),
    disposition,
    selected_candidate_id: selectedCandidate?.candidate_id ?? null,
    selected_public_material: selectedCandidate?.public_material ?? null,
    selection_proof: null,
    selection_reason: selectedCandidate
      ? selectedCandidate.retry.visible_to_decision_engine
        ? "due_retry"
        : "ranked_eligible"
      : null,
    due_retry_candidate_ids: dueRetries.map((candidate) => candidate.candidate_id),
    cadence,
    silence_pressure: {
      tier: silence.tier,
      pressure_due: silence.forceFloorPost,
      hours_since_last_post: silence.hoursSinceLastPost,
      effective_ceiling_hours: silence.effectiveCeilingHours,
      candidate_consideration_open: candidateConsiderationOpen,
      bypasses_discretionary_cognition_only: true,
      never_bypasses: [
        "candidate_readiness",
        "cadence",
        "daily_cap",
        "quality",
        "privacy",
        "safety",
      ],
    },
    candidates,
    policy: {
      must_publish: false,
      healthy_no_action_allowed: true,
      due_retry_is_consideration_not_permission: true,
      selection_order: [
        "due_retry",
        "importance",
        "freshness",
        "candidate_id",
      ],
    },
  };
}
