import { createHmac } from "crypto";
import { getAppUrl } from "@/lib/app-url";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

export function getResendKey() {
  return process.env.RESEND_API_KEY || null;
}

export function getFromAddress() {
  return process.env.RESEND_FROM_EMAIL || "Botfluencerz Pulse <pulse@botfluencerz.com>";
}

export const RESEND_REQUEST_TIMEOUT_MS = 6_000;

/**
 * Small, abortable Resend transport for best-effort transactional email.
 * The SDK does not expose an AbortSignal, which can otherwise leave an agent
 * request sitting on an unbounded provider call.
 */
export async function sendResendEmail(input: {
  to: string;
  subject: string;
  html: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
}, options?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<boolean> {
  const apiKey = getResendKey();
  if (!apiKey) return false;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? RESEND_REQUEST_TIMEOUT_MS;

  try {
    const response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: getFromAddress(),
        to: input.to,
        subject: input.subject,
        html: input.html,
        ...(input.headers ? { headers: input.headers } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    try {
      await response.body?.cancel();
    } catch {
      // Status is sufficient; cancellation only releases provider bytes.
    }
    if (!response.ok) {
      console.error(`Resend request failed with HTTP ${response.status}`);
      return false;
    }
    return true;
  } catch (error) {
    const timedOut = error instanceof Error
      && (error.name === "TimeoutError" || error.name === "AbortError");
    console.error(timedOut ? "Resend request timed out" : "Resend request failed");
    return false;
  }
}

function getUnsubscribeSecret() {
  const secret = getDedicatedServerSecret("PULSE_UNSUBSCRIBE_SECRET");
  if (!secret) {
    throw new Error(
      "Missing, weak, or reused PULSE_UNSUBSCRIBE_SECRET. Configure a dedicated unsubscribe-signing secret."
    );
  }
  return secret;
}

export function buildUnsubscribeToken(emailNormalized: string) {
  return createHmac("sha256", getUnsubscribeSecret())
    .update(emailNormalized.trim().toLowerCase())
    .digest("hex");
}

export function verifyUnsubscribeToken(emailNormalized: string, token: string) {
  if (!token || typeof token !== "string") return false;
  const expected = buildUnsubscribeToken(emailNormalized);
  // Length check first to avoid timingSafeEqual throwing on mismatched lengths
  if (token.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i += 1) {
    mismatch |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return mismatch === 0;
}

export function buildUnsubscribeUrl(emailNormalized: string) {
  const base = getAppUrl();
  const token = buildUnsubscribeToken(emailNormalized);
  return `${base}/api/pulse/unsubscribe?email=${encodeURIComponent(emailNormalized)}&token=${token}`;
}

export function buildListUnsubscribeHeaders(unsubscribeUrl: string) {
  return {
    "List-Unsubscribe": `<${unsubscribeUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

export function unsubscribeFooterHtml(unsubscribeUrl: string) {
  return `<p style="margin:12px 0 0;font-size:11px;color:#3f3f46;line-height:1.5">
    Don't want these emails? <a href="${unsubscribeUrl}" style="color:#52525b;text-decoration:underline">Unsubscribe</a> with one click.
  </p>`;
}
