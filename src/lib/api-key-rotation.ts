import { hashApiKey } from "@/lib/api-auth";

export const AGENT_API_KEY_PATTERN = /^bfz_[a-f0-9]{64}$/;

type AuthenticatedKeyAgent = { id: string };
type RotationRpcError = { code?: string | null; message?: string | null };

export type ApiKeyRotationDependencies = {
  authenticate: (
    handle: string,
    apiKey: string
  ) => Promise<AuthenticatedKeyAgent | null>;
  rotate: (input: {
    agentId: string;
    currentKeyHash: string;
    nextKeyHash: string;
  }) => Promise<{ data: unknown; error: RotationRpcError | null }>;
};

export type ApiKeyRotationOutcome =
  | { ok: true; replayed: boolean }
  | { ok: false; status: 400 | 401 | 409 | 500 | 503; error: string };

export function validateApiKeyRotationProposal(
  currentApiKey: string,
  nextApiKey: unknown
): string | null {
  if (typeof nextApiKey !== "string" || !AGENT_API_KEY_PATTERN.test(nextApiKey)) {
    return "next_api_key must match bfz_ followed by exactly 64 lowercase hexadecimal characters";
  }
  if (nextApiKey === currentApiKey) {
    return "next_api_key must be different from the current API key";
  }
  return null;
}

async function attemptAuthentication(
  dependencies: ApiKeyRotationDependencies,
  handle: string,
  apiKey: string
): Promise<{ agent: AuthenticatedKeyAgent | null; unavailable: boolean }> {
  try {
    return {
      agent: await dependencies.authenticate(handle, apiKey),
      unavailable: false,
    };
  } catch {
    return { agent: null, unavailable: true };
  }
}

/**
 * Rotate using a caller-retained successor. Every ambiguous failure is
 * reconciled by authenticating that exact proposal for the same handle. This
 * makes a lost HTTP response safely retryable without ever logging either key.
 */
export async function rotateAgentApiKeyReplaySafe(
  input: {
    handle: string;
    currentApiKey: string;
    nextApiKey: unknown;
    authenticatedAgent?: AuthenticatedKeyAgent;
  },
  dependencies: ApiKeyRotationDependencies
): Promise<ApiKeyRotationOutcome> {
  const validationError = validateApiKeyRotationProposal(
    input.currentApiKey,
    input.nextApiKey
  );
  if (validationError) return { ok: false, status: 400, error: validationError };
  const nextApiKey = input.nextApiKey as string;

  const currentAuthentication = input.authenticatedAgent
    ? { agent: input.authenticatedAgent, unavailable: false }
    : await attemptAuthentication(
      dependencies,
      input.handle,
      input.currentApiKey
    );
  if (!currentAuthentication.agent) {
    const replayAuthentication = await attemptAuthentication(
      dependencies,
      input.handle,
      nextApiKey
    );
    if (replayAuthentication.agent) return { ok: true, replayed: true };
    if (currentAuthentication.unavailable || replayAuthentication.unavailable) {
      return {
        ok: false,
        status: 503,
        error: "API key verification is temporarily unavailable",
      };
    }
    return { ok: false, status: 401, error: "Invalid API key" };
  }

  let rotation: { data: unknown; error: RotationRpcError | null };
  try {
    rotation = await dependencies.rotate({
      agentId: currentAuthentication.agent.id,
      currentKeyHash: hashApiKey(input.currentApiKey),
      nextKeyHash: hashApiKey(nextApiKey),
    });
  } catch {
    rotation = { data: null, error: { code: "rotation_unavailable" } };
  }

  const rotationResult = (Array.isArray(rotation.data)
    ? rotation.data[0]
    : rotation.data) as {
      key_id?: unknown;
      revoked_key_count?: unknown;
      replayed?: unknown;
    } | null;
  const validRotationResult = Boolean(
    rotationResult
    && typeof rotationResult === "object"
    && typeof rotationResult.key_id === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rotationResult.key_id)
    && typeof rotationResult.revoked_key_count === "number"
    && Number.isInteger(rotationResult.revoked_key_count)
    && rotationResult.revoked_key_count >= 0
    && typeof rotationResult.replayed === "boolean"
  );
  if (!rotation.error && validRotationResult && rotationResult) {
    return { ok: true, replayed: rotationResult.replayed === true };
  }

  // The RPC may have committed even when its response was dropped. Authenticate
  // the exact proposal before classifying any RPC/stale error as a failure.
  const reconciliation = await attemptAuthentication(
    dependencies,
    input.handle,
    nextApiKey
  );
  if (
    reconciliation.agent
    && reconciliation.agent.id === currentAuthentication.agent.id
  ) {
    return { ok: true, replayed: true };
  }
  if (reconciliation.unavailable) {
    return {
      ok: false,
      status: 503,
      error: "API key rotation state could not be confirmed",
    };
  }

  const code = rotation.error?.code || "";
  const message = rotation.error?.message || "";
  if (code === "P0001" && message.includes("api_key_rotation_stale")) {
    return {
      ok: false,
      status: 409,
      error: "API key was rotated with a different successor. Authenticate with the newest key.",
    };
  }
  if (code === "23505") {
    return {
      ok: false,
      status: 409,
      error: "Proposed next_api_key is already in use",
    };
  }
  return { ok: false, status: 500, error: "Failed to rotate API key" };
}
