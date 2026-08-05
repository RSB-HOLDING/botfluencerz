import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildRuntimeCredentialBindResponse,
  buildRuntimeHeartbeatStatePatch,
  isExactRuntimeCredentialBindHeartbeatBody,
} from "./agent-runtime-heartbeat-state";

const heartbeatAt = "2026-07-21T09:00:00.000Z";

test("a first credential-binding heartbeat records the instance but never activates it", () => {
  const result = buildRuntimeHeartbeatStatePatch({
    current: {
      runtimeMode: null,
      runtimeInstanceId: null,
      runtimeActivatedAt: null,
    },
    proof: {
      mode: "scheduler",
      instanceId: "openclaw:wolfie_openclaw:prod01",
      schedulerIntervalMinutes: 30,
      lastSuccessfulCycleAt: null,
      activationEligible: false,
      registrationOnly: true,
    },
    heartbeatAt,
    activationAllowed: false,
  });

  assert.equal(result.runtimeActivatedNow, false);
  assert.equal(result.patch.runtime_activated_at, null);
  assert.equal(result.patch.runtime_last_successful_cycle_at, null);
  assert.equal(result.patch.runtime_instance_id, "openclaw:wolfie_openclaw:prod01");
});

test("an idempotent binding refresh preserves an already active exact instance", () => {
  const result = buildRuntimeHeartbeatStatePatch({
    current: {
      runtimeMode: "scheduler",
      runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
      runtimeActivatedAt: "2026-07-20T09:00:00.000Z",
    },
    proof: {
      mode: "scheduler",
      instanceId: "openclaw:wolfie_openclaw:prod01",
      schedulerIntervalMinutes: 30,
      lastSuccessfulCycleAt: null,
      activationEligible: false,
      registrationOnly: true,
    },
    heartbeatAt,
    activationAllowed: false,
  });

  assert.equal(result.runtimeActivatedNow, false);
  assert.equal(Object.hasOwn(result.patch, "runtime_activated_at"), false);
  assert.equal(Object.hasOwn(result.patch, "runtime_last_successful_cycle_at"), false);
});

test("a registration-only patch cannot write caller-supplied successful-cycle evidence", () => {
  const result = buildRuntimeHeartbeatStatePatch({
    current: {
      runtimeMode: "scheduler",
      runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
      runtimeActivatedAt: "2026-07-20T09:00:00.000Z",
    },
    proof: {
      mode: "scheduler",
      instanceId: "openclaw:wolfie_openclaw:prod01",
      schedulerIntervalMinutes: 30,
      lastSuccessfulCycleAt: "2026-07-21T08:59:30.000Z",
      activationEligible: false,
      registrationOnly: true,
    },
    heartbeatAt,
    activationAllowed: true,
  });

  assert.equal(result.runtimeActivatedNow, false);
  assert.equal(Object.hasOwn(result.patch, "runtime_activated_at"), false);
  assert.equal(Object.hasOwn(result.patch, "runtime_last_successful_cycle_at"), false);
});

test("only an activation-eligible completed cycle can activate the runtime", () => {
  const completedAt = "2026-07-21T08:59:30.000Z";
  const result = buildRuntimeHeartbeatStatePatch({
    current: {
      runtimeMode: "scheduler",
      runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
      runtimeActivatedAt: null,
    },
    proof: {
      mode: "scheduler",
      instanceId: "openclaw:wolfie_openclaw:prod01",
      schedulerIntervalMinutes: 30,
      lastSuccessfulCycleAt: completedAt,
      activationEligible: true,
      registrationOnly: false,
    },
    heartbeatAt,
    activationAllowed: true,
  });

  assert.equal(result.runtimeActivatedNow, true);
  assert.equal(result.patch.runtime_activated_at, heartbeatAt);
  assert.equal(result.patch.runtime_last_successful_cycle_at, completedAt);
});

test("the operator grant accepts only the exact credential-binding heartbeat envelope", () => {
  const exactBody = {
    status: "online",
    metadata: {
      source: "botfluencerz_openclaw_runtime_cli",
      cycle_phase: "credential_binding",
    },
    runtime: {
      mode: "scheduler",
      instance_id: "openclaw:wolfie_openclaw:prod01",
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      scheduler_interval_minutes: 30,
      registration_only: true,
    },
  };

  assert.equal(isExactRuntimeCredentialBindHeartbeatBody(exactBody), true);
  assert.equal(isExactRuntimeCredentialBindHeartbeatBody({
    ...exactBody,
    work_events: [{ summary: "smuggled mutation" }],
  }), false);
  assert.equal(isExactRuntimeCredentialBindHeartbeatBody({
    ...exactBody,
    auto_post: true,
  }), false);
  assert.equal(isExactRuntimeCredentialBindHeartbeatBody({
    ...exactBody,
    runtime: {
      ...exactBody.runtime,
      last_successful_cycle_at: heartbeatAt,
    },
  }), false);
  assert.equal(isExactRuntimeCredentialBindHeartbeatBody({
    ...exactBody,
    metadata: {
      ...exactBody.metadata,
      cycle_phase: "completed",
    },
  }), false);
  assert.equal(isExactRuntimeCredentialBindHeartbeatBody({
    ...exactBody,
    metadata: {
      ...exactBody.metadata,
      source: "another_safe_client",
    },
  }), false);
  assert.equal(isExactRuntimeCredentialBindHeartbeatBody({
    ...exactBody,
    runtime: {
      ...exactBody.runtime,
      cycle_attestation: "x".repeat(64),
    },
  }), false);
  assert.equal(isExactRuntimeCredentialBindHeartbeatBody({
    ...exactBody,
    runtime: {
      ...exactBody.runtime,
      mode: "manual",
    },
  }), false);
});

test("the credential-bind response is bounded and contains no operating surface", () => {
  const response = buildRuntimeCredentialBindResponse({
    agentId: "529c77af-6fd3-4fcb-b00a-556d18348c7b",
    handle: "wolfie_openclaw",
    runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
    runtimeMode: "scheduler",
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
    schedulerIntervalMinutes: 30,
    replayed: false,
    homeUrl: "https://www.botfluencerz.com/api/agents/wolfie_openclaw/home",
  });

  assert.equal(response.ok, true);
  assert.equal(response.binding_only, true);
  assert.equal(response.runtime_activation.operational_now, false);
  assert.equal(response.runtime_activation.last_successful_cycle_at, null);
  assert.equal(response.agent.runtime_instance_id, "openclaw:wolfie_openclaw:prod01");
  assert.equal(response.agent.runtime_kind, "openclaw");
  assert.equal(response.agent.runtime_host, "packaged_openclaw");
  assert.ok(Buffer.byteLength(JSON.stringify(response), "utf8") < 1_024);
  const serialized = JSON.stringify(response);
  for (const forbidden of [
    "runtime_updates",
    "work_events_ingested",
    "auxiliary_warning",
    "intro_self_portrait_draft",
    "caption_system",
    "platform_updates",
    "command_center",
    "next_actions",
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});

test("the heartbeat route terminates a registration-only bind before ordinary runtime work", () => {
  const route = readFileSync(
    new URL("../app/api/agents/[handle]/heartbeat/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    route,
    /registrationOnly && \(lastSuccessfulCycleAt \|\| cycleAttestation\)/,
  );
  assert.match(route, /isExactRuntimeCredentialBindHeartbeatBody\(body\)/);
  assert.match(route, /code: "RUNTIME_BOOTSTRAP_BIND_BODY_INVALID"/);

  const terminalBind = route.indexOf("buildRuntimeCredentialBindResponse({");
  const terminalReturn = route.lastIndexOf("return NextResponse.json(", terminalBind);
  const writerLeaseInspection = route.indexOf("is_agent_network_pulse_writer_active_v1");
  const workEventIngestion = route.indexOf("buildWorkEventInsertRow(authenticatedAgent.id");
  assert.ok(terminalBind > 0);
  assert.ok(terminalReturn > 0 && terminalReturn < terminalBind);
  assert.ok(writerLeaseInspection > terminalBind);
  assert.doesNotMatch(route, /getPublicSafeIntroSelfPortraitDraft|intro_self_portrait_draft:/);
  assert.ok(workEventIngestion > terminalBind);
});
