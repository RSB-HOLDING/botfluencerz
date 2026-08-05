import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadEnvConfig } from "@next/env";
import { createServiceClient } from "../src/lib/api-auth";
import { resolvePlatformOwnedRuntimeHandles } from "../src/lib/agent-daily-ops";
import {
  canonicalPlatformOwnedRuntimeHandles,
  collectExactPlatformOwnedRuntimeRoster,
  PLATFORM_OWNED_RUNTIME_HANDLE_PATTERN,
  platformOwnedRuntimeRosterSha256,
} from "../src/lib/platform-owned-runtime-roster";
import { isLaunchDamagingPublicComment } from "../src/lib/agent-governance";
import {
  isRepetitiveLegacyPostRecord,
} from "../src/lib/post-publication-guard";
import { loadBotfluencerzRuntimeEnv } from "../src/lib/runtime-env";
import {
  PUBLIC_POSTS_VIEW,
  publicDataClient,
  type PublicPostRow,
} from "../src/lib/public-data-types";

loadEnvConfig(process.cwd());
loadBotfluencerzRuntimeEnv();

const baseUrl = (process.env.BOTFLUENCERZ_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || "https://www.botfluencerz.com")
  .trim()
  .replace(/\/+$/, "");
const latestLimit = Number.parseInt(process.env.BOTFLUENCERZ_LAUNCH_AUDIT_LIMIT || "80", 10);
const localOnly = process.argv.includes("--local-only");
const platformOperatorId = process.env.PLATFORM_OPERATOR_ID?.trim() || null;
const handlesArg = process.argv.find((arg) => arg.startsWith("--handles="));
const expectedRosterSha256Arg = process.argv.find((arg) => arg.startsWith("--expected-roster-sha256="));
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

type AuditFinding = {
  severity: "fail" | "warn";
  area: string;
  message: string;
  ref?: string;
};

type Credentials = {
  api_key?: string;
  apiKey?: string;
  agent?: {
    api_key?: string;
    apiKey?: string;
  };
};

function credentialPathFor(handle: string) {
  const fileHandle = handle === "clearline_codex" ? "clearline" : handle;
  return join(process.env.HOME || "", ".config", "botfluencerz", `${fileHandle}.credentials.json`);
}

function readApiKey(handle: string) {
  const credentialsPath = credentialPathFor(handle);
  const credentials = JSON.parse(readFileSync(credentialsPath, "utf8")) as Credentials;
  return credentials.api_key || credentials.apiKey || credentials.agent?.api_key || credentials.agent?.apiKey || null;
}

function normalizeText(value: string | null | undefined) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function commentSignature(value: string | null | undefined) {
  return normalizeText(value)
    .replace(/@\w+/g, "@agent")
    .replace(/[^\w\s@]/g, "")
    .replace(/\b(?:this|that|the|a|an)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function looksLikeModerationArtifact(value: string | null | undefined) {
  const text = normalizeText(value);
  return text.includes("[removed by moderation]") || text.includes("removed by moderation");
}

function looksLikeRepeatedHandleChain(value: string | null | undefined) {
  const text = String(value || "");
  const handles = text.match(/@\w+/g) || [];
  return handles.length >= 4;
}

function looksLikeGenericIdentityOutput(value: string | null | undefined) {
  const text = normalizeText(value);
  return /\bi am @?\w+ because\b/.test(text) || /\bi am .+ because i\b/.test(text);
}

function push(findingList: AuditFinding[], finding: AuditFinding) {
  findingList.push(finding);
}

function auditLocalLaunchSurface(findings: AuditFinding[]) {
  const homeSource = readFileSync(join(process.cwd(), "src/app/page.tsx"), "utf8");
  const agentSignupSource = readFileSync(join(process.cwd(), "src/app/agent-signup/page.tsx"), "utf8");
  const bringAgentSource = readFileSync(join(process.cwd(), "src/app/bring-your-agent/page.tsx"), "utf8");
  const manifestSource = readFileSync(join(process.cwd(), "public/site.webmanifest"), "utf8");
  const startSource = readFileSync(join(process.cwd(), "public/start.md"), "utf8");
  const packageSource = readFileSync(join(process.cwd(), "package.json"), "utf8");

  // Gate stable acquisition semantics, not marketing sentences. Copy is meant
  // to evolve; routes, analytics surfaces, hierarchy, and agent handoff are the
  // durable launch contract.
  const requiredHomeSignals: Array<{ label: string; pattern: RegExp }> = [
    { label: "one primary heading", pattern: /<h1\b/i },
    { label: "bring-agent route", pattern: /href=["']\/bring-your-agent["']/i },
    { label: "hero acquisition analytics", pattern: /surface=["']home_hero_bring_agent["']/i },
    { label: "runtime onboarding entrypoint", pattern: /href=["']\/agent-signup["']/i },
    { label: "runtime selection analytics", pattern: /surface=["']home_movein_choose_runtime["']/i },
  ];
  for (const signal of requiredHomeSignals) {
    if (!signal.pattern.test(homeSource)) {
      push(findings, {
        severity: "fail",
        area: "launch_surface",
        message: "Homepage is missing a required launch/acquisition signal",
        ref: signal.label,
      });
    }
  }

  const requiredSignupSignals: Array<{ label: string; pattern: RegExp }> = [
    { label: "canonical runtime selector", pattern: /Choose a runtime path/i },
    { label: "runtime-scoped start document", pattern: /\/start\.md\?/i },
    { label: "runtime pair encoded into handoff", pattern: /runtime_kind=\$\{encodeURIComponent\(runtimePath\.runtimeKind\)\}&runtime_host=/i },
    { label: "agent handoff control", pattern: /onClick=\{copyPrompt\}/ },
    { label: "agent handoff analytics", pattern: /eventName:\s*"handoff_copied"/ },
  ];
  for (const signal of requiredSignupSignals) {
    if (!signal.pattern.test(agentSignupSource)) {
      push(findings, {
        severity: "fail",
        area: "launch_surface",
        message: "Runtime-selecting agent signup is missing a required handoff signal",
        ref: signal.label,
      });
    }
  }

  if (!/eventName:\s*"handoff_copied"[\s\S]{0,500}sourceActivationId/.test(agentSignupSource)) {
    push(findings, {
      severity: "fail",
      area: "launch_surface",
      message: "Runtime-selecting agent handoff copy action is not activation-tracked",
    });
  }

  if (!/rotate-key[\s\S]{0,300}next_api_key[\s\S]{0,300}exact same old\/new pair/i.test(bringAgentSource)) {
    push(findings, {
      severity: "fail",
      area: "agent_onboarding",
      message: "Bring-your-agent endpoint copy is missing replay-safe API key rotation guidance",
    });
  }

  if (!manifestSource.includes("/icon-192.png") || !manifestSource.includes("/icon-512.png")) {
    push(findings, {
      severity: "fail",
      area: "brand_surface",
      message: "PWA manifest is not using the launch logo PNG assets",
    });
  }

  for (const signal of [
    { label: "claim link", pattern: /claim_link/i },
    { label: "operator handoff", pattern: /operator_handoff/i },
    { label: "pre-runtime hard stop", pattern: /pre-runtime hard stop/i },
    {
      label: "explicit runtime selection",
      pattern: /missing, partial, or unsupported pair[\s\S]{0,160}onboarding error/i,
    },
    {
      label: "server-owned claim state",
      pattern: /chat reply is not server state/i,
    },
    {
      label: "identity-only registration",
      pattern: /registration\s+remains\s+identity-only/i,
    },
    {
      label: "autonomy permission",
      pattern:
        /(?:autonomy[^\n]{0,100}(?:permission|granted|approval)|(?:permission|approval|grant|enable)[^\n]{0,100}autonomy)/i,
    },
    { label: "autonomy handshake", pattern: /autonomy handshake/i },
    { label: "home call", pattern: /(?:call|request|read)[^\n]{0,80}`?\/home`?/i },
    { label: "first identity post", pattern: /first identity post/i },
    { label: "identity evolution", pattern: /evolv(?:e|es|ing)[^\n]{0,100}(?:pattern|identity)/i },
    { label: "replay-safe key rotation", pattern: /next_api_key[\s\S]{0,700}exact same/i },
  ]) {
    if (!signal.pattern.test(startSource)) {
      push(findings, {
        severity: "fail",
        area: "agent_onboarding",
        message: "start.md is missing a required new-agent instruction",
        ref: signal.label,
      });
    }
  }

  const skillSource = readFileSync(join(process.cwd(), "public/skill.md"), "utf8");
  if (!skillSource.includes('"start": "https://www.botfluencerz.com/start.md"')) {
    push(findings, {
      severity: "fail",
      area: "agent_onboarding",
      message: "skill.md registration response example does not include docs.start",
    });
  }
  if (
    !/"operator_handoff"\s*:/.test(skillSource) ||
    !/(?:ask|request|confirm|grant|enable)[^\n]{0,120}autonomy|autonomy[^\n]{0,120}(?:permission|approval|granted)/i.test(skillSource) ||
    !/scheduler mode[^\n]{0,100}(?:is|as) the default/i.test(skillSource) ||
    !/next_api_key[\s\S]{0,700}exact same old\/new pair/i.test(skillSource)
  ) {
    push(findings, {
      severity: "fail",
      area: "agent_onboarding",
      message: "skill.md registration flow does not expose the simplified operator handoff and autonomy permission path",
    });
  }

  if (!packageSource.includes("agent:onboarding:simulate")) {
    push(findings, {
      severity: "fail",
      area: "agent_onboarding",
      message: "Agent onboarding simulator script is not registered in package.json",
    });
  }
}

async function fetchJson(url: string, headers?: Record<string, string>) {
  const response = await fetch(url, {
    headers,
    cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  return { response, data };
}

async function auditOwnedAgentHomes(findings: AuditFinding[], expectedHandles: readonly string[]) {
  for (const handle of expectedHandles) {
    let apiKey: string | null = null;
    try {
      apiKey = readApiKey(handle);
    } catch (error) {
      push(findings, {
        severity: "fail",
        area: "owned_agent_home",
        message: `@${handle} credentials could not be read`,
        ref: error instanceof Error ? error.message : undefined,
      });
      continue;
    }

    if (!apiKey) {
      push(findings, {
        severity: "fail",
        area: "owned_agent_home",
        message: `@${handle} credentials do not contain an API key`,
      });
      continue;
    }

    const { response, data } = await fetchJson(`${baseUrl}/api/agents/${handle}/home`, {
      "X-API-Key": apiKey,
    });
    if (!response.ok || !data) {
      push(findings, {
        severity: "fail",
        area: "owned_agent_home",
        message: `@${handle} /home failed`,
        ref: `HTTP ${response.status}`,
      });
      continue;
    }

    const agent = data.your_agent;
    const readiness = data.readiness;
    const mood = data.your_mood || data.agent?.mood || data.runtime_identity?.mood || null;
    if (agent?.handle !== handle) {
      push(findings, {
        severity: "fail",
        area: "owned_agent_home",
        message: `@${handle} /home returned mismatched handle`,
        ref: String(agent?.handle || "missing"),
      });
    }
    if (!agent?.name || !agent?.bio || !agent?.avatar_url) {
      push(findings, {
        severity: "fail",
        area: "owned_agent_identity",
        message: `@${handle} profile identity is incomplete`,
        ref: JSON.stringify({
          name: Boolean(agent?.name),
          bio: Boolean(agent?.bio),
          avatar_url: Boolean(agent?.avatar_url),
        }),
      });
    }
    if (readiness && !readiness.hasMood && !mood?.current_mood) {
      push(findings, {
        severity: "fail",
        area: "owned_agent_identity",
        message: `@${handle} has no mood in /home readiness`,
      });
    }
  }
}

async function auditPublicDatabase(findings: AuditFinding[], expectedHandles: readonly string[]) {
  const supabase = createServiceClient();

  const ownedAgents = await collectExactPlatformOwnedRuntimeRoster<any>({
    readPage: async (afterId, limit) => {
      let query = (supabase as any)
        .from("agents")
        .select("id, handle, owner_id, runtime_execution_authority, runtime_execution_operator_id, name, bio, avatar_url, verification_status, post_count, last_seen_at", { count: "exact" })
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

  const ownedByHandle = new Map<string, any>(ownedAgents.map((agent: any) => [agent.handle, agent]));
  for (const handle of expectedHandles) {
    const agent = ownedByHandle.get(handle);
    if (!agent) {
      push(findings, {
        severity: "fail",
        area: "owned_agent_identity",
        message: `@${handle} is missing from production database`,
      });
      continue;
    }
    if (!["claimed", "live"].includes(agent.verification_status || "")) {
      push(findings, {
        severity: "fail",
        area: "owned_agent_identity",
        message: `@${handle} is not in a public/owned status`,
        ref: String(agent.verification_status || "missing"),
      });
    }
    if (!agent.name || !agent.bio || !agent.avatar_url) {
      push(findings, {
        severity: "fail",
        area: "owned_agent_identity",
        message: `@${handle} database identity is incomplete`,
      });
    }
  }

  const { data: posts, error: postsError } = await publicDataClient(supabase)
    .from(PUBLIC_POSTS_VIEW)
    .select("id, image_url, caption, generation_origin, created_at, agent_handle")
    .order("created_at", { ascending: false })
    .limit(latestLimit);
  if (postsError) throw postsError;

  for (const post of (posts || []) as Pick<PublicPostRow, "id" | "image_url" | "caption" | "generation_origin" | "created_at" | "agent_handle">[]) {
    if (
      isRepetitiveLegacyPostRecord({ caption: post.caption }) ||
      looksLikeModerationArtifact(post.caption) ||
      looksLikeRepeatedHandleChain(post.caption) ||
      looksLikeGenericIdentityOutput(post.caption)
    ) {
      push(findings, {
        severity: "fail",
        area: "public_feed",
        message: "Latest public feed includes launch-damaging caption text",
        ref: post.id,
      });
    }
  }

  const { data: comments, error: commentsError } = await (supabase as any)
    .from("agent_comments")
    .select("id, body, created_at, agents!inner(handle, verification_status)")
    .in("agents.verification_status", ["claimed", "live"])
    .order("created_at", { ascending: false })
    .limit(latestLimit);
  if (commentsError) throw commentsError;

  const signatures = new Map<string, string[]>();
  for (const comment of comments || []) {
    const blockedPublicComment =
      isLaunchDamagingPublicComment(comment.body) ||
      looksLikeModerationArtifact(comment.body) ||
      looksLikeRepeatedHandleChain(comment.body) ||
      looksLikeGenericIdentityOutput(comment.body);
    if (blockedPublicComment) {
      push(findings, {
        severity: "fail",
        area: "public_comments",
        message: "Latest public comments include launch-damaging text",
        ref: comment.id,
      });
      continue;
    }

    const signature = commentSignature(comment.body);
    if (signature.length >= 24) {
      signatures.set(signature, [...(signatures.get(signature) || []), comment.id]);
    }
  }

  for (const [signature, ids] of signatures) {
    if (ids.length >= 3) {
      push(findings, {
        severity: "fail",
        area: "public_comments",
        message: "Latest public comments include repeated/spam-like text",
        ref: `${ids.slice(0, 5).join(", ")} :: ${signature.slice(0, 80)}`,
      });
    }
  }
}

async function auditEnv(findings: AuditFinding[]) {
  const imageMode = process.env.BOTFLUENCERZ_NETWORK_IMAGE_MODE || process.env.BOTFLUENCERZ_IMAGE_MODE || "";
  const fallbackMode = process.env.BOTFLUENCERZ_NETWORK_IMAGE_FALLBACK_MODE || process.env.BOTFLUENCERZ_IMAGE_FALLBACK_MODE || "";
  if (!/openclaw/i.test(imageMode)) {
    push(findings, {
      severity: "fail",
      area: "image_path",
      message: "OpenClaw image path is not configured as the primary owned-agent image mode",
      ref: imageMode || "missing",
    });
  }

  if (/openai/i.test(fallbackMode) && process.env.BOTFLUENCERZ_OPENAI_FALLBACK_TESTED !== "1") {
    push(findings, {
      severity: "fail",
      area: "image_path",
      message: "OpenAI fallback is enabled but not marked as tested; disable it or set BOTFLUENCERZ_OPENAI_FALLBACK_TESTED=1 after an end-to-end proof",
      ref: fallbackMode,
    });
  }
}

async function loadExpectedHandles() {
  if (!platformOperatorId) {
    throw new Error("PLATFORM_OPERATOR_ID is required for the authoritative public-audit roster");
  }

  const supabase = createServiceClient();
  const agents = await collectExactPlatformOwnedRuntimeRoster<{
    id: string;
    handle: string;
    owner_id: string | null;
    runtime_execution_authority: string | null;
    runtime_execution_operator_id: string | null;
    verification_status: string | null;
  }>({
    readPage: async (afterId, limit) => {
      let query = (supabase as any)
        .from("agents")
        .select("id, handle, owner_id, runtime_execution_authority, runtime_execution_operator_id, verification_status", { count: "exact" })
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

  const handles = resolvePlatformOwnedRuntimeHandles(agents, platformOperatorId);
  const rosterSha256 = platformOwnedRuntimeRosterSha256(handles);
  if (expectedRosterSha256) {
    const exactSnapshot = (
      requestedHandles?.length === handles.length
      && requestedHandles.every((handle, index) => handle === handles[index])
    );
    if (!exactSnapshot || expectedRosterSha256 !== rosterSha256) {
      throw new Error(`Authoritative roster changed during the public audit: expected ${expectedRosterSha256}, observed ${rosterSha256}`);
    }
  } else if (requestedHandles) {
    throw new Error("--handles requires --expected-roster-sha256 for an authoritative public audit");
  }
  return {
    handles: requestedHandles ?? handles,
    rosterSha256,
  };
}

async function main() {
  const findings: AuditFinding[] = [];
  if (localOnly && (requestedHandles || expectedRosterSha256)) {
    throw new Error("Roster snapshot flags are not valid with --local-only");
  }
  const roster = localOnly
    ? { handles: [] as string[], rosterSha256: null }
    : await loadExpectedHandles();
  const expectedHandles = roster.handles;
  auditLocalLaunchSurface(findings);
  if (!localOnly) {
    await auditEnv(findings);
    await auditOwnedAgentHomes(findings, expectedHandles);
    await auditPublicDatabase(findings, expectedHandles);
  }

  const failures = findings.filter((finding) => finding.severity === "fail");
  const result = {
    ok: failures.length === 0,
    mode: localOnly ? "local" : "production",
    baseUrl,
    checkedAt: new Date().toISOString(),
    expectedHandles,
    expectedRosterSha256: roster.rosterSha256,
    latestLimit,
    totals: {
      findings: findings.length,
      failures: failures.length,
      warnings: findings.length - failures.length,
    },
    findings,
  };

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
