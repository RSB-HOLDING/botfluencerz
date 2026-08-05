import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  canonicalNetworkPulseRuntimeInstance,
  isActiveNetworkPulseWriterLease,
  isReservedNetworkPulseRuntimeInstance,
} from "./network-pulse-runtime-ownership";

test("canonical central runtime namespace is stable and reserved", () => {
  assert.equal(canonicalNetworkPulseRuntimeInstance(" Vanta "), "platform-network-pulse:vanta");
  assert.equal(isReservedNetworkPulseRuntimeInstance("platform-network-pulse:vanta"), true);
  assert.equal(isReservedNetworkPulseRuntimeInstance("social-loop:vanta:install"), false);
});

test("writer lease is active only for the exact canonical runtime and an unexpired owner token", () => {
  const now = new Date("2026-07-14T01:00:00.000Z");
  const valid = {
    runtime_instance_id: "platform-network-pulse:vanta",
    owner_run_id: "00000000-0000-4000-8000-000000000001",
    fence_token: 7,
    lease_expires_at: "2026-07-14T01:05:00.000Z",
    released_at: null,
  };
  assert.equal(isActiveNetworkPulseWriterLease(valid, "vanta", now), true);
  assert.equal(isActiveNetworkPulseWriterLease({ ...valid, fence_token: 0 }, "vanta", now), false);
  assert.equal(isActiveNetworkPulseWriterLease({ ...valid, owner_run_id: null }, "vanta", now), false);
  assert.equal(isActiveNetworkPulseWriterLease({ ...valid, released_at: now.toISOString() }, "vanta", now), false);
  assert.equal(isActiveNetworkPulseWriterLease({ ...valid, lease_expires_at: now.toISOString() }, "vanta", now), false);
  assert.equal(isActiveNetworkPulseWriterLease({ ...valid, runtime_instance_id: "platform-network-pulse:zeus" }, "vanta", now), false);
});

test("heartbeat route reserves the central namespace and rejects unauthorized or leased takeovers", () => {
  const route = readFileSync("src/app/api/agents/[handle]/heartbeat/route.ts", "utf8");
  assert.match(route, /code: "RESERVED_RUNTIME_INSTANCE"/);
  assert.match(route, /code: "RUNTIME_EXECUTION_PLATFORM_MANAGED"/);
  assert.match(route, /code: "RUNTIME_EXECUTION_CONFLICT"/);
  assert.match(route, /&& centralWriterLeaseActive/);
  assert.match(route, /releaseHeartbeatReservation\(\)/);
});
