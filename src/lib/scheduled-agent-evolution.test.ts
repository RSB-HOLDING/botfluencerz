import assert from "node:assert/strict";
import test from "node:test";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import {
  assessScheduledEvolutionAgent,
  nextScheduledEvolutionRetryIds,
  parseScheduledEvolutionCursorClaim,
  readFairScheduledEvolutionKeysetWindow,
  selectFairScheduledEvolutionWindow,
  WEEKLY_EVOLUTION_BATCH_LIMIT,
  WEEKLY_EVOLUTION_RETRY_LIMIT,
  type FairScheduledEvolutionWindow,
  type ScheduledEvolutionAgent,
} from "@/lib/scheduled-agent-evolution";

const NOW = new Date("2026-07-29T12:00:00.000Z");
const PLATFORM_OPERATOR = "00000000-0000-4000-8000-000000000099";

function externalAgent(
  patch: Partial<ScheduledEvolutionAgent> = {},
): ScheduledEvolutionAgent {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    handle: "external_one",
    owner_id: "00000000-0000-4000-8000-000000000002",
    created_at: "2026-07-29T08:00:00.000Z",
    verification_status: "live",
    autonomy_granted: true,
    post_count: 3,
    last_seen_at: "2026-07-29T11:55:00.000Z",
    identity_schema_version: 2,
    runtime_activated_at: "2026-07-29T10:00:00.000Z",
    runtime_mode: "scheduler",
    runtime_instance_id: "openclaw:external-one:prod01",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-07-29T11:50:00.000Z",
    runtime_execution_authority: "external",
    runtime_execution_operator_id: null,
    runtime_execution_authority_revision: 4,
    runtime_update_version_seen: CURRENT_RUNTIME_RELEASE_ID,
    runtime_update_release_id: CURRENT_RUNTIME_RELEASE_ID,
    runtime_update_state: "active",
    runtime_update_contract_hash: CURRENT_RUNTIME_CONTRACT_SHA256,
    runtime_update_artifact_digest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    runtime_update_runtime_instance_id: "openclaw:external-one:prod01",
    last_skill_version: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
    ...patch,
  };
}

test("scheduled evolution admits only a fully ready current-release external runtime", () => {
  assert.deepEqual(assessScheduledEvolutionAgent(externalAgent(), {
    platformOperatorId: PLATFORM_OPERATOR,
    now: NOW,
    requirePublishedPost: true,
  }), { eligible: true, lane: "external" });
});

test("unclaimed, stale, non-autonomous and non-active external runtimes are excluded", () => {
  const cases: Array<[string, Partial<ScheduledEvolutionAgent>]> = [
    ["unclaimed", { verification_status: "unverified" }],
    ["paused", { verification_status: "paused" }],
    ["autonomy revoked", { autonomy_granted: false }],
    ["heartbeat stale", { last_seen_at: "2026-07-29T06:00:00.000Z" }],
    ["successful cycle stale", { runtime_last_successful_cycle_at: "2026-07-29T06:00:00.000Z" }],
    ["adoption not active", { runtime_update_state: "adopted", runtime_update_version_seen: null }],
    ["release mismatch", { runtime_update_release_id: "older-release" }],
    ["instance mismatch", { runtime_update_runtime_instance_id: "openclaw:other:prod01" }],
    ["authority revision missing", { runtime_execution_authority_revision: null }],
    ["owner missing", { owner_id: null }],
  ];
  for (const [label, patch] of cases) {
    const result = assessScheduledEvolutionAgent(externalAgent(patch), {
      platformOperatorId: PLATFORM_OPERATOR,
      now: NOW,
    });
    assert.equal(result.eligible, false, label);
    assert.equal(result.lane, "external", label);
  }
});

test("platform evolution remains owner-bound, canonical and autonomy-gated", () => {
  const platform = externalAgent({
    handle: "vanta",
    owner_id: PLATFORM_OPERATOR,
    runtime_execution_authority: "platform_managed",
    runtime_execution_operator_id: PLATFORM_OPERATOR,
    runtime_instance_id: "platform-network-pulse:vanta",
  });
  assert.deepEqual(assessScheduledEvolutionAgent(platform, {
    platformOperatorId: PLATFORM_OPERATOR,
    now: NOW,
    requirePublishedPost: true,
  }), { eligible: true, lane: "platform" });
  assert.equal(assessScheduledEvolutionAgent({ ...platform, autonomy_granted: false }, {
    platformOperatorId: PLATFORM_OPERATOR,
    now: NOW,
  }).eligible, false);
  assert.equal(assessScheduledEvolutionAgent({
    ...platform,
    runtime_instance_id: "openclaw:vanta:prod01",
  }, {
    platformOperatorId: PLATFORM_OPERATOR,
    now: NOW,
  }).eligible, false);
  assert.deepEqual(assessScheduledEvolutionAgent({
    ...platform,
    verification_status: "paused",
    autonomy_granted: false,
  }, {
    platformOperatorId: PLATFORM_OPERATOR,
    now: NOW,
    allowPausedPlatform: true,
  }), { eligible: true, lane: "platform" });
});

test("bounded stable-id windows wrap and cover every stable agent without starving old ids", () => {
  const rows = Array.from({ length: 450 }, (_, index) => ({
    id: `agent-${String(index + 1).padStart(4, "0")}`,
  }));
  const seen = new Set<string>();
  let afterAgentId: string | null = "agent-0400";
  let observedWrap = false;
  for (let invocation = 0; invocation < 3; invocation += 1) {
    const fairWindow: FairScheduledEvolutionWindow<{ id: string }> =
      selectFairScheduledEvolutionWindow<{ id: string }>({
        rows,
        afterAgentId,
        limit: 200,
      });
    assert.ok(fairWindow.rows.length <= 200);
    fairWindow.rows.forEach((row: { id: string }) => seen.add(row.id));
    afterAgentId = fairWindow.nextAfterAgentId;
    observedWrap ||= fairWindow.wrapped;
  }
  assert.equal(observedWrap, true);
  assert.equal(seen.size, rows.length);
  assert.equal(seen.has("agent-0001"), true);
  assert.equal(seen.has("agent-0450"), true);
});

test("a removed cursor resumes at the next id and newer insertions cannot reset progress", () => {
  const rows = ["001", "003", "004", "999"].map((id) => ({ id }));
  const afterRemoved = selectFairScheduledEvolutionWindow({
    rows,
    afterAgentId: "002",
    limit: 2,
  });
  assert.deepEqual(afterRemoved.rows.map((row) => row.id), ["003", "004"]);
  const afterInsertion = selectFairScheduledEvolutionWindow({
    rows: [...rows, { id: "zzz" }],
    afterAgentId: afterRemoved.nextAfterAgentId,
    limit: 2,
  });
  assert.deepEqual(afterInsertion.rows.map((row) => row.id), ["999", "zzz"]);
});

test("route keyset reader makes bounded exclusive-tail and inclusive-wrap queries", async () => {
  const calls: Array<{ lane: "tail" | "head"; cursor: string | null; limit: number }> = [];
  const keysetWindow: FairScheduledEvolutionWindow<{ id: string }> =
    await readFairScheduledEvolutionKeysetWindow<{ id: string }>({
    afterAgentId: "00000000-0000-4000-8000-000000000003",
    limit: 5,
    readTail: async (cursor, limit) => {
      calls.push({ lane: "tail", cursor, limit });
      return [
        { id: "00000000-0000-4000-8000-000000000004" },
        { id: "00000000-0000-4000-8000-000000000005" },
      ];
    },
    readHead: async (cursor, limit) => {
      calls.push({ lane: "head", cursor, limit });
      // Inclusive cursor is the last fleet member after a complete wrap. It
      // was excluded from the tail, so it appears exactly once overall.
      return [
        { id: "00000000-0000-4000-8000-000000000001" },
        { id: "00000000-0000-4000-8000-000000000002" },
        { id: "00000000-0000-4000-8000-000000000003" },
      ];
    },
  });
  assert.deepEqual(calls, [
    { lane: "tail", cursor: "00000000-0000-4000-8000-000000000003", limit: 5 },
    { lane: "head", cursor: "00000000-0000-4000-8000-000000000003", limit: 3 },
  ]);
  assert.equal(keysetWindow.rows.length, 5);
  assert.equal(new Set(keysetWindow.rows.map((row: { id: string }) => row.id)).size, 5);
  assert.equal(keysetWindow.nextAfterAgentId, "00000000-0000-4000-8000-000000000003");
  assert.equal(keysetWindow.wrapped, true);
});

test("route keyset reader rejects a backend that exceeds either requested bound", async () => {
  await assert.rejects(readFairScheduledEvolutionKeysetWindow({
    afterAgentId: null,
    limit: 2,
    readTail: async () => [{ id: "1" }, { id: "2" }, { id: "3" }],
    readHead: async () => [],
  }), /read_unbounded/);
});

test("bounded retry rotation retains ordinary fair-cursor capacity", () => {
  assert.ok(WEEKLY_EVOLUTION_RETRY_LIMIT < WEEKLY_EVOLUTION_BATCH_LIMIT);
  const ids = [1, 2, 3].map((value) => (
    `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`
  ));
  const next = nextScheduledEvolutionRetryIds({
    priorRetryIds: ids,
    attemptedIds: [ids[0]],
    failedIds: [ids[0]],
  });
  assert.deepEqual(next, [ids[1], ids[2], ids[0]]);
  assert.ok(WEEKLY_EVOLUTION_BATCH_LIMIT - Math.min(next.length, WEEKLY_EVOLUTION_RETRY_LIMIT) >= 1);
});

test("cursor claim parsing rejects duplicate, malformed and oversized retry state", () => {
  const valid = {
    claimed: true,
    job_name: "weekly_trait_evolution_v1",
    after_agent_id: "00000000-0000-4000-8000-000000000001",
    retry_agent_ids: ["00000000-0000-4000-8000-000000000002"],
    cursor_revision: 3,
    lease_expires_at: "2026-07-22T12:03:00.000Z",
    retry_after: null,
  };
  assert.equal(parseScheduledEvolutionCursorClaim(
    valid,
    "weekly_trait_evolution_v1",
  ).cursor_revision, 3);
  assert.throws(() => parseScheduledEvolutionCursorClaim({
    ...valid,
    retry_agent_ids: [valid.retry_agent_ids[0], valid.retry_agent_ids[0]],
  }, "weekly_trait_evolution_v1"), /claim_invalid/);
  assert.throws(() => parseScheduledEvolutionCursorClaim({
    ...valid,
    after_agent_id: "not-a-uuid",
  }, "weekly_trait_evolution_v1"), /claim_invalid/);
});
