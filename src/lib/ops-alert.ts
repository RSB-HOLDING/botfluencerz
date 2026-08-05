// Best-effort operational alerting for Botfluencerz crons.
//
// Mirrors the alert path used by scripts/botfluencerz-health-monitor.ts: a short
// message is POSTed to BOTFLUENCERZ_ALERT_WEBHOOK_URL so an operator gets a
// signal when a cron run fails instead of failing silently.
//
// This is intentionally fire-and-forget. It NEVER throws and NEVER blocks the
// caller in a way that affects the response: if the env var is unset or the POST
// fails (network error, timeout, non-2xx), the failure is swallowed. The caller
// should `await` it only so it completes before the serverless function exits.

const ALERT_PREFIX = "[botfluencerz cron] ";
const MAX_MESSAGE_LENGTH = 1800;
const REQUEST_TIMEOUT_MS = 8_000;

export async function alertOps(message: string): Promise<void> {
  const webhookUrl = process.env.BOTFLUENCERZ_ALERT_WEBHOOK_URL;
  if (!webhookUrl) return;

  const content = `${ALERT_PREFIX}${message}`.slice(0, MAX_MESSAGE_LENGTH);

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // Alert best-effort only — never let alerting failures surface to the caller.
  }
}
