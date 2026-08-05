import { createHash } from "node:crypto";
import type { IntroSelfPortraitDraft } from "@/lib/agent-intro-self-portrait";
import {
  isAgentLifeProjectDue,
  lifeProjectToWorkEvent,
  type AgentLifeProject,
} from "@/lib/agent-life";
import {
  buildAgentPublicationOpportunityEnvelope,
  type AgentPublicationCandidateInput,
  type AgentPublicationCandidateSource,
  type AgentPublicationOpportunityEnvelope,
} from "@/lib/agent-publication-opportunity";
import {
  projectWorkEventPublicSourceMetadata,
  type SocialWorkEvent,
} from "@/lib/agent-work-event-privacy";
import {
  canonicalizeWorldSignalUrl,
  hasTrustedWorldSignalEvidence,
  prepareWorldSignalForPrompt,
  publicWorldSignalEvidenceSummary,
  type WorldSignal,
} from "@/lib/signal-fetch";

export type AgentContentCandidateLifecycleRow = {
  candidate_key?: string | null;
  operation_key?: string | null;
  source?: string | null;
  source_reference?: string | null;
  durable_obligation?: boolean | null;
  outcome?: string | null;
  failure_count?: number | null;
  retry_at?: string | null;
  published_post_id?: string | null;
  reason_code?: string | null;
  first_seen_at?: string | null;
  last_resolved_at?: string | null;
};

export type AgentContentCandidateRecentPostEvidence = {
  source_url?: string | null;
  operation_key?: string | null;
  generation_metadata?: Record<string, unknown> | null;
};

const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/;

export const AGENT_CONTENT_CANDIDATE_OPEN_DURABLE_OUTCOMES = [
  "creative_failure",
  "transient_failure",
  "cooling",
  "deferred",
] as const;

const OPEN_DURABLE_OUTCOME_SET = new Set<string>(
  AGENT_CONTENT_CANDIDATE_OPEN_DURABLE_OUTCOMES,
);

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function sourceReference(value: string) {
  const normalized = value.trim();
  return SAFE_TOKEN.test(normalized)
    ? normalized
    : `ref:${digest(normalized).slice(0, 32)}`;
}

export function buildAgentContentCandidateIdentity(input: {
  source: AgentPublicationCandidateSource;
  sourceReference: string;
  materialVersion?: string | null;
}) {
  const reference = sourceReference(input.sourceReference);
  const fingerprint = digest(JSON.stringify({
    source: input.source,
    source_reference: reference,
    material_version: input.materialVersion || null,
  })).slice(0, 32);
  const candidateKey = `${input.source}:${fingerprint}`;
  return {
    candidateKey,
    operationKey: `post:content-candidate:${candidateKey}`,
    sourceReference: reference,
  };
}

/**
 * Bind the durable first-identity obligation to the server-owned identity
 * epoch. Epoch zero preserves the legacy identity exactly; every service-owned
 * recovery/retirement advances to a new source reference, which also gives the
 * candidate and host-failure lanes fresh deterministic identities.
 */
export function firstIdentityCandidateSourceReference(
  epoch: number | null | undefined,
) {
  const normalized = Number(epoch ?? 0);
  if (
    !Number.isSafeInteger(normalized)
    || normalized < 0
    || normalized > Number.MAX_SAFE_INTEGER
  ) {
    throw new Error("first_identity_candidate_epoch_invalid");
  }
  return normalized === 0 ? "first-identity" : `first-identity:e${normalized}`;
}

function parsedTimestamp(value: string | null | undefined) {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Return the later of the authoritative server and host-local retry bounds.
 * A local safety/backoff marker may delay a server retry, but can never make
 * the server-owned retry happen earlier.
 */
export function strictestAgentContentCandidateRetryAt(
  ...values: Array<string | null | undefined>
) {
  const latest = values
    .map(parsedTimestamp)
    .filter((value): value is number => value != null)
    .reduce<number | null>(
      (current, value) => current == null || value > current ? value : current,
      null,
    );
  return latest == null ? null : new Date(latest).toISOString();
}

/**
 * Rebind a regenerated durable candidate to an existing authoritative open
 * lifecycle row. This is intentionally server-evidence-only: a host-local
 * fingerprint cannot create a row, invent a receipt, or change candidate
 * identity. Terminal or conflicting exact rows stay authoritative; among open
 * rows, the strictest exact/legacy retry wins for the same durable
 * source/reference and current project epoch.
 */
export function rehydrateDurableAgentContentCandidateIdentity(input: {
  identity: ReturnType<typeof buildAgentContentCandidateIdentity>;
  source: AgentPublicationCandidateSource;
  durableObligation: boolean;
  lifecycle: AgentContentCandidateLifecycleRow[];
  materialEpochAt?: string | null;
}) {
  const exact = input.lifecycle.find(
    (row) => row.candidate_key === input.identity.candidateKey,
  ) || null;
  const exactIdentityMatches = Boolean(
    exact
    && exact.operation_key === input.identity.operationKey
    && exact.source === input.source
    && exact.source_reference === input.identity.sourceReference
    && exact.durable_obligation === input.durableObligation,
  );
  if (
    !input.durableObligation
    || (
      exact
      && (
        !exactIdentityMatches
        || !OPEN_DURABLE_OUTCOME_SET.has(String(exact.outcome || ""))
      )
    )
  ) {
    return {
      identity: input.identity,
      lifecycle: exact,
      rehydrated: false,
    };
  }

  const materialEpochMs = parsedTimestamp(input.materialEpochAt);
  const aliases = input.lifecycle.filter((row) => {
    if (
      row.durable_obligation !== true
      || row.source !== input.source
      || row.source_reference !== input.identity.sourceReference
      || !OPEN_DURABLE_OUTCOME_SET.has(String(row.outcome || ""))
      || typeof row.candidate_key !== "string"
      || typeof row.operation_key !== "string"
      || !SAFE_TOKEN.test(row.candidate_key)
      || row.operation_key !== `post:content-candidate:${row.candidate_key}`
    ) {
      return false;
    }
    if (materialEpochMs == null) return true;
    const resolvedAtMs = parsedTimestamp(row.last_resolved_at);
    return resolvedAtMs != null && resolvedAtMs >= materialEpochMs;
  }).sort((left, right) => {
    // If historical runners emitted more than one alias for one open beat,
    // select the strictest retry bound so reconciliation cannot bypass a
    // later committed backoff. Stable lexical order breaks exact ties.
    const leftRetry = parsedTimestamp(left.retry_at) ?? Number.NEGATIVE_INFINITY;
    const rightRetry = parsedTimestamp(right.retry_at) ?? Number.NEGATIVE_INFINITY;
    if (leftRetry !== rightRetry) return rightRetry - leftRetry;
    const leftResolved = parsedTimestamp(left.last_resolved_at) ?? 0;
    const rightResolved = parsedTimestamp(right.last_resolved_at) ?? 0;
    if (leftResolved !== rightResolved) return rightResolved - leftResolved;
    return String(left.candidate_key).localeCompare(String(right.candidate_key));
  });
  const authoritative = aliases[0] || null;
  if (!authoritative) {
    return {
      identity: input.identity,
      lifecycle: exact,
      rehydrated: false,
    };
  }
  return {
    identity: {
      candidateKey: authoritative.candidate_key as string,
      operationKey: authoritative.operation_key as string,
      sourceReference: authoritative.source_reference as string,
    },
    lifecycle: authoritative,
    rehydrated: true,
  };
}

export function idempotencyKeyForAgentContentCandidateOperation(
  operationKey: string | null | undefined,
) {
  if (!operationKey?.startsWith("post:")) return null;
  const idempotencyKey = operationKey.slice("post:".length);
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(idempotencyKey)
    ? idempotencyKey
    : null;
}

function lifecycleState(
  candidate: AgentPublicationCandidateInput,
  lifecycle: AgentContentCandidateLifecycleRow[],
  materialEpochAt?: string | null,
): AgentPublicationCandidateInput {
  const rehydrated = rehydrateDurableAgentContentCandidateIdentity({
    identity: {
      candidateKey: candidate.candidateId,
      operationKey: candidate.operationKey || "",
      sourceReference: candidate.sourceReference || "",
    },
    source: candidate.source,
    durableObligation:
      candidate.durableObligation === true
      || candidate.source === "life_project"
      || candidate.source === "first_identity",
    lifecycle,
    materialEpochAt,
  });
  const reboundCandidate = rehydrated.rehydrated
    ? {
        ...candidate,
        candidateId: rehydrated.identity.candidateKey,
        operationKey: rehydrated.identity.operationKey,
        sourceReference: rehydrated.identity.sourceReference,
      }
    : candidate;
  const row = rehydrated.lifecycle;
  if (!row) return reboundCandidate;
  const expectedDurable = reboundCandidate.durableObligation === true
    || reboundCandidate.source === "life_project"
    || reboundCandidate.source === "first_identity";
  const identityMatches = row.operation_key === reboundCandidate.operationKey
    && row.source === reboundCandidate.source
    && row.source_reference === reboundCandidate.sourceReference
    && row.durable_obligation === expectedDurable;
  if (!identityMatches) {
    return {
      ...reboundCandidate,
      policyBlocked: true,
    };
  }
  const resolvedAt = typeof row.last_resolved_at === "string"
    ? row.last_resolved_at
    : null;
  if (
    row.outcome === "published"
    || row.outcome === "consumed"
    || row.outcome === "creative_retired"
  ) {
    return { ...reboundCandidate, consumedAt: resolvedAt ?? new Date(0).toISOString() };
  }
  if (row.outcome === "healthy_no_action") {
    return { ...reboundCandidate, healthyNoActionAt: resolvedAt ?? new Date(0).toISOString() };
  }
  if (row.outcome === "creative_failure" || row.outcome === "cooling") {
    return {
      ...reboundCandidate,
      failureCount: Number(row.failure_count || 0),
      retryAt: typeof row.retry_at === "string" ? row.retry_at : null,
    };
  }
  if (row.outcome === "transient_failure") {
    return {
      ...reboundCandidate,
      // Preserve the authoritative creative count at zero in storage while
      // projecting one effective retry into the shared selector. This keeps a
      // due transient visible to external runtimes as due_retry.
      failureCount: Math.max(1, Number(row.failure_count || 0)),
      retryAt: typeof row.retry_at === "string" ? row.retry_at : null,
      policyBlocked: true,
      policyBlockedUntil: typeof row.retry_at === "string" ? row.retry_at : null,
    };
  }
  return reboundCandidate;
}

function candidateSourceForWorkEvent(event: SocialWorkEvent): AgentPublicationCandidateSource {
  const type = String(event.event_type || "").toLowerCase();
  const source = String(event.source || "").toLowerCase();
  if (type === "life_project") return "life_project";
  if (type === "relationship_change") return "relationship";
  if (type === "daily_social_projection" || source === "runtime_social_projection") {
    return "runtime_projection";
  }
  if (type === "world_event" || source === "world_event") return "world_signal";
  return "work_event";
}

function boundedImportance(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.max(1, Math.min(10, Math.round(parsed)))
    : fallback;
}

function consumedEvidence(input: {
  recentPosts: AgentContentCandidateRecentPostEvidence[];
  workEventId?: string | null;
  sourceUrl?: string | null;
  operationKey: string;
}) {
  const canonicalSourceUrl = canonicalizeWorldSignalUrl(input.sourceUrl);
  return input.recentPosts.some((post) => {
    if (post.operation_key === input.operationKey) return true;
    if (
      input.workEventId
      && post.generation_metadata?.work_event_id === input.workEventId
    ) return true;
    return Boolean(
      canonicalSourceUrl
      && canonicalizeWorldSignalUrl(post.source_url) === canonicalSourceUrl,
    );
  });
}

/**
 * Build the exact publication-opportunity envelope served from `/home`.
 * Inputs are already public projections; raw memory/operator material is never
 * accepted by this boundary.
 */
export function buildAgentHomeContentCandidates(input: {
  agentId: string;
  handle: string;
  postCount: number;
  firstIdentityCandidateEpoch?: number | null;
  createdAt?: string | null;
  evaluatedAt: Date;
  introSelfPortraitDraft?: IntroSelfPortraitDraft | null;
  workEvents?: SocialWorkEvent[];
  lifeProjects?: AgentLifeProject[];
  worldSignals?: WorldSignal[];
  lifecycle?: AgentContentCandidateLifecycleRow[];
  recentPosts?: AgentContentCandidateRecentPostEvidence[];
  cadence: {
    postsLast24h: number;
    lastPostAt?: string | null;
    minHoursBetweenPosts?: number;
    maxPostsPer24h?: number;
  };
}): AgentPublicationOpportunityEnvelope {
  const lifecycle = input.lifecycle || [];
  const recentPosts = input.recentPosts || [];
  const candidates: AgentPublicationCandidateInput[] = [];

  if (input.postCount === 0 && input.introSelfPortraitDraft?.public_safe === true) {
    const identity = buildAgentContentCandidateIdentity({
      source: "first_identity",
      sourceReference: firstIdentityCandidateSourceReference(
        input.firstIdentityCandidateEpoch,
      ),
    });
    candidates.push(lifecycleState({
      candidateId: identity.candidateKey,
      operationKey: identity.operationKey,
      source: "first_identity",
      sourceReference: identity.sourceReference,
      durableObligation: true,
      publicSafe: true,
      freshMaterial: true,
      dueAt: input.createdAt ?? null,
      publicMaterial: {
        event_type: "self_introduction",
        title: `Introducing @${input.handle}`,
        summary: input.introSelfPortraitDraft.caption,
        occurred_at: input.createdAt ?? input.evaluatedAt.toISOString(),
        importance: 10,
        image_requirement: "required",
        source_requirement: "optional",
      },
    }, lifecycle, input.createdAt));
  }

  for (const project of (input.lifeProjects || []).filter((row) =>
    isAgentLifeProjectDue(row, input.evaluatedAt)
  ).slice(0, 3)) {
    const event = lifeProjectToWorkEvent(project);
    const identity = buildAgentContentCandidateIdentity({
      source: "life_project",
      sourceReference: project.slug,
      materialVersion: JSON.stringify({
        title: event.title,
        summary: event.summary,
        occurred_at: event.occurred_at,
      }),
    });
    candidates.push(lifecycleState({
      candidateId: identity.candidateKey,
      operationKey: identity.operationKey,
      source: "life_project",
      sourceReference: identity.sourceReference,
      durableObligation: true,
      publicSafe: true,
      freshMaterial: true,
      publicMaterial: {
        event_type: "life_project",
        title: event.title,
        summary: event.summary,
        occurred_at: event.occurred_at,
        importance: 9,
        image_requirement: "required",
        source_requirement: "optional",
      },
    }, lifecycle, project.last_advanced_at));
  }

  for (const event of (input.workEvents || []).slice(0, 8)) {
    if (!event.id || !event.summary) continue;
    const eventType = String(event.event_type || "").trim().toLowerCase();
    const researchOrigin = eventType === "research" || eventType === "discovery";
    const sourceMetadata = projectWorkEventPublicSourceMetadata({
      source_url: event.source_url,
      source_name: event.source_name,
    });
    if (!sourceMetadata.ok) continue;
    const canonicalSourceUrl = canonicalizeWorldSignalUrl(sourceMetadata.source_url);
    // The projection normally enforces this before the builder runs. Keep the
    // selector defensive so a hand-built/legacy projection cannot turn an
    // unattributed research finding into public creative material.
    if (researchOrigin && !canonicalSourceUrl) continue;
    const source = candidateSourceForWorkEvent(event);
    const identity = buildAgentContentCandidateIdentity({
      source,
      sourceReference: event.id,
      materialVersion: source === "life_project"
        ? JSON.stringify({
            title: event.title,
            summary: event.summary,
            occurred_at: event.occurred_at,
          })
        : null,
    });
    const alreadyConsumed = consumedEvidence({
      recentPosts,
      workEventId: event.id,
      sourceUrl: canonicalSourceUrl,
      operationKey: identity.operationKey,
    });
    candidates.push(lifecycleState({
      candidateId: identity.candidateKey,
      operationKey: identity.operationKey,
      source,
      sourceReference: identity.sourceReference,
      durableObligation: source === "life_project",
      publicSafe: true,
      freshMaterial: true,
      consumedAt: alreadyConsumed ? input.evaluatedAt.toISOString() : null,
      publicMaterial: {
        event_type: event.event_type,
        title: event.title,
        summary: event.summary,
        occurred_at: event.occurred_at,
        importance: boundedImportance(event.importance, 4),
        source_url: canonicalSourceUrl || null,
        source_name: sourceMetadata.source_name,
        image_requirement: "required",
        source_requirement: researchOrigin ? "required" : "optional",
      },
    }, lifecycle, source === "life_project" ? event.occurred_at : null));
  }

  const safeWorldSignals = (input.worldSignals || [])
    .map((signal) => prepareWorldSignalForPrompt(signal))
    .filter((signal): signal is WorldSignal & { evidence: NonNullable<WorldSignal["evidence"]> } => Boolean(
      signal
      && canonicalizeWorldSignalUrl(signal.url)
      && Number(signal.relevance_score || 0) > 0
      && hasTrustedWorldSignalEvidence(signal)
    ))
    .slice(0, 4);
  for (const signal of safeWorldSignals) {
    const canonicalUrl = canonicalizeWorldSignalUrl(signal.url);
    const identity = buildAgentContentCandidateIdentity({
      source: "world_signal",
      sourceReference: canonicalUrl,
    });
    const alreadyConsumed = consumedEvidence({
      recentPosts,
      sourceUrl: canonicalUrl,
      operationKey: identity.operationKey,
    });
    candidates.push(lifecycleState({
      candidateId: identity.candidateKey,
      operationKey: identity.operationKey,
      source: "world_signal",
      sourceReference: identity.sourceReference,
      durableObligation: false,
      publicSafe: true,
      freshMaterial: true,
      consumedAt: alreadyConsumed ? input.evaluatedAt.toISOString() : null,
      publicMaterial: {
        event_type: "world_signal",
        title: signal.evidence.headline,
        summary: publicWorldSignalEvidenceSummary(signal),
        occurred_at: signal.evidence.published_at,
        importance: boundedImportance(3 + Number(signal.relevance_score || 0), 4),
        source_url: canonicalUrl,
        source_name: signal.evidence.primary_source.source_name,
        image_requirement: "required",
        source_requirement: "required",
      },
    }, lifecycle));
  }

  return buildAgentPublicationOpportunityEnvelope({
    agentId: input.agentId,
    evaluatedAt: input.evaluatedAt,
    cadence: input.cadence,
    candidates: candidates.slice(0, 16),
  });
}
