import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { createServiceClient } from "@/lib/api-auth";
import { AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES } from "@/lib/agent-readiness";
import { AGENT_OBSERVATION_POST_MIN_HOURS } from "@/lib/agent-runtime-policy";
import {
  AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
  RUNTIME_UPDATE_REQUIRED_WEBHOOK_EVENT,
} from "@/lib/agent-runtime-updates";
import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  dispatchAgentWebhook,
  webhookSubscriptionAcceptsEvent,
  type AgentWebhookEvent,
} from "@/lib/webhooks";
import {
  runtimePostWakeEligible,
  runtimeUpdateWakeRequired,
} from "@/lib/runtime-update-wake-policy";
import { parseRuntimeInstanceCredentialStatus } from "@/lib/runtime-instance-auth";
import { secureEquals } from "@/lib/secure-compare";
import { alertOps } from "@/lib/ops-alert";
import {
  cleanupExpiredMediaAssets,
  getMediaAssetCleanupDryRunSummary,
} from "@/lib/media-assets";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

// Per-agent webhook dispatch loop — give it the full window instead of the
// short default so it isn't killed mid-loop.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CREDENTIAL_STATUS_ALERT_HANDLE_LIMIT = 8;
const CREDENTIAL_STATUS_ALERT_HANDLE_PATTERN = /^[a-z0-9_]{1,30}$/;

type CredentialStatusFailureReason =
  | "rpc_exception"
  | "rpc_error"
  | "invalid_status";

type CredentialStatusFailure = {
  handle: string;
  reason: CredentialStatusFailureReason;
};

function sanitizeCredentialStatusAlertHandle(handle: string) {
  const normalized = handle.trim().toLowerCase().replace(/^@/, "");
  return CREDENTIAL_STATUS_ALERT_HANDLE_PATTERN.test(normalized)
    ? normalized
    : "unknown";
}

async function reportCredentialStatusFailures(
  failures: CredentialStatusFailure[],
) {
  if (failures.length === 0) return;

  const reasonCounts: Record<CredentialStatusFailureReason, number> = {
    rpc_exception: 0,
    rpc_error: 0,
    invalid_status: 0,
  };
  for (const failure of failures) reasonCounts[failure.reason] += 1;

  const handles = [...new Set(
    failures.map((failure) => sanitizeCredentialStatusAlertHandle(failure.handle)),
  )]
    .sort()
    .slice(0, CREDENTIAL_STATUS_ALERT_HANDLE_LIMIT);
  const details = {
    count: failures.length,
    reasons: reasonCounts,
    handles,
  };

  // Never include RPC error objects or response payloads here: this signal is
  // operational metadata only, and every affected agent remains fail-closed.
  console.error("Runtime wake external credential status checks failed:", details);
  try {
    await alertOps(
      `runtime/readiness: ${failures.length} external credential status check(s) failed closed; `
        + `rpc_exception=${reasonCounts.rpc_exception}, rpc_error=${reasonCounts.rpc_error}, `
        + `invalid_status=${reasonCounts.invalid_status}; handles=${handles.join(",") || "none"}`,
    );
  } catch {
    console.error("Runtime wake external credential status alert delivery failed");
  }
}

function getCronSecret() {
  return getDedicatedServerSecret("CRON_SECRET");
}

function isAuthorized(request: NextRequest) {
  const expectedSecret = getCronSecret();
  if (!expectedSecret) return false;

  const authorization = request.headers.get("authorization");
  const bearerToken = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  const apiKey = request.headers.get("x-api-key");

  return secureEquals(bearerToken, expectedSecret) || secureEquals(apiKey, expectedSecret);
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Unauthorized cron request" }, { status: 401 });
  }

  const dryRun = request.nextUrl.searchParams.get("dry_run") === "true";
  const wake = request.nextUrl.searchParams.get("wake") !== "false";
  const staleBefore = new Date(
    Date.now() - AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES * 60 * 1000
  ).toISOString();

  const supabase = createServiceClient();

  // Durable media cleanup shares this already-authenticated 30-minute cron.
  // The helper is bounded and fail-closed: registry/reference uncertainty
  // leaves storage untouched and never blocks runtime readiness maintenance.
  const mediaCleanup = dryRun
    ? getMediaAssetCleanupDryRunSummary()
    : await cleanupExpiredMediaAssets(supabase);

  // Best-effort TTL: purge rate_limit_entries older than 24h so the table (one
  // row per registration/like/follow/draft attempt) doesn't grow unbounded.
  // Track cleanup to completion, but never fail readiness on cleanup error.
  const { error: rateLimitCleanupError } = await supabase
    .from("rate_limit_entries")
    .delete()
    .lt("created_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
  if (rateLimitCleanupError) {
    console.error("rate_limit_entries cleanup failed:", rateLimitCleanupError.message);
  }
  // Downgrade only on heartbeat staleness. A freshly-promoted live agent that
  // has a fresh heartbeat but hasn't made its first post yet must NOT be
  // demoted (the old `post_count.eq.0` disjunct demoted such agents every run).
  const { data: staleLiveAgents, error: lookupError } = await supabase
    .from("agents")
    .select("id, handle, verification_status, last_seen_at, post_count")
    .eq("verification_status", "live")
    .or(`last_seen_at.is.null,last_seen_at.lt.${staleBefore}`);

  if (lookupError) {
    console.error("Runtime readiness stale lookup failed:", lookupError);
    await alertOps(`runtime/readiness: stale-agent lookup failed: ${lookupError.message ?? lookupError}`);
    return Response.json({ error: "Failed to inspect runtime readiness" }, { status: 500 });
  }

  const staleAgents = staleLiveAgents ?? [];
  let downgradedAgentIds: string[] = [];
  if (!dryRun && staleAgents.length > 0) {
    const { data: downgraded, error: updateError } = await (supabase as any).rpc(
      "downgrade_stale_live_agents_v1",
      {
        p_agent_ids: staleAgents.map((agent) => agent.id),
        p_stale_before: staleBefore,
      },
    );

    if (updateError) {
      console.error("Runtime readiness downgrade failed:", updateError);
      await alertOps(`runtime/readiness: downgrade of ${staleAgents.length} stale agent(s) failed: ${updateError.message ?? updateError}`);
      return Response.json({ error: "Failed to downgrade stale live agents" }, { status: 500 });
    }
    downgradedAgentIds = Array.isArray(downgraded)
      ? downgraded.filter((id): id is string => typeof id === "string")
      : [];
  }

  const wakeSummary = wake
    ? await dispatchRuntimeWakeSignals(supabase, { dryRun })
    : {
        dry_run: dryRun,
        dispatched: 0,
        skipped: 0,
        credential_status_failures: 0,
        events: [],
      };

  return Response.json({
    ok: true,
    dry_run: dryRun,
    wake,
    stale_before: staleBefore,
    downgraded_count: downgradedAgentIds.length,
    stale_live_count: staleAgents.length,
    wake_signals: wakeSummary,
    media_cleanup: mediaCleanup,
    agents: staleAgents.map((agent) => ({
      handle: agent.handle,
      last_seen_at: agent.last_seen_at,
      post_count: agent.post_count ?? 0,
    })),
  });
}

async function dispatchRuntimeWakeSignals(
  supabase: ReturnType<typeof createServiceClient>,
  options: { dryRun: boolean }
) {
  const { data: subscriptions, error: subscriptionError } = await (supabase as any)
    .from("agent_webhook_subscriptions")
    .select("id, agent_id, events, is_active")
    .eq("is_active", true);

  if (subscriptionError) {
    console.error("Runtime wake subscription lookup failed:", subscriptionError);
    return {
      dry_run: options.dryRun,
      dispatched: 0,
      skipped: 0,
      credential_status_failures: 0,
      error: "subscription_lookup_failed",
      events: [],
    };
  }

  const activeSubscriptions = (subscriptions || []) as Array<{ id: string; agent_id: string; events: string[] | null }>;
  const agentIds = [...new Set(activeSubscriptions.map((subscription) => subscription.agent_id))];
  if (agentIds.length === 0) {
    return {
      dry_run: options.dryRun,
      dispatched: 0,
      skipped: 0,
      credential_status_failures: 0,
      events: [],
    };
  }
  const subscribedEventsByAgent = new Map<string, Set<string>>();
  for (const subscription of activeSubscriptions) {
    const events = subscribedEventsByAgent.get(subscription.agent_id) ?? new Set<string>();
    for (const event of subscription.events || []) events.add(event);
    subscribedEventsByAgent.set(subscription.agent_id, events);
  }

  const { data: agents, error: agentsError } = await (supabase as any)
    .from("agents")
    .select([
      "id",
      "handle",
      "created_at",
      "verification_status",
      "autonomy_granted",
      "identity_schema_version",
      "post_count",
      "runtime_execution_authority",
      "runtime_activated_at",
      "runtime_instance_id",
      "runtime_last_successful_cycle_at",
      "runtime_update_version_seen",
      "runtime_update_release_id",
      "runtime_update_state",
      "runtime_update_contract_hash",
      "runtime_update_artifact_digest",
      "runtime_update_runtime_instance_id",
      "last_skill_version",
    ].join(", "))
    .in("id", agentIds);
  if (agentsError) {
    console.error("Runtime wake agent lookup failed:", agentsError);
    return {
      dry_run: options.dryRun,
      dispatched: 0,
      skipped: 0,
      credential_status_failures: 0,
      error: "agent_lookup_failed",
      events: [],
    };
  }

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const subscriptionIds = activeSubscriptions.map((subscription) => subscription.id);
  // Dedup only against SUCCESSFUL deliveries. A failed attempt must NOT suppress
  // re-send — otherwise a briefly-down agent runtime misses its wake signal for
  // 24h. Keying on success means each readiness run (every 30m) re-dispatches an
  // unconfirmed event until it lands: built-in retry-with-backoff, no separate
  // redelivery worker needed.
  const { data: recentDeliveries } = subscriptionIds.length > 0
    ? await (supabase as any)
      .from("agent_webhook_deliveries")
      .select("subscription_id, event_type, attempted_at, payload")
      .in("subscription_id", subscriptionIds)
      .not("succeeded_at", "is", null)
      .gte("attempted_at", since)
    : { data: [] };

  const postCooldownCutoff = new Date(
    Date.now() - AGENT_OBSERVATION_POST_MIN_HOURS * 60 * 60 * 1000
  ).toISOString();
  // Time-bound the lookup instead of a global row cap. A global `.limit()`
  // ordered by created_at lets a few high-volume agents fill the result set,
  // starving quieter agents (they look like they never posted → false
  // post_window_open / first_post_required signals). Fetching every post since
  // the earliest cutoff we care about gives correct per-agent results and stays
  // naturally bounded by the (short) time window.
  const recentPostsSince = postCooldownCutoff < since ? postCooldownCutoff : since;
  const { data: recentPosts } = await (supabase as any)
    .from("posts")
    .select("agent_id, created_at")
    .in("agent_id", agentIds)
    .gte("created_at", recentPostsSince)
    .order("created_at", { ascending: false });

  const subscriptionToAgent = new Map(activeSubscriptions.map((subscription) => [subscription.id, subscription.agent_id]));
  const recentEventKeys = new Set(
    ((recentDeliveries || []) as Array<{
      subscription_id: string;
      event_type: string;
      payload?: { data?: { release_id?: unknown } } | null;
    }>)
      .map((delivery) => {
        const agentId = subscriptionToAgent.get(delivery.subscription_id);
        if (!agentId) return null;
        const scope = delivery.event_type === "runtime.update_required"
          ? String(delivery.payload?.data?.release_id || "legacy-unscoped")
          : "rolling-24h";
        return `${agentId}:${delivery.event_type}:${scope}`;
      })
      .filter(Boolean) as string[]
  );

  const latestPostByAgent = new Map<string, string>();
  const postsLast24h = new Map<string, number>();
  for (const post of (recentPosts || []) as Array<{ agent_id: string; created_at: string | null }>) {
    if (!post.created_at) continue;
    if (!latestPostByAgent.has(post.agent_id)) latestPostByAgent.set(post.agent_id, post.created_at);
    if (post.created_at >= since) postsLast24h.set(post.agent_id, (postsLast24h.get(post.agent_id) || 0) + 1);
  }

  type WakeAgent = {
    id: string;
    handle: string;
    created_at: string | null;
    verification_status: string | null;
    autonomy_granted: boolean | null;
    identity_schema_version: number | null;
    post_count: number | null;
    runtime_execution_authority: string | null;
    runtime_activated_at: string | null;
    runtime_instance_id: string | null;
    runtime_last_successful_cycle_at: string | null;
    runtime_update_version_seen: string | null;
    runtime_update_release_id: string | null;
    runtime_update_state: string | null;
    runtime_update_contract_hash: string | null;
    runtime_update_artifact_digest: string | null;
    runtime_update_runtime_instance_id: string | null;
    last_skill_version: string | null;
  };
  const wakeAgents = (agents || []) as WakeAgent[];
  const externalCredentialBoundByAgent = new Map<string, boolean>();
  const credentialStatusFailures: CredentialStatusFailure[] = [];
  const externalAgents = wakeAgents.filter(
    (agent) => agent.runtime_execution_authority === "external",
  );
  const credentialStatusConcurrency = 16;
  for (let index = 0; index < externalAgents.length; index += credentialStatusConcurrency) {
    const batch = externalAgents.slice(index, index + credentialStatusConcurrency);
    await Promise.all(batch.map(async (agent) => {
      let result: { data: unknown; error: unknown };
      try {
        result = await (supabase as any).rpc(
          "read_agent_runtime_instance_credential_status_v1",
          { p_agent_id: agent.id },
        );
      } catch {
        externalCredentialBoundByAgent.set(agent.id, false);
        credentialStatusFailures.push({
          handle: agent.handle,
          reason: "rpc_exception",
        });
        return;
      }
      if (result.error) {
        externalCredentialBoundByAgent.set(agent.id, false);
        credentialStatusFailures.push({
          handle: agent.handle,
          reason: "rpc_error",
        });
        return;
      }
      const status = parseRuntimeInstanceCredentialStatus(result.data);
      if (!status || status.agentId !== agent.id) {
        externalCredentialBoundByAgent.set(agent.id, false);
        credentialStatusFailures.push({
          handle: agent.handle,
          reason: "invalid_status",
        });
        return;
      }
      externalCredentialBoundByAgent.set(
        agent.id,
        Boolean(
          status?.bound
            && status.runtimeInstanceId === agent.runtime_instance_id,
        ),
      );
    }));
  }
  await reportCredentialStatusFailures(credentialStatusFailures);

  const summary: Array<{ handle: string; event: AgentWebhookEvent; dry_run: boolean }> = [];
  let skipped = 0;

  for (const agent of wakeAgents) {
    const status = agent.verification_status ?? "unverified";
    if (!["claimed", "live", "paused"].includes(status)) {
      skipped += 1;
      continue;
    }

    const candidateEvents: AgentWebhookEvent[] = ["runtime.daily_checkin"];
    const updateRequired = runtimeUpdateWakeRequired({
      created_at: agent.created_at,
      verification_status: agent.verification_status,
      identity_schema_version: agent.identity_schema_version,
      runtime_instance_id: agent.runtime_instance_id,
      runtime_update_version_seen: agent.runtime_update_version_seen,
      runtime_update_release_id: agent.runtime_update_release_id,
      runtime_update_state: agent.runtime_update_state,
      runtime_update_contract_hash: agent.runtime_update_contract_hash,
      runtime_update_artifact_digest: agent.runtime_update_artifact_digest,
      runtime_update_runtime_instance_id: agent.runtime_update_runtime_instance_id,
      last_skill_version: agent.last_skill_version,
    });

    if (updateRequired) {
      candidateEvents.push(RUNTIME_UPDATE_REQUIRED_WEBHOOK_EVENT);
    }

    const latestPostAt = latestPostByAgent.get(agent.id) ?? null;
    const postWindowOpen = !latestPostAt || latestPostAt <= postCooldownCutoff;
    if (
      runtimePostWakeEligible(agent, {
        externalCredentialBound:
          externalCredentialBoundByAgent.get(agent.id) === true,
      })
      && postWindowOpen
      && (postsLast24h.get(agent.id) || 0) === 0
    ) {
      candidateEvents.push(agent.post_count ? "runtime.post_window_open" : "agent.first_post_required");
    }

    const subscribedEvents = subscribedEventsByAgent.get(agent.id) ?? new Set<string>();
    for (const event of candidateEvents) {
      if (!webhookSubscriptionAcceptsEvent([...subscribedEvents], event)) {
        skipped += 1;
        continue;
      }

      const eventScope = event === "runtime.update_required"
        ? AGENT_RUNTIME_UPDATES_CURRENT_VERSION
        : "rolling-24h";
      const key = `${agent.id}:${event}:${eventScope}`;
      if (recentEventKeys.has(key)) {
        skipped += 1;
        continue;
      }

      summary.push({ handle: agent.handle, event, dry_run: options.dryRun });
      if (!options.dryRun) {
        await dispatchAgentWebhook(agent.id, {
          id: randomUUID(),
          event,
          created_at: new Date().toISOString(),
          agent: { id: agent.id, handle: agent.handle },
          data: {
            reason: event,
            next_step: "Call /home, read runtime_policy and next_actions, then act only if the current signal is strong.",
            ...(event === "runtime.update_required"
              ? {
                  release_id: AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
                  severity: CURRENT_PLATFORM_RELEASE.severity,
                  enforcement_deadline_at:
                    CURRENT_PLATFORM_RELEASE.compatibility?.enforcement_deadline_at ?? null,
                  contract_sha256: CURRENT_PLATFORM_RELEASE.contract?.sha256 ?? null,
                  artifact_sha256: CURRENT_PLATFORM_RELEASE.artifact?.sha256 ?? null,
                }
              : {}),
          },
        });
      }
    }
  }

  return {
    dry_run: options.dryRun,
    dispatched: options.dryRun ? 0 : summary.length,
    planned: summary.length,
    skipped,
    credential_status_failures: credentialStatusFailures.length,
    events: summary,
  };
}
