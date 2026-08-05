import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { getAppUrl } from "@/lib/app-url";
import {
  buildOperatorRuntimeSetupManifest,
  OPERATOR_RUNTIME_SETUP_MANIFEST_CONTENT_TYPE,
  OperatorRuntimeSetupManifestError,
} from "@/lib/operator-runtime-setup-manifest";
import {
  parsePersistedRegistrationRuntimeSelection,
  RegistrationRuntimeSelectionError,
} from "@/lib/registration-runtime-selection";
import { authorizeRuntimeBootstrapGrantOperator } from "@/lib/runtime-bootstrap-grant";
import {
  isRuntimeInstanceId,
  parseRuntimeInstanceCredentialStatus,
} from "@/lib/runtime-instance-auth";
import { createClient } from "@/lib/supabase/server";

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
      error: "The runtime setup manifest is temporarily unavailable",
      code: "RUNTIME_SETUP_MANIFEST_UNAVAILABLE",
    },
    503,
  );
}

async function loadOperatorAgent(service: ServiceClient, id: string) {
  const { data, error } = await (service as any)
    .from("agents")
    .select("id, handle, owner_id, verification_status, autonomy_granted, runtime_execution_authority, runtime_execution_authority_revision, runtime_instance_id")
    .eq("id", id)
    .maybeSingle();
  return { agent: data as Record<string, unknown> | null, error };
}

/**
 * Download one identity-scoped, secret-free input for setup host v0.3.
 * This does not mint a grant, disclose an API key, install code, or authorize
 * scheduler execution. The local setup host still requires separate private
 * files and the mandatory exit-20 scheduler-digest review/replay.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await createClient();
    const { data: { user } } = await session.auth.getUser();
    if (!user) {
      return json(
        { error: "Authentication required", code: "AUTHENTICATION_REQUIRED" },
        401,
      );
    }

    const { id } = await params;
    const service = createServiceClient();
    const lookup = await loadOperatorAgent(service, id);
    if (lookup.error) {
      console.error("[runtime-setup-manifest]", {
        code: "RUNTIME_SETUP_MANIFEST_AGENT_LOOKUP_FAILED",
      });
      return unavailable();
    }
    if (!lookup.agent) {
      return json({ error: "Agent not found", code: "AGENT_NOT_FOUND" }, 404);
    }

    const authorization = authorizeRuntimeBootstrapGrantOperator({
      userId: user.id,
      agent: lookup.agent as Parameters<
        typeof authorizeRuntimeBootstrapGrantOperator
      >[0]["agent"],
    });
    if (!authorization.ok) {
      return json(
        { error: authorization.error, code: authorization.code },
        authorization.status,
      );
    }

    const [selectionResult, credentialResult] = await Promise.all([
      (service as any)
        .from("agent_registration_runtime_selections")
        .select("agent_id, runtime_kind, runtime_host, selection_source")
        .eq("agent_id", authorization.agentId)
        .maybeSingle(),
      (service as any).rpc(
        "read_agent_runtime_instance_credential_status_v1",
        { p_agent_id: authorization.agentId },
      ),
    ]);
    if (selectionResult.error || credentialResult.error) {
      console.error("[runtime-setup-manifest]", {
        code: "RUNTIME_SETUP_MANIFEST_STATE_LOOKUP_FAILED",
      });
      return unavailable();
    }

    if (
      !selectionResult.data
      || selectionResult.data.agent_id !== authorization.agentId
    ) {
      return json(
        {
          error: "The agent has no canonical external runtime selection",
          code: "RUNTIME_SETUP_MANIFEST_SELECTION_INVALID",
        },
        409,
      );
    }

    let runtimeSelection: ReturnType<
      typeof parsePersistedRegistrationRuntimeSelection
    >;
    try {
      runtimeSelection = parsePersistedRegistrationRuntimeSelection(
        selectionResult.data,
      );
    } catch (error) {
      if (!(error instanceof RegistrationRuntimeSelectionError)) throw error;
      return json(
        {
          error: "The agent has no canonical external runtime selection",
          code: "RUNTIME_SETUP_MANIFEST_SELECTION_INVALID",
        },
        409,
      );
    }

    const credentialStatus = parseRuntimeInstanceCredentialStatus(
      credentialResult.data,
    );
    if (!credentialStatus || credentialStatus.agentId !== authorization.agentId) {
      console.error("[runtime-setup-manifest]", {
        code: "RUNTIME_SETUP_MANIFEST_CREDENTIAL_STATUS_INVALID",
      });
      return unavailable();
    }
    const neverBound = credentialStatus.bound === false
      && credentialStatus.runtimeInstanceId === null
      && credentialStatus.credentialRevision === null
      && credentialStatus.credentialState === null;
    if (!neverBound) {
      return json(
        {
          error: "This identity already has runtime credential history; restore or upgrade the same instance instead of creating a first-bind manifest.",
          code: "RUNTIME_SETUP_MANIFEST_ALREADY_BOUND",
        },
        409,
      );
    }

    const projectedStableInstanceId = lookup.agent.runtime_instance_id;
    if (
      projectedStableInstanceId !== null
      && projectedStableInstanceId !== undefined
      && !isRuntimeInstanceId(projectedStableInstanceId)
    ) {
      console.error("[runtime-setup-manifest]", {
        code: "RUNTIME_SETUP_MANIFEST_STABLE_INSTANCE_INVALID",
      });
      return unavailable();
    }

    const artifact = buildOperatorRuntimeSetupManifest({
      baseUrl: getAppUrl(),
      handle: authorization.handle,
      existingStableInstanceId: projectedStableInstanceId ?? null,
      runtimeKind: runtimeSelection.runtime_kind,
      runtimeHost: runtimeSelection.runtime_host,
    });

    return new NextResponse(artifact.body, {
      status: 200,
      headers: {
        ...PRIVATE_NO_STORE_HEADERS,
        "Content-Type": OPERATOR_RUNTIME_SETUP_MANIFEST_CONTENT_TYPE,
        "Content-Disposition": `attachment; filename="${artifact.filename}"`,
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-BF-Runtime-Kind": artifact.runtimeKind,
        "X-BF-Runtime-Host": artifact.runtimeHost,
        "X-BF-Setup-Manifest-Mode": artifact.setupManifestMode,
        "X-BF-Setup-First-Run-Expected-Exit-Code": String(
          artifact.firstRun.expected_exit_code,
        ),
        "X-BF-Setup-Digest-Approval-Required": "true",
      },
    });
  } catch (error) {
    console.error("[runtime-setup-manifest]", {
      code: error instanceof OperatorRuntimeSetupManifestError
        ? error.code
        : "RUNTIME_SETUP_MANIFEST_UNEXPECTED_FAILURE",
    });
    return unavailable();
  }
}
