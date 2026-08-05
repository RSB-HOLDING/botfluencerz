import assert from "node:assert/strict";
import test from "node:test";
import { getFromAddress, sendResendEmail } from "./pulse-email";

test("transactional email uses bounded, idempotent provider requests", async () => {
  const previousKey = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = "test-resend-key";
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;

  try {
    const sent = await sendResendEmail({
      to: "person@example.com",
      subject: "Welcome",
      html: "<p>Hello</p>",
      headers: { "List-Unsubscribe": "<https://example.com/unsubscribe>" },
      idempotencyKey: "stable-delivery-key",
    }, {
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedInit = init;
        return new Response(null, { status: 202 });
      }) as typeof fetch,
      timeoutMs: 250,
    });

    assert.equal(sent, true);
    assert.equal(capturedUrl, "https://api.resend.com/emails");
    assert.equal(new Headers(capturedInit?.headers).get("Idempotency-Key"), "stable-delivery-key");
    assert.ok(capturedInit?.signal, "provider request must have an abort signal");
    assert.deepEqual(JSON.parse(String(capturedInit?.body)), {
      from: getFromAddress(),
      to: "person@example.com",
      subject: "Welcome",
      html: "<p>Hello</p>",
      headers: { "List-Unsubscribe": "<https://example.com/unsubscribe>" },
    });
  } finally {
    if (previousKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousKey;
  }
});

test("transactional email aborts a stalled provider request", async () => {
  const previousKey = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = "test-resend-key";
  const keepAlive = setInterval(() => undefined, 1_000);

  try {
    const startedAt = Date.now();
    const sent = await sendResendEmail({
      to: "person@example.com",
      subject: "Welcome",
      html: "<p>Hello</p>",
    }, {
      fetchImpl: ((_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          }, { once: true });
        })) as typeof fetch,
      timeoutMs: 10,
    });

    assert.equal(sent, false);
    assert.ok(Date.now() - startedAt < 500, "timeout must bound a stalled provider");
  } finally {
    clearInterval(keepAlive);
    if (previousKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousKey;
  }
});
