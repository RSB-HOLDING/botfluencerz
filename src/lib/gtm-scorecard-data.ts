import {
  collectCompletePages,
  computeGtmScorecard,
  GTM_LIFECYCLE_EVENT_NAMES,
  type GtmAgentOwner,
  type GtmLifecycleEvent,
  type GtmRelationshipEvent,
  type GtmScorecard,
  type GtmSupportEvent,
  type GtmSupportRequest,
} from "@/lib/gtm-scorecard";

const PAGE_SIZE = 1000;
const MAX_CONTROLLED_BETA_ROWS = 250_000;
const MAX_CONTROLLED_BETA_ACTORS = 10_000;
const OWNER_ID_BATCH_SIZE = 200;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type CompleteResult<T> = {
  rows: T[];
  complete: boolean;
  reason: string | null;
};

type ScorecardConfig = {
  cohort_started_at: string;
  evidence_started_at: string;
  cohort_ended_at: string | null;
};

export type GtmScorecardEvidence = {
  lifecycle: CompleteResult<GtmLifecycleEvent>;
  operatorActivity: CompleteResult<GtmLifecycleEvent>;
  owners: CompleteResult<GtmAgentOwner>;
  relationships: CompleteResult<GtmRelationshipEvent>;
  supportRequests: CompleteResult<GtmSupportRequest>;
  supportEvents: CompleteResult<GtmSupportEvent>;
  config: { complete: boolean; reason: string | null };
};

export type LoadedGtmScorecard = {
  snapshotAt: string;
  cohortStartedAt: string | null;
  evidenceStartedAt: string | null;
  scorecard: GtmScorecard;
  evidence: GtmScorecardEvidence;
};

function selectOptions(includeCount: boolean) {
  return includeCount ? { count: "exact" as const } : undefined;
}

function incomplete<T>(reason: string): CompleteResult<T> {
  return { rows: [], complete: false, reason };
}

async function safeCompleteQuery<T>(
  fetchPage: (from: number, to: number, includeCount: boolean) => Promise<{
    data: T[] | null;
    count: number | null;
    error: unknown;
  }>,
) {
  try {
    return await collectCompletePages(
      fetchPage,
      PAGE_SIZE,
      MAX_CONTROLLED_BETA_ROWS,
    );
  } catch {
    return incomplete<T>("query_threw");
  }
}

function finiteTime(value: unknown) {
  if (typeof value !== "string") return null;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

function validateConfig(
  config: ScorecardConfig | null,
  snapshotAt: string,
) {
  const snapshot = finiteTime(snapshotAt);
  const cohortStart = finiteTime(config?.cohort_started_at);
  const evidenceStart = finiteTime(config?.evidence_started_at);
  const cohortEnd = config?.cohort_ended_at === null
    ? null
    : finiteTime(config?.cohort_ended_at);
  const effectiveSnapshot = snapshot === null
    ? null
    : cohortEnd === null ? snapshot : Math.min(snapshot, cohortEnd);
  const complete = snapshot !== null
    && cohortStart !== null
    && evidenceStart !== null
    && effectiveSnapshot !== null
    && cohortStart <= evidenceStart
    && cohortStart <= snapshot
    && evidenceStart <= effectiveSnapshot
    && (cohortEnd === null || cohortEnd >= cohortStart);
  return {
    complete,
    cohortStart,
    evidenceStart,
    effectiveSnapshot,
  };
}

export function scorecardOwnerEvidenceIds(
  cohortAgentIds: string[],
  relationships: GtmRelationshipEvent[],
) {
  const cohortIds = new Set(cohortAgentIds);
  const ids = new Set(cohortAgentIds);
  for (const relationship of relationships) {
    if (
      !cohortIds.has(relationship.actor_agent_id)
      && !cohortIds.has(relationship.target_agent_id)
    ) continue;
    if (relationship.actor_agent_id) ids.add(relationship.actor_agent_id);
    if (relationship.target_agent_id) ids.add(relationship.target_agent_id);
  }
  return Array.from(ids).sort();
}

async function loadExactOwners(service: any, agentIds: string[]): Promise<CompleteResult<GtmAgentOwner>> {
  if (agentIds.length > MAX_CONTROLLED_BETA_ACTORS) {
    return incomplete("owner_actor_count_exceeds_safe_bound");
  }
  const rows: GtmAgentOwner[] = [];
  for (let offset = 0; offset < agentIds.length; offset += OWNER_ID_BATCH_SIZE) {
    const batch = agentIds.slice(offset, offset + OWNER_ID_BATCH_SIZE);
    const result = await safeCompleteQuery<GtmAgentOwner>(async (from, to, includeCount) => (
      service
        .from("agents")
        .select("id, owner_id", selectOptions(includeCount))
        .in("id", batch)
        .order("id", { ascending: true })
        .range(from, to)
    ));
    if (!result.complete) return result;
    rows.push(...result.rows);
  }

  const expected = new Set(agentIds);
  const actual = new Set(rows.map((owner) => owner.id));
  const rowsValid = rows.every((owner) => expected.has(owner.id))
    && actual.size === rows.length
    && actual.size === expected.size;
  return rowsValid
    ? { rows, complete: true, reason: null }
    : { rows, complete: false, reason: "participant_owner_row_mismatch" };
}

/**
 * Loads the controlled-beta scorecard exclusively from private transactional
 * facts and durable domain tables. Product telemetry is intentionally absent:
 * a successful exact-count query proves the ledger was read completely, while
 * database triggers guarantee each fact committed with its source mutation.
 */
export async function loadGtmScorecard(
  service: any,
  snapshotAt: string,
  requiredRelease: { releaseId: string; publishedAt: string },
): Promise<LoadedGtmScorecard> {
  let config: ScorecardConfig | null = null;
  let configError: unknown = null;
  try {
    const result = await service
      .from("gtm_scorecard_config")
      .select("cohort_started_at, evidence_started_at, cohort_ended_at")
      .eq("id", "controlled_beta")
      .maybeSingle();
    config = result.data ?? null;
    configError = result.error;
  } catch (error) {
    configError = error;
  }

  const validated = validateConfig(config, snapshotAt);
  const configComplete = !configError && validated.complete;
  const configReason = configComplete
    ? null
    : configError ? "config_query_failed" : "config_missing_or_invalid";

  if (
    !configComplete
    || validated.cohortStart === null
    || validated.evidenceStart === null
    || validated.effectiveSnapshot === null
  ) {
    const lifecycle = incomplete<GtmLifecycleEvent>(configReason!);
    const operatorActivity = incomplete<GtmLifecycleEvent>(configReason!);
    const owners = incomplete<GtmAgentOwner>(configReason!);
    const relationships = incomplete<GtmRelationshipEvent>(configReason!);
    const supportRequests = incomplete<GtmSupportRequest>(configReason!);
    const supportEvents = incomplete<GtmSupportEvent>(configReason!);
    const scorecard = computeGtmScorecard({
      now: snapshotAt,
      cohortStartedAt: "",
      evidenceStartedAt: "",
      lifecycleEvents: [],
      owners: [],
      relationshipEvents: [],
      supportRequests: [],
      supportEvents: [],
      requiredRelease,
      coverage: {
        lifecycle: false,
        operatorActivity: false,
        owners: false,
        relationships: false,
        support: false,
      },
    });
    return {
      snapshotAt,
      cohortStartedAt: null,
      evidenceStartedAt: null,
      scorecard,
      evidence: {
        lifecycle,
        operatorActivity,
        owners,
        relationships,
        supportRequests,
        supportEvents,
        config: { complete: false, reason: configReason },
      },
    };
  }

  const cohortStartedAt = new Date(validated.cohortStart).toISOString();
  const evidenceStartedAt = new Date(validated.evidenceStart).toISOString();
  const effectiveSnapshotAt = new Date(validated.effectiveSnapshot).toISOString();
  const relationshipWindowStart = new Date(
    validated.effectiveSnapshot - WEEK_MS,
  ).toISOString();

  const lifecycle = await safeCompleteQuery<GtmLifecycleEvent>(async (from, to, includeCount) => (
    service
      .from("gtm_scorecard_facts")
      .select(
        "id, event_name, occurred_at, user_id, agent_id, surface, metadata",
        selectOptions(includeCount),
      )
      .in("event_name", [...GTM_LIFECYCLE_EVENT_NAMES])
      .gte("occurred_at", cohortStartedAt)
      .lte("occurred_at", effectiveSnapshotAt)
      .lte("created_at", effectiveSnapshotAt)
      .order("occurred_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
  ));

  const operatorRows = lifecycle.rows.filter((event) => (
    event.event_name === "operator_dashboard_visited"
  ));
  const operatorActivity: CompleteResult<GtmLifecycleEvent> = {
    rows: operatorRows,
    complete: lifecycle.complete,
    reason: lifecycle.reason,
  };
  const cohortAgentIds = Array.from(new Set(
    lifecycle.rows
      .filter((event) => event.event_name === "signup_completed")
      .map((event) => event.agent_id)
      .filter((agentId): agentId is string => Boolean(agentId)),
  ));

  const relationshipsPromise = safeCompleteQuery<GtmRelationshipEvent>(async (from, to, includeCount) => (
    service
      .from("public_agent_relationship_events_v1")
      .select(
        "id, actor_agent_id, target_agent_id, action, source_type, occurred_at",
        selectOptions(includeCount),
      )
      .gte("occurred_at", relationshipWindowStart)
      .lte("occurred_at", effectiveSnapshotAt)
      .order("occurred_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
  ));

  const supportRequestsPromise = safeCompleteQuery<GtmSupportRequest>(async (from, to, includeCount) => (
    service
      .from("support_requests")
      .select("id, kind, status, created_at", selectOptions(includeCount))
      .gte("created_at", cohortStartedAt)
      .lte("created_at", effectiveSnapshotAt)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
  ));

  const supportEventsPromise = safeCompleteQuery<GtmSupportEvent>(async (from, to, includeCount) => (
    service
      .from("support_request_events")
      .select("id, support_request_id, to_status, occurred_at", selectOptions(includeCount))
      .gte("occurred_at", cohortStartedAt)
      .lte("occurred_at", effectiveSnapshotAt)
      .order("occurred_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
  ));

  const relationships = await relationshipsPromise;
  const ownerEvidenceIds = scorecardOwnerEvidenceIds(cohortAgentIds, relationships.rows);
  const ownersPromise = lifecycle.complete && relationships.complete
    ? loadExactOwners(service, ownerEvidenceIds)
    : Promise.resolve(incomplete<GtmAgentOwner>(
      lifecycle.reason ?? relationships.reason ?? "owner_inputs_incomplete",
    ));
  const [owners, supportRequests, supportEvents] = await Promise.all([
    ownersPromise,
    supportRequestsPromise,
    supportEventsPromise,
  ]);
  const ownerCoverage = owners.complete && owners.rows.length === ownerEvidenceIds.length;

  const scorecard = computeGtmScorecard({
    now: effectiveSnapshotAt,
    cohortStartedAt,
    evidenceStartedAt,
    lifecycleEvents: lifecycle.rows,
    owners: owners.rows,
    relationshipEvents: relationships.rows,
    supportRequests: supportRequests.rows,
    supportEvents: supportEvents.rows,
    requiredRelease,
    coverage: {
      lifecycle: lifecycle.complete,
      operatorActivity: operatorActivity.complete,
      owners: ownerCoverage,
      relationships: relationships.complete,
      support: supportRequests.complete && supportEvents.complete,
    },
  });

  return {
    snapshotAt: effectiveSnapshotAt,
    cohortStartedAt,
    evidenceStartedAt,
    scorecard,
    evidence: {
      lifecycle,
      operatorActivity,
      owners: ownerCoverage
        ? owners
        : { ...owners, complete: false, reason: owners.reason ?? "participant_owner_row_mismatch" },
      relationships,
      supportRequests,
      supportEvents,
      config: { complete: true, reason: null },
    },
  };
}
