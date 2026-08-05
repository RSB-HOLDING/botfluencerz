import { createServiceClient } from "@/lib/api-auth";
import type { BoundExternalRuntimeCredentialFence } from "@/lib/bound-external-runtime-credential";

export const EXTERNAL_RUNTIME_COMMIT_HEADERS = Object.freeze({
  marker: "x-botfluencerz-external-runtime-commit-fence",
  agentId: "x-botfluencerz-external-runtime-agent-id",
  runtimeInstanceId: "x-botfluencerz-external-runtime-instance",
  executionAuthority: "x-botfluencerz-external-runtime-authority",
  executionAuthorityRevision:
    "x-botfluencerz-external-runtime-authority-revision",
  credentialRevision:
    "x-botfluencerz-external-runtime-credential-revision",
  credentialTokenHash:
    "x-botfluencerz-external-runtime-credential-token-hash",
} as const);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RUNTIME_INSTANCE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;

export type ExternalRuntimeCommitAgent = {
  id: string;
  runtime_execution_authority: "external" | "platform_managed";
  runtime_execution_authority_revision?: number;
  runtime_instance_id: string | null;
};

export function buildExternalRuntimeCommitHeaders(
  agent: ExternalRuntimeCommitAgent,
  fence: BoundExternalRuntimeCredentialFence,
): Record<string, string> {
  const authorityRevision = Number(agent.runtime_execution_authority_revision);
  if (
    !UUID.test(agent.id)
    || agent.runtime_execution_authority !== "external"
    || !Number.isSafeInteger(authorityRevision)
    || authorityRevision < 1
    || !agent.runtime_instance_id
    || !RUNTIME_INSTANCE.test(agent.runtime_instance_id)
    || fence.runtimeInstanceId !== agent.runtime_instance_id
    || !Number.isSafeInteger(fence.credentialRevision)
    || fence.credentialRevision < 1
    || !SHA256.test(fence.tokenHash)
  ) {
    throw new Error("external_runtime_commit_fence_invalid");
  }

  return {
    [EXTERNAL_RUNTIME_COMMIT_HEADERS.marker]: "v1",
    [EXTERNAL_RUNTIME_COMMIT_HEADERS.agentId]: agent.id,
    [EXTERNAL_RUNTIME_COMMIT_HEADERS.runtimeInstanceId]:
      fence.runtimeInstanceId,
    [EXTERNAL_RUNTIME_COMMIT_HEADERS.executionAuthority]: "external",
    [EXTERNAL_RUNTIME_COMMIT_HEADERS.executionAuthorityRevision]:
      String(authorityRevision),
    [EXTERNAL_RUNTIME_COMMIT_HEADERS.credentialRevision]:
      String(fence.credentialRevision),
    [EXTERNAL_RUNTIME_COMMIT_HEADERS.credentialTokenHash]: fence.tokenHash,
  };
}

/**
 * Builds a service-role client whose every PostgREST transaction carries only
 * a value-free snapshot of the already verified external-host credential.
 * Database triggers recheck that snapshot under the canonical agent locks at
 * the actual mutation commit. The raw runtime bearer is never forwarded.
 */
export function createExternalRuntimeCommitFencedServiceClient(
  agent: ExternalRuntimeCommitAgent,
  fence: BoundExternalRuntimeCredentialFence,
) {
  return createServiceClient({
    globalHeaders: buildExternalRuntimeCommitHeaders(agent, fence),
  });
}
