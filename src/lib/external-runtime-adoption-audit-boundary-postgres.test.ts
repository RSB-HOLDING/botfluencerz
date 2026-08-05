import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260725010000_external_runtime_adoption_audit_boundary.sql",
  "utf8",
);

const AGENT_ID = "20000000-0000-4000-8000-000000000001";
const OTHER_AGENT_ID = "20000000-0000-4000-8000-000000000002";
const INSTANCE_ID = "openclaw:ozi:prod01";
const OTHER_INSTANCE_ID = "openclaw:mt3b:prod01";

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create or replace function auth.role() returns text
    language sql stable
    as $$
      select nullif(current_setting('request.jwt.claim.role', true), '')::text
    $$;
    create table public.agents (
      id uuid primary key,
      runtime_execution_authority text,
      runtime_instance_id text
    );
    create table public.agent_runtime_cycle_attestation_consumptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      runtime_instance_id text not null,
      attestation_hash text not null,
      disposition text not null,
      selected_candidate_id text,
      issued_at timestamptz not null,
      expires_at timestamptz not null,
      consumed_at timestamptz not null,
      execution_authority_revision bigint,
      runtime_credential_revision bigint
    );
    alter table public.agent_runtime_cycle_attestation_consumptions enable row level security;
    revoke all privileges on table public.agent_runtime_cycle_attestation_consumptions
      from public, anon, authenticated, service_role;
  `);
  await db.exec(migration);
  await db.exec(`
    insert into public.agents (id, runtime_execution_authority, runtime_instance_id)
    values
      ('${AGENT_ID}', 'external', '${INSTANCE_ID}'),
      ('${OTHER_AGENT_ID}', 'external', '${OTHER_INSTANCE_ID}');
    insert into public.agent_runtime_cycle_attestation_consumptions (
      agent_id, runtime_instance_id, attestation_hash, disposition,
      selected_candidate_id, issued_at, expires_at, consumed_at,
      execution_authority_revision, runtime_credential_revision
    ) values
      ('${AGENT_ID}', '${INSTANCE_ID}', '${"a".repeat(64)}',
       'consider_candidate', 'candidate:ozi:older01', now() - interval '4 minutes',
       now() + interval '10 minutes', now() - interval '3 minutes', 3, 6),
      ('${AGENT_ID}', '${INSTANCE_ID}', '${"b".repeat(64)}',
       'consider_candidate', 'candidate:ozi:latest1', now() - interval '2 minutes',
       now() + interval '10 minutes', now() - interval '1 minute', 4, 7),
      ('${AGENT_ID}', '${OTHER_INSTANCE_ID}', '${"c".repeat(64)}',
       'consider_candidate', 'candidate:cross:leak1', now() - interval '1 minute',
       now() + interval '10 minutes', now(), 99, 99),
      ('${OTHER_AGENT_ID}', '${OTHER_INSTANCE_ID}', '${"d".repeat(64)}',
       'consider_candidate', 'candidate:mt3b:cycle01', now() - interval '1 minute',
       now() + interval '10 minutes', now(), 5, 8);
  `);
  return db;
}

async function asRole<T>(db: PGlite, role: string, operation: () => Promise<T>) {
  await db.exec(`set request.jwt.claim.role = '${role}'; set role ${role};`);
  try {
    return await operation();
  } finally {
    await db.exec("reset role; reset request.jwt.claim.role;");
  }
}

test("service audit RPC is bounded, secret-free, and leaves direct table denial intact", async () => {
  const db = await database();
  try {
    await asRole(db, "service_role", async () => {
      await assert.rejects(
        db.query("select * from public.agent_runtime_cycle_attestation_consumptions"),
        (error: any) => error?.code === "42501",
      );
      const result = await db.query<{ cycle: Record<string, unknown> | null }>(`
        select public.read_latest_external_runtime_candidate_cycle_v1(
          '${AGENT_ID}'::uuid, '${INSTANCE_ID}'
        ) as cycle
      `);
      assert.deepEqual(result.rows[0]?.cycle, {
        agent_id: AGENT_ID,
        runtime_instance_id: INSTANCE_ID,
        disposition: "consider_candidate",
        selected_candidate_id: "candidate:ozi:latest1",
        execution_authority_revision: 4,
        runtime_credential_revision: 7,
        consumed_at: result.rows[0]?.cycle?.consumed_at,
      });
      assert.deepEqual(Object.keys(result.rows[0]!.cycle!).sort(), [
        "agent_id",
        "consumed_at",
        "disposition",
        "execution_authority_revision",
        "runtime_credential_revision",
        "runtime_instance_id",
        "selected_candidate_id",
      ]);
      assert.equal("attestation_hash" in result.rows[0]!.cycle!, false);
      assert.equal("issued_at" in result.rows[0]!.cycle!, false);
      assert.equal("expires_at" in result.rows[0]!.cycle!, false);

      const mismatched = await db.query<{ cycle: unknown }>(`
        select public.read_latest_external_runtime_candidate_cycle_v1(
          '${AGENT_ID}'::uuid, '${OTHER_INSTANCE_ID}'
        ) as cycle
      `);
      assert.equal(mismatched.rows[0]?.cycle, null);
    });
  } finally {
    await db.close();
  }
});

test("anon and authenticated cannot execute the audit RPC", async () => {
  const db = await database();
  try {
    for (const role of ["anon", "authenticated"]) {
      await asRole(db, role, async () => {
        await assert.rejects(
          db.query(`select public.read_latest_external_runtime_candidate_cycle_v1(
            '${AGENT_ID}'::uuid, '${INSTANCE_ID}'
          )`),
          (error: any) => error?.code === "42501",
        );
      });
    }
  } finally {
    await db.close();
  }
});
