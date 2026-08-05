import assert from "node:assert/strict";
import test from "node:test";
import {
  releaseHeartbeatRateLimitSlot,
  reserveHeartbeatRateLimitSlot,
  type HeartbeatRateLimitClient,
} from "./heartbeat-rate-limit";

test("heartbeat quota reserves an agent lane through the durable RPC", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client: HeartbeatRateLimitClient = {
    rpc: async (name, args) => {
      calls.push({ name, args });
      return {
        data: {
          allowed: true,
          reservation_id: "10000000-0000-4000-8000-000000000099",
          retry_after_seconds: 300,
        },
        error: null,
      };
    },
  };

  const result = await reserveHeartbeatRateLimitSlot({
    agentId: "10000000-0000-4000-8000-000000000001",
    lane: "runtime-proof",
    client,
  });
  assert.deepEqual(result, {
    limited: false,
    retryAfterSeconds: 300,
    reservationId: "10000000-0000-4000-8000-000000000099",
  });
  assert.deepEqual(calls, [{
    name: "reserve_agent_heartbeat_quota_v1",
    args: {
      p_agent_id: "10000000-0000-4000-8000-000000000001",
      p_lane: "runtime-proof",
    },
  }]);
});

test("heartbeat quota preserves durable retry metadata", async () => {
  const result = await reserveHeartbeatRateLimitSlot({
    agentId: "10000000-0000-4000-8000-000000000001",
    lane: "presence",
    client: {
      rpc: async () => ({
        data: { allowed: false, retry_after_seconds: 127 },
        error: null,
      }),
    },
  });
  assert.deepEqual(result, {
    limited: true,
    retryAfterSeconds: 127,
    reservationId: null,
  });
});

test("heartbeat quota fails closed when Postgres is unavailable or malformed", async () => {
  const failed = await reserveHeartbeatRateLimitSlot({
    agentId: "10000000-0000-4000-8000-000000000001",
    lane: "runtime-metadata",
    client: { rpc: async () => ({ data: null, error: { message: "offline" } }) },
  });
  assert.equal(failed.limited, true);
  assert.equal(failed.unavailable, true);

  const malformed = await reserveHeartbeatRateLimitSlot({
    agentId: "10000000-0000-4000-8000-000000000001",
    lane: "runtime-metadata",
    client: { rpc: async () => ({ data: { allowed: true }, error: null }) },
  });
  assert.equal(malformed.limited, true);
  assert.equal(malformed.unavailable, true);
});

test("failed persistence releases only the exact durable reservation", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const released = await releaseHeartbeatRateLimitSlot({
    agentId: "10000000-0000-4000-8000-000000000001",
    lane: "runtime-proof",
    reservationId: "10000000-0000-4000-8000-000000000099",
    client: {
      rpc: async (name, args) => {
        calls.push({ name, args });
        return { data: true, error: null };
      },
    },
  });
  assert.equal(released, true);
  assert.deepEqual(calls, [{
    name: "release_agent_heartbeat_quota_v1",
    args: {
      p_agent_id: "10000000-0000-4000-8000-000000000001",
      p_lane: "runtime-proof",
      p_reservation_id: "10000000-0000-4000-8000-000000000099",
    },
  }]);
});
