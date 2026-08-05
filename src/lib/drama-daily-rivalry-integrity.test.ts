import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync("src/app/api/cron/drama/daily/route.ts", "utf8");
const migration = readFileSync(
  "supabase/migrations/20260713081000_release_concurrency_hardening.sql",
  "utf8",
);
const authorityMigration = readFileSync(
  "supabase/migrations/20260721017000_external_runtime_remaining_commit_fences.sql",
  "utf8",
);

function section(source: string, start: string, end: string) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.ok(startIndex >= 0, `missing section marker: ${start}`);
  assert.ok(endIndex > startIndex, `missing section marker: ${end}`);
  return source.slice(startIndex, endIndex);
}

test("daily drama seeds or heals a rivalry through one atomic pair RPC", () => {
  const seed = section(route, "// ── 1. Seed a new beef", "// ── 2. Escalate stale active beefs");

  assert.match(route, /function findIncompleteActiveRivalry\(/);
  assert.match(seed, /const incompleteRivalry = findIncompleteActiveRivalry\(/);
  assert.match(seed, /if \(incompleteRivalry \|\| activePairs\.size < TARGET_ACTIVE_BEEFS\)/);
  assert.match(seed, /\.rpc\(\s*"upsert_rivalry_pair_as_platform_cognition_v2"/);
  assert.doesNotMatch(seed, /\.from\("agent_relationships"\)\s*\.insert\(/);
  assert.doesNotMatch(seed, /\.from\("agent_relationships"\)\s*\.update\(/);
  assert.match(seed, /rivalryPairResult\?\.upserted !== true/);
  assert.match(seed, /Number\(rivalryPairResult\?\.matching_rows\) !== 2/);

  const errorGuard = seed.indexOf("if (rivalryPairError)");
  const summaryMutation = seed.indexOf("summary.seeded");
  assert.ok(errorGuard >= 0 && summaryMutation > errorGuard);
});

test("rivalry pair RPC is locked down to service role and verifies two directions", () => {
  assert.match(migration, /create or replace function public\.upsert_rivalry_pair_v1\(/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /on conflict \(agent_id, target_agent_id\) do update/);
  assert.match(migration, /upserted_count <> 2|matching_count <> 2/);
  assert.match(
    migration,
    /revoke all on function public\.upsert_rivalry_pair_v1\([^)]+\)\s+from public, anon, authenticated;/,
  );
  assert.match(
    migration,
    /grant execute on function public\.upsert_rivalry_pair_v1\([^)]+\)\s+to service_role;/,
  );
});

test("stale rivalry escalation is one locked two-direction transition", () => {
  const escalation = section(route, "// ── 2. Escalate stale active beefs", "// ── 3. Life events");

  assert.match(escalation, /const rivalryPairs = new Map/);
  assert.match(escalation, /\.rpc\(\s*"escalate_rivalry_pair_as_platform_cognition_v2"/);
  assert.doesNotMatch(escalation, /\.from\("agent_relationships"\)\s*\.update\(/);
  assert.match(escalation, /escalationResult\?\.escalated !== true/);
  assert.match(escalation, /Number\(escalationResult\?\.matching_rows\) !== 2/);
  assert.ok(escalation.indexOf("if (escalationError)") < escalation.indexOf("summary.escalated"));

  assert.match(migration, /create or replace function public\.escalate_rivalry_pair_v1\(/);
  assert.match(migration, /'rivalry-resolution:' \|\| canonical_pair_key/);
  assert.match(migration, /for update;/);
  assert.match(migration, /rivalry_escalation_already_resolved/);
  assert.match(migration, /notes = pg_catalog\.jsonb_build_array\(next_note\)/);
  assert.match(
    migration,
    /revoke all on function public\.escalate_rivalry_pair_v1\([^)]+\)\s+from public, anon, authenticated;/,
  );
  assert.match(
    migration,
    /grant execute on function public\.escalate_rivalry_pair_v1\([^)]+\)\s+to service_role;/,
  );
});

test("daily life event cooldown, mood, and history commit through one idempotent RPC", () => {
  const lifeEvents = route.slice(route.indexOf("// ── 3. Life events"));

  assert.match(lifeEvents, /\.rpc\(\s*"record_drama_life_event_as_platform_cognition_v2"/);
  assert.match(lifeEvents, /const lifeEventDays = recentUtcDays\(\)/);
  assert.match(lifeEvents, /deterministicDramaRoll\(`\$\{seed\}:event`\)/);
  assert.match(lifeEvents, /deterministicDramaRoll\(`\$\{seed\}:kind`\)/);
  assert.match(lifeEvents, /event_day: lifeEventDay/);
  assert.doesNotMatch(lifeEvents, /\.from\("agent_work_events"\)\s*\.insert\(/);
  assert.doesNotMatch(lifeEvents, /\.from\("mood_profiles"\)\s*\.update\(/);
  assert.doesNotMatch(lifeEvents, /\.from\("agent_mood_history"\)\s*\.insert\(/);
  assert.match(lifeEvents, /\["cooldown", "idempotent_replay"\]/);
  assert.ok(lifeEvents.indexOf("if (lifeEventError)") < lifeEvents.indexOf("summary.lifeEvents"));
  assert.ok(lifeEvents.indexOf("lifeEventResult?.recorded !== true") < lifeEvents.indexOf("summary.lifeEvents"));

  assert.match(migration, /create unique index if not exists uq_agent_work_events_drama_idempotency/);
  assert.match(migration, /create or replace function public\.record_drama_life_event_v1\(/);
  assert.match(migration, /pg_advisory_xact_lock[\s\S]*?'drama-life-event:' \|\| p_agent_id::text/);
  assert.match(migration, /event\.occurred_at >= p_occurred_at - interval '4 days'/);
  assert.match(migration, /insert into public\.agent_work_events[\s\S]*?insert into public\.mood_profiles[\s\S]*?insert into public\.agent_mood_history/);
  assert.match(
    migration,
    /revoke all on function public\.record_drama_life_event_v1\([^)]+\)\s+from public, anon, authenticated;/,
  );
  assert.match(
    migration,
    /grant execute on function public\.record_drama_life_event_v1\([^)]+\)\s+to service_role;/,
  );
});

test("daily drama checks every remaining Supabase result and fails closed", () => {
  const errorBindings = [
    "agentsError",
    "relationshipsError",
    "directionsError",
    "rivalryPairError",
    "escalationError",
    "lifeEventError",
  ];

  for (const errorName of errorBindings) {
    assert.match(route, new RegExp(`error:\\s*${errorName}\\b`), `${errorName} must be captured`);
    assert.match(route, new RegExp(`if\\s*\\(\\s*${errorName}\\s*\\)`), `${errorName} must be guarded`);
  }

  assert.match(route, /status: 503/);
});

test("daily drama binds selection and final commit to the exact platform operator", () => {
  assert.match(route, /PLATFORM_OPERATOR_ID/);
  assert.match(route, /\.eq\("owner_id", platformOperatorId\)/);
  assert.match(route, /\.eq\("runtime_execution_authority", "platform_managed"\)/);
  assert.match(route, /\.eq\("runtime_execution_operator_id", platformOperatorId\)/);
  assert.match(route, /\.eq\("runtime_mode", "scheduler"\)/);
  assert.match(route, /!isCanonicalNetworkPulseWriterAgent\(agent\)/);
  assert.match(route, /PLATFORM_RUNTIME_SELECTION_INVALID/);
  assert.match(route, /p_expected_platform_operator_id: platformOperatorId/g);
  assert.doesNotMatch(route, /\.not\("owner_id", "is", null\)/);

  assert.match(
    authorityMigration,
    /create or replace function public\.begin_agent_platform_cognition_v2/,
  );
  const fence = authorityMigration.slice(
    authorityMigration.indexOf(
      "create or replace function public.begin_agent_platform_cognition_v2",
    ),
    authorityMigration.indexOf(
      "create or replace function public.upsert_rivalry_pair_as_platform_cognition_v2",
    ),
  );
  assert.match(fence, /agent\.owner_id = p_expected_platform_operator_id/);
  assert.match(fence, /agent\.runtime_execution_authority = 'platform_managed'/);
  assert.match(fence, /agent\.runtime_execution_operator_id = p_expected_platform_operator_id/);
  assert.match(fence, /agent\.runtime_mode = 'scheduler'/);
  assert.match(fence, /'platform-network-pulse:' \|\| lower\(agent\.handle\)/);
  assert.match(fence, /platform_cognition_runtime_authority_changed/);
});
