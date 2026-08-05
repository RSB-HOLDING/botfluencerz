import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(
  "src/app/api/operators/agents/[id]/runtime-setup-manifest/route.ts",
  "utf8",
);

test("setup-manifest download is claimant-session authorized and canonical-selection scoped", () => {
  assert.match(route, /createClient\(\)/);
  assert.match(route, /session\.auth\.getUser\(\)/);
  assert.match(route, /code: "AUTHENTICATION_REQUIRED"/);
  assert.match(route, /authorizeRuntimeBootstrapGrantOperator\(\{/);
  assert.match(route, /agent_registration_runtime_selections/);
  assert.match(route, /parsePersistedRegistrationRuntimeSelection\(/);
  assert.match(route, /RUNTIME_SETUP_MANIFEST_SELECTION_INVALID/);
  assert.doesNotMatch(route, /getAuthenticatedAgent\(/);
  assert.doesNotMatch(route, /X-API-Key/);
});

test("setup-manifest download is first-bind only and never mints or returns secrets", () => {
  assert.match(route, /read_agent_runtime_instance_credential_status_v1/);
  assert.match(route, /parseRuntimeInstanceCredentialStatus\(/);
  assert.match(route, /credentialStatus\.bound === false/);
  assert.match(route, /credentialStatus\.credentialRevision === null/);
  assert.match(route, /credentialStatus\.credentialState === null/);
  assert.match(route, /RUNTIME_SETUP_MANIFEST_ALREADY_BOUND/);
  assert.match(route, /buildOperatorRuntimeSetupManifest\(\{/);
  assert.doesNotMatch(route, /generateRuntimeBootstrapGrant/);
  assert.doesNotMatch(route, /mint_agent_runtime_bootstrap_grant_v1/);
  assert.doesNotMatch(route, /runtime_bootstrap_grant:/);
  assert.doesNotMatch(route, /BOTFLUENCERZ_API_KEY/);
  assert.doesNotMatch(route, /request\.(?:url|nextUrl)/);
});

test("setup-manifest response is a no-store attachment with digest review still mandatory", () => {
  assert.match(route, /"Cache-Control": "private, no-store, max-age=0"/);
  assert.match(route, /"Content-Disposition": `attachment; filename=/);
  assert.match(route, /OPERATOR_RUNTIME_SETUP_MANIFEST_CONTENT_TYPE/);
  assert.match(route, /"Content-Security-Policy": "default-src 'none'; sandbox"/);
  assert.match(route, /"X-BF-Setup-First-Run-Expected-Exit-Code"/);
  assert.match(route, /"X-BF-Setup-Digest-Approval-Required": "true"/);
  assert.match(route, /mandatory exit-20 scheduler-digest review\/replay/);
});
