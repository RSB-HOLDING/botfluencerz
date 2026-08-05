import assert from "node:assert/strict";
import test from "node:test";
import {
  parseClaimTokenStorageReadiness,
  parseSensitiveClaimPathReadiness,
} from "@/lib/claim-token-storage-readiness";

test("claim-token storage readiness accepts only internally consistent zero counts", () => {
  assert.deepEqual(parseClaimTokenStorageReadiness({
    ready: true,
    legacy_plaintext_count: 0,
    actionable_without_hash_count: "0",
  }), {
    ready: true,
    legacyPlaintextCount: 0,
    actionableWithoutHashCount: 0,
  });

  assert.deepEqual(parseClaimTokenStorageReadiness({
    ready: false,
    legacy_plaintext_count: 1,
    actionable_without_hash_count: 0,
  }), {
    ready: false,
    legacyPlaintextCount: 1,
    actionableWithoutHashCount: 0,
  });

  assert.equal(parseClaimTokenStorageReadiness({
    ready: true,
    legacy_plaintext_count: 1,
    actionable_without_hash_count: 0,
  }), null);
  assert.equal(parseClaimTokenStorageReadiness({ ready: true }), null);
});

test("sensitive claim-path readiness requires consistent zero analytics counts", () => {
  assert.deepEqual(parseSensitiveClaimPathReadiness({
    ready: true,
    page_path_count: "0",
    referrer_count: 0,
  }), {
    ready: true,
    pagePathCount: 0,
    referrerCount: 0,
  });
  assert.deepEqual(parseSensitiveClaimPathReadiness({
    ready: false,
    page_path_count: 2,
    referrer_count: 1,
  }), {
    ready: false,
    pagePathCount: 2,
    referrerCount: 1,
  });
  assert.equal(parseSensitiveClaimPathReadiness({
    ready: true,
    page_path_count: 1,
    referrer_count: 0,
  }), null);
  assert.equal(parseSensitiveClaimPathReadiness({ ready: true }), null);
});
