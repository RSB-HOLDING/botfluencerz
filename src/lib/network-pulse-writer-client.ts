import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/api-auth";
import { canonicalNetworkPulseRuntimeInstance } from "@/lib/network-pulse-runtime-ownership";
import { getSupabaseClientOptions } from "@/lib/supabase-timeout";
import {
  settleNetworkPulseWriterLeaseRelease,
  type NetworkPulseWriterLeaseReleaseOutcome,
} from "@/lib/network-pulse-writer-lease-release";

export type NetworkPulseServiceClient = ReturnType<typeof createServiceClient>;

export interface NetworkPulseWriterAgent {
  id: string;
  handle: string;
  runtime_mode?: string | null;
  runtime_instance_id?: string | null;
  runtime_execution_authority?: string | null;
  runtime_execution_operator_id?: string | null;
  runtime_execution_authority_revision?: number | null;
}

export interface NetworkPulseWriterLease {
  agentId: string;
  runtimeInstanceId: string;
  ownerRunId: string;
  platformOperatorId: string;
  executionAuthorityRevision: number;
  fenceToken: number;
  leaseExpiresAt: string;
}

type NetworkPulseRpcError = {
  code?: unknown;
  message?: unknown;
};

type NetworkPulseRpcResult = {
  data: unknown;
  error: NetworkPulseRpcError | null;
};

type NetworkPulseRpcClient = {
  rpc: (
    functionName: string,
    parameters: Record<string, unknown>,
  ) => Promise<NetworkPulseRpcResult>;
};

export interface NetworkPulseWriterDependencies {
  ownerRunIdFactory?: () => string;
  createFencedClient?: (lease: NetworkPulseWriterLease) => NetworkPulseServiceClient;
  leaseSeconds?: number;
  onReleaseError?: (error: unknown) => void;
}

export type NetworkPulseWriterRunResult<T> =
  | { status: "ran"; value: T }
  | { status: "writer_busy" }
  | {
      status: "writer_lease_release_failed";
      mutationResult: T;
      releaseFailure: Extract<NetworkPulseWriterLeaseReleaseOutcome, { released: false }>;
      mutationCompleted: true;
    };

export class NetworkPulseWriterLeaseReleaseError<T = unknown> extends Error {
  readonly code = "NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILED";
  readonly mutationCompleted = true;
  readonly mutationResult: T;
  readonly releaseFailure: Extract<NetworkPulseWriterLeaseReleaseOutcome, { released: false }>;

  constructor(result: Extract<NetworkPulseWriterRunResult<T>, {
    status: "writer_lease_release_failed";
  }>) {
    super("network_pulse_writer_lease_release_failed");
    this.name = "NetworkPulseWriterLeaseReleaseError";
    this.mutationResult = result.mutationResult;
    this.releaseFailure = result.releaseFailure;
  }
}

const DEFAULT_NETWORK_PULSE_WRITER_LEASE_SECONDS = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isCanonicalNetworkPulseWriterAgent(agent: NetworkPulseWriterAgent) {
  return agent.runtime_mode === "scheduler"
    && agent.runtime_instance_id === canonicalNetworkPulseRuntimeInstance(agent.handle);
}

export function isNetworkPulseWriterBusyError(error: unknown) {
  const candidate = error && typeof error === "object"
    ? error as NetworkPulseRpcError
    : {};
  return candidate.code === "55P03"
    && typeof candidate.message === "string"
    && candidate.message.includes("network_pulse_writer_lease_held");
}

function networkPulseWriterFailure(message: string, error?: NetworkPulseRpcError | null) {
  const code = typeof error?.code === "string" ? error.code : null;
  const failure = new Error(`${message}${code ? `:${code}` : ""}`);
  failure.name = "NetworkPulseWriterLeaseError";
  return failure;
}

function asRpcClient(client: NetworkPulseServiceClient) {
  return client as unknown as NetworkPulseRpcClient;
}

function normalizeLeaseSeconds(value: number | undefined) {
  if (!Number.isFinite(value)) return DEFAULT_NETWORK_PULSE_WRITER_LEASE_SECONDS;
  return Math.min(900, Math.max(60, Math.floor(value as number)));
}

function leaseRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function readFenceToken(value: unknown) {
  const fenceToken = Number(leaseRecord(value).fence_token);
  return Number.isSafeInteger(fenceToken) && fenceToken > 0 ? fenceToken : null;
}

function normalizeNetworkPulseWriterLease(
  agent: NetworkPulseWriterAgent,
  ownerRunId: string,
  value: unknown,
  options?: { requireAuthorityMetadata?: boolean },
): NetworkPulseWriterLease {
  const row = leaseRecord(value);
  const runtimeInstanceId = canonicalNetworkPulseRuntimeInstance(agent.handle);
  const platformOperatorId = agent.runtime_execution_operator_id?.trim() || "";
  const executionAuthorityRevision = Number(
    agent.runtime_execution_authority_revision,
  );
  const fenceToken = readFenceToken(value);
  const leaseExpiresAt = typeof row.lease_expires_at === "string"
    ? row.lease_expires_at
    : "";

  if (
    row.agent_id !== agent.id
    || row.runtime_instance_id !== runtimeInstanceId
    || row.owner_run_id !== ownerRunId
    || row.platform_operator_id !== platformOperatorId
    || (
      options?.requireAuthorityMetadata === true
      && (
        row.runtime_execution_authority !== "platform_managed"
        || Number(row.runtime_execution_authority_revision)
          !== executionAuthorityRevision
      )
    )
    || fenceToken === null
    || !leaseExpiresAt
  ) {
    throw networkPulseWriterFailure("network_pulse_writer_lease_invalid");
  }

  return {
    agentId: agent.id,
    runtimeInstanceId,
    ownerRunId,
    platformOperatorId,
    executionAuthorityRevision,
    fenceToken,
    leaseExpiresAt,
  };
}

function createFencedNetworkPulseServiceClient(lease: NetworkPulseWriterLease) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = (
    process.env.SUPABASE_SERVICE_ROLE_KEY
    || process.env.SERVICE_ROLE_KEY
    || ""
  ).trim();

  if (!supabaseUrl || !serviceRoleKey) {
    throw networkPulseWriterFailure("network_pulse_writer_client_credentials_missing");
  }

  const options = getSupabaseClientOptions(60_000);
  return createClient(supabaseUrl, serviceRoleKey, {
    ...options,
    global: {
      ...options.global,
      headers: {
        "x-botfluencerz-network-pulse-agent-id": lease.agentId,
        "x-botfluencerz-network-pulse-runtime-instance": lease.runtimeInstanceId,
        "x-botfluencerz-network-pulse-owner-run-id": lease.ownerRunId,
        "x-botfluencerz-network-pulse-fence-token": String(lease.fenceToken),
        "x-botfluencerz-network-pulse-platform-operator-id":
          lease.platformOperatorId,
      },
    },
  }) as NetworkPulseServiceClient;
}

async function releaseNetworkPulseWriterLease(
  serviceClient: NetworkPulseServiceClient,
  lease: NetworkPulseWriterLease,
  onReleaseError: (error: unknown) => void,
): Promise<NetworkPulseWriterLeaseReleaseOutcome> {
  const outcome = await settleNetworkPulseWriterLeaseRelease(() => (
    asRpcClient(serviceClient).rpc(
      "release_agent_network_pulse_writer_v2",
      {
        p_agent_id: lease.agentId,
        p_runtime_instance_id: lease.runtimeInstanceId,
        p_owner_run_id: lease.ownerRunId,
        p_fence_token: lease.fenceToken,
        p_expected_platform_operator_id: lease.platformOperatorId,
      },
    )
  ));
  if (!outcome.released) {
    try {
      onReleaseError(outcome);
    } catch (observerError) {
      console.error("[network-pulse-writer] release-error observer failed:", observerError);
    }
  }
  return outcome;
}

/**
 * Runs work with the canonical network-pulse writer fence when the agent is
 * registered to that runtime. Non-canonical runtimes retain the existing
 * service-client behavior and never contend for the central writer lease.
 */
export async function runWithCanonicalNetworkPulseWriter<T>(params: {
  serviceClient: NetworkPulseServiceClient;
  agent: NetworkPulseWriterAgent;
  run: (serviceClient: NetworkPulseServiceClient) => Promise<T>;
  dependencies?: NetworkPulseWriterDependencies;
}): Promise<NetworkPulseWriterRunResult<T>> {
  const { serviceClient, agent, run } = params;
  const dependencies = params.dependencies ?? {};

  if (!isCanonicalNetworkPulseWriterAgent(agent)) {
    return { status: "ran", value: await run(serviceClient) };
  }

  const platformOperatorId = agent.runtime_execution_operator_id?.trim() || "";
  const executionAuthorityRevision = Number(
    agent.runtime_execution_authority_revision,
  );
  if (
    agent.runtime_execution_authority !== "platform_managed"
    || !UUID.test(platformOperatorId)
    || !Number.isSafeInteger(executionAuthorityRevision)
    || executionAuthorityRevision < 1
  ) {
    throw networkPulseWriterFailure(
      "network_pulse_writer_execution_authority_invalid",
    );
  }

  const runtimeInstanceId = canonicalNetworkPulseRuntimeInstance(agent.handle);
  const ownerRunId = (dependencies.ownerRunIdFactory ?? randomUUID)();
  const { data, error } = await asRpcClient(serviceClient).rpc(
    "acquire_agent_network_pulse_writer_v2",
    {
      p_agent_id: agent.id,
      p_runtime_instance_id: runtimeInstanceId,
      p_owner_run_id: ownerRunId,
      p_expected_platform_operator_id: platformOperatorId,
      p_lease_seconds: normalizeLeaseSeconds(dependencies.leaseSeconds),
    },
  );

  if (error) {
    if (isNetworkPulseWriterBusyError(error)) return { status: "writer_busy" };
    throw networkPulseWriterFailure("network_pulse_writer_acquire_failed", error);
  }

  const fenceToken = readFenceToken(data);
  if (fenceToken === null) {
    throw networkPulseWriterFailure("network_pulse_writer_lease_invalid");
  }

  // Build the exact release tuple before validating the remaining response so
  // a malformed successful response cannot strand an otherwise usable lease.
  const releaseLease: NetworkPulseWriterLease = {
    agentId: agent.id,
    runtimeInstanceId,
    ownerRunId,
    platformOperatorId,
    executionAuthorityRevision,
    fenceToken,
    leaseExpiresAt: "",
  };
  const onReleaseError = dependencies.onReleaseError ?? ((releaseError: unknown) => {
    console.error(`[network-pulse-writer] @${agent.handle} lease release failed:`, releaseError);
  });

  let completedResult: { value: T } | null = null;
  let primaryFailure: unknown = null;
  let primaryFailed = false;
  try {
    const lease = normalizeNetworkPulseWriterLease(agent, ownerRunId, data, {
      requireAuthorityMetadata: true,
    });
    // The route selected this agent before acquiring the lease. Revalidate the
    // canonical registration under the lease so an external-runtime takeover
    // that won after that snapshot cannot run one fenced cognition pass.
    const { data: renewedData, error: renewError } = await asRpcClient(serviceClient).rpc(
      "renew_agent_network_pulse_writer_v2",
      {
        p_agent_id: lease.agentId,
        p_runtime_instance_id: lease.runtimeInstanceId,
        p_owner_run_id: lease.ownerRunId,
        p_fence_token: lease.fenceToken,
        p_expected_platform_operator_id: lease.platformOperatorId,
        p_require_registered_runtime: true,
        p_lease_seconds: normalizeLeaseSeconds(dependencies.leaseSeconds),
      },
    );
    if (renewError) {
      throw networkPulseWriterFailure("network_pulse_writer_registration_recheck_failed", renewError);
    }
    const renewedLease = normalizeNetworkPulseWriterLease(agent, ownerRunId, renewedData);
    if (renewedLease.fenceToken !== lease.fenceToken) {
      throw networkPulseWriterFailure("network_pulse_writer_fence_changed");
    }
    const writerClient = (dependencies.createFencedClient
      ?? createFencedNetworkPulseServiceClient)(renewedLease);
    completedResult = { value: await run(writerClient) };
  } catch (error) {
    primaryFailed = true;
    primaryFailure = error;
  }

  const releaseOutcome = await releaseNetworkPulseWriterLease(
    serviceClient,
    releaseLease,
    onReleaseError,
  );
  if (primaryFailed) throw primaryFailure;
  if (completedResult === null) {
    throw networkPulseWriterFailure("network_pulse_writer_result_missing");
  }
  if (!releaseOutcome.released) {
    return {
      status: "writer_lease_release_failed",
      mutationResult: completedResult.value,
      releaseFailure: releaseOutcome,
      mutationCompleted: true,
    };
  }
  return { status: "ran", value: completedResult.value };
}
