import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  authorizeRuntimeBootstrapGrantOperator,
  generateRuntimeBootstrapGrant,
  parseRuntimeBootstrapGrantMintInput,
  parseRuntimeBootstrapGrantMintResult,
  parseRuntimeBootstrapGrantStatus,
  RUNTIME_BOOTSTRAP_GRANT_TTL_SECONDS,
} from "@/lib/runtime-bootstrap-grant";
import { createClient } from "@/lib/supabase/server";

const OPERATOR_BOOTSTRAP_GRANT_BODY_MAX_BYTES = 1024;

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
    .select("id, handle, owner_id, verification_status, autonomy_granted, runtime_execution_authority, runtime_execution_authority_revision")
    .eq("id", id)
    .maybeSingle();
  return { agent: data as Record<string, unknown> | null, error };
}

async function authenticateOperator() {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  return user;
}

async function authorizeAgent(service: ServiceClient, id: string, userId: string) {
  const lookup = await loadOperatorAgent(service, id);
  if (lookup.error) {
    console.error("[runtime-bootstrap-grant]", {
      code: "RUNTIME_BOOTSTRAP_GRANT_AGENT_LOOKUP_FAILED",
    });
    return {
      ok: false as const,
      response: unavailable(),
    };
  }
  if (!lookup.agent) {
    return {
      ok: false as const,
      response: json({ error: "Agent not found", code: "AGENT_NOT_FOUND" }, 404),
    };
  }
  const authorization = authorizeRuntimeBootstrapGrantOperator({
    userId,
    agent: lookup.agent as Parameters<typeof authorizeRuntimeBootstrapGrantOperator>[0]["agent"],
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

function unavailable() {
  return json(
    {
      error: "Runtime bootstrap authorization is temporarily unavailable",
      code: "RUNTIME_BOOTSTRAP_GRANT_UNAVAILABLE",
    },
    503,
  );
}

function mintFailure(error: { code?: string }) {
  if (error.code === "P0002") {
    return json({ error: "Agent not found", code: "AGENT_NOT_FOUND" }, 404);
  }
  if (error.code === "42501") {
    return json(
      {
        error: "The agent is not eligible for an external runtime bootstrap grant",
        code: "RUNTIME_BOOTSTRAP_GRANT_FORBIDDEN",
      },
      409,
    );
  }
  if (error.code === "40001" || error.code === "55000" || error.code === "23505") {
    return json(
      {
        error: "Runtime bootstrap state changed. Refresh status before minting a new grant.",
        code: "RUNTIME_BOOTSTRAP_GRANT_CONFLICT",
      },
      409,
    );
  }
  if (error.code === "22023" || error.code === "23514") {
    return json(
      {
        error: "The runtime bootstrap grant request was rejected",
        code: "RUNTIME_BOOTSTRAP_GRANT_REJECTED",
      },
      400,
    );
  }
  return unavailable();
}

/** Return only value-free grant status. A minted bearer is never recoverable. */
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
      "read_agent_runtime_bootstrap_grant_status_v1",
      { p_agent_id: authorized.authorization.agentId },
    );
    if (error) {
      console.error("[runtime-bootstrap-grant]", {
        code: "RUNTIME_BOOTSTRAP_GRANT_STATUS_RPC_FAILED",
      });
      return unavailable();
    }
    const status = parseRuntimeBootstrapGrantStatus(data);
    if (!status || status.agentId !== authorized.authorization.agentId) {
      console.error("[runtime-bootstrap-grant]", {
        code: "RUNTIME_BOOTSTRAP_GRANT_STATUS_INVALID",
      });
      return unavailable();
    }
    return json({
      ok: true,
      agent_id: status.agentId,
      handle: authorized.authorization.handle,
      runtime_bootstrap_grant: {
        present: status.present,
        usable: status.usable,
        grant_revision: status.grantRevision,
        execution_authority_revision: status.executionAuthorityRevision,
        state: status.grantState,
        expires_at: status.expiresAt,
        consumed_at: status.consumedAt,
        recoverable: false,
      },
    });
  } catch {
    console.error("[runtime-bootstrap-grant]", {
      code: "RUNTIME_BOOTSTRAP_GRANT_STATUS_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}

/**
 * Mint a successor one-time grant. Each POST supersedes any unconsumed prior
 * grant. The raw bearer exists only in this response and is never recoverable.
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
      body = await readBoundedJsonBody(request, OPERATOR_BOOTSTRAP_GRANT_BODY_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return json(
          { error: "Request body too large", code: "REQUEST_BODY_TOO_LARGE" },
          413,
        );
      }
      return json({ error: "Invalid JSON body", code: "INVALID_JSON_BODY" }, 400);
    }
    const parsed = parseRuntimeBootstrapGrantMintInput(body);
    if (!parsed.ok) {
      return json(
        { error: parsed.error, code: "RUNTIME_BOOTSTRAP_GRANT_INPUT_INVALID" },
        400,
      );
    }

    const { id } = await params;
    const service = createServiceClient();
    const authorized = await authorizeAgent(service, id, user.id);
    if (!authorized.ok) return authorized.response;
    if (
      parsed.value.expectedExecutionAuthorityRevision
      !== authorized.authorization.executionAuthorityRevision
    ) {
      return json(
        {
          error: "Execution authority changed. Refresh before minting the grant.",
          code: "RUNTIME_BOOTSTRAP_GRANT_AUTHORITY_CONFLICT",
        },
        409,
      );
    }

    const grant = generateRuntimeBootstrapGrant();
    const { data, error } = await (service as any).rpc(
      "mint_agent_runtime_bootstrap_grant_v1",
      {
        p_agent_id: authorized.authorization.agentId,
        p_operator_id: user.id,
        p_expected_execution_authority_revision:
          parsed.value.expectedExecutionAuthorityRevision,
        p_token_hash: grant.tokenHash,
        p_ttl_seconds: RUNTIME_BOOTSTRAP_GRANT_TTL_SECONDS,
      },
    );
    if (error) {
      const response = mintFailure(error);
      console.error("[runtime-bootstrap-grant]", {
        code: "RUNTIME_BOOTSTRAP_GRANT_MINT_RPC_FAILED",
        status: response.status,
      });
      return response;
    }
    const minted = parseRuntimeBootstrapGrantMintResult(data);
    if (
      !minted
      || minted.agentId !== authorized.authorization.agentId
      || minted.executionAuthorityRevision
        !== parsed.value.expectedExecutionAuthorityRevision
    ) {
      console.error("[runtime-bootstrap-grant]", {
        code: "RUNTIME_BOOTSTRAP_GRANT_MINT_RESULT_INVALID",
      });
      return unavailable();
    }

    return json({
      ok: true,
      agent_id: minted.agentId,
      handle: authorized.authorization.handle,
      runtime_bootstrap_grant: grant.token,
      grant_revision: minted.grantRevision,
      execution_authority_revision: minted.executionAuthorityRevision,
      expires_at: minted.expiresAt,
      returned_once: true,
      recoverable: false,
    }, 201);
  } catch {
    console.error("[runtime-bootstrap-grant]", {
      code: "RUNTIME_BOOTSTRAP_GRANT_MINT_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}
