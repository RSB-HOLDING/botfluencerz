import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync("src/app/api/pulse/digest/route.ts", "utf8");
const delivery = readFileSync("src/lib/pulse-digest-delivery.ts", "utf8");
const migration = readFileSync(
  "supabase/migrations/20260713091000_pulse_digest_durable_batches.sql",
  "utf8",
);
const completionMigration = readFileSync(
  "supabase/migrations/20260713081000_release_concurrency_hardening.sql",
  "utf8",
);
const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
  crons?: Array<{ path?: string; schedule?: string }>;
};

test("Pulse cron drains durable pages instead of truncating one subscriber query", () => {
  assert.match(route, /export const maxDuration = 60/);
  assert.match(route, /claimPulseDigestBatch/);
  assert.match(route, /PULSE_DIGEST_BATCH_SIZE/);
  assert.doesNotMatch(route, /pulse_subscriptions[\s\S]{0,300}\.limit\(1000\)/);
  assert.doesNotMatch(route, /claimPulseDigestRecipients/);

  const cron = vercel.crons?.find((entry) => entry.path === "/api/pulse/digest");
  assert.deepEqual(cron, {
    path: "/api/pulse/digest",
    schedule: "*/10 9-23 * * *",
  });
});

test("Pulse persists exact provider bytes before every bounded outbound send", () => {
  const prepare = route.indexOf("preparePulseDigestDelivery(");
  const send = route.indexOf("sendPreparedPulseDigest(input.apiKey");
  assert.ok(prepare >= 0 && send > prepare);
  assert.match(delivery, /body:\s*delivery\.providerPayloadText/);
  assert.match(delivery, /signal:\s*AbortSignal\.timeout\(timeoutMs\)/);
  assert.match(migration, /provider_payload_text text/);
  assert.match(migration, /prepare_pulse_digest_delivery_v2/);
  assert.match(migration, /provider_payload_text = p_provider_payload_text/);
});

test("Pulse uses persisted current and historical snapshots with recoverable short leases", () => {
  assert.match(route, /getOrCreatePulseDigestSnapshot/);
  assert.match(route, /getPulseDigestSnapshot/);
  assert.match(route, /historicalWeeks/);
  assert.match(route, /previousPulseDigestWeekStart\(weekStart\)/);
  assert.doesNotMatch(route, /Date\.now\(\)/);
  assert.match(migration, /pulse_digest_snapshots/);
  assert.match(migration, /existing\.status = 'retryable'/);
  assert.match(migration, /existing\.lease_expires_at <= claim_time/);
});

test("Pulse poison recipients back off, exhaust, and cannot starve fresh recipients", () => {
  assert.match(completionMigration, /next_attempt_at = case/);
  assert.match(completionMigration, /retry_base_seconds constant integer := 15 \* 60/);
  assert.match(completionMigration, /retry_max_seconds constant integer := 2 \* 60 \* 60/);
  assert.match(completionMigration, /delivery\.attempt_count >= max_attempts then 'exhausted'/);
  assert.match(completionMigration, /grant execute on function public\.complete_pulse_digest_recipients_v1[\s\S]+to service_role/);

  assert.match(migration, /delivery\.next_attempt_at <= claim_time/);
  assert.match(migration, /delivery\.attempt_count < max_attempts/);
  assert.match(migration, /claim_pulse_digest_batch_v3/);
  assert.match(migration, /p_retry_slots integer default 5/);
  assert.match(migration, /priority_retries as materialized/);
  assert.match(migration, /fresh_candidates as materialized/);
  assert.match(migration, /overflow_retries as materialized/);
  assert.match(migration, /delivery\.week_start <= p_current_week_start/);
  assert.match(migration, /safe_provider_retry_window constant interval := interval '23 hours'/);
  assert.match(migration, /provider_idempotency_window_expired/);
  assert.match(migration, /provider_prepared_at = pg_catalog\.clock_timestamp\(\)/);
  assert.match(migration, /status = 'exhausted'/);
  assert.match(migration, /revoke all on function public\.claim_pulse_digest_batch_v3[\s\S]+from public, anon, authenticated/);
  assert.match(migration, /grant execute on function public\.claim_pulse_digest_batch_v3[\s\S]+to service_role/);
});
