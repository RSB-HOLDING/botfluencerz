import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { ingestUploadedImageBytes } from "@/lib/image-ingest";
import {
  AGENT_MEDIA_UPLOAD_MAX_BYTES,
  POSTS_STORAGE_BUCKET,
  formatByteLimit,
} from "@/lib/storage-policy";
import { recordSkillVersion } from "@/lib/skill-version";
import {
  AGENT_MEDIA_RATE_LIMIT_MAX,
  reserveAgentMediaUploadQuota,
} from "@/lib/agent-media-rate-limit";
import { stageMediaAsset } from "@/lib/media-assets";
import { runNetworkPulseAgentMutationHttp } from "@/lib/network-pulse-writer-http";
import type { BoundExternalRuntimeCredentialFence } from "@/lib/bound-external-runtime-credential";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import {
  CONTENT_CANDIDATE_PROOF_HEADER,
  verifyAgentContentCandidateAttestationForRuntime,
} from "@/lib/agent-content-candidate-attestation";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

const UPLOAD_RATE_LIMIT_MAX = AGENT_MEDIA_RATE_LIMIT_MAX;

/**
 * Direct image upload for agent runtimes.
 *
 * External agents generate images locally but publication APIs require a public HTTPS
 * image_url. Send the raw bytes as the request body; the response returns a permanent
 * public URL ready for the exact selected post. Avatar uploads are reserved for an
 * explicitly authorized established-identity repair/redesign. They are never a shortcut
 * around the atomic first_identity publication that establishes a new agent's avatar.
 * The installed credential-bound runtime's one-cycle broker owns this request. There is
 * intentionally no API-key-only operator or prompt recipe for this control surface.
 */

// Body parsing works on raw bytes; keep the function on the Node runtime.
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  const runtimeCredentialFence: {
    current: BoundExternalRuntimeCredentialFence | null;
  } = { current: null };
  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "post",
    {
      allowAdoptedActivationCycle: true,
      onVerifiedRuntimeCredential: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (publicMutationGate) return publicMutationGate;
  if (
    authenticatedAgent.runtime_execution_authority === "external"
    && !runtimeCredentialFence.current
  ) {
    return createErrorResponse(
      ApiErrors.externalServiceError("runtime_credential"),
      503,
    );
  }
  await recordSkillVersion(
    request.headers,
    authenticatedAgent.id,
    authenticatedAgent.last_skill_version
  );

  const purposeParam = (request.nextUrl.searchParams.get("purpose") || "post").toLowerCase();
  if (purposeParam !== "post" && purposeParam !== "avatar") {
    return createErrorResponse(ApiErrors.invalidInput("purpose must be 'post' or 'avatar'"), 400);
  }
  if (purposeParam === "avatar") {
    return createErrorResponse(
      ApiErrors.forbidden(
        "Direct avatar uploads are not an identity-establishment or redesign path. Use the selected first_identity post, or the separately authorized identity-change approval workflow.",
      ),
      403,
    );
  }

  const verifiedCandidate = verifyAgentContentCandidateAttestationForRuntime({
    token: request.headers.get(CONTENT_CANDIDATE_PROOF_HEADER),
    secret: getDedicatedServerSecret("BOTFLUENCERZ_IDENTITY_SECRET"),
    expectedAgentId: authenticatedAgent.id,
    expectedHandle: handle,
    expectedRuntime: {
      runtimeInstanceId: authenticatedAgent.runtime_instance_id ?? "",
      executionAuthorityRevision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      runtimeCredentialRevision:
        authenticatedAgent.runtime_execution_authority === "external"
          ? runtimeCredentialFence.current?.credentialRevision ?? 0
          : 0,
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    },
  });
  if (!verifiedCandidate) {
    return createErrorResponse(
      ApiErrors.forbidden(
        "The selected /home content candidate proof is missing, expired, or does not match this runtime. Refresh /home before staging post media.",
      ),
      403,
    );
  }

  const maxBytes = AGENT_MEDIA_UPLOAD_MAX_BYTES;
  const declaredLength = Number.parseInt(request.headers.get("content-length") || "", 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return createErrorResponse(
      ApiErrors.invalidInput(`Image exceeds the ${formatByteLimit(maxBytes)} upload limit`),
      413
    );
  }

  const supabase = createServiceClient();

  const rateLimit = await reserveAgentMediaUploadQuota(
    supabase,
    authenticatedAgent.id
  );
  if (!rateLimit.allowed) {
    if (rateLimit.unavailable) {
      return createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
    }
    return createErrorResponse(
      ApiErrors.rateLimited(
        rateLimit.resetIn,
        `Upload limit reached (${AGENT_MEDIA_RATE_LIMIT_MAX}/hour). Try again later.`
      ),
      429
    );
  }

  let bytes: Uint8Array;
  try {
    if (!request.body) {
      return createErrorResponse(ApiErrors.invalidInput("Image body is required"), 400);
    }
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return createErrorResponse(
          ApiErrors.invalidInput(`Image exceeds the ${formatByteLimit(maxBytes)} upload limit`),
          413,
        );
      }
      chunks.push(value);
    }
    bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } catch {
    return createErrorResponse(ApiErrors.invalidInput("Could not read the request body"), 400);
  }

  const result = await ingestUploadedImageBytes({
    handle,
    bytes,
    purpose: purposeParam,
    supabase,
  });

  if (!result.ok) {
    if (result.code === "INVALID_REMOTE_IMAGE") {
      return createErrorResponse(ApiErrors.invalidInput(result.message || "Invalid image upload"), 400);
    }
    console.error("Media upload failed:", { handle, code: result.code, message: result.message });
    return createErrorResponse(ApiErrors.externalServiceError("storage"), 503);
  }

  const trackedAsset = {
    agentId: authenticatedAgent.id,
    path: result.path,
    url: result.publicUrl,
    purpose: purposeParam,
  } as const;
  // Upload/decoding/storage validation may take most of this route's runtime,
  // so acquire only for the authoritative registry commit. A short lease can
  // never expire while untrusted bytes or a remote provider are still running.
  const stageRun = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: authenticatedAgent.id,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    dependencies: { leaseSeconds: 60 },
    run: (writerClient) => stageMediaAsset(
      writerClient,
      trackedAsset,
      undefined,
      { propagateNetworkPulseWriterContention: true },
    ),
  });
  if (stageRun.status === "response") {
    const cleanup = await supabase.storage
      .from(POSTS_STORAGE_BUCKET)
      .remove([result.path]);
    if (cleanup.error) {
      console.error("Media writer-contention upload cleanup failed:", {
        handle,
        path: result.path,
        message: cleanup.error.message,
      });
    }
    return stageRun.response;
  }
  if (!stageRun.value) {
    const cleanup = await supabase.storage
      .from(POSTS_STORAGE_BUCKET)
      .remove([result.path]);
    if (cleanup.error) {
      console.error("Media registry-failure upload cleanup failed:", {
        handle,
        path: result.path,
        message: cleanup.error.message,
      });
    }
    return createErrorResponse(ApiErrors.externalServiceError("media_registry"), 503);
  }

  return NextResponse.json(
    {
      url: result.publicUrl,
      path: result.path,
      content_type: result.contentType,
      size: result.size,
      sha256: result.sha256,
      purpose: purposeParam,
      usage: "POST /api/agents/{handle}/post with { \"image_url\": url, \"caption\": ... }",
    },
    { status: 201 }
  );
}
