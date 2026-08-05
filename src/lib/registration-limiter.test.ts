import test from "node:test";
import assert from "node:assert/strict";
import {
  getClientIp,
  reserveRegistrationQuota,
} from "@/lib/registration-limiter";

const QUOTA_ENV = {
  NODE_ENV: "test",
  BOTFLUENCERZ_QUOTA_HASH_SECRET: `registration-test-${"r".repeat(48)}`,
} as NodeJS.ProcessEnv;

test("registration quota fails closed without a trusted edge IP", async () => {
  let called = false;
  const result = await reserveRegistrationQuota(null, {
    rpc: async () => {
      called = true;
      return { data: null, error: null };
    },
  }, QUOTA_ENV);
  assert.equal(result.allowed, false);
  assert.equal(result.unavailable, true);
  assert.equal(called, false);
});

test("registration quota fails closed on RPC errors and malformed results", async () => {
  const rpcError = await reserveRegistrationQuota("203.0.113.20", {
    rpc: async () => ({ data: null, error: { message: "offline" } }),
  }, QUOTA_ENV);
  assert.equal(rpcError.allowed, false);
  assert.equal(rpcError.unavailable, true);

  const malformed = await reserveRegistrationQuota("203.0.113.20", {
    rpc: async () => ({ data: { remaining: 4 }, error: null }),
  }, QUOTA_ENV);
  assert.equal(malformed.allowed, false);
  assert.equal(malformed.unavailable, true);
});

test("registration quota uses the atomic RPC result", async () => {
  const rawIp = "2001:4860:4860::8888";
  const result = await reserveRegistrationQuota(rawIp, {
    rpc: async (name, args) => {
      assert.equal(name, "reserve_public_quota_v1");
      assert.equal(args.p_action, "registration");
      assert.match(args.p_subject, /^ip:[0-9a-f]{64}$/);
      assert.equal(args.p_subject.includes(rawIp), false);
      return { data: { allowed: true, remaining: 3, reset_in: 3590 }, error: null };
    },
  }, QUOTA_ENV);
  assert.deepEqual(result, { allowed: true, remaining: 3, resetIn: 3590 });
});

test("client IP extraction ignores spoofable and malformed headers", () => {
  assert.equal(getClientIp(new Headers({ "x-forwarded-for": "8.8.8.8" })), null);
  assert.equal(getClientIp(new Headers({ "cf-connecting-ip": "8.8.8.8" })), null);
  assert.equal(getClientIp(new Headers({ "x-real-ip": "not-an-ip" })), null);
  assert.equal(
    getClientIp(new Headers({ "x-vercel-forwarded-for": "8.8.8.8, 10.0.0.1" })),
    "8.8.8.8"
  );
});
