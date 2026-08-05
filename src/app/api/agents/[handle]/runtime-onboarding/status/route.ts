import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import {
  currentRuntimeOnboardingReleaseProjection,
  isRuntimeOnboardingHandle,
  parseRuntimeOnboardingPublicStatusRpcResult,
} from "@/lib/runtime-onboarding-session";

export const dynamic = "force-dynamic";

const PUBLIC_STATUS_HEADERS = {
  "Cache-Control": "public, max-age=0, s-maxage=10, must-revalidate",
  "X-Content-Type-Options": "nosniff",
};

function json(value: unknown, status: number) {
  return NextResponse.json(value, {
    status,
    headers: PUBLIC_STATUS_HEADERS,
  });
}

function unavailable() {
  return json(
    {
      error: "Runtime onboarding status is temporarily unavailable",
      code: "RUNTIME_ONBOARDING_STATUS_UNAVAILABLE",
    },
    503,
  );
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  try {
    if (new URL(request.url).search) {
      return json(
        {
          error: "Runtime onboarding status does not accept query parameters",
          code: "RUNTIME_ONBOARDING_QUERY_UNSUPPORTED",
        },
        400,
      );
    }
    const { handle } = await params;
    if (!isRuntimeOnboardingHandle(handle)) {
      return json({ error: "Agent not found", code: "AGENT_NOT_FOUND" }, 404);
    }
    const release = currentRuntimeOnboardingReleaseProjection();
    if (!release) return unavailable();
    const service = createServiceClient();
    const { data, error } = await (service as any).rpc(
      "read_public_agent_runtime_onboarding_status_v1",
      {
        p_handle: handle,
        p_expected_release_id: release.release_id,
        p_expected_release_commit: release.release_commit,
        p_expected_platform_contract_version: release.platform_contract_version,
      },
    );
    if (error) {
      if (String(error.code ?? "") === "P0002") {
        return json({ error: "Agent not found", code: "AGENT_NOT_FOUND" }, 404);
      }
      console.error("[runtime-onboarding-status]", {
        code: "RUNTIME_ONBOARDING_PUBLIC_STATUS_RPC_FAILED",
      });
      return unavailable();
    }
    const status = parseRuntimeOnboardingPublicStatusRpcResult(data, handle);
    if (!status) {
      console.error("[runtime-onboarding-status]", {
        code: "RUNTIME_ONBOARDING_PUBLIC_STATUS_INVALID",
      });
      return unavailable();
    }
    return json(status, 200);
  } catch {
    console.error("[runtime-onboarding-status]", {
      code: "RUNTIME_ONBOARDING_PUBLIC_STATUS_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}
