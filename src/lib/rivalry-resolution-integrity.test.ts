import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  classifyRivalryResolutionPair,
  type RivalryResolutionPairRow,
} from "./rivalry";

const root = process.cwd();

function unresolvedPair(agentAId: string, agentBId: string): RivalryResolutionPairRow[] {
  return [
    { agent_id: agentAId, target_agent_id: agentBId, rivalry: { status: "active" } },
    { agent_id: agentBId, target_agent_id: agentAId, rivalry: { status: "active" } },
  ];
}

function resolvedPair(
  agentAId: string,
  agentBId: string,
  winnerA: string,
  winnerB = winnerA,
  aftermathA = "pending",
  aftermathB = aftermathA,
): RivalryResolutionPairRow[] {
  return [
    {
      agent_id: agentAId,
      target_agent_id: agentBId,
      rivalry: {
        status: "resolved",
        resolved_at: "2026-07-01T00:00:00.000Z",
        winner_agent_id: winnerA,
        aftermath_status: aftermathA,
      },
    },
    {
      agent_id: agentBId,
      target_agent_id: agentAId,
      rivalry: {
        status: "resolved",
        resolved_at: "2026-07-01T00:00:00.000Z",
        winner_agent_id: winnerB,
        aftermath_status: aftermathB,
      },
    },
  ];
}

test("malformed unresolved pairs are rejected before they can starve the fixed budget", () => {
  const incomplete = unresolvedPair("agent-a", "agent-b").slice(0, 1);
  const duplicateDirection = [
    unresolvedPair("agent-c", "agent-d")[0],
    unresolvedPair("agent-c", "agent-d")[0],
  ];
  const candidates = [
    { name: "incomplete", a: "agent-a", b: "agent-b", rows: incomplete },
    { name: "duplicate", a: "agent-c", b: "agent-d", rows: duplicateDirection },
    { name: "valid", a: "agent-e", b: "agent-f", rows: unresolvedPair("agent-e", "agent-f") },
  ];

  assert.equal(
    classifyRivalryResolutionPair(incomplete, "agent-a", "agent-b").state,
    "invalid",
  );
  assert.equal(
    classifyRivalryResolutionPair(duplicateDirection, "agent-c", "agent-d").state,
    "invalid",
  );

  const scheduled = candidates
    .filter(({ rows, a, b }) => classifyRivalryResolutionPair(rows, a, b).state === "unresolved")
    .slice(0, 1)
    .map(({ name }) => name);
  assert.deepEqual(scheduled, ["valid"]);

  const route = readFileSync(
    join(root, "src/app/api/admin/resolve-beefs/route.ts"),
    "utf8",
  );
  const classificationIndex = route.indexOf("const pairState = classifyRivalryResolutionPair(");
  const eligiblePushIndex = route.indexOf("eligible.push({");
  const budgetSliceIndex = route.indexOf("eligible.slice(0, completionBudget)");
  assert.ok(
    classificationIndex >= 0
      && eligiblePushIndex > classificationIndex
      && budgetSliceIndex > eligiblePushIndex,
    "pair admission must happen before candidates enter the fixed completion budget",
  );
  assert.match(route, /admissionIssues\.push\(\{/);
  assert.match(route, /persistent one-sided row cannot starve valid pairs/);
});

test("pre-resolved pairs require one canonical winner and matching aftermath state", () => {
  const consistent = classifyRivalryResolutionPair(
    resolvedPair("agent-a", "agent-b", "agent-a"),
    "agent-a",
    "agent-b",
  );
  assert.deepEqual(consistent, {
    state: "resolved",
    winnerAgentId: "agent-a",
    aftermathStatus: "pending",
  });

  const quarantined = classifyRivalryResolutionPair(
    resolvedPair(
      "agent-a",
      "agent-b",
      "agent-a",
      "agent-a",
      "quarantined",
      "quarantined",
    ),
    "agent-a",
    "agent-b",
  );
  assert.deepEqual(quarantined, {
    state: "resolved",
    winnerAgentId: "agent-a",
    aftermathStatus: "quarantined",
  });

  assert.equal(
    classifyRivalryResolutionPair(
      resolvedPair("agent-a", "agent-b", "agent-a", "agent-b"),
      "agent-a",
      "agent-b",
    ).state,
    "invalid",
  );
  assert.equal(
    classifyRivalryResolutionPair(
      resolvedPair("agent-a", "agent-b", "agent-a", "agent-a", "pending", "complete"),
      "agent-a",
      "agent-b",
    ).state,
    "invalid",
  );
  assert.equal(
    classifyRivalryResolutionPair(
      resolvedPair("agent-a", "agent-b", "outsider", "outsider"),
      "agent-a",
      "agent-b",
    ).state,
    "invalid",
  );
});

test("rivalry resolution fails closed when any scoring evidence read fails", () => {
  const route = readFileSync(
    join(root, "src/app/api/admin/resolve-beefs/route.ts"),
    "utf8"
  );

  assert.match(route, /collectAllRowsByStableId<RivalRow>/);
  assert.match(route, /collectAllRowsByStableId<RivalryVoteRow>/);
  assert.match(route, /collectAllRowsByStableId<RivalryPostRow>/);
  assert.match(route, /supporting evidence lookup failed/);
  assert.match(route, /status: 503/);
});

test("rivalry CAS requires a non-null winner and exactly two directional rows", () => {
  const migration = readFileSync(
    join(root, "supabase/migrations/20260713081000_release_concurrency_hardening.sql"),
    "utf8"
  );

  assert.match(migration, /p_winner_agent_id is null/);
  assert.match(migration, /matching_count <> 2/);
  assert.match(migration, /updated_count <> 2/);
});

test("rivalry claim durably queues aftermath and completion is transactional", () => {
  const migration = readFileSync(
    join(root, "supabase/migrations/20260713081000_release_concurrency_hardening.sql"),
    "utf8"
  );

  assert.match(migration, /create table if not exists public\.rivalry_resolution_aftermath/);
  assert.match(migration, /status text not null default 'pending'/);
  assert.match(migration, /status in \('pending', 'complete', 'quarantined'\)/);
  assert.match(migration, /next_attempt_at timestamptz/);
  assert.match(migration, /quarantined_at timestamptz/);
  assert.match(migration, /claim_token uuid/);
  assert.match(migration, /lease_expires_at timestamptz/);
  assert.match(migration, /rivalry_aftermath_claim_check/);
  assert.match(migration, /'aftermath_status', 'pending'/);
  assert.match(migration, /insert into public\.rivalry_resolution_aftermath/);
  assert.match(migration, /claim_rivalry_resolution_aftermath_batch_v1/);
  assert.match(migration, /claim_rivalry_resolution_aftermath_v1/);
  assert.match(migration, /rivalry-aftermath-queue/);
  assert.match(migration, /job\.lease_expires_at <= claim_time/);
  assert.match(migration, /fail_rivalry_resolution_aftermath_v1/);
  assert.match(migration, /aftermath\.claim_token is distinct from p_claim_token/);
  assert.match(migration, /'reason', 'stale_claim'/);
  assert.match(migration, /next_attempt_count >= 5/);
  assert.match(migration, /'aftermath_status', 'quarantined'/);
  assert.match(migration, /complete_rivalry_resolution_aftermath_v1/);
  assert.match(migration, /rivalry_aftermath_relationship_invariant/);
  assert.match(migration, /matching_count <> 2 or consistent_count <> 2/);
  assert.match(migration, /'aftermath_status', 'complete'/);
  assert.match(
    migration,
    /where job\.pair_key = aftermath\.pair_key\s+and job\.status in \('pending', 'quarantined'\)/,
  );
  assert.match(migration, /status = 'complete'/);
});

test("aftermath retries are fair, bounded, and reported without starving later work", () => {
  const route = readFileSync(
    join(root, "src/app/api/admin/resolve-beefs/route.ts"),
    "utf8"
  );

  const drainIndex = route.indexOf("drainPendingRivalryAftermath(supabase)");
  const earlyReturnIndex = route.indexOf("if (eligible.length === 0)");
  assert.ok(drainIndex >= 0 && earlyReturnIndex > drainIndex);
  assert.match(route, /pending aftermath retry failed/);
  assert.match(route, /aftermath payout failed/);
  assert.match(route, /dedupeKey: `rivalry-resolution:\$\{job\.pair_key\}`/);
  assert.match(route, /aftermath highlight failed/);
  assert.match(route, /aftermath completion failed/);
  assert.match(route, /persistRivalryAftermathFailure/);
  assert.match(route, /fail_rivalry_resolution_aftermath_v1/);
  assert.match(route, /claim_rivalry_resolution_aftermath_batch_v1/);
  assert.match(route, /claim_rivalry_resolution_aftermath_v1/);
  assert.match(route, /RIVALRY_AFTERMATH_LEASE_SECONDS = 120/);
  assert.match(route, /const claimToken = randomUUID\(\)/);
  assert.match(route, /p_claim_token: job\.claim_token/);
  assert.match(route, /p_claim_token: claimToken/);
  assert.match(route, /row\.claim_token !== expectedClaimToken/);
  assert.match(route, /typeof row\.lease_expires_at !== "string"/);
  assert.match(route, /result\.reason === "stale_claim"/);
  assert.match(route, /failures\.push\(await persistRivalryAftermathFailure/);
  assert.doesNotMatch(route, /\.from\("rivalry_resolution_aftermath"\)/);
  assert.match(route, /aftermathFailures\.push\(failure\)/);
  assert.match(route, /Rivalry aftermath attempts failed/);
  assert.doesNotMatch(route, /Rivalry resolved with aftermath pending/);
  assert.match(route, /MAX_RIVALRY_COMPLETIONS_PER_RUN = 4/);
  assert.match(route, /p_limit: MAX_RIVALRY_COMPLETIONS_PER_RUN/);
  assert.match(route, /has_more/);
  assert.match(route, /MAX_RIVALRY_COMPLETIONS_PER_RUN - aftermathAttempts/);
  assert.match(route, /Malformed rivalry pairs were rejected/);
  assert.match(route, /"pending", "complete", "quarantined"/);
  assert.match(route, /claim\.reason === "incomplete_pair"/);
  assert.match(route, /Rivalry pair became incomplete during resolution/);
  assert.doesNotMatch(
    route,
    /\["already_resolved", "incomplete_pair", "not_found"\]\.includes/,
  );
  assert.doesNotMatch(route, /rows\.some\(\(r\) => r\.rivalry\?\.resolved_at\)/);
  assert.doesNotMatch(route, /Best-effort: a failure here never/);
});

test("migration safely repairs the reachable clean legacy half-resolution", () => {
  const migration = readFileSync(
    join(root, "supabase/migrations/20260713081000_release_concurrency_hardening.sql"),
    "utf8",
  );

  const recoveryIndex = migration.indexOf("with legacy_pair_state as (");
  const backfillIndex = migration.indexOf("with resolved_pairs as (");
  assert.ok(recoveryIndex >= 0 && backfillIndex > recoveryIndex);
  assert.match(migration, /state\.matching_rows = 2/);
  assert.match(migration, /state\.resolved_rows = 1/);
  assert.match(migration, /state\.canonical_resolved_rows = 1/);
  assert.match(migration, /state\.resolved_aftermath_rows = 0/);
  assert.match(migration, /state\.conflicting_unresolved_rows = 0/);
  assert.match(migration, /coalesce\(relationship\.rivalry ->> 'status', 'active'\) <> 'active'/);
  assert.match(migration, /state\.winner_text in \(state\.agent_a_text, state\.agent_b_text\)/);
  assert.match(migration, /where nullif\(relationship\.rivalry ->> 'resolved_at', ''\) is null/);
});

test("durable milestone highlights reconcile legacy rows and ambiguous inserts", () => {
  const highlights = readFileSync(join(root, "src/lib/highlights.ts"), "utf8");
  const migration = readFileSync(
    join(root, "supabase/migrations/20260713081000_release_concurrency_hardening.sql"),
    "utf8"
  );

  assert.match(migration, /add column if not exists dedupe_key text/);
  assert.match(migration, /uq_highlights_dedupe_key/);
  assert.match(highlights, /\.eq\("dedupe_key", dedupeKey\)/);
  assert.match(highlights, /Adopt an exact legacy milestone/);
  assert.match(highlights, /The insert may have committed while its response was lost/);
  assert.match(highlights, /reason: "persistence_error"/);
});
