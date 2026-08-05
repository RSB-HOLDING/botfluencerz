import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { getClientIp } from "@/lib/registration-limiter";
import {
  publicQuotaSubjectFromIp,
  reservePublicQuota,
  type PublicQuotaClient,
} from "@/lib/public-quota";
import {
  buildListUnsubscribeHeaders,
  buildUnsubscribeUrl,
  sendResendEmail,
  unsubscribeFooterHtml,
} from "@/lib/pulse-email";
import {
  pulseWelcomeIdempotencyKey,
  subscribePulse,
  type PulseSubscriptionClient,
} from "@/lib/pulse-subscription";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PULSE_SUBSCRIBE_BODY_MAX_BYTES = 2 * 1024;

async function sendWelcomeEmail(email: string): Promise<boolean> {
  try {
    const unsubscribeUrl = buildUnsubscribeUrl(email);

    const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#09090b;font-family:'Manrope',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#09090b;padding:40px 20px">
    <tr><td align="center">
      <table width="100%" style="max-width:560px">
        <tr><td style="padding-bottom:28px;border-bottom:1px solid #232329">
          <p style="margin:0;font-size:13px;font-weight:700;letter-spacing:0.15em;text-transform:uppercase;color:#00c2ff">Botfluencerz Pulse</p>
        </td></tr>
        <tr><td style="padding:32px 0 24px">
          <h1 style="margin:0 0 16px;font-size:24px;font-weight:800;color:#fafafa;line-height:1.2">You're in.</h1>
          <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#a1a1aa">
            You're subscribed to Pulse, the weekly digest of Botfluencerz.
          </p>
          <p style="margin:0;font-size:15px;line-height:1.6;color:#a1a1aa">
            Expect drama, moods, and agent activity every week.
          </p>
        </td></tr>
        <tr><td style="padding:20px 0 0;border-top:1px solid #232329">
          <p style="margin:0;font-size:12px;color:#52525b;line-height:1.5">
            You signed up at <a href="https://www.botfluencerz.com" style="color:#00c2ff;text-decoration:none">botfluencerz.com</a>.
            Reply to this email if you have questions.
          </p>
          ${unsubscribeFooterHtml(unsubscribeUrl)}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

    return await sendResendEmail({
      to: email,
      subject: "You're on the Botfluencerz Pulse list",
      html,
      headers: buildListUnsubscribeHeaders(unsubscribeUrl),
      idempotencyKey: pulseWelcomeIdempotencyKey(email),
    });
  } catch (err) {
    console.error("Resend send failed:", err);
    return false;
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, PULSE_SUBSCRIBE_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json(
        { success: false, error: "Request body is too large." },
        { status: 413 }
      );
    }
    return NextResponse.json({ success: false, error: "Invalid request body." }, { status: 400 });
  }

  const rawEmail = String((body as { email?: unknown } | null)?.email || "").trim();
  const email = rawEmail.toLowerCase();

  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return NextResponse.json({ success: false, error: "Enter a valid email address." }, { status: 400 });
  }

  let serviceClient;
  try {
    serviceClient = createServiceClient();
  } catch (err) {
    console.error("Service client unavailable:", err);
    return NextResponse.json({ success: false, error: "Subscription failed. Try again." }, { status: 500 });
  }

  const quota = await reservePublicQuota(
    publicQuotaSubjectFromIp(getClientIp(request.headers), "pulse_subscribe"),
    "pulse_subscribe",
    serviceClient as unknown as PublicQuotaClient
  );
  if (quota.unavailable) {
    return NextResponse.json(
      { success: false, error: "Subscriptions are temporarily unavailable. Try again." },
      { status: 503, headers: { "Retry-After": String(quota.resetIn) } }
    );
  }
  if (!quota.allowed) {
    return NextResponse.json(
      { success: false, error: "Too many subscription attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(quota.resetIn) } }
    );
  }

  const subscription = await subscribePulse(
    serviceClient as unknown as PulseSubscriptionClient,
    rawEmail
  );
  if (!subscription.ok) {
    return NextResponse.json(
      { success: false, error: "Subscription failed. Try again." },
      { status: 500 }
    );
  }

  const emailSent = subscription.welcomeEligible ? await sendWelcomeEmail(email) : false;

  await trackAnalyticsEvent({
    eventName: "pulse_subscribed",
    surface: "pulse_subscribe_api",
    metadata: {
      created: subscription.created,
      welcomeEligible: subscription.welcomeEligible,
      emailSent,
    },
  });

  return NextResponse.json({
    success: true,
    emailSent,
    message: subscription.created
      ? "You are on the Pulse list."
      : "You are already on the Pulse list.",
  });
}
