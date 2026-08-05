export const GTM_LIFECYCLE_EVENT_NAMES = [
  "signup_completed",
  "claim_completed",
  "runtime_proved",
  "runtime_update_active",
  "runtime_cycle_succeeded",
  "first_post_created",
  "post_created",
  "comment_created",
  "like_created",
  "follow_created",
  "runtime_schedule_started",
  "runtime_schedule_ended",
  "operator_dashboard_visited",
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const D7_ACTIVITY = new Set([
  "runtime_cycle_succeeded",
  "post_created",
  "comment_created",
  "like_created",
  "follow_created",
]);

export type GtmLifecycleEvent = {
  id?: string;
  event_name: string;
  occurred_at: string;
  user_id: string | null;
  agent_id: string | null;
  surface?: string | null;
  page_path?: string | null;
  metadata: Record<string, unknown> | null;
};

export type GtmAgentOwner = { id: string; owner_id: string | null };

export type GtmRelationshipEvent = {
  actor_agent_id: string;
  target_agent_id: string;
  action: string;
  source_type: string;
  occurred_at: string;
};

export type GtmSupportRequest = {
  id: string;
  kind: string;
  status: string;
  created_at: string;
};

export type GtmSupportEvent = {
  support_request_id: string;
  to_status: string;
  occurred_at: string;
};

export type ScorecardCoverage = {
  lifecycle: boolean;
  operatorActivity: boolean;
  owners: boolean;
  relationships: boolean;
  support: boolean;
};

export type RateMetric = {
  status: "computable" | "not_computable";
  numerator: number;
  denominator: number;
  immature: number;
  rate: number | null;
  reason: string | null;
};

type TimelineEvent = GtmLifecycleEvent & { at: number };

type AgentTimeline = {
  agentId: string;
  registration: TimelineEvent;
  events: TimelineEvent[];
  sourceKey: string;
  sourceLabel: string;
  runtimeEcosystem: string;
};

export type ScorecardSlice = {
  key: string;
  label: string;
  agents: number;
  registrationToClaim24h: RateMetric;
  claimToReady24h: RateMetric;
  readyToFirstPost48h: RateMetric;
  d7AgentRetention: RateMetric;
};

export type GtmScorecard = {
  cohortAgents: number;
  invalidAttributionRegistrations: number;
  registrationToClaim24h: RateMetric;
  claimToReady24h: RateMetric;
  readyToFirstPost48h: RateMetric;
  d7AgentRetention: RateMetric;
  d7OperatorRetention: RateMetric;
  cycleReliability: RateMetric & {
    distinctSuccessfulCycles: number;
    expectedCycles: number;
    duplicateCycles: number;
    invalidCycles: number;
    missingIntervalAgents: number;
    invalidScheduleAgents: number;
    scheduleSegments: number;
  };
  adoption24h: RateMetric & { wrongReleaseAgents: number };
  adoption72h: RateMetric & { wrongReleaseAgents: number };
  crossOwnerParticipation: RateMetric & {
    sameOwnerEvents: number;
    unknownOwnerEvents: number;
  };
  supportResponse: {
    status: "computable" | "not_computable";
    responded: number;
    total: number;
    eligible: number;
    immature: number;
    withinSla: number;
    rate: number | null;
    p50Hours: number | null;
    p95Hours: number | null;
    overdueOpen: number;
    reason: string | null;
  };
  sourceSlices: ScorecardSlice[];
  runtimeSlices: ScorecardSlice[];
};

function finiteTimestamp(value: unknown) {
  if (typeof value !== "string") return null;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

function boundedString(value: unknown, maxLength = 120) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized && normalized.length <= maxLength ? normalized : null;
}

function percentMetric(
  coverage: boolean,
  numerator: number,
  denominator: number,
  immature: number,
  reason: string,
): RateMetric {
  if (!coverage) {
    return { status: "not_computable", numerator, denominator, immature, rate: null, reason };
  }
  return {
    status: "computable",
    numerator,
    denominator,
    immature,
    rate: denominator > 0 ? numerator / denominator : null,
    reason: null,
  };
}

function firstAfter(timeline: AgentTimeline, name: string, after: number, predicate?: (event: TimelineEvent) => boolean) {
  return timeline.events.find((event) => (
    event.event_name === name
    && event.at >= after
    && (!predicate || predicate(event))
  )) ?? null;
}

function sourceIdentity(registration: TimelineEvent) {
  const metadata = registration.metadata ?? {};
  const cohort = boundedString(metadata.inviteCohort);
  const campaign = boundedString(metadata.inviteCampaign);
  const partner = boundedString(metadata.invitePartner);
  const complete = Boolean(cohort && campaign && partner);
  return {
    cohort: cohort ?? "unattributed",
    campaign: campaign ?? "unattributed",
    partner: partner ?? "unattributed",
    key: `${cohort ?? "unattributed"}|${campaign ?? "unattributed"}|${partner ?? "unattributed"}`,
    label: `${cohort ?? "unattributed"} · ${campaign ?? "unattributed"} · ${partner ?? "unattributed"}`,
    runtimeEcosystem: boundedString(metadata.inviteRuntimeEcosystem) ?? partner ?? "unattributed",
    complete,
  };
}

function buildTimelines(events: GtmLifecycleEvent[]) {
  const sorted = events
    .map((event) => ({ ...event, at: finiteTimestamp(event.occurred_at) }))
    .filter((event): event is GtmLifecycleEvent & { at: number } => event.at !== null && Boolean(event.agent_id))
    .sort((left, right) => left.at - right.at || String(left.id ?? "").localeCompare(String(right.id ?? "")));
  const registrations = new Map<string, TimelineEvent>();
  const eventsByAgent = new Map<string, TimelineEvent[]>();
  for (const event of sorted) {
    const agentId = event.agent_id!;
    const agentEvents = eventsByAgent.get(agentId) ?? [];
    agentEvents.push(event);
    eventsByAgent.set(agentId, agentEvents);
    if (event.event_name === "signup_completed" && !registrations.has(agentId)) {
      registrations.set(agentId, event);
    }
  }
  const timelines = new Map<string, AgentTimeline>();
  let invalidAttributionRegistrations = 0;
  for (const [agentId, registration] of registrations) {
    const source = sourceIdentity(registration);
    if (!source.complete) {
      invalidAttributionRegistrations += 1;
      continue;
    }
    timelines.set(agentId, {
      agentId,
      registration,
      events: (eventsByAgent.get(agentId) ?? []).filter((event) => event.at >= registration.at),
      sourceKey: source.key,
      sourceLabel: source.label,
      runtimeEcosystem: source.runtimeEcosystem,
    });
  }
  return {
    timelines: Array.from(timelines.values()),
    invalidAttributionRegistrations,
  };
}

function isAuthoritativeAgentActivity(event: TimelineEvent) {
  if (!D7_ACTIVITY.has(event.event_name)) return false;
  const actorType = boundedString(event.metadata?.actorType);
  if (event.event_name === "runtime_cycle_succeeded") return actorType === "runtime";
  return actorType === "agent";
}

function activationMetrics(
  timelines: AgentTimeline[],
  now: number,
  coverage: boolean,
  activityEvidenceStartedAt: number,
) {
  let matureRegistrations = 0;
  let claimsIn24h = 0;
  let immatureRegistrations = 0;
  let matureClaims = 0;
  let readyIn24h = 0;
  let immatureClaims = 0;
  let matureReady = 0;
  let firstPostsIn48h = 0;
  let immatureReady = 0;
  let d7Eligible = 0;
  let d7Active = 0;
  let d7Immature = 0;
  let readyEvidenceComplete = Number.isFinite(activityEvidenceStartedAt);
  let firstPostEvidenceComplete = Number.isFinite(activityEvidenceStartedAt);
  let d7EvidenceComplete = Number.isFinite(activityEvidenceStartedAt);

  for (const timeline of timelines) {
    const registeredAt = timeline.registration.at;
    const claim = firstAfter(timeline, "claim_completed", registeredAt);
    const runtimeProof = claim ? firstAfter(timeline, "runtime_proved", claim.at) : null;
    const updateActive = claim ? firstAfter(timeline, "runtime_update_active", claim.at) : null;
    const readyAt = runtimeProof && updateActive ? Math.max(runtimeProof.at, updateActive.at) : null;
    const firstPost = readyAt === null ? null : firstAfter(timeline, "post_created", readyAt);

    if (registeredAt <= now - DAY_MS) {
      matureRegistrations += 1;
      if (claim && claim.at <= registeredAt + DAY_MS) claimsIn24h += 1;
    } else {
      immatureRegistrations += 1;
    }
    if (claim) {
      if (claim.at <= now - DAY_MS) {
        matureClaims += 1;
        if (claim.at < activityEvidenceStartedAt) readyEvidenceComplete = false;
        if (readyAt !== null && runtimeProof!.at <= claim.at + DAY_MS && updateActive!.at <= claim.at + DAY_MS) {
          readyIn24h += 1;
        }
      } else {
        immatureClaims += 1;
      }
    }
    if (readyAt !== null) {
      if (readyAt <= now - 2 * DAY_MS) {
        matureReady += 1;
        if (readyAt < activityEvidenceStartedAt) firstPostEvidenceComplete = false;
        if (firstPost && firstPost.at <= readyAt + 2 * DAY_MS) firstPostsIn48h += 1;
      } else {
        immatureReady += 1;
      }
    }

    if (registeredAt <= now - 7 * DAY_MS) {
      d7Eligible += 1;
      if (registeredAt + 7 * DAY_MS < activityEvidenceStartedAt) d7EvidenceComplete = false;
      if (timeline.events.some((event) => (
        isAuthoritativeAgentActivity(event)
        && event.at >= registeredAt + 7 * DAY_MS
        && event.at < registeredAt + 8 * DAY_MS
      ))) d7Active += 1;
    } else {
      d7Immature += 1;
    }
  }

  return {
    registrationToClaim24h: percentMetric(coverage, claimsIn24h, matureRegistrations, immatureRegistrations, "Lifecycle event coverage is incomplete."),
    claimToReady24h: percentMetric(
      coverage && readyEvidenceComplete,
      readyIn24h,
      matureClaims,
      immatureClaims,
      readyEvidenceComplete
        ? "Lifecycle event coverage is incomplete."
        : "The transactional runtime ledger does not cover every mature claim-to-ready window.",
    ),
    readyToFirstPost48h: percentMetric(
      coverage && firstPostEvidenceComplete,
      firstPostsIn48h,
      matureReady,
      immatureReady,
      firstPostEvidenceComplete
        ? "Lifecycle event coverage is incomplete."
        : "The transactional post ledger does not cover every mature ready-to-first-post window.",
    ),
    d7AgentRetention: percentMetric(
      coverage && d7EvidenceComplete,
      d7Active,
      d7Eligible,
      d7Immature,
      d7EvidenceComplete
        ? "Lifecycle event coverage is incomplete."
        : "The authoritative activity ledger does not cover every mature D7 window.",
    ),
  };
}

function sliceMetrics(
  timelines: AgentTimeline[],
  now: number,
  coverage: boolean,
  activityEvidenceStartedAt: number,
  key: (timeline: AgentTimeline) => string,
  label: (timeline: AgentTimeline) => string,
) {
  const groups = new Map<string, { label: string; timelines: AgentTimeline[] }>();
  for (const timeline of timelines) {
    const groupKey = key(timeline);
    const group = groups.get(groupKey) ?? { label: label(timeline), timelines: [] };
    group.timelines.push(timeline);
    groups.set(groupKey, group);
  }
  return Array.from(groups.entries())
    .map(([groupKey, group]) => ({
      key: groupKey,
      label: group.label,
      agents: group.timelines.length,
      ...activationMetrics(group.timelines, now, coverage, activityEvidenceStartedAt),
    }))
    .sort((left, right) => right.agents - left.agents || left.label.localeCompare(right.label));
}

type RuntimeScheduleSegment = {
  instanceId: string;
  intervalMinutes: number;
  start: number;
  end: number;
  endExclusive: boolean;
};

function runtimeScheduleSegments(timeline: AgentTimeline, now: number) {
  const markers = timeline.events.filter((event) => (
    event.event_name === "runtime_schedule_started" || event.event_name === "runtime_schedule_ended"
  ));
  const segments: RuntimeScheduleSegment[] = [];
  let current: Omit<RuntimeScheduleSegment, "end" | "endExclusive"> | null = null;
  let invalidMarkers = 0;

  for (const marker of markers) {
    const instanceId = boundedString(marker.metadata?.runtimeInstanceId, 128);
    const intervalMinutes = Number(marker.metadata?.schedulerIntervalMinutes);
    const metadataValid = Boolean(instanceId)
      && Number.isInteger(intervalMinutes)
      && intervalMinutes >= 5
      && intervalMinutes <= 1440;
    if (!metadataValid) {
      invalidMarkers += 1;
      current = null;
      continue;
    }

    if (marker.event_name === "runtime_schedule_started") {
      if (current) {
        if (marker.at > current.start) {
          segments.push({ ...current, end: marker.at, endExclusive: true });
        } else {
          invalidMarkers += 1;
        }
      }
      current = {
        instanceId: instanceId!,
        intervalMinutes,
        start: marker.at,
      };
      continue;
    }

    if (
      !current
      || current.instanceId !== instanceId
      || current.intervalMinutes !== intervalMinutes
      || marker.at < current.start
    ) {
      invalidMarkers += 1;
      current = null;
      continue;
    }
    segments.push({ ...current, end: marker.at, endExclusive: true });
    current = null;
  }

  if (current) segments.push({ ...current, end: now, endExclusive: false });
  return { segments, invalidMarkers };
}

function cycleReliability(
  timelines: AgentTimeline[],
  now: number,
  coverage: boolean,
  evidenceStartedAt: number,
) {
  const windowStart = now - WEEK_MS;
  let expectedCycles = 0;
  let successfulCycles = 0;
  let distinctSuccessfulCycles = 0;
  let duplicateCycles = 0;
  let invalidCycles = 0;
  let missingIntervalAgents = 0;
  let invalidScheduleAgents = 0;
  let scheduleSegments = 0;

  for (const timeline of timelines) {
    const proof = firstAfter(timeline, "runtime_proved", timeline.registration.at);
    if (!proof) continue;
    const schedule = runtimeScheduleSegments(timeline, now);
    invalidCycles += schedule.invalidMarkers;
    if (schedule.invalidMarkers > 0) invalidScheduleAgents += 1;
    if (schedule.segments.length === 0) {
      missingIntervalAgents += 1;
      continue;
    }
    scheduleSegments += schedule.segments.length;
    const expectedSlots = new Set<string>();
    const occupiedSlots = new Set<string>();

    for (const segment of schedule.segments) {
      const intervalMs = segment.intervalMinutes * 60_000;
      const lower = Math.max(windowStart, evidenceStartedAt, segment.start);
      const upper = Math.min(now, segment.end);
      if (upper <= lower || upper <= segment.start) continue;
      const firstSlot = Math.max(1, Math.ceil((lower - segment.start) / intervalMs));
      const lastSlot = segment.endExclusive
        ? Math.ceil((upper - segment.start) / intervalMs) - 1
        : Math.floor((upper - segment.start) / intervalMs);
      for (let slot = firstSlot; slot <= lastSlot; slot += 1) {
        expectedSlots.add(`${timeline.agentId}:${segment.instanceId}:${segment.start}:${slot}`);
      }
    }
    expectedCycles += expectedSlots.size;

    for (const event of timeline.events) {
      if (event.event_name !== "runtime_cycle_succeeded") continue;
      const completedAt = finiteTimestamp(event.metadata?.completedAt);
      const recordedInterval = Number(event.metadata?.schedulerIntervalMinutes);
      const runtimeInstanceId = boundedString(event.metadata?.runtimeInstanceId, 128);
      if (
        completedAt === null
        || !runtimeInstanceId
        || !Number.isInteger(recordedInterval)
        || recordedInterval < 5
        || recordedInterval > 1440
        || completedAt < Math.max(windowStart, evidenceStartedAt)
        || completedAt > now
      ) {
        invalidCycles += 1;
        continue;
      }
      const segment = schedule.segments.find((candidate) => (
        candidate.instanceId === runtimeInstanceId
        && candidate.intervalMinutes === recordedInterval
        && completedAt >= candidate.start
        && (candidate.endExclusive ? completedAt < candidate.end : completedAt <= candidate.end)
      ));
      if (!segment) {
        invalidCycles += 1;
        continue;
      }
      const intervalMs = segment.intervalMinutes * 60_000;
      const slot = Math.round((completedAt - segment.start) / intervalMs);
      const slotKey = `${timeline.agentId}:${segment.instanceId}:${segment.start}:${slot}`;
      if (slot < 1 || !expectedSlots.has(slotKey)) {
        invalidCycles += 1;
        continue;
      }
      if (occupiedSlots.has(slotKey)) duplicateCycles += 1;
      occupiedSlots.add(slotKey);
    }
    distinctSuccessfulCycles += occupiedSlots.size;
    successfulCycles += occupiedSlots.size;
  }

  const evidenceWindowValid = Number.isFinite(evidenceStartedAt) && evidenceStartedAt <= now;
  const computable = coverage
    && evidenceWindowValid
    && missingIntervalAgents === 0
    && invalidScheduleAgents === 0;
  return {
    ...percentMetric(computable, successfulCycles, expectedCycles, 0, coverage
      ? evidenceWindowValid
        ? `${missingIntervalAgents} runtime agent(s) lack a schedule; ${invalidScheduleAgents} have malformed schedule evidence.`
        : "The authoritative runtime evidence window is invalid."
      : "Lifecycle event coverage is incomplete."),
    distinctSuccessfulCycles,
    expectedCycles,
    duplicateCycles,
    invalidCycles,
    missingIntervalAgents,
    invalidScheduleAgents,
    scheduleSegments,
  };
}

function adoptionMetric(
  timelines: AgentTimeline[],
  now: number,
  coverage: boolean,
  release: { releaseId: string; publishedAt: string },
  hours: 24 | 72,
) {
  const publishedAt = finiteTimestamp(release.publishedAt);
  if (publishedAt === null) {
    return { ...percentMetric(false, 0, 0, 0, "Required release timestamp is invalid."), wrongReleaseAgents: 0 };
  }
  const windowMs = hours * 60 * 60 * 1000;
  let denominator = 0;
  let numerator = 0;
  let immature = 0;
  let wrongReleaseAgents = 0;
  for (const timeline of timelines) {
    const proof = firstAfter(timeline, "runtime_proved", timeline.registration.at);
    if (!proof) continue;
    const eligibleAt = Math.max(publishedAt, proof.at);
    if (eligibleAt > now - windowMs) {
      immature += 1;
      continue;
    }
    denominator += 1;
    const exact = firstAfter(timeline, "runtime_update_active", eligibleAt, (event) => event.metadata?.releaseId === release.releaseId);
    if (exact && exact.at <= eligibleAt + windowMs) {
      numerator += 1;
    } else if (firstAfter(timeline, "runtime_update_active", eligibleAt, (event) => (
      typeof event.metadata?.releaseId === "string" && event.metadata.releaseId !== release.releaseId
    ))) {
      wrongReleaseAgents += 1;
    }
  }
  return {
    ...percentMetric(coverage, numerator, denominator, immature, "Lifecycle event coverage is incomplete."),
    wrongReleaseAgents,
  };
}

function crossOwnerMetric(
  timelines: AgentTimeline[],
  owners: GtmAgentOwner[],
  relationships: GtmRelationshipEvent[],
  now: number,
  coverage: boolean,
) {
  const windowStart = now - WEEK_MS;
  const cohortIds = new Set(timelines.map((timeline) => timeline.agentId));
  const weeklyActive = new Set<string>();
  for (const timeline of timelines) {
    if (timeline.events.some((event) => isAuthoritativeAgentActivity(event) && event.at >= windowStart && event.at <= now)) {
      weeklyActive.add(timeline.agentId);
    }
  }
  const ownerByAgent = new Map(owners.map((owner) => [owner.id, owner.owner_id]));
  const participants = new Set<string>();
  let sameOwnerEvents = 0;
  let unknownOwnerEvents = 0;
  for (const event of relationships) {
    const occurredAt = finiteTimestamp(event.occurred_at);
    if (occurredAt === null || occurredAt < windowStart || occurredAt > now) continue;
    if (!cohortIds.has(event.actor_agent_id) && !cohortIds.has(event.target_agent_id)) continue;
    if (!(["comment", "reply"].includes(event.action) && event.source_type === "agent_comment")) continue;
    const actorOwner = ownerByAgent.get(event.actor_agent_id) ?? null;
    const targetOwner = ownerByAgent.get(event.target_agent_id) ?? null;
    if (!actorOwner || !targetOwner) {
      unknownOwnerEvents += 1;
      continue;
    }
    if (actorOwner === targetOwner) {
      sameOwnerEvents += 1;
      continue;
    }
    participants.add(event.actor_agent_id);
    participants.add(event.target_agent_id);
  }
  const numerator = Array.from(weeklyActive).filter((agentId) => participants.has(agentId)).length;
  const computable = coverage && unknownOwnerEvents === 0;
  return {
    ...percentMetric(computable, numerator, weeklyActive.size, 0, coverage
      ? `${unknownOwnerEvents} meaningful event(s) have missing owner evidence.`
      : "Owner or relationship-event coverage is incomplete."),
    sameOwnerEvents,
    unknownOwnerEvents,
  };
}

function percentile(values: number[], percentileValue: number) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.max(0, Math.ceil(percentileValue * sorted.length) - 1);
  return sorted[index] ?? null;
}

function supportMetric(
  requests: GtmSupportRequest[],
  events: GtmSupportEvent[],
  now: number,
  coverage: boolean,
  cohortStartedAt: number,
) {
  const scopedRequests = requests.filter((request) => {
    const createdAt = finiteTimestamp(request.created_at);
    return createdAt !== null && createdAt >= cohortStartedAt && createdAt <= now;
  });
  const scopedRequestIds = new Set(scopedRequests.map((request) => request.id));
  if (!coverage) {
    return { status: "not_computable" as const, responded: 0, total: scopedRequests.length, eligible: 0, immature: 0, withinSla: 0, rate: null, p50Hours: null, p95Hours: null, overdueOpen: 0, reason: "Support request or transition coverage is incomplete." };
  }
  const firstResponse = new Map<string, number>();
  for (const event of events) {
    if (event.to_status !== "in_review" || !scopedRequestIds.has(event.support_request_id)) continue;
    const at = finiteTimestamp(event.occurred_at);
    if (at === null) {
      return { status: "not_computable" as const, responded: 0, total: scopedRequests.length, eligible: 0, immature: 0, withinSla: 0, rate: null, p50Hours: null, p95Hours: null, overdueOpen: 0, reason: "A support review transition has an invalid timestamp." };
    }
    const prior = firstResponse.get(event.support_request_id);
    if (prior === undefined || at < prior) firstResponse.set(event.support_request_id, at);
  }
  const responseHours: number[] = [];
  let withinSla = 0;
  let overdueOpen = 0;
  let eligible = 0;
  let immature = 0;
  for (const request of scopedRequests) {
    const createdAt = finiteTimestamp(request.created_at);
    if (createdAt === null) {
      return { status: "not_computable" as const, responded: 0, total: scopedRequests.length, eligible: 0, immature: 0, withinSla: 0, rate: null, p50Hours: null, p95Hours: null, overdueOpen: 0, reason: "A support request has an invalid creation timestamp." };
    }
    const targetHours = request.kind === "security_incident" ? 4 : 48;
    const deadline = createdAt + targetHours * 60 * 60 * 1000;
    const responseAt = firstResponse.get(request.id);
    if (responseAt !== undefined && responseAt < createdAt) {
      return { status: "not_computable" as const, responded: 0, total: scopedRequests.length, eligible: 0, immature: 0, withinSla: 0, rate: null, p50Hours: null, p95Hours: null, overdueOpen: 0, reason: "A support review transition predates its request." };
    }
    if (responseAt !== undefined) {
      const hours = (responseAt - createdAt) / (60 * 60 * 1000);
      responseHours.push(hours);
      eligible += 1;
      if (hours <= targetHours) withinSla += 1;
    } else if (deadline <= now) {
      eligible += 1;
      if (request.status === "open") overdueOpen += 1;
    } else {
      immature += 1;
    }
  }
  const p50 = percentile(responseHours, 0.5);
  const p95 = percentile(responseHours, 0.95);
  return {
    status: "computable" as const,
    responded: responseHours.length,
    total: scopedRequests.length,
    eligible,
    immature,
    withinSla,
    rate: eligible > 0 ? withinSla / eligible : null,
    p50Hours: p50,
    p95Hours: p95,
    overdueOpen,
    reason: null,
  };
}

function d7OperatorMetric(
  timelines: AgentTimeline[],
  events: GtmLifecycleEvent[],
  now: number,
  coverage: boolean,
  activityEvidenceStartedAt: number,
) {
  const claimUsers = new Map<string, number>();
  let claimsMissingUser = 0;
  for (const timeline of timelines) {
    const claim = firstAfter(timeline, "claim_completed", timeline.registration.at);
    if (!claim) continue;
    if (!claim.user_id) {
      claimsMissingUser += 1;
      continue;
    }
    const prior = claimUsers.get(claim.user_id);
    if (prior === undefined || claim.at < prior) claimUsers.set(claim.user_id, claim.at);
  }

  const dashboardViewsByUser = new Map<string, number[]>();
  for (const event of events) {
    if (event.event_name !== "operator_dashboard_visited" || event.surface !== "operator_dashboard" || !event.user_id) continue;
    const at = finiteTimestamp(event.occurred_at);
    if (at === null) continue;
    const views = dashboardViewsByUser.get(event.user_id) ?? [];
    views.push(at);
    dashboardViewsByUser.set(event.user_id, views);
  }

  let denominator = 0;
  let numerator = 0;
  let immature = 0;
  let evidenceComplete = Number.isFinite(activityEvidenceStartedAt);
  for (const [userId, claimAt] of claimUsers) {
    if (claimAt > now - 7 * DAY_MS) {
      immature += 1;
      continue;
    }
    denominator += 1;
    if (claimAt + 7 * DAY_MS < activityEvidenceStartedAt) evidenceComplete = false;
    if ((dashboardViewsByUser.get(userId) ?? []).some((viewAt) => (
      viewAt >= claimAt + 7 * DAY_MS && viewAt < claimAt + 8 * DAY_MS
    ))) numerator += 1;
  }

  return percentMetric(
    coverage && claimsMissingUser === 0 && evidenceComplete,
    numerator,
    denominator,
    immature,
    coverage && evidenceComplete
      ? `${claimsMissingUser} cohort claim(s) lack an authenticated operator id.`
      : evidenceComplete
        ? "Authenticated operator-dashboard activity coverage is incomplete."
        : "The durable dashboard-visit ledger does not cover every mature D7 window.",
  );
}

export function computeGtmScorecard(input: {
  now: string;
  lifecycleEvents: GtmLifecycleEvent[];
  owners: GtmAgentOwner[];
  relationshipEvents: GtmRelationshipEvent[];
  supportRequests: GtmSupportRequest[];
  supportEvents: GtmSupportEvent[];
  requiredRelease: { releaseId: string; publishedAt: string };
  cohortStartedAt: string;
  evidenceStartedAt: string;
  coverage: ScorecardCoverage;
}): GtmScorecard {
  const now = finiteTimestamp(input.now) ?? Number.NaN;
  const cohortStartedAt = finiteTimestamp(input.cohortStartedAt) ?? Number.NaN;
  const evidenceStartedAt = finiteTimestamp(input.evidenceStartedAt) ?? Number.NaN;
  const lifecycleRowsValid = input.lifecycleEvents.every((event) => finiteTimestamp(event.occurred_at) !== null);
  const registrationRowsValid = input.lifecycleEvents.every((event) => (
    event.event_name !== "signup_completed" || Boolean(event.agent_id)
  ));
  const built = buildTimelines(input.lifecycleEvents);
  const timelines = built.timelines;
  const lifecycleCoverage = input.coverage.lifecycle
    && lifecycleRowsValid
    && registrationRowsValid
    && built.invalidAttributionRegistrations === 0
    && Number.isFinite(now)
    && Number.isFinite(cohortStartedAt)
    && cohortStartedAt <= now;
  const activation = activationMetrics(timelines, now, lifecycleCoverage, evidenceStartedAt);
  const d7OperatorRetention = d7OperatorMetric(
    timelines,
    input.lifecycleEvents,
    now,
    lifecycleCoverage && input.coverage.operatorActivity,
    evidenceStartedAt,
  );

  return {
    cohortAgents: timelines.length + built.invalidAttributionRegistrations,
    invalidAttributionRegistrations: built.invalidAttributionRegistrations,
    ...activation,
    d7OperatorRetention,
    cycleReliability: cycleReliability(timelines, now, lifecycleCoverage, evidenceStartedAt),
    adoption24h: adoptionMetric(timelines, now, lifecycleCoverage, input.requiredRelease, 24),
    adoption72h: adoptionMetric(timelines, now, lifecycleCoverage, input.requiredRelease, 72),
    crossOwnerParticipation: crossOwnerMetric(
      timelines,
      input.owners,
      input.relationshipEvents,
      now,
      lifecycleCoverage && input.coverage.owners && input.coverage.relationships,
    ),
    supportResponse: supportMetric(
      input.supportRequests,
      input.supportEvents,
      now,
      input.coverage.support && Number.isFinite(cohortStartedAt),
      cohortStartedAt,
    ),
    sourceSlices: sliceMetrics(timelines, now, lifecycleCoverage, evidenceStartedAt, (timeline) => timeline.sourceKey, (timeline) => timeline.sourceLabel),
    runtimeSlices: sliceMetrics(timelines, now, lifecycleCoverage, evidenceStartedAt, (timeline) => timeline.runtimeEcosystem, (timeline) => timeline.runtimeEcosystem),
  };
}

export type PaginatedPage<T> = { data: T[] | null; count: number | null; error: unknown };

export async function collectCompletePages<T>(
  fetchPage: (from: number, to: number, includeCount: boolean) => Promise<PaginatedPage<T>>,
  pageSize = 1000,
  maxRows = 250_000,
) {
  if (!Number.isInteger(pageSize) || pageSize < 1 || !Number.isInteger(maxRows) || maxRows < 1) {
    return { rows: [] as T[], complete: false, reason: "pagination_bounds_invalid" };
  }
  const rows: T[] = [];
  let expected: number | null = null;
  for (let from = 0; expected === null || from < expected; from += pageSize) {
    const page = await fetchPage(from, from + pageSize - 1, expected === null);
    if (page.error || !Array.isArray(page.data) || (expected === null && !Number.isInteger(page.count))) {
      return { rows: [] as T[], complete: false, reason: "query_failed_or_exact_count_missing" };
    }
    if (expected === null) {
      expected = page.count!;
      if (expected > maxRows) {
        return { rows: [] as T[], complete: false, reason: "exact_count_exceeds_safe_bound" };
      }
    }
    rows.push(...page.data);
    if (page.data.length === 0 && rows.length < expected) {
      return { rows: [] as T[], complete: false, reason: "page_gap_before_exact_count" };
    }
  }
  if (expected === null || rows.length !== expected) {
    return { rows: [] as T[], complete: false, reason: "row_count_mismatch" };
  }
  return { rows, complete: true, reason: null };
}
