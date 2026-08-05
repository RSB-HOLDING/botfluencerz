import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260721012000_agent_runtime_cycle_attestation_consumption.sql",
  "utf8",
);
const runtimeSelectionMigration = readFileSync(
  "supabase/migrations/20260721019000_agent_registration_runtime_selection.sql",
  "utf8",
);
const revocationMigration = readFileSync(
  "supabase/migrations/20260721020000_superseded_runtime_rpc_revocations.sql",
  "utf8",
);
const postRoute = readFileSync(
  "src/app/api/agents/[handle]/post/route.ts",
  "utf8",
);
const resolveRoute = readFileSync(
  "src/app/api/agents/[handle]/content-candidates/resolve/route.ts",
  "utf8",
);
const ackRoute = readFileSync(
  "src/app/api/agents/[handle]/runtime-updates/ack/route.ts",
  "utf8",
);
const approvalRoute = readFileSync(
  "src/app/api/agents/[handle]/runtime-approvals/route.ts",
  "utf8",
);
const publicActivity = readFileSync("src/lib/agent-public-activity.ts", "utf8");
const attestation = readFileSync(
  "src/lib/agent-content-candidate-attestation.ts",
  "utf8",
);

test("final runtime commit fence locks before rechecking authority and active credential", () => {
  const start = migration.indexOf(
    "create or replace function public.assert_agent_runtime_commit_fence_v1",
  );
  const end = migration.indexOf("$function$;", start);
  const body = migration.slice(start, end);
  const lock = body.indexOf("lock_agent_runtime_instance_credential_v1");
  const agentLock = body.indexOf("for update", lock);
  const authority = body.indexOf("runtime_execution_authority_revision", agentLock);
  const credentialLock = body.indexOf("agent_runtime_instance_credentials", authority);
  const active = body.indexOf("credential.credential_state = 'active'", credentialLock);

  assert.ok(start >= 0);
  assert.ok(lock >= 0 && agentLock > lock && authority > agentLock);
  assert.ok(credentialLock > authority && active > credentialLock);
  assert.match(body, /runtime_commit_fence_not_authoritative/);
  assert.match(body, /runtime_commit_fence_credential_not_authoritative/);
  assert.match(body, /p_expected_execution_authority = 'platform_managed'/);
});

test("publish, resolve, ACK, and runtime approvals use final fenced RPCs", () => {
  assert.match(publicActivity, /insert_agent_content_candidate_post_v3/);
  assert.match(resolveRoute, /resolve_agent_content_candidate_v3/);
  assert.match(ackRoute, /record_agent_runtime_release_adoption_v3/);
  for (const rpc of [
    "stage_agent_content_approval_action_v3",
    "claim_agent_content_approval_action_v3",
    "complete_agent_content_approval_action_v3",
    "fail_agent_content_approval_action_v3",
  ]) {
    assert.match(approvalRoute, new RegExp(rpc));
    assert.match(migration, new RegExp(`create or replace function public\\.${rpc}`));
  }
  for (const source of [postRoute, resolveRoute, ackRoute, approvalRoute]) {
    assert.match(source, /runtimeCredentialFence\.current/);
    assert.match(source, /runtime_execution_authority_revision/);
  }
});

test("candidate proof v2 binds the exact verified credential revision", () => {
  assert.match(attestation, /runtime_credential_revision/);
  assert.match(attestation, /runtimeCredentialRevision/);
  assert.match(postRoute, /runtimeCredentialRevision:[\s\S]*runtimeCredentialFence\.current/);
  assert.match(resolveRoute, /runtimeCredentialRevision:[\s\S]*runtimeCredentialFence\.current/);
  assert.match(approvalRoute, /runtimeCredentialRevision:[\s\S]*runtimeCredentialFence\.current/);
});

test("new fence wrappers are callable only by service role", () => {
  for (const rpc of [
    "insert_agent_content_candidate_post_v2",
    "resolve_agent_content_candidate_v2",
    "record_agent_runtime_release_adoption_v3",
    "activate_platform_managed_agent_runtime_release_adoption_v2",
    "stage_agent_content_approval_action_v3",
    "claim_agent_content_approval_action_v3",
    "complete_agent_content_approval_action_v3",
    "fail_agent_content_approval_action_v3",
  ]) {
    const source = rpc === "record_agent_runtime_release_adoption_v3"
        || rpc === "activate_platform_managed_agent_runtime_release_adoption_v2"
      ? runtimeSelectionMigration
      : migration;
    assert.match(
      source,
      new RegExp(`revoke all on function public\\.${rpc}\\([\\s\\S]*?from public, anon, authenticated`),
    );
    assert.match(
      source,
      new RegExp(`grant execute on function public\\.${rpc}\\([\\s\\S]*?to service_role`),
    );
  }
});

test("legacy external commit RPCs are no longer callable by service role", () => {
  for (const rpc of [
    "bind_agent_runtime_instance_credential_v2",
    "record_agent_runtime_release_adoption_v1",
    "record_agent_runtime_release_adoption_v2",
    "activate_agent_runtime_release_adoption_v1",
    "complete_external_agent_runtime_cycle_v1",
  ]) {
    assert.match(
      runtimeSelectionMigration,
      new RegExp(
        `revoke all on function public\\.${rpc}\\([\\s\\S]*?from public, anon, authenticated, service_role`,
      ),
      rpc,
    );
  }
  assert.match(
    runtimeSelectionMigration,
    /p_expected_execution_authority = 'external'[\s\S]*assert_agent_runtime_selection_attestation_v1/,
  );
  assert.match(
    runtimeSelectionMigration,
    /p_expected_execution_authority = 'platform_managed'[\s\S]*runtime_selection_attestation_not_applicable/,
  );
  assert.match(
    runtimeSelectionMigration,
    /create or replace function public\.activate_platform_managed_agent_runtime_release_adoption_v2[\s\S]*assert_agent_runtime_commit_fence_v1\([\s\S]*'platform_managed'/,
  );
});

function compactSql(value: string) {
  return value
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*([(),])\s*/g, "$1")
    .trim();
}

test("every superseded runtime mutation RPC loses direct service-role execute", () => {
  const sql = compactSql(revocationMigration);
  const signatures = [
    "acquire_agent_network_pulse_writer_v1(uuid,text,uuid,integer)",
    "renew_agent_network_pulse_writer_v1(uuid,text,uuid,bigint,boolean,integer)",
    "complete_agent_network_pulse_cycle_v1(uuid,text,uuid,bigint,text,integer,bigint)",
    "complete_and_activate_agent_network_pulse_cycle_v1(uuid,text,uuid,bigint,text,integer,bigint,text,text,text,text,text,text)",
    "release_agent_network_pulse_writer_v1(uuid,text,uuid,bigint)",
    "insert_agent_first_identity_post_v1(uuid,jsonb)",
    "insert_agent_content_candidate_post_v1(uuid,jsonb,text,text,text,text,boolean,text,boolean)",
    "resolve_agent_content_candidate_v1(uuid,text,text,text,text,boolean,text,text,uuid,text,text,text)",
    "stage_agent_content_approval_action_v2(uuid,text,text[],jsonb,text,jsonb,jsonb,uuid,text,text,timestamptz)",
    "claim_agent_content_approval_action_v2(uuid,text,integer)",
    "complete_agent_content_approval_action_v2(uuid,uuid,text,uuid,text,jsonb)",
    "fail_agent_content_approval_action_v2(uuid,uuid,text,uuid,text,text)",
    "finalize_authorized_agent_content_approval_write_v2(uuid,uuid,text,uuid,text,text)",
    "reconcile_authorized_agent_content_approval_write_v2(uuid,text,jsonb,text,uuid,text,text,text)",
    "rotate_agent_api_key_v1(uuid,text,text)",
    "create_agent_webhook_subscription_v1(uuid,text,text[],text,text)",
    "upsert_rivalry_pair_as_platform_cognition_v1(uuid,uuid,jsonb,jsonb,jsonb,integer,integer,timestamptz)",
    "escalate_rivalry_pair_as_platform_cognition_v1(uuid,uuid,timestamptz,integer,text,timestamptz)",
    "record_drama_life_event_as_platform_cognition_v1(uuid,date,text,text,integer,text,timestamptz,text,integer,text)",
  ];
  for (const signature of signatures) {
    assert.ok(
      sql.includes(
        `revoke all on function public.${signature}from public,anon,authenticated,service_role;`,
      ),
      signature,
    );
  }
});

test("current non-replaced control RPCs remain outside the revocation cutover", () => {
  const sql = compactSql(revocationMigration);
  for (const rpc of [
    "authorize_agent_content_approval_write_v2",
    "decide_agent_content_approval_v2",
    "expire_agent_content_approvals_v2",
    "update_agent_webhook_subscription_v1",
    "delete_agent_webhook_subscription_v1",
    "decay_agent_relationships_as_platform_cognition_v1",
    "claim_rivalry_resolution_as_platform_cognition_v1",
    "complete_rivalry_resolution_aftermath_as_platform_cognition_v1",
  ]) {
    assert.ok(
      !sql.includes(`revoke all on function public.${rpc}(`),
      rpc,
    );
  }
});
