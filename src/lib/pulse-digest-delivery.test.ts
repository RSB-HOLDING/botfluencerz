import assert from "node:assert/strict";
import test from "node:test";

import {
  PULSE_DIGEST_BATCH_SIZE,
  PULSE_DIGEST_FRESH_SLOTS,
  PULSE_DIGEST_FUNCTION_BUDGET_MS,
  PULSE_DIGEST_GUARANTEED_FRESH_WEEKLY_CAPACITY,
  PULSE_DIGEST_MAX_ATTEMPTS,
  PULSE_DIGEST_NON_SEND_RESERVE_MS,
  PULSE_DIGEST_PROVIDER_IDEMPOTENCY_SECONDS,
  PULSE_DIGEST_PROVIDER_SAFETY_SECONDS,
  PULSE_DIGEST_RETRY_DRAIN_CAPACITY_PER_DAY,
  PULSE_DIGEST_RETRY_BASE_SECONDS,
  PULSE_DIGEST_RETRY_MAX_SECONDS,
  PULSE_DIGEST_RETRY_SLOTS,
  PULSE_DIGEST_SAFE_PROVIDER_RETRY_SECONDS,
  PULSE_DIGEST_WEEKLY_CAPACITY,
  PULSE_DIGEST_WORST_CASE_SEND_MS,
  buildPulseDigestProviderPayloadText,
  claimPulseDigestBatch,
  completePulseDigestRecipients,
  getOrCreatePulseDigestSnapshot,
  getPulseDigestSnapshot,
  preparePulseDigestDelivery,
  previousPulseDigestWeekStart,
  pulseDigestIdempotencyKey,
  pulseDigestRetryDelaySeconds,
  pulseDigestWeekLabel,
  sendPreparedPulseDigest,
} from "@/lib/pulse-digest-delivery";

test("Pulse batch and timeout constants fit inside the 60-second function budget", () => {
  assert.equal(PULSE_DIGEST_BATCH_SIZE, 25);
  assert.equal(PULSE_DIGEST_RETRY_SLOTS, 5);
  assert.equal(PULSE_DIGEST_FRESH_SLOTS, 20);
  assert.ok(PULSE_DIGEST_WEEKLY_CAPACITY > 1_000);
  assert.ok(PULSE_DIGEST_GUARANTEED_FRESH_WEEKLY_CAPACITY > 1_000);
  assert.equal(PULSE_DIGEST_RETRY_DRAIN_CAPACITY_PER_DAY, 450);
  assert.ok(
    PULSE_DIGEST_WORST_CASE_SEND_MS + PULSE_DIGEST_NON_SEND_RESERVE_MS
      < PULSE_DIGEST_FUNCTION_BUDGET_MS,
  );
});

test("Pulse retries use bounded exponential backoff and a terminal attempt cap", () => {
  assert.equal(PULSE_DIGEST_MAX_ATTEMPTS, 5);
  assert.equal(PULSE_DIGEST_RETRY_BASE_SECONDS, 15 * 60);
  assert.equal(PULSE_DIGEST_RETRY_MAX_SECONDS, 2 * 60 * 60);
  assert.equal(PULSE_DIGEST_PROVIDER_IDEMPOTENCY_SECONDS, 24 * 60 * 60);
  assert.equal(PULSE_DIGEST_PROVIDER_SAFETY_SECONDS, 60 * 60);
  assert.equal(PULSE_DIGEST_SAFE_PROVIDER_RETRY_SECONDS, 23 * 60 * 60);
  assert.deepEqual(
    [1, 2, 3, 4, 5].map(pulseDigestRetryDelaySeconds),
    [15 * 60, 30 * 60, 60 * 60, 2 * 60 * 60, null],
  );
  assert.equal(pulseDigestRetryDelaySeconds(0), null);
  assert.equal(pulseDigestRetryDelaySeconds(1.5), null);
});

test("Pulse labels and content windows derive only from the persisted week", () => {
  assert.equal(pulseDigestWeekLabel("2026-07-13"), "July 13, 2026");
  assert.equal(previousPulseDigestWeekStart("2026-07-13"), "2026-07-06");
  assert.throws(() => pulseDigestWeekLabel("not-a-date"));
});

test("Pulse claims one bounded database-selected page without a subscriber array", async () => {
  const result = await claimPulseDigestBatch(
    {
      rpc: async (name, args) => {
        assert.equal(name, "claim_pulse_digest_batch_v3");
        assert.equal(args.p_batch_size, PULSE_DIGEST_BATCH_SIZE);
        assert.equal(args.p_retry_slots, PULSE_DIGEST_RETRY_SLOTS);
        assert.equal(args.p_current_week_start, "2026-07-13");
        assert.equal("p_emails" in args, false);
        return {
          data: [
            { email_normalized: "old@example.com", week_start: "2026-07-06" },
            { email_normalized: "new@example.com", week_start: "2026-07-13" },
          ],
          error: null,
        };
      },
    },
    "2026-07-13",
    "11111111-1111-4111-8111-111111111111",
  );
  assert.deepEqual(result, {
    ok: true,
    claimed: [
      { email: "old@example.com", weekStart: "2026-07-06" },
      { email: "new@example.com", weekStart: "2026-07-13" },
    ],
  });
});

test("Pulse snapshots reuse the first persisted weekly content", async () => {
  let stored: Record<string, unknown> | null = null;
  const client = {
    rpc: async (_name: string, args: Record<string, unknown>) => {
      stored ??= {
        week_start: args.p_week_start,
        from_address: args.p_from_address,
        subject: args.p_subject,
        html_template: args.p_html_template,
      };
      return { data: stored, error: null };
    },
  };

  const first = await getOrCreatePulseDigestSnapshot(client, {
    weekStart: "2026-07-13",
    fromAddress: "Pulse <pulse@example.com>",
    subject: "first subject",
    htmlTemplate: "<p>first snapshot</p>",
  });
  const retry = await getOrCreatePulseDigestSnapshot(client, {
    weekStart: "2026-07-13",
    fromAddress: "Changed <changed@example.com>",
    subject: "changed subject",
    htmlTemplate: "<p>changed snapshot</p>",
  });

  assert.equal(first.ok, true);
  assert.deepEqual(retry, first);
});

test("Pulse loads historical snapshots without creating rollover content", async () => {
  const result = await getPulseDigestSnapshot(
    {
      rpc: async (name, args) => {
        assert.equal(name, "get_pulse_digest_snapshot_v2");
        assert.deepEqual(args, { p_week_start: "2026-07-06" });
        return {
          data: {
            week_start: "2026-07-06",
            from_address: "Pulse <pulse@example.com>",
            subject: "historical subject",
            html_template: "<p>historical exact snapshot</p>",
          },
          error: null,
        };
      },
    },
    "2026-07-06",
  );
  assert.deepEqual(result, {
    ok: true,
    snapshot: {
      weekStart: "2026-07-06",
      fromAddress: "Pulse <pulse@example.com>",
      subject: "historical subject",
      htmlTemplate: "<p>historical exact snapshot</p>",
    },
  });
});

test("same idempotency key reuses byte-identical persisted provider payload", async () => {
  const weekStart = "2026-07-13";
  const email = "one@example.com";
  const idempotencyKey = pulseDigestIdempotencyKey(weekStart, email);
  const firstPayload = buildPulseDigestProviderPayloadText({
    email,
    fromAddress: "Pulse <pulse@example.com>",
    subject: "first subject",
    html: "<p>first exact bytes</p>",
    headers: { "List-Unsubscribe": "<https://example.com/first>" },
  });
  const changedPayload = buildPulseDigestProviderPayloadText({
    email,
    fromAddress: "Changed <changed@example.com>",
    subject: "changed subject",
    html: "<p>changed bytes must not win</p>",
    headers: { "List-Unsubscribe": "<https://example.com/changed>" },
  });
  let stored: { provider_idempotency_key: string; provider_payload_text: string } | null = null;
  const client = {
    rpc: async (_name: string, args: Record<string, unknown>) => {
      stored ??= {
        provider_idempotency_key: String(args.p_provider_idempotency_key),
        provider_payload_text: String(args.p_provider_payload_text),
      };
      return { data: stored, error: null };
    },
  };

  const first = await preparePulseDigestDelivery(client, {
    weekStart,
    email,
    claimToken: "11111111-1111-4111-8111-111111111111",
    providerIdempotencyKey: idempotencyKey,
    providerPayloadText: firstPayload,
  });
  const retry = await preparePulseDigestDelivery(client, {
    weekStart,
    email,
    claimToken: "22222222-2222-4222-8222-222222222222",
    providerIdempotencyKey: idempotencyKey,
    providerPayloadText: changedPayload,
  });

  assert.equal(first.ok, true);
  assert.equal(retry.ok, true);
  if (!first.ok || !retry.ok) return;
  assert.equal(retry.delivery.providerPayloadText, firstPayload);
  assert.equal(retry.delivery.providerPayloadText, first.delivery.providerPayloadText);
  assert.notEqual(retry.delivery.providerPayloadText, changedPayload);
});

test("Pulse provider requests have a hard timeout and preserve exact request bytes", async () => {
  const payload = buildPulseDigestProviderPayloadText({
    email: "one@example.com",
    fromAddress: "Pulse <pulse@example.com>",
    subject: "subject",
    html: "<p>exact</p>",
    headers: {},
  });
  let observedBody: BodyInit | null | undefined;
  const result = await sendPreparedPulseDigest(
    "test-key",
    {
      providerIdempotencyKey: pulseDigestIdempotencyKey("2026-07-13", "one@example.com"),
      providerPayloadText: payload,
    },
    {
      timeoutMs: 10,
      fetchImpl: async (_url, init) => {
        observedBody = init?.body;
        return await new Promise<Response>((_resolve, reject) => {
          const keepAlive = setInterval(() => undefined, 1_000);
          init?.signal?.addEventListener("abort", () => {
            clearInterval(keepAlive);
            reject(init.signal?.reason);
          }, { once: true });
        });
      },
    },
  );

  assert.equal(observedBody, payload);
  assert.deepEqual(result, {
    success: false,
    errorMessage: "email_provider_timeout",
  });
});

test("Pulse completion requires claim ownership to be durably updated", async () => {
  const completed = await completePulseDigestRecipients(
    { rpc: async () => ({ data: 1, error: null }) },
    {
      weekStart: "2026-07-13",
      emails: ["ONE@example.com"],
      claimToken: "11111111-1111-4111-8111-111111111111",
      success: true,
    },
  );
  const staleClaim = await completePulseDigestRecipients(
    { rpc: async () => ({ data: 0, error: null }) },
    {
      weekStart: "2026-07-13",
      emails: ["one@example.com"],
      claimToken: "22222222-2222-4222-8222-222222222222",
      success: true,
    },
  );

  assert.equal(completed, true);
  assert.equal(staleClaim, false);
});

test("Pulse provider idempotency key is stable per normalized recipient and week", () => {
  assert.equal(
    pulseDigestIdempotencyKey("2026-07-13", " One@Example.com "),
    pulseDigestIdempotencyKey("2026-07-13", "one@example.com"),
  );
  assert.notEqual(
    pulseDigestIdempotencyKey("2026-07-13", "one@example.com"),
    pulseDigestIdempotencyKey("2026-07-20", "one@example.com"),
  );
});
