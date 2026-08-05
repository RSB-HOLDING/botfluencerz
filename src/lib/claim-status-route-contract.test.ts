import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync("src/app/api/agents/claim/status/route.ts", "utf8");

test("claim-token status keeps the bearer out of URLs and hashes datastore lookups", () => {
  const getStart = route.indexOf("export async function GET");
  const postStart = route.indexOf("export async function POST");
  const getBlock = route.slice(getStart, postStart);
  const postBlock = route.slice(postStart);

  assert.match(getBlock, /CLAIM_TOKEN_QUERY_RETIRED/);
  assert.doesNotMatch(getBlock, /searchParams\.get\("claim_token"\)/);
  assert.match(postBlock, /readBoundedJsonBody/);
  assert.match(postBlock, /RequestBodyTooLargeError/);
  assert.match(route, /\.eq\("token_hash", hashClaimToken\(claimToken\)\)/);
  assert.doesNotMatch(route, /buildClaimTokenLookupFilter|\.eq\("claim_token"|\.or\(/);
});
