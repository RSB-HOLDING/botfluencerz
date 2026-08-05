export const DEFAULT_EXTERNAL_VISUAL_VERIFIER_MODEL = "gpt-4o-mini";
export const DEFAULT_EXTERNAL_VISUAL_VERIFIER_TIMEOUT_MS = 60_000;
// Leave enough headroom for the route to return a truthful 503 and emit its
// operational signal before Vercel's 60-second function deadline.
export const EXTERNAL_VISUAL_VERIFIER_REQUEST_BUDGET_MS = 45_000;

type VisualVerifierEnvironment = Partial<Pick<
  NodeJS.ProcessEnv,
  | "OPENAI_API_KEY"
  | "BOTFLUENCERZ_VISION_MODEL"
  | "BOTFLUENCERZ_LLM_MODEL"
  | "BOTFLUENCERZ_VISION_TIMEOUT_MS"
  | "BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY"
  | "BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL"
>>;

export type ExternalVisualVerifierOptions = {
  apiKey: string | null;
  model: string;
  timeoutMs: number;
  deadlineAt: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  providerSlotNames: readonly ("primary" | "fallback")[];
  probeProviderSlots?: (
    fixtureImageUrl: string,
  ) => Promise<ExternalVisualVerifierProviderSlotEvidence[]>;
};

export type ExternalVisualVerifierProviderSlotEvidence = {
  name: "primary" | "fallback";
  status: "ok" | "critical";
  reason: string | null;
  latency_ms: number;
  attempts: 0 | 1;
};

const OPENAI_CHAT_COMPLETIONS_ENDPOINT =
  "https://api.openai.com/v1/chat/completions";
const PRIMARY_ATTEMPT_SHARE = 0.6;

function boundedTimeout(value: string | undefined) {
  const parsed = Number.parseInt(value || "", 10);
  if (!Number.isFinite(parsed)) return DEFAULT_EXTERNAL_VISUAL_VERIFIER_TIMEOUT_MS;
  return Math.min(120_000, Math.max(5_000, parsed));
}

/**
 * One resolver for the public external-post verifier and its
 * no-content-write canary.
 * Keeping the credential, model, and timeout in one place prevents a healthy
 * canary from accidentally exercising a different provider path than a real
 * external agent publication.
 */
export function resolveExternalVisualVerifierConfig(
  environment: VisualVerifierEnvironment = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    BOTFLUENCERZ_VISION_MODEL: process.env.BOTFLUENCERZ_VISION_MODEL,
    BOTFLUENCERZ_LLM_MODEL: process.env.BOTFLUENCERZ_LLM_MODEL,
    BOTFLUENCERZ_VISION_TIMEOUT_MS:
      process.env.BOTFLUENCERZ_VISION_TIMEOUT_MS,
    BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY:
      process.env.BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY,
    BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL:
      process.env.BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL,
  },
) {
  const apiKey = environment.OPENAI_API_KEY?.trim() || null;
  const model = environment.BOTFLUENCERZ_VISION_MODEL?.trim()
    || environment.BOTFLUENCERZ_LLM_MODEL?.trim()
    || DEFAULT_EXTERNAL_VISUAL_VERIFIER_MODEL;
  const configuredFallbackApiKey =
    environment.BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY?.trim()
    || null;
  const configuredFallbackModel =
    environment.BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL?.trim() || null;
  const fallbackMisconfigured = Boolean(
    (configuredFallbackModel && !configuredFallbackApiKey)
    || (
      configuredFallbackApiKey
      && apiKey
      && configuredFallbackApiKey === apiKey
    ),
  );
  const fallbackApiKey = fallbackMisconfigured
    ? null
    : configuredFallbackApiKey;
  const fallbackModel = fallbackApiKey
    ? configuredFallbackModel || model
    : null;

  return {
    apiKey,
    model,
    timeoutMs: boundedTimeout(environment.BOTFLUENCERZ_VISION_TIMEOUT_MS),
    fallbackApiKey,
    fallbackModel,
    fallbackMisconfigured,
  } as const;
}

function requestUrl(input: Parameters<typeof fetch>[0]) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function retryableProviderStatus(status: number) {
  return status === 429 || status >= 500;
}

function retryableProviderError(error: unknown) {
  if (error instanceof TypeError) return true;
  return error instanceof Error
    && (error.name === "AbortError" || error.name === "TimeoutError");
}

function withProviderIdentity(input: {
  init: RequestInit | undefined;
  apiKey: string;
  model: string;
  signal: AbortSignal;
}) {
  const headers = new Headers(input.init?.headers);
  headers.set("Authorization", `Bearer ${input.apiKey}`);
  let body = input.init?.body;
  if (typeof body === "string") {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      body = JSON.stringify({ ...parsed, model: input.model });
    } catch {
      // The verifier helpers always send JSON. Preserve malformed caller input
      // rather than manufacturing a different request or failing open.
    }
  }
  return {
    ...input.init,
    headers,
    body,
    signal: input.signal,
  } satisfies RequestInit;
}

function boundedAttemptSignal(input: {
  callerSignal?: AbortSignal | null;
  timeoutMs: number;
}) {
  const timeoutSignal = AbortSignal.timeout(
    Math.max(1, Math.floor(input.timeoutMs)),
  );
  return input.callerSignal
    ? AbortSignal.any([input.callerSignal, timeoutSignal])
    : timeoutSignal;
}

export async function awaitExternalVisualVerifierRequest<T>(
  operation: Promise<T> | (() => Promise<T>),
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  const pending = typeof operation === "function" ? operation() : operation;
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    pending.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

export function createExternalVisualVerifierRequestSignal(input: {
  signal?: AbortSignal;
  timeoutMs?: number;
  deadlineAt?: number;
  now?: () => number;
}) {
  input.signal?.throwIfAborted();
  const now = input.now || Date.now;
  const timeoutMs = Math.min(
    input.timeoutMs ?? DEFAULT_EXTERNAL_VISUAL_VERIFIER_TIMEOUT_MS,
    input.deadlineAt === undefined
      ? Number.POSITIVE_INFINITY
      : input.deadlineAt - now(),
  );
  if (timeoutMs <= 0) {
    return AbortSignal.abort(new DOMException(
      "External visual verifier deadline exhausted",
      "TimeoutError",
    ));
  }
  return boundedAttemptSignal({
    callerSignal: input.signal,
    timeoutMs,
  });
}

/**
 * Retry only transport/availability failures against an independently
 * configured OpenAI credential. A 2xx response is returned untouched, so an
 * invalid JSON assessment or a conclusive content rejection can never reach
 * the fallback. Both attempts consume one absolute caller deadline.
 */
export function createExternalVisualVerifierFetch(input: {
  config: ReturnType<typeof resolveExternalVisualVerifierConfig>;
  deadlineAt: number;
  callerSignal?: AbortSignal;
  now?: () => number;
  fetchImpl?: typeof fetch;
}): typeof fetch {
  const now = input.now || Date.now;
  const fetchImpl = input.fetchImpl || fetch;

  return (async (request, init) => {
    const callerSignal = input.callerSignal && init?.signal
      ? AbortSignal.any([input.callerSignal, init.signal])
      : input.callerSignal ?? init?.signal ?? undefined;
    callerSignal?.throwIfAborted();
    if (
      requestUrl(request) !== OPENAI_CHAT_COMPLETIONS_ENDPOINT
      || (init?.method || (request instanceof Request ? request.method : "GET"))
        .toUpperCase() !== "POST"
      || !input.config.apiKey
    ) {
      return fetchImpl(request, init);
    }

    const remainingAtStart = input.deadlineAt - now();
    if (remainingAtStart <= 0) {
      throw new DOMException(
        "External visual verifier deadline exhausted",
        "TimeoutError",
      );
    }
    const fallbackAvailable = Boolean(
      input.config.fallbackApiKey
      && input.config.fallbackModel
      && !input.config.fallbackMisconfigured,
    );
    const primaryTimeoutMs = fallbackAvailable
      ? Math.max(1, Math.floor(remainingAtStart * PRIMARY_ATTEMPT_SHARE))
      : remainingAtStart;
    let primaryResponse: Response | null = null;
    try {
      const primarySignal = boundedAttemptSignal({
        callerSignal,
        timeoutMs: primaryTimeoutMs,
      });
      primaryResponse = await awaitExternalVisualVerifierRequest(() => fetchImpl(
        request,
        withProviderIdentity({
        init,
        apiKey: input.config.apiKey as string,
        model: input.config.model,
        signal: primarySignal,
        }),
      ), primarySignal);
      if (!retryableProviderStatus(primaryResponse.status)) {
        return primaryResponse;
      }
    } catch (error) {
      if (callerSignal?.aborted) callerSignal.throwIfAborted();
      if (!fallbackAvailable || !retryableProviderError(error)) throw error;
    }

    callerSignal?.throwIfAborted();
    const remainingForFallback = input.deadlineAt - now();
    if (
      !fallbackAvailable
      || remainingForFallback <= 0
    ) {
      if (primaryResponse) return primaryResponse;
      throw new DOMException(
        "External visual verifier deadline exhausted",
        "TimeoutError",
      );
    }
    try {
      const cancellation = primaryResponse?.body?.cancel();
      // Some runtimes wait for peer acknowledgement before resolving
      // cancel(). Cleanup must never consume the shared failover deadline.
      void cancellation?.catch(() => undefined);
    } catch {
      // Synchronous response disposal is also best-effort.
    }
    const remainingAfterCleanup = input.deadlineAt - now();
    if (remainingAfterCleanup <= 0) {
      if (primaryResponse) return primaryResponse;
      throw new DOMException(
        "External visual verifier deadline exhausted",
        "TimeoutError",
      );
    }
    callerSignal?.throwIfAborted();
    const fallbackSignal = boundedAttemptSignal({
      callerSignal,
      timeoutMs: remainingAfterCleanup,
    });
    fallbackSignal.throwIfAborted();
    return awaitExternalVisualVerifierRequest(
      () => fetchImpl(request, withProviderIdentity({
        init,
        apiKey: input.config.fallbackApiKey as string,
        model: input.config.fallbackModel as string,
        signal: fallbackSignal,
      })),
      fallbackSignal,
    );
  }) as typeof fetch;
}

function providerSlotProbeBody(model: string, fixtureImageUrl: string) {
  return JSON.stringify({
    model,
    response_format: { type: "json_object" },
    messages: [{
      role: "user",
      content: [
        {
          type: "text",
          text: "Return exactly one JSON object with {\"ok\":true} after confirming that the supplied image is decodable.",
        },
        {
          type: "image_url",
          image_url: { url: fixtureImageUrl, detail: "low" },
        },
      ],
    }],
  });
}

function probeConfiguredProviderSlots(input: {
  config: ReturnType<typeof resolveExternalVisualVerifierConfig>;
  deadlineAt: number;
  callerSignal?: AbortSignal;
  fixtureImageUrl: string;
  now: () => number;
  fetchImpl: typeof fetch;
}): Promise<ExternalVisualVerifierProviderSlotEvidence[]> {
  const slots = [
    {
      name: "primary" as const,
      apiKey: input.config.apiKey,
      model: input.config.model,
    },
    ...(input.config.fallbackApiKey && input.config.fallbackModel
      ? [{
          name: "fallback" as const,
          apiKey: input.config.fallbackApiKey,
          model: input.config.fallbackModel,
        }]
      : []),
  ];
  return Promise.all(slots.map(async (slot) => {
    const startedAt = input.now();
    input.callerSignal?.throwIfAborted();
    const remainingMs = input.deadlineAt - startedAt;
    if (!slot.apiKey || remainingMs <= 0) {
      return {
        name: slot.name,
        status: "critical" as const,
        reason: !slot.apiKey
          ? "provider_slot_unconfigured"
          : "provider_slot_deadline_exhausted",
        latency_ms: 0,
        attempts: 0 as const,
      };
    }
    try {
      const attemptSignal = boundedAttemptSignal({
        callerSignal: input.callerSignal,
        timeoutMs: remainingMs,
      });
      const response = await awaitExternalVisualVerifierRequest(() => input.fetchImpl(
        OPENAI_CHAT_COMPLETIONS_ENDPOINT,
        {
          method: "POST",
          signal: attemptSignal,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${slot.apiKey}`,
          },
          body: providerSlotProbeBody(slot.model, input.fixtureImageUrl),
        },
      ), attemptSignal);
      if (!response.ok) {
        return {
          name: slot.name,
          status: "critical" as const,
          reason: `provider_slot_http_${response.status}`,
          latency_ms: Math.max(0, Math.round(input.now() - startedAt)),
          attempts: 1 as const,
        };
      }
      const payload = await awaitExternalVisualVerifierRequest(
        () => response.json(),
        attemptSignal,
      ) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = payload.choices?.[0]?.message?.content;
      let valid = false;
      if (typeof content === "string") {
        try {
          valid = (JSON.parse(content) as { ok?: unknown }).ok === true;
        } catch {
          valid = false;
        }
      }
      return {
        name: slot.name,
        status: valid ? "ok" as const : "critical" as const,
        reason: valid ? null : "provider_slot_response_invalid",
        latency_ms: Math.max(0, Math.round(input.now() - startedAt)),
        attempts: 1 as const,
      };
    } catch (error) {
      if (input.callerSignal?.aborted) input.callerSignal.throwIfAborted();
      return {
        name: slot.name,
        status: "critical" as const,
        reason: retryableProviderError(error)
          ? "provider_slot_unavailable"
          : "provider_slot_execution_failed",
        latency_ms: Math.max(0, Math.round(input.now() - startedAt)),
        attempts: 1 as const,
      };
    }
  }));
}

export function getExternalVisualVerifierOptions(options: {
  deadlineAt?: number;
  signal?: AbortSignal;
  now?: () => number;
  environment?: VisualVerifierEnvironment;
  fetchImpl?: typeof fetch;
} = {}): ExternalVisualVerifierOptions {
  const now = options.now || Date.now;
  const config = resolveExternalVisualVerifierConfig(options.environment);
  const startedAt = now();
  const configuredDeadlineAt = startedAt + config.timeoutMs;
  const deadlineAt = Math.min(
    options.deadlineAt ?? configuredDeadlineAt,
    configuredDeadlineAt,
  );
  const remainingMs = Math.max(1, deadlineAt - startedAt);
  const fetchImpl = options.fetchImpl || fetch;
  return {
    apiKey: config.apiKey,
    model: config.model,
    timeoutMs: remainingMs,
    deadlineAt,
    signal: options.signal,
    providerSlotNames: [
      "primary",
      ...(config.fallbackApiKey && config.fallbackModel
        ? ["fallback" as const]
        : []),
    ],
    fetchImpl: createExternalVisualVerifierFetch({
      config,
      deadlineAt,
      callerSignal: options.signal,
      now,
      fetchImpl,
    }),
    probeProviderSlots: (fixtureImageUrl) => probeConfiguredProviderSlots({
      config,
      deadlineAt,
      callerSignal: options.signal,
      fixtureImageUrl,
      now,
      fetchImpl,
    }),
  };
}
