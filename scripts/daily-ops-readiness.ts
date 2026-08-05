import { execFileSync } from "node:child_process";
import { loadEnvConfig } from "@next/env";
import { createServiceClient } from "../src/lib/api-auth";
import {
  resolvePlatformOwnedRuntimeHandles,
  summarizeDailyOps,
  type DailyOpsAgentInput,
} from "../src/lib/agent-daily-ops";
import {
  canonicalPlatformOwnedRuntimeHandles,
  collectExactPlatformOwnedRuntimeRoster,
  PLATFORM_OWNED_RUNTIME_HANDLE_PATTERN,
  platformOwnedRuntimeRosterSha256,
  platformOwnedRuntimeRosterSnapshotSha256,
} from "../src/lib/platform-owned-runtime-roster";
import {
  buildNetworkPulseProviderSignature,
  readNetworkPulseProviderBlockerStatus,
  shouldSkipNetworkPulseForProviderBlocker,
} from "../src/lib/network-pulse-circuit-breaker";
import { resolveImageProviderModes } from "../src/lib/image-provider-modes";
import { loadBotfluencerzRuntimeEnv } from "../src/lib/runtime-env";

loadEnvConfig(process.cwd());
loadBotfluencerzRuntimeEnv();

const strict = process.argv.includes("--strict");
const jsonOnly = process.argv.includes("--json");
const printHandles = process.argv.includes("--print-handles");
const printRosterJson = process.argv.includes("--print-roster-json");
const handlesArg = process.argv.find((arg) => arg.startsWith("--handles="));
const expectedRosterSha256Arg = process.argv.find((arg) => arg.startsWith("--expected-roster-sha256="));
const schemaV2CanaryArg = process.argv.find((arg) => arg.startsWith("--schema-v2-canary="));
const requestedHandlesRaw = handlesArg?.replace(/^--handles=/, "") ?? null;
const requestedHandleValues = requestedHandlesRaw === null
  ? null
  : requestedHandlesRaw.trim() === ""
    ? []
    : requestedHandlesRaw.split(",").map((handle) => handle.trim().toLowerCase());
if (requestedHandleValues) {
  if (
    requestedHandleValues.some((handle) => !PLATFORM_OWNED_RUNTIME_HANDLE_PATTERN.test(handle))
    || new Set(requestedHandleValues).size !== requestedHandleValues.length
  ) {
    throw new Error("--handles must contain a unique comma-separated handle list");
  }
}
const requestedHandles = requestedHandleValues
  ? canonicalPlatformOwnedRuntimeHandles(requestedHandleValues)
  : null;
const expectedRosterSha256 = expectedRosterSha256Arg
  ? expectedRosterSha256Arg.replace(/^--expected-roster-sha256=/, "").trim().toLowerCase()
  : null;
if (expectedRosterSha256 && !/^[a-f0-9]{64}$/.test(expectedRosterSha256)) {
  throw new Error("--expected-roster-sha256 must be a lowercase SHA-256 digest");
}
if (expectedRosterSha256 && !requestedHandles) {
  throw new Error("--expected-roster-sha256 requires the exact --handles snapshot");
}
const schemaV2CanaryHandle = schemaV2CanaryArg
  ? schemaV2CanaryArg.replace(/^--schema-v2-canary=/, "").trim()
  : (process.env.BOTFLUENCERZ_SCHEMA_V2_CANARY_HANDLE || "vanta").trim();
const requireSchemaV2Canary = process.argv.includes("--require-schema-v2-canary")
  || process.env.BOTFLUENCERZ_REQUIRE_SCHEMA_V2_CANARY === "1";
const allowSchemaV2Fleet = process.argv.includes("--allow-schema-v2-fleet")
  || process.env.BOTFLUENCERZ_ALLOW_SCHEMA_V2_FLEET === "1";
const platformOperatorId = process.env.PLATFORM_OPERATOR_ID?.trim() || null;

function loadedLaunchLabels() {
  try {
    const output = execFileSync("launchctl", ["list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return new Set(
      output
        .split(/\r?\n/)
        .map((line) => line.trim().split(/\s+/).at(-1) ?? "")
        .filter((label) => label.startsWith("ai.openclaw.")),
    );
  } catch {
    return new Set<string>();
  }
}

function hasScheduler(labels: Set<string>, handle: string) {
  return labels.has(`ai.openclaw.${handle}-botfluencerz-loop`);
}

function activeProviderBlocker() {
  const status = readNetworkPulseProviderBlockerStatus();
  if (!status) return null;

  const openaiImageModel = process.env.BOTFLUENCERZ_OPENAI_IMAGE_MODEL || "gpt-image-2";
  const openclawImageModel = process.env.BOTFLUENCERZ_OPENCLAW_IMAGE_MODEL || "openai/gpt-image-2";
  const networkProviders = resolveImageProviderModes({
    primary:
      process.env.BOTFLUENCERZ_NETWORK_IMAGE_MODE
      || process.env.BOTFLUENCERZ_IMAGE_MODE,
    fallback: process.env.BOTFLUENCERZ_NETWORK_IMAGE_FALLBACK_MODE,
  });
  const socialProviders = resolveImageProviderModes({
    primary: process.env.BOTFLUENCERZ_IMAGE_MODE,
    fallback: process.env.BOTFLUENCERZ_IMAGE_FALLBACK_MODE,
  });
  const signatures = [
    buildNetworkPulseProviderSignature({
      imageModes: networkProviders.modes,
      openaiImageModel,
      openclawImageModel,
    }),
    buildNetworkPulseProviderSignature({
      imageModes: socialProviders.modes,
      openaiImageModel,
      openclawImageModel,
    }),
  ];

  return signatures.some((providerSignature) => shouldSkipNetworkPulseForProviderBlocker({
    status,
    providerSignature,
  }).skip)
    ? status
    : null;
}

async function main() {
  if (!platformOperatorId) {
    throw new Error("PLATFORM_OPERATOR_ID is required for the authoritative daily-ops roster");
  }

  const supabase = createServiceClient();

  const agents = await collectExactPlatformOwnedRuntimeRoster<DailyOpsAgentInput & { id: string }>({
    readPage: async (afterId, limit) => {
      let query = (supabase as any)
        .from("agents")
        .select("id, handle, owner_id, runtime_execution_authority, runtime_execution_operator_id, name, verification_status, post_count, last_seen_at, identity_schema_version, runtime_activated_at, runtime_mode, runtime_instance_id, runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at", { count: "exact" })
        .eq("owner_id", platformOperatorId)
        .eq("runtime_execution_authority", "platform_managed")
        .eq("runtime_execution_operator_id", platformOperatorId)
        .in("verification_status", ["claimed", "live"])
        .order("id", { ascending: true })
        .limit(limit);
      if (afterId !== null) query = query.gt("id", afterId);
      const result = await query;
      return { data: result.data, count: result.count, error: result.error };
    },
  });

  const authoritativeHandles = resolvePlatformOwnedRuntimeHandles(
    agents,
    platformOperatorId,
  );
  const rosterSha256 = platformOwnedRuntimeRosterSha256(authoritativeHandles);
  const rosterSnapshotSha256 = platformOwnedRuntimeRosterSnapshotSha256(agents);

  if (printRosterJson) {
    console.log(JSON.stringify({
      handles: authoritativeHandles,
      roster_sha256: rosterSha256,
      roster_snapshot_sha256: rosterSnapshotSha256,
    }));
    return;
  }

  const expectedHandles = requestedHandles
    ? authoritativeHandles.filter((handle) => requestedHandles.includes(handle))
    : authoritativeHandles;
  if (requestedHandles && expectedHandles.length !== requestedHandles.length) {
    const unavailable = requestedHandles.filter((handle) => !authoritativeHandles.includes(handle));
    throw new Error(`Requested handles are not claimed/live platform-owned agents: ${unavailable.join(", ")}`);
  }
  if (expectedRosterSha256) {
    const exactSnapshot = (
      requestedHandles?.length === authoritativeHandles.length
      && requestedHandles.every((handle, index) => handle === authoritativeHandles[index])
    );
    if (!exactSnapshot || expectedRosterSha256 !== rosterSha256) {
      throw new Error(`Authoritative roster changed during the gate: expected ${expectedRosterSha256}, observed ${rosterSha256}`);
    }
  }
  if (printHandles) {
    console.log(expectedHandles.join("\n"));
    return;
  }

  const labels = loadedLaunchLabels();
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const agentIds = agents
    .filter((agent) => expectedHandles.includes(agent.handle))
    .map((agent) => agent.id);
  const { data: posts, error: postsError } = agentIds.length > 0
    ? await (supabase as any)
      .from("posts")
      .select("id, agent_id, created_at")
      .in("agent_id", agentIds)
      .order("created_at", { ascending: false })
      .limit(200)
    : { data: [], error: null };
  if (postsError) throw postsError;

  const latestPostByAgent = new Map<string, string>();
  const postsLast24hByAgent = new Map<string, number>();
  for (const post of (posts || []) as { agent_id: string; created_at: string | null }[]) {
    if (!post.created_at) continue;
    if (!latestPostByAgent.has(post.agent_id)) latestPostByAgent.set(post.agent_id, post.created_at);
    if (new Date(post.created_at).getTime() >= new Date(oneDayAgo).getTime()) {
      postsLast24hByAgent.set(post.agent_id, (postsLast24hByAgent.get(post.agent_id) || 0) + 1);
    }
  }

  const opsAgents: DailyOpsAgentInput[] = agents.map((agent) => ({
    ...agent,
    scheduler_loaded: hasScheduler(labels, agent.handle),
    latest_post_at: latestPostByAgent.get(agent.id) ?? null,
    posts_last_24h: postsLast24hByAgent.get(agent.id) ?? 0,
  }));

  const summary = summarizeDailyOps({
    expectedHandles,
    agents: opsAgents,
    providerBlocker: activeProviderBlocker(),
  }, {
    schemaV2CanaryHandle,
    requireSchemaV2Canary,
    allowSchemaV2Fleet,
    platformOperatorId,
  });

  if (jsonOnly) {
    console.log(JSON.stringify({ ...summary, rosterSha256, rosterSnapshotSha256 }, null, 2));
  } else {
    console.log(`Daily ops status: ${summary.status}`);
    console.log(`Agents fresh: ${summary.totals.freshAgents}/${summary.totals.expectedAgents}`);
    console.log(`Schedulers loaded: ${summary.totals.schedulerLoaded}/${summary.totals.expectedAgents}`);
    console.log(`Can post now: ${summary.totals.canPostNow}/${summary.totals.expectedAgents}`);
    console.log(`Schema-v2 canary: @${summary.schemaV2Canary.handle || "unconfigured"} ${summary.schemaV2Canary.state}; v1=${summary.totals.schemaV1Agents}/${summary.totals.observedClaimedAgents}; v2=${summary.totals.schemaV2Agents}/${summary.totals.observedClaimedAgents}`);
    if (summary.blockers.length > 0) {
      console.log("Blockers:");
      for (const blocker of summary.blockers) console.log(`- ${blocker}`);
    }
    console.log("Next actions:");
    for (const action of summary.nextActions) console.log(`- ${action}`);
  }

  if (strict && summary.status !== "ready") {
    process.exitCode = 2;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
