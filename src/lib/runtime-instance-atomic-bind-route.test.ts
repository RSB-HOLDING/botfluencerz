import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(
  "src/app/api/agents/[handle]/heartbeat/route.ts",
  "utf8",
);

test("registration-only heartbeat delegates operator grant, credential, and projection binding to one RPC", () => {
  assert.match(
    route,
    /if \(!runtimeProof\?\.registrationOnly\) \{[\s\S]*?enforceBoundExternalRuntimeCredential/,
  );
  assert.match(route, /hashRuntimeBootstrapGrant\([\s\S]*?RUNTIME_BOOTSTRAP_GRANT_HEADER/);
  assert.match(route, /"admit_agent_runtime_bootstrap_bind_v1"/);
  assert.match(route, /parseRuntimeBootstrapBindAdmission\(admissionResult\.data\)/);
  assert.match(route, /"bind_agent_runtime_instance_credential_v3"/);
  assert.ok(
    route.indexOf('"admit_agent_runtime_bootstrap_bind_v1"')
      < route.indexOf('"bind_agent_runtime_instance_credential_v3"'),
  );
  assert.match(route, /p_runtime_instance_id: presentedCredential\.runtimeInstanceId/);
  assert.match(route, /p_token_hash: presentedCredential\.tokenHash/);
  assert.match(route, /p_runtime_mode: runtimeProof\.mode/);
  assert.match(
    route,
    /p_scheduler_interval_minutes: runtimeProof\.schedulerIntervalMinutes/,
  );
  assert.match(route, /p_bootstrap_grant_hash: bootstrapGrantHash/);
  assert.match(
    route,
    /p_expected_execution_authority_revision: executionAuthorityRevision/,
  );
  assert.match(route, /p_runtime_kind: runtimeSelectionAttestation\?\.runtime_kind/);
  assert.match(route, /p_runtime_host: runtimeSelectionAttestation\?\.runtime_host/);
  assert.match(route, /parseRuntimeInstanceCredentialBinding\(bindResult\.data\)/);
  assert.match(route, /buildRuntimeCredentialBindResponse\(\{/);
  assert.match(
    route,
    /The grant authorized only this atomic, non-activating bind\.[\s\S]*?return NextResponse\.json\([\s\S]*?buildRuntimeCredentialBindResponse/,
  );
  assert.doesNotMatch(route, /Object\.assign\(currentAgent, \{/);
});

test("registration bind maps grants, credential, projection, writer, and token reuse conflicts closed", () => {
  const bindSection = route.match(
    /if \(runtimeProof\.registrationOnly\) \{[\s\S]*?\n    \} else \{/,
  )?.[0];
  assert.ok(bindSection);
  assert.match(bindSection, /runtime_bootstrap_grant/);
  assert.match(bindSection, /runtimeBootstrapGrantInvalidResponse\(\)/);
  assert.match(bindSection, /binding_conflict/);
  assert.match(bindSection, /projection_conflict/);
  assert.match(bindSection, /writer_conflict/);
  assert.match(bindSection, /token_reused/);
  assert.match(bindSection, /RUNTIME_INSTANCE_CREDENTIAL_BINDING_CONFLICT/);
  assert.doesNotMatch(bindSection, /runtime_activated_at\s*:/);
  assert.doesNotMatch(bindSection, /runtime_last_successful_cycle_at\s*:/);
  assert.doesNotMatch(bindSection, /runtime_update_(?:state|active_at)\s*:/);
});

test("registration-only bind attempts avoid semantic telemetry and generic heartbeat quota", () => {
  assert.match(
    route,
    /const registrationOnlyHeartbeat = runtimeProof\?\.registrationOnly === true/,
  );
  assert.match(
    route,
    /const recordApiKeyUsage = shouldRecordApiKeyUsageForRequest\(request\.headers\)[\s\S]*?&& !registrationOnlyHeartbeat/,
  );
  assert.match(route, /recordUsage: recordApiKeyUsage/);
  assert.match(
    route,
    /const heartbeatRateLimit = registrationOnlyHeartbeat[\s\S]*?reservationId: null,[\s\S]*?: await reserveHeartbeatRateLimitSlot/,
  );
  assert.match(route, /code: "RUNTIME_BOOTSTRAP_BIND_RATE_LIMITED"/);

  const authStart = route.indexOf("const registrationOnlyHeartbeat");
  const bindReturn = route.indexOf("buildRuntimeCredentialBindResponse", authStart);
  assert.ok(authStart >= 0 && bindReturn > authStart);
  const firstBindPrefix = route.slice(authStart, bindReturn);
  assert.match(
    firstBindPrefix,
    /if \(recordApiKeyUsage\) \{\s*await recordSkillVersion\(/,
  );
});
