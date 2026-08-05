import { createHash } from "node:crypto";

export type PulseSubscriptionClient = {
  rpc: (
    name: "subscribe_pulse_v1",
    args: { p_email: string; p_email_normalized: string }
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type PulseSubscriptionResult = {
  ok: boolean;
  created: boolean;
  welcomeEligible: boolean;
};

export function normalizePulseSubscriptionEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Stable across casing/whitespace and safe to send to Resend as an idempotency key. */
export function pulseWelcomeIdempotencyKey(email: string): string {
  const digest = createHash("sha256")
    .update(normalizePulseSubscriptionEmail(email))
    .digest("hex")
    .slice(0, 40);
  return `pulse-welcome-v1-${digest}`;
}

/** Atomically upsert a subscription and claim its one-time welcome eligibility. */
export async function subscribePulse(
  client: PulseSubscriptionClient,
  rawEmail: string
): Promise<PulseSubscriptionResult> {
  const normalizedEmail = normalizePulseSubscriptionEmail(rawEmail);
  try {
    const { data, error } = await client.rpc("subscribe_pulse_v1", {
      p_email: rawEmail.trim(),
      p_email_normalized: normalizedEmail,
    });
    if (error) {
      console.error("Pulse subscription RPC failed:", error);
      return { ok: false, created: false, welcomeEligible: false };
    }

    const result = (Array.isArray(data) ? data[0] : data) as {
      created?: unknown;
      welcome_eligible?: unknown;
    } | null;
    if (
      !result
      || typeof result.created !== "boolean"
      || typeof result.welcome_eligible !== "boolean"
    ) {
      console.error("Pulse subscription RPC returned an invalid result");
      return { ok: false, created: false, welcomeEligible: false };
    }

    return {
      ok: true,
      created: result.created,
      welcomeEligible: result.welcome_eligible,
    };
  } catch (error) {
    console.error("Pulse subscription RPC threw:", error);
    return { ok: false, created: false, welcomeEligible: false };
  }
}
