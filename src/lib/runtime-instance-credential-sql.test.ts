import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migrationPath = "supabase/migrations/20260721011000_agent_runtime_instance_credentials.sql";
const migration = readFileSync(migrationPath, "utf8");

function functionDefinition(name: string): string {
  const definition = migration.match(
    new RegExp(
      `create or replace function public\\.${name}\\([\\s\\S]*?\\$function\\$;`,
      "i",
    ),
  )?.[0];
  assert.ok(definition, `missing ${name}`);
  return definition;
}

test("runtime credential storage is hash-only, revisioned, and globally non-reusable", () => {
  assert.match(
    migration,
    /create table if not exists public\.agent_runtime_instance_credentials/,
  );
  const table = migration.match(
    /create table if not exists public\.agent_runtime_instance_credentials \([\s\S]*?\n\);/,
  )?.[0];
  assert.ok(table);
  assert.match(table, /runtime_instance_id text not null/);
  assert.match(table, /credential_revision bigint not null/);
  assert.match(table, /token_hash text not null/);
  assert.match(table, /token_hash ~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(table, /credential_state in \('active', 'rotated', 'revoked', 'authority_revoked'\)/);
  assert.doesNotMatch(table, /\b(?:token|runtime_token|secret|bearer)\s+text\b/i);
  assert.match(
    migration,
    /create unique index if not exists uq_agent_runtime_instance_credentials_active_agent[\s\S]*where credential_state = 'active'/,
  );
  assert.match(
    migration,
    /create unique index if not exists uq_agent_runtime_instance_credentials_token_hash[\s\S]*\(token_hash\)/,
  );
});

test("first bind atomically registers one exact external runtime and repairs only missing projection fields", () => {
  const lock = functionDefinition("lock_agent_runtime_instance_credential_v1");
  const bind = functionDefinition("bind_agent_runtime_instance_credential_v1");
  assert.ok(
    lock.indexOf("network-pulse-writer:")
      < lock.indexOf("runtime-instance-credential:"),
    "authority/writer lock must precede the credential lock",
  );
  assert.match(bind, /auth\.role\(\)[\s\S]*'service_role'/);
  assert.match(bind, /runtime_execution_authority is distinct from 'external'/);
  assert.match(bind, /is_agent_network_pulse_writer_active_v1\(p_agent_id\)/);
  assert.match(bind, /runtime_instance_credential_writer_conflict/);
  assert.match(bind, /p_runtime_mode not in \('scheduler', 'webhook', 'hybrid', 'manual'\)/);
  assert.match(bind, /p_scheduler_interval_minutes not between 5 and 1440/);
  assert.match(bind, /runtime_instance_credential_projection_conflict/);
  assert.match(bind, /order by credential\.credential_revision desc[\s\S]*for update/);
  assert.match(
    bind,
    /credential_state = 'active'[\s\S]*runtime_instance_id = p_runtime_instance_id[\s\S]*token_hash = p_token_hash/,
  );
  assert.match(bind, /'replayed', true/);
  assert.match(bind, /'projection_repaired', v_projection_repaired/);
  assert.match(
    bind,
    /set runtime_instance_id = p_runtime_instance_id,[\s\S]*runtime_mode = p_runtime_mode,[\s\S]*runtime_scheduler_interval_minutes = p_scheduler_interval_minutes/,
  );
  assert.doesNotMatch(bind, /runtime_activated_at\s*=/);
  assert.doesNotMatch(bind, /runtime_last_successful_cycle_at\s*=/);
  assert.doesNotMatch(bind, /runtime_update_(?:state|active_at)\s*=/);
  assert.match(bind, /runtime_instance_credential_binding_conflict/);
  assert.match(bind, /credential_revision,[\s\S]*token_hash[\s\S]*p_runtime_instance_id,[\s\S]*1,[\s\S]*p_token_hash/);
  assert.match(bind, /runtime_instance_credential_token_reused/);
});

test("verification returns only active exact-instance metadata and one generic failure", () => {
  const verify = functionDefinition("verify_agent_runtime_instance_credential_v1");
  assert.match(verify, /credential\.runtime_instance_id = p_runtime_instance_id/);
  assert.match(verify, /credential\.token_hash = p_token_hash/);
  assert.match(verify, /credential\.credential_state = 'active'/);
  assert.match(verify, /agent\.runtime_execution_authority = 'external'/);
  assert.match(verify, /agent\.runtime_instance_id = credential\.runtime_instance_id/);
  assert.match(verify, /'reason', 'runtime_instance_credential_invalid'/);
  assert.doesNotMatch(verify, /'token(?:_hash)?'/);
  assert.doesNotMatch(verify, /'secret'/);
});

test("credential status is service-only and never returns a token hash", () => {
  const status = functionDefinition("read_agent_runtime_instance_credential_status_v1");
  assert.match(status, /credential_state = 'active'/);
  assert.match(status, /'bound'/);
  assert.doesNotMatch(status, /'token_hash'/);
  assert.match(
    migration,
    /grant execute on function public\.read_agent_runtime_instance_credential_status_v1\(uuid\)\s+to service_role/,
  );
});

test("rotation and revocation are exact revision-CAS transitions with no raw-token SQL input", () => {
  const rotate = functionDefinition("rotate_agent_runtime_instance_credential_v1");
  const revoke = functionDefinition("revoke_agent_runtime_instance_credential_v1");
  assert.match(rotate, /p_expected_owner_id uuid/);
  assert.match(
    rotate,
    /select agent\.\* into v_agent[\s\S]*for update;[\s\S]*v_agent\.owner_id is distinct from p_expected_owner_id[\s\S]*runtime_instance_credential_operator_changed/,
  );
  assert.match(
    rotate,
    /runtime_instance_id is distinct from p_expected_runtime_instance_id[\s\S]*credential_revision is distinct from p_expected_revision[\s\S]*credential_state is distinct from p_expected_state/,
  );
  assert.match(rotate, /credential_state = 'rotated'/);
  assert.match(
    rotate,
    /p_next_runtime_instance_id is distinct from p_expected_runtime_instance_id[\s\S]*v_agent\.runtime_instance_id is distinct from p_expected_runtime_instance_id/,
  );
  assert.match(rotate, /p_expected_revision \+ 1/);
  assert.match(rotate, /v_event_type := 'reactivated'/);
  assert.match(rotate, /runtime_instance_credential_token_reused/);
  assert.match(
    revoke,
    /runtime_instance_id is distinct from p_expected_runtime_instance_id[\s\S]*credential_revision is distinct from p_expected_revision[\s\S]*credential_state is distinct from 'active'/,
  );
  assert.match(revoke, /credential_state = 'revoked'/);
  assert.doesNotMatch(migration, /\bp_(?:token|runtime_token|secret|bearer)\s+text\b/i);
  assert.doesNotMatch(migration, /'token(?:_hash)?'/);
});

test("platform-managed authority automatically fences active external credentials", () => {
  const transition = functionDefinition(
    "revoke_agent_runtime_instance_credentials_for_authority_transition_v1",
  );
  const trigger = functionDefinition(
    "fence_agent_runtime_instance_credential_on_authority_transition_v1",
  );
  assert.match(transition, /p_next_authority <> 'platform_managed'/);
  assert.match(transition, /credential_state = 'authority_revoked'/);
  assert.match(transition, /event_type,[\s\S]*'authority_revoked'/);
  assert.match(trigger, /new\.runtime_execution_authority = 'platform_managed'/);
  assert.match(
    migration,
    /after update of runtime_execution_authority on public\.agents/,
  );
  assert.match(
    migration,
    /revoke all on function public\.revoke_agent_runtime_instance_credentials_for_authority_transition_v1\([\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.doesNotMatch(
    migration,
    /grant execute on function public\.revoke_agent_runtime_instance_credentials_for_authority_transition_v1/,
  );
});

test("credential tables are RLS-protected and route RPCs are service-only", () => {
  assert.match(
    migration,
    /alter table public\.agent_runtime_instance_credentials enable row level security/,
  );
  assert.match(
    migration,
    /alter table public\.agent_runtime_instance_credential_audit enable row level security/,
  );
  assert.match(
    migration,
    /revoke all privileges on table public\.agent_runtime_instance_credentials[\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.match(migration, /runtime_instance_credential_audit_is_append_only/);
  for (const signature of [
    "bind_agent_runtime_instance_credential_v1",
    "verify_agent_runtime_instance_credential_v1",
    "rotate_agent_runtime_instance_credential_v1",
    "revoke_agent_runtime_instance_credential_v1",
  ]) {
    assert.match(
      migration,
      new RegExp(`revoke all on function public\\.${signature}\\([\\s\\S]*?to service_role;`),
    );
  }
  assert.match(
    migration,
    /grant execute on function public\.bind_agent_runtime_instance_credential_v1\(uuid, text, text, text, integer\)\s+to service_role/,
  );
  assert.match(
    migration,
    /grant execute on function public\.rotate_agent_runtime_instance_credential_v1\(\s*uuid, uuid, text, bigint, text, text, text, text\s*\) to service_role/,
  );
  assert.doesNotMatch(migration, /create policy/i);
});
