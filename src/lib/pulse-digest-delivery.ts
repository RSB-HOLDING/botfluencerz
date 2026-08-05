import { createHash } from "node:crypto";

export const PULSE_DIGEST_BATCH_SIZE = 25;
export const PULSE_DIGEST_SEND_CONCURRENCY = 5;
export const PULSE_DIGEST_SEND_TIMEOUT_MS = 6_000;
export const PULSE_DIGEST_FUNCTION_BUDGET_MS = 60_000;
export const PULSE_DIGEST_NON_SEND_RESERVE_MS = 20_000;
export const PULSE_DIGEST_LEASE_SECONDS = 2 * 60;
export const PULSE_DIGEST_RETRY_SLOTS = 5;
export const PULSE_DIGEST_FRESH_SLOTS =
  PULSE_DIGEST_BATCH_SIZE - PULSE_DIGEST_RETRY_SLOTS;
export const PULSE_DIGEST_MAX_ATTEMPTS = 5;
export const PULSE_DIGEST_RETRY_BASE_SECONDS = 15 * 60;
export const PULSE_DIGEST_RETRY_MAX_SECONDS = 2 * 60 * 60;
export const PULSE_DIGEST_PROVIDER_IDEMPOTENCY_SECONDS = 24 * 60 * 60;
export const PULSE_DIGEST_PROVIDER_SAFETY_SECONDS = 60 * 60;
export const PULSE_DIGEST_SAFE_PROVIDER_RETRY_SECONDS =
  PULSE_DIGEST_PROVIDER_IDEMPOTENCY_SECONDS
  - PULSE_DIGEST_PROVIDER_SAFETY_SECONDS;
export const PULSE_DIGEST_DRAIN_INVOCATIONS_PER_WEEK = 7 * 15 * 6;
export const PULSE_DIGEST_WEEKLY_CAPACITY =
  PULSE_DIGEST_BATCH_SIZE * PULSE_DIGEST_DRAIN_INVOCATIONS_PER_WEEK;
export const PULSE_DIGEST_GUARANTEED_FRESH_WEEKLY_CAPACITY =
  PULSE_DIGEST_FRESH_SLOTS * PULSE_DIGEST_DRAIN_INVOCATIONS_PER_WEEK;
export const PULSE_DIGEST_RETRY_DRAIN_CAPACITY_PER_DAY =
  PULSE_DIGEST_RETRY_SLOTS * 15 * 6;
export const PULSE_DIGEST_WORST_CASE_SEND_MS =
  Math.ceil(PULSE_DIGEST_BATCH_SIZE / PULSE_DIGEST_SEND_CONCURRENCY)
  * PULSE_DIGEST_SEND_TIMEOUT_MS;

type PulseDigestRpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type PulseDigestSnapshot = {
  weekStart: string;
  fromAddress: string;
  subject: string;
  htmlTemplate: string;
};

export type PreparedPulseDigestDelivery = {
  providerIdempotencyKey: string;
  providerPayloadText: string;
};

export type ClaimedPulseDigestRecipient = {
  email: string;
  weekStart: string;
};

export type PulseDigestDeliveryStatus =
  | "reserved"
  | "retryable"
  | "sent"
  | "exhausted";

/** Mirrors the durable SQL retry policy for diagnostics and capacity checks. */
export function pulseDigestRetryDelaySeconds(attemptCount: number): number | null {
  if (
    !Number.isInteger(attemptCount)
    || attemptCount < 1
    || attemptCount >= PULSE_DIGEST_MAX_ATTEMPTS
  ) {
    return null;
  }
  return Math.min(
    PULSE_DIGEST_RETRY_MAX_SECONDS,
    PULSE_DIGEST_RETRY_BASE_SECONDS * 2 ** (attemptCount - 1),
  );
}

export function normalizePulseDigestEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function pulseDigestIdempotencyKey(weekStart: string, email: string): string {
  const recipientHash = createHash("sha256")
    .update(normalizePulseDigestEmail(email))
    .digest("hex")
    .slice(0, 40);
  return `pulse-digest-${weekStart}-${recipientHash}`;
}

export function pulseDigestWeekLabel(weekStart: string): string {
  const date = new Date(`${weekStart}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== weekStart) {
    throw new Error("Invalid Pulse digest week start");
  }
  return date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

export function previousPulseDigestWeekStart(weekStart: string): string {
  const date = new Date(`${weekStart}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== weekStart) {
    throw new Error("Invalid Pulse digest week start");
  }
  date.setUTCDate(date.getUTCDate() - 7);
  return date.toISOString().slice(0, 10);
}

function firstRecord(value: unknown): Record<string, unknown> | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate && typeof candidate === "object" && !Array.isArray(candidate)
    ? candidate as Record<string, unknown>
    : null;
}

function parsedPulseDigestSnapshot(
  value: unknown,
  expectedWeekStart: string,
): PulseDigestSnapshot | null {
  const row = firstRecord(value);
  if (!row) return null;
  const snapshot = {
    weekStart: typeof row.week_start === "string" ? row.week_start : "",
    fromAddress: typeof row.from_address === "string" ? row.from_address : "",
    subject: typeof row.subject === "string" ? row.subject : "",
    htmlTemplate: typeof row.html_template === "string" ? row.html_template : "",
  };
  return snapshot.weekStart === expectedWeekStart
    && snapshot.fromAddress.length >= 3
    && snapshot.subject.length >= 1
    && snapshot.htmlTemplate.length >= 1
    ? snapshot
    : null;
}

function validProviderPayloadText(value: string, expectedEmail: string): boolean {
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return Boolean(
      parsed
      && typeof parsed === "object"
      && !Array.isArray(parsed)
      && parsed.to === normalizePulseDigestEmail(expectedEmail)
      && typeof parsed.from === "string"
      && parsed.from.length >= 3
      && typeof parsed.subject === "string"
      && parsed.subject.length > 0
      && typeof parsed.html === "string"
      && parsed.html.length > 0
      && parsed.headers
      && typeof parsed.headers === "object"
      && !Array.isArray(parsed.headers)
    );
  } catch {
    return false;
  }
}

export function buildPulseDigestProviderPayloadText(input: {
  email: string;
  fromAddress: string;
  subject: string;
  html: string;
  headers: Record<string, string>;
}): string {
  return JSON.stringify({
    from: input.fromAddress,
    to: normalizePulseDigestEmail(input.email),
    subject: input.subject,
    html: input.html,
    headers: input.headers,
  });
}

/** The first valid snapshot wins; all later batches reuse its exact content. */
export async function getOrCreatePulseDigestSnapshot(
  client: PulseDigestRpcClient,
  input: PulseDigestSnapshot
): Promise<{ ok: true; snapshot: PulseDigestSnapshot } | { ok: false }> {
  try {
    const { data, error } = await client.rpc("get_or_create_pulse_digest_snapshot_v2", {
      p_week_start: input.weekStart,
      p_from_address: input.fromAddress,
      p_subject: input.subject,
      p_html_template: input.htmlTemplate,
    });
    const snapshot = parsedPulseDigestSnapshot(data, input.weekStart);
    if (error || !snapshot) {
      console.error("Pulse digest snapshot failed:", error ?? "invalid result");
      return { ok: false };
    }
    return { ok: true, snapshot };
  } catch (error) {
    console.error("Pulse digest snapshot exception:", error);
    return { ok: false };
  }
}

/** Load an existing historical snapshot without fabricating rollover content. */
export async function getPulseDigestSnapshot(
  client: PulseDigestRpcClient,
  weekStart: string,
): Promise<{ ok: true; snapshot: PulseDigestSnapshot } | { ok: false }> {
  try {
    const { data, error } = await client.rpc("get_pulse_digest_snapshot_v2", {
      p_week_start: weekStart,
    });
    const snapshot = parsedPulseDigestSnapshot(data, weekStart);
    if (error || !snapshot) {
      console.error("Pulse digest historical snapshot failed:", error ?? "missing snapshot");
      return { ok: false };
    }
    return { ok: true, snapshot };
  } catch (error) {
    console.error("Pulse digest historical snapshot exception:", error);
    return { ok: false };
  }
}

/** Claim one bounded two-lane page across current and recoverable weeks. */
export async function claimPulseDigestBatch(
  client: PulseDigestRpcClient,
  weekStart: string,
  claimToken: string
): Promise<{ ok: boolean; claimed: ClaimedPulseDigestRecipient[] }> {
  try {
    const { data, error } = await client.rpc("claim_pulse_digest_batch_v3", {
      p_current_week_start: weekStart,
      p_claim_token: claimToken,
      p_batch_size: PULSE_DIGEST_BATCH_SIZE,
      p_retry_slots: PULSE_DIGEST_RETRY_SLOTS,
      p_lease_seconds: PULSE_DIGEST_LEASE_SECONDS,
    });
    if (error || !Array.isArray(data)) {
      console.error("Pulse digest batch claim failed:", error ?? "invalid result");
      return { ok: false, claimed: [] };
    }
    const claimed = data
      .map((row) => {
        if (row && typeof row === "object") {
          const candidate = row as {
            email_normalized?: unknown;
            week_start?: unknown;
          };
          const email = typeof candidate.email_normalized === "string"
            ? normalizePulseDigestEmail(candidate.email_normalized)
            : "";
          const claimedWeek = typeof candidate.week_start === "string"
            ? candidate.week_start
            : "";
          if (
            email
            && /^\d{4}-\d{2}-\d{2}$/.test(claimedWeek)
            && claimedWeek <= weekStart
          ) {
            return { email, weekStart: claimedWeek };
          }
        }
        return null;
      })
      .filter((recipient): recipient is ClaimedPulseDigestRecipient => recipient !== null);
    const uniqueKeys = new Set(
      claimed.map((recipient) => `${recipient.weekStart}:${recipient.email}`),
    );
    if (
      claimed.length !== data.length
      || uniqueKeys.size !== claimed.length
      || claimed.length > PULSE_DIGEST_BATCH_SIZE
    ) {
      console.error("Pulse digest batch claim exceeded its capacity contract");
      return { ok: false, claimed: [] };
    }
    return { ok: true, claimed };
  } catch (error) {
    console.error("Pulse digest batch claim exception:", error);
    return { ok: false, claimed: [] };
  }
}

/** Persist exact provider request bytes before any outbound send. */
export async function preparePulseDigestDelivery(
  client: PulseDigestRpcClient,
  input: {
    weekStart: string;
    email: string;
    claimToken: string;
    providerIdempotencyKey: string;
    providerPayloadText: string;
  }
): Promise<{ ok: true; delivery: PreparedPulseDigestDelivery } | { ok: false }> {
  try {
    const { data, error } = await client.rpc("prepare_pulse_digest_delivery_v2", {
      p_week_start: input.weekStart,
      p_email: normalizePulseDigestEmail(input.email),
      p_claim_token: input.claimToken,
      p_provider_idempotency_key: input.providerIdempotencyKey,
      p_provider_payload_text: input.providerPayloadText,
    });
    const row = firstRecord(data);
    const providerIdempotencyKey = row?.provider_idempotency_key;
    const providerPayloadText = row?.provider_payload_text;
    if (
      error
      || typeof providerIdempotencyKey !== "string"
      || providerIdempotencyKey !== pulseDigestIdempotencyKey(input.weekStart, input.email)
      || typeof providerPayloadText !== "string"
      || !validProviderPayloadText(providerPayloadText, input.email)
    ) {
      console.error("Pulse digest delivery preparation failed:", error ?? "invalid result");
      return { ok: false };
    }
    return {
      ok: true,
      delivery: { providerIdempotencyKey, providerPayloadText },
    };
  } catch (error) {
    console.error("Pulse digest delivery preparation exception:", error);
    return { ok: false };
  }
}

export async function sendPreparedPulseDigest(
  apiKey: string,
  delivery: PreparedPulseDigestDelivery,
  options?: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }
): Promise<{ success: boolean; errorMessage: string | null }> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? PULSE_DIGEST_SEND_TIMEOUT_MS;
  try {
    const response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": delivery.providerIdempotencyKey,
      },
      body: delivery.providerPayloadText,
      signal: AbortSignal.timeout(timeoutMs),
    });
    try {
      await response.body?.cancel();
    } catch {
      // The status is already available and response bytes are intentionally
      // ignored; cancellation is only resource cleanup.
    }
    return response.ok
      ? { success: true, errorMessage: null }
      : { success: false, errorMessage: `email_provider_http_${response.status}` };
  } catch (error) {
    const timedOut = error instanceof Error
      && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      success: false,
      errorMessage: timedOut ? "email_provider_timeout" : "email_provider_exception",
    };
  }
}

/**
 * Complete only rows still owned by this claim token. Failures are durably
 * backoff-scheduled by SQL and become exhausted after the bounded attempt cap.
 */
export async function completePulseDigestRecipients(
  client: PulseDigestRpcClient,
  input: {
    weekStart: string;
    emails: string[];
    claimToken: string;
    success: boolean;
    errorMessage?: string | null;
  }
): Promise<boolean> {
  const emails = [...new Set(input.emails.map(normalizePulseDigestEmail).filter(Boolean))];
  if (emails.length === 0) return true;

  try {
    const { data, error } = await client.rpc("complete_pulse_digest_recipients_v1", {
      p_week_start: input.weekStart,
      p_emails: emails,
      p_claim_token: input.claimToken,
      p_success: input.success,
      p_error_message: input.errorMessage?.slice(0, 500) ?? null,
    });
    if (error) {
      console.error("Pulse digest recipient completion failed:", error);
      return false;
    }
    const updated = Array.isArray(data) ? data[0] : data;
    return typeof updated === "number" && updated === emails.length;
  } catch (error) {
    console.error("Pulse digest recipient completion exception:", error);
    return false;
  }
}
