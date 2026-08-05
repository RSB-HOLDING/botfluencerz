import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(
  "src/app/api/operators/agents/[id]/runtime-bootstrap-grant/route.ts",
  "utf8",
);

test("bootstrap grant route is claimant-session authorized without agent API-key auth", () => {
  assert.match(route, /createClient\(\)/);
  assert.match(route, /session\.auth\.getUser\(\)/);
  assert.match(route, /code: "AUTHENTICATION_REQUIRED"/);
  assert.match(
    route,
    /select\("id, handle, owner_id, verification_status, autonomy_granted, runtime_execution_authority, runtime_execution_authority_revision"\)/,
  );
  assert.match(route, /authorizeRuntimeBootstrapGrantOperator\(/);
  assert.doesNotMatch(route, /getAuthenticatedAgent\(/);
  assert.doesNotMatch(route, /X-API-Key/);
});

test("mint is bounded, exact-revision CAS, hash-only to SQL, and no-store", () => {
  assert.match(route, /OPERATOR_BOOTSTRAP_GRANT_BODY_MAX_BYTES = 1024/);
  assert.match(
    route,
    /readBoundedJsonBody\(request, OPERATOR_BOOTSTRAP_GRANT_BODY_MAX_BYTES\)/,
  );
  assert.match(route, /parseRuntimeBootstrapGrantMintInput\(body\)/);
  assert.match(
    route,
    /parsed\.value\.expectedExecutionAuthorityRevision[\s\S]*authorized\.authorization\.executionAuthorityRevision/,
  );
  assert.match(route, /"mint_agent_runtime_bootstrap_grant_v1"/);
  assert.match(route, /p_operator_id: user\.id/);
  assert.match(
    route,
    /p_expected_execution_authority_revision:[\s\S]*parsed\.value\.expectedExecutionAuthorityRevision/,
  );
  assert.match(route, /p_token_hash: grant\.tokenHash/);
  assert.doesNotMatch(route, /p_token:\s*grant\.token/);
  assert.match(route, /"Cache-Control": "private, no-store, max-age=0"/);
  assert.match(route, /"Referrer-Policy": "no-referrer"/);
});

test("raw grant is returned once, cannot be read later, and never enters logs", () => {
  assert.match(route, /runtime_bootstrap_grant: grant\.token/);
  assert.match(route, /returned_once: true/);
  assert.match(route, /recoverable: false/);
  const get = route.match(/export async function GET[\s\S]*?\n}\n\n\/\*\*/)?.[0];
  assert.ok(get);
  assert.doesNotMatch(get, /grant\.token/);
  assert.match(get, /"read_agent_runtime_bootstrap_grant_status_v1"/);
  assert.doesNotMatch(route, /console\.(?:error|log|warn)\([^\n]*(?:grant\.token|tokenHash|body|request)/);
  assert.doesNotMatch(route, /error\.message/);
  assert.doesNotMatch(route, /request\.(?:url|nextUrl)/);
});

test("each mint supersedes prior state and does not claim idempotent secret recovery", () => {
  assert.match(route, /Each POST supersedes any unconsumed prior/);
  assert.doesNotMatch(route, /idempotency/i);
  assert.match(route, /status: response\.status/);
  assert.equal(route.match(/NextResponse\.json\(/g)?.length, 1);
});
