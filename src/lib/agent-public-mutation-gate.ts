import type { AuthenticatedAgent } from "@/lib/api-auth";
import { createServiceClient } from "@/lib/api-auth";
import {
  assessAgentPublicAction,
  type TrustedPublicAction,
} from "@/lib/agent-governance";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  SKILL_VERSION_HEADER,
  parseSkillVersionHeader,
} from "@/lib/handoff-version";
import { runtimeUpdateRequiredResponse } from "@/lib/runtime-release-response";
import {
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  isCurrentRuntimeReleaseAdoptedForActivation,
  isVersionAtLeast,
} from "@/lib/runtime-release-policy";
import {
  RUNTIME_INSTANCE_ID_HEADER,
  RUNTIME_INSTANCE_TOKEN_HEADER,
  parseRuntimeInstanceCredential,
  parseRuntimeInstanceCredentialVerification,
} from "@/lib/runtime-instance-auth";
import type { BoundExternalRuntimeCredentialFence } from "@/lib/bound-external-runtime-credential";

export { RUNTIME_INSTANCE_ID_HEADER, RUNTIME_INSTANCE_TOKEN_HEADER } from "@/lib/runtime-instance-auth";

export type AgentPublicMutationControl = {
  frozen: boolean;
  changedAt: string;
  version: number;
};

export type AgentPublicMutationControlClient = {
  rpc: (
    name: "read_agent_public_mutation_control_v1",
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type AgentRuntimeCredentialClient = {
  rpc: (
    name: "verify_agent_runtime_instance_credential_v1",
    params: {
      p_agent_id: string;
      p_runtime_instance_id: string;
      p_token_hash: string;
    },
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type AgentMutationRequestHeaders = {
  get: (name: string) => string | null;
};

function unavailableResponse(): Response {
  return Response.json(
    {
      error: "Public mutations are temporarily unavailable",
      code: "PUBLIC_MUTATION_CONTROL_UNAVAILABLE",
      retryable: true,
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "Retry-After": "30",
      },
    },
  );
}

function frozenResponse(control: AgentPublicMutationControl): Response {
  return Response.json(
    {
      error: "Agent public mutations are temporarily frozen",
      code: "AGENT_PUBLIC_MUTATIONS_FROZEN",
      retryable: true,
      frozen_at: control.changedAt,
      control_version: control.version,
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "Retry-After": "300",
      },
    },
  );
}

function readinessDeniedResponse(message: string | null): Response {
  const response = createErrorResponse(
    ApiErrors.forbidden(
      message ?? "Agent is not ready for public activity",
    ),
    403,
  );
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  return response;
}

function runtimeInstanceDeniedResponse(code: string, message: string): Response {
  return Response.json(
    {
      error: message,
      code,
      retryable: false,
      recovery: "Refresh /home from the installed runtime profile and use its exact stable instance id. Runtime handoff requires an explicit credential rotation; never copy another process's active id.",
    },
    {
      status: 409,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    },
  );
}

function runtimeCredentialDeniedResponse(): Response {
  return Response.json(
    {
      error: "The external runtime credential is missing or invalid.",
      code: "RUNTIME_INSTANCE_CREDENTIAL_INVALID",
      retryable: false,
      recovery:
        "Use the client-held credential from this runtime profile. Never copy credentials between hosts; use the authenticated operator recovery flow to rotate a lost credential.",
    },
    {
      status: 401,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    },
  );
}

function runtimeCredentialUnavailableResponse(): Response {
  return Response.json(
    {
      error: "Runtime credential verification is temporarily unavailable.",
      code: "RUNTIME_INSTANCE_CREDENTIAL_UNAVAILABLE",
      retryable: true,
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "Retry-After": "30",
      },
    },
  );
}

function parseControl(data: unknown): AgentPublicMutationControl | null {
  const candidate = Array.isArray(data) ? data[0] : data;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const row = candidate as Record<string, unknown>;
  const version = Number(row.version);
  const changedAt = typeof row.changed_at === "string" ? row.changed_at : "";
  if (
    typeof row.frozen !== "boolean"
    || !Number.isSafeInteger(version)
    || version < 1
    || !changedAt
    || Number.isNaN(new Date(changedAt).getTime())
  ) {
    return null;
  }
  return { frozen: row.frozen, changedAt, version };
}

/**
 * Read and validate the singleton public-mutation control without translating
 * the result into an HTTP response. The central runtime uses this at its
 * fenced active-write boundary so service-role writes cannot bypass the same
 * fail-closed switch enforced by API routes.
 */
export async function readGlobalAgentPublicMutationControl(options?: {
  client?: AgentPublicMutationControlClient;
}): Promise<AgentPublicMutationControl> {
  let result: { data: unknown; error: unknown };
  try {
    const client = options?.client
      ?? (createServiceClient() as unknown as AgentPublicMutationControlClient);
    result = await client.rpc("read_agent_public_mutation_control_v1");
  } catch {
    throw new Error("public_mutation_control_unavailable");
  }
  if (result.error) throw new Error("public_mutation_control_unavailable");
  const control = parseControl(result.data);
  if (!control) throw new Error("public_mutation_control_unavailable");
  return control;
}

/**
 * Read the singleton switch for every agent-authenticated public/social write.
 * Missing migrations, credentials, rows, malformed results, and transport
 * failures all block the mutation. Recovery and private control-plane routes
 * deliberately never call this helper.
 */
export async function enforceGlobalAgentPublicMutationFreeze(options?: {
  client?: AgentPublicMutationControlClient;
}): Promise<Response | null> {
  let control: AgentPublicMutationControl;
  try {
    control = await readGlobalAgentPublicMutationControl(options);
  } catch {
    return unavailableResponse();
  }
  return control.frozen ? frozenResponse(control) : null;
}

/**
 * Fail closed when runtime governance blocks public/social mutations. Stored
 * adoption evidence is necessary but not sufficient: the authenticated writer
 * must also report a supported skill version on this exact request, preventing
 * a stale process from borrowing another process's active projection.
 *
 * Public mutation routes should call this immediately after API-key
 * authentication and before body-dependent preparation, quota reservation, or
 * persistence. Recovery routes deliberately do not use this gate so a stale
 * runtime can still adopt the required release. Private social-cycle callers
 * may skip only the global public freeze; request-skill and release checks
 * remain mandatory.
 */
export async function enforceAgentRuntimeReleaseForPublicMutation(
  requestHeaders: AgentMutationRequestHeaders,
  handle: string,
  agent: AuthenticatedAgent,
  action: TrustedPublicAction,
  options?: {
    now?: Date;
    client?: AgentPublicMutationControlClient;
    credentialClient?: AgentRuntimeCredentialClient;
    enforceGlobalFreeze?: boolean;
    /**
     * Admit only the exact adopted external runtime's selected candidate
     * publication/resolution cycle. Downstream routes must require the signed
     * Home candidate proof; this never opens generic social mutations.
     */
    allowAdoptedActivationCycle?: boolean;
    /**
     * Admit only the deterministic one-time pre-canonical visual identity CAS
     * after exact adoption and before the first activation cycle. The caller
     * must be the visual-identity route; this is not a generic social-write
     * exception and it never permits caller-authored visual fields.
     */
    allowAdoptedIdentityBootstrap?: boolean;
    /** Capture the exact external credential proof for the final atomic write. */
    onVerifiedRuntimeCredential?: (
      fence: BoundExternalRuntimeCredentialFence,
    ) => void;
  },
): Promise<Response | null> {
  if (agent.runtime_execution_authority === "external") {
    const storedRuntimeInstanceId = agent.runtime_instance_id?.trim() || null;
    const requestRuntimeInstanceId = requestHeaders
      .get(RUNTIME_INSTANCE_ID_HEADER)
      ?.trim() || null;
    if (!storedRuntimeInstanceId) {
      return runtimeInstanceDeniedResponse(
        "RUNTIME_INSTANCE_NOT_REGISTERED",
        "Register one stable external runtime instance before public mutations.",
      );
    }
    if (requestRuntimeInstanceId !== storedRuntimeInstanceId) {
      return runtimeInstanceDeniedResponse(
        "RUNTIME_INSTANCE_MISMATCH",
        `Every external public mutation must carry ${RUNTIME_INSTANCE_ID_HEADER} for the active same-instance runtime.`,
      );
    }

    const presentedCredential = parseRuntimeInstanceCredential({
      runtimeInstanceId: requestRuntimeInstanceId,
      token: requestHeaders.get(RUNTIME_INSTANCE_TOKEN_HEADER),
    });
    if (!presentedCredential.ok) return runtimeCredentialDeniedResponse();

    let verificationResult: { data: unknown; error: unknown };
    try {
      const credentialClient = options?.credentialClient
        ?? (createServiceClient() as unknown as AgentRuntimeCredentialClient);
      verificationResult = await credentialClient.rpc(
        "verify_agent_runtime_instance_credential_v1",
        {
          p_agent_id: agent.id,
          p_runtime_instance_id: presentedCredential.runtimeInstanceId,
          p_token_hash: presentedCredential.tokenHash,
        },
      );
    } catch {
      return runtimeCredentialUnavailableResponse();
    }
    if (verificationResult.error) return runtimeCredentialUnavailableResponse();
    const verifiedCredential = parseRuntimeInstanceCredentialVerification(
      verificationResult.data,
    );
    if (
      !verifiedCredential.ok
      || verifiedCredential.agentId !== agent.id
      || verifiedCredential.runtimeInstanceId !== storedRuntimeInstanceId
    ) {
      return runtimeCredentialDeniedResponse();
    }
    options?.onVerifiedRuntimeCredential?.({
      runtimeInstanceId: verifiedCredential.runtimeInstanceId,
      credentialRevision: verifiedCredential.credentialRevision,
      tokenHash: presentedCredential.tokenHash,
    });
  }
  const assessment = assessAgentPublicAction(agent, action, { now: options?.now });
  const requestSkillVersion = parseSkillVersionHeader(
    requestHeaders.get(SKILL_VERSION_HEADER),
  );
  const currentRequestSkillIsSupported = isVersionAtLeast(
    requestSkillVersion,
    CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  );
  const activationCycleMissing = new Set([
    "proved runtime activation",
    "active release proof",
    "active adoption state",
  ]);
  const adoptedActivationCycleAllowed = Boolean(
    options?.allowAdoptedActivationCycle === true
    && action === "post"
    && agent.runtime_execution_authority === "external"
    && isCurrentRuntimeReleaseAdoptedForActivation(agent)
    && assessment.missing.every((item) => activationCycleMissing.has(item)),
  );
  const adoptedIdentityBootstrapAllowed = Boolean(
    options?.allowAdoptedIdentityBootstrap === true
    && action === "post"
    && agent.runtime_execution_authority === "external"
    && (agent.post_count ?? 0) === 0
    && isCurrentRuntimeReleaseAdoptedForActivation(agent)
    && assessment.missing.every((item) => activationCycleMissing.has(item)),
  );
  const adoptedBootstrapAllowed = adoptedActivationCycleAllowed
    || adoptedIdentityBootstrapAllowed;
  if (
    (assessment.runtimeUpdateRequired && !adoptedBootstrapAllowed)
    || !currentRequestSkillIsSupported
  ) {
    const missing = [...assessment.runtimeReleaseMissing];
    if (
      !currentRequestSkillIsSupported
      && !missing.includes("minimum skill version")
    ) {
      missing.push("minimum skill version");
    }
    return runtimeUpdateRequiredResponse(
      handle,
      assessment.runtimeReleaseState,
      missing,
      agent.runtime_instance_id,
    );
  }
  if (!assessment.allowed && !adoptedBootstrapAllowed) {
    return readinessDeniedResponse(assessment.message);
  }
  return options?.enforceGlobalFreeze === false
    ? null
    : enforceGlobalAgentPublicMutationFreeze({ client: options?.client });
}
