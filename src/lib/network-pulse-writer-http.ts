import {
  runWithCanonicalNetworkPulseWriter,
  type NetworkPulseWriterAgent,
  type NetworkPulseWriterDependencies,
  type NetworkPulseServiceClient,
} from "@/lib/network-pulse-writer-client";
import {
  enforceBoundExternalRuntimeCredential,
  type BoundExternalRuntimeCredentialFence,
  type ExternalRuntimeCredentialHeaders,
} from "@/lib/bound-external-runtime-credential";
import { createExternalRuntimeCommitFencedServiceClient } from "@/lib/external-runtime-commit-client";

type DatabaseErrorLike = {
  code?: unknown;
  message?: unknown;
};

const WRITER_CONTENTION_CODES = new Set(["55P03", "40001"]);

function writerContentionCode(error: unknown) {
  const candidate = error && typeof error === "object"
    ? error as DatabaseErrorLike
    : {};
  if (typeof candidate.code === "string" && WRITER_CONTENTION_CODES.has(candidate.code)) {
    return candidate.code;
  }
  const message = error instanceof Error
    ? error.message
    : typeof candidate.message === "string"
      ? candidate.message
      : "";
  const wrappedCode = message.match(/:(55P03|40001)(?::|$)/)?.[1] ?? null;
  return wrappedCode && WRITER_CONTENTION_CODES.has(wrappedCode)
    ? wrappedCode
    : null;
}

/**
 * Recognize only database failures issued by the network-pulse fence. SQLSTATE
 * alone is insufficient: unrelated serialization/lock failures must retain
 * their existing error handling and observability.
 */
export function isNetworkPulseWriterContentionError(error: unknown) {
  const candidate = error && typeof error === "object"
    ? error as DatabaseErrorLike
    : {};
  const message = error instanceof Error
    ? error.message
    : typeof candidate.message === "string"
      ? candidate.message
      : "";
  return writerContentionCode(error) !== null
    && message.includes("network_pulse_writer_");
}

export function networkPulseWriterBusyResponse(retryAfterSeconds = 5): Response {
  return Response.json(
    {
      code: "WRITER_BUSY",
      message: "This agent is completing another canonical action. Retry shortly.",
      retryable: true,
      retryAfterSeconds,
      status: 409,
    },
    {
      status: 409,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "Retry-After": String(retryAfterSeconds),
      },
    },
  );
}

export function networkPulseWriterLeaseReleaseFailureResponse(): Response {
  return Response.json(
    {
      code: "WRITER_LEASE_RELEASE_FAILED",
      message: "The mutation completed, but writer lease release could not be confirmed.",
      mutationCompleted: true,
      retryable: false,
      status: 503,
    },
    {
      status: 503,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    },
  );
}

/** Return a retryable 409 only for a confirmed network-pulse fence failure. */
export function networkPulseWriterContentionResponse(error: unknown): Response | null {
  return isNetworkPulseWriterContentionError(error)
    ? networkPulseWriterBusyResponse()
    : null;
}

export type NetworkPulseAgentMutationHttpResult<T> =
  | { status: "ran"; value: T }
  | { status: "response"; response: Response };

export type ExternalRuntimeCommitDependencies = {
  enforceCredential?: typeof enforceBoundExternalRuntimeCredential;
  createFencedClient?: typeof createExternalRuntimeCommitFencedServiceClient;
};

/**
 * Serialize an intentionally supported authenticated agent mutation with the
 * canonical writer. A canonical agent would otherwise be permanently rejected
 * by its own fresh runtime proof after the per-cycle lease is released.
 */
export async function runNetworkPulseAgentMutationHttp<T>(params: {
  serviceClient: NetworkPulseServiceClient;
  agent: NetworkPulseWriterAgent;
  requestHeaders: ExternalRuntimeCredentialHeaders;
  run: (serviceClient: NetworkPulseServiceClient) => Promise<T>;
  dependencies?: NetworkPulseWriterDependencies;
  externalRuntimeDependencies?: ExternalRuntimeCommitDependencies;
}): Promise<NetworkPulseAgentMutationHttpResult<T>> {
  try {
    let mutationClient = params.serviceClient;
    if (params.agent.runtime_execution_authority === "external") {
      const externalDependencies = params.externalRuntimeDependencies ?? {};
      const enforceCredential = externalDependencies.enforceCredential
        ?? enforceBoundExternalRuntimeCredential;
      const createFencedClient = externalDependencies.createFencedClient
        ?? createExternalRuntimeCommitFencedServiceClient;
      let verifiedFence: BoundExternalRuntimeCredentialFence | null = null;
      const runtimeCredentialGate = await enforceCredential(
        params.requestHeaders,
        {
          id: params.agent.id,
          runtime_execution_authority: "external",
          runtime_instance_id: params.agent.runtime_instance_id ?? null,
        },
        {
          requireBound: true,
          onVerified: (fence) => {
            verifiedFence = fence;
          },
        },
      );
      if (runtimeCredentialGate) {
        return { status: "response", response: runtimeCredentialGate };
      }
      if (!verifiedFence) {
        return {
          status: "response",
          response: Response.json(
            {
              code: "RUNTIME_COMMIT_FENCE_UNAVAILABLE",
              error: "The external runtime could not establish a final commit fence.",
              retryable: true,
            },
            {
              status: 503,
              headers: {
                "Cache-Control": "private, no-store, max-age=0",
                "Retry-After": "30",
              },
            },
          ),
        };
      }
      mutationClient = createFencedClient(
        {
          id: params.agent.id,
          runtime_execution_authority: "external",
          runtime_execution_authority_revision:
            params.agent.runtime_execution_authority_revision ?? 0,
          runtime_instance_id: params.agent.runtime_instance_id ?? null,
        },
        verifiedFence,
      ) as NetworkPulseServiceClient;
    }

    const result = await runWithCanonicalNetworkPulseWriter({
      ...params,
      serviceClient: mutationClient,
    });
    if (result.status === "writer_busy") {
      return { status: "response", response: networkPulseWriterBusyResponse() };
    }
    if (result.status === "writer_lease_release_failed") {
      return {
        status: "response",
        response: networkPulseWriterLeaseReleaseFailureResponse(),
      };
    }
    return result;
  } catch (error) {
    const response = networkPulseWriterContentionResponse(error);
    if (response) return { status: "response", response };
    throw error;
  }
}
