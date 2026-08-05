import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260716043000_global_agent_public_mutation_freeze.sql",
  "utf8",
);

test("global public-mutation control executes with service-only CAS and append-only audit", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.role() returns text language sql stable as $fn$
        select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
      $fn$;
    `);
    await db.exec(migration);

    const privileges = (await db.query<{
      service_read: boolean;
      service_transition: boolean;
      authenticated_read: boolean;
      service_table_select: boolean;
      service_table_update: boolean;
      service_audit_insert: boolean;
    }>(`
      select
        has_function_privilege('service_role', 'public.read_agent_public_mutation_control_v1()', 'EXECUTE') as service_read,
        has_function_privilege('service_role', 'public.transition_agent_public_mutation_control_v1(boolean,bigint,text,text,text,text)', 'EXECUTE') as service_transition,
        has_function_privilege('authenticated', 'public.read_agent_public_mutation_control_v1()', 'EXECUTE') as authenticated_read,
        has_table_privilege('service_role', 'public.agent_public_mutation_control', 'SELECT') as service_table_select,
        has_table_privilege('service_role', 'public.agent_public_mutation_control', 'UPDATE') as service_table_update,
        has_table_privilege('service_role', 'public.agent_public_mutation_control_audit', 'INSERT') as service_audit_insert
    `)).rows[0]!;
    assert.deepEqual(privileges, {
      service_read: true,
      service_transition: true,
      authenticated_read: false,
      service_table_select: false,
      service_table_update: false,
      service_audit_insert: false,
    });

    await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
    const initial = (await db.query<{ frozen: boolean; version: number }>(
      "select frozen, version from public.read_agent_public_mutation_control_v1()",
    )).rows[0]!;
    assert.deepEqual(initial, { frozen: false, version: 1 });

    const frozen = (await db.query<{ result: {
      frozen: boolean;
      version: number;
      changed_at: string;
      changed_by_operator_id: string;
      changed_by_role: string;
      changed_by_slot: string;
    } }>(`
      select public.transition_agent_public_mutation_control_v1(
        true,
        1,
        'runtime.primary',
        'runtime_operations',
        'primary',
        'Identity drift incident is being investigated.'
      ) as result
    `)).rows[0]!.result;
    assert.equal(frozen.frozen, true);
    assert.equal(frozen.version, 2);
    assert.equal(frozen.changed_by_operator_id, "runtime.primary");
    assert.equal(frozen.changed_by_role, "runtime_operations");
    assert.equal(frozen.changed_by_slot, "primary");
    assert.ok(Number.isFinite(new Date(frozen.changed_at).getTime()));

    const audit = (await db.query<{
      prior_frozen: boolean;
      next_frozen: boolean;
      prior_version: number;
      next_version: number;
      actor_operator_id: string;
      actor_role: string;
      actor_slot: string;
    }>(`
      select prior_frozen, next_frozen, prior_version, next_version,
             actor_operator_id, actor_role, actor_slot
      from public.agent_public_mutation_control_audit
    `)).rows;
    assert.deepEqual(audit, [{
      prior_frozen: false,
      next_frozen: true,
      prior_version: 1,
      next_version: 2,
      actor_operator_id: "runtime.primary",
      actor_role: "runtime_operations",
      actor_slot: "primary",
    }]);

    await assert.rejects(
      db.query(`select public.transition_agent_public_mutation_control_v1(
        false, 1, 'security.backup', 'security_incident_commander', 'backup',
        'Reviewed forward fix is fully deployed.'
      )`),
      /public_mutation_control_version_conflict/,
    );
    await assert.rejects(
      db.query("update public.agent_public_mutation_control_audit set reason = 'tampered evidence'"),
      /agent_public_mutation_control_audit_is_append_only/,
    );

    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await assert.rejects(
      db.query("select * from public.read_agent_public_mutation_control_v1()"),
      /agent_public_mutation_control_service_role_required/,
    );
  } finally {
    await db.close();
  }
});
