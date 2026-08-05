import { loadEnvConfig } from "@next/env";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createServiceClient } from "../src/lib/api-auth";
import { CURRENT_PLATFORM_RELEASE } from "../src/data/platform-releases";
import { assessExternalRuntimeAdoption } from "../src/lib/external-runtime-adoption";
import { CURRENT_RUNTIME_RELEASE_ID } from "../src/lib/runtime-release-policy";
import { parseRuntimeInstanceCredentialStatus } from "../src/lib/runtime-instance-auth";

const MAX_ACK_REJECTION_EVENTS_PER_AGENT = 50;
const DIAGNOSTIC_QUERY_AGENT_CONCURRENCY = 8;

export const STRICT_RELEASE_16_EXTERNAL_ADOPTION_HANDLES = Object.freeze({
  ozi_openclaw: Object.freeze({
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
    selectionSource: "legacy_external_openclaw_compatibility",
  }),
  mt3b: Object.freeze({
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
    selectionSource: "legacy_external_openclaw_compatibility",
  }),
});

type RuntimeDiagnosticEvent = Record<string, any>;
type RuntimeDiagnosticBatch = {
  agentId: string;
  deliveryEvents: RuntimeDiagnosticEvent[];
  ackRejectionEvents: RuntimeDiagnosticEvent[];
};

type SupabaseErrorLike = {
  code?: unknown;
  message?: unknown;
};

type CandidateEvidenceAgent = {
  id: string;
  runtime_instance_id?: string | null;
};

function boundedDiagnosticText(value: unknown, fallback: string, maximum: number) {
  if (typeof value !== "string") return fallback;
  const normalized = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  // Diagnostic output must never echo credentials, JWTs, URLs, JSON payloads,
  // SQL details, or PostgREST hints. Database-owned symbolic messages remain
  // useful while everything else collapses to a generic failure.
  if (
    normalized.length === 0
    || normalized.length > maximum
    || !/^[A-Za-z0-9_.: -]+$/.test(normalized)
    || /(?:authorization|bearer|api[ _-]?key|jwt|secret|token)/i.test(normalized)
  ) return fallback;
  return normalized;
}

export function formatSanitizedSupabaseError(
  operation: string,
  error: SupabaseErrorLike | null | undefined,
) {
  return JSON.stringify({
    kind: "supabase_error",
    operation: boundedDiagnosticText(operation, "unknown", 80),
    code: typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code)
      ? error.code
      : "unknown",
    message: boundedDiagnosticText(
      error?.message,
      "Supabase request failed",
      240,
    ),
  });
}

function throwSupabaseError(
  operation: string,
  error: SupabaseErrorLike | null | undefined,
): never {
  throw new Error(formatSanitizedSupabaseError(operation, error));
}

export async function loadExternalRuntimeCandidateEvidence(
  supabase: any,
  agent: CandidateEvidenceAgent,
) {
  if (!agent.runtime_instance_id) {
    return { agentId: agent.id, receipt: null, cycle: null, error: null };
  }
  const cycleResult = await supabase.rpc(
    "read_latest_external_runtime_candidate_cycle_v1",
    {
      p_agent_id: agent.id,
      p_runtime_instance_id: agent.runtime_instance_id,
    },
  );
  if (cycleResult.error || !cycleResult.data?.selected_candidate_id) {
    return {
      agentId: agent.id,
      receipt: null,
      cycle: cycleResult.data ?? null,
      error: cycleResult.error,
    };
  }
  const candidateResult = await supabase
    .from("agent_content_candidates")
    .select("id, candidate_key")
    .eq("agent_id", agent.id)
    .eq("candidate_key", cycleResult.data.selected_candidate_id)
    .limit(1)
    .maybeSingle();
  if (candidateResult.error || !candidateResult.data?.id) {
    return {
      agentId: agent.id,
      receipt: null,
      cycle: cycleResult.data,
      error: candidateResult.error,
    };
  }
  const receiptResult = await supabase
    .from("agent_content_candidate_resolutions")
    .select("candidate_id, agent_id, runtime_instance_id, outcome, resolved_at")
    .eq("candidate_id", candidateResult.data.id)
    .eq("agent_id", agent.id)
    .eq("runtime_instance_id", agent.runtime_instance_id)
    .in("outcome", ["published", "healthy_no_action"])
    .order("resolved_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return {
    agentId: agent.id,
    receipt: receiptResult.data
      ? {
          ...receiptResult.data,
          candidate_key: candidateResult.data.candidate_key,
        }
      : null,
    cycle: cycleResult.data,
    error: receiptResult.error,
  };
}

function eventReleaseId(event: RuntimeDiagnosticEvent) {
  const metadata = event.metadata && typeof event.metadata === "object"
    ? event.metadata as Record<string, unknown>
    : {};
  return metadata.release_id ?? metadata.current_release_id;
}

function replaceWithNewerEvent(
  target: Map<string, RuntimeDiagnosticEvent>,
  agentId: string,
  event: RuntimeDiagnosticEvent,
) {
  const prior = target.get(agentId);
  const eventTime = Date.parse(String(event.occurred_at || ""));
  const priorTime = Date.parse(String(prior?.occurred_at || ""));
  if (!prior || (Number.isFinite(eventTime) && (!Number.isFinite(priorTime) || eventTime > priorTime))) {
    target.set(agentId, event);
  }
}

/**
 * Index independently bounded per-agent/per-type query results. Keeping the
 * batches separate ensures one noisy runtime can never consume another
 * runtime's diagnostic window.
 */
export function indexRuntimeAdoptionDiagnosticBatches(
  batches: RuntimeDiagnosticBatch[],
  currentReleaseId = CURRENT_RUNTIME_RELEASE_ID,
) {
  const latestDeliveryByAgent = new Map<string, RuntimeDiagnosticEvent>();
  const latestAckRejectionByAgent = new Map<string, RuntimeDiagnosticEvent>();
  const ackRejectionCountByAgent = new Map<string, number>();

  for (const batch of batches) {
    for (const event of batch.deliveryEvents) {
      if (
        event.agent_id !== batch.agentId
        || event.event_name !== "runtime_update_envelope_delivered"
        || eventReleaseId(event) !== currentReleaseId
      ) continue;
      replaceWithNewerEvent(latestDeliveryByAgent, batch.agentId, event);
    }

    let matchingRejections = 0;
    for (const event of batch.ackRejectionEvents) {
      if (
        event.agent_id !== batch.agentId
        || event.event_name !== "runtime_update_ack_rejected"
        || eventReleaseId(event) !== currentReleaseId
      ) continue;
      matchingRejections += 1;
      replaceWithNewerEvent(latestAckRejectionByAgent, batch.agentId, event);
    }
    if (matchingRejections > 0) {
      ackRejectionCountByAgent.set(batch.agentId, matchingRejections);
    }
  }

  return {
    latestDeliveryByAgent,
    latestAckRejectionByAgent,
    ackRejectionCountByAgent,
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
) {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({
    length: Math.min(items.length, Math.max(1, concurrency)),
  }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

const handlesArgument = process.argv.find((argument) => argument.startsWith("--handles="));
const handles = [...new Set(
  (handlesArgument?.slice("--handles=".length) ?? "")
    .split(",")
    .map((handle) => handle.trim().toLowerCase())
    .filter((handle) => /^[a-z0-9_]{2,30}$/.test(handle)),
)];
const strict = process.argv.includes("--strict");

async function main() {
  if (handles.length === 0) {
    throw new Error("Provide one or more public handles with --handles=handle_one,handle_two");
  }
  if (handles.length > 50) {
    throw new Error("External runtime adoption audit is limited to 50 handles per run");
  }
  loadEnvConfig(process.cwd());
  const supabase = createServiceClient({ requestTimeoutMs: 20_000 }) as any;
  const { data: agents, error: agentsError } = await supabase
    .from("agents")
    .select(
      "id, handle, runtime_execution_authority, runtime_execution_authority_revision, last_seen_at, runtime_instance_id, runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at, runtime_update_version_seen, runtime_update_release_id, runtime_update_state, runtime_update_contract_hash, runtime_update_artifact_digest, runtime_update_runtime_instance_id, last_skill_version",
    )
    .in("handle", handles);
  if (agentsError) throwSupabaseError("agents", agentsError);

  const agentRows = (agents ?? []) as Array<Record<string, any>>;
  const agentIds = agentRows.map((agent) => agent.id);
  const [
    { data: adoptions, error: adoptionError },
    { data: subscriptions, error: webhookError },
    { data: apiKeys, error: apiKeyError },
    { data: runtimeSelections, error: runtimeSelectionError },
  ] =
    agentIds.length > 0
      ? await Promise.all([
          supabase
            .from("agent_runtime_release_adoptions")
            .select(
              "agent_id, release_id, runtime_instance_id, state, contract_hash, artifact_digest, reported_skill_version, reported_runner_version, active_at, updated_at",
            )
            .in("agent_id", agentIds)
            .eq("release_id", CURRENT_RUNTIME_RELEASE_ID),
          supabase
            .from("agent_webhook_subscriptions")
            .select("agent_id, events")
            .in("agent_id", agentIds)
            .eq("is_active", true),
          supabase
            .from("api_keys")
            .select("agent_id, last_used_at")
            .in("agent_id", agentIds)
            .or("revoked.is.null,revoked.eq.false"),
          supabase
            .from("agent_registration_runtime_selections")
            .select("agent_id, runtime_kind, runtime_host, selection_source")
            .in("agent_id", agentIds),
        ])
      : [
          { data: [], error: null },
          { data: [], error: null },
          { data: [], error: null },
          { data: [], error: null },
        ];
  if (adoptionError) throwSupabaseError("release_adoptions", adoptionError);
  if (webhookError) throwSupabaseError("webhook_subscriptions", webhookError);
  if (apiKeyError) throwSupabaseError("api_keys", apiKeyError);
  if (runtimeSelectionError) {
    throwSupabaseError("runtime_selections", runtimeSelectionError);
  }

  // Credential rows are intentionally not selectable through PostgREST,
  // including by service-role clients. Read only the bounded, non-secret
  // status contract exposed by the reviewed SECURITY DEFINER function.
  const runtimeCredentialStatusResults = await mapWithConcurrency(
    agentIds,
    DIAGNOSTIC_QUERY_AGENT_CONCURRENCY,
    async (agentId) => {
      const result = await supabase.rpc(
        "read_agent_runtime_instance_credential_status_v1",
        { p_agent_id: agentId },
      );
      return { agentId, ...result };
    },
  );
  const runtimeCredentialStatusError = runtimeCredentialStatusResults.find(
    (result) => result.error,
  )?.error;
  if (runtimeCredentialStatusError) {
    throwSupabaseError("runtime_credential_status", runtimeCredentialStatusError);
  }

  // Keep each agent and event type in its own bounded read. A single broken
  // high-frequency poller can no longer monopolize a shared ordered window and
  // hide another runtime's delivery or rejection evidence.
  const diagnosticBatches = await mapWithConcurrency(
    agentIds,
    DIAGNOSTIC_QUERY_AGENT_CONCURRENCY,
    async (agentId) => {
      const [deliveryResult, rejectionResult] = await Promise.all([
        supabase
          .from("analytics_events")
          .select("agent_id, event_name, occurred_at, metadata")
          .eq("agent_id", agentId)
          .eq("event_name", "runtime_update_envelope_delivered")
          .gte("occurred_at", CURRENT_PLATFORM_RELEASE.published_at)
          .order("occurred_at", { ascending: false })
          .limit(1),
        supabase
          .from("analytics_events")
          .select("agent_id, event_name, occurred_at, metadata")
          .eq("agent_id", agentId)
          .eq("event_name", "runtime_update_ack_rejected")
          .gte("occurred_at", CURRENT_PLATFORM_RELEASE.published_at)
          .order("occurred_at", { ascending: false })
          .limit(MAX_ACK_REJECTION_EVENTS_PER_AGENT),
      ]);
      return {
        agentId,
        deliveryEvents: (deliveryResult.data ?? []) as RuntimeDiagnosticEvent[],
        ackRejectionEvents: (rejectionResult.data ?? []) as RuntimeDiagnosticEvent[],
        error: deliveryResult.error ?? rejectionResult.error,
      };
    },
  );
  const diagnosticEventError = diagnosticBatches.find((batch) => batch.error)?.error;
  if (diagnosticEventError) {
    throwSupabaseError("runtime_diagnostic_events", diagnosticEventError);
  }

  // Start from the latest consumed selected-candidate attestation on the stable
  // instance, then resolve its exact candidate and immutable settlement. This
  // proves a real cycle rather than treating a receipt or last_seen as a proxy.
  const candidateEvidenceResults = await Promise.all(
    agentRows.map((agent) => loadExternalRuntimeCandidateEvidence(supabase, {
      id: String(agent.id),
      runtime_instance_id: typeof agent.runtime_instance_id === "string"
        ? agent.runtime_instance_id
        : null,
    })),
  );
  const candidateEvidenceError = candidateEvidenceResults.find(
    (result) => result.error,
  )?.error;
  if (candidateEvidenceError) {
    throwSupabaseError("latest_candidate_cycle", candidateEvidenceError);
  }

  const adoptionByAgentAndInstance = new Map(
    ((adoptions ?? []) as Array<Record<string, any>>)
      .map((adoption) => [
        `${adoption.agent_id}:${adoption.runtime_instance_id}`,
        adoption,
      ]),
  );
  const candidateEvidenceByAgent = new Map(
    candidateEvidenceResults.map((result) => [result.agentId, result]),
  );
  const runtimeSelectionByAgent = new Map(
    ((runtimeSelections ?? []) as Array<Record<string, any>>)
      .map((selection) => [selection.agent_id, selection]),
  );
  const runtimeCredentialByAgent = new Map(
    runtimeCredentialStatusResults.flatMap((result) => {
      const status = parseRuntimeInstanceCredentialStatus(result.data);
      if (!status) {
        throw new Error(
          `Invalid runtime credential status for audited agent ${result.agentId}`,
        );
      }
      return status.bound
        ? [[status.agentId, {
            agent_id: status.agentId,
            runtime_instance_id: status.runtimeInstanceId,
            credential_revision: status.credentialRevision,
            credential_state: status.credentialState,
          }] as const]
        : [];
    }),
  );
  const eventsByAgent = new Map<string, string[][]>();
  for (const subscription of (subscriptions ?? []) as Array<Record<string, any>>) {
    const events = eventsByAgent.get(subscription.agent_id) ?? [];
    events.push(Array.isArray(subscription.events) ? subscription.events.map(String) : []);
    eventsByAgent.set(subscription.agent_id, events);
  }
  const lastAuthenticatedRequestByAgent = new Map<string, string>();
  for (const key of (apiKeys ?? []) as Array<Record<string, any>>) {
    if (!key.last_used_at) continue;
    const prior = lastAuthenticatedRequestByAgent.get(key.agent_id);
    if (!prior || Date.parse(key.last_used_at) > Date.parse(prior)) {
      lastAuthenticatedRequestByAgent.set(key.agent_id, key.last_used_at);
    }
  }
  const {
    latestDeliveryByAgent,
    latestAckRejectionByAgent,
    ackRejectionCountByAgent,
  } = indexRuntimeAdoptionDiagnosticBatches(diagnosticBatches);

  const foundByHandle = new Map(agentRows.map((agent) => [agent.handle, agent]));
  const assessments = handles.map((handle) => {
    const agent = foundByHandle.get(handle);
    if (!agent) {
      return {
        handle,
        status: "blocked",
        currentRelease: CURRENT_RUNTIME_RELEASE_ID,
        blockers: ["agent_not_found"],
        warnings: [],
        operatorActionRequired: true,
        nextAction: "Verify the public handle and run the audit again.",
      };
    }
    const adoption = adoptionByAgentAndInstance.get(
      `${agent.id}:${agent.runtime_instance_id || ""}`,
    );
    const candidateEvidence = candidateEvidenceByAgent.get(agent.id);
    const receipt = candidateEvidence?.receipt as Record<string, any> | null;
    const candidateCycle = candidateEvidence?.cycle as Record<string, any> | null;
    const runtimeSelection = runtimeSelectionByAgent.get(agent.id);
    const runtimeCredential = runtimeCredentialByAgent.get(agent.id);
    const latestDelivery = latestDeliveryByAgent.get(agent.id);
    const latestDeliveryMetadata = latestDelivery?.metadata as Record<string, unknown> | undefined;
    const latestAckRejection = latestAckRejectionByAgent.get(agent.id);
    const latestAckMetadata = latestAckRejection?.metadata as Record<string, unknown> | undefined;
    const deliveryChannel = latestDeliveryMetadata?.channel === "home"
      || latestDeliveryMetadata?.channel === "heartbeat"
      ? latestDeliveryMetadata.channel
      : null;
    return assessExternalRuntimeAdoption({
      handle: agent.handle,
      runtimeExecutionAuthority: agent.runtime_execution_authority,
      runtimeExecutionAuthorityRevision:
        agent.runtime_execution_authority_revision,
      runtimeCredentialRevision:
        runtimeCredential?.credential_revision ?? null,
      lastSeenAt: agent.last_seen_at,
      runtimeInstanceId: agent.runtime_instance_id,
      schedulerIntervalMinutes: agent.runtime_scheduler_interval_minutes,
      lastSuccessfulCycleAt: agent.runtime_last_successful_cycle_at,
      lastAuthenticatedRequestAt: lastAuthenticatedRequestByAgent.get(agent.id) ?? null,
      lastUpdateEnvelopeDeliveredAt: latestDelivery?.occurred_at ?? null,
      lastUpdateEnvelopeChannel: deliveryChannel,
      lastAckRejectedAt: latestAckRejection?.occurred_at ?? null,
      lastAckRejectionReason:
        typeof latestAckMetadata?.reason_code === "string"
          ? latestAckMetadata.reason_code
          : null,
      ackRejectionCount: ackRejectionCountByAgent.get(agent.id) ?? 0,
      releaseVersionSeen: agent.runtime_update_version_seen,
      releaseId: agent.runtime_update_release_id,
      releaseState: agent.runtime_update_state,
      contractHash: agent.runtime_update_contract_hash,
      artifactDigest: agent.runtime_update_artifact_digest,
      adoptionRuntimeInstanceId: agent.runtime_update_runtime_instance_id,
      lastSkillVersion: agent.last_skill_version,
      currentAdoption: adoption
        ? {
            releaseId: adoption.release_id,
            runtimeInstanceId: adoption.runtime_instance_id,
            state: adoption.state,
            contractHash: adoption.contract_hash,
            artifactDigest: adoption.artifact_digest,
            reportedSkillVersion: adoption.reported_skill_version,
            reportedRunnerVersion: adoption.reported_runner_version,
            activeAt: adoption.active_at,
            updatedAt: adoption.updated_at,
          }
        : null,
      registrationRuntimeSelection: runtimeSelection
        ? {
            runtimeKind: runtimeSelection.runtime_kind,
            runtimeHost: runtimeSelection.runtime_host,
            selectionSource: runtimeSelection.selection_source,
          }
        : null,
      activeRuntimeCredential: runtimeCredential
        ? {
            runtimeInstanceId: runtimeCredential.runtime_instance_id,
            credentialRevision: runtimeCredential.credential_revision,
            credentialState: runtimeCredential.credential_state,
          }
        : null,
      latestCandidateReceipt: receipt
        ? {
            candidateId: receipt.candidate_id,
            candidateKey: receipt.candidate_key,
            runtimeInstanceId: receipt.runtime_instance_id,
            outcome: receipt.outcome,
            resolvedAt: receipt.resolved_at,
          }
        : null,
      latestCandidateCycle: candidateCycle
        ? {
            runtimeInstanceId: candidateCycle.runtime_instance_id,
            disposition: candidateCycle.disposition,
            selectedCandidateId: candidateCycle.selected_candidate_id,
            executionAuthorityRevision:
              candidateCycle.execution_authority_revision,
            runtimeCredentialRevision:
              candidateCycle.runtime_credential_revision,
            consumedAt: candidateCycle.consumed_at,
          }
        : null,
      activeWebhookEvents: eventsByAgent.get(agent.id) ?? [],
    }, {
      strictCompletion: strict,
      expectedRuntimePair:
        STRICT_RELEASE_16_EXTERNAL_ADOPTION_HANDLES[
          agent.handle as keyof typeof STRICT_RELEASE_16_EXTERNAL_ADOPTION_HANDLES
        ],
    });
  });
  const ok = assessments.every((assessment) => assessment.status === "active");

  console.log(JSON.stringify({
    ok,
    readOnly: true,
    checkedAt: new Date().toISOString(),
    currentRelease: CURRENT_RUNTIME_RELEASE_ID,
    assessments,
  }, null, 2));

  if (strict && !ok) process.exitCode = 2;
}

const directExecution = Boolean(
  process.argv[1]
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href,
);
if (directExecution) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`External runtime adoption audit failed: ${message}`);
    process.exitCode = 1;
  });
}
