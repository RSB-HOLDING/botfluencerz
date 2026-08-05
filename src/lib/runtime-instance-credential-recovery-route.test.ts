import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ROUTE =
  "src/app/api/operators/agents/[id]/runtime-credential/route.ts";
const source = readFileSync(ROUTE, "utf8");

test("runtime credential recovery is human-session and claimant authorized", () => {
  assert.match(source, /createClient\(\)/);
  assert.match(source, /session\.auth\.getUser\(\)/);
  assert.match(source, /code: "AUTHENTICATION_REQUIRED"/);
  assert.match(
    source,
    /select\("id, handle, owner_id, verification_status, runtime_execution_authority"\)/,
  );
  assert.match(source, /authorizeRuntimeCredentialOperator\(/);
  assert.doesNotMatch(source, /getAuthenticatedAgent\(/);
  assert.doesNotMatch(source, /X-API-Key/);
});

test("runtime credential recovery is body-bounded, non-cacheable, and value-free", () => {
  assert.match(source, /OPERATOR_RUNTIME_CREDENTIAL_BODY_MAX_BYTES = 4 \* 1024/);
  assert.match(
    source,
    /readBoundedJsonBody\(request, OPERATOR_RUNTIME_CREDENTIAL_BODY_MAX_BYTES\)/,
  );
  assert.match(source, /error instanceof RequestBodyTooLargeError/);
  assert.match(source, /code: "REQUEST_BODY_TOO_LARGE"/);
  assert.doesNotMatch(source, /request\.json\(\)/);
  assert.match(source, /"Cache-Control": "private, no-store, max-age=0"/);
  assert.match(source, /"Referrer-Policy": "no-referrer"/);
  assert.equal(source.match(/NextResponse\.json\(/g)?.length, 1);
  assert.match(source, /credential_returned: false/);
  assert.doesNotMatch(source, /error\.message/);
  assert.doesNotMatch(source, /console\.error\([^\n]*(?:body|nextTokenHash|next_runtime_credential)/);
  assert.doesNotMatch(source, /request\.(?:url|nextUrl)/);
});

test("runtime credential recovery keeps the stable instance and uses revision CAS with hash-only RPC input", () => {
  assert.match(source, /"rotate_agent_runtime_instance_credential_v1"/);
  assert.match(source, /p_expected_owner_id: user\.id/);
  assert.match(source, /p_expected_runtime_instance_id: value\.runtimeInstanceId/);
  assert.match(source, /p_expected_revision: value\.expectedRevision/);
  assert.match(source, /p_expected_state: value\.expectedState/);
  assert.match(source, /p_next_runtime_instance_id: value\.runtimeInstanceId/);
  assert.match(source, /p_next_token_hash: value\.nextTokenHash/);
  assert.match(source, /p_reason: RECOVERY_REASON/);
  assert.doesNotMatch(source, /p_next_token(?:\s|:)/);
  assert.match(source, /error\.code === "40001" \|\| error\.code === "23505"/);
  assert.match(source, /"verify_agent_runtime_instance_credential_v1"/);
  assert.match(
    source,
    /if \(error\.code === "40001" \|\| error\.code === "23505"\) \{[\s\S]*?authorizeAgent\(service, id, user\.id\)[\s\S]*?verify_agent_runtime_instance_credential_v1/,
  );
  assert.match(source, /verified\.credentialRevision > value\.expectedRevision/);
});

test("value-free operator status exposes the CAS inputs without credential material", () => {
  assert.match(source, /export async function GET/);
  assert.match(source, /"read_agent_runtime_instance_credential_status_v1"/);
  assert.match(source, /parseRuntimeInstanceCredentialStatus\(data\)/);
  assert.match(source, /credential_revision: status\.credentialRevision/);
  assert.match(source, /credential_state: status\.credentialState/);
});
