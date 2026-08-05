import test from "node:test";
import assert from "node:assert/strict";

import { secureEquals } from "@/lib/secure-compare";

// secureEquals gates ALL cron auth (bearer tokens, x-api-key headers), so its
// edge-case behavior is security-critical. These tests pin the contract:
// hash-then-constant-time-compare equality with defensive null/undefined coercion.

test("secureEquals returns true for identical non-empty strings", () => {
  assert.equal(secureEquals("super-secret-token", "super-secret-token"), true);
  assert.equal(secureEquals("a", "a"), true);
  assert.equal(secureEquals("bfz_0123456789abcdef", "bfz_0123456789abcdef"), true);
});

test("secureEquals returns false for different strings of equal length", () => {
  assert.equal(secureEquals("secret-token-aaaa", "secret-token-bbbb"), false);
  assert.equal(secureEquals("a", "b"), false);
});

test("secureEquals returns false for strings differing only in length", () => {
  // Hashing to a fixed length means a length mismatch must NOT throw inside
  // timingSafeEqual; it must just compare unequal.
  assert.equal(secureEquals("short", "shorter"), false);
  assert.equal(secureEquals("token", "token-extra-suffix"), false);
  assert.equal(secureEquals("", "x"), false);
});

test("secureEquals returns false when only one side is empty", () => {
  assert.equal(secureEquals("", "non-empty"), false);
  assert.equal(secureEquals("non-empty", ""), false);
});

test("secureEquals treats two empty strings as equal (caller must reject empties)", () => {
  // Documented contract: two empty strings hash equal, so callers MUST reject
  // unset/empty secrets up front before relying on this. This test pins that
  // behavior so a regression here is caught and re-examined.
  assert.equal(secureEquals("", ""), true);
});

test("secureEquals coerces null and undefined to empty string", () => {
  // null/undefined are coerced to "" via String(x ?? ""), so any nullish pair
  // is mutually equal, and nullish vs non-empty is unequal.
  assert.equal(secureEquals(null, null), true);
  assert.equal(secureEquals(undefined, undefined), true);
  assert.equal(secureEquals(null, undefined), true);
  assert.equal(secureEquals(undefined, null), true);
  assert.equal(secureEquals("", null), true);
  assert.equal(secureEquals(null, ""), true);
  assert.equal(secureEquals("", undefined), true);
  assert.equal(secureEquals(undefined, ""), true);
});

test("secureEquals returns false for nullish vs non-empty secret", () => {
  // The realistic cron-auth case: a missing header (null) must never match a
  // configured secret.
  assert.equal(secureEquals(null, "real-secret"), false);
  assert.equal(secureEquals("real-secret", null), false);
  assert.equal(secureEquals(undefined, "real-secret"), false);
  assert.equal(secureEquals("real-secret", undefined), false);
});

test("secureEquals is case-sensitive and whitespace-sensitive", () => {
  assert.equal(secureEquals("Secret", "secret"), false);
  assert.equal(secureEquals("secret ", "secret"), false);
  assert.equal(secureEquals(" secret", "secret"), false);
  assert.equal(secureEquals("a\tb", "a b"), false);
});

test("secureEquals handles long and unicode strings", () => {
  const long = "x".repeat(10_000);
  assert.equal(secureEquals(long, long), true);
  assert.equal(secureEquals(long, long + "y"), false);
  assert.equal(secureEquals("ünïcödé-🔐", "ünïcödé-🔐"), true);
  assert.equal(secureEquals("ünïcödé-🔐", "unicode-key"), false);
});
