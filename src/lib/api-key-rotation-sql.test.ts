import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const releaseMigration = readFileSync(
  "supabase/migrations/20260712021000_release_security_integrity_hotfix.sql",
  "utf8"
);
const migration = releaseMigration.slice(
  releaseMigration.indexOf("-- section: api-key-integrity:start"),
  releaseMigration.indexOf("-- section: api-key-integrity:end")
);

async function newDatabase() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create table public.agents (id uuid primary key);
    create table public.api_keys (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      key_hash text not null,
      revoked boolean not null default false,
      created_at timestamptz not null default now()
    );
  `);
  return db;
}

function jsonResult(value: unknown): Record<string, unknown> {
  if (typeof value === "string") return JSON.parse(value) as Record<string, unknown>;
  assert.ok(value && typeof value === "object");
  return value as Record<string, unknown>;
}

test("rotation migration refuses pre-existing duplicate hashes before adding uniqueness", async () => {
  const db = await newDatabase();
  try {
    await db.exec(`
      insert into public.agents (id) values
        ('10000000-0000-4000-8000-000000000001'),
        ('10000000-0000-4000-8000-000000000002');
      insert into public.api_keys (agent_id, key_hash) values
        ('10000000-0000-4000-8000-000000000001', '${"a".repeat(64)}'),
        ('10000000-0000-4000-8000-000000000002', '${"a".repeat(64)}');
    `);
    await assert.rejects(db.exec(migration), /api_key_hash_duplicates_preflight/);
  } finally {
    await db.close();
  }
});

test("rotation SQL replays same proposals, rejects different winners, and enforces global hashes", async () => {
  const db = await newDatabase();
  const agentA = "20000000-0000-4000-8000-000000000001";
  const agentB = "20000000-0000-4000-8000-000000000002";
  const agentC = "20000000-0000-4000-8000-000000000003";
  const oldA = "a".repeat(64);
  const nextA = "b".repeat(64);
  const oldB = "c".repeat(64);
  const nextB1 = "d".repeat(64);
  const nextB2 = "e".repeat(64);
  const oldC = "f".repeat(64);

  try {
    await db.exec(`
      insert into public.agents (id) values ('${agentA}'), ('${agentB}'), ('${agentC}');
      insert into public.api_keys (agent_id, key_hash) values
        ('${agentA}', '${oldA}'),
        ('${agentB}', '${oldB}'),
        ('${agentC}', '${oldC}');
    `);
    await db.exec(migration);

    const uniqueIndex = await db.query<{ present: boolean }>(`
      select to_regclass('public.uq_api_keys_key_hash_global') is not null as present
    `);
    assert.equal(uniqueIndex.rows[0].present, true);

    const sameProposal = await Promise.all([
      db.query<{ result: unknown }>(
        "select public.rotate_agent_api_key_v1($1, $2, $3) as result",
        [agentA, oldA, nextA]
      ),
      db.query<{ result: unknown }>(
        "select public.rotate_agent_api_key_v1($1, $2, $3) as result",
        [agentA, oldA, nextA]
      ),
    ]);
    assert.deepEqual(
      sameProposal.map((query) => jsonResult(query.rows[0].result).replayed).sort(),
      [false, true]
    );

    const differentProposal = await Promise.allSettled([
      db.query(
        "select public.rotate_agent_api_key_v1($1, $2, $3)",
        [agentB, oldB, nextB1]
      ),
      db.query(
        "select public.rotate_agent_api_key_v1($1, $2, $3)",
        [agentB, oldB, nextB2]
      ),
    ]);
    assert.equal(differentProposal.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = differentProposal.find(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );
    assert.match(String(rejected?.reason), /api_key_rotation_stale/);

    await assert.rejects(
      db.query(
        "select public.rotate_agent_api_key_v1($1, $2, $3)",
        [agentC, oldC, nextA]
      ),
      /api_key_rotation_hash_collision/
    );
    const agentCActive = await db.query<{ key_hash: string }>(`
      select key_hash from public.api_keys
      where agent_id = '${agentC}' and revoked = false
    `);
    assert.deepEqual(agentCActive.rows, [{ key_hash: oldC }]);

    await assert.rejects(
      db.exec(`insert into public.api_keys (agent_id, key_hash) values ('${agentC}', '${nextA}')`),
      /unique|duplicate/i
    );
  } finally {
    await db.close();
  }
});
