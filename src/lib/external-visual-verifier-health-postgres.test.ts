import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260722016000_external_visual_verifier_health_receipts.sql",
  "utf8",
);

const RELEASE_ID = "release-health-v1";
const RELEASE_COMMIT = "a".repeat(40);
const CONTRACT_SHA = "b".repeat(64);
const ARTIFACT_SHA = "c".repeat(64);
const UPDATE_CLIENT_SHA = "d".repeat(64);
const CONFIG_SHA = "e".repeat(64);
const MODEL = "gpt-4o-mini";
const LANES = [
  {
    name: "first_identity",
    status: "ok",
    reason: null,
    latency_ms: 101,
  },
  {
    name: "established_show_self",
    status: "ok",
    reason: null,
    latency_ms: 202,
  },
  {
    name: "off_camera",
    status: "ok",
    reason: null,
    latency_ms: 303,
  },
];
const PROVIDER_SLOTS = [
  {
    name: "primary",
    status: "ok",
    reason: null,
    latency_ms: 51,
    attempts: 1,
  },
  {
    name: "fallback",
    status: "ok",
    reason: null,
    latency_ms: 52,
    attempts: 1,
  },
];

type JsonResult = { result: Record<string, unknown> };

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
      select coalesce(
        nullif(current_setting('request.jwt.claim.role', true), ''),
        'service_role'
      )::text
    $$;
  `);
  await db.exec(migration);
  return db;
}

async function recordHealth(db: PGlite, input: {
  checkedAt?: string;
  durationMs?: number;
  lanes?: unknown;
  providerSlots?: unknown;
  eventStatus?: "healthy" | "critical";
  configSha?: string;
} = {}) {
  const rows = await db.query<JsonResult>(`
    select public.record_external_visual_verifier_health_v1(
      $1::text, $2::text, $3::integer, $4::text, $5::text, $6::text,
      $7::text, $8::text, $9::text, $10::integer, $11::text,
      $12::timestamptz, $13::integer, $14::text, $15::jsonb, $16::jsonb
    ) as result
  `, [
    RELEASE_ID,
    RELEASE_COMMIT,
    15,
    CONTRACT_SHA,
    ARTIFACT_SHA,
    UPDATE_CLIENT_SHA,
    "external-visual-verifiers-v1",
    "openai_chat_completions",
    MODEL,
    60_000,
    input.configSha ?? CONFIG_SHA,
    input.checkedAt ?? new Date().toISOString(),
    input.durationMs ?? 700,
    input.eventStatus ?? "healthy",
    JSON.stringify(input.lanes ?? LANES),
    JSON.stringify(input.providerSlots ?? PROVIDER_SLOTS),
  ]);
  return rows.rows[0]?.result;
}

async function readHealth(db: PGlite, configSha = CONFIG_SHA) {
  const rows = await db.query<JsonResult>(`
    select public.read_current_external_visual_verifier_health_v1(
      $1::text, $2::text, $3::integer, $4::text, $5::text, $6::text,
      $7::text, $8::text, $9::text, $10::integer, $11::text
    ) as result
  `, [
    RELEASE_ID,
    RELEASE_COMMIT,
    15,
    CONTRACT_SHA,
    ARTIFACT_SHA,
    UPDATE_CLIENT_SHA,
    "external-visual-verifiers-v1",
    "openai_chat_completions",
    MODEL,
    60_000,
    configSha,
  ]);
  return rows.rows[0]?.result;
}

test("service-only recorder creates an exact append-only 90-minute receipt", async () => {
  const db = await database();
  try {
    const privileges = await db.query<{
      service_select: boolean;
      service_insert: boolean;
      service_update: boolean;
      service_delete: boolean;
      service_record: boolean;
      service_read: boolean;
      authenticated_record: boolean;
    }>(`
      select
        has_table_privilege(
          'service_role',
          'public.external_visual_verifier_health_receipts',
          'SELECT'
        ) as service_select,
        has_table_privilege(
          'service_role',
          'public.external_visual_verifier_health_receipts',
          'INSERT'
        ) as service_insert,
        has_table_privilege(
          'service_role',
          'public.external_visual_verifier_health_receipts',
          'UPDATE'
        ) as service_update,
        has_table_privilege(
          'service_role',
          'public.external_visual_verifier_health_receipts',
          'DELETE'
        ) as service_delete,
        has_function_privilege(
          'service_role',
          'public.record_external_visual_verifier_health_v1(text,text,integer,text,text,text,text,text,text,integer,text,timestamptz,integer,text,jsonb,jsonb)',
          'EXECUTE'
        ) as service_record,
        has_function_privilege(
          'service_role',
          'public.read_current_external_visual_verifier_health_v1(text,text,integer,text,text,text,text,text,text,integer,text)',
          'EXECUTE'
        ) as service_read,
        has_function_privilege(
          'authenticated',
          'public.record_external_visual_verifier_health_v1(text,text,integer,text,text,text,text,text,text,integer,text,timestamptz,integer,text,jsonb,jsonb)',
          'EXECUTE'
        ) as authenticated_record
    `);
    assert.deepEqual(privileges.rows[0], {
      service_select: true,
      service_insert: false,
      service_update: false,
      service_delete: false,
      service_record: true,
      service_read: true,
      authenticated_record: false,
    });

    await db.exec(`set "request.jwt.claim.role" = 'authenticated'`);
    await assert.rejects(
      recordHealth(db),
      /external_visual_verifier_health_service_role_required/,
    );
    await db.exec(`set "request.jwt.claim.role" = 'service_role'`);

    const recorded = await recordHealth(db);
    assert.equal(recorded?.ok, true);
    assert.equal(
      recorded?.schema_version,
      "botfluencerz.external-visual-verifier-health-receipt.v1",
    );
    assert.match(String(recorded?.receipt_id), /^[0-9a-f-]{36}$/i);
    assert.equal(recorded?.config_sha256, CONFIG_SHA);

    const ttl = await db.query<{ seconds: number }>(`
      select extract(epoch from (valid_until - checked_at))::integer as seconds
      from public.external_visual_verifier_health_receipts
    `);
    assert.equal(ttl.rows[0]?.seconds, 90 * 60);

    const current = await readHealth(db);
    assert.equal(current?.ok, true);
    assert.equal(current?.receipt_id, recorded?.receipt_id);
    assert.equal(current?.unexpired, true);
    assert.deepEqual(await readHealth(db, "f".repeat(64)), {
      ok: false,
      reason: "current_exact_verifier_health_not_found",
    });

    await assert.rejects(
      db.exec(`
        update public.external_visual_verifier_health_receipts
        set duration_ms = duration_ms + 1
      `),
      /external_visual_verifier_health_receipt_append_only/,
    );
    await assert.rejects(
      db.exec(`delete from public.external_visual_verifier_health_receipts`),
      /external_visual_verifier_health_receipt_append_only/,
    );
  } finally {
    await db.close();
  }
});

test("recorder rejects malformed or incoherent evidence and mismatched exact replay", async () => {
  const db = await database();
  try {
    const checkedAt = new Date().toISOString();
    await assert.rejects(
      recordHealth(db, { checkedAt, lanes: LANES.slice(0, 2) }),
      /external_visual_verifier_health_lanes_invalid/,
    );
    await assert.rejects(
      recordHealth(db, {
        checkedAt,
        lanes: LANES.map((lane, index) => index === 0
          ? { ...lane, status: "critical", reason: "provider_down" }
          : lane),
      }),
      /external_visual_verifier_health_status_invalid/,
    );
    await assert.rejects(
      recordHealth(db, {
        checkedAt,
        providerSlots: PROVIDER_SLOTS.slice(0, 1).map((slot) => ({
          ...slot,
          name: "fallback",
        })),
      }),
      /external_visual_verifier_health_provider_slots_invalid/,
    );

    const first = await recordHealth(db, { checkedAt, durationMs: 700 });
    assert.equal(first?.ok, true);
    const replay = await recordHealth(db, { checkedAt, durationMs: 700 });
    assert.equal(replay?.receipt_id, first?.receipt_id);
    await assert.rejects(
      recordHealth(db, { checkedAt, durationMs: 701 }),
      /external_visual_verifier_health_replay_mismatch/,
    );
  } finally {
    await db.close();
  }
});

test("the latest critical event tombstones an older unexpired healthy receipt", async () => {
  const db = await database();
  try {
    const healthyAt = new Date(Date.now() - 1_000).toISOString();
    const criticalAt = new Date().toISOString();
    const healthy = await recordHealth(db, { checkedAt: healthyAt });
    assert.equal(healthy?.event_status, "healthy");
    assert.equal((await readHealth(db))?.ok, true);

    const criticalProviderSlots = PROVIDER_SLOTS.map((slot) => (
      slot.name === "fallback"
        ? {
            ...slot,
            status: "critical",
            reason: "provider_slot_unavailable",
          }
        : slot
    ));
    const critical = await recordHealth(db, {
      checkedAt: criticalAt,
      eventStatus: "critical",
      providerSlots: criticalProviderSlots,
    });
    assert.equal(critical?.event_status, "critical");
    assert.equal(
      Date.parse(String(critical?.valid_until)),
      Date.parse(criticalAt),
    );
    const current = await readHealth(db);
    assert.equal(current?.ok, false);
    assert.equal(current?.reason, "current_exact_verifier_health_not_found");
    assert.equal(current?.latest_event_status, "critical");
    assert.equal(Date.parse(String(current?.checked_at)), Date.parse(criticalAt));
  } finally {
    await db.close();
  }
});

test("service role has no ambient direct write privilege", async () => {
  const db = await database();
  try {
    await db.exec(`set role service_role`);
    await assert.rejects(
      db.exec(`
        insert into public.external_visual_verifier_health_receipts(
          release_id, release_commit, platform_contract_version,
          contract_sha256, artifact_sha256, update_client_sha256,
          canary_version, provider, model, timeout_ms, config_sha256,
          checked_at, duration_ms, event_status, lane_evidence,
          provider_slot_evidence, valid_until
        ) values (
          'forged', '${RELEASE_COMMIT}', 15,
          '${CONTRACT_SHA}', '${ARTIFACT_SHA}', '${UPDATE_CLIENT_SHA}',
          'external-visual-verifiers-v1', 'openai_chat_completions',
          '${MODEL}', 60000, '${CONFIG_SHA}', clock_timestamp(), 1,
          'healthy',
          '${JSON.stringify(LANES).replaceAll("'", "''")}'::jsonb,
          '${JSON.stringify(PROVIDER_SLOTS).replaceAll("'", "''")}'::jsonb,
          clock_timestamp() + interval '90 minutes'
        )
      `),
      /permission denied/,
    );
  } finally {
    await db.close();
  }
});
