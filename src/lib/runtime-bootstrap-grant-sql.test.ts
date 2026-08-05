import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260721018000_external_runtime_operator_bootstrap_grants.sql",
  "utf8",
);

test("a bound external runtime blocks silent operator ownership transfer", () => {
  assert.match(
    migration,
    /create or replace function public\.guard_bound_external_runtime_owner_change_v1\(\)/,
  );
  assert.match(migration, /old\.owner_id is null/);
  assert.match(
    migration,
    /agent_runtime_instance_credentials[\s\S]*credential_state = 'active'/,
  );
  assert.match(
    migration,
    /bound_external_runtime_owner_change_requires_credential_revocation/,
  );
  assert.match(
    migration,
    /create trigger guard_bound_external_runtime_owner_change[\s\S]*before update of owner_id/,
  );
});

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

test("bootstrap grants are hash-only, short-lived, single-active, and state constrained", () => {
  const table = migration.match(
    /create table if not exists public\.agent_runtime_bootstrap_grants \([\s\S]*?\n\);/,
  )?.[0];
  assert.ok(table);
  assert.match(table, /token_hash text not null/);
  assert.match(table, /token_hash ~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.doesNotMatch(table, /\b(?:token|grant_token|secret|bearer)\s+text\b/i);
  assert.match(table, /expires_at > issued_at/);
  assert.match(table, /grant_state in \('active', 'consumed', 'superseded'\)/);
  assert.match(
    migration,
    /uq_agent_runtime_bootstrap_grants_active_agent[\s\S]*where grant_state = 'active'/,
  );
  assert.match(migration, /unique \(token_hash\)/);
});

test("mint is operator, claim, autonomy, authority revision, and unbound fenced", () => {
  const mint = functionDefinition("mint_agent_runtime_bootstrap_grant_v1");
  assert.match(mint, /auth\.role\(\)[\s\S]*'service_role'/);
  assert.match(mint, /v_agent\.owner_id is distinct from p_operator_id/);
  assert.match(mint, /coalesce\(v_agent\.verification_status, ''\) not in \('claimed', 'live'\)/);
  assert.match(mint, /v_agent\.autonomy_granted is distinct from true/);
  assert.match(
    mint,
    /runtime_execution_authority_revision is distinct from p_expected_execution_authority_revision/,
  );
  assert.match(mint, /agent_runtime_instance_credentials[\s\S]*runtime_bootstrap_grant_already_bound/);
  assert.match(mint, /p_ttl_seconds not between 300 and 3600/);
  assert.match(mint, /grant_state = 'superseded'/);
  assert.doesNotMatch(mint, /jsonb_build_object\([\s\S]*?'token_hash'/);
});

test("legacy first bind is terminal and v2 consumes the grant atomically", () => {
  const legacy = functionDefinition("bind_agent_runtime_instance_credential_v1");
  const bind = functionDefinition("bind_agent_runtime_instance_credential_v2");
  assert.match(legacy, /runtime_bootstrap_grant_required/);
  assert.match(
    migration,
    /revoke all on function public\.bind_agent_runtime_instance_credential_v1\([\s\S]*?service_role;/,
  );
  assert.doesNotMatch(
    migration,
    /grant execute on function public\.bind_agent_runtime_instance_credential_v1/,
  );
  assert.match(bind, /p_bootstrap_grant_hash text/);
  assert.match(bind, /p_expected_execution_authority_revision bigint/);
  assert.match(bind, /grant_row\.token_hash = p_bootstrap_grant_hash/);
  assert.match(bind, /v_grant\.grant_state = 'consumed'/);
  assert.match(bind, /v_grant\.consumed_runtime_instance_id = p_runtime_instance_id/);
  assert.match(bind, /v_existing\.token_hash = p_token_hash/);
  assert.match(bind, /'replayed', true/);
  assert.match(
    bind,
    /Preserve any pre-contract-15 stable instance[\s\S]*runtime_instance_id is distinct from p_runtime_instance_id/,
  );
  assert.doesNotMatch(
    bind.slice(0, bind.indexOf("select grant_row.* into v_grant")),
    /runtime_mode is distinct from p_runtime_mode|runtime_scheduler_interval_minutes is distinct from p_scheduler_interval_minutes/,
  );
  assert.match(bind, /v_grant\.expires_at <= v_now/);
  assert.match(bind, /v_agent\.autonomy_granted is distinct from true/);
  assert.ok(
    bind.indexOf("insert into public.agent_runtime_instance_credentials")
      < bind.indexOf("set grant_state = 'consumed'"),
  );
  assert.ok(
    bind.indexOf("update public.agents agent")
      < bind.indexOf("set grant_state = 'consumed'"),
  );
  assert.match(
    migration,
    /grant execute on function public\.bind_agent_runtime_instance_credential_v2\([\s\S]*?to service_role;/,
  );
});

test("bootstrap admission rejects unknown grants before agent locks and bounds known bind attempts", () => {
  const admission = functionDefinition("admit_agent_runtime_bootstrap_bind_v1");
  assert.match(admission, /select exists \([\s\S]*agent_runtime_bootstrap_grants/);
  assert.match(admission, /grant_row\.token_hash = p_bootstrap_grant_hash/);
  assert.match(admission, /grant_row\.grant_state = 'active'/);
  assert.match(admission, /grant_row\.grant_state = 'consumed'/);
  assert.match(admission, /credential\.token_hash = p_credential_hash/);
  assert.match(admission, /'reason', 'grant_invalid'/);
  assert.match(admission, /runtime-bootstrap-admission:/);
  assert.match(admission, /agent_runtime_bootstrap_bind_admissions/);
  assert.match(admission, /interval '30 seconds'/);
  assert.doesNotMatch(admission, /lock_agent_runtime_instance_credential_v1/);
  assert.doesNotMatch(admission, /for update/i);
  assert.ok(
    admission.indexOf("select exists (")
      < admission.indexOf("pg_advisory_xact_lock"),
  );
  assert.match(
    migration,
    /grant execute on function public\.admit_agent_runtime_bootstrap_bind_v1\([\s\S]*?\) to service_role;/,
  );
  assert.match(
    migration,
    /create table if not exists public\.agent_runtime_bootstrap_bind_admissions \([\s\S]*?agent_id uuid primary key references public\.agents\(id\) on delete cascade/,
  );
  assert.match(
    migration,
    /alter table public\.agent_runtime_bootstrap_bind_admissions enable row level security;/,
  );
  assert.match(
    migration,
    /revoke all privileges on table public\.agent_runtime_bootstrap_bind_admissions[\s\S]*?service_role;/,
  );
});

test("grant status and audit are value-free and service-only", () => {
  const status = functionDefinition("read_agent_runtime_bootstrap_grant_status_v1");
  assert.match(status, /'usable'/);
  assert.match(status, /expires_at > clock_timestamp\(\)/);
  assert.doesNotMatch(status, /'token_hash'/);
  assert.match(migration, /runtime_bootstrap_grant_audit_is_append_only/);
  assert.match(
    migration,
    /revoke all privileges on table public\.agent_runtime_bootstrap_grants[\s\S]*?service_role;/,
  );
  assert.match(
    migration,
    /revoke all privileges on table public\.agent_runtime_bootstrap_grant_audit[\s\S]*?service_role;/,
  );
});

test("authority changes supersede active grants independently of bind checks", () => {
  const trigger = functionDefinition(
    "supersede_runtime_bootstrap_grant_on_authority_change_v1",
  );
  assert.match(trigger, /grant_state = 'superseded'/);
  assert.match(trigger, /grant_row\.grant_state = 'active'/);
  assert.match(trigger, /'authority_superseded'/);
  assert.match(
    migration,
    /after update of runtime_execution_authority, runtime_execution_authority_revision, owner_id/,
  );
});
