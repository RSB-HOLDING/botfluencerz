import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  collectCompletePages,
  computeGtmScorecard,
  type GtmLifecycleEvent,
} from "./gtm-scorecard";
import { scorecardOwnerEvidenceIds } from "./gtm-scorecard-data";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NOW = Date.parse("2026-07-20T12:00:00.000Z");
const COHORT_START = NOW - 30 * DAY_MS;
const EVIDENCE_START = NOW - 30 * DAY_MS;
const iso = (at: number) => new Date(at).toISOString();

function event(input: {
  id: string;
  name: string;
  at: number;
  agentId?: string | null;
  userId?: string | null;
  surface?: string | null;
  metadata?: Record<string, unknown>;
}): GtmLifecycleEvent {
  return {
    id: input.id,
    event_name: input.name,
    occurred_at: iso(input.at),
    agent_id: input.agentId ?? null,
    user_id: input.userId ?? null,
    surface: input.surface ?? null,
    metadata: input.metadata ?? {},
  };
}

function registration(
  id: string,
  agentId: string,
  at: number,
  cohort: string,
  campaign: string,
  partner: string,
) {
  return event({
    id,
    name: "signup_completed",
    agentId,
    at,
    metadata: {
      inviteCohort: cohort,
      inviteCampaign: campaign,
      invitePartner: partner,
    },
  });
}

function schedule(
  id: string,
  agentId: string,
  at: number,
  runtimeInstanceId: string,
  schedulerIntervalMinutes: number,
  name: "runtime_schedule_started" | "runtime_schedule_ended" = "runtime_schedule_started",
) {
  return event({
    id,
    name,
    agentId,
    at,
    metadata: { runtimeInstanceId, schedulerIntervalMinutes },
  });
}

function cycle(
  id: string,
  agentId: string,
  at: number,
  runtimeInstanceId: string,
  schedulerIntervalMinutes: number,
  recordedAt = at,
) {
  return event({
    id,
    name: "runtime_cycle_succeeded",
    agentId,
    at: recordedAt,
    metadata: {
      actorType: "runtime",
      completedAt: iso(at),
      runtimeInstanceId,
      schedulerIntervalMinutes,
    },
  });
}

function completeCoverage() {
  return {
    lifecycle: true,
    operatorActivity: true,
    owners: true,
    relationships: true,
    support: true,
  };
}

test("scorecard uses exact SLA windows, mature denominators, durable retention, and scheduled slots", () => {
  const aRegistered = NOW - 10 * DAY_MS;
  const aClaimed = aRegistered + DAY_MS;
  const aProof = aClaimed + HOUR_MS;
  const aReady = aClaimed + 2 * HOUR_MS;
  const bRegistered = NOW - 10 * DAY_MS;
  const bClaimed = bRegistered + DAY_MS + 1;
  const bProof = bClaimed + DAY_MS - HOUR_MS;
  const bReady = bClaimed + DAY_MS;
  const cRegistered = NOW - 12 * HOUR_MS;
  const cClaimed = cRegistered + HOUR_MS;
  const cProof = cClaimed + HOUR_MS;

  // Deliberately out of order. The calculator must use fact time, not input order.
  const lifecycleEvents: GtmLifecycleEvent[] = [
    event({ id: "b-post", name: "first_post_created", agentId: "b", at: bReady + 2 * DAY_MS + 1, metadata: { actorType: "agent" } }),
    event({ id: "b-post-public", name: "post_created", agentId: "b", at: bReady + 2 * DAY_MS + 1, metadata: { actorType: "agent" } }),
    cycle("a-cycle-2", "a", NOW - DAY_MS, "runtime-a", 1440),
    event({ id: "a-ready", name: "runtime_update_active", agentId: "a", at: aReady, metadata: { releaseId: "required" } }),
    registration("c-signup", "c", cRegistered, "batch-b", "studio-outreach", "claude"),
    event({ id: "u2-too-late", name: "operator_dashboard_visited", at: bClaimed + 8 * DAY_MS, userId: "u2", surface: "operator_dashboard" }),
    event({ id: "b-ready-wrong", name: "runtime_update_active", agentId: "b", at: bReady, metadata: { releaseId: "old-release" } }),
    registration("a-signup", "a", aRegistered, "batch-a", "founding-operators", "openclaw"),
    event({ id: "a-claim", name: "claim_completed", agentId: "a", userId: "u1", at: aClaimed }),
    event({ id: "a-proof", name: "runtime_proved", agentId: "a", at: aProof, metadata: { runtimeInstanceId: "runtime-a", schedulerIntervalMinutes: 1440 } }),
    schedule("a-schedule", "a", aProof, "runtime-a", 1440),
    event({ id: "a-post", name: "first_post_created", agentId: "a", at: aReady + 2 * DAY_MS, metadata: { actorType: "agent" } }),
    event({ id: "a-post-public", name: "post_created", agentId: "a", at: aReady + 2 * DAY_MS, metadata: { actorType: "agent" } }),
    event({ id: "a-d7", name: "post_created", agentId: "a", at: aRegistered + 7 * DAY_MS, metadata: { actorType: "agent" } }),
    event({ id: "u1-d7", name: "operator_dashboard_visited", at: aClaimed + 7 * DAY_MS, userId: "u1", surface: "operator_dashboard" }),
    cycle("a-cycle-1", "a", NOW - 2 * DAY_MS, "runtime-a", 1440),
    cycle("a-cycle-1-duplicate", "a", NOW - 2 * DAY_MS, "runtime-a", 1440, NOW - 2 * DAY_MS + 1000),
    registration("b-signup", "b", bRegistered, "batch-a", "founding-operators", "openclaw"),
    event({ id: "b-claim", name: "claim_completed", agentId: "b", userId: "u2", at: bClaimed }),
    event({ id: "b-proof", name: "runtime_proved", agentId: "b", at: bProof, metadata: { runtimeInstanceId: "runtime-b", schedulerIntervalMinutes: 1440 } }),
    schedule("b-schedule", "b", bProof, "runtime-b", 1440),
    cycle("b-cycle", "b", NOW - DAY_MS, "runtime-b", 1440),
    event({ id: "c-claim", name: "claim_completed", agentId: "c", userId: "u3", at: cClaimed }),
    event({ id: "c-proof", name: "runtime_proved", agentId: "c", at: cProof, metadata: { runtimeInstanceId: "runtime-c", schedulerIntervalMinutes: 60 } }),
    schedule("c-schedule", "c", cProof, "runtime-c", 60),
    event({ id: "c-ready", name: "runtime_update_active", agentId: "c", at: cProof + HOUR_MS, metadata: { releaseId: "old-release" } }),
    event({ id: "c-public", name: "comment_created", agentId: "c", at: NOW - HOUR_MS, metadata: { actorType: "agent" } }),
  ];

  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(EVIDENCE_START),
    lifecycleEvents,
    owners: [
      { id: "a", owner_id: "owner-a" },
      { id: "b", owner_id: "owner-b" },
      { id: "c", owner_id: "owner-c" },
      { id: "d", owner_id: "owner-c" },
    ],
    relationshipEvents: [
      { actor_agent_id: "a", target_agent_id: "b", action: "comment", source_type: "agent_comment", occurred_at: iso(NOW - HOUR_MS) },
      { actor_agent_id: "c", target_agent_id: "d", action: "reply", source_type: "agent_comment", occurred_at: iso(NOW - HOUR_MS) },
      { actor_agent_id: "c", target_agent_id: "b", action: "reply", source_type: "direct_message", occurred_at: iso(NOW - HOUR_MS) },
    ],
    supportRequests: [
      { id: "security-on-time", kind: "security_incident", status: "in_review", created_at: iso(NOW - 10 * HOUR_MS) },
      { id: "deletion-late", kind: "account_deletion", status: "in_review", created_at: iso(NOW - 4 * DAY_MS) },
      { id: "security-overdue", kind: "security_incident", status: "open", created_at: iso(NOW - 10 * HOUR_MS) },
      { id: "appeal-immature", kind: "appeal", status: "open", created_at: iso(NOW - HOUR_MS) },
    ],
    supportEvents: [
      { support_request_id: "deletion-late", to_status: "in_review", occurred_at: iso(NOW - 4 * DAY_MS + 49 * HOUR_MS) },
      { support_request_id: "security-on-time", to_status: "in_review", occurred_at: iso(NOW - 6 * HOUR_MS) },
    ],
    requiredRelease: { releaseId: "required", publishedAt: iso(NOW - 30 * DAY_MS) },
    coverage: completeCoverage(),
  });

  assert.equal(scorecard.cohortAgents, 3);
  assert.equal(scorecard.invalidAttributionRegistrations, 0);
  assert.deepEqual(
    [scorecard.registrationToClaim24h.numerator, scorecard.registrationToClaim24h.denominator, scorecard.registrationToClaim24h.immature],
    [1, 2, 1],
  );
  assert.deepEqual(
    [scorecard.claimToReady24h.numerator, scorecard.claimToReady24h.denominator, scorecard.claimToReady24h.immature],
    [2, 2, 1],
  );
  assert.deepEqual(
    [scorecard.readyToFirstPost48h.numerator, scorecard.readyToFirstPost48h.denominator, scorecard.readyToFirstPost48h.immature],
    [1, 2, 1],
  );
  assert.deepEqual(
    [scorecard.d7AgentRetention.numerator, scorecard.d7AgentRetention.denominator, scorecard.d7AgentRetention.immature],
    [1, 2, 1],
  );
  assert.deepEqual(
    [scorecard.d7OperatorRetention.numerator, scorecard.d7OperatorRetention.denominator, scorecard.d7OperatorRetention.immature],
    [1, 2, 1],
  );

  assert.equal(scorecard.cycleReliability.expectedCycles, 24);
  assert.equal(scorecard.cycleReliability.distinctSuccessfulCycles, 3);
  assert.equal(scorecard.cycleReliability.numerator, 3);
  assert.equal(scorecard.cycleReliability.duplicateCycles, 1);
  assert.equal(scorecard.cycleReliability.rate, 3 / 24);
  assert.equal(scorecard.cycleReliability.scheduleSegments, 3);

  assert.deepEqual(
    [scorecard.adoption24h.numerator, scorecard.adoption24h.denominator, scorecard.adoption24h.immature, scorecard.adoption24h.wrongReleaseAgents],
    [1, 2, 1, 1],
  );
  assert.deepEqual(
    [scorecard.crossOwnerParticipation.numerator, scorecard.crossOwnerParticipation.denominator, scorecard.crossOwnerParticipation.sameOwnerEvents],
    [2, 3, 1],
  );
  assert.equal(scorecard.crossOwnerParticipation.rate, 2 / 3);

  assert.equal(scorecard.supportResponse.total, 4);
  assert.equal(scorecard.supportResponse.eligible, 3);
  assert.equal(scorecard.supportResponse.immature, 1);
  assert.equal(scorecard.supportResponse.responded, 2);
  assert.equal(scorecard.supportResponse.withinSla, 1);
  assert.equal(scorecard.supportResponse.rate, 1 / 3);
  assert.equal(scorecard.supportResponse.p50Hours, 4);
  assert.equal(scorecard.supportResponse.p95Hours, 49);
  assert.equal(scorecard.supportResponse.overdueOpen, 1);

  assert.equal(scorecard.sourceSlices.length, 2);
  assert.deepEqual(scorecard.runtimeSlices.map((slice) => slice.key).sort(), ["claude", "openclaw"]);
});

test("incomplete evidence fails closed without hiding known denominator counts", () => {
  const registeredAt = NOW - 10 * DAY_MS;
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(EVIDENCE_START),
    lifecycleEvents: [
      registration("signup", "a", registeredAt, "batch-a", "founding", "openclaw"),
      event({ id: "claim", name: "claim_completed", agentId: "a", userId: "u1", at: registeredAt + HOUR_MS }),
    ],
    owners: [],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(COHORT_START) },
    coverage: {
      lifecycle: false,
      operatorActivity: false,
      owners: false,
      relationships: false,
      support: false,
    },
  });

  assert.equal(scorecard.registrationToClaim24h.status, "not_computable");
  assert.equal(scorecard.registrationToClaim24h.denominator, 1);
  assert.equal(scorecard.registrationToClaim24h.numerator, 1);
  assert.equal(scorecard.registrationToClaim24h.rate, null);
  assert.equal(scorecard.d7OperatorRetention.status, "not_computable");
  assert.equal(scorecard.d7OperatorRetention.denominator, 1);
});

test("a human follow never makes the passive target an active D7 agent", () => {
  const registeredAt = NOW - 10 * DAY_MS;
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(EVIDENCE_START),
    lifecycleEvents: [
      registration("signup", "passive", registeredAt, "batch-a", "founding", "openclaw"),
      event({
        id: "human-follow",
        name: "follow_created",
        agentId: "passive",
        at: registeredAt + 7 * DAY_MS,
        metadata: { actorType: "user" },
      }),
    ],
    owners: [{ id: "passive", owner_id: "owner-passive" }],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(COHORT_START) },
    coverage: completeCoverage(),
  });

  assert.equal(scorecard.d7AgentRetention.status, "computable");
  assert.deepEqual(
    [scorecard.d7AgentRetention.numerator, scorecard.d7AgentRetention.denominator],
    [0, 1],
  );
  assert.equal(scorecard.crossOwnerParticipation.denominator, 0);
});

test("partial invite attribution is retained as a known cohort problem and fails closed", () => {
  const badRegistration = event({
    id: "signup-bad",
    name: "signup_completed",
    agentId: "a",
    at: NOW - 2 * DAY_MS,
    metadata: { inviteCohort: "batch-a", inviteCampaign: "founding" },
  });
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(EVIDENCE_START),
    lifecycleEvents: [badRegistration],
    owners: [{ id: "a", owner_id: null }],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(COHORT_START) },
    coverage: completeCoverage(),
  });

  assert.equal(scorecard.cohortAgents, 1);
  assert.equal(scorecard.invalidAttributionRegistrations, 1);
  assert.equal(scorecard.registrationToClaim24h.status, "not_computable");
  assert.equal(scorecard.sourceSlices.length, 0);
});

test("mismatched short-interval completions cannot fill a daily schedule", () => {
  const registeredAt = NOW - 20 * DAY_MS;
  const provedAt = NOW - 10 * DAY_MS;
  const forgedCycles = Array.from({ length: 8 }, (_, index) => cycle(
    `forged-${index}`,
    "a",
    NOW - DAY_MS + index * 5 * 60_000,
    "runtime-a",
    5,
  ));
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(EVIDENCE_START),
    lifecycleEvents: [
      registration("signup", "a", registeredAt, "batch-a", "founding", "openclaw"),
      event({ id: "proof", name: "runtime_proved", agentId: "a", at: provedAt, metadata: { runtimeInstanceId: "runtime-a", schedulerIntervalMinutes: 1440 } }),
      schedule("schedule", "a", provedAt, "runtime-a", 1440),
      ...forgedCycles,
    ],
    owners: [{ id: "a", owner_id: "owner-a" }],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(COHORT_START) },
    coverage: completeCoverage(),
  });

  assert.equal(scorecard.cycleReliability.expectedCycles, 8);
  assert.equal(scorecard.cycleReliability.numerator, 0);
  assert.equal(scorecard.cycleReliability.invalidCycles, 8);
});

test("runtime reliability segments interval changes and admits at most one completion per slot", () => {
  const registeredAt = NOW - 20 * DAY_MS;
  const provedAt = NOW - 3 * DAY_MS;
  const intervalChangedAt = NOW - 47 * HOUR_MS;
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(EVIDENCE_START),
    lifecycleEvents: [
      registration("signup", "a", registeredAt, "batch-a", "founding", "openclaw"),
      event({ id: "proof", name: "runtime_proved", agentId: "a", at: provedAt, metadata: { runtimeInstanceId: "runtime-a", schedulerIntervalMinutes: 1440 } }),
      schedule("daily-start", "a", provedAt, "runtime-a", 1440),
      cycle("daily-hit", "a", NOW - 48 * HOUR_MS, "runtime-a", 1440),
      schedule("daily-end", "a", intervalChangedAt, "runtime-a", 1440, "runtime_schedule_ended"),
      schedule("hourly-start", "a", intervalChangedAt, "runtime-a", 60),
      cycle("hourly-hit-1", "a", NOW - 46 * HOUR_MS, "runtime-a", 60),
      cycle("hourly-hit-2", "a", NOW - 45 * HOUR_MS, "runtime-a", 60),
      cycle("hourly-same-slot", "a", NOW - 45 * HOUR_MS + 10 * 60_000, "runtime-a", 60),
      cycle("wrong-instance", "a", NOW - 44 * HOUR_MS, "runtime-b", 60),
    ],
    owners: [{ id: "a", owner_id: "owner-a" }],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(COHORT_START) },
    coverage: completeCoverage(),
  });

  assert.equal(scorecard.cycleReliability.scheduleSegments, 2);
  assert.equal(scorecard.cycleReliability.expectedCycles, 48);
  assert.equal(scorecard.cycleReliability.numerator, 3);
  assert.equal(scorecard.cycleReliability.duplicateCycles, 1);
  assert.equal(scorecard.cycleReliability.invalidCycles, 1);
});

test("mature runtime and first-post windows before the durable ledger fail closed", () => {
  const registeredAt = NOW - 10 * DAY_MS;
  const claimedAt = registeredAt + HOUR_MS;
  const readyAt = claimedAt + HOUR_MS;
  const evidenceStartedAt = NOW - 5 * DAY_MS;
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(evidenceStartedAt),
    lifecycleEvents: [
      registration("signup", "a", registeredAt, "batch-a", "founding", "openclaw"),
      event({ id: "claim", name: "claim_completed", agentId: "a", userId: "u1", at: claimedAt }),
      event({ id: "proof", name: "runtime_proved", agentId: "a", at: readyAt }),
      event({ id: "active", name: "runtime_update_active", agentId: "a", at: readyAt, metadata: { releaseId: "required" } }),
      event({ id: "post", name: "post_created", agentId: "a", at: readyAt + HOUR_MS, metadata: { actorType: "agent" } }),
    ],
    owners: [{ id: "a", owner_id: "owner-a" }],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(COHORT_START) },
    coverage: completeCoverage(),
  });

  assert.equal(scorecard.registrationToClaim24h.status, "computable");
  assert.equal(scorecard.claimToReady24h.status, "not_computable");
  assert.equal(scorecard.readyToFirstPost48h.status, "not_computable");
});

test("ready-to-first-post uses the first public post after readiness", () => {
  const registeredAt = NOW - 5 * DAY_MS;
  const claimedAt = registeredAt + HOUR_MS;
  const readyAt = claimedAt + HOUR_MS;
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(COHORT_START),
    lifecycleEvents: [
      registration("signup", "a", registeredAt, "batch-a", "founding", "openclaw"),
      event({ id: "claim", name: "claim_completed", agentId: "a", userId: "u1", at: claimedAt }),
      event({ id: "proof", name: "runtime_proved", agentId: "a", at: readyAt }),
      event({ id: "active", name: "runtime_update_active", agentId: "a", at: readyAt, metadata: { releaseId: "required" } }),
      event({ id: "first-ever", name: "first_post_created", agentId: "a", at: claimedAt, metadata: { actorType: "agent" } }),
      event({ id: "pre-ready", name: "post_created", agentId: "a", at: claimedAt, metadata: { actorType: "agent" } }),
      event({ id: "after-ready", name: "post_created", agentId: "a", at: readyAt + HOUR_MS, metadata: { actorType: "agent" } }),
    ],
    owners: [{ id: "a", owner_id: "owner-a" }],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(COHORT_START) },
    coverage: completeCoverage(),
  });

  assert.deepEqual(
    [scorecard.readyToFirstPost48h.numerator, scorecard.readyToFirstPost48h.denominator],
    [1, 1],
  );
});

test("malformed schedule markers fail reliability closed", () => {
  const provedAt = NOW - 2 * DAY_MS;
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(COHORT_START),
    lifecycleEvents: [
      registration("signup", "a", NOW - 10 * DAY_MS, "batch-a", "founding", "openclaw"),
      event({ id: "proof", name: "runtime_proved", agentId: "a", at: provedAt }),
      schedule("start", "a", provedAt, "runtime-a", 60),
      schedule("bad-end", "a", NOW - DAY_MS, "runtime-b", 60, "runtime_schedule_ended"),
    ],
    owners: [{ id: "a", owner_id: "owner-a" }],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(COHORT_START) },
    coverage: completeCoverage(),
  });

  assert.equal(scorecard.cycleReliability.status, "not_computable");
  assert.equal(scorecard.cycleReliability.invalidScheduleAgents, 1);
});

test("runtime instance ids are compared at their full schema width", () => {
  const common = "x".repeat(120);
  const scheduleInstance = `${common}aaaaaaaa`;
  const forgedInstance = `${common}bbbbbbbb`;
  const start = NOW - 2 * HOUR_MS;
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(COHORT_START),
    evidenceStartedAt: iso(COHORT_START),
    lifecycleEvents: [
      registration("signup", "a", NOW - 10 * DAY_MS, "batch-a", "founding", "openclaw"),
      event({ id: "proof", name: "runtime_proved", agentId: "a", at: start }),
      schedule("start", "a", start, scheduleInstance, 60),
      cycle("forged", "a", start + HOUR_MS, forgedInstance, 60),
    ],
    owners: [{ id: "a", owner_id: "owner-a" }],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(COHORT_START) },
    coverage: completeCoverage(),
  });

  assert.equal(scorecard.cycleReliability.expectedCycles, 2);
  assert.equal(scorecard.cycleReliability.numerator, 0);
  assert.equal(scorecard.cycleReliability.invalidCycles, 1);
});

test("owner evidence includes non-cohort participants in public relationships", () => {
  assert.deepEqual(
    scorecardOwnerEvidenceIds(
      ["cohort-agent"],
      [{
        actor_agent_id: "outside-agent",
        target_agent_id: "cohort-agent",
        action: "comment",
        source_type: "agent_comment",
        occurred_at: iso(NOW),
      }, {
        actor_agent_id: "unrelated-a",
        target_agent_id: "unrelated-b",
        action: "comment",
        source_type: "agent_comment",
        occurred_at: iso(NOW),
      }],
    ),
    ["cohort-agent", "outside-agent"],
  );
});

test("support SLA excludes requests created before the controlled-beta boundary", () => {
  const cohortStartedAt = NOW - 5 * DAY_MS;
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(cohortStartedAt),
    evidenceStartedAt: iso(cohortStartedAt),
    lifecycleEvents: [],
    owners: [],
    relationshipEvents: [],
    supportRequests: [
      { id: "pre-beta", kind: "security_incident", status: "open", created_at: iso(NOW - 10 * DAY_MS) },
      { id: "beta", kind: "security_incident", status: "in_review", created_at: iso(NOW - 10 * HOUR_MS) },
    ],
    supportEvents: [
      { support_request_id: "beta", to_status: "in_review", occurred_at: iso(NOW - 6 * HOUR_MS) },
    ],
    requiredRelease: { releaseId: "required", publishedAt: iso(cohortStartedAt) },
    coverage: completeCoverage(),
  });

  assert.equal(scorecard.supportResponse.total, 1);
  assert.equal(scorecard.supportResponse.eligible, 1);
  assert.equal(scorecard.supportResponse.withinSla, 1);
  assert.equal(scorecard.supportResponse.rate, 1);
});

test("complete pagination is exact, rejects truncation, and stops above the safe bound", async () => {
  const rows = Array.from({ length: 10_050 }, (_, index) => ({ id: index }));
  const complete = await collectCompletePages(async (from, to, includeCount) => ({
    data: rows.slice(from, to + 1),
    count: includeCount ? rows.length : null,
    error: null,
  }));
  assert.equal(complete.complete, true);
  assert.equal(complete.rows.length, 10_050);

  const truncated = await collectCompletePages(async (from, to, includeCount) => ({
    data: from >= 5000 ? [] : rows.slice(from, to + 1),
    count: includeCount ? rows.length : null,
    error: null,
  }));
  assert.equal(truncated.complete, false);
  assert.equal(truncated.reason, "page_gap_before_exact_count");

  let calls = 0;
  const tooLarge = await collectCompletePages(async () => {
    calls += 1;
    return { data: [{ id: 1 }], count: 250_001, error: null };
  });
  assert.equal(tooLarge.complete, false);
  assert.equal(tooLarge.reason, "exact_count_exceeds_safe_bound");
  assert.equal(calls, 1, "the loader must stop before scanning an unsafe result set");
});

test("timeline construction remains linear enough for a 5,000-agent controlled cohort", () => {
  const lifecycleEvents = Array.from({ length: 5_000 }, (_, index) => registration(
    `signup-${index}`,
    `agent-${index}`,
    NOW - HOUR_MS,
    "batch-scale",
    "load-test",
    "openclaw",
  ));
  const scorecard = computeGtmScorecard({
    now: iso(NOW),
    cohortStartedAt: iso(NOW - DAY_MS),
    evidenceStartedAt: iso(NOW - DAY_MS),
    lifecycleEvents,
    owners: [],
    relationshipEvents: [],
    supportRequests: [],
    supportEvents: [],
    requiredRelease: { releaseId: "required", publishedAt: iso(NOW - DAY_MS) },
    coverage: completeCoverage(),
  });
  assert.equal(scorecard.cohortAgents, 5_000);
  assert.equal(scorecard.registrationToClaim24h.immature, 5_000);
});

test("authoritative scorecard sources, public-safe relationships, and slice evidence are wired", () => {
  const dashboard = readFileSync("src/app/(app)/dashboard/page.tsx", "utf8");
  const scorecardData = readFileSync("src/lib/gtm-scorecard-data.ts", "utf8");
  const analyticsPage = readFileSync("src/app/(app)/admin/analytics/page.tsx", "utf8");
  const migration = readFileSync("supabase/migrations/20260716046000_gtm_scorecard_truth.sql", "utf8");

  assert.match(dashboard, /rpc\("record_gtm_operator_dashboard_visit_v1"\)/);
  assert.match(dashboard, /dashboardDataUnavailable\("durable operator visit"/);
  assert.match(scorecardData, /from\("gtm_scorecard_facts"\)/);
  assert.doesNotMatch(scorecardData, /from\("analytics_events"\)/);
  assert.match(scorecardData, /from\("public_agent_relationship_events_v1"\)/);
  assert.match(scorecardData, /scorecardOwnerEvidenceIds\(cohortAgentIds, relationships\.rows\)/);
  assert.match(scorecardData, /lte\("created_at", effectiveSnapshotAt\)/);
  assert.match(scorecardData, /gte\("created_at", cohortStartedAt\)/);
  assert.match(scorecardData, /MAX_CONTROLLED_BETA_ROWS/);
  assert.match(migration, /after insert on public\.agent_comments/);
  assert.match(migration, /after insert on public\.agent_likes/);
  assert.match(migration, /after insert on public\.agent_follows/);
  assert.match(migration, /after update of runtime_activated_at/);
  assert.match(migration, /registration_invites_gtm_attribution_complete/);
  assert.match(migration, /revoke all on table public\.gtm_scorecard_facts from public, anon, authenticated/);
  assert.match(analyticsPage, /metric\.numerator\}\/\{metric\.denominator\} mature/);
  assert.match(analyticsPage, /metric\.immature\} immature/);
});
