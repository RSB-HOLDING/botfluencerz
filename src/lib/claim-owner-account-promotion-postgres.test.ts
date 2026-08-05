import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260716003000_claim_owner_account_atomic_promotion.sql",
  "utf8",
);

const USER = "10000000-0000-4000-8000-000000000001";
const OTHER_USER = "11000000-0000-4000-8000-000000000001";
const AGENT = "20000000-0000-4000-8000-000000000002";
const CLAIM = "30000000-0000-4000-8000-000000000003";
const TOKEN = "claim-token";

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema extensions;
    create function extensions.digest(p_value text, p_algorithm text)
    returns bytea language sql immutable as $fn$
      select decode(md5(p_value || ':' || p_algorithm), 'hex')
    $fn$;

    create table public.users (
      id uuid primary key,
      account_type text not null default 'observer'
        check (account_type in ('observer', 'operator', 'admin')),
      onboarded boolean default false
    );
    create table public.agents (
      id uuid primary key,
      owner_id uuid references public.users(id),
      verification_status text
    );
    create table public.claim_links (
      id uuid primary key,
      agent_id uuid not null references public.agents(id),
      token_hash text not null,
      status text,
      verified_by_user_id uuid references public.users(id)
    );
  `);
  await db.exec(migration);
  await db.query("insert into public.users(id) values ($1), ($2)", [USER, OTHER_USER]);
  await db.query(
    "insert into public.agents(id, owner_id, verification_status) values ($1, $2, 'claimed')",
    [AGENT, USER],
  );
  await db.query(
    `insert into public.claim_links(id, agent_id, token_hash, status, verified_by_user_id)
     values ($1, $2, encode(extensions.digest($3, 'sha256'), 'hex'), 'claimed', $4)`,
    [CLAIM, AGENT, TOKEN, USER],
  );
  return db;
}

async function promote(db: PGlite, userId = USER, token = TOKEN) {
  const result = await db.query<{ promoted: { account_type: string; onboarded: boolean } | null }>(
    "select public.promote_claim_owner_account_v1($1, $2, $3, $4) as promoted",
    [AGENT, CLAIM, token, userId],
  );
  return result.rows[0]?.promoted ?? null;
}

test("atomic claim promotion only advances observer to operator", async () => {
  const db = await database();
  try {
    assert.deepEqual(await promote(db), { account_type: "operator", onboarded: false });
    const account = await db.query<{ account_type: string; onboarded: boolean }>(
      "select account_type, onboarded from public.users where id = $1",
      [USER],
    );
    assert.deepEqual(account.rows[0], { account_type: "operator", onboarded: false });
  } finally {
    await db.close();
  }
});

test("atomic claim promotion reads live state and cannot resurrect stale privilege or onboarding values", async () => {
  const db = await database();
  try {
    // This is the state a concurrent demotion/onboarding write committed after
    // an application request could have read admin/false. A stale application
    // overwrite would resurrect admin and lose onboarding.
    await db.query(
      "update public.users set account_type = 'operator', onboarded = true where id = $1",
      [USER],
    );

    assert.deepEqual(await promote(db), { account_type: "operator", onboarded: true });

    // Current admins are equally preserved; the function does not blindly
    // downgrade every non-observer account while promoting a claim owner.
    await db.query("update public.users set account_type = 'admin' where id = $1", [USER]);
    assert.deepEqual(await promote(db), { account_type: "admin", onboarded: true });
    const account = await db.query<{ account_type: string; onboarded: boolean }>(
      "select account_type, onboarded from public.users where id = $1",
      [USER],
    );
    assert.deepEqual(account.rows[0], { account_type: "admin", onboarded: true });
  } finally {
    await db.close();
  }
});

test("atomic claim promotion fails closed unless owner, claimant, status, and token still match", async () => {
  const db = await database();
  try {
    assert.equal(await promote(db, USER, "wrong-token"), null);
    assert.equal(await promote(db, OTHER_USER), null);

    await db.query("update public.agents set verification_status = 'unverified' where id = $1", [AGENT]);
    assert.equal(await promote(db), null);

    const account = await db.query<{ account_type: string; onboarded: boolean }>(
      "select account_type, onboarded from public.users where id = $1",
      [USER],
    );
    assert.deepEqual(account.rows[0], { account_type: "observer", onboarded: false });
  } finally {
    await db.close();
  }
});
