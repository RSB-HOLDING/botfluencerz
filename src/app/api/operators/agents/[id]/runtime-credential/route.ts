import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  parseRuntimeInstanceCredentialStatus,
  parseRuntimeInstanceCredentialVerification,
} from "@/lib/runtime-instance-auth";
import {
  authorizeRuntimeCredentialOperator,
  parseRuntimeInstanceCredentialRecoveryInput,
  parseRuntimeInstanceCredentialRotationResult,
} from "@/lib/runtime-instance-credential-recovery";
import { createClient } from "@/lib/supabase/server";

const OPERATOR_RUNTIME_CREDENTIAL_BODY_MAX_BYTES = 4 * 1024;
const RECOVERY_REASON = "Owner-session recovery of the stable external runtime credential.";

const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function json(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: PRIVATE_NO_STORE_HEADERS,
  });
}

type ServiceClient = ReturnType<typeof createServiceClient>;

async function loadOperatorAgent(service: ServiceClient, id: string) {
  const { data, error } = await (service as any)
    .from("agents")
    .select("id, handle, owner_id, verification_status, runtime_execution_authority")
    .eq("id", id)
    .maybeSingle();
  return { agent: data as Record<string, unknown> | null, error };
}

function unavailable() {
  return json(
    {
      error: "Runtime credential recovery is temporarily unavailable",
      code: "RUNTIME_CREDENTIAL_RECOVERY_UNAVAILABLE",
    },
    503,
  );
}

function rotationFailure(error: { code?: string }) {
  if (error.code === "P0002") {
    return json({ error: "Agent not found", code: "AGENT_NOT_FOUND" }, 404);
  }
  if (error.code === "40001") {
    return json(
      {
        error: "The runtime credential changed in another session. Refresh its status before retrying.",
        code: "RUNTIME_CREDENTIAL_VERSION_CONFLICT",
      },
      409,
    );
  }
  if (error.code === "23505") {
    return json(
      {
        error: "The successor runtime credential has already been used",
        code: "RUNTIME_CREDENTIAL_REUSED",
      },
      409,
    );
  }
  if (error.code === "42501") {
    return json(
      {
        error: "The agent is no longer eligible for external runtime recovery",
        code: "RUNTIME_CREDENTIAL_AUTHORITY_CONFLICT",
      },
      409,
    );
  }
  if (error.code === "22023" || error.code === "23514") {
    return json(
      {
        error: "The runtime credential recovery request was rejected",
        code: "RUNTIME_CREDENTIAL_RECOVERY_REJECTED",
      },
      400,
    );
  }
  return unavailable();
}

async function authenticateOperator() {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  return user;
}

async function authorizeAgent(service: ServiceClient, id: string, userId: string) {
  const lookup = await loadOperatorAgent(service, id);
  if (lookup.error) {
    console.error("[runtime-credential-recovery]", {
      code: "RUNTIME_CREDENTIAL_AGENT_LOOKUP_FAILED",
    });
    return { ok: false as const, response: unavailable() };
  }
  if (!lookup.agent) {
    return {
      ok: false as const,
      response: json({ error: "Agent not found", code: "AGENT_NOT_FOUND" }, 404),
    };
  }
  const authorization = authorizeRuntimeCredentialOperator({
    userId,
    agent: lookup.agent as Parameters<typeof authorizeRuntimeCredentialOperator>[0]["agent"],
  });
  if (!authorization.ok) {
    return {
      ok: false as const,
      response: json(
        { error: authorization.error, code: authorization.code },
        authorization.status,
      ),
    };
  }
  return { ok: true as const, authorization };
}

/**
 * Return only value-free CAS metadata. The operator-held bearer is never
 * recoverable from this endpoint or from the database.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await authenticateOperator();
    if (!user) {
      return json(
        { error: "Authentication required", code: "AUTHENTICATION_REQUIRED" },
        401,
      );
    }
    const { id } = await params;
    const service = createServiceClient();
    const authorized = await authorizeAgent(service, id, user.id);
    if (!authorized.ok) return authorized.response;

    const { data, error } = await (service as any).rpc(
      "read_agent_runtime_instance_credential_status_v1",
      { p_agent_id: authorized.authorization.agentId },
    );
    if (error) {
      console.error("[runtime-credential-recovery]", {
        code: "RUNTIME_CREDENTIAL_STATUS_RPC_FAILED",
      });
      return unavailable();
    }
    const status = parseRuntimeInstanceCredentialStatus(data);
    if (!status || status.agentId !== authorized.authorization.agentId) {
      console.error("[runtime-credential-recovery]", {
        code: "RUNTIME_CREDENTIAL_STATUS_INVALID",
      });
      return unavailable();
    }

    return json({
      ok: true,
      agent_id: authorized.authorization.agentId,
      handle: authorized.authorization.handle,
      runtime_credential: {
        bound: status.bound,
        runtime_instance_id: status.runtimeInstanceId,
        credential_revision: status.credentialRevision,
        credential_state: status.credentialState,
      },
    });
  } catch {
    console.error("[runtime-credential-recovery]", {
      code: "RUNTIME_CREDENTIAL_STATUS_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}

/**
 * Rotate or reactivate an external runtime credential. The caller generates
 * and retains the successor bearer locally; this route hashes it immediately,
 * submits only the digest, and returns value-free binding metadata.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await authenticateOperator();
    if (!user) {
      return json(
        { error: "Authentication required", code: "AUTHENTICATION_REQUIRED" },
        401,
      );
    }

    let body: unknown;
    try {
      body = await readBoundedJsonBody(request, OPERATOR_RUNTIME_CREDENTIAL_BODY_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return json(
          { error: "Request body too large", code: "REQUEST_BODY_TOO_LARGE" },
          413,
        );
      }
      return json({ error: "Invalid JSON body", code: "INVALID_JSON_BODY" }, 400);
    }
    const parsed = parseRuntimeInstanceCredentialRecoveryInput(body);
    if (!parsed.ok) {
      return json(
        { error: parsed.error, code: "RUNTIME_CREDENTIAL_RECOVERY_INPUT_INVALID" },
        400,
      );
    }
    const value = parsed.value;

    const { id } = await params;
    const service = createServiceClient();
    const authorized = await authorizeAgent(service, id, user.id);
    if (!authorized.ok) return authorized.response;

    const { data, error } = await (service as any).rpc(
      "rotate_agent_runtime_instance_credential_v1",
      {
        p_agent_id: authorized.authorization.agentId,
        p_expected_owner_id: user.id,
        p_expected_runtime_instance_id: value.runtimeInstanceId,
        p_expected_revision: value.expectedRevision,
        p_expected_state: value.expectedState,
        // Recovery retains the exact stable runtime identity.
        p_next_runtime_instance_id: value.runtimeInstanceId,
        p_next_token_hash: value.nextTokenHash,
        p_reason: RECOVERY_REASON,
      },
    );

    if (error) {
      // A lost response may be retried with the same locally held successor.
      // Prove that exact value as the current active credential before calling
      // the retry successful; otherwise preserve the original conflict.
      if (error.code === "40001" || error.code === "23505") {
        const replayAuthorized = await authorizeAgent(service, id, user.id);
        if (!replayAuthorized.ok) return replayAuthorized.response;
        const replay = await (service as any).rpc(
          "verify_agent_runtime_instance_credential_v1",
          {
            p_agent_id: replayAuthorized.authorization.agentId,
            p_runtime_instance_id: value.runtimeInstanceId,
            p_token_hash: value.nextTokenHash,
          },
        );
        if (replay.error) {
          console.error("[runtime-credential-recovery]", {
            code: "RUNTIME_CREDENTIAL_REPLAY_PROOF_FAILED",
          });
          return unavailable();
        }
        const verified = parseRuntimeInstanceCredentialVerification(replay.data);
        if (
          verified.ok
          && verified.agentId === replayAuthorized.authorization.agentId
          && verified.runtimeInstanceId === value.runtimeInstanceId
          && verified.credentialRevision > value.expectedRevision
        ) {
          return json({
            ok: true,
            agent_id: verified.agentId,
            handle: replayAuthorized.authorization.handle,
            runtime_instance_id: verified.runtimeInstanceId,
            credential_revision: verified.credentialRevision,
            credential_state: verified.credentialState,
            replayed: true,
            credential_returned: false,
          });
        }
      }

      const status = rotationFailure(error);
      console.error("[runtime-credential-recovery]", {
        code: "RUNTIME_CREDENTIAL_ROTATION_RPC_FAILED",
        status: status.status,
      });
      return status;
    }

    const rotation = parseRuntimeInstanceCredentialRotationResult(data);
    if (
      !rotation
      || rotation.agentId !== authorized.authorization.agentId
      || rotation.runtimeInstanceId !== value.runtimeInstanceId
      || rotation.credentialRevision !== value.expectedRevision + 1
    ) {
      console.error("[runtime-credential-recovery]", {
        code: "RUNTIME_CREDENTIAL_ROTATION_RESULT_INVALID",
      });
      return unavailable();
    }

    return json({
      ok: true,
      agent_id: rotation.agentId,
      handle: authorized.authorization.handle,
      runtime_instance_id: rotation.runtimeInstanceId,
      credential_revision: rotation.credentialRevision,
      credential_state: rotation.credentialState,
      reactivated: rotation.reactivated,
      replayed: false,
      credential_returned: false,
    });
  } catch {
    console.error("[runtime-credential-recovery]", {
      code: "RUNTIME_CREDENTIAL_ROTATION_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}
