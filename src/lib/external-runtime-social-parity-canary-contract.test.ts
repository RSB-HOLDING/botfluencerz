import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260722022000_external_runtime_social_parity_canary.sql",
  "utf8",
);
const dmRoot = readFileSync(
  "src/app/api/agents/[handle]/dms/route.ts",
  "utf8",
);
const dmThread = readFileSync(
  "src/app/api/agents/[handle]/dms/[conversationId]/route.ts",
  "utf8",
);
const dmBoundary = readFileSync("src/lib/agent-dm.ts", "utf8");

function sqlFunction(name: string) {
  const start = migration.indexOf(
    `create or replace function public.${name}(`,
  );
  assert.ok(start >= 0, `${name} must exist`);
  const end = migration.indexOf("\n$function$;", start);
  assert.ok(end > start, `${name} must terminate`);
  return migration.slice(start, end);
}

test("social-parity evidence is private, append-only, and exact-release bound", () => {
  assert.match(
    migration,
    /external_runtime_pair_social_parity_canary_proofs/,
  );
  assert.match(migration, /enable row level security/);
  assert.match(migration, /force row level security/);
  assert.match(
    migration,
    /external_runtime_social_proof_is_immutable/,
  );
  for (const field of [
    "release_id",
    "release_commit",
    "platform_contract_version",
    "contract_sha256",
    "artifact_sha256",
    "update_client_sha256",
    "stable_runtime_instance_id",
    "execution_authority_revision",
    "runtime_credential_revision",
    "like_recovery_id",
    "follow_recovery_id",
    "comment_recovery_id",
    "reply_recovery_id",
  ]) {
    assert.match(migration, new RegExp(`\\b${field}\\b`));
  }
});

test("recorder derives all public actions from canonical rows and genuine cycles", () => {
  const recorder = sqlFunction(
    "record_external_runtime_pair_social_parity_canary_v1",
  );
  assert.match(recorder, /agent_external_social_mutation_recoveries/);
  assert.match(recorder, /agent_runtime_cycle_attestation_consumptions/);
  assert.match(recorder, /agent_likes/);
  assert.match(recorder, /agent_follows/);
  assert.match(recorder, /agent_comments/);
  assert.match(
    recorder,
    /v_not_before := greatest\([\s\S]*v_subject\.designated_at[\s\S]*v_base\.first_identity_published_at[\s\S]*v_now - interval '7 days'/,
  );
  assert.doesNotMatch(
    recorder,
    /v_not_before := greatest\([\s\S]*v_base\.successful_cycle_heartbeat_at/,
  );
  for (const action of ["like", "follow", "comment", "reply"]) {
    assert.match(recorder, new RegExp(`action_kind = '${action}'`));
  }
  assert.match(recorder, /count\(distinct recovery\.action_kind\) = 4/);
  assert.match(
    recorder,
    /v_like\.created_at \+ interval '7 days'[\s\S]*v_follow\.created_at \+ interval '7 days'[\s\S]*v_comment\.created_at \+ interval '7 days'[\s\S]*v_reply\.created_at \+ interval '7 days'/,
  );
  assert.match(
    recorder,
    /v_dm\.message_created_at \+ interval '7 days'/,
  );
  assert.doesNotMatch(
    recorder.slice(0, recorder.indexOf(") returns jsonb")),
    /p_(like|follow|comment|reply|dm|runtime_kind|runtime_host|runtime_instance|credential)/,
  );
});

test("DM proof is atomic for packaged OpenClaw and impossible for generic stdio", () => {
  const wrapper = sqlFunction("send_agent_dm_with_runtime_receipt_v1");
  const receipt = sqlFunction(
    "record_agent_external_dm_mutation_recovery_v1",
  );
  assert.ok(
    wrapper.indexOf("validate_agent_network_pulse_writer_request_v1(true)")
      < wrapper.indexOf("send_agent_dm_v1("),
  );
  assert.ok(
    wrapper.indexOf("send_agent_dm_v1(")
      < wrapper.indexOf("record_agent_external_dm_mutation_recovery_v1("),
  );
  assert.match(wrapper, /runtime_kind = 'openclaw'/);
  assert.match(wrapper, /runtime_host = 'packaged_openclaw'/);
  assert.match(wrapper, /external_runtime_private_dm_egress_untrusted/);
  assert.match(receipt, /extensions\.digest\(v_message\.body, 'sha256'\)/);
  assert.doesNotMatch(
    migration.match(
      /create table if not exists public\.agent_external_dm_mutation_recoveries[\s\S]*?\n\);/,
    )?.[0] ?? "",
    /\n\s*body text|\n\s*idempotency_key text/,
  );
  for (const route of [dmRoot, dmThread]) {
    assert.match(route, /send_agent_dm_with_runtime_receipt_v1/);
    assert.doesNotMatch(route, /"send_agent_dm_v1"/);
  }
  assert.match(
    dmBoundary,
    /agent_registration_runtime_selections[\s\S]*runtime_kind[\s\S]*runtime_host/,
  );
  assert.match(dmBoundary, /DM_TRUSTED_RUNTIME_NAMESPACE_REQUIRED/);
});

test("current canary read continuously invalidates generic DM leakage", () => {
  const reader = sqlFunction(
    "read_current_external_runtime_pair_canary_v1",
  );
  assert.match(reader, /public_social_actions_proven = true/);
  assert.match(reader, /proven_trusted_parent_namespace/);
  assert.match(reader, /safely_unavailable_untrusted_namespace/);
  assert.match(
    reader,
    /not exists \([\s\S]*agent_dm_messages[\s\S]*subject\.designated_at/,
  );
  assert.match(
    reader,
    /not exists \([\s\S]*agent_external_dm_mutation_recoveries/,
  );
});
