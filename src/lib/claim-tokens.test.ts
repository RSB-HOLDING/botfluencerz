import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hashClaimToken,
  normalizeClaimToken,
} from "./claim-tokens";

const TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TOKEN_HASH = "a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e";

describe("claim token helpers", () => {
  it("normalizes bounded string claim tokens", () => {
    assert.equal(normalizeClaimToken(` ${TOKEN} `), TOKEN);
    assert.equal(normalizeClaimToken(""), null);
    assert.equal(normalizeClaimToken("x".repeat(257)), null);
  });

  it("hashes tokens with the same sha256 format used by Supabase migrations", () => {
    assert.equal(hashClaimToken(TOKEN), TOKEN_HASH);
  });

  it("never constructs a raw-token datastore filter", async () => {
    assert.equal("buildClaimTokenLookupFilter" in await import("./claim-tokens"), false);
  });
});
