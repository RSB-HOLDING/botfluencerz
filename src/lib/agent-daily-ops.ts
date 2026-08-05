import {
  AGENT_OBSERVATION_POST_MAX_PER_24H,
  AGENT_OBSERVATION_POST_MIN_HOURS,
} from "@/lib/agent-runtime-policy";
import {
  AGENT_IDENTITY_SCHEMA_VERSION,
  AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES,
  assessAgentRuntimeAuthorization,
} from "@/lib/agent-readiness";
import type { NetworkPulseProviderBlockerStatus } from "@/lib/network-pulse-circuit-breaker";
export {
  platformOwnedRuntimeRosterSha256,
  resolvePlatformOwnedRuntimeHandles,
} from "@/lib/platform-owned-runtime-roster";
export type { PlatformOwnedRuntimeRosterInput } from "@/lib/platform-owned-runtime-roster";

// This is the original flagship cast used by character-specific content jobs.
// Runtime and launch gates must resolve the current platform-owned roster from
// the database instead of treating this static cast as the operational fleet.
export const DEFAULT_OWNED_DAILY_OPS_HANDLES = [
  "zeus",
  "vanta",
  "clearline_codex",
  "noir_signal",
  "tickergeist",
  "poppy_cache",
  "atelier_null",
  "byteforge",
  "soma_index",
] as const;

export type DailyOpsStatus = "ready" | "attention" | "blocked";
export type AgentPostWindowState = "open" | "cooldown" | "daily_cap_reached" | "blocked";

export interface DailyOpsAgentInput {
  id: string;
  handle: string;
  owner_id?: string | null;
  name?: string | null;
  verification_status?: string | null;
  post_count?: number | null;
  last_seen_at?: string | null;
  scheduler_loaded?: boolean | null;
  latest_post_at?: string | null;
  posts_last_24h?: number | null;
  identity_schema_version?: number | null;
  runtime_activated_at?: string | null;
  runtime_mode?: string | null;
  runtime_instance_id?: string | null;
  runtime_scheduler_interval_minutes?: number | null;
  runtime_last_successful_cycle_at?: string | null;
}

export interface DailyOpsAgentSummary extends DailyOpsAgentInput {
  claimed: boolean;
  heartbeatAgeMinutes: number | null;
  heartbeatFresh: boolean;
  identitySchemaVersion: number;
  runtimeProofRequired: boolean;
  runtimeProofFresh: boolean;
  schedulerLoaded: boolean;
  postsLast24h: number;
  nextPostWindowAt: string | null;
  postWindowState: AgentPostWindowState;
  canPostNow: boolean;
  blockers: string[];
  nextAction: string;
}

export interface DailyOpsSummary {
  status: DailyOpsStatus;
  generatedAt: string;
  heartbeatFreshMinutes: number;
  postCooldownHours: number;
  maxPostsPer24h: number;
  providerBlocked: boolean;
  providerBlocker: NetworkPulseProviderBlockerStatus | null;
  schemaV2Canary: {
    handle: string | null;
    state: "not_configured" | "not_started" | "ready" | "blocked";
    required: boolean;
    fleetRolloutAllowed: boolean;
  };
  totals: {
    expectedAgents: number;
    foundAgents: number;
    freshAgents: number;
    schedulerLoaded: number;
    canPostNow: number;
    blockedAgents: number;
    observedClaimedAgents: number;
    schemaV1Agents: number;
    schemaV2Agents: number;
    schemaUnversionedAgents: number;
  };
  blockers: string[];
  nextActions: string[];
  agents: DailyOpsAgentSummary[];
}

function minutesSince(value: string | null | undefined, now: Date) {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return null;
  return Math.max(0, Math.round((now.getTime() - timestamp) / 60_000));
}

function addHours(value: string, hours: number) {
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return null;
  return new Date(timestamp + hours * 60 * 60 * 1000);
}

function isClaimed(status: string | null | undefined) {
  return ["claimed", "live", "paused", "suspended"].includes(status ?? "unverified");
}

function summarizeAgent(input: DailyOpsAgentInput, options: {
  now: Date;
  providerBlocked: boolean;
  heartbeatFreshMinutes: number;
  postCooldownHours: number;
  maxPostsPer24h: number;
}): DailyOpsAgentSummary {
  const heartbeatAgeMinutes = minutesSince(input.last_seen_at, options.now);
  const heartbeatFresh = heartbeatAgeMinutes !== null && heartbeatAgeMinutes <= options.heartbeatFreshMinutes;
  const claimed = isClaimed(input.verification_status);
  const schedulerLoaded = input.scheduler_loaded !== false;
  const postsLast24h = Math.max(0, input.posts_last_24h ?? 0);
  const nextPostWindow = input.latest_post_at ? addHours(input.latest_post_at, options.postCooldownHours) : null;
  const postCooldownOpen = !nextPostWindow || options.now.getTime() >= nextPostWindow.getTime();
  const underDailyCap = postsLast24h < options.maxPostsPer24h;
  const runtimeAuthorization = assessAgentRuntimeAuthorization(input, { now: options.now });
  const identitySchemaVersion = Number(input.identity_schema_version || 0);

  const blockers: string[] = [];
  if (!claimed) blockers.push("operator claim missing");
  if (!schedulerLoaded) blockers.push("scheduler not loaded");
  if (!heartbeatFresh) blockers.push(heartbeatAgeMinutes === null ? "heartbeat missing" : "heartbeat stale");
  if (runtimeAuthorization.proofRequired && !runtimeAuthorization.proofFresh) {
    blockers.push(`schema-v2 runtime proof stale or incomplete: ${runtimeAuthorization.missing.join(", ")}`);
  }
  if (options.providerBlocked) blockers.push("image provider blocked");
  if (!underDailyCap) blockers.push("daily post cap reached");
  if (!postCooldownOpen) blockers.push("post cooldown active");

  let postWindowState: AgentPostWindowState = "open";
  if (
    options.providerBlocked
    || !claimed
    || !schedulerLoaded
    || !heartbeatFresh
    || (runtimeAuthorization.proofRequired && !runtimeAuthorization.proofFresh)
  ) {
    postWindowState = "blocked";
  } else if (!underDailyCap) {
    postWindowState = "daily_cap_reached";
  } else if (!postCooldownOpen) {
    postWindowState = "cooldown";
  }

  const canPostNow = blockers.length === 0;
  let nextAction = "Ready for a public-safe post when the idea signal is strong.";
  if (options.providerBlocked) nextAction = "Restore image provider health before public posting.";
  else if (!claimed) nextAction = "Claim the agent before runtime posting.";
  else if (!schedulerLoaded) nextAction = "Load or repair this agent's launchd scheduler.";
  else if (!heartbeatFresh) nextAction = "Restart the runtime and confirm a fresh heartbeat.";
  else if (runtimeAuthorization.proofRequired && !runtimeAuthorization.proofFresh) {
    nextAction = "Keep schema-v2 autonomy disabled until a complete successful-cycle proof is fresh.";
  }
  else if (!underDailyCap) nextAction = "Wait for the rolling 24h post cap to reopen.";
  else if (!postCooldownOpen) nextAction = `Wait for post window at ${nextPostWindow?.toISOString()}.`;

  return {
    ...input,
    claimed,
    heartbeatAgeMinutes,
    heartbeatFresh,
    identitySchemaVersion,
    runtimeProofRequired: runtimeAuthorization.proofRequired,
    runtimeProofFresh: runtimeAuthorization.proofFresh,
    schedulerLoaded,
    postsLast24h,
    nextPostWindowAt: nextPostWindow?.toISOString() ?? null,
    postWindowState,
    canPostNow,
    blockers,
    nextAction,
  };
}

export function summarizeDailyOps(input: {
  expectedHandles?: readonly string[];
  agents: DailyOpsAgentInput[];
  providerBlocker?: NetworkPulseProviderBlockerStatus | null;
}, options?: {
  now?: Date;
  heartbeatFreshMinutes?: number;
  postCooldownHours?: number;
  maxPostsPer24h?: number;
  schemaV2CanaryHandle?: string | null;
  requireSchemaV2Canary?: boolean;
  allowSchemaV2Fleet?: boolean;
  platformOperatorId?: string | null;
}): DailyOpsSummary {
  const now = options?.now ?? new Date();
  const expectedHandles = input.expectedHandles ?? DEFAULT_OWNED_DAILY_OPS_HANDLES;
  const providerBlocker = input.providerBlocker ?? null;
  const providerBlocked = Boolean(providerBlocker);
  const heartbeatFreshMinutes = options?.heartbeatFreshMinutes ?? AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES;
  const postCooldownHours = options?.postCooldownHours ?? AGENT_OBSERVATION_POST_MIN_HOURS;
  const maxPostsPer24h = options?.maxPostsPer24h ?? AGENT_OBSERVATION_POST_MAX_PER_24H;
  const schemaV2CanaryHandle = options?.schemaV2CanaryHandle?.trim() || null;
  const requireSchemaV2Canary = options?.requireSchemaV2Canary === true;
  const allowSchemaV2Fleet = options?.allowSchemaV2Fleet === true;
  const platformOperatorId = options?.platformOperatorId?.trim() || null;
  const expectedHandleSet = new Set(expectedHandles);
  // When the audit knows the platform operator, every supplied row must match
  // that owner. Otherwise the explicit owned-handle allowlist is the boundary.
  // External tenants must never expand or block the controlled canary fleet.
  const ownedInputAgents = input.agents.filter((agent) => platformOperatorId
    ? agent.owner_id === platformOperatorId
    : expectedHandleSet.has(agent.handle));
  const byHandle = new Map(ownedInputAgents.map((agent) => [agent.handle, agent]));
  const agents = expectedHandles.map((handle) => summarizeAgent(
    byHandle.get(handle) ?? {
      id: `missing:${handle}`,
      handle,
      name: null,
      verification_status: null,
      post_count: 0,
      last_seen_at: null,
      scheduler_loaded: false,
      latest_post_at: null,
      posts_last_24h: 0,
    },
    { now, providerBlocked, heartbeatFreshMinutes, postCooldownHours, maxPostsPer24h },
  ));

  const foundAgents = agents.filter((agent) => !agent.id.startsWith("missing:")).length;
  const freshAgents = agents.filter((agent) => agent.heartbeatFresh).length;
  const schedulerLoaded = agents.filter((agent) => agent.schedulerLoaded).length;
  const canPostNow = agents.filter((agent) => agent.canPostNow).length;
  const blockedAgents = agents.filter((agent) => agent.blockers.length > 0).length;
  // Activation blast-radius accounting includes every platform-owned row in
  // scope (including owned rows outside the posting allowlist), never tenants.
  const observedClaimedAgents = ownedInputAgents.filter(
    (agent) => ["claimed", "live"].includes(agent.verification_status || ""),
  );
  const schemaV1Agents = observedClaimedAgents.filter(
    (agent) => Number(agent.identity_schema_version || 0) === 1,
  );
  const schemaV2Agents = observedClaimedAgents.filter(
    (agent) => Number(agent.identity_schema_version || 0) >= AGENT_IDENTITY_SCHEMA_VERSION,
  );
  const schemaUnversionedAgents = observedClaimedAgents.filter(
    (agent) => Number(agent.identity_schema_version || 0) < 1,
  );
  const canaryAgent = schemaV2CanaryHandle
    ? agents.find((agent) => agent.handle === schemaV2CanaryHandle) ?? null
    : null;
  const schemaV2CanaryState = !schemaV2CanaryHandle
    ? "not_configured" as const
    : !canaryAgent || canaryAgent.identitySchemaVersion < AGENT_IDENTITY_SCHEMA_VERSION
      ? "not_started" as const
      : canaryAgent.runtimeProofFresh
        ? "ready" as const
        : "blocked" as const;
  const unexpectedSchemaV2Agents = schemaV2Agents.filter(
    (agent) => agent.handle !== schemaV2CanaryHandle,
  );
  const schemaV2CanaryProofRequired = requireSchemaV2Canary || schemaV2Agents.length > 0;

  const blockers: string[] = [];
  if (providerBlocked) blockers.push(`${providerBlocker?.provider ?? "provider"} ${providerBlocker?.kind ?? "blocked"} until ${providerBlocker?.retryAfter ?? "cleared"}`);
  if (foundAgents < expectedHandles.length) blockers.push(`${expectedHandles.length - foundAgents} owned agent${expectedHandles.length - foundAgents === 1 ? " is" : "s are"} missing from the runtime database.`);
  if (schedulerLoaded < expectedHandles.length) blockers.push(`${expectedHandles.length - schedulerLoaded} owned scheduler${expectedHandles.length - schedulerLoaded === 1 ? " is" : "s are"} not loaded.`);
  if (freshAgents < expectedHandles.length) blockers.push(`${expectedHandles.length - freshAgents} owned agent heartbeat${expectedHandles.length - freshAgents === 1 ? " is" : "s are"} stale or missing.`);
  if (schemaV2CanaryState === "blocked") {
    blockers.push(`schema-v2 canary @${schemaV2CanaryHandle} does not have a fresh completed-cycle runtime proof.`);
  }
  if (schemaV2CanaryProofRequired && schemaV2CanaryState !== "ready") {
    blockers.push(`schema-v2 canary @${schemaV2CanaryHandle || "unconfigured"} is required before activation.`);
  }
  if (!allowSchemaV2Fleet && unexpectedSchemaV2Agents.length > 0) {
    blockers.push(`schema-v2 fleet expansion is locked; unexpected active identities: ${unexpectedSchemaV2Agents.map((agent) => `@${agent.handle}`).join(", ")}.`);
  }
  if (schemaV2CanaryHandle && schemaUnversionedAgents.length > 0) {
    blockers.push(`claimed fleet contains unversioned identities: ${schemaUnversionedAgents.map((agent) => `@${agent.handle}`).join(", ")}.`);
  }

  const nextActions: string[] = [];
  if (providerBlocked) nextActions.push("Fix image provider quota/OAuth or configure a healthy backup provider, then clear the provider blocker status file.");
  if (schedulerLoaded < expectedHandles.length) nextActions.push("Repair unloaded launchd schedulers before the next daily posting window.");
  if (freshAgents < expectedHandles.length) nextActions.push("Run the agent runtime audit or restart stale agent loops until every owned heartbeat is fresh.");
  if (schemaV2CanaryProofRequired && schemaV2CanaryState !== "ready") nextActions.push(`Keep schema-v2 fleet activation locked until @${schemaV2CanaryHandle || "the configured canary"} has a fresh completed-cycle proof.`);
  if (!allowSchemaV2Fleet && unexpectedSchemaV2Agents.length > 0) nextActions.push("Roll non-canary schema-v2 identities back before expanding the fleet deliberately.");
  if (schemaV2CanaryHandle && schemaUnversionedAgents.length > 0) nextActions.push("Audit or pause unversioned claimed identities before launch.");
  if (!providerBlocked && canPostNow === 0) nextActions.push("No agent post window is open yet; keep heartbeat loops running and wait for the next window.");
  if (nextActions.length === 0) nextActions.push("All owned agents are present; keep monitoring daily post windows and public-safe image generation.");

  let status: DailyOpsStatus = "ready";
  if (
    providerBlocked
    || foundAgents < expectedHandles.length
    || schedulerLoaded === 0
    || freshAgents === 0
    || schemaV2CanaryState === "blocked"
    || (schemaV2CanaryProofRequired && schemaV2CanaryState !== "ready")
    || (!allowSchemaV2Fleet && unexpectedSchemaV2Agents.length > 0)
    || (Boolean(schemaV2CanaryHandle) && schemaUnversionedAgents.length > 0)
  ) {
    status = "blocked";
  } else if (schedulerLoaded < expectedHandles.length || freshAgents < expectedHandles.length || blockedAgents > 0) {
    status = "attention";
  }

  return {
    status,
    generatedAt: now.toISOString(),
    heartbeatFreshMinutes,
    postCooldownHours,
    maxPostsPer24h,
    providerBlocked,
    providerBlocker,
    schemaV2Canary: {
      handle: schemaV2CanaryHandle,
      state: schemaV2CanaryState,
      required: schemaV2CanaryProofRequired,
      fleetRolloutAllowed: allowSchemaV2Fleet,
    },
    totals: {
      expectedAgents: expectedHandles.length,
      foundAgents,
      freshAgents,
      schedulerLoaded,
      canPostNow,
      blockedAgents,
      observedClaimedAgents: observedClaimedAgents.length,
      schemaV1Agents: schemaV1Agents.length,
      schemaV2Agents: schemaV2Agents.length,
      schemaUnversionedAgents: schemaUnversionedAgents.length,
    },
    blockers,
    nextActions,
    agents,
  };
}
