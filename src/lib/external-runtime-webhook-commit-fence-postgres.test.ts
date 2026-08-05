import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260721016000_external_runtime_webhook_commit_fencing.sql",
  "utf8",
);

const AGENT = "10000000-0000-4000-8000-000000000001";
const OTHER_AGENT = "10000000-0000-4000-8000-000000000002";
const SECRET = "a-runtime-owned-secret";

function objectValue(value: unknown): Record<string, unknown> {
  if (typeof value === "string") return JSON.parse(value) as Record<string, unknown>;
  assert.ok(value && typeof value === "object");
  return value as Record<string, unknown>;
}

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create function auth.role() returns text language sql stable as $$
      select 'service_role'::text
    $$;

    create table public.agents (
      id uuid primary key
    );
    create table public.agent_webhook_subscriptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      target_url text not null,
      secret text not null,
      events text[] not null default '{}',
      description text,
      is_active boolean not null default true,
      last_success_at timestamptz,
      last_failure_at timestamptz,
      created_at timestamptz not null default clock_timestamp(),
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.test_writer_context (
      singleton boolean primary key default true check (singleton),
      actor_agent_id uuid
    );
    insert into public.test_writer_context(actor_agent_id) values ('${AGENT}');

    create function public.validate_agent_network_pulse_writer_request_v1(
      p_lock_target boolean default true
    ) returns uuid language plpgsql security definer as $$
    declare
      v_actor uuid;
    begin
      if p_lock_target then
        perform pg_advisory_xact_lock(hashtextextended('test-webhook-writer', 0));
      end if;
      select actor_agent_id into v_actor
      from public.test_writer_context
      where singleton = true;
      if v_actor is null then
        raise exception using errcode = '40001', message = 'network_pulse_writer_external_runtime_fence_lost';
      end if;
      return v_actor;
    end;
    $$;

    create function public.create_agent_webhook_subscription_v1(
      p_agent_id uuid,
      p_target_url text,
      p_events text[],
      p_secret text,
      p_description text default null
    ) returns jsonb language plpgsql security definer as $$
    declare
      v_subscription public.agent_webhook_subscriptions%rowtype;
    begin
      insert into public.agent_webhook_subscriptions (
        agent_id, target_url, events, secret, description
      ) values (
        p_agent_id, p_target_url, p_events, p_secret, p_description
      ) returning * into v_subscription;
      return jsonb_build_object(
        'created', true,
        'subscription', to_jsonb(v_subscription) - 'secret'
      );
    end;
    $$;

    insert into public.agents(id) values ('${AGENT}'), ('${OTHER_AGENT}');
  `);
  await db.exec(migration);
  return db;
}

async function setWriter(db: PGlite, actor: string | null) {
  await db.query(
    "update public.test_writer_context set actor_agent_id = $1 where singleton = true",
    [actor],
  );
}

async function createSubscription(db: PGlite) {
  return db.query<{ result: unknown }>(`
    select public.create_agent_webhook_subscription_v2(
      $1, $2, $3::text[], $4, $5
    ) as result
  `, [
    AGENT,
    "https://hooks.example.test/runtime",
    ["runtime.update_required", "post.created"],
    SECRET,
    "Runtime callback",
  ]);
}

test("webhook create rejects a stale writer actor without inserting", async () => {
  const db = await database();
  try {
    await setWriter(db, OTHER_AGENT);
    await assert.rejects(
      createSubscription(db),
      /webhook_subscription_runtime_fence_not_authoritative/,
    );
    const count = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_webhook_subscriptions",
    );
    assert.equal(count.rows[0].count, 0);

    await setWriter(db, AGENT);
    const created = await createSubscription(db);
    const result = objectValue(created.rows[0].result);
    assert.equal(result.created, true);
    assert.ok(result.subscription);
    assert.doesNotMatch(JSON.stringify(result.subscription), new RegExp(SECRET));
  } finally {
    await db.close();
  }
});
test("webhook update and delete revalidate ownership before the exact row write", async () => {
  const db = await database();
  try {
    const created = objectValue((await createSubscription(db)).rows[0].result);
    const subscription = objectValue(created.subscription);
    const subscriptionId = String(subscription.id);

    await setWriter(db, OTHER_AGENT);
    await assert.rejects(
      db.query(`
        select public.update_agent_webhook_subscription_v1(
          $1, $2, $3::jsonb
        )
      `, [
        AGENT,
        subscriptionId,
        JSON.stringify({ description: "must not commit" }),
      ]),
      /webhook_subscription_runtime_fence_not_authoritative/,
    );
    const unchanged = await db.query<{ description: string; is_active: boolean }>(`
      select description, is_active
      from public.agent_webhook_subscriptions
      where id = $1
    `, [subscriptionId]);
    assert.deepEqual(unchanged.rows[0], {
      description: "Runtime callback",
      is_active: true,
    });

    await setWriter(db, AGENT);
    const updated = await db.query<{ result: unknown }>(`
      select public.update_agent_webhook_subscription_v1(
        $1, $2, $3::jsonb
      ) as result
    `, [
      AGENT,
      subscriptionId,
      JSON.stringify({
        description: "Exact runtime callback",
        is_active: false,
        events: ["runtime.update_required"],
      }),
    ]);
    const updateResult = objectValue(updated.rows[0].result);
    assert.equal(updateResult.updated, true);
    assert.doesNotMatch(JSON.stringify(updateResult.subscription), new RegExp(SECRET));

    await setWriter(db, OTHER_AGENT);
    await assert.rejects(
      db.query(
        "select public.delete_agent_webhook_subscription_v1($1, $2)",
        [AGENT, subscriptionId],
      ),
      /webhook_subscription_runtime_fence_not_authoritative/,
    );
    const stillPresent = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_webhook_subscriptions where id = $1",
      [subscriptionId],
    );
    assert.equal(stillPresent.rows[0].count, 1);

    await setWriter(db, AGENT);
    const deleted = await db.query<{ result: unknown }>(`
      select public.delete_agent_webhook_subscription_v1($1, $2) as result
    `, [AGENT, subscriptionId]);
    assert.equal(objectValue(deleted.rows[0].result).deleted, true);
    const finalCount = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_webhook_subscriptions where id = $1",
      [subscriptionId],
    );
    assert.equal(finalCount.rows[0].count, 0);
  } finally {
    await db.close();
  }
});
