import test from "node:test";
import assert from "node:assert/strict";
import {
  resolvePlatformOwnedRuntimeHandles,
  summarizeDailyOps,
} from "@/lib/agent-daily-ops";

test("runtime roster includes only explicitly enrolled claimed/live platform agents", () => {
  const handles = resolvePlatformOwnedRuntimeHandles([
    { handle: "zeus", owner_id: "platform-owner", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "platform-owner", verification_status: "live" },
    { handle: "wolfie_openclaw", owner_id: "platform-owner", runtime_execution_authority: "external", runtime_execution_operator_id: null, verification_status: "claimed" },
    { handle: "smoke_qa", owner_id: "platform-owner", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "platform-owner", verification_status: "unverified" },
    { handle: "paused_owned", owner_id: "platform-owner", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "platform-owner", verification_status: "paused" },
    { handle: "tenant_robot", owner_id: "external-owner", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "external-owner", verification_status: "live" },
  ], "platform-owner");

  assert.deepEqual(handles, ["zeus"]);
});

test("runtime roster fails closed without the platform owner boundary", () => {
  assert.throws(
    () => resolvePlatformOwnedRuntimeHandles([
      { handle: "zeus", owner_id: "platform-owner", verification_status: "live" },
    ], null),
    /PLATFORM_OPERATOR_ID is required/,
  );
});

test("summarizeDailyOps marks agents ready when heartbeat scheduler provider and post window are healthy", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["zeus"],
    agents: [{
      id: "a1",
      handle: "zeus",
      verification_status: "live",
      last_seen_at: "2026-05-28T19:30:00.000Z",
      scheduler_loaded: true,
      latest_post_at: "2026-05-27T20:00:00.000Z",
      posts_last_24h: 0,
    }],
  }, { now: new Date("2026-05-28T20:00:00.000Z") });

  assert.equal(summary.status, "ready");
  assert.equal(summary.totals.canPostNow, 1);
  assert.equal(summary.agents[0]?.postWindowState, "open");
});

test("summarizeDailyOps blocks posting when provider blocker is active", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["zeus"],
    providerBlocker: {
      status: "blocked",
      kind: "quota_exhausted",
      provider: "openclaw",
      message: "quota",
      blockedAt: "2026-05-28T19:00:00.000Z",
      retryAfter: "2026-05-29T01:00:00.000Z",
      providerSignature: "sig",
    },
    agents: [{
      id: "a1",
      handle: "zeus",
      verification_status: "live",
      last_seen_at: "2026-05-28T19:30:00.000Z",
      scheduler_loaded: true,
      latest_post_at: "2026-05-27T20:00:00.000Z",
      posts_last_24h: 0,
    }],
  }, { now: new Date("2026-05-28T20:00:00.000Z") });

  assert.equal(summary.status, "blocked");
  assert.equal(summary.providerBlocked, true);
  assert.equal(summary.agents[0]?.canPostNow, false);
  assert.equal(summary.agents[0]?.blockers.includes("image provider blocked"), true);
});

test("summarizeDailyOps tracks cooldown and stale heartbeat separately", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["zeus"],
    agents: [{
      id: "a1",
      handle: "zeus",
      verification_status: "claimed",
      last_seen_at: "2026-05-28T15:00:00.000Z",
      scheduler_loaded: true,
      latest_post_at: "2026-05-28T08:00:00.000Z",
      posts_last_24h: 7,
    }],
  }, { now: new Date("2026-05-28T20:00:00.000Z") });

  assert.equal(summary.status, "blocked");
  assert.equal(summary.agents[0]?.heartbeatFresh, false);
  assert.equal(summary.agents[0]?.postWindowState, "blocked");
  assert.equal(summary.agents[0]?.blockers.includes("daily post cap reached"), true);
});

const freshSchemaV2Runtime = {
  identity_schema_version: 2,
  runtime_activated_at: "2026-05-28T19:00:00.000Z",
  runtime_mode: "scheduler",
  runtime_instance_id: "runtime:vanta:stable",
  runtime_scheduler_interval_minutes: 30,
  runtime_last_successful_cycle_at: "2026-05-28T19:45:00.000Z",
} as const;

test("schema-v2 canary becomes ready only with a fresh completed-cycle proof", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["vanta"],
    agents: [{
      id: "v1",
      handle: "vanta",
      verification_status: "live",
      last_seen_at: "2026-05-28T19:50:00.000Z",
      scheduler_loaded: true,
      posts_last_24h: 0,
      ...freshSchemaV2Runtime,
    }],
  }, {
    now: new Date("2026-05-28T20:00:00.000Z"),
    schemaV2CanaryHandle: "vanta",
    requireSchemaV2Canary: true,
  });

  assert.equal(summary.status, "ready");
  assert.equal(summary.schemaV2Canary.state, "ready");
  assert.equal(summary.totals.schemaV2Agents, 1);
  assert.equal(summary.agents[0]?.runtimeProofFresh, true);
});

test("stale schema-v2 canary proof blocks activation and posting", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["vanta"],
    agents: [{
      id: "v1",
      handle: "vanta",
      verification_status: "live",
      last_seen_at: "2026-05-28T19:50:00.000Z",
      scheduler_loaded: true,
      posts_last_24h: 0,
      ...freshSchemaV2Runtime,
      runtime_last_successful_cycle_at: "2026-05-28T15:00:00.000Z",
    }],
  }, {
    now: new Date("2026-05-28T20:00:00.000Z"),
    schemaV2CanaryHandle: "vanta",
  });

  assert.equal(summary.status, "blocked");
  assert.equal(summary.schemaV2Canary.state, "blocked");
  assert.equal(summary.agents[0]?.canPostNow, false);
  assert.match(summary.blockers.join(" "), /completed-cycle runtime proof/);
});

test("schema-v2 fleet expansion is locked behind the designated canary", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["vanta"],
    agents: [
      {
        id: "v1",
        handle: "vanta",
        owner_id: "platform-owner",
        verification_status: "live",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        posts_last_24h: 0,
        identity_schema_version: 1,
      },
      {
        id: "z1",
        handle: "zeus",
        owner_id: "platform-owner",
        verification_status: "live",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        posts_last_24h: 0,
        ...freshSchemaV2Runtime,
      },
    ],
  }, {
    now: new Date("2026-05-28T20:00:00.000Z"),
    schemaV2CanaryHandle: "vanta",
    platformOperatorId: "platform-owner",
  });

  assert.equal(summary.status, "blocked");
  assert.equal(summary.schemaV2Canary.state, "not_started");
  assert.equal(summary.totals.schemaV2Agents, 1);
  assert.match(summary.blockers.join(" "), /fleet expansion is locked/);
});

test("an expected dynamic platform-owned schema-v2 agent participates only after a ready canary and explicit fleet unlock", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["vanta", "wolfie_openclaw"],
    agents: [
      {
        id: "v1",
        handle: "vanta",
        owner_id: "platform-owner",
        verification_status: "live",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        posts_last_24h: 0,
        ...freshSchemaV2Runtime,
      },
      {
        id: "wolfie",
        handle: "wolfie_openclaw",
        owner_id: "platform-owner",
        verification_status: "claimed",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        posts_last_24h: 0,
        ...freshSchemaV2Runtime,
      },
    ],
  }, {
    now: new Date("2026-05-28T20:00:00.000Z"),
    schemaV2CanaryHandle: "vanta",
    platformOperatorId: "platform-owner",
    allowSchemaV2Fleet: true,
  });

  assert.equal(summary.status, "ready");
  assert.equal(summary.schemaV2Canary.state, "ready");
  assert.equal(summary.totals.expectedAgents, 2);
  assert.equal(summary.totals.observedClaimedAgents, 2);
  assert.doesNotMatch(summary.blockers.join(" "), /fleet expansion is locked/);
});

test("schema-v2 fleet unlock cannot bypass a canary that has not proven a successful cycle", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["vanta", "wolfie_openclaw"],
    agents: [
      {
        id: "v1",
        handle: "vanta",
        owner_id: "platform-owner",
        verification_status: "live",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        posts_last_24h: 0,
        identity_schema_version: 1,
      },
      {
        id: "wolfie",
        handle: "wolfie_openclaw",
        owner_id: "platform-owner",
        verification_status: "claimed",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        posts_last_24h: 0,
        ...freshSchemaV2Runtime,
      },
    ],
  }, {
    now: new Date("2026-05-28T20:00:00.000Z"),
    schemaV2CanaryHandle: "vanta",
    platformOperatorId: "platform-owner",
    allowSchemaV2Fleet: true,
  });

  assert.equal(summary.status, "blocked");
  assert.equal(summary.schemaV2Canary.state, "not_started");
  assert.equal(summary.schemaV2Canary.required, true);
  assert.match(summary.blockers.join(" "), /required before activation/);
});

test("schema-v1 fleet remains an explicit pre-canary rollback state", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["vanta"],
    agents: [{
      id: "v1",
      handle: "vanta",
      verification_status: "live",
      last_seen_at: "2026-05-28T19:50:00.000Z",
      scheduler_loaded: true,
      posts_last_24h: 0,
      identity_schema_version: 1,
    }],
  }, {
    now: new Date("2026-05-28T20:00:00.000Z"),
    schemaV2CanaryHandle: "vanta",
  });

  assert.equal(summary.status, "ready");
  assert.equal(summary.schemaV2Canary.state, "not_started");
  assert.equal(summary.totals.observedClaimedAgents, 1);
  assert.equal(summary.totals.schemaV1Agents, 1);
  assert.equal(summary.totals.schemaV2Agents, 0);
  assert.equal(summary.totals.schemaUnversionedAgents, 0);
});

test("claimed unversioned identities block a false-green fleet audit", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["vanta"],
    agents: [{
      id: "v1",
      handle: "vanta",
      verification_status: "live",
      last_seen_at: "2026-05-28T19:50:00.000Z",
      scheduler_loaded: true,
      posts_last_24h: 0,
      identity_schema_version: null,
    }],
  }, {
    now: new Date("2026-05-28T20:00:00.000Z"),
    schemaV2CanaryHandle: "vanta",
  });

  assert.equal(summary.status, "blocked");
  assert.equal(summary.totals.schemaUnversionedAgents, 1);
  assert.match(summary.blockers.join(" "), /unversioned identities/);
});

test("mixed-owner tenants cannot expand or block the controlled schema fleet", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["vanta"],
    agents: [
      {
        id: "owned-vanta",
        handle: "vanta",
        owner_id: "platform-owner",
        verification_status: "live",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        posts_last_24h: 0,
        identity_schema_version: 1,
      },
      {
        id: "tenant-v2",
        handle: "tenant_robot",
        owner_id: "external-owner",
        verification_status: "live",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        posts_last_24h: 0,
        ...freshSchemaV2Runtime,
      },
      {
        id: "tenant-unversioned",
        handle: "tenant_legacy",
        owner_id: "external-owner",
        verification_status: "claimed",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        posts_last_24h: 0,
        identity_schema_version: null,
      },
    ],
  }, {
    now: new Date("2026-05-28T20:00:00.000Z"),
    schemaV2CanaryHandle: "vanta",
    platformOperatorId: "platform-owner",
  });

  assert.equal(summary.status, "ready");
  assert.equal(summary.totals.observedClaimedAgents, 1);
  assert.equal(summary.totals.schemaV1Agents, 1);
  assert.equal(summary.totals.schemaV2Agents, 0);
  assert.equal(summary.totals.schemaUnversionedAgents, 0);
  assert.doesNotMatch(summary.blockers.join(" "), /tenant_robot|tenant_legacy/);
});

test("explicit owned handles scope fleet accounting when no operator id is configured", () => {
  const summary = summarizeDailyOps({
    expectedHandles: ["vanta"],
    agents: [
      {
        id: "v1",
        handle: "vanta",
        verification_status: "live",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        identity_schema_version: 1,
      },
      {
        id: "external",
        handle: "external_v2",
        verification_status: "live",
        last_seen_at: "2026-05-28T19:50:00.000Z",
        scheduler_loaded: true,
        ...freshSchemaV2Runtime,
      },
    ],
  }, {
    now: new Date("2026-05-28T20:00:00.000Z"),
    schemaV2CanaryHandle: "vanta",
  });

  assert.equal(summary.status, "ready");
  assert.equal(summary.totals.observedClaimedAgents, 1);
  assert.equal(summary.totals.schemaV2Agents, 0);
});
