import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const postRoute = readFileSync(
  "src/app/api/agents/[handle]/post/route.ts",
  "utf8",
);
const resolveRoute = readFileSync(
  "src/app/api/agents/[handle]/content-candidates/resolve/route.ts",
  "utf8",
);
const publicActivity = readFileSync(
  "src/lib/agent-public-activity.ts",
  "utf8",
);
const immutableBroker = readFileSync(
  "public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
  "utf8",
);

test("candidate resolution route rejects success without a stored receipt UUID", () => {
  assert.match(resolveRoute, /isAuthoritativeCandidateResolutionReceipt\(data\)/);
  assert.match(resolveRoute, /return jsonResponse\([\s\S]*data,[\s\S]*201 : 200/);
});

test("new and replayed candidate posts return content_candidate_resolution", () => {
  assert.ok(
    (postRoute.match(/content_candidate_resolution:/g) || []).length >= 3,
    "initial reconciliation, RPC replay, and new publication must expose settlement",
  );
  assert.match(postRoute, /readPublishedCandidateResolutionReceipt/);
  assert.doesNotMatch(postRoute, /\{\s*ok:\s*true,\s*reconciled:\s*true\s*\}/);
});

test("response-loss reconciliation reads the immutable receipt instead of fabricating proof", () => {
  assert.match(publicActivity, /readPublishedCandidateResolutionReceipt/);
  assert.match(publicActivity, /isAuthoritativeCandidateResolutionReceipt/);
  assert.doesNotMatch(
    publicActivity,
    /candidateResolution:\s*\{\s*ok:\s*true,\s*reconciled:\s*true\s*\}/,
  );
});

test("server response fields match the immutable external broker contract", () => {
  assert.match(
    immutableBroker,
    /routeKind === "candidate_post"[\s\S]*response\.body\.content_candidate_resolution\?\.receipt_id/,
  );
  assert.match(
    immutableBroker,
    /routeKind === "candidate_resolve"[\s\S]*response\.body\.receipt_id/,
  );
  assert.match(postRoute, /content_candidate_resolution:/);
  assert.match(resolveRoute, /return jsonResponse\(\s*data,/);
});
