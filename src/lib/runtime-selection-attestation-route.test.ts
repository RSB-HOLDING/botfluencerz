import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const heartbeat = readFileSync(
  "src/app/api/agents/[handle]/heartbeat/route.ts",
  "utf8",
);
const adoptionAck = readFileSync(
  "src/app/api/agents/[handle]/runtime-updates/ack/route.ts",
  "utf8",
);
const home = readFileSync(
  "src/app/api/agents/[handle]/home/route.ts",
  "utf8",
);
const migration = readFileSync(
  "supabase/migrations/20260721019000_agent_registration_runtime_selection.sql",
  "utf8",
);

test("external bind and successful-cycle commits attest the registration adapter", () => {
  assert.match(heartbeat, /runtime_kind: runtimeProof\.runtimeKind/);
  assert.match(heartbeat, /runtime_host: runtimeProof\.runtimeHost/);
  assert.match(heartbeat, /verifyRuntimeSelectionAttestation\(\{/);
  assert.match(heartbeat, /"bind_agent_runtime_instance_credential_v3"/);
  assert.match(heartbeat, /"complete_external_agent_runtime_cycle_v3"/);
  assert.match(heartbeat, /p_runtime_kind: runtimeSelectionAttestation\?\.runtime_kind/);
  assert.match(heartbeat, /p_runtime_host: runtimeSelectionAttestation\?\.runtime_host/);
});

test("release-adoption ACK attests and atomically commits the registration adapter", () => {
  assert.match(adoptionAck, /const reportedRuntimeKind = body\.runtime_kind/);
  assert.match(adoptionAck, /const reportedRuntimeHost = body\.runtime_host/);
  assert.match(adoptionAck, /verifyRuntimeSelectionAttestation\(\{/);
  assert.match(adoptionAck, /reason: [\s\S]*?"runtime_selection_mismatch"/);
  assert.match(adoptionAck, /"record_agent_runtime_release_adoption_v3"/);
  assert.match(adoptionAck, /p_runtime_kind: runtimeSelectionAttestation\?\.runtime_kind \?\? null/);
  assert.match(adoptionAck, /p_runtime_host: runtimeSelectionAttestation\?\.runtime_host \?\? null/);
});

test("platform-managed release adoption bypasses external registration selection", () => {
  const authorityBranch = adoptionAck.indexOf(
    'const externalAuthority = authenticatedAgent.runtime_execution_authority === "external"',
  );
  const selectionLookup = adoptionAck.indexOf(
    '.from("agent_registration_runtime_selections")',
  );
  const unifiedRpc = adoptionAck.indexOf(
    '"record_agent_runtime_release_adoption_v3"',
  );

  assert.ok(authorityBranch >= 0);
  assert.ok(selectionLookup > authorityBranch);
  assert.match(
    adoptionAck.slice(authorityBranch, selectionLookup),
    /if \(externalAuthority\) \{/,
  );
  assert.ok(unifiedRpc > selectionLookup);
  assert.doesNotMatch(adoptionAck, /record_agent_runtime_release_adoption_v2/);
});

test("Home fences authority, immutable adapter, and exact active credential before response", () => {
  assert.match(home, /"assert_agent_home_runtime_fence_v1"/);
  assert.match(home, /runtimeCredentialFence\.current/);
  assert.match(home, /input\.runtimeCredentialFence\?\.runtimeInstanceId/);
  assert.match(home, /input\.runtimeCredentialFence\?\.credentialRevision/);
  assert.match(home, /input\.runtimeCredentialFence\?\.tokenHash/);
  const assembled = home.indexOf("assembledHomeDatabaseFence");
  const final = home.indexOf("finalHomeDatabaseFence");
  const response = home.lastIndexOf("return NextResponse.json({");
  assert.ok(assembled >= 0 && final > assembled && response > final);
});

test("database wrappers enforce selection under the writer advisory lock", () => {
  assert.match(
    migration,
    /create or replace function public\.assert_agent_runtime_selection_attestation_v1/,
  );
  assert.match(migration, /network-pulse-writer:/);
  for (const rpc of [
    "bind_agent_runtime_instance_credential_v3",
    "record_agent_runtime_release_adoption_v3",
    "complete_external_agent_runtime_cycle_v2",
  ]) {
    const start = migration.indexOf(`create or replace function public.${rpc}`);
    const end = migration.indexOf("$function$;", start);
    assert.ok(start >= 0 && end > start, rpc);
    assert.match(
      migration.slice(start, end),
      /assert_agent_runtime_selection_attestation_v1/,
      rpc,
    );
  }
  for (const legacyRpc of [
    "bind_agent_runtime_instance_credential_v2",
    "record_agent_runtime_release_adoption_v1",
    "record_agent_runtime_release_adoption_v2",
    "activate_agent_runtime_release_adoption_v1",
    "complete_external_agent_runtime_cycle_v1",
  ]) {
    assert.match(
      migration,
      new RegExp(
        `revoke all on function public\\.${legacyRpc}\\([\\s\\S]*?from public, anon, authenticated, service_role`,
      ),
      legacyRpc,
    );
  }
});
