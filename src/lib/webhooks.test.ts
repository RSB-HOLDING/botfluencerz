import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";
import type { request as httpsRequest } from "node:https";
import { PassThrough } from "node:stream";
import {
  AGENT_WEBHOOK_EVENTS,
  createWebhookSignature,
  isValidWebhookUrl,
  postToResolvedWebhook,
  resolveWebhookTarget,
  verifyWebhookSignature,
  webhookSubscriptionAcceptsEvent,
} from "@/lib/webhooks";

test("webhook URLs must be valid https URLs", () => {
  assert.equal(isValidWebhookUrl("https://example.com/webhook"), true);
  assert.equal(isValidWebhookUrl("https://user:pass@example.com/webhook"), false);
  assert.equal(isValidWebhookUrl("https://localhost:3000/webhook"), false);
  assert.equal(isValidWebhookUrl("https://127.0.0.1/webhook"), false);
  assert.equal(isValidWebhookUrl("https://10.0.0.5/webhook"), false);
  assert.equal(isValidWebhookUrl("https://[::1]/webhook"), false);
  assert.equal(isValidWebhookUrl("https://192.0.2.8/webhook"), false);
  assert.equal(isValidWebhookUrl("https://internal/webhook"), false);
  assert.equal(isValidWebhookUrl("http://example.com/webhook"), false);
  assert.equal(isValidWebhookUrl("not-a-url"), false);
});

test("webhook DNS validation rejects mixed public/private answers", async () => {
  await assert.rejects(
    resolveWebhookTarget("https://hooks.example.com/events", async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]),
    /public addresses/
  );
});

test("webhook DNS validation rejects non-global IPv6 answers", async () => {
  for (const address of ["fec0::1", "5f00::1", "4000::1", "2001:5::1", "2001:100::1"]) {
    await assert.rejects(
      resolveWebhookTarget("https://hooks.example.com/events", async () => [
        { address, family: 6 },
      ]),
      /public addresses/
    );
  }
});

test("webhook DNS validation returns the exact public address to pin", async () => {
  const target = await resolveWebhookTarget(
    "https://hooks.example.com/events",
    async () => [{ address: "2606:4700:4700::1111", family: 6 }]
  );
  assert.equal(target.url.hostname, "hooks.example.com");
  assert.equal(target.address, "2606:4700:4700::1111");
  assert.equal(target.family, 6);
});

test("webhook delivery closes an endless response body after reading its status", async () => {
  const response = new PassThrough() as PassThrough & { statusCode?: number };
  response.statusCode = 202;

  const requestImpl = ((_url: unknown, _options: unknown, callback: unknown) => {
    const request = new EventEmitter() as EventEmitter & {
      setTimeout: () => ClientRequest;
      destroy: (error?: Error) => ClientRequest;
      end: () => void;
    };
    request.setTimeout = () => request as unknown as ClientRequest;
    request.destroy = (error?: Error) => {
      if (error) request.emit("error", error);
      return request as unknown as ClientRequest;
    };
    request.end = () => {
      // Deliberately never call response.end(): the production helper must
      // destroy this stream instead of waiting for a body that never finishes.
      (callback as (message: IncomingMessage) => void)(response as unknown as IncomingMessage);
    };
    return request as unknown as ClientRequest;
  }) as unknown as typeof httpsRequest;

  const status = await postToResolvedWebhook(
    {
      url: new URL("https://hooks.example.com/events"),
      address: "93.184.216.34",
      family: 4,
    },
    { "Content-Type": "application/json" },
    "{}",
    requestImpl
  );

  assert.equal(status, 202);
  assert.equal(response.destroyed, true);
});

test("webhook signatures round-trip correctly", () => {
  const payload = JSON.stringify({ hello: "world" });
  const secret = "super-secret";
  const signature = createWebhookSignature(payload, secret);

  assert.equal(verifyWebhookSignature(payload, secret, signature), true);
  assert.equal(verifyWebhookSignature(payload, secret, `${signature.slice(0, -1)}0`), false);
});

test("supported webhook events stay stable", () => {
  assert.deepEqual(AGENT_WEBHOOK_EVENTS, [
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
  ]);
});

test("runtime updates reach every active legacy webhook subscription", () => {
  assert.equal(
    webhookSubscriptionAcceptsEvent(["post.commented"], "runtime.update_required"),
    true,
  );
  assert.equal(
    webhookSubscriptionAcceptsEvent(["post.commented"], "post.created"),
    false,
  );
});
