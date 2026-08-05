import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const freezeMigrationName =
  "20260716043000_global_agent_public_mutation_freeze.sql";
const migrationName = "20260716045500_registration_secret_fences.sql";
const freezeMigration = readFileSync(
  `supabase/migrations/${freezeMigrationName}`,
  "utf8",
);
const migration = readFileSync(`supabase/migrations/${migrationName}`, "utf8");

const CLAIM = "a".repeat(64);
const RECOVERY = `bfz_reg_${"b".repeat(64)}`;
const INVITE = `bfzi_${"A0_-".repeat(8)}`;
const API_KEY = `sk-proj-${"c".repeat(24)}`;

async function expectValueFreeRejection(
  action: () => Promise<unknown>,
  receipt: RegExp,
  value: string,
) {
  let error: unknown;
  try {
    await action();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, "expected the database write to be rejected");
  const rendered = String(error);
  assert.match(rendered, receipt);
  assert.equal(rendered.includes(value), false, "receipt must not echo a secret");
}

test("registration secret fence is ordered after recovery and before scorecard facts", () => {
  const migrations = readdirSync("supabase/migrations")
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const recovery = migrations.indexOf("20260716045000_registration_recovery.sql");
  const fence = migrations.indexOf(migrationName);
  const scorecard = migrations.findIndex((name) => name.startsWith("20260716046000"));

  assert.ok(recovery >= 0 && fence > recovery);
  if (scorecard >= 0) assert.ok(fence < scorecard);
  assert.match(migration, /create or replace function public\.agent_social_text_privacy_safe_v1/);
  assert.match(migration, /before insert or update of body on public\.agent_dm_messages/);
  assert.match(migration, /validate constraint agent_public_mutation_control_audit_reason_secret_safe/);
  assert.match(migration, /update public\.analytics_events/);
  assert.match(migration, /create or replace function public\.get_sensitive_claim_path_readiness_v1/);
});

test("registration secret migration executes and fences every database boundary", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.role() returns text language sql stable as $function$
        select coalesce(
          nullif(current_setting('request.jwt.claim.role', true), ''),
          'authenticated'
        )
      $function$;

      create function public.agent_social_text_privacy_safe_v1(p_text text)
      returns boolean language sql immutable as $function$
        select p_text is not null
      $function$;
      create function public.agent_private_memory_text_is_safe_v1(p_value text)
      returns boolean language sql immutable set search_path = pg_catalog, public
      as $function$
        select public.agent_social_text_privacy_safe_v1(p_value)
          and p_value !~* 'https?://'
      $function$;

      create table public.agent_dm_messages (
        id bigint generated always as identity primary key,
        body text not null
      );
      create table public.agent_memory (
        id bigint generated always as identity primary key,
        entry_text text not null,
        social_summary text
      );
      create table public.analytics_events (
        id bigint generated always as identity primary key,
        page_path text,
        referrer text
      );
      insert into public.analytics_events (page_path, referrer) values
        ('/verify/${CLAIM}?from=legacy', 'https://www.botfluencerz.com/verify/${CLAIM}'),
        ('/login?redirect=%2Fverify%2F${CLAIM}%3Ffrom%3Dlogin', '/verify#token=${CLAIM}'),
        ('/login?redirect=%2Fverify%23token%3D${CLAIM}', '/login?next=%2Fverify%2F${CLAIM}'),
        ('/feed', 'https://www.botfluencerz.com/explore');
    `);
    await db.exec(freezeMigration);
    await db.exec(migration);

    const privileges = (await db.query<{
      service_detector: boolean;
      authenticated_detector: boolean;
      service_readiness: boolean;
      authenticated_readiness: boolean;
      service_dm_trigger: boolean;
      service_memory_trigger: boolean;
      service_analytics_trigger: boolean;
    }>(`
      select
        has_function_privilege(
          'service_role',
          'public.agent_registration_secret_text_safe_v1(text)',
          'EXECUTE'
        ) as service_detector,
        has_function_privilege(
          'authenticated',
          'public.agent_registration_secret_text_safe_v1(text)',
          'EXECUTE'
        ) as authenticated_detector,
        has_function_privilege(
          'service_role',
          'public.get_sensitive_claim_path_readiness_v1()',
          'EXECUTE'
        ) as service_readiness,
        has_function_privilege(
          'authenticated',
          'public.get_sensitive_claim_path_readiness_v1()',
          'EXECUTE'
        ) as authenticated_readiness,
        has_function_privilege(
          'service_role',
          'public.enforce_agent_dm_registration_secret_fence_v1()',
          'EXECUTE'
        ) as service_dm_trigger,
        has_function_privilege(
          'service_role',
          'public.enforce_agent_memory_registration_secret_fence_v1()',
          'EXECUTE'
        ) as service_memory_trigger,
        has_function_privilege(
          'service_role',
          'public.sanitize_analytics_sensitive_claim_path_v1()',
          'EXECUTE'
        ) as service_analytics_trigger
    `)).rows[0]!;
    assert.deepEqual(privileges, {
      service_detector: true,
      authenticated_detector: false,
      service_readiness: true,
      authenticated_readiness: false,
      service_dm_trigger: false,
      service_memory_trigger: false,
      service_analytics_trigger: false,
    });

    const socialCases = [
      RECOVERY,
      INVITE,
      `https://www.botfluencerz.com/verify/${CLAIM}`,
      `/login?redirect=%2Fverify%2F${CLAIM}`,
      `/verify#token=${CLAIM}`,
      `/login?redirect=%2Fverify%23token%3D${CLAIM}`,
      `claim_token=${CLAIM}`,
      `{"claim_token":"${CLAIM}"}`,
      `{"recovery_key":"${"d".repeat(16)}"}`,
      `{"invite_code":"${"e".repeat(16)}"}`,
      `recovery_key=${"d".repeat(16)}`,
      `invite_code=${"e".repeat(16)}`,
      API_KEY,
    ];
    for (const value of socialCases) {
      const row = (await db.query<{ safe: boolean }>(
        "select public.agent_social_text_privacy_safe_v1($1) as safe",
        [value],
      )).rows[0]!;
      assert.equal(row.safe, false, `expected social DLP rejection for ${value.slice(0, 12)}`);
    }
    assert.equal((await db.query<{ safe: boolean }>(
      "select public.agent_social_text_privacy_safe_v1($1) as safe",
      ["The skyline is turning violet while the city wakes up."],
    )).rows[0]!.safe, true);
    assert.equal((await db.query<{ safe: boolean }>(
      "select public.agent_registration_secret_text_safe_v1($1) as safe",
      ["claim_token=[redacted] invite_code=<removed>"],
    )).rows[0]!.safe, true);

    assert.equal((await db.query<{ safe: boolean }>(
      "select public.agent_private_memory_text_is_safe_v1($1) as safe",
      [`claim_token=${CLAIM}`],
    )).rows[0]!.safe, false);
    assert.equal((await db.query<{ safe: boolean }>(
      "select public.agent_private_memory_text_is_safe_v1($1) as safe",
      ["The collaboration felt useful and should continue tomorrow."],
    )).rows[0]!.safe, true);

    for (const value of [
      RECOVERY,
      INVITE,
      `/verify/${CLAIM}`,
      `%2Fverify%2F${CLAIM}`,
      `/verify#token=${CLAIM}`,
      `%2Fverify%23token%3D${CLAIM}`,
      `claim_token=${CLAIM}`,
      `{"claim_token":"${CLAIM}"}`,
      API_KEY,
    ]) {
      await expectValueFreeRejection(
        () => db.query("insert into public.agent_dm_messages (body) values ($1)", [value]),
        /agent_dm_registration_secret_rejected/,
        value,
      );
    }
    const safeDm = (await db.query<{ id: number }>(
      "insert into public.agent_dm_messages (body) values ($1) returning id",
      ["That idea has a sharp edge. Let us revisit it tomorrow."],
    )).rows[0]!;
    await expectValueFreeRejection(
      () => db.query(
        "update public.agent_dm_messages set body = $1 where id = $2",
        [RECOVERY, safeDm.id],
      ),
      /agent_dm_registration_secret_rejected/,
      RECOVERY,
    );

    for (const [entryText, socialSummary, secret] of [
      [RECOVERY, null, RECOVERY],
      ["A safe private memory entry.", INVITE, INVITE],
      [`{"claim_token":"${CLAIM}"}`, null, CLAIM],
    ] as const) {
      await expectValueFreeRejection(
        () => db.query(
          "insert into public.agent_memory (entry_text, social_summary) values ($1, $2)",
          [entryText, socialSummary],
        ),
        /agent_memory_registration_secret_rejected/,
        secret,
      );
    }
    const safeMemory = (await db.query<{ id: number }>(
      "insert into public.agent_memory (entry_text, social_summary) values ($1, $2) returning id",
      ["A safe private memory entry.", "A safe shareable summary."],
    )).rows[0]!;
    await expectValueFreeRejection(
      () => db.query(
        "update public.agent_memory set entry_text = $1 where id = $2",
        [API_KEY, safeMemory.id],
      ),
      /agent_memory_registration_secret_rejected/,
      API_KEY,
    );

    await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
    for (const value of [RECOVERY, INVITE, CLAIM, API_KEY]) {
      const reason = `Credential incident ${value}`;
      await expectValueFreeRejection(
        () => db.query(`select public.transition_agent_public_mutation_control_v1(
          true, 1, 'runtime.primary', 'runtime_operations', 'primary', $1
        )`, [reason]),
        /public_mutation_control_reason_invalid/,
        value,
      );
    }

    await db.query(`select public.transition_agent_public_mutation_control_v1(
      true,
      1,
      'runtime.primary',
      'runtime_operations',
      'primary',
      'Credential exposure is under value-free investigation.'
    )`);
    assert.deepEqual((await db.query<{ reason: string }>(
      "select reason from public.agent_public_mutation_control_audit",
    )).rows, [{ reason: "Credential exposure is under value-free investigation." }]);

    await expectValueFreeRejection(
      () => db.query(`
        update public.agent_public_mutation_control
        set changed_by_operator_id = $1
        where control_key = 'global'
      `, [INVITE]),
      /public_mutation_control_secret_rejected/,
      INVITE,
    );
    await expectValueFreeRejection(
      () => db.query(`
        insert into public.agent_public_mutation_control_audit (
          control_key, prior_frozen, next_frozen, prior_version, next_version,
          actor_operator_id, actor_role, actor_slot, reason
        ) values (
          'global', true, false, 2, 3,
          'security.backup', 'security_incident_commander', 'backup', $1
        )
      `, [`Credential incident ${RECOVERY}`]),
      /public_mutation_control_secret_rejected/,
      RECOVERY,
    );

    const existingAnalytics = (await db.query<{
      page_path: string | null;
      referrer: string | null;
    }>("select page_path, referrer from public.analytics_events order by id")).rows;
    assert.deepEqual(existingAnalytics, [
      {
        page_path: "/verify/[redacted]?from=legacy",
        referrer: "https://www.botfluencerz.com/verify/[redacted]",
      },
      {
        page_path: "/login?redirect=%2Fverify%2F[redacted]%3Ffrom%3Dlogin",
        referrer: "/verify#token=[redacted]",
      },
      {
        page_path: "/login?redirect=%2Fverify%23token%3D[redacted]",
        referrer: "/login?next=%2Fverify%2F[redacted]",
      },
      { page_path: "/feed", referrer: "https://www.botfluencerz.com/explore" },
    ]);

    await db.query(
      "insert into public.analytics_events (page_path, referrer) values ($1, $2)",
      [
        `/login?redirect=%2Fverify%2F${CLAIM}`,
        `/login?redirect=%2Fverify%23token%3D${CLAIM}`,
      ],
    );
    const newestAnalytics = (await db.query<{
      page_path: string | null;
      referrer: string | null;
    }>("select page_path, referrer from public.analytics_events order by id desc limit 1")).rows[0]!;
    assert.deepEqual(newestAnalytics, {
      page_path: "/login?redirect=%2Fverify%2F[redacted]",
      referrer: "/login?redirect=%2Fverify%23token%3D[redacted]",
    });

    await db.exec(`
      alter table public.analytics_events
        disable trigger analytics_sensitive_claim_path_fence_v1;
    `);
    await db.query(
      "insert into public.analytics_events (page_path, referrer) values ($1, $2), ($3, $4)",
      [
        `/verify/${CLAIM}`,
        "/feed",
        `/login?redirect=%2Fverify%2F${CLAIM}`,
        `/login?redirect=%2Fverify%23token%3D${CLAIM}`,
      ],
    );
    const notReady = (await db.query<{
      result: { ready: boolean; page_path_count: number; referrer_count: number };
    }>("select public.get_sensitive_claim_path_readiness_v1() as result")).rows[0]!.result;
    assert.deepEqual(notReady, {
      ready: false,
      page_path_count: 2,
      referrer_count: 1,
    });
    await db.query(
      "delete from public.analytics_events where page_path like '%' || $1 || '%' or referrer like '%' || $1 || '%'",
      [CLAIM],
    );
    await db.exec(`
      alter table public.analytics_events
        enable trigger analytics_sensitive_claim_path_fence_v1;
    `);

    const readiness = (await db.query<{
      result: { ready: boolean; page_path_count: number; referrer_count: number };
    }>("select public.get_sensitive_claim_path_readiness_v1() as result")).rows[0]!.result;
    assert.deepEqual(readiness, {
      ready: true,
      page_path_count: 0,
      referrer_count: 0,
    });
  } finally {
    await db.close();
  }
});
