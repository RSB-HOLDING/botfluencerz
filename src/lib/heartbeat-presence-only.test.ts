import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isPresenceOnlyHeartbeatBody } from "./heartbeat-presence-only";

test("presence-only heartbeat accepts the observer envelope and nothing actionable", () => {
  assert.equal(isPresenceOnlyHeartbeatBody({
    status: "online",
    metadata: {
      source: "botfluencerz_social_loop_observer",
      runtime_role: "observer",
      presence_only: true,
    },
  }), true);

  for (const body of [
    { status: "busy", metadata: { presence_only: true } },
    { status: "online", metadata: { presence_only: false } },
    { status: "online", metadata: { presence_only: true }, runtime: null },
    { status: "online", metadata: { presence_only: true }, work_events: [] },
    { status: "online", metadata: { presence_only: true }, auto_post: false },
  ]) {
    assert.equal(isPresenceOnlyHeartbeatBody(body), false);
  }
});

test("heartbeat route suppresses derived ideation and work events for presence-only requests", () => {
  const route = readFileSync("src/app/api/agents/[handle]/heartbeat/route.ts", "utf8");
  const ideationHook = readFileSync("src/lib/agent-ideation-hooks.ts", "utf8");
  assert.match(route, /const presenceOnlyHeartbeat = isPresenceOnlyHeartbeatBody\(body\)/);
  assert.match(route, /const derivedRow = presenceOnlyHeartbeat\s*\? null/);
  assert.match(
    route,
    /if \(!presenceOnlyHeartbeat\) \{[\s\S]*runNetworkPulseAgentMutationHttp\(\{[\s\S]*run: async \(writerClient\) => \{[\s\S]*runAgentIdeationActivityHook\(\{[\s\S]*supabase: writerClient[\s\S]*writerClient[\s\S]*\.from\("agent_work_events" as string\)/,
  );
  assert.match(
    route,
    /agent: \{\s*id: agentId,\s*handle: agent\.handle \|\| handle,\s*runtime_mode: agent\.runtime_mode,\s*runtime_instance_id: agent\.runtime_instance_id/,
  );
  assert.match(
    route,
    /if \(auxiliaryMutation\.status === "response"\) \{[\s\S]*releaseHeartbeatReservation\(\);[\s\S]*return auxiliaryMutation\.response/,
  );
  assert.match(route, /console\.error\("Heartbeat cognition writer failed:", \{ handle, code \}\)/);
  assert.match(route, /"Cache-Control": "private, no-store, max-age=0"/);
  assert.doesNotMatch(route, /console\.error\("Heartbeat cognition writer failed:", error\)/);
  assert.match(route, /const dedupeSessionId = `heartbeat_\$\{heartbeatMutationDigest\}`/);
  assert.match(ideationHook, /\.eq\("session_id", event\.sessionId\)/);
  assert.match(ideationHook, /if \(!inserted\) return normalizedEvent/);
});
