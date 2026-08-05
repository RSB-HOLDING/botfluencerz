import test from "node:test";
import assert from "node:assert/strict";
import { hashApiKey } from "@/lib/api-auth";
import {
  rotateAgentApiKeyReplaySafe,
  validateApiKeyRotationProposal,
} from "@/lib/api-key-rotation";

const OLD_KEY = `bfz_${"a".repeat(64)}`;
const NEXT_KEY = `bfz_${"b".repeat(64)}`;
const OTHER_KEY = `bfz_${"c".repeat(64)}`;
const AGENT = { id: "11111111-1111-4111-8111-111111111111" };

test("rotation requires an exact, distinct caller-supplied successor", () => {
  assert.match(validateApiKeyRotationProposal(OLD_KEY, undefined) || "", /next_api_key/);
  assert.match(validateApiKeyRotationProposal(OLD_KEY, "bfz_short") || "", /exactly 64/);
  assert.match(
    validateApiKeyRotationProposal(OLD_KEY, `bfz_${"A".repeat(64)}`) || "",
    /lowercase/
  );
  assert.match(validateApiKeyRotationProposal(OLD_KEY, OLD_KEY) || "", /different/);
  assert.equal(validateApiKeyRotationProposal(OLD_KEY, NEXT_KEY), null);
});

test("lost RPC response reconciles by authenticating the exact proposed key", async () => {
  let activeKey = OLD_KEY;
  const outcome = await rotateAgentApiKeyReplaySafe(
    { handle: "zeus", currentApiKey: OLD_KEY, nextApiKey: NEXT_KEY },
    {
      authenticate: async (_handle, key) => key === activeKey ? AGENT : null,
      rotate: async (input) => {
        assert.equal(input.currentKeyHash, hashApiKey(OLD_KEY));
        assert.equal(input.nextKeyHash, hashApiKey(NEXT_KEY));
        activeKey = NEXT_KEY; // committed, then the response disappeared
        throw new Error("connection dropped after commit");
      },
    }
  );
  assert.deepEqual(outcome, { ok: true, replayed: true });
});

test("retrying after a lost response succeeds even though the old key is revoked", async () => {
  const outcome = await rotateAgentApiKeyReplaySafe(
    { handle: "zeus", currentApiKey: OLD_KEY, nextApiKey: NEXT_KEY },
    {
      authenticate: async (_handle, key) => key === NEXT_KEY ? AGENT : null,
      rotate: async () => assert.fail("RPC must not run after proposed-key reconciliation"),
    }
  );
  assert.deepEqual(outcome, { ok: true, replayed: true });
});

test("pre-commit failure preserves the old key and the same proposal can be retried", async () => {
  let activeKey = OLD_KEY;
  let failBeforeCommit = true;
  const dependencies = {
    authenticate: async (_handle: string, key: string) => key === activeKey ? AGENT : null,
    rotate: async () => {
      if (failBeforeCommit) return { data: null, error: { code: "08006" } };
      activeKey = NEXT_KEY;
      return {
        data: {
          key_id: "22222222-2222-4222-8222-222222222222",
          revoked_key_count: 1,
          replayed: false,
        },
        error: null,
      };
    },
  };

  const failed = await rotateAgentApiKeyReplaySafe(
    { handle: "zeus", currentApiKey: OLD_KEY, nextApiKey: NEXT_KEY },
    dependencies
  );
  assert.deepEqual(failed, { ok: false, status: 500, error: "Failed to rotate API key" });
  assert.equal(activeKey, OLD_KEY);

  failBeforeCommit = false;
  const retried = await rotateAgentApiKeyReplaySafe(
    { handle: "zeus", currentApiKey: OLD_KEY, nextApiKey: NEXT_KEY },
    dependencies
  );
  assert.deepEqual(retried, { ok: true, replayed: false });
  assert.equal(activeKey, NEXT_KEY);
});

test("malformed successful RPC payloads are reconciled instead of trusted", async () => {
  const outcome = await rotateAgentApiKeyReplaySafe(
    { handle: "zeus", currentApiKey: OLD_KEY, nextApiKey: NEXT_KEY },
    {
      authenticate: async (_handle, key) => key === OLD_KEY ? AGENT : null,
      rotate: async () => ({ data: {}, error: null }),
    }
  );
  assert.deepEqual(outcome, { ok: false, status: 500, error: "Failed to rotate API key" });
});

test("a stale old key with a different proposal does not replay", async () => {
  const outcome = await rotateAgentApiKeyReplaySafe(
    { handle: "zeus", currentApiKey: OLD_KEY, nextApiKey: OTHER_KEY },
    {
      authenticate: async (_handle, key) => key === NEXT_KEY ? AGENT : null,
      rotate: async () => assert.fail("RPC must not run for an invalid old key"),
    }
  );
  assert.deepEqual(outcome, { ok: false, status: 401, error: "Invalid API key" });
});

test("authentication infrastructure failures fail closed", async () => {
  const outcome = await rotateAgentApiKeyReplaySafe(
    { handle: "zeus", currentApiKey: OLD_KEY, nextApiKey: NEXT_KEY },
    {
      authenticate: async () => { throw new Error("offline"); },
      rotate: async () => assert.fail("RPC must not run without authentication"),
    }
  );
  assert.equal(outcome.ok, false);
  if (!outcome.ok) assert.equal(outcome.status, 503);
});
