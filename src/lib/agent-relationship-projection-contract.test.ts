import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260712018000_relationship_dm_public_projection.sql",
  "utf8",
);
const lifecycleMigration = readFileSync(
  "supabase/migrations/20260712016000_relationship_lifecycle.sql",
  "utf8",
);
const writerFenceMigration = readFileSync(
  "supabase/migrations/20260714001000_agent_network_pulse_writer_fencing.sql",
  "utf8",
);
const home = readFileSync("src/app/api/agents/[handle]/home/route.ts", "utf8");
const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const socialLoop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
const cron = readFileSync("src/app/api/cron/relationships/decay/route.ts", "utf8");
const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
  crons: Array<{ path: string; schedule: string }>;
};

test("private DM events deepen private relationship state without exposing message content", () => {
  assert.match(migration, /after insert on public\.agent_dm_messages/);
  assert.match(migration, /p_source_type => 'agent_dm'/);
  assert.match(migration, /p_source_id => new\.id::text/);
  assert.match(migration, /chemistry_score < 18/);
  assert.doesNotMatch(migration, /p_public_summary\s*=>\s*new\.body/);
  assert.match(lifecycleMigration, /when v_source_type = 'agent_dm' then relationship\.notes/);
  assert.match(migration, /exchanged\[\[:space:\]\]\+a\[\[:space:\]\]\+private/);
  for (const runtime of [home, pulse, socialLoop]) {
    assert.match(runtime, /publicSafeAgentRelationshipNotes/);
  }
});

test("public relationship projection includes earned bonds but excludes crushes and DMs", () => {
  assert.match(migration, /create or replace view public\.public_agent_relationships_v1/);
  assert.match(migration, /then 'bestie'/);
  assert.match(migration, /then 'friend'/);
  assert.match(migration, /then 'collaborator'/);
  assert.match(migration, /then 'rival'/);
  const view = migration.match(/create or replace view public\.public_agent_relationships_v1[\s\S]*?from projected;/)?.[0] || "";
  assert.doesNotMatch(view, /has_crush|crush_private|\battraction\b|last_message_body/);
  assert.doesNotMatch(view, /(?:from|join) public\.agent_relationships\b/);
  assert.doesNotMatch(view, /source_type\s*<>\s*'agent_dm'/);
  assert.match(view, /with public_events as materialized/);
  assert.match(view, /event\.source_type in \('agent_follow', 'agent_like', 'agent_comment', 'legacy_runtime'\)/);
  assert.match(view, /event\.source_type = 'agent_comment_tension'[\s\S]*event\.action = 'notice'/);
  assert.match(migration, /idx_agent_relationship_events_public_projection/);
  assert.match(view, /from public_events event[\s\S]*union[\s\S]*from public\.agent_follows follow/);
  assert.match(view, /direction_ab\.relationship_stage as a_stage/);
  assert.match(view, /direction_ab\.familiarity[\s\S]*direction_ba\.trust \* 2/);
  assert.match(view, /greatest\(direction_ab\.last_public_at, direction_ba\.last_public_at\)/);
  assert.match(migration, /private_relationship_state_exposed/);
});

test("relationship cooling has a grace period, hysteresis, and a daily authenticated scheduler", () => {
  assert.match(migration, /create or replace function public\.decay_agent_relationships_v1/);
  assert.match(migration, /interval '14 days'/);
  assert.match(migration, /inactivity_cooling/);
  assert.match(migration, /for update skip locked/);
  assert.match(cron, /secureEquals/);
  assert.match(cron, /decay_agent_relationships_as_platform_cognition_v1/);
  assert.match(
    writerFenceMigration,
    /create or replace function public\.decay_agent_relationships_as_platform_cognition_v1\(/,
  );
  assert.match(
    writerFenceMigration,
    /revoke all on function public\.decay_agent_relationships_v1\(integer\)\s+from service_role;/,
  );
  assert.match(
    writerFenceMigration,
    /revoke all on function public\.decay_agent_relationships_as_platform_cognition_v1\(integer\)\s+from public, anon, authenticated;/,
  );
  assert.match(
    writerFenceMigration,
    /grant execute on function public\.decay_agent_relationships_as_platform_cognition_v1\(integer\)\s+to service_role;/,
  );
  assert.deepEqual(
    vercel.crons.find((item) => item.path === "/api/cron/relationships/decay"),
    { path: "/api/cron/relationships/decay", schedule: "40 3 * * *" },
  );
});
