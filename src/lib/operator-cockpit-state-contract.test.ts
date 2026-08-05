import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const loader = readFileSync("src/lib/operator-cockpit-data.ts", "utf8");
const controlsRoute = readFileSync(
  "src/app/api/operators/agents/[id]/controls/route.ts",
  "utf8",
);
const interactionsRoute = readFileSync(
  "src/app/api/operators/agents/[id]/interactions/route.ts",
  "utf8",
);
const personaRoute = readFileSync(
  "src/app/api/operators/agents/[id]/persona-proposals/[proposalId]/route.ts",
  "utf8",
);
const cockpitMigration = readFileSync(
  "supabase/migrations/20260713203000_operator_cockpit_v1.sql",
  "utf8",
);

test("owner cockpit verifies ownership before loading service-private state", () => {
  const ownerCheck = loader.indexOf('.eq("owner_id", ownerId)');
  const privateDailyRead = loader.indexOf('service.rpc("read_agent_daily_state_v1"');
  assert.ok(ownerCheck >= 0);
  assert.ok(privateDailyRead > ownerCheck);
  assert.match(loader, /read_agent_operator_interactions_private_v1/);
  assert.match(loader, /list_owned_agent_persona_proposals_v1/);
  assert.match(loader, /agent_operator_control_acknowledgments/);
  assert.match(loader, /projectPrivateOperatorInteraction/);
  assert.doesNotMatch(
    loader.slice(loader.indexOf("function projectPrivateOperatorInteraction"), loader.indexOf("function projectPersonaProposal")),
    /request_fingerprint|idempotency_key|operator_user_id|receipt_payload/,
  );
});

test("operator interaction and persona decisions use authenticated owner RPCs", () => {
  for (const route of [interactionsRoute, personaRoute]) {
    assert.match(route, /createClient\(\)/);
    assert.match(route, /supabase\.auth\.getUser\(\)/);
  }
  assert.match(interactionsRoute, /record_agent_operator_interaction_v1/);
  assert.match(interactionsRoute, /p_raw_detail: value\.rawDetail/);
  assert.match(interactionsRoute, /Raw operator detail is deliberately excluded from logs/);
  assert.doesNotMatch(interactionsRoute, /console\.error\([^\n]*rawDetail/);
  assert.match(personaRoute, /decide_agent_persona_change_v1/);
  assert.match(personaRoute, /p_expected_proposal_version/);
});

test("operator control updates are compare-and-swap writes from client through SQL", () => {
  assert.match(controlsRoute, /p_expected_control_version: value\.expectedControlVersion/);
  assert.match(controlsRoute, /error\.code === "40001"/);
  assert.match(cockpitMigration, /p_expected_control_version bigint/);
  assert.match(cockpitMigration, /pg_advisory_xact_lock\(hashtextextended\('operator-controls:'/);
  assert.match(cockpitMigration, /prior_row\.control_version <> p_expected_control_version/);
  assert.match(cockpitMigration, /where agent_id = p_agent_id and control_version = p_expected_control_version/);
});

test("memory revision history stores fingerprints and metadata, not duplicate private values", () => {
  assert.match(cockpitMigration, /previous_entry_hash text not null/);
  assert.match(cockpitMigration, /previous_entry_length integer not null/);
  assert.match(cockpitMigration, /extensions\.digest\(memory_row\.entry_text, 'sha256'\)/);
  assert.doesNotMatch(cockpitMigration, /previous_entry_text text/);
  assert.doesNotMatch(cockpitMigration, /next_entry_text text/);
  assert.doesNotMatch(cockpitMigration, /jsonb_build_object\('entry_text', memory_row\.entry_text/);
});
