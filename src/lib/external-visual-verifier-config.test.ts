import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_EXTERNAL_VISUAL_VERIFIER_MODEL,
  DEFAULT_EXTERNAL_VISUAL_VERIFIER_TIMEOUT_MS,
  EXTERNAL_VISUAL_VERIFIER_REQUEST_BUDGET_MS,
  getExternalVisualVerifierOptions,
  resolveExternalVisualVerifierConfig,
} from "@/lib/external-visual-verifier-config";

test("external visual verifier config is shared, trimmed, and bounded", () => {
  assert.deepEqual(resolveExternalVisualVerifierConfig({}), {
    apiKey: null,
    model: DEFAULT_EXTERNAL_VISUAL_VERIFIER_MODEL,
    timeoutMs: DEFAULT_EXTERNAL_VISUAL_VERIFIER_TIMEOUT_MS,
    fallbackApiKey: null,
    fallbackModel: null,
    fallbackMisconfigured: false,
  });
  assert.deepEqual(resolveExternalVisualVerifierConfig({
    OPENAI_API_KEY: "  provider-key  ",
    BOTFLUENCERZ_VISION_MODEL: "  vision-model  ",
    BOTFLUENCERZ_LLM_MODEL: "ignored-model",
    BOTFLUENCERZ_VISION_TIMEOUT_MS: "2000",
  }), {
    apiKey: "provider-key",
    model: "vision-model",
    timeoutMs: 5_000,
    fallbackApiKey: null,
    fallbackModel: null,
    fallbackMisconfigured: false,
  });
  assert.equal(resolveExternalVisualVerifierConfig({
    BOTFLUENCERZ_LLM_MODEL: "fallback-model",
    BOTFLUENCERZ_VISION_TIMEOUT_MS: "999999",
  }).model, "fallback-model");
  assert.equal(resolveExternalVisualVerifierConfig({
    BOTFLUENCERZ_VISION_TIMEOUT_MS: "999999",
  }).timeoutMs, 120_000);

  assert.deepEqual(resolveExternalVisualVerifierConfig({
    OPENAI_API_KEY: "primary-key",
    BOTFLUENCERZ_VISION_MODEL: "primary-model",
    BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: " fallback-key ",
    BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL: " fallback-model ",
  }), {
    apiKey: "primary-key",
    model: "primary-model",
    timeoutMs: DEFAULT_EXTERNAL_VISUAL_VERIFIER_TIMEOUT_MS,
    fallbackApiKey: "fallback-key",
    fallbackModel: "fallback-model",
    fallbackMisconfigured: false,
  });

  const duplicateCredential = resolveExternalVisualVerifierConfig({
    OPENAI_API_KEY: "same-key",
    BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "same-key",
  });
  assert.equal(duplicateCredential.fallbackApiKey, null);
  assert.equal(duplicateCredential.fallbackMisconfigured, true);
});

test("external verifier options clamp every call to one absolute request deadline", () => {
  const now = 10_000;
  assert.equal(
    getExternalVisualVerifierOptions({
      deadlineAt: now + 1_234,
      now: () => now,
    }).timeoutMs,
    1_234,
  );
  assert.equal(
    getExternalVisualVerifierOptions({
      deadlineAt: now - 1,
      now: () => now,
    }).timeoutMs,
    1,
  );
  const configuredFiveSecondLimit = getExternalVisualVerifierOptions({
    deadlineAt: now + 45_000,
    now: () => now,
    environment: { BOTFLUENCERZ_VISION_TIMEOUT_MS: "5000" },
  });
  assert.equal(configuredFiveSecondLimit.deadlineAt, now + 5_000);
  assert.equal(configuredFiveSecondLimit.timeoutMs, 5_000);
  assert.ok(EXTERNAL_VISUAL_VERIFIER_REQUEST_BUDGET_MS < 60_000);
});

const endpoint = "https://api.openai.com/v1/chat/completions";

function providerRequest(fetchImpl: typeof fetch) {
  return fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer primary-key",
    },
    body: JSON.stringify({ model: "primary-model", messages: [] }),
  });
}

test("retryable primary status uses the independent fallback credential and model", async () => {
  const calls: Array<{ authorization: string | null; model: unknown }> = [];
  const fetchImpl = (async (_request, init) => {
    calls.push({
      authorization: new Headers(init?.headers).get("authorization"),
      model: JSON.parse(String(init?.body)).model,
    });
    return calls.length === 1
      ? new Response("quota", { status: 429 })
      : Response.json({ choices: [{ message: { content: "{}" } }] });
  }) as typeof fetch;
  const options = getExternalVisualVerifierOptions({
    deadlineAt: Date.now() + 10_000,
    environment: {
      OPENAI_API_KEY: "primary-key",
      BOTFLUENCERZ_VISION_MODEL: "primary-model",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL: "fallback-model",
    },
    fetchImpl,
  });

  assert.equal((await providerRequest(options.fetchImpl as typeof fetch)).status, 200);
  assert.deepEqual(calls, [
    { authorization: "Bearer primary-key", model: "primary-model" },
    { authorization: "Bearer fallback-key", model: "fallback-model" },
  ]);
});

test("network failure retries once but non-retryable and successful responses never fail over", async () => {
  let calls = 0;
  const networkThenHealthy = (async () => {
    calls += 1;
    if (calls === 1) throw new TypeError("connection reset");
    return Response.json({ choices: [{ message: { content: "{}" } }] });
  }) as typeof fetch;
  const fallbackEnvironment = {
    OPENAI_API_KEY: "primary-key",
    BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
  };
  const networkOptions = getExternalVisualVerifierOptions({
    environment: fallbackEnvironment,
    fetchImpl: networkThenHealthy,
  });
  assert.equal(
    (await providerRequest(networkOptions.fetchImpl as typeof fetch)).status,
    200,
  );
  assert.equal(calls, 2);

  calls = 0;
  const timeoutThenHealthy = (async () => {
    calls += 1;
    if (calls === 1) throw new DOMException("attempt timed out", "TimeoutError");
    return Response.json({ choices: [{ message: { content: "{}" } }] });
  }) as typeof fetch;
  const timeoutOptions = getExternalVisualVerifierOptions({
    environment: fallbackEnvironment,
    fetchImpl: timeoutThenHealthy,
  });
  assert.equal(
    (await providerRequest(timeoutOptions.fetchImpl as typeof fetch)).status,
    200,
  );
  assert.equal(calls, 2);

  for (const response of [
    new Response("bad request", { status: 400 }),
    new Response("not-json", { status: 200 }),
  ]) {
    calls = 0;
    const oneResponse = (async () => {
      calls += 1;
      return response;
    }) as typeof fetch;
    const options = getExternalVisualVerifierOptions({
      environment: fallbackEnvironment,
      fetchImpl: oneResponse,
    });
    await providerRequest(options.fetchImpl as typeof fetch);
    assert.equal(calls, 1);
  }

  calls = 0;
  const programmingFailure = (async () => {
    calls += 1;
    throw new Error("caller contract bug");
  }) as typeof fetch;
  const programmingFailureOptions = getExternalVisualVerifierOptions({
    environment: fallbackEnvironment,
    fetchImpl: programmingFailure,
  });
  await assert.rejects(
    providerRequest(programmingFailureOptions.fetchImpl as typeof fetch),
    /caller contract bug/,
  );
  assert.equal(calls, 1);
});

test("fallback never starts after the one shared deadline is exhausted", async () => {
  let clock = 1_000;
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    clock = 2_001;
    return new Response("unavailable", { status: 503 });
  }) as typeof fetch;
  const options = getExternalVisualVerifierOptions({
    deadlineAt: 2_000,
    now: () => clock,
    environment: {
      OPENAI_API_KEY: "primary-key",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
    },
    fetchImpl,
  });

  assert.equal((await providerRequest(options.fetchImpl as typeof fetch)).status, 503);
  assert.equal(calls, 1);
});

test("a retryable primary timeout still reaches fallback within a configured five-second budget", async () => {
  let calls = 0;
  const options = getExternalVisualVerifierOptions({
    environment: {
      OPENAI_API_KEY: "primary-key",
      BOTFLUENCERZ_VISION_TIMEOUT_MS: "5000",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
    },
    fetchImpl: (async () => {
      calls += 1;
      if (calls === 1) {
        throw new DOMException("primary attempt expired", "TimeoutError");
      }
      return Response.json({ choices: [{ message: { content: "{}" } }] });
    }) as typeof fetch,
  });

  assert.equal((await providerRequest(options.fetchImpl as typeof fetch)).status, 200);
  assert.equal(options.timeoutMs, 5_000);
  assert.equal(calls, 2);
});

test("response cleanup cannot hang failover", async () => {
  let calls = 0;
  let cancelled = false;
  const never = new Promise<void>(() => {});
  const primaryBody = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
      return never;
    },
  });
  const options = getExternalVisualVerifierOptions({
    environment: {
      OPENAI_API_KEY: "primary-key",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
    },
    fetchImpl: (async () => {
      calls += 1;
      return calls === 1
        ? new Response(primaryBody, { status: 503 })
        : Response.json({ choices: [{ message: { content: "{}" } }] });
    }) as typeof fetch,
  });

  const response = await Promise.race([
    providerRequest(options.fetchImpl as typeof fetch),
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error("cleanup blocked fallback")), 100);
    }),
  ]);
  assert.equal(response.status, 200);
  assert.equal(cancelled, true);
  assert.equal(calls, 2);
});

test("cleanup rechecks the absolute deadline before fallback", async () => {
  let clock = 1_000;
  let calls = 0;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      clock = 6_001;
      return new Promise<void>(() => {});
    },
  });
  const options = getExternalVisualVerifierOptions({
    deadlineAt: 6_000,
    now: () => clock,
    environment: {
      OPENAI_API_KEY: "primary-key",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
    },
    fetchImpl: (async () => {
      calls += 1;
      return new Response(body, { status: 503 });
    }) as typeof fetch,
  });

  assert.equal((await providerRequest(options.fetchImpl as typeof fetch)).status, 503);
  assert.equal(calls, 1);
});

test("caller cancellation during response cleanup never starts fallback", async () => {
  let calls = 0;
  const controller = new AbortController();
  const cancellation = new Error("caller cancelled during cleanup");
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      controller.abort(cancellation);
      return new Promise<void>(() => {});
    },
  });
  const options = getExternalVisualVerifierOptions({
    environment: {
      OPENAI_API_KEY: "primary-key",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
    },
    fetchImpl: (async () => {
      calls += 1;
      return new Response(body, { status: 503 });
    }) as typeof fetch,
  });

  await assert.rejects(options.fetchImpl!(endpoint, {
    method: "POST",
    signal: controller.signal,
    body: JSON.stringify({ model: "gpt-4o-mini", messages: [] }),
  }), (error: unknown) => error === cancellation);
  assert.equal(calls, 1);
});

test("provider slot probes report each configured credential independently", async () => {
  const calls: string[] = [];
  const options = getExternalVisualVerifierOptions({
    environment: {
      OPENAI_API_KEY: "primary-key",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL: "fallback-model",
    },
    fetchImpl: (async (_request, init) => {
      const authorization = new Headers(init?.headers).get("authorization") || "";
      calls.push(authorization);
      if (authorization === "Bearer fallback-key") {
        return new Response("fallback unavailable", { status: 503 });
      }
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
      });
    }) as typeof fetch,
  });

  const slots = await options.probeProviderSlots?.(
    "data:image/png;base64,AQID",
  );
  assert.deepEqual(slots?.map(({ name, status, attempts }) => ({
    name,
    status,
    attempts,
  })), [
    { name: "primary", status: "ok", attempts: 1 },
    { name: "fallback", status: "critical", attempts: 1 },
  ]);
  assert.deepEqual(calls, ["Bearer primary-key", "Bearer fallback-key"]);
});

test("caller cancellation is preserved exactly and never starts the fallback", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response("unavailable", { status: 503 });
  }) as typeof fetch;
  const options = getExternalVisualVerifierOptions({
    environment: {
      OPENAI_API_KEY: "primary-key",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
    },
    fetchImpl,
  });
  const controller = new AbortController();
  const cancellation = new Error("caller cancelled");
  controller.abort(cancellation);

  await assert.rejects(options.fetchImpl!(endpoint, {
    method: "POST",
    signal: controller.signal,
    body: JSON.stringify({ model: "gpt-4o-mini", messages: [] }),
  }), (error: unknown) => error === cancellation);
  assert.equal(calls, 0);

  const cancellationDuringPrimary = new Error("caller cancelled in flight");
  const inFlightController = new AbortController();
  const inFlightFetch = getExternalVisualVerifierOptions({
    environment: {
      OPENAI_API_KEY: "primary-key",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: "fallback-key",
    },
    fetchImpl: (async () => {
      calls += 1;
      inFlightController.abort(cancellationDuringPrimary);
      return new Response("unavailable", { status: 503 });
    }) as typeof fetch,
  }).fetchImpl as typeof fetch;
  await assert.rejects(inFlightFetch(endpoint, {
    method: "POST",
    signal: inFlightController.signal,
    body: JSON.stringify({ model: "gpt-4o-mini", messages: [] }),
  }), (error: unknown) => error === cancellationDuringPrimary);
  assert.equal(calls, 1);
});
