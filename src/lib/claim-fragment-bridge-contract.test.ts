import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const client = readFileSync("src/app/verify/verify-claim-client.tsx", "utf8");
const legacy = readFileSync("src/app/verify/[token]/legacy-claim-redirect.tsx", "utf8");

test("claim bridge scrubs fragments while preserving Next history state", () => {
  assert.match(client, /window\.history\.replaceState\(window\.history\.state, document\.title, "\/verify"\)/);
  assert.match(client, /window\.sessionStorage\.setItem\(PENDING_CLAIM_STORAGE_KEY, resolution\.token\)/);
  assert.match(client, /fetch\("\/api\/agents\/claim\/status"/);
  assert.match(legacy, /window\.location\.replace\(`\/verify#token=\$\{encodeURIComponent\(token\)\}`\)/);
});

test("an explicit malformed fragment never falls back to an older stored claim", () => {
  assert.match(client, /resolvePendingClaimToken\(/);
  assert.match(client, /if \(!resolution\.token\)/);
  assert.match(client, /window\.sessionStorage\.removeItem\(PENDING_CLAIM_STORAGE_KEY\)/);
  assert.match(client, /error instanceof ClaimStatusRequestError && error\.terminal/);
  assert.match(client, /claimStatusIsTerminal\(state\.claim\.status\)/);
  assert.match(client, /href="\/login\?intent=operator&redirect=%2Fverify"/);
});
