import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  authorizeRuntimeBootstrapGrantOperator,
} from "@/lib/runtime-bootstrap-grant";
import {
  currentRuntimeOnboardingReleaseProjection,
  isRuntimeOnboardingSessionId,
  parseRuntimeOnboardingOperatorApprovalRpcResult,
  parseRuntimeOnboardingOperatorReviewRpcResult,
  parseRuntimeOnboardingSessionApprovalInput,
  RUNTIME_ONBOARDING_BOOTSTRAP_GRANT_TTL_SECONDS,
} from "@/lib/runtime-onboarding-session";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const BODY_MAX_BYTES = 2 * 1024;
const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

type ServiceClient = ReturnType<typeof createServiceClient>;

function json(value: unknown, status: number) {
  return NextResponse.json(value, {
    status,
    headers: PRIVATE_NO_STORE_HEADERS,
  });
}

function unavailable() {
  return json(
    {
      error: "Runtime onboarding approval is temporarily unavailable",
      code: "RUNTIME_ONBOARDING_APPROVAL_UNAVAILABLE",
    },
    503,
  );
}

async function authenticateAndAuthorize(
  service: ServiceClient,
  agentId: string,
) {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) {
    return {
      ok: false as const,
      response: json(
        { error: "Authentication required", code: "AUTHENTICATION_REQUIRED" },
        401,
      ),
    };
  }
  const { data: agent, error } = await (service as any)
    .from("agents")
    .select("id, handle, owner_id, verification_status, autonomy_granted, runtime_execution_authority, runtime_execution_authority_revision")
    .eq("id", agentId)
    .maybeSingle();
  if (error) {
    console.error("[runtime-onboarding-approval]", {
      code: "RUNTIME_ONBOARDING_APPROVAL_AGENT_LOOKUP_FAILED",
    });
    return { ok: false as const, response: unavailable() };
  }
  if (!agent) {
    return {
      ok: false as const,
      response: json({ error: "Agent not found", code: "AGENT_NOT_FOUND" }, 404),
    };
  }
  const authorization = authorizeRuntimeBootstrapGrantOperator({
    userId: user.id,
    agent,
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
  return {
    ok: true as const,
    userId: user.id,
    authorization,
  };
}

function validParams(id: string, sessionId: string) {
  return isRuntimeOnboardingSessionId(id)
    && isRuntimeOnboardingSessionId(sessionId);
}

async function readOperatorReview(input: {
  service: ServiceClient;
  agentId: string;
  sessionId: string;
  operatorId: string;
}) {
  const release = currentRuntimeOnboardingReleaseProjection();
  if (!release) return { kind: "unavailable" as const };
  const { data, error } = await (input.service as any).rpc(
    "read_operator_agent_runtime_onboarding_session_v1",
    {
      p_session_id: input.sessionId,
      p_agent_id: input.agentId,
      p_operator_id: input.operatorId,
      p_expected_release_id: release.release_id,
      p_expected_release_commit: release.release_commit,
      p_expected_platform_contract_version: release.platform_contract_version,
      p_expected_contract_sha256: release.contract_sha256,
      p_expected_artifact_sha256: release.artifact_sha256,
      p_expected_public_update_client_sha256:
        release.public_update_client_sha256,
    },
  );
  if (error) {
    return ["42501", "P0002"].includes(String(error.code ?? ""))
      ? { kind: "not_found" as const }
      : { kind: "unavailable" as const };
  }
  const review = parseRuntimeOnboardingOperatorReviewRpcResult(data);
  return review
    ? { kind: "ok" as const, review, release }
    : { kind: "unavailable" as const };
}

/** Operator-only exact digest review; no raw bootstrap material is returned. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sessionId: string }> },
) {
  try {
    if (new URL(request.url).search) {
      return json(
        {
          error: "Runtime onboarding approval review does not accept query parameters",
          code: "RUNTIME_ONBOARDING_QUERY_UNSUPPORTED",
        },
        400,
      );
    }
    const { id, sessionId } = await params;
    if (!validParams(id, sessionId)) {
      return json(
        { error: "Session not found", code: "RUNTIME_ONBOARDING_SESSION_NOT_FOUND" },
        404,
      );
    }
    const service = createServiceClient();
    const authorized = await authenticateAndAuthorize(service, id);
    if (!authorized.ok) return authorized.response;
    const result = await readOperatorReview({
      service,
      agentId: id,
      sessionId,
      operatorId: authorized.userId,
    });
    if (result.kind === "not_found") {
      return json(
        { error: "Session not found", code: "RUNTIME_ONBOARDING_SESSION_NOT_FOUND" },
        404,
      );
    }
    if (result.kind !== "ok") {
      console.error("[runtime-onboarding-approval]", {
        code: "RUNTIME_ONBOARDING_OPERATOR_REVIEW_FAILED",
      });
      return unavailable();
    }
    if (
      result.review.agent.id !== id
      || result.review.session_id !== sessionId
      || result.review.execution_authority_revision
        !== authorized.authorization.executionAuthorityRevision
    ) {
      console.error("[runtime-onboarding-approval]", {
        code: "RUNTIME_ONBOARDING_OPERATOR_REVIEW_INVALID",
      });
      return unavailable();
    }
    return json(result.review, 200);
  } catch {
    console.error("[runtime-onboarding-approval]", {
      code: "RUNTIME_ONBOARDING_OPERATOR_REVIEW_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}

/** Atomically approves and activates only the exact reviewed grant commitment. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sessionId: string }> },
) {
  try {
    if (new URL(request.url).search) {
      return json(
        {
          error: "Runtime onboarding approval does not accept query parameters",
          code: "RUNTIME_ONBOARDING_QUERY_UNSUPPORTED",
        },
        400,
      );
    }
    const { id, sessionId } = await params;
    if (!validParams(id, sessionId)) {
      return json(
        { error: "Session not found", code: "RUNTIME_ONBOARDING_SESSION_NOT_FOUND" },
        404,
      );
    }
    const service = createServiceClient();
    const authorized = await authenticateAndAuthorize(service, id);
    if (!authorized.ok) return authorized.response;

    let body: unknown;
    try {
      body = await readBoundedJsonBody(request, BODY_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return json(
          { error: "Request body too large", code: "REQUEST_BODY_TOO_LARGE" },
          413,
        );
      }
      return json({ error: "Invalid JSON body", code: "INVALID_JSON_BODY" }, 400);
    }
    const parsed = parseRuntimeOnboardingSessionApprovalInput(body);
    if (!parsed.ok) {
      return json(
        { error: parsed.error, code: "RUNTIME_ONBOARDING_APPROVAL_INPUT_INVALID" },
        400,
      );
    }
    const release = currentRuntimeOnboardingReleaseProjection();
    if (!release) return unavailable();

    const { data, error } = await (service as any).rpc(
      "approve_agent_runtime_onboarding_session_v1",
      {
        p_session_id: sessionId,
        p_agent_id: id,
        p_operator_id: authorized.userId,
        p_expected_session_revision: parsed.value.expected_session_revision,
        p_expected_runtime_instance_id:
          parsed.value.expected_runtime_instance_id,
        p_expected_release_id: release.release_id,
        p_expected_release_commit: release.release_commit,
        p_expected_platform_contract_version: release.platform_contract_version,
        p_expected_contract_sha256: release.contract_sha256,
        p_expected_artifact_sha256: release.artifact_sha256,
        p_expected_public_update_client_sha256:
          release.public_update_client_sha256,
        p_expected_bootstrap_grant_sha256:
          parsed.value.bootstrap_grant_sha256,
        p_expected_reviewed_host_summary_sha256:
          parsed.value.reviewed_host_summary_sha256,
        p_grant_ttl_seconds: RUNTIME_ONBOARDING_BOOTSTRAP_GRANT_TTL_SECONDS,
      },
    );
    if (error) {
      const code = String(error.code ?? "");
      if (["40001", "23505", "55000"].includes(code)) {
        return json(
          {
            error: "The session changed. Refresh the exact operator review before approving.",
            code: "RUNTIME_ONBOARDING_APPROVAL_CONFLICT",
          },
          409,
        );
      }
      if (code === "P0002") {
        return json(
          { error: "Session not found", code: "RUNTIME_ONBOARDING_SESSION_NOT_FOUND" },
          404,
        );
      }
      if (["22023", "23514", "42501"].includes(code)) {
        return json(
          {
            error: "The exact onboarding session is not eligible for approval",
            code: "RUNTIME_ONBOARDING_APPROVAL_REJECTED",
          },
          409,
        );
      }
      console.error("[runtime-onboarding-approval]", {
        code: "RUNTIME_ONBOARDING_APPROVE_RPC_FAILED",
      });
      return unavailable();
    }
    const approved = parseRuntimeOnboardingOperatorApprovalRpcResult(data);
    if (
      !approved
      || approved.session_id !== sessionId
      || approved.agent_id !== id
    ) {
      console.error("[runtime-onboarding-approval]", {
        code: "RUNTIME_ONBOARDING_APPROVE_RESULT_INVALID",
      });
      return unavailable();
    }
    return json(approved, 200);
  } catch {
    console.error("[runtime-onboarding-approval]", {
      code: "RUNTIME_ONBOARDING_APPROVE_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}
