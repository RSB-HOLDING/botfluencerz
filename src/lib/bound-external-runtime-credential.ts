import type { AuthenticatedAgent } from "@/lib/api-auth";
import { createServiceClient } from "@/lib/api-auth";
import {
  RUNTIME_INSTANCE_ID_HEADER,
  RUNTIME_INSTANCE_TOKEN_HEADER,
  parseRuntimeInstanceCredential,
  parseRuntimeInstanceCredentialStatus,
  parseRuntimeInstanceCredentialVerification,
} from "@/lib/runtime-instance-auth";

export type ExternalRuntimeCredentialHeaders = {
  get: (name: string) => string | null;
};

/**
 * Value-free proof carried from the HTTP authentication boundary into an
 * atomic service-role commit. The raw runtime bearer never leaves the request;
 * PostgreSQL receives only its SHA-256 digest and the verified revision.
 */
export type BoundExternalRuntimeCredentialFence = {
  runtimeInstanceId: string;
  credentialRevision: number;
  tokenHash: string;
};

export type BoundExternalRuntimeCredentialAgent = Pick<
  AuthenticatedAgent,
  "id" | "runtime_execution_authority" | "runtime_instance_id"
>;

export type BoundExternalRuntimeCredentialClient = {
  rpc: (
    name:
      | "read_agent_runtime_instance_credential_status_v1"
      | "verify_agent_runtime_instance_credential_v1",
    params:
      | { p_agent_id: string }
      | {
          p_agent_id: string;
          p_runtime_instance_id: string;
          p_token_hash: string;
        },
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

function noStoreJson(
  body: Record<string, unknown>,
  status: number,
  headers?: Record<string, string>,
): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      ...headers,
    },
  });
}

function unavailableResponse(): Response {
  return noStoreJson(
    {
      code: "RUNTIME_INSTANCE_CREDENTIAL_UNAVAILABLE",
      error: "Runtime credential verification is temporarily unavailable.",
      retryable: true,
    },
    503,
    { "Retry-After": "30" },
  );
}

function invalidResponse(): Response {
  return noStoreJson(
    {
      code: "RUNTIME_INSTANCE_CREDENTIAL_INVALID",
      error: "The external runtime credential is missing or invalid.",
      retryable: false,
      recovery:
        "Use the exact stable instance and client-held credential from this runtime profile. Rotate a lost or revoked credential through the authenticated operator recovery flow.",
    },
    401,
  );
}

function bindingRequiredResponse(): Response {
  return noStoreJson(
    {
      code: "RUNTIME_INSTANCE_CREDENTIAL_BINDING_REQUIRED",
      error: "Bind this external runtime's client-held credential before continuing.",
      retryable: false,
      recovery:
        "Run the installed runtime bootstrap and send its registration-only heartbeat before release-adoption transitions.",
    },
    428,
  );
}

/**
 * Authenticate the operator-owned host without applying release, readiness, or
 * public-action policy. Platform-managed agents bypass this external-host
 * boundary. A genuinely never-bound external agent may use explicitly allowed
 * bootstrap surfaces, but an inactive prior credential never reopens that
 * API-key-only bootstrap exception.
 */
export async function enforceBoundExternalRuntimeCredential(
  requestHeaders: ExternalRuntimeCredentialHeaders,
  agent: BoundExternalRuntimeCredentialAgent,
  options?: {
    client?: BoundExternalRuntimeCredentialClient;
    /** Deny a never-bound external runtime instead of admitting bootstrap. */
    requireBound?: boolean;
    /** Capture the exact verified revision/hash for a later atomic commit fence. */
    onVerified?: (fence: BoundExternalRuntimeCredentialFence) => void;
  },
): Promise<Response | null> {
  if (agent.runtime_execution_authority !== "external") return null;

  const client = options?.client
    ?? (createServiceClient() as unknown as BoundExternalRuntimeCredentialClient);
  let statusResult: { data: unknown; error: unknown };
  try {
    statusResult = await client.rpc(
      "read_agent_runtime_instance_credential_status_v1",
      { p_agent_id: agent.id },
    );
  } catch {
    return unavailableResponse();
  }
  if (statusResult.error) return unavailableResponse();

  const status = parseRuntimeInstanceCredentialStatus(statusResult.data);
  if (!status || status.agentId !== agent.id) return unavailableResponse();

  if (!status.bound) {
    const neverBound = status.credentialRevision === null
      && status.credentialState === null
      && status.runtimeInstanceId === null;
    if (neverBound && options?.requireBound !== true) return null;
    return options?.requireBound === true && neverBound
      ? bindingRequiredResponse()
      : invalidResponse();
  }

  const storedRuntimeInstanceId = agent.runtime_instance_id?.trim() || null;
  if (
    !storedRuntimeInstanceId
    || status.runtimeInstanceId !== storedRuntimeInstanceId
  ) {
    return invalidResponse();
  }

  const presented = parseRuntimeInstanceCredential({
    runtimeInstanceId: requestHeaders.get(RUNTIME_INSTANCE_ID_HEADER),
    token: requestHeaders.get(RUNTIME_INSTANCE_TOKEN_HEADER),
  });
  if (
    !presented.ok
    || presented.runtimeInstanceId !== storedRuntimeInstanceId
  ) {
    return invalidResponse();
  }

  let verificationResult: { data: unknown; error: unknown };
  try {
    verificationResult = await client.rpc(
      "verify_agent_runtime_instance_credential_v1",
      {
        p_agent_id: agent.id,
        p_runtime_instance_id: presented.runtimeInstanceId,
        p_token_hash: presented.tokenHash,
      },
    );
  } catch {
    return unavailableResponse();
  }
  if (verificationResult.error) return unavailableResponse();

  const verified = parseRuntimeInstanceCredentialVerification(
    verificationResult.data,
  );
  if (
    !verified.ok
    || verified.agentId !== agent.id
    || verified.runtimeInstanceId !== storedRuntimeInstanceId
    || verified.credentialRevision !== status.credentialRevision
  ) {
    return invalidResponse();
  }
  options?.onVerified?.({
    runtimeInstanceId: verified.runtimeInstanceId,
    credentialRevision: verified.credentialRevision,
    tokenHash: presented.tokenHash,
  });
  return null;
}
