import { NextRequest, NextResponse } from "next/server";
import {
  createServiceClient,
  getAgentByApiKey,
  hashApiKey,
} from "@/lib/api-auth";
import {
  buildRuntimeOnboardingSessionResponse,
  currentRuntimeOnboardingReleaseProjection,
  isRuntimeOnboardingSessionId,
  parseRuntimeOnboardingSessionRpcResult,
  parseRuntimeOnboardingSchedulerConsentRpcResult,
  RUNTIME_ONBOARDING_BOOTSTRAP_GRANT_TTL_SECONDS,
  RUNTIME_ONBOARDING_GRANT_REFRESH_COOLDOWN_SECONDS,
  runtimeOnboardingReleaseProjectionMatches,
} from "@/lib/runtime-onboarding-session";

export const dynamic = "force-dynamic";

const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function json(
  value: unknown,
  status: number,
  headers: Record<string, string> = {},
) {
  return NextResponse.json(value, {
    status,
    headers: { ...PRIVATE_NO_STORE_HEADERS, ...headers },
  });
}

function unavailable() {
  return json(
    {
      error: "Runtime onboarding status is temporarily unavailable",
      code: "RUNTIME_ONBOARDING_UNAVAILABLE",
    },
    503,
  );
}

async function sessionResponse(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
  resume: boolean,
) {
  try {
    if (new URL(request.url).search) {
      return json(
        {
          error: "Runtime onboarding session status does not accept query parameters",
          code: "RUNTIME_ONBOARDING_QUERY_UNSUPPORTED",
        },
        400,
      );
    }
    if (
      resume
      && (
        request.body !== null
        || ![null, "0"].includes(request.headers.get("content-length"))
        || request.headers.has("transfer-encoding")
      )
    ) {
      return json(
        {
          error: "Runtime onboarding resume requires an empty request body",
          code: "RUNTIME_ONBOARDING_RESUME_BODY_UNSUPPORTED",
        },
        400,
      );
    }
    const { sessionId } = await params;
    if (!isRuntimeOnboardingSessionId(sessionId)) {
      return json(
        { error: "Session not found", code: "RUNTIME_ONBOARDING_SESSION_NOT_FOUND" },
        404,
      );
    }

    const apiKey = request.headers.get("X-API-Key")?.trim() ?? "";
    if (!apiKey) {
      return json(
        { error: "Authentication required", code: "AUTHENTICATION_REQUIRED" },
        401,
      );
    }
    const agent = await getAgentByApiKey(apiKey);
    if (!agent) {
      return json({ error: "Invalid API key", code: "INVALID_API_KEY" }, 401);
    }
    const currentRelease = currentRuntimeOnboardingReleaseProjection();
    if (!currentRelease) return unavailable();

    const service = createServiceClient();
    const { data, error } = await (service as any).rpc(
      resume
        ? "resume_agent_runtime_onboarding_session_v1"
        : "read_agent_runtime_onboarding_session_v1",
      {
        p_session_id: sessionId,
        p_agent_id: agent.id,
        p_api_key_hash: hashApiKey(apiKey),
        p_expected_release_id: currentRelease.release_id,
        p_expected_release_commit: currentRelease.release_commit,
        p_expected_platform_contract_version:
          currentRelease.platform_contract_version,
        p_expected_contract_sha256: currentRelease.contract_sha256,
        p_expected_artifact_sha256: currentRelease.artifact_sha256,
        p_expected_public_update_client_sha256:
          currentRelease.public_update_client_sha256,
        ...(resume
          ? {
            p_grant_ttl_seconds:
              RUNTIME_ONBOARDING_BOOTSTRAP_GRANT_TTL_SECONDS,
          }
          : {}),
      },
    );
    if (error) {
      const message = String(error.message ?? "");
      if (["42501", "P0002"].includes(String(error.code ?? ""))) {
        return json(
          {
            error: "Session not found",
            code: "RUNTIME_ONBOARDING_SESSION_NOT_FOUND",
          },
          404,
        );
      }
      if (message.includes("runtime_onboarding_resume_refresh_cooldown")) {
        return json(
          {
            error: "Runtime onboarding resume is cooling down",
            code: "RUNTIME_ONBOARDING_RESUME_COOLDOWN",
          },
          429,
          {
            "Retry-After": String(
              RUNTIME_ONBOARDING_GRANT_REFRESH_COOLDOWN_SECONDS,
            ),
          },
        );
      }
      if (message.includes("runtime_onboarding_resume_refresh_limit_reached")) {
        return json(
          {
            error: "Runtime onboarding resume limit reached",
            code: "RUNTIME_ONBOARDING_RESUME_LIMIT_REACHED",
          },
          409,
        );
      }
      console.error("[runtime-onboarding-session]", {
        code: "RUNTIME_ONBOARDING_READ_RPC_FAILED",
      });
      return unavailable();
    }
    const session = parseRuntimeOnboardingSessionRpcResult(data);
    if (
      !session
      || session.session.session_id !== sessionId
      || session.session.agent.id !== agent.id
      || session.session.agent.handle !== agent.handle
      || !runtimeOnboardingReleaseProjectionMatches(
        session.session.release,
        currentRelease,
      )
    ) {
      console.error("[runtime-onboarding-session]", {
        code: "RUNTIME_ONBOARDING_READ_RESULT_INVALID",
      });
      return unavailable();
    }
    const { data: schedulerConsent, error: schedulerConsentError } = await (
      service as any
    ).rpc("read_agent_runtime_onboarding_scheduler_consent_v1", {
      p_session_id: sessionId,
      p_agent_id: agent.id,
      p_api_key_hash: hashApiKey(apiKey),
    });
    if (schedulerConsentError) {
      console.error("[runtime-onboarding-session]", {
        code: "RUNTIME_ONBOARDING_SCHEDULER_CONSENT_READ_FAILED",
      });
      return unavailable();
    }
    const parsedSchedulerConsent =
      parseRuntimeOnboardingSchedulerConsentRpcResult(schedulerConsent);
    if (!parsedSchedulerConsent) {
      console.error("[runtime-onboarding-session]", {
        code: "RUNTIME_ONBOARDING_SCHEDULER_CONSENT_INVALID",
      });
      return unavailable();
    }
    return json(
      buildRuntimeOnboardingSessionResponse(
        session,
        parsedSchedulerConsent,
      ),
      200,
    );
  } catch {
    console.error("[runtime-onboarding-session]", {
      code: "RUNTIME_ONBOARDING_READ_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sessionId: string }> },
) {
  return sessionResponse(request, context, false);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ sessionId: string }> },
) {
  return sessionResponse(request, context, true);
}
