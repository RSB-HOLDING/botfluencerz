import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";

import {
  handleVisualVerifierCanaryRequest,
  isAuthorizedVisualVerifierCanaryRequest,
} from "@/lib/external-visual-verifier-canary-route";
import type {
  ExternalVisualVerifierCanaryResult,
} from "@/lib/external-visual-verifier-canary";

const secret = "cron-secret-for-visual-verifier-canary";

function request(headers: HeadersInit = {}, suffix = "") {
  return new NextRequest(
    `https://www.botfluencerz.com/api/cron/visual-verifiers${suffix}`,
    { headers },
  );
}

function canaryResult(
  status: "ok" | "warning" | "critical",
): ExternalVisualVerifierCanaryResult {
  return {
    ok: status !== "critical",
    check: "external_visual_verifiers",
    canary_version: "external-visual-verifiers-v1",
    status,
    model: "gpt-4o-mini",
    checked_at: "2026-07-22T00:00:00.000Z",
    duration_ms: 120,
    lanes: [
      "first_identity",
      "established_show_self",
      "off_camera",
    ].map((name) => ({
      name: name as ExternalVisualVerifierCanaryResult["lanes"][number]["name"],
      status,
      reason: status === "ok" ? null : "fixture_semantic_rejection",
      latency_ms: 100,
    })),
    provider_slots: [{
      name: "primary",
      status: "ok",
      reason: null,
      latency_ms: 50,
      attempts: 1,
    }],
  };
}

function recordedHealth() {
  return {
    status: "recorded" as const,
    receipt_id: "10000000-0000-4000-8000-000000000001",
    valid_until: "2026-07-22T01:30:00.000Z",
    reason: "external_visual_verifier_health_recorded" as const,
  };
}

test("cron auth accepts only the dedicated bearer or x-api-key secret", () => {
  assert.equal(isAuthorizedVisualVerifierCanaryRequest(
    request({ authorization: `Bearer ${secret}` }),
    secret,
  ), true);
  assert.equal(isAuthorizedVisualVerifierCanaryRequest(
    request({ "x-api-key": secret }),
    secret,
  ), true);
  assert.equal(isAuthorizedVisualVerifierCanaryRequest(
    request({ authorization: "Bearer wrong" }),
    secret,
  ), false);
  assert.equal(isAuthorizedVisualVerifierCanaryRequest(request(), null), false);
});

test("unauthorized requests never execute the canary", async () => {
  let called = false;
  const response = await handleVisualVerifierCanaryRequest(request(), {
    getCronSecret: () => secret,
    getDeploymentCommit: () => null,
    alertOps: async () => {},
    recordHealthyCanary: async () => recordedHealth(),
    runCanary: async () => {
      called = true;
      return canaryResult("ok");
    },
  });

  assert.equal(response.status, 401);
  assert.equal(called, false);
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
});

test("warnings return 200, ignore caller query input, and expose only safe canary fields", async () => {
  let calls = 0;
  let alerts = 0;
  const response = await handleVisualVerifierCanaryRequest(
    request(
      { authorization: `Bearer ${secret}` },
      "?image_url=https://attacker.invalid/a.png&handle=someone",
    ),
    {
      getCronSecret: () => secret,
      getDeploymentCommit: () => "a".repeat(40),
      recordHealthyCanary: async () => recordedHealth(),
      alertOps: async () => {
        alerts += 1;
      },
      runCanary: async () => {
        calls += 1;
        return canaryResult("warning");
      },
    },
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(calls, 1);
  assert.equal(alerts, 0);
  assert.equal(body.status, "warning");
  assert.equal(body.release_commit, "a".repeat(40));
  assert.equal(JSON.stringify(body).includes("attacker.invalid"), false);
  assert.equal(JSON.stringify(body).includes("someone"), false);
});

test("only critical canary dependency health returns 503", async () => {
  const alerts: string[] = [];
  let recordedStatus: string | null = null;
  const response = await handleVisualVerifierCanaryRequest(
    request({ "x-api-key": secret }),
    {
      getCronSecret: () => secret,
      getDeploymentCommit: () => null,
      recordHealthyCanary: async (result) => {
        recordedStatus = result.status;
        return recordedHealth();
      },
      alertOps: async (message) => {
        alerts.push(message);
      },
      runCanary: async () => canaryResult("critical"),
    },
  );

  assert.equal(response.status, 503);
  assert.equal((await response.json()).status, "critical");
  assert.equal(recordedStatus, "critical");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /first_identity:fixture_semantic_rejection/);
});

test("unexpected canary exceptions return a static no-secret 503", async () => {
  const leakedMessage = "provider exploded with secret-value";
  const alerts: string[] = [];
  const response = await handleVisualVerifierCanaryRequest(
    request({ authorization: `Bearer ${secret}` }),
    {
      getCronSecret: () => secret,
      getDeploymentCommit: () => null,
      recordHealthyCanary: async () => recordedHealth(),
      alertOps: async (message) => {
        alerts.push(message);
      },
      runCanary: async () => {
        throw new Error(leakedMessage);
      },
    },
  );
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.equal(body.reason, "canary_execution_failed");
  assert.equal(JSON.stringify(body).includes(leakedMessage), false);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].includes(leakedMessage), false);
  assert.match(alerts[0], /canary execution failed/);
});

test("an exact healthy canary persists one bounded receipt before returning 200", async () => {
  let recordedStatus: string | null = null;
  const response = await handleVisualVerifierCanaryRequest(
    request({ authorization: `Bearer ${secret}` }),
    {
      getCronSecret: () => secret,
      getDeploymentCommit: () => "a".repeat(40),
      alertOps: async () => {},
      runCanary: async () => canaryResult("ok"),
      recordHealthyCanary: async (result) => {
        recordedStatus = result.status;
        return recordedHealth();
      },
    },
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(recordedStatus, "ok");
  assert.equal(
    body.health_receipt.schema_version,
    "botfluencerz.external-visual-verifier-health-receipt.v1",
  );
  assert.equal(
    body.health_receipt.receipt_id,
    "10000000-0000-4000-8000-000000000001",
  );
});

test("a healthy probe without a durable receipt fails the cron closed", async () => {
  const alerts: string[] = [];
  const response = await handleVisualVerifierCanaryRequest(
    request({ authorization: `Bearer ${secret}` }),
    {
      getCronSecret: () => secret,
      getDeploymentCommit: () => "a".repeat(40),
      alertOps: async (message) => {
        alerts.push(message);
      },
      runCanary: async () => canaryResult("ok"),
      recordHealthyCanary: async () => ({
        status: "unavailable",
        receipt_id: null,
        valid_until: null,
        reason: "health_recorder_unavailable",
      }),
    },
  );
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.equal(body.status, "critical");
  assert.equal(body.reason, "health_receipt_unavailable");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /health receipt unavailable/);
});
