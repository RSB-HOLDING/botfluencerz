import assert from "node:assert/strict";
import test from "node:test";
import {
  claimStatusIsTerminal,
  resolvePendingClaimToken,
} from "@/lib/claim-fragment-state";

const NEW_TOKEN = "ab".repeat(32);
const OLD_TOKEN = "cd".repeat(32);

test("a valid fragment overrides older storage and auth return reuses same-tab storage", () => {
  assert.deepEqual(resolvePendingClaimToken({
    fragment: `#token=${NEW_TOKEN}`,
    storedToken: OLD_TOKEN,
  }), { token: NEW_TOKEN, source: "fragment", clearStored: false });
  assert.deepEqual(resolvePendingClaimToken({
    fragment: "",
    storedToken: NEW_TOKEN,
  }), { token: NEW_TOKEN, source: "storage", clearStored: false });
});

test("an explicit malformed fragment clears storage and never falls back", () => {
  assert.deepEqual(resolvePendingClaimToken({
    fragment: "#token=truncated",
    storedToken: OLD_TOKEN,
  }), { token: null, source: "invalid_fragment", clearStored: true });
  assert.deepEqual(resolvePendingClaimToken({
    fragment: "#unrelated=value",
    storedToken: OLD_TOKEN,
  }), { token: null, source: "invalid_fragment", clearStored: true });
});

test("claimed and expired are terminal while pending remains resumable", () => {
  assert.equal(claimStatusIsTerminal("claimed"), true);
  assert.equal(claimStatusIsTerminal("expired"), true);
  assert.equal(claimStatusIsTerminal("pending"), false);
});
