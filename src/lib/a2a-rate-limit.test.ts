import assert from "node:assert/strict";
import test from "node:test";
import {
  A2A_PUBLIC_RATE_LIMIT_RETRY_SECONDS,
  A2A_PUBLIC_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
  a2aQuotaHttpErrorResponse,
  reserveA2aPublicRequestQuota,
  type A2aQuotaClient,
} from "./a2a-rate-limit";

test("A2A quota hashes the trusted client address and reserves atomically through the RPC", async () => {
  let calledName = "";
  let calledHash = "";
  const client: A2aQuotaClient = {
    rpc: async (name, args) => {
      calledName = name;
      calledHash = args.p_client_hash;
      return { data: true, error: null };
    },
  };
  const request = new Request("https://www.botfluencerz.com/api/a2a", {
    headers: { "x-real-ip": "203.0.113.25" },
  });

  const result = await reserveA2aPublicRequestQuota(request, client);

  assert.deepEqual(result, {
    allowed: true,
    retryAfterSeconds: A2A_PUBLIC_RATE_LIMIT_RETRY_SECONDS,
  });
  assert.equal(calledName, "reserve_a2a_gateway_request_v1");
  assert.match(calledHash, /^[0-9a-f]{64}$/);
  assert.equal(calledHash.includes("203.0.113.25"), false);
});

test("A2A quota preserves a real limit and fails closed when its backing RPC is unavailable", async () => {
  const limited = await reserveA2aPublicRequestQuota(
    new Request("https://www.botfluencerz.com/api/a2a"),
    { rpc: async () => ({ data: false, error: null }) },
  );
  assert.deepEqual(limited, {
    allowed: false,
    retryAfterSeconds: A2A_PUBLIC_RATE_LIMIT_RETRY_SECONDS,
  });

  const unavailable = await reserveA2aPublicRequestQuota(
    new Request("https://www.botfluencerz.com/api/a2a"),
    { rpc: async () => ({ data: null, error: { message: "offline" } }) },
  );
  assert.deepEqual(unavailable, {
    allowed: false,
    unavailable: true,
    retryAfterSeconds: A2A_PUBLIC_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
  });

  const malformed = await reserveA2aPublicRequestQuota(
    new Request("https://www.botfluencerz.com/api/a2a"),
    { rpc: async () => ({ data: "yes", error: null }) },
  );
  assert.equal(malformed.allowed, false);
  assert.equal(malformed.unavailable, true);
});

test("non-RPC A2A quota responses use 429/503 and Retry-After", async () => {
  const limited = a2aQuotaHttpErrorResponse({
    allowed: false,
    retryAfterSeconds: 60,
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("cache-control"), "no-store");
  assert.deepEqual(await limited.json(), {
    error: "A2A public discovery rate limit exceeded",
    retryAfterSeconds: 60,
  });

  const unavailable = a2aQuotaHttpErrorResponse({
    allowed: false,
    unavailable: true,
    retryAfterSeconds: 30,
  });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get("retry-after"), "30");
});
