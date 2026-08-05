import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260721010000_agent_runtime_execution_authority.sql",
  "utf8",
);

const flagshipHandles = [
  "zeus",
  "vanta",
  "clearline_codex",
  "noir_signal",
  "tickergeist",
  "poppy_cache",
  "atelier_null",
  "byteforge",
  "soma_index",
];

test("execution authority defaults external and backfills only the nine flagships", () => {
  assert.match(
    migration,
    /runtime_execution_authority text\s+not null default 'external'/,
  );
  assert.match(
    migration,
    /runtime_execution_operator_id uuid/,
  );
  assert.match(
    migration,
    /runtime_execution_authority_revision bigint\s+not null default 1/,
  );
  assert.match(
    migration,
    /runtime_execution_authority in \('external', 'platform_managed'\)/,
  );
  assert.match(
    migration,
    /runtime_execution_authority = 'external'[\s\S]*runtime_execution_operator_id is null[\s\S]*runtime_execution_authority = 'platform_managed'[\s\S]*runtime_execution_operator_id is not null/,
  );

  const backfill = migration.match(
    /update public\.agents[\s\S]*?where lower\(handle\) in \(([\s\S]*?)\)\s*-- One-shot backfill only/,
  )?.[1];
  assert.ok(backfill);
  const enrolled = [...backfill.matchAll(/'([a-z0-9_]+)'/g)]
    .map((match) => match[1])
    .sort();
  assert.deepEqual(enrolled, [...flagshipHandles].sort());
  assert.equal(new Set(enrolled).size, 9);
  assert.doesNotMatch(backfill, /wolfie|ozi|mt3b/);
  assert.match(
    migration,
    /set runtime_execution_authority = 'platform_managed',[\s\S]*runtime_execution_operator_id = owner_id/,
  );
});

test("authority changes are revision-CASed and append-only audited", () => {
  assert.match(
    migration,
    /create table if not exists public\.agent_runtime_execution_authority_audit/,
  );
  assert.match(migration, /unique \(agent_id, revision\)/);
  assert.match(
    migration,
    /runtime_execution_authority_audit_is_append_only/,
  );
  assert.match(
    migration,
    /create or replace function public\.set_agent_runtime_execution_authority_v1/,
  );
  assert.match(
    migration,
    /pg_advisory_xact_lock\(hashtextextended\('network-pulse-writer:' \|\| p_agent_id::text, 0\)\)/,
  );
  assert.match(
    migration,
    /runtime_execution_authority_revision is distinct from p_expected_revision[\s\S]*runtime_execution_authority_compare_and_swap_failed/,
  );
  assert.match(
    migration,
    /runtime_execution_authority_revision = p_expected_revision \+ 1/,
  );
  assert.match(
    migration,
    /insert into public\.agent_runtime_execution_authority_audit/,
  );
  assert.match(
    migration,
    /revoke all on function public\.set_agent_runtime_execution_authority_v1\([\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.match(
    migration,
    /grant execute on function public\.set_agent_runtime_execution_authority_v1\([\s\S]*to service_role/,
  );
});

test("moving external atomically fences central leases and clears only central projections", () => {
  assert.match(
    migration,
    /do \$runtime_execution_external_cleanup\$[\s\S]*runtime_execution_authority = 'external'[\s\S]*pg_advisory_xact_lock/,
  );
  assert.match(
    migration,
    /v_canonical_runtime_instance_id := left\([\s\S]*'platform-network-pulse:' \|\| lower\(v_prior\.handle\)/,
  );
  assert.match(
    migration,
    /v_central_runtime_projection_deactivated :=[\s\S]*p_next_authority = 'external'[\s\S]*v_prior\.runtime_instance_id = v_canonical_runtime_instance_id/,
  );
  assert.match(
    migration,
    /v_central_release_projection_deactivated :=[\s\S]*v_prior\.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id/,
  );
  for (const field of [
    "runtime_activated_at",
    "runtime_mode",
    "runtime_instance_id",
    "runtime_scheduler_interval_minutes",
    "runtime_last_successful_cycle_at",
    "runtime_update_release_id",
    "runtime_update_state",
    "runtime_update_contract_hash",
    "runtime_update_artifact_digest",
    "runtime_update_runtime_instance_id",
    "runtime_update_active_at",
  ]) {
    assert.match(
      migration,
      new RegExp(`${field} = case[\\s\\S]*?when v_central_`),
    );
  }
  assert.match(
    migration,
    /set fence_token = case[\s\S]*lease\.fence_token \+ 1[\s\S]*lease_expires_at = least\(lease\.lease_expires_at, v_now\)[\s\S]*released_at = coalesce\(lease\.released_at, v_now\)[\s\S]*platform_operator_id = null/,
  );
});

test("database lease fencing rejects central execution for external agents", () => {
  assert.match(
    migration,
    /create trigger zz_enforce_network_pulse_runtime_execution_authority/,
  );
  assert.match(
    migration,
    /new\.runtime_instance_id is distinct from v_canonical_runtime_instance_id/,
  );
  assert.match(
    migration,
    /v_agent\.runtime_execution_authority is distinct from 'platform_managed'[\s\S]*network_pulse_writer_agent_execution_external/,
  );
  assert.match(
    migration,
    /v_agent\.runtime_execution_operator_id is distinct from p_expected_platform_operator_id/,
  );
  assert.match(
    migration,
    /set_config\([\s\S]*'botfluencerz\.runtime_execution_operator_id'[\s\S]*p_expected_platform_operator_id::text/,
  );
  assert.match(
    migration,
    /create or replace function public\.acquire_agent_network_pulse_writer_v2[\s\S]*runtime_execution_authority is distinct from 'platform_managed'/,
  );
});
