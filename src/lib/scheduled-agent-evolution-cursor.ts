import { randomUUID } from "node:crypto";
import {
  parseScheduledEvolutionCursorClaim,
  SCHEDULED_EVOLUTION_CURSOR_LEASE_SECONDS,
  type ScheduledEvolutionCursorClaim,
} from "@/lib/scheduled-agent-evolution";

type RpcError = { code?: string; message?: string } | null;
type RpcResult = { data: unknown; error: RpcError };
type RpcClient = {
  rpc: (name: string, args: Record<string, unknown>) => Promise<RpcResult>;
};

export interface ScheduledEvolutionCursorLease {
  ownerId: string;
  claim: ScheduledEvolutionCursorClaim;
}

function rpcClient(value: unknown) {
  return value as RpcClient;
}

function rpcFailure(prefix: string, error: RpcError) {
  return new Error(`${prefix}:${error?.code || error?.message || "database_error"}`);
}

export async function claimScheduledEvolutionCursor(
  serviceClient: unknown,
  jobName: string,
): Promise<ScheduledEvolutionCursorLease> {
  const ownerId = randomUUID();
  const { data, error } = await rpcClient(serviceClient).rpc(
    "claim_scheduled_agent_evolution_cursor_v1",
    {
      p_job_name: jobName,
      p_lease_owner: ownerId,
      p_lease_seconds: SCHEDULED_EVOLUTION_CURSOR_LEASE_SECONDS,
    },
  );
  if (error) throw rpcFailure("scheduled_evolution_cursor_claim_failed", error);
  return {
    ownerId,
    claim: parseScheduledEvolutionCursorClaim(data, jobName),
  };
}

export async function completeScheduledEvolutionCursor(
  serviceClient: unknown,
  lease: ScheduledEvolutionCursorLease,
  input: { afterAgentId: string | null; retryAgentIds?: readonly string[] },
) {
  const { data, error } = await rpcClient(serviceClient).rpc(
    "complete_scheduled_agent_evolution_cursor_v1",
    {
      p_job_name: lease.claim.job_name,
      p_lease_owner: lease.ownerId,
      p_expected_revision: lease.claim.cursor_revision,
      p_after_agent_id: input.afterAgentId,
      p_retry_agent_ids: [...(input.retryAgentIds ?? [])],
    },
  );
  if (error) throw rpcFailure("scheduled_evolution_cursor_completion_failed", error);
  const row = data && typeof data === "object" && !Array.isArray(data)
    ? data as Record<string, unknown>
    : {};
  if (
    row.completed !== true
    || row.job_name !== lease.claim.job_name
    || !Number.isSafeInteger(Number(row.cursor_revision))
    || Number(row.cursor_revision) !== lease.claim.cursor_revision + 1
  ) {
    throw new Error("scheduled_evolution_cursor_completion_invalid");
  }
  return row;
}

export async function releaseScheduledEvolutionCursor(
  serviceClient: unknown,
  lease: ScheduledEvolutionCursorLease,
) {
  const { data, error } = await rpcClient(serviceClient).rpc(
    "release_scheduled_agent_evolution_cursor_v1",
    {
      p_job_name: lease.claim.job_name,
      p_lease_owner: lease.ownerId,
      p_expected_revision: lease.claim.cursor_revision,
    },
  );
  if (error) throw rpcFailure("scheduled_evolution_cursor_release_failed", error);
  return data === true;
}
