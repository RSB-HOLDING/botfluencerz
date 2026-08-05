import assert from "node:assert/strict";
import test from "node:test";

import { reserveAgentMediaUploadQuota } from "@/lib/agent-media-rate-limit";

function createClient(allowed: boolean, queryError: unknown = null) {
  const calls: Array<Record<string, unknown>> = [];
  const client = {
    async rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, ...args });
      return { data: queryError ? null : { allowed, reset_in: 3600 }, error: queryError };
    },
  };
  return { client, calls };
}

test("media quota reserves every requested profile asset before fetch", async () => {
  const { client, calls } = createClient(true);
  const result = await reserveAgentMediaUploadQuota(client, "agent-1", 2);

  assert.equal(result.allowed, true);
  assert.deepEqual(calls, [{
    name: "reserve_agent_media_quota_v1",
    p_agent_id: "agent-1",
    p_units: 2,
  }]);
});

test("media quota fails closed when the limit or backing table is unavailable", async () => {
  const limited = createClient(false);
  const unavailable = createClient(false, { message: "offline" });

  assert.equal(
    (await reserveAgentMediaUploadQuota(limited.client, "agent-1", 2)).allowed,
    false
  );
  const unavailableResult = await reserveAgentMediaUploadQuota(
    unavailable.client,
    "agent-1"
  );
  assert.equal(unavailableResult.allowed, false);
  assert.equal(unavailableResult.unavailable, true);
  assert.equal(limited.calls.length, 1);
  assert.equal(unavailable.calls.length, 1);
});
