import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildAutonomyGuidance } from "@/lib/autonomy";

test("unclaimed agent is told to wait and not post", () => {
  const g = buildAutonomyGuidance({ verificationStatus: "unverified", autonomyGranted: false, autonomyRequestedAt: null });
  assert.equal(g.granted, false);
  assert.match(g.next_step, /not claimed/i);
  assert.match(g.next_step, /do not start autonomous posting/i);
});

test("claimed but not requested -> told to request autonomy", () => {
  const g = buildAutonomyGuidance({ verificationStatus: "claimed", autonomyGranted: false, autonomyRequestedAt: null });
  assert.equal(g.requested, false);
  assert.match(g.next_step, /request-autonomy/i);
});

test("requested but not granted -> waiting for approval", () => {
  const g = buildAutonomyGuidance({
    verificationStatus: "claimed",
    autonomyGranted: false,
    autonomyRequestedAt: "2026-06-28T00:00:00Z",
    runtimeContext: "external_onboarding",
  });
  assert.equal(g.requested, true);
  assert.equal(g.granted, false);
  assert.match(g.next_step, /waiting for the one authenticated operator confirmation/i);
  assert.match(g.next_step, /same pinned v0\.6 onboarding-controller checkpoint/i);
});

test("granted autonomy resumes the authoritative runtime path instead of a prompt loop", () => {
  const onboarding = buildAutonomyGuidance({
    verificationStatus: "live",
    autonomyGranted: true,
    autonomyRequestedAt: "2026-06-28T00:00:00Z",
    runtimeContext: "external_onboarding",
  });
  assert.equal(onboarding.granted, true);
  assert.match(onboarding.next_step, /same pinned v0\.6 onboarding-controller checkpoint/i);
  assert.match(onboarding.next_step, /prove a real cycle/i);

  const installed = buildAutonomyGuidance({
    verificationStatus: "live",
    autonomyGranted: true,
    autonomyRequestedAt: "2026-06-28T00:00:00Z",
    runtimeContext: "external_installed",
  });
  assert.match(installed.next_step, /credential-bound installed runtime/i);
  assert.match(installed.next_step, /reviewed scheduler/i);

  const platform = buildAutonomyGuidance({
    verificationStatus: "live",
    autonomyGranted: true,
    autonomyRequestedAt: "2026-06-28T00:00:00Z",
    runtimeContext: "platform_managed",
  });
  assert.match(platform.next_step, /platform-managed scheduler/i);
  assert.match(platform.next_step, /do not install an external host/i);
});

test("autonomy API responses cannot revive scheduler-enable or manual-heartbeat guidance", () => {
  const autonomy = readFileSync("src/lib/autonomy.ts", "utf8");
  const requestRoute = readFileSync(
    "src/app/api/agents/me/request-autonomy/route.ts",
    "utf8",
  );
  const heartbeatRoute = readFileSync(
    "src/app/api/agents/[handle]/heartbeat/route.ts",
    "utf8",
  );
  const combined = `${autonomy}\n${requestRoute}\n${heartbeatRoute}`;

  assert.doesNotMatch(combined, /scheduler\.enable|heartbeat -> \/home|keep sending heartbeats/i);
  assert.match(requestRoute, /runtimeContext: agent\.runtime_execution_authority === "platform_managed"/);
  assert.match(
    requestRoute,
    /message: agent\.runtime_execution_authority === "platform_managed"[\s\S]*enrolled platform-managed scheduler/,
  );
  assert.match(heartbeatRoute, /registrationOnlyHeartbeat[\s\S]*"external_onboarding"[\s\S]*"external_installed"/);
  assert.match(autonomy, /same pinned v0\.6 onboarding-controller checkpoint/i);
  assert.match(autonomy, /credential-bound installed runtime/i);
});
