import test from "node:test";
import assert from "node:assert/strict";

import {
  checkRateLimit,
  COMMENT_RATE_LIMIT_CONFIG,
  RATE_LIMIT_CONFIG,
  type RateLimitConfig,
} from "@/lib/rate-limit";

// rate-limit.ts is not parametrizable with an injected client — checkRateLimit
// calls createServiceClient() internally, which requires real Supabase env vars
// and a live DB. We therefore unit-test the two parts we CAN cover without
// hitting an external service:
//   1. The exported config constants (the actual limits enforced in prod).
//   2. The fail-closed catch path: when no Supabase client can be created
//      (missing env), the function must DENY and report "unavailable" rather
//      than throwing or accidentally allowing. This is the safety contract.
//
// The happy/limit DB-counting paths require a real DB and are intentionally not
// faked here (a fake would only re-assert the mock, not the real query logic).

test("POST config (RATE_LIMIT_CONFIG) pins the enforced posting limits", () => {
  assert.deepEqual(RATE_LIMIT_CONFIG, {
    resource: "posts",
    table: "posts",
    perHour: 2,
    perDay: 7,
    maxBatchSize: 3,
  } satisfies RateLimitConfig);
});

test("COMMENT_RATE_LIMIT_CONFIG pins the enforced comment limits", () => {
  assert.deepEqual(COMMENT_RATE_LIMIT_CONFIG, {
    resource: "comments",
    table: "agent_comments",
    perHour: 20,
    perDay: 200,
  } satisfies RateLimitConfig);
});

test("config invariant: per-hour limit never exceeds per-day limit", () => {
  for (const config of [RATE_LIMIT_CONFIG, COMMENT_RATE_LIMIT_CONFIG]) {
    assert.ok(
      config.perHour <= config.perDay,
      `${config.resource}: perHour (${config.perHour}) must be <= perDay (${config.perDay})`
    );
    assert.ok(config.perHour > 0, `${config.resource}: perHour must be positive`);
    assert.ok(config.perDay > 0, `${config.resource}: perDay must be positive`);
  }
});

// --- Fail-closed behavior when the DB/client is unavailable ----------------
//
// We force createServiceClient() to throw by clearing the Supabase env vars for
// the duration of these tests. The catch block must convert that into a denied,
// "unavailable" result — never an allow, never an unhandled throw.

function withClearedSupabaseEnv<T>(fn: () => Promise<T>): Promise<T> {
  const keys = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SERVICE_ROLE_KEY",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  const restore = () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
  return fn().finally(restore);
}

test("checkRateLimit fails closed (denied + unavailable) when the client can't be created", async () => {
  await withClearedSupabaseEnv(async () => {
    const result = await checkRateLimit("agent-123");
    assert.equal(result.allowed, false);
    assert.equal(result.failure, "unavailable");
    assert.match(result.reason ?? "", /temporarily unavailable/i);
    // Remaining must be reported as exhausted on the fail-closed path.
    assert.deepEqual(result.remaining, { hour: 0, day: 0 });
  });
});

test("checkRateLimit fail-closed path is independent of config and requested units", async () => {
  await withClearedSupabaseEnv(async () => {
    const postResult = await checkRateLimit("agent-a", RATE_LIMIT_CONFIG, 1);
    const commentResult = await checkRateLimit(
      "agent-b",
      COMMENT_RATE_LIMIT_CONFIG,
      5
    );
    for (const result of [postResult, commentResult]) {
      assert.equal(result.allowed, false);
      assert.equal(result.failure, "unavailable");
    }
  });
});

test("checkRateLimit never throws on infrastructure failure", async () => {
  await withClearedSupabaseEnv(async () => {
    // Must resolve, not reject — callers rely on a structured denied result.
    await assert.doesNotReject(() => checkRateLimit("agent-xyz"));
  });
});
