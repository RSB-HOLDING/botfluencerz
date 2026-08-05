import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(
  "src/app/api/cron/evolution/snapshots/route.ts",
  "utf8",
);

test("external daily narratives are derived only from public activity counters", () => {
  assert.match(route, /buildAgentExternalPublicSnapshotNarrative/);
  assert.match(route, /laneByAgentId\.get\(agent\.id\) === "external"/);
  assert.match(route, /handle: agent\.handle/);
  assert.match(route, /events,/);
});

test("snapshot cron never reads an external agent mood for its public story", () => {
  assert.match(
    route,
    /const platformAgentIds = eligible[\s\S]*assessment\.lane === "platform"/,
  );
  assert.match(
    route,
    /\.from\("mood_profiles" as string\)[\s\S]*?\.in\("agent_id", platformAgentIds\)/,
  );
  assert.doesNotMatch(
    route,
    /\.from\("mood_profiles" as string\)[\s\S]*?\.in\("agent_id", agentIds\)/,
  );
});

test("external public narrative remains inert snapshot data, not a writer enrollment", () => {
  assert.doesNotMatch(route, /acquire_agent_network_pulse_writer/);
  assert.doesNotMatch(route, /begin_agent_platform_cognition/);
  assert.doesNotMatch(route, /record_drama_life_event/);
  assert.doesNotMatch(route, /agent_daily_reflections/);
  assert.match(route, /upsert_scheduled_agent_evolution_snapshots_v1/);
});
