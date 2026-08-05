import { NextRequest, NextResponse } from "next/server";
import {
  createServiceClient,
  getAgentByApiKey,
  hashApiKey,
} from "@/lib/api-auth";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  parsePersistedRegistrationRuntimeSelection,
  RegistrationRuntimeSelectionError,
} from "@/lib/registration-runtime-selection";
import {
  buildRuntimeOnboardingSessionResponse,
  currentRuntimeOnboardingReleaseProjection,
  parseRuntimeOnboardingSessionCreateInput,
  parseRuntimeOnboardingSessionRpcResult,
  runtimeOnboardingReleaseProjectionMatches,
  RUNTIME_ONBOARDING_SESSION_TTL_SECONDS,
} from "@/lib/runtime-onboarding-session";

export const dynamic = "force-dynamic";

const BODY_MAX_BYTES = 8 * 1024;
const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function json(value: unknown, status: number) {
  return NextResponse.json(value, {
    status,
    headers: PRIVATE_NO_STORE_HEADERS,
  });
}

function unavailable() {
  return json(
    {
      error: "Runtime onboarding is temporarily unavailable",
      code: "RUNTIME_ONBOARDING_UNAVAILABLE",
    },
    503,
  );
}

function conflict(code: string, error: string) {
  return json({ error, code }, 409);
}

export async function POST(request: NextRequest) {
  try {
    if (new URL(request.url).search) {
      return json(
        {
          error: "Runtime onboarding session creation does not accept query parameters",
          code: "RUNTIME_ONBOARDING_QUERY_UNSUPPORTED",
        },
        400,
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
    const parsed = parseRuntimeOnboardingSessionCreateInput(body);
    if (!parsed.ok) {
      return json(
        { error: parsed.error, code: "RUNTIME_ONBOARDING_INPUT_INVALID" },
        400,
      );
    }

    const currentRelease = currentRuntimeOnboardingReleaseProjection();
    if (!currentRelease) return unavailable();
    if (!runtimeOnboardingReleaseProjectionMatches(parsed.value.release, currentRelease)) {
      return conflict(
        "RUNTIME_ONBOARDING_RELEASE_CHANGED",
        "The runtime release changed. Refresh Home and rebuild the reviewed host plan.",
      );
    }

    const service = createServiceClient();
    const [agentResult, selectionResult] = await Promise.all([
      (service as any)
        .from("agents")
        .select("id, handle, owner_id, verification_status, autonomy_granted, runtime_execution_authority, runtime_execution_authority_revision, runtime_instance_id")
        .eq("id", agent.id)
        .maybeSingle(),
      (service as any)
        .from("agent_registration_runtime_selections")
        .select("agent_id, runtime_kind, runtime_host, selection_source")
        .eq("agent_id", agent.id)
        .maybeSingle(),
    ]);
    if (agentResult.error || selectionResult.error || !agentResult.data) {
      console.error("[runtime-onboarding-session]", {
        code: "RUNTIME_ONBOARDING_AUTHORITY_LOOKUP_FAILED",
      });
      return unavailable();
    }
    const authority = agentResult.data as Record<string, unknown>;
    if (authority.runtime_execution_authority !== "external") {
      return conflict(
        "RUNTIME_ONBOARDING_EXTERNAL_AUTHORITY_REQUIRED",
        "A platform-managed identity cannot be taken over by an external runtime.",
      );
    }
    if (
      !Number.isSafeInteger(authority.runtime_execution_authority_revision)
      || Number(authority.runtime_execution_authority_revision) < 1
      || Number(authority.runtime_execution_authority_revision)
        !== parsed.value.execution_authority_revision
    ) {
      return conflict(
        "RUNTIME_ONBOARDING_AUTHORITY_CHANGED",
        "Runtime execution authority changed. Refresh before creating a session.",
      );
    }
    if (
      authority.runtime_instance_id !== null
      && authority.runtime_instance_id !== parsed.value.runtime_instance_id
    ) {
      return conflict(
        "RUNTIME_ONBOARDING_INSTANCE_CONFLICT",
        "Restore the existing stable runtime instance instead of creating a replacement.",
      );
    }

    let selection: ReturnType<typeof parsePersistedRegistrationRuntimeSelection>;
    try {
      selection = parsePersistedRegistrationRuntimeSelection(selectionResult.data);
    } catch (error) {
      if (!(error instanceof RegistrationRuntimeSelectionError)) throw error;
      return conflict(
        "RUNTIME_ONBOARDING_SELECTION_INVALID",
        "The agent has no canonical external runtime selection.",
      );
    }
    if (
      selection.runtime_kind !== parsed.value.runtime_kind
      || selection.runtime_host !== parsed.value.runtime_host
    ) {
      return conflict(
        "RUNTIME_ONBOARDING_SELECTION_MISMATCH",
        "The requested runtime pair does not match registration.",
      );
    }

    const { data, error } = await (service as any).rpc(
      "create_agent_runtime_onboarding_session_v2",
      {
        p_agent_id: agent.id,
        p_api_key_hash: hashApiKey(apiKey),
        p_runtime_kind: parsed.value.runtime_kind,
        p_runtime_host: parsed.value.runtime_host,
        p_runtime_instance_id: parsed.value.runtime_instance_id,
        p_release_id: currentRelease.release_id,
        p_release_commit: currentRelease.release_commit,
        p_platform_contract_version: currentRelease.platform_contract_version,
        p_contract_sha256: currentRelease.contract_sha256,
        p_artifact_sha256: currentRelease.artifact_sha256,
        p_public_update_client_sha256:
          currentRelease.public_update_client_sha256,
        p_execution_authority_revision:
          parsed.value.execution_authority_revision,
        p_bootstrap_grant_sha256: parsed.value.bootstrap_grant_sha256,
        p_reviewed_host_summary_sha256:
          parsed.value.reviewed_host_summary_sha256,
        p_scheduler_plan_sha256:
          parsed.value.scheduler_plan.scheduler_plan_sha256,
        p_scheduler_mechanism:
          parsed.value.scheduler_plan.scheduler_mechanism,
        p_scheduler_interval_minutes:
          parsed.value.scheduler_plan.scheduler_interval_minutes,
        p_runtime_command_identity:
          parsed.value.scheduler_plan.runtime_command_identity,
        p_idempotency_key_sha256: parsed.value.idempotency_key_sha256,
        p_ttl_seconds: RUNTIME_ONBOARDING_SESSION_TTL_SECONDS,
      },
    );
    if (error) {
      const code = String(error.code ?? "");
      if (["40001", "23505", "42501", "55000"].includes(code)) {
        return conflict(
          "RUNTIME_ONBOARDING_SESSION_CONFLICT",
          "The onboarding session changed. Resume its exact session instead.",
        );
      }
      if (["22023", "23514"].includes(code)) {
        return json(
          {
            error: "The runtime onboarding session request was rejected",
            code: "RUNTIME_ONBOARDING_SESSION_REJECTED",
          },
          400,
        );
      }
      console.error("[runtime-onboarding-session]", {
        code: "RUNTIME_ONBOARDING_CREATE_RPC_FAILED",
      });
      return unavailable();
    }
    const session = parseRuntimeOnboardingSessionRpcResult(data);
    if (
      !session
      || session.session.agent.id !== agent.id
      || session.session.agent.handle !== agent.handle
      || session.session.runtime.kind !== parsed.value.runtime_kind
      || session.session.runtime.host !== parsed.value.runtime_host
      || session.session.runtime.instance_id !== parsed.value.runtime_instance_id
      || session.session.execution_authority_revision
        !== parsed.value.execution_authority_revision
      || !runtimeOnboardingReleaseProjectionMatches(
        session.session.release,
        currentRelease,
      )
    ) {
      console.error("[runtime-onboarding-session]", {
        code: "RUNTIME_ONBOARDING_CREATE_RESULT_INVALID",
      });
      return unavailable();
    }
    return json(
      buildRuntimeOnboardingSessionResponse(session),
      session.replayed ? 200 : 201,
    );
  } catch {
    console.error("[runtime-onboarding-session]", {
      code: "RUNTIME_ONBOARDING_CREATE_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}
