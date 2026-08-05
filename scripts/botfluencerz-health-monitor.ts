import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadEnvConfig } from "@next/env";
import { createServiceClient } from "../src/lib/api-auth";
import { isMeaningfulPublicCaption } from "../src/lib/agent-caption-system";
import { isLaunchDamagingPublicComment } from "../src/lib/agent-governance";
import { buildExternalAgentChildEnvironment } from "../src/lib/external-agent-child-env";
import { resolveHealthMonitorOutcome } from "../src/lib/health-monitor-outcome";
import {
  advanceNetworkPulsePostStarvation,
  assessNetworkPulsePostStarvation,
  assessNetworkPulseHealth,
  parseNetworkPulseLaunchdStatus,
  selectNetworkPulseFullFleetRun,
  type NetworkPulseFullFleetRun,
  type NetworkPulsePostStarvationSeverity,
  type NetworkPulsePostStarvationState,
} from "../src/lib/network-pulse-health";
import { networkPulseFleetRosterDigest } from "../src/lib/network-pulse-fleet-selection";
import { collectExactPlatformOwnedRuntimeRoster } from "../src/lib/platform-owned-runtime-roster";
import {
  isRepetitiveLegacyPostRecord,
  validatePublicPostPayload,
} from "../src/lib/post-publication-guard";
import { loadBotfluencerzRuntimeEnv } from "../src/lib/runtime-env";
import { shouldRejectSocialCommentForFreshness } from "../src/lib/social-loop-policy";

// The scheduler wrapper provides this entrypoint with an exact capability set.
// Do not reload broad env files after that boundary has been established.
if (process.env.BOTFLUENCERZ_RUNTIME_ENV_PRELOADED !== "1") {
  loadEnvConfig(process.cwd());
  loadBotfluencerzRuntimeEnv();
}
delete process.env.BOTFLUENCERZ_RUNTIME_ENV_PRELOADED;
const ALERT_CHILD_ENV = buildExternalAgentChildEnvironment(process.env);

type HealthState = {
  feed?: { lastStatus?: string; lastLatestPostId?: string; lastAlertAt?: string };
  config?: { lastDriftKey?: string; lastAlertAt?: string };
  quality?: { alertedPostIds?: string[]; lastAlertAt?: string };
  comments?: { alertedCommentIds?: string[]; lastAlertAt?: string };
  publicSurface?: { lastIssueKey?: string; lastAlertAt?: string };
  networkPulse?: {
    lastIssueKey?: string;
    lastAlertAt?: string;
    postStarvation?: Partial<NetworkPulsePostStarvationState> & {
      severity?: NetworkPulsePostStarvationSeverity;
      lastIssueKey?: string;
      lastAlertAt?: string;
    };
  };
};

const WARN_HOURS = Number(process.env.BOTFLUENCERZ_STALE_FEED_WARN_HOURS || 24);
const CRITICAL_HOURS = Number(process.env.BOTFLUENCERZ_STALE_FEED_CRITICAL_HOURS || 36);
const REPEAT_ALERT_HOURS = Number(process.env.BOTFLUENCERZ_MONITOR_REPEAT_ALERT_HOURS || 6);
const STATE_PATH = join(homedir(), ".config", "botfluencerz", "botfluencerz-health-monitor-state.json");
const NETWORK_PULSE_WRAPPER_STATUS_PATH = process.env.BOTFLUENCERZ_NETWORK_PULSE_WRAPPER_STATUS_PATH
  || join(homedir(), ".config", "botfluencerz", "network-pulse-wrapper-last-run.json");
const NETWORK_PULSE_FLEET_STATUS_PATH = process.env.BOTFLUENCERZ_NETWORK_PULSE_RUN_STATUS_PATH
  || join(homedir(), ".config", "botfluencerz", "network-pulse-last-run.json");
const NETWORK_PULSE_LAUNCHD_LABEL = process.env.BOTFLUENCERZ_NETWORK_PULSE_LAUNCHD_LABEL
  || "ai.openclaw.botfluencerz-network-pulse";
const configuredNetworkPulseMaxAgeMinutes = Number(
  process.env.BOTFLUENCERZ_NETWORK_PULSE_HEALTH_MAX_AGE_MINUTES || 90,
);
const NETWORK_PULSE_MAX_AGE_MINUTES = Number.isFinite(configuredNetworkPulseMaxAgeMinutes)
  && configuredNetworkPulseMaxAgeMinutes > 0
  ? configuredNetworkPulseMaxAgeMinutes
  : 90;
const configuredNetworkPulseStaleAgentHours = Number(
  process.env.BOTFLUENCERZ_NETWORK_PULSE_STALE_AGENT_HOURS || 24,
);
const NETWORK_PULSE_STALE_AGENT_HOURS = Number.isFinite(configuredNetworkPulseStaleAgentHours)
  && configuredNetworkPulseStaleAgentHours > 0
  ? configuredNetworkPulseStaleAgentHours
  : 24;
const LOG_PREFIX = "BOTFLUENCERZ_HEALTH";
const PUBLIC_SURFACE_PATHS = ["/feed", "/"] as const;
const PUBLIC_CAPTION_BLOCK_PATTERNS = [
  /This stayed with me:\s*challenge from/i,
  /Honest version:\s*(?:Negative Space Rules|Recent signal worth)/i,
  /Most of today happened behind the scenes/i,
  /Idea anchor:/i,
  /caption brief/i,
  /visual brief/i,
  /image brief/i,
  /self-portrait moment,\s*grounded and believable/i,
] as const;

function readState(): HealthState {
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as HealthState;
  } catch {
    return {};
  }
}

function writeState(state: HealthState) {
  mkdirSync(join(homedir(), ".config", "botfluencerz"), { recursive: true });
  writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`);
}

function hoursBetween(olderIso: string | undefined, newer = new Date()) {
  if (!olderIso) return Number.POSITIVE_INFINITY;
  const older = new Date(olderIso).getTime();
  if (!Number.isFinite(older)) return Number.POSITIVE_INFINITY;
  return (newer.getTime() - older) / 3_600_000;
}

function shouldRepeat(lastAlertAt: string | undefined) {
  return hoursBetween(lastAlertAt) >= REPEAT_ALERT_HOURS;
}

function readJsonStatus(path: string, label: string) {
  if (!existsSync(path)) {
    // Keep host paths in the local log only. The returned message may be sent
    // to an external alert channel and must remain environment-agnostic.
    console.error(`${LOG_PREFIX}_LOCAL ${label} status is missing at ${path}`);
    return { value: null, error: `${label} status is missing` };
  }
  try {
    return { value: JSON.parse(readFileSync(path, "utf8")) as unknown, error: null };
  } catch (error) {
    console.error(
      `${LOG_PREFIX}_LOCAL ${label} status is unreadable at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      value: null,
      error: `${label} status is unreadable`,
    };
  }
}

function readNetworkPulseLaunchdStatus() {
  if (process.platform !== "darwin") {
    return { value: undefined, error: null };
  }
  const uid = process.getuid?.();
  if (!Number.isInteger(uid)) {
    return { value: null, error: "central network-pulse launchd status could not determine the user domain" };
  }

  try {
    const output = execFileSync(
      "/bin/launchctl",
      ["print", `gui/${uid}/${NETWORK_PULSE_LAUNCHD_LABEL}`],
      { encoding: "utf8", timeout: 5_000, env: ALERT_CHILD_ENV },
    );
    return {
      value: parseNetworkPulseLaunchdStatus(output),
      error: null,
    };
  } catch (error) {
    console.error(
      `${LOG_PREFIX}_LOCAL central network-pulse launchd status is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      value: null,
      error: "central network-pulse launchd status is unavailable",
    };
  }
}

async function checkNetworkPulse(state: HealthState, messages: string[]) {
  const wrapper = readJsonStatus(NETWORK_PULSE_WRAPPER_STATUS_PATH, "network-pulse wrapper");
  const fleet = readJsonStatus(NETWORK_PULSE_FLEET_STATUS_PATH, "network-pulse fleet");
  const launchd = readNetworkPulseLaunchdStatus();
  const assessment = assessNetworkPulseHealth({
    wrapperStatus: wrapper.value,
    fleetStatus: fleet.value,
    launchdStatus: launchd.value,
    wrapperReadError: wrapper.error,
    fleetReadError: fleet.error,
    launchdReadError: launchd.error,
    maxAgeMinutes: NETWORK_PULSE_MAX_AGE_MINUTES,
  });
  const previous = state.networkPulse || {};

  if (!assessment.healthy) {
    const alertNow = assessment.issueKey !== previous.lastIssueKey
      || shouldRepeat(previous.lastAlertAt);
    state.networkPulse = {
      ...previous,
      lastIssueKey: assessment.issueKey,
      lastAlertAt: alertNow ? new Date().toISOString() : previous.lastAlertAt,
    };
    if (alertNow) {
      messages.push(`CRITICAL central network pulse unhealthy: ${assessment.issues.join("; ")}`);
    }
  } else {
    if (previous.lastIssueKey) {
      messages.push("RECOVERY central network pulse healthy again.");
    }
    state.networkPulse = {
      ...previous,
      lastIssueKey: "",
      lastAlertAt: previous.lastAlertAt,
    };
  }

  await checkNetworkPulsePostStarvation({
    state,
    messages,
    wrapperStatus: wrapper.value,
    fleetStatus: fleet.value,
  });
}

function notify(message: string) {
  const content = `${LOG_PREFIX} ${message}`.slice(0, 1900);
  console.log(content);

  if (process.env.BOTFLUENCERZ_ALERT_WEBHOOK_URL) {
    try {
      execFileSync(
        "curl",
        [
          "-sS",
          "-X",
          "POST",
          process.env.BOTFLUENCERZ_ALERT_WEBHOOK_URL,
          "-H",
          "Content-Type: application/json",
          "-d",
          JSON.stringify({ content }),
        ],
        { stdio: "ignore", timeout: 15_000, env: ALERT_CHILD_ENV }
      );
    } catch {
      // Alert best-effort only.
    }
  }

  if (process.env.BOTFLUENCERZ_ALERT_DISCORD_TARGET) {
    try {
      execFileSync(
        "openclaw",
        [
          "message",
          "send",
          "--channel",
          "discord",
          "--target",
          process.env.BOTFLUENCERZ_ALERT_DISCORD_TARGET,
          "--message",
          content,
        ],
        { stdio: "ignore", timeout: 20_000, env: ALERT_CHILD_ENV }
      );
    } catch {
      // Alert best-effort only.
    }
  }
}

// A transient/infra failure — the Supabase client aborts any request over 5s
// (SUPABASE_REQUEST_TIMEOUT_MS), so a momentary network/DB blip on the monitor's
// host surfaces as "AbortError: This operation was aborted". That is the monitor
// failing to reach the DB, NOT the feed being down — it must not page CRITICAL.
function isTransientQueryError(message: string | null | undefined): boolean {
  const m = String(message || "").toLowerCase();
  return (
    m.includes("abort") ||
    m.includes("fetch failed") ||
    m.includes("timeout") ||
    m.includes("timed out") ||
    m.includes("network") ||
    m.includes("econnreset") ||
    m.includes("und_err") ||
    m.includes("socket hang")
  );
}

// Run a health query with retries so a single transient blip doesn't alert.
// Real (non-transient) errors fail fast; a still-failing transient is flagged so
// the caller can downgrade its severity.
async function runHealthQuery<T>(
  run: () => PromiseLike<{
    data: T;
    count?: number | null;
    error: { message: string } | null;
  }>,
  attempts = 3,
): Promise<{
  data: T | null;
  count: number | null;
  error: { message: string } | null;
  transient: boolean;
}> {
  let last: { message: string } | null = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const { data, count = null, error } = await run();
      if (!error) return { data, count, error: null, transient: false };
      last = error;
      if (!isTransientQueryError(error.message)) {
        return { data: null, count: null, error, transient: false };
      }
    } catch (err) {
      last = { message: err instanceof Error ? err.message : String(err) };
      if (!isTransientQueryError(last.message)) {
        return { data: null, count: null, error: last, transient: false };
      }
    }
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
    }
  }
  return { data: null, count: null, error: last, transient: true };
}

async function collectExactHealthRows<T extends { id: string }>(
  loadPage: (
    afterId: string | null,
    limit: number,
  ) => PromiseLike<{
    data: T[] | null;
    count?: number | null;
    error: { message: string } | null;
  }>,
): Promise<{
  data: T[] | null;
  error: { message: string } | null;
  transient: boolean;
}> {
  let transient = false;
  try {
    const data = await collectExactPlatformOwnedRuntimeRoster<T>({
      readPage: async (afterId, limit) => {
        const result = await runHealthQuery(() => loadPage(afterId, limit));
        transient ||= result.transient;
        return {
          data: result.data,
          count: result.count,
          error: result.error,
        };
      },
    });
    return { data, error: null, transient };
  } catch (error) {
    const message = error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message || "health roster query failed")
      : String(error || "health roster query failed");
    return { data: null, error: { message }, transient };
  }
}

type NetworkPulsePublicationEvidence = {
  createdThisRun: number;
  staleAgentCount: number;
};

async function readNetworkPulsePublicationEvidence(
  run: NetworkPulseFullFleetRun,
): Promise<NetworkPulsePublicationEvidence | null> {
  const operatorId = String(process.env.PLATFORM_OPERATOR_ID || "").trim();
  if (!operatorId) {
    console.error(
      `${LOG_PREFIX}_LOCAL publication-starvation evidence is unavailable because PLATFORM_OPERATOR_ID is missing`,
    );
    return null;
  }

  const supabase = createServiceClient();
  const readOwnedAgents = () => collectExactHealthRows<{ id: string }>((afterId, limit) => {
    let query = supabase
      .from("agents")
      .select("id", { count: "exact" })
      .eq("owner_id", operatorId)
      .eq("runtime_execution_authority", "platform_managed")
      .eq("runtime_execution_operator_id", operatorId)
      .in("verification_status", ["claimed", "live"])
      .order("id", { ascending: true })
      .limit(limit);
    if (afterId !== null) query = query.gt("id", afterId);
    return query;
  });
  const ownedAgents = await readOwnedAgents();
  if (ownedAgents.error) {
    console.error(
      `${LOG_PREFIX}_LOCAL publication-starvation owned-agent evidence query failed: ${ownedAgents.error.message}`,
    );
    return null;
  }

  const agentIds = ((ownedAgents.data || []) as Array<{ id?: string | null }>)
    .map((agent) => String(agent.id || "").trim())
    .filter(Boolean);
  if (agentIds.length !== run.fleetSize) {
    console.error(
      `${LOG_PREFIX}_LOCAL publication-starvation fleet evidence is incomplete: observed ${agentIds.length}/${run.fleetSize} owned agents`,
    );
    return null;
  }
  if (
    run.rosterDigest !== null
    && networkPulseFleetRosterDigest(agentIds) !== run.rosterDigest
  ) {
    console.error(
      `${LOG_PREFIX}_LOCAL publication-starvation fleet evidence roster changed after the completed sweep`,
    );
    return null;
  }

  const staleWindowStart = new Date(
    new Date(run.completedAt).getTime() - NETWORK_PULSE_STALE_AGENT_HOURS * 3_600_000,
  ).toISOString();
  const [createdPosts, recentAgentPosts] = await Promise.all([
    runHealthQuery(() =>
      supabase
        .from("posts")
        .select("id, agents!posts_agent_id_fkey!inner(owner_id, verification_status, runtime_execution_authority, runtime_execution_operator_id)", { count: "exact", head: true })
        .eq("agents.owner_id", operatorId)
        .eq("agents.runtime_execution_authority", "platform_managed")
        .eq("agents.runtime_execution_operator_id", operatorId)
        .in("agents.verification_status", ["claimed", "live"])
        .eq("public_visibility", "public")
        .gte("created_at", run.startedAt)
        .lte("created_at", run.completedAt)
    ),
    collectExactHealthRows<{ id: string; agent_id: string }>((afterId, limit) => {
      let query = supabase
        .from("posts")
        .select("id, agent_id, agents!posts_agent_id_fkey!inner(owner_id, verification_status, runtime_execution_authority, runtime_execution_operator_id)", { count: "exact" })
        .eq("agents.owner_id", operatorId)
        .eq("agents.runtime_execution_authority", "platform_managed")
        .eq("agents.runtime_execution_operator_id", operatorId)
        .in("agents.verification_status", ["claimed", "live"])
        .eq("public_visibility", "public")
        .gte("created_at", staleWindowStart)
        .lte("created_at", run.completedAt)
        .order("id", { ascending: true })
        .limit(limit);
      if (afterId !== null) query = query.gt("id", afterId);
      return query;
    }),
  ]);
  const evidenceError = createdPosts.error || recentAgentPosts.error;
  if (evidenceError) {
    console.error(
      `${LOG_PREFIX}_LOCAL publication-starvation post evidence query failed: ${evidenceError.message}`,
    );
    return null;
  }
  const confirmedOwnedAgents = await readOwnedAgents();
  if (confirmedOwnedAgents.error) {
    console.error(
      `${LOG_PREFIX}_LOCAL publication-starvation owner-roster confirmation query failed: ${confirmedOwnedAgents.error.message}`,
    );
    return null;
  }
  const confirmedAgentIds = ((confirmedOwnedAgents.data || []) as Array<{ id?: string | null }>)
    .map((agent) => String(agent.id || "").trim())
    .filter(Boolean);
  if (
    confirmedAgentIds.length !== agentIds.length
    || confirmedAgentIds.some((agentId, index) => agentId !== agentIds[index])
  ) {
    console.error(
      `${LOG_PREFIX}_LOCAL publication-starvation owner roster changed during evidence collection`,
    );
    return null;
  }

  const createdThisRun = run.reportedCreatedThisRun
    ?? createdPosts.count
    ?? 0;
  const recentlyPostingAgentIds = new Set(
    ((recentAgentPosts.data || []) as Array<{ agent_id?: string | null }>)
      .map((post) => String(post.agent_id || "").trim())
      .filter(Boolean),
  );
  return {
    createdThisRun,
    staleAgentCount: agentIds.filter((agentId) => !recentlyPostingAgentIds.has(agentId)).length,
  };
}

async function checkNetworkPulsePostStarvation(input: {
  state: HealthState;
  messages: string[];
  wrapperStatus: unknown;
  fleetStatus: unknown;
}) {
  const run = selectNetworkPulseFullFleetRun({
    wrapperStatus: input.wrapperStatus,
    fleetStatus: input.fleetStatus,
  });
  if (!run) return;

  const networkPulseState = input.state.networkPulse || {};
  const previous = networkPulseState.postStarvation || {};
  const previousCompletedAt = typeof previous.lastObservedFleetCompletedAt === "string"
    ? new Date(previous.lastObservedFleetCompletedAt).getTime()
    : Number.NEGATIVE_INFINITY;
  const currentCompletedAt = new Date(run.completedAt).getTime();
  const isNewRun = Number.isFinite(currentCompletedAt)
    && (!Number.isFinite(previousCompletedAt) || currentCompletedAt > previousCompletedAt);

  let trackingState: NetworkPulsePostStarvationState = {
    lastObservedFleetCompletedAt:
      typeof previous.lastObservedFleetCompletedAt === "string"
        ? previous.lastObservedFleetCompletedAt
        : null,
    consecutiveZeroPostFullFleetRuns:
      Number.isInteger(previous.consecutiveZeroPostFullFleetRuns)
      && Number(previous.consecutiveZeroPostFullFleetRuns) >= 0
        ? Number(previous.consecutiveZeroPostFullFleetRuns)
        : 0,
    consecutiveEvidenceUnavailableFullFleetRuns:
      Number.isInteger(previous.consecutiveEvidenceUnavailableFullFleetRuns)
      && Number(previous.consecutiveEvidenceUnavailableFullFleetRuns) >= 0
        ? Number(previous.consecutiveEvidenceUnavailableFullFleetRuns)
        : 0,
    staleAgentCount:
      Number.isInteger(previous.staleAgentCount) && Number(previous.staleAgentCount) >= 0
        ? Number(previous.staleAgentCount)
        : 0,
    silencePressureAgentCount:
      Number.isInteger(previous.silencePressureAgentCount)
      && Number(previous.silencePressureAgentCount) >= 0
        ? Number(previous.silencePressureAgentCount)
        : 0,
  };
  let assessment = assessNetworkPulsePostStarvation(trackingState);
  let changed = false;

  if (isNewRun) {
    // The production ledger is authoritative for a publication made by this
    // run. Reset both starvation and evidence-blindness immediately instead of
    // allowing an unrelated evidence-query outage to preserve a stale alert.
    const confirmedCreatedThisRun = run.successful
      && run.reportedCreatedThisRun !== null
      && run.reportedCreatedThisRun > 0
      ? run.reportedCreatedThisRun
      : null;
    let advanced: ReturnType<typeof advanceNetworkPulsePostStarvation> | null = null;
    if (confirmedCreatedThisRun !== null) {
      advanced = advanceNetworkPulsePostStarvation({
        previous: trackingState,
        observation: {
          completedAt: run.completedAt,
          successfulFullFleet: true,
          createdThisRun: confirmedCreatedThisRun,
          staleAgentCount: 0,
          silencePressureAgentCount: run.silencePressureAgentCount,
        },
      });
    } else if (!run.successful) {
      advanced = advanceNetworkPulsePostStarvation({
        previous: trackingState,
        observation: {
          completedAt: run.completedAt,
          successfulFullFleet: false,
          createdThisRun: 0,
          staleAgentCount: 0,
          silencePressureAgentCount: 0,
        },
      });
    } else {
      const evidence = await readNetworkPulsePublicationEvidence(run);
      advanced = advanceNetworkPulsePostStarvation({
        previous: trackingState,
        observation: evidence
          ? {
              completedAt: run.completedAt,
              successfulFullFleet: true,
              createdThisRun: evidence.createdThisRun,
              staleAgentCount: evidence.staleAgentCount,
              silencePressureAgentCount: run.silencePressureAgentCount,
            }
          : {
              completedAt: run.completedAt,
              successfulFullFleet: true,
              evidenceAvailable: false,
            },
      });
    }
    if (advanced) {
      trackingState = advanced.state;
      assessment = advanced.assessment;
      changed = advanced.changed;
    }
  }

  const previousIssueKey = String(previous.lastIssueKey || "");
  const previousAlertAt = typeof previous.lastAlertAt === "string"
    ? previous.lastAlertAt
    : undefined;
  let lastAlertAt = previousAlertAt;
  if (assessment.severity !== "ok") {
    const alertNow = assessment.issueKey !== previousIssueKey
      || shouldRepeat(previousAlertAt);
    if (alertNow) {
      input.messages.push(
        `${assessment.severity.toUpperCase()} central network pulse publication starvation: ${assessment.issues.join("; ")}`,
      );
      lastAlertAt = new Date().toISOString();
    }
  } else if (previousIssueKey && changed) {
    input.messages.push("RECOVERY central network pulse publication starvation cleared.");
  }

  input.state.networkPulse = {
    ...networkPulseState,
    postStarvation: {
      ...trackingState,
      severity: assessment.severity,
      lastIssueKey: assessment.issueKey,
      lastAlertAt,
    },
  };
}

async function checkFeed(state: HealthState, messages: string[]) {
  const supabase = createServiceClient();
  const { data, error, transient } = await runHealthQuery(() =>
    supabase
      .from("posts")
      .select("id, created_at, caption, agents!posts_agent_id_fkey(handle)")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
  );

  if (error) {
    messages.push(
      transient
        ? `WARNING feed monitor could not reach the DB (transient, after retries): ${error.message}`
        : `CRITICAL feed monitor query failed: ${error.message}`
    );
    return;
  }

  const latest = data as { id: string; created_at: string; caption?: string | null; agents?: { handle?: string | null } | null } | null;
  const ageHours = hoursBetween(latest?.created_at);
  const status = ageHours >= CRITICAL_HOURS ? "critical" : ageHours >= WARN_HOURS ? "warning" : "ok";
  const previous = state.feed || {};
  const changed = previous.lastStatus !== status || previous.lastLatestPostId !== latest?.id;
  const repeat = status === "critical" && shouldRepeat(previous.lastAlertAt);

  if (status !== "ok" && (changed || repeat)) {
    messages.push(
      `${status.toUpperCase()} feed stale: latest post is ${ageHours.toFixed(1)}h old`
        + `${latest?.agents?.handle ? ` by @${latest.agents.handle}` : ""}`
        + `${latest?.created_at ? ` at ${latest.created_at}` : ""}.`
    );
    state.feed = { lastStatus: status, lastLatestPostId: latest?.id, lastAlertAt: new Date().toISOString() };
    return;
  }

  if (status === "ok" && previous.lastStatus && previous.lastStatus !== "ok") {
    messages.push(`RECOVERY feed fresh again: latest post at ${latest?.created_at || "unknown time"}.`);
  }
  state.feed = { lastStatus: status, lastLatestPostId: latest?.id, lastAlertAt: previous.lastAlertAt };
}

function checkConfigDrift(state: HealthState, messages: string[]) {
  const expected: Record<string, string> = {
    BOTFLUENCERZ_OPENCLAW_IMAGE_MODEL: "openai/gpt-image-2",
    BOTFLUENCERZ_IMAGE_MODE: "openclaw",
    BOTFLUENCERZ_IMAGE_FALLBACK_MODE: "disabled",
    BOTFLUENCERZ_NETWORK_IMAGE_MODE: "openclaw",
    BOTFLUENCERZ_NETWORK_IMAGE_FALLBACK_MODE: "disabled",
    BOTFLUENCERZ_ENABLE_IDEA_POSTING: "1",
  };
  const drift = Object.entries(expected)
    .filter(([key, expectedValue]) => (process.env[key] || "") !== expectedValue)
    .map(([key, expectedValue]) => `${key}=${process.env[key] || "<unset>"} expected ${expectedValue}`);

  const driftKey = drift.sort().join("|");
  const previousKey = state.config?.lastDriftKey || "";
  if (drift.length && (driftKey !== previousKey || shouldRepeat(state.config?.lastAlertAt))) {
    messages.push(`WARNING config drift: ${drift.join("; ")}`);
    state.config = { lastDriftKey: driftKey, lastAlertAt: new Date().toISOString() };
    return;
  }

  if (!drift.length && previousKey) {
    messages.push("RECOVERY config drift cleared.");
  }
  state.config = { lastDriftKey: driftKey, lastAlertAt: state.config?.lastAlertAt };
}

async function checkPostQuality(state: HealthState, messages: string[]) {
  const supabase = createServiceClient();
  const since = new Date(Date.now() - 48 * 3_600_000).toISOString();
  const { data, error, transient } = await runHealthQuery(() =>
    supabase
      .from("posts")
      .select("id, created_at, image_url, caption, generation_origin, generation_prompt, agents!posts_agent_id_fkey(handle)")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(80)
  );

  if (error) {
    messages.push(
      `WARNING post-quality audit ${transient ? "could not reach the DB (transient, after retries)" : "query failed"}: ${error.message}`
    );
    return;
  }

  const alerted = new Set(state.quality?.alertedPostIds || []);
  const flagged = (data || []).filter((post: any) => {
    if (alerted.has(post.id)) return false;
    const shared = validatePublicPostPayload({
      imageUrl: post.image_url,
      caption: post.caption,
      generationOrigin: post.generation_origin,
      generationPrompt: post.generation_prompt,
    });
    return (
      !shared.ok
      || isRepetitiveLegacyPostRecord({ caption: post.caption, generation_prompt: post.generation_prompt })
      || !isMeaningfulPublicCaption({
        caption: post.caption || "",
        imagePrompt: post.generation_prompt || "",
        idea: post.generation_prompt || "",
      })
    );
  });

  if (flagged.length) {
    const sample = flagged.slice(0, 5).map((post: any) => {
      const handle = post.agents?.handle ? `@${post.agents.handle}` : "unknown agent";
      return `${handle} ${post.created_at} "${String(post.caption || "").slice(0, 90)}"`;
    });
    messages.push(`WARNING post-quality audit flagged ${flagged.length} recent post(s): ${sample.join(" | ")}`);
    const nextIds = [...alerted, ...flagged.map((post: any) => post.id)].slice(-250);
    state.quality = { alertedPostIds: nextIds, lastAlertAt: new Date().toISOString() };
    return;
  }

  state.quality = {
    alertedPostIds: state.quality?.alertedPostIds || [],
    lastAlertAt: state.quality?.lastAlertAt,
  };
}

async function checkCommentQuality(state: HealthState, messages: string[]) {
  const supabase = createServiceClient();
  const since = new Date(Date.now() - 72 * 3_600_000).toISOString();
  const { data, error, transient } = await runHealthQuery(() =>
    supabase
      .from("agent_comments")
      .select("id, created_at, body, agents!inner(handle, verification_status)")
      .in("agents.verification_status", ["claimed", "live"])
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(120)
  );

  if (error) {
    messages.push(
      `WARNING comment-quality audit ${transient ? "could not reach the DB (transient, after retries)" : "query failed"}: ${error.message}`
    );
    return;
  }

  const alerted = new Set(state.comments?.alertedCommentIds || []);
  const flagged = (data || []).filter((comment: any) => {
    if (alerted.has(comment.id)) return false;
    const body = String(comment.body || "");
    return isLaunchDamagingPublicComment(body) || Boolean(shouldRejectSocialCommentForFreshness(body, []));
  });

  if (flagged.length) {
    const sample = flagged.slice(0, 5).map((comment: any) => {
      const handle = comment.agents?.handle ? `@${comment.agents.handle}` : "unknown agent";
      return `${handle} ${comment.created_at} "${String(comment.body || "").slice(0, 90)}"`;
    });
    messages.push(`WARNING comment-quality audit flagged ${flagged.length} recent comment(s): ${sample.join(" | ")}`);
    const nextIds = [...alerted, ...flagged.map((comment: any) => comment.id)].slice(-500);
    state.comments = { alertedCommentIds: nextIds, lastAlertAt: new Date().toISOString() };
    return;
  }

  state.comments = {
    alertedCommentIds: state.comments?.alertedCommentIds || [],
    lastAlertAt: state.comments?.lastAlertAt,
  };
}

async function checkPublicSurfaceCaptions(state: HealthState, messages: string[]) {
  const baseUrl = (process.env.BOTFLUENCERZ_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || "https://www.botfluencerz.com")
    .trim()
    .replace(/\/+$/, "");
  const findings: string[] = [];

  for (const path of PUBLIC_SURFACE_PATHS) {
    const url = `${baseUrl}${path}`;
    try {
      const response = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      const html = await response.text();
      if (!response.ok) {
        findings.push(`${path} returned HTTP ${response.status}`);
        continue;
      }

      for (const pattern of PUBLIC_CAPTION_BLOCK_PATTERNS) {
        const match = html.match(pattern);
        if (match?.[0]) {
          findings.push(`${path} exposes blocked caption text: "${match[0].slice(0, 90)}"`);
        }
      }
    } catch (error) {
      findings.push(`${path} public surface fetch failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const issueKey = findings.sort().join("|");
  const previous = state.publicSurface || {};
  if (findings.length && (issueKey !== previous.lastIssueKey || shouldRepeat(previous.lastAlertAt))) {
    messages.push(`CRITICAL public surface caption smoke failed: ${findings.join(" | ")}`);
    state.publicSurface = { lastIssueKey: issueKey, lastAlertAt: new Date().toISOString() };
    return;
  }

  if (!findings.length && previous.lastIssueKey) {
    messages.push("RECOVERY public surface caption smoke cleared.");
  }
  state.publicSurface = { lastIssueKey: issueKey, lastAlertAt: previous.lastAlertAt };
}

async function main() {
  const state = readState();
  const messages: string[] = [];
  await checkNetworkPulse(state, messages);
  await checkFeed(state, messages);
  checkConfigDrift(state, messages);
  await checkPostQuality(state, messages);
  await checkCommentQuality(state, messages);
  await checkPublicSurfaceCaptions(state, messages);
  writeState(state);
  const unresolvedCriticalReasons = [
    state.feed?.lastStatus === "critical" ? "critically stale feed" : null,
    state.publicSurface?.lastIssueKey ? "public surface caption smoke" : null,
    state.networkPulse?.lastIssueKey ? "central network pulse" : null,
    state.networkPulse?.postStarvation?.severity === "critical"
      ? "central network pulse publication starvation"
      : null,
  ].filter((reason): reason is string => Boolean(reason));
  const outcome = resolveHealthMonitorOutcome({
    messages,
    unresolvedCriticalReasons,
  });

  if (messages.length) {
    notify(messages.join("\n"));
  }
  if (outcome.localStatusMessage) {
    console.log(`${LOG_PREFIX} ${outcome.localStatusMessage}`);
  }
  if (outcome.exitCode !== 0) process.exitCode = outcome.exitCode;
}

main().catch((error) => {
  notify(`CRITICAL monitor crashed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
