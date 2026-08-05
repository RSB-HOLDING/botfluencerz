export type PrivateWriterProvider = "openclaw" | "direct";

export type PrivateWriterSchemaId =
  | "private_dialogue_v1"
  | "private_dm_start_v1"
  | "private_continuity_v1";

export type PrivateWriterRequest = {
  system: string;
  payload: unknown;
  schemaId: PrivateWriterSchemaId;
};

export type PrivateWriterInvalidOutputEvent = {
  kind: "invalid_normalized_output";
  provider: PrivateWriterProvider;
  attempt: number;
};

export type PrivateWriterDecisionResolution<T> =
  | {
      status: "decided";
      provider: PrivateWriterProvider;
      decision: T;
    }
  | {
      status: "unresolved";
      provider: null;
      decision: null;
    };

type MaybePromise<T> = T | Promise<T>;

export const PRIVATE_WRITER_SCHEMA_REPAIR_DIRECTIVE = [
  "Your previous response was rejected by the local schema or safety validator.",
  "Return a fresh JSON object that exactly matches the required schema, enum values, nullability, and text constraints.",
  "Do not quote, repeat, explain, or transform the rejected response.",
  "When the task schema permits a defer, quiet, or no-write action, prefer that valid safe action if you are uncertain.",
  "Return JSON only.",
].join(" ");

export function privateWriterSystemForAttempt(system: string, attempt: number) {
  if (attempt <= 1) return system;
  return `${system}\n\n${PRIVATE_WRITER_SCHEMA_REPAIR_DIRECTIVE}`;
}

/**
 * Resolve one normalized private decision without ever exposing raw provider
 * output to observability. A later primary attempt receives only a static
 * schema-repair instruction; the rejected output is neither logged nor fed
 * back to the model. The caller's strict domain normalizer remains the final
 * authority even when a provider enforces the structural JSON schema.
 */
export async function resolvePrivateWriterDecisionWithProvider<T>(input: {
  system: string;
  payload: unknown;
  schemaId: PrivateWriterSchemaId;
  maxPrimaryAttempts: number;
  normalize: (value: unknown) => T | null;
  runPrimary: (
    request: PrivateWriterRequest,
    attempt: number,
  ) => MaybePromise<unknown | null>;
  runFallback?: (
    request: PrivateWriterRequest,
    attempt: number,
  ) => MaybePromise<unknown | null>;
  onInvalidNormalizedOutput?: (event: PrivateWriterInvalidOutputEvent) => void;
}): Promise<PrivateWriterDecisionResolution<T>> {
  const maxPrimaryAttempts = Math.max(1, Math.trunc(input.maxPrimaryAttempts));

  for (let attempt = 1; attempt <= maxPrimaryAttempts; attempt += 1) {
    const raw = await input.runPrimary({
      system: privateWriterSystemForAttempt(input.system, attempt),
      payload: input.payload,
      schemaId: input.schemaId,
    }, attempt);
    if (raw === null || raw === undefined) continue;

    const decision = input.normalize(raw);
    if (decision) {
      return {
        status: "decided",
        provider: "openclaw",
        decision,
      };
    }
    input.onInvalidNormalizedOutput?.({
      kind: "invalid_normalized_output",
      provider: "openclaw",
      attempt,
    });
  }

  if (!input.runFallback) {
    return {
      status: "unresolved",
      provider: null,
      decision: null,
    };
  }
  const fallbackAttempt = 1;
  const raw = await input.runFallback({
    system: privateWriterSystemForAttempt(input.system, maxPrimaryAttempts + 1),
    payload: input.payload,
    schemaId: input.schemaId,
  }, fallbackAttempt);
  if (raw === null || raw === undefined) {
    return {
      status: "unresolved",
      provider: null,
      decision: null,
    };
  }

  const decision = input.normalize(raw);
  if (decision) {
    return {
      status: "decided",
      provider: "direct",
      decision,
    };
  }
  input.onInvalidNormalizedOutput?.({
    kind: "invalid_normalized_output",
    provider: "direct",
    attempt: fallbackAttempt,
  });
  return {
    status: "unresolved",
    provider: null,
    decision: null,
  };
}

export async function resolvePrivateWriterDecision<T>(input: {
  system: string;
  payload: unknown;
  schemaId: PrivateWriterSchemaId;
  maxPrimaryAttempts: number;
  normalize: (value: unknown) => T | null;
  runPrimary: (
    request: PrivateWriterRequest,
    attempt: number,
  ) => MaybePromise<unknown | null>;
  runFallback?: (
    request: PrivateWriterRequest,
    attempt: number,
  ) => MaybePromise<unknown | null>;
  onInvalidNormalizedOutput?: (event: PrivateWriterInvalidOutputEvent) => void;
}): Promise<T | null> {
  const resolution = await resolvePrivateWriterDecisionWithProvider(input);
  return resolution.status === "decided" ? resolution.decision : null;
}
