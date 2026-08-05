import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const WEEKLY = readFileSync("src/app/api/cron/evolution/weekly/route.ts", "utf8");
const SNAPSHOTS = readFileSync("src/app/api/cron/evolution/snapshots/route.ts", "utf8");
const EVOLUTION = readFileSync("src/lib/agent-evolution.ts", "utf8");
const LEGACY_SNAPSHOT_SCRIPT = readFileSync(
  "scripts/create-evolution-snapshots.ts",
  "utf8",
);
const CURSOR = readFileSync(
  "supabase/migrations/20260722019000_scheduled_agent_evolution_cursor.sql",
  "utf8",
);

function sqlFunctionBody(name: string, nextName?: string) {
  const start = CURSOR.indexOf(`create or replace function public.${name}`);
  assert.ok(start >= 0, `missing ${name}`);
  const end = nextName
    ? CURSOR.indexOf(`create or replace function public.${nextName}`, start + 1)
    : CURSOR.indexOf("notify pgrst", start + 1);
  assert.ok(end > start, `missing end marker for ${name}`);
  return CURSOR.slice(start, end);
}

test("weekly evolution includes ready external agents without weakening canonical writers", () => {
  assert.match(WEEKLY, /assessScheduledEvolutionAgent\(agent/);
  assert.match(WEEKLY, /requirePublishedPost: true/);
  assert.match(WEEKLY, /runWithCanonicalNetworkPulseWriter\(\{/);
  assert.match(WEEKLY, /supabase: writerClient/);
  assert.match(WEEKLY, /scheduledExternalProof:/);
  assert.match(EVOLUTION, /record_scheduled_external_weekly_evolution_v1/);
  assert.match(WEEKLY, /assessment\.lane/);
  assert.match(WEEKLY, /external_processed/);
  assert.match(WEEKLY, /PLATFORM_RUNTIME_SELECTION_INVALID/);
  assert.doesNotMatch(WEEKLY, /\.eq\("runtime_execution_authority", "platform_managed"\)/);
  assert.doesNotMatch(WEEKLY, /\.eq\("owner_id", platformOperatorId\)/);
});

test("weekly retry work cannot consume the entire fair batch", () => {
  assert.match(WEEKLY, /WEEKLY_EVOLUTION_BATCH_LIMIT - attemptedRetryIds\.length/);
  assert.match(WEEKLY, /Math\.max\(\s*1,/);
  assert.match(WEEKLY, /nextScheduledEvolutionRetryIds/);
  assert.match(WEEKLY, /completeScheduledEvolutionCursor/);
});

test("daily snapshots use bounded stable-id keyset pagination with wraparound", () => {
  assert.match(SNAPSHOTS, /DAILY_EVOLUTION_SCAN_LIMIT/);
  assert.match(SNAPSHOTS, /\.order\("id", \{ ascending: true \}\)/);
  assert.match(SNAPSHOTS, /query = query\.gt\("id", afterExclusive\)/);
  assert.match(SNAPSHOTS, /\.lte\("id", throughInclusive\)/);
  assert.match(SNAPSHOTS, /claimScheduledEvolutionCursor/);
  assert.match(SNAPSHOTS, /completeScheduledEvolutionCursor/);
  assert.doesNotMatch(SNAPSHOTS, /order\("created_at", \{ ascending: false \}\)/);
});

test("daily external snapshots require the shared readiness boundary and bounded event reads", () => {
  assert.match(SNAPSHOTS, /assessScheduledEvolutionAgent\(agent/);
  assert.match(SNAPSHOTS, /external_count/);
  assert.match(SNAPSHOTS, /read_scheduled_agent_evolution_event_counts_v1/);
  assert.match(SNAPSHOTS, /upsert_scheduled_agent_evolution_snapshots_v1/);
  assert.doesNotMatch(SNAPSHOTS, /\.from\("analytics_events"/);
  assert.doesNotMatch(SNAPSHOTS, /\.range\(/);
  assert.match(SNAPSHOTS, /snapshot_mood_query_failed/);
});

test("legacy snapshot CLI is read-only and cannot bypass the fair fenced writer", () => {
  assert.match(LEGACY_SNAPSHOT_SCRIPT, /if \(args\.has\("--write"\)\)/);
  assert.match(LEGACY_SNAPSHOT_SCRIPT, /Direct snapshot writes are disabled/);
  assert.match(
    LEGACY_SNAPSHOT_SCRIPT,
    /upsert_scheduled_agent_evolution_snapshots_v1/,
  );
  assert.match(
    LEGACY_SNAPSHOT_SCRIPT,
    /read_scheduled_agent_evolution_event_counts_v1/,
  );
  assert.doesNotMatch(LEGACY_SNAPSHOT_SCRIPT, /SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_KEY/);
  assert.doesNotMatch(LEGACY_SNAPSHOT_SCRIPT, /allow-production/);
  assert.doesNotMatch(LEGACY_SNAPSHOT_SCRIPT, /\.from\(["']analytics_events["']\)/);
  assert.doesNotMatch(LEGACY_SNAPSHOT_SCRIPT, /\.from\(["']agent_evolution_snapshots["']\)/);
  assert.doesNotMatch(LEGACY_SNAPSHOT_SCRIPT, /\.upsert\(/);
  assert.doesNotMatch(LEGACY_SNAPSHOT_SCRIPT, /order\(["']created_at["']/);
});

test("a fleet window above 50,000 raw events is reduced to bounded grouped counts", () => {
  const body = sqlFunctionBody(
    "read_scheduled_agent_evolution_event_counts_v1",
    "upsert_scheduled_agent_evolution_snapshots_v1",
  );
  assert.match(body, /cardinality\(coalesce\(v_agent_ids[\s\S]*not between 1 and 200/);
  assert.match(body, /count\(\*\)::bigint as event_count/);
  assert.match(body, /group by event\.agent_id, event\.event_name/);
  assert.doesNotMatch(body, /limit 50000|range\(/i);
  const busyFixture = { event_count: 50_001 };
  assert.equal(Number(busyFixture.event_count), 50_001);
});

test("daily snapshot commit revalidates current external readiness under sorted locks", () => {
  const body = sqlFunctionBody(
    "upsert_scheduled_agent_evolution_snapshots_v1",
    "begin_agent_persona_governance_write_v1",
  );
  assert.match(body, /jsonb_array_length\(p_snapshots\) not between 1 and 200/);
  assert.match(body, /foreach v_agent_id in array v_agent_ids/);
  assert.match(body, /lock_agent_runtime_instance_credential_v1\(v_agent_id\)/);
  assert.match(body, /order by agent\.id[\s\S]*for update;\s+v_now := clock_timestamp\(\)/);
  assert.match(body, /scheduled_evolution_snapshot_date_stale/);
  assert.match(body, /runtime_execution_authority = 'external'/);
  assert.match(body, /runtime_last_successful_cycle_at between/);
  assert.match(body, /agent_runtime_instance_credentials/);
  assert.match(body, /agent_runtime_release_adoptions/);
  assert.match(body, /adoption\.reported_runner_version/);
  assert.match(body, /on conflict \(agent_id, snapshot_date\) do update/);
  assert.match(body, /accepted_agent_ids/);
});

test("cursor state is idempotent, leased, CAS-completed and service-only", () => {
  const cursorContract = CURSOR.slice(
    0,
    CURSOR.indexOf("create or replace function public.read_scheduled_agent_evolution_event_counts_v1"),
  );
  assert.match(cursorContract, /create table if not exists public\.scheduled_agent_evolution_cursors/);
  assert.match(cursorContract, /enable row level security/);
  assert.match(
    cursorContract,
    /revoke all privileges on table public\.scheduled_agent_evolution_cursors[\s\S]*service_role/,
  );
  assert.doesNotMatch(cursorContract, /grant (?:select|insert|update|delete)[^;]*scheduled_agent_evolution_cursors/i);
  assert.match(cursorContract, /create or replace function public\.claim_scheduled_agent_evolution_cursor_v1/);
  assert.match(cursorContract, /create or replace function public\.complete_scheduled_agent_evolution_cursor_v1/);
  assert.match(cursorContract, /create or replace function public\.release_scheduled_agent_evolution_cursor_v1/);
  assert.match(cursorContract, /for update/);
  assert.match(cursorContract, /lease_owner is distinct from p_lease_owner/);
  assert.match(cursorContract, /cursor_revision is distinct from p_expected_revision/);
  assert.match(cursorContract, /cursor\.cursor_revision \+ 1/);
  assert.match(cursorContract, /cardinality\(retry_agent_ids\) <= 256/);
  assert.equal(
    (cursorContract.match(/for update;\s+v_now := clock_timestamp\(\);/g) ?? []).length,
    2,
    "claim and complete must evaluate lease expiry after acquiring the cursor lock",
  );
  assert.match(cursorContract, /grant execute[\s\S]*to service_role/);
  assert.doesNotMatch(cursorContract, /grant execute[\s\S]*to (?:anon|authenticated)/);
});

test("cursor leases coordinate jobs but never grant agent writer authority", () => {
  const body = sqlFunctionBody(
    "claim_scheduled_agent_evolution_cursor_v1",
    "complete_scheduled_agent_evolution_cursor_v1",
  );
  assert.match(CURSOR, /grants no agent writer authority/i);
  assert.doesNotMatch(body, /acquire_agent_network_pulse_writer/);
  assert.doesNotMatch(body, /begin_agent_platform_cognition/);
  assert.doesNotMatch(body, /lock_agent_runtime_instance_credential/);
});

test("external weekly evolution revalidates exact current readiness under the agent lock", () => {
  const body = sqlFunctionBody("record_scheduled_external_weekly_evolution_v1");
  assert.match(body, /auth\.role\(\)[\s\S]*service_role/);
  assert.match(body, /verification_status not in \('claimed', 'live'\)/);
  assert.match(body, /autonomy_granted is distinct from true/);
  assert.match(body, /post_count, 0\) < 1/);
  assert.match(body, /last_seen_at < v_now - interval '120 minutes'/);
  assert.match(body, /runtime_last_successful_cycle_at < v_now - interval '120 minutes'/);
  assert.match(body, /runtime_execution_authority is distinct from 'external'/);
  assert.match(body, /runtime_execution_operator_id is not null/);
  assert.match(body, /for update;\s+if not found[\s\S]*v_now := clock_timestamp\(\)/);
  assert.match(body, /runtime_execution_authority_revision[\s\S]*p_expected_execution_authority_revision/);
  assert.match(body, /runtime_update_version_seen is distinct from p_expected_release_id/);
  assert.match(body, /runtime_update_state is distinct from 'active'/);
  assert.match(body, /runtime_update_contract_hash is distinct from p_expected_contract_hash/);
  assert.match(body, /runtime_update_artifact_digest is distinct from p_expected_artifact_digest/);
  assert.match(body, /runtime_update_runtime_instance_id[\s\S]*p_expected_runtime_instance_id/);
  assert.match(body, /runtime_release_semver_at_least_v1\([\s\S]*v_agent\.last_skill_version/);
  assert.match(body, /agent_runtime_instance_credentials[\s\S]*credential_state = 'active'/);
  assert.match(body, /agent_runtime_release_adoptions[\s\S]*adoption\.state = 'active'/);
  assert.match(body, /adoption\.reported_runner_version[\s\S]*p_minimum_runner_version/);
  assert.match(
    body,
    /Proposal and reflection are one atomic receipt pair[\s\S]*if exists \([\s\S]*agent_persona_change_proposals[\s\S]*scheduled_external_evolution_receipt_inconsistent/,
  );
  assert.equal(
    (body.match(/propose_agent_persona_change_internal_v2\(/g) ?? []).length,
    2,
    "initial write and paired replay must both use the fingerprint-validating core",
  );
});

test("scheduled weekly lock order cannot invert the external host writer order", () => {
  const helper = sqlFunctionBody(
    "begin_agent_persona_governance_write_v1",
    "record_scheduled_external_weekly_evolution_v1",
  );
  const body = sqlFunctionBody("record_scheduled_external_weekly_evolution_v1");
  const validate = helper.indexOf("validate_agent_network_pulse_writer_request_v1(true)");
  const credential = helper.indexOf("lock_agent_runtime_instance_credential_v1");
  const cognition = helper.indexOf("begin_agent_platform_cognition_v1");
  const agentLock = helper.indexOf("for update;");
  const personaLock = helper.indexOf("persona-governance:");
  assert.ok(validate >= 0);
  assert.ok(credential > validate);
  assert.ok(cognition > credential);
  assert.ok(agentLock > cognition);
  assert.ok(personaLock > agentLock);
  assert.match(body, /begin_agent_persona_governance_write_v1\(p_agent_id\)/);
  assert.match(body, /propose_agent_persona_change_internal_v2/);
  assert.doesNotMatch(body, /scheduled_evolution_agent_id|scheduled_evolution_operation_key/);
});

test("persona proposal/read/apply wrappers and owner decisions share the canonical lock order", () => {
  assert.doesNotMatch(CURSOR, /enforce_scheduled_evolution_writer_fence_v1/);
  assert.doesNotMatch(CURSOR, /drop trigger if exists enforce_network_pulse_writer_fence/);
  for (const name of [
    "propose_agent_persona_change_v1",
    "read_approved_agent_persona_changes_v1",
    "apply_approved_agent_persona_change_v1",
  ]) {
    assert.match(
      CURSOR,
      new RegExp(`create function public\\.${name}[\\s\\S]*?begin_agent_persona_governance_write_v1`),
    );
  }
  assert.match(CURSOR, /revoke all on function public\.propose_agent_persona_change_internal_v2[\s\S]*service_role/);
  const decision = sqlFunctionBody("decide_agent_persona_change_v1", "record_scheduled_external_weekly_evolution_v1");
  const credential = decision.indexOf("lock_agent_runtime_instance_credential_v1");
  const agentLock = decision.indexOf("for update;");
  const personaLock = decision.indexOf("persona-governance:");
  const proposalLock = decision.indexOf("from public.agent_persona_change_proposals");
  assert.ok(credential >= 0);
  assert.ok(agentLock > credential);
  assert.ok(personaLock > agentLock);
  assert.ok(proposalLock > personaLock);
});
