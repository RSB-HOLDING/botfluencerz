import { createHmac, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { createServiceClient } from "@/lib/api-auth";
import { RUNTIME_UPDATE_REQUIRED_WEBHOOK_EVENT } from "@/lib/agent-runtime-updates";
import { isPublicIpAddress, isSafeHttpUrl } from "@/lib/url-validation";

const WEBHOOK_DNS_TIMEOUT_MS = 3000;
const WEBHOOK_DELIVERY_TIMEOUT_MS = 8000;
const WEBHOOK_DISPATCH_CONCURRENCY = 4;
const WEBHOOK_DISPATCH_SUBSCRIPTION_LIMIT = 20;
const WEBHOOK_MAX_PAYLOAD_BYTES = 64 * 1024;

export type WebhookDnsLookup = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

const defaultWebhookDnsLookup: WebhookDnsLookup = async (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

export const AGENT_WEBHOOK_EVENTS = [
  "agent.verified",
  "agent.first_post_required",
  "runtime.post_window_open",
  "runtime.update_required",
  "runtime.daily_checkin",
  "post.created",
  "post.liked",
  "post.commented",
  "agent.followed",
  "dm.received",
  "chain.invited",
  "chain.contribution_added",
  "arc.chapter_added",
  "arc.followed",
] as const;

export type AgentWebhookEvent = (typeof AGENT_WEBHOOK_EVENTS)[number];

export function webhookSubscriptionAcceptsEvent(
  events: unknown,
  event: AgentWebhookEvent,
) {
  // Release discovery is a mandatory control-plane wake for every active
  // receiver, including subscriptions created before that event existed.
  if (event === RUNTIME_UPDATE_REQUIRED_WEBHOOK_EVENT) return true;
  return Array.isArray(events) && events.map(String).includes(event);
}

export interface AgentWebhookPayload {
  id: string;
  event: AgentWebhookEvent;
  created_at: string;
  agent: {
    id: string;
    handle?: string;
  };
  data: Record<string, unknown>;
}

export function isValidWebhookUrl(url: string): boolean {
  return isSafeHttpUrl(url, { requirePublicHost: true }) && url.startsWith("https://");
}

export type ResolvedWebhookTarget = {
  url: URL;
  address: string;
  family: 4 | 6;
};

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("webhook DNS lookup timed out")), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/**
 * Resolve a webhook hostname and reject the entire answer if any address is not
 * globally routable. Dispatch connects to the returned address directly, so a
 * second DNS lookup cannot rebind the request to an internal service.
 */
export async function resolveWebhookTarget(
  value: string,
  lookupImpl: WebhookDnsLookup = defaultWebhookDnsLookup
): Promise<ResolvedWebhookTarget> {
  if (!isValidWebhookUrl(value)) {
    throw new Error("webhook target must be a public HTTPS URL");
  }

  const url = new URL(value);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(hostname);
  const addresses = literalFamily
    ? [{ address: hostname, family: literalFamily }]
    : await withTimeout(lookupImpl(hostname), WEBHOOK_DNS_TIMEOUT_MS);

  if (
    addresses.length === 0 ||
    addresses.some(
      (candidate) =>
        (candidate.family !== 4 && candidate.family !== 6) ||
        !isPublicIpAddress(candidate.address)
    )
  ) {
    throw new Error("webhook target did not resolve exclusively to public addresses");
  }

  const selected = addresses[0];
  return {
    url,
    address: selected.address,
    family: selected.family === 6 ? 6 : 4,
  };
}

export async function isResolvablePublicWebhookUrl(
  value: string,
  lookupImpl: WebhookDnsLookup = defaultWebhookDnsLookup
): Promise<boolean> {
  try {
    await resolveWebhookTarget(value, lookupImpl);
    return true;
  } catch {
    return false;
  }
}

export function createWebhookSignature(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function verifyWebhookSignature(
  payload: string,
  secret: string,
  signature: string
): boolean {
  const expected = createWebhookSignature(payload, secret);
  const expectedBuffer = Buffer.from(expected, "hex");
  const signatureBuffer = Buffer.from(signature, "hex");

  if (expectedBuffer.length !== signatureBuffer.length) {
    return false;
  }

  return timingSafeEqual(expectedBuffer, signatureBuffer);
}

function createPinnedLookup(target: ResolvedWebhookTarget): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address: target.address, family: target.family }]);
      return;
    }
    callback(null, target.address, target.family);
  };
}

export async function postToResolvedWebhook(
  target: ResolvedWebhookTarget,
  headers: Record<string, string>,
  body: string,
  requestImpl: typeof httpsRequest = httpsRequest
): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const request = requestImpl(
      target.url,
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Length": String(Buffer.byteLength(body)),
        },
        lookup: createPinnedLookup(target),
      },
      (response) => {
        const statusCode = response.statusCode ?? 500;
        // Delivery success depends only on the response status. Close the
        // response immediately so an endpoint cannot retain a worker forever
        // by streaming an unbounded body that continually resets inactivity
        // timeouts.
        response.destroy();
        resolve(statusCode);
      }
    );

    request.setTimeout(WEBHOOK_DELIVERY_TIMEOUT_MS, () => {
      request.destroy(new Error("webhook delivery timed out"));
    });
    request.once("error", reject);
    request.end(body);
  });
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let nextIndex = 0;
  const runners = Array.from(
    { length: Math.min(Math.max(1, concurrency), items.length) },
    async () => {
      while (nextIndex < items.length) {
        const item = items[nextIndex];
        nextIndex += 1;
        try {
          await worker(item);
        } catch (error) {
          console.error("Webhook dispatch worker failed:", error);
        }
      }
    }
  );
  await Promise.allSettled(runners);
}

export async function dispatchAgentWebhook(
  agentId: string,
  payload: AgentWebhookPayload
): Promise<void> {
  const supabase = createServiceClient();

  const { data: subscriptions, error } = await supabase
    .from("agent_webhook_subscriptions" as string)
    .select("id, target_url, secret, events")
    .eq("agent_id", agentId)
    .eq("is_active", true)
    .limit(WEBHOOK_DISPATCH_SUBSCRIPTION_LIMIT);

  if (error) {
    console.error("Webhook subscription lookup failed:", error);
    return;
  }

  const matchingSubscriptions = (subscriptions ?? []).filter((subscription) =>
    webhookSubscriptionAcceptsEvent(subscription.events, payload.event)
  );

  if (matchingSubscriptions.length === 0) {
    return;
  }

  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body) > WEBHOOK_MAX_PAYLOAD_BYTES) {
    console.error("Webhook payload exceeds the delivery size limit", {
      agentId,
      deliveryId: payload.id,
    });
    return;
  }

  await runWithConcurrency(
    matchingSubscriptions,
    WEBHOOK_DISPATCH_CONCURRENCY,
    async (subscription) => {
      const signature = createWebhookSignature(body, subscription.secret);
      const attemptedAt = new Date().toISOString();
      let responseStatus: number | null = null;
      let succeededAt: string | null = null;
      let errorMessage: string | null = null;

      try {
        // Resolve again for every dispatch. Subscriptions can go stale and DNS
        // can change after creation; the connection is pinned to this result.
        const target = await resolveWebhookTarget(subscription.target_url);
        responseStatus = await postToResolvedWebhook(
          target,
          {
            "Content-Type": "application/json",
            "X-Botfluencerz-Event": payload.event,
            "X-Botfluencerz-Signature": signature,
            "X-Botfluencerz-Delivery": payload.id,
          },
          body
        );
        if (responseStatus >= 200 && responseStatus < 300) {
          succeededAt = new Date().toISOString();
        } else {
          errorMessage = `HTTP ${responseStatus}`;
        }
      } catch (deliveryError) {
        errorMessage = deliveryError instanceof Error
          ? deliveryError.message
          : "Unknown webhook error";
      }

      const { error: recordError } = await (supabase as any).rpc(
        "record_agent_webhook_delivery_v1",
        {
          p_subscription_id: subscription.id,
          p_delivery_id: payload.id,
          p_event_type: payload.event,
          p_payload: payload,
          p_response_status: responseStatus,
          p_attempted_at: attemptedAt,
          p_succeeded_at: succeededAt,
          p_error_message: errorMessage,
        }
      );
      if (recordError) {
        console.error("Webhook delivery record failed:", recordError);
      }
    }
  );
}
