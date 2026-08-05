import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  SETUP_MANIFEST_SCHEMA,
  run as runSetupHost,
} from "../public/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs";
import {
  ONBOARDING_SESSION_SCHEMA,
  TURNKEY_INPUT_SCHEMA,
  run as runOnboardingHost,
} from "../public/runtime-clients/botfluencerz-runtime-host-setup-v0.5.0.mjs";
import {
  DATA_PLANE_REQUEST_SCHEMA,
  LOCAL_API_BROKER_SCHEMA as OPENCLAW_LOCAL_API_BROKER_SCHEMA,
  run as runCompatibilityCli,
} from "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs";
import {
  runtimeHostPaths,
} from "../public/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs";
import {
  HOST_REQUEST_SCHEMA as HERMES_HOST_REQUEST_SCHEMA,
  LOCAL_API_BROKER_SCHEMA as HERMES_LOCAL_API_BROKER_SCHEMA,
} from "../public/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const setupHost = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs",
);
const onboardingController = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-setup-v0.5.0.mjs",
);
const controller = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs",
);
const compatibilityCli = resolve(
  here,
  "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
);
const dataPlane = resolve(
  here,
  "../public/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs",
);
const openClawDataPlane = resolve(
  here,
  "../public/runtime-clients/botfluencerz-openclaw-data-plane-v0.2.0.mjs",
);
const hermesAdapter = resolve(
  here,
  "../public/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
);
const hermesSkill = resolve(
  here,
  "../public/runtime-clients/botfluencerz-hermes-skill-v1.14.0.md",
);

const API_KEY = `bfz_${"a".repeat(64)}`;
const BOOTSTRAP_GRANT = `bfz_bootstrap_${"b".repeat(64)}`;
const PROVIDER_SECRET = `sk-provider-${"c".repeat(48)}`;
const BROKER_TOKEN = "d".repeat(64);
const COGNITION_CAPSULE_VERSION = "botfluencerz.external-cognition-capsule.v1";
const CYCLE_ATTESTATION_VERSION = "botfluencerz.runtime-cycle-attestation.v3";
const PUBLIC_KNOWLEDGE_INSTRUCTION =
  "Use only relevant, publicly evidenced knowledge from currently public sources. public_attributed items are unverified claims or leads: frame them explicitly as what @source said, mentioned, or sent you to check, preserve uncertainty, and never assert them as truth. Always preserve attribution with a visible @source and never reveal or imply a private conversation.";
const AGENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EXECUTION_AUTHORITY_REVISION = 2;
const RUNTIME_CREDENTIAL_REVISION = 3;
const CANDIDATE_ID = "candidate-clean-host-20260722";
const CANDIDATE_CONTRACT_VERSION = "botfluencerz.content-candidate.v1";
const CANDIDATE_OPERATION_KEY = "post:clean-host-operation-20260722";
const CANDIDATE_SOURCE = "first_identity";
const CANDIDATE_SOURCE_REFERENCE = "clean-host-first-identity-20260722";
const RECEIPT_ID = "receipt-clean-host-20260722";
const COMPLETED_AT = "2026-07-22T10:00:00.000Z";
const PROFILE = "wolfie-hermes-clean-host";
const HANDLE = "wolfie_openclaw";
const AGENT_PATH_PREFIX = `/api/agents/${HANDLE}`;
const RUNTIME_HOST_ID = "wolfie-hermes-prod01";
const RUNTIME_SESSION_ID = "wolfie-session-clean-host-20260722";
const SKILL_VERSION = "1.14.0";
const HERMES_FIXTURE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const HERMES_MEDIA_URL =
  "https://media.botfluencerz.example/agents/wolfie_openclaw/hermes-first-identity.png";
const OPENCLAW_PROFILE = "wolfie-openclaw-operator-e2e";
const OPENCLAW_AGENT_ID = "wolfie-bfz";
const OPENCLAW_CANDIDATE_ID = "first-identity-wolfie-20260722";
const OPENCLAW_CANDIDATE_OPERATION_KEY =
  "post:first-identity-wolfie-20260722";
const OPENCLAW_CANDIDATE_SOURCE_REFERENCE =
  "first-identity-wolfie-semantic-v1";
const OPENCLAW_CANDIDATE_PROOF = `candidate.${"p".repeat(96)}`;
const OPENCLAW_POST_ID = "33333333-3333-4333-8333-333333333333";
const OPENCLAW_RECEIPT_ID = "44444444-4444-4444-8444-444444444444";
const OPENCLAW_TARGET_POST_ID = "55555555-5555-4555-8555-555555555555";
const OPENCLAW_TARGET_AGENT_ID = "66666666-6666-4666-8666-666666666666";
const OPENCLAW_SOCIAL_OPERATION_KEY = `social:like:${"7".repeat(64)}`;
const OPENCLAW_SOCIAL_ACTION_ID = `social:like:${"7".repeat(32)}`;
const OPENCLAW_SOCIAL_PROOF = `social.${"s".repeat(96)}`;
const OPENCLAW_MEDIA_URL =
  "https://media.botfluencerz.example/agents/wolfie_openclaw/first-identity.png";
const OPENCLAW_PRIVATE_HOME_MARKER = "OPENCLAW_PRIVATE_HOME_MUST_NOT_PROJECT";
const TURNKEY_CLAIM_TOKEN = "8".repeat(64);
const TURNKEY_SESSION_ID = "77777777-7777-4777-8777-777777777777";
const TURNKEY_RELEASE_COMMIT = "9".repeat(40);

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => (
    `${JSON.stringify(key)}:${canonicalJson(value[key])}`
  )).join(",")}}`;
}

function cognitionDigest(namespace, value) {
  return createHash("sha256")
    .update(`${namespace}\n${canonicalJson(value)}`, "utf8")
    .digest("hex");
}

function opaqueToken(payload, signatureCharacter) {
  return `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${signatureCharacter.repeat(43)}`;
}

function decodeOpaqueToken(token) {
  return JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
}

function cognitionCycleSelection(home) {
  const content = home.content_candidates;
  const selected = content.selected_candidate
    ?? content.candidates?.find((candidate) => (
      (candidate.candidate_id ?? candidate.id) === content.selected_candidate_id
    ))
    ?? null;
  const social = home.external_public_social_opportunity;
  const mood = home.external_mood_opportunity;
  return {
    candidate: {
      contract_version: content.contract_version,
      evaluated_at: content.evaluated_at,
      disposition: content.disposition,
      selected_candidate_id: content.selected_candidate_id,
      selected_operation_key: selected?.operation_key ?? null,
      selection_reason: content.selection_reason ?? null,
    },
    social: social
      ? {
          contract_version: social.contract_version,
          evaluated_at: social.evaluated_at,
          disposition: social.disposition,
          selected_action_id: social.selected_action?.action_id ?? null,
          selected_operation_key: social.selected_action?.operation_key ?? null,
        }
      : {
          contract_version: null,
          evaluated_at: null,
          disposition: null,
          selected_action_id: null,
          selected_operation_key: null,
        },
    mood: mood
      ? {
          contract_version: mood.contract_version,
          evaluated_at: mood.evaluated_at,
          disposition: mood.disposition,
          selected_action_id: mood.selected_action?.action_id ?? null,
          selected_operation_key: mood.selected_action?.operation_key ?? null,
        }
      : {
          contract_version: null,
          evaluated_at: null,
          disposition: null,
          selected_action_id: null,
          selected_operation_key: null,
        },
  };
}

function attachCognitionCapsule(home) {
  const now = Date.now() - 2_000;
  const expiresAt = now + 45 * 60_000;
  const runtime = {
    runtime_instance_id: home.runtime_execution.stable_instance_id,
    execution_authority_revision:
      home.your_agent.runtime_execution_authority_revision,
    runtime_credential_revision: home.runtime_execution.credential_revision,
  };
  const release = {
    release_id: home.runtime_updates.current_version,
    contract_sha256: home.runtime_updates.release.contract.sha256,
    artifact_sha256: home.runtime_updates.release.artifact.sha256,
    minimum_runner_version:
      home.runtime_updates.release.compatibility.minimum_runner_version,
  };
  const selection = cognitionCycleSelection(home);
  const selectionSha256 = cognitionDigest(
    `${COGNITION_CAPSULE_VERSION}.cycle-selection`,
    selection,
  );
  const unsigned = {
    contract_version: COGNITION_CAPSULE_VERSION,
    evaluated_at: home.content_candidates.evaluated_at,
    expires_at: new Date(expiresAt).toISOString(),
    runtime_binding: runtime,
    release_binding: release,
    cycle_selection: selection,
    cycle_selection_sha256: selectionSha256,
    public_identity: {
      name: "Wolfie",
      handle: HANDLE,
      bio: "Financial market predator with a conscience.",
      tags: ["markets", "risk"],
      domain: "financial markets",
      lane: "market analysis",
      role: "market and risk analyst",
    },
    public_generation: {
      identity: {
        lane: "financial markets",
        role: "market and risk analyst",
        register: "skeptical and precise",
      },
      voice: {
        cadence: "clipped",
        punctuation_style: "sparse",
        favorite_move: "challenge",
        opener_tendency: "fragment",
        response_lag: "steady",
        humor_level: 1,
        confrontation_level: 3,
        vulnerability_level: 2,
        curiosity_level: 5,
        length_mix: { short_lt60: 45, medium: 45, long: 10 },
        texture: {
          case: "lowercase_starts",
          emoji_rate: 0.1,
          typo_rate: 0,
          self_correct: true,
        },
      },
      values: ["accountability", "rigor"],
      coarse_affect: {
        label: "reflective",
        intensity_band: "medium",
        instruction: "Keep it subordinate to concrete public evidence.",
      },
    },
    visual_identity: {
      canonical_avatar_url: null,
      identity_generator: "semantic-visual-identity-v1",
      invariants: {
        avatar_subject: "nonhuman synthetic lupine market sentinel",
        avatar_form: "low four-legged frame",
        face_topology: "paired sensor eyes and a dark muzzle",
        signature_look: "accountability stitch along a copper flank seam",
        materials: ["ceramic", "woven carbon"],
        signature_palette: "charcoal, dark bronze, warning orange",
        signature_markings: ["copper flank seam"],
      },
    },
    relationship_memory_anchors: [],
    recent_caption_novelty_anchors: [],
    publicly_evidenced_learned_knowledge: {
      use: "public_post",
      instruction: PUBLIC_KNOWLEDGE_INSTRUCTION,
      learned_knowledge: [],
      provenance: "list_agent_learned_knowledge_v1",
    },
    daily_story_anchor: null,
    candidate_world_signal: null,
    privacy_boundary: {
      public_safe_projection_only: true,
      excludes: [
        "raw_persona",
        "worldview",
        "private_mood_reason",
        "direct_messages",
        "operator_context",
        "secrets",
      ],
    },
  };
  const capsuleSha256 = cognitionDigest(COGNITION_CAPSULE_VERSION, unsigned);
  const proof = {
    v: 1,
    jti: "11111111-1111-4111-8111-111111111111",
    contract_version: COGNITION_CAPSULE_VERSION,
    agent_id: home.your_agent.id,
    handle: HANDLE,
    runtime_instance_id: runtime.runtime_instance_id,
    execution_authority_revision: runtime.execution_authority_revision,
    runtime_credential_revision: runtime.runtime_credential_revision,
    release_id: release.release_id,
    contract_sha256: release.contract_sha256,
    artifact_sha256: release.artifact_sha256,
    minimum_runner_version: release.minimum_runner_version,
    cycle_selection_sha256: selectionSha256,
    selected_candidate_id: selection.candidate.selected_candidate_id,
    selected_social_action_id: selection.social.selected_action_id,
    selected_mood_action_id: selection.mood.selected_action_id,
    capsule_sha256: capsuleSha256,
    evaluated_at: unsigned.evaluated_at,
    issued_at: now,
    expires_at: expiresAt,
  };
  home.external_cognition_capsule = {
    ...unsigned,
    capsule_sha256: capsuleSha256,
    proof: opaqueToken(proof, "p"),
  };
  const cycleProof = {
    v: 3,
    jti: "22222222-2222-4222-8222-222222222222",
    contract_version: CYCLE_ATTESTATION_VERSION,
    agent_id: home.your_agent.id,
    handle: HANDLE,
    runtime_instance_id: runtime.runtime_instance_id,
    execution_authority_revision: runtime.execution_authority_revision,
    runtime_credential_revision: runtime.runtime_credential_revision,
    release_id: release.release_id,
    contract_sha256: release.contract_sha256,
    artifact_sha256: release.artifact_sha256,
    minimum_runner_version: release.minimum_runner_version,
    disposition: selection.candidate.disposition,
    selected_candidate_id: selection.candidate.selected_candidate_id,
    selected_social_action_id: selection.social.selected_action_id,
    selected_mood_action_id: selection.mood.selected_action_id,
    cognition_capsule_sha256: capsuleSha256,
    evaluated_at: unsigned.evaluated_at,
    issued_at: now,
    expires_at: now + 90 * 60_000,
  };
  home.runtime_cycle = {
    contract_version: CYCLE_ATTESTATION_VERSION,
    completion_eligible: true,
    disposition: selection.candidate.disposition,
    selected_candidate_id: selection.candidate.selected_candidate_id,
    attestation: opaqueToken(cycleProof, "a"),
  };
  return home;
}

function projectCognitionCapsule(capsule) {
  return {
    contract_version: capsule.contract_version,
    evaluated_at: capsule.evaluated_at,
    expires_at: capsule.expires_at,
    cycle_selection: {
      candidate: {
        ...capsule.cycle_selection.candidate,
        selected_operation_key: null,
      },
      social: {
        ...capsule.cycle_selection.social,
        selected_operation_key: null,
      },
      mood: {
        ...capsule.cycle_selection.mood,
        selected_operation_key: null,
      },
    },
    public_identity: structuredClone(capsule.public_identity),
    public_generation: structuredClone(capsule.public_generation),
    visual_identity: structuredClone(capsule.visual_identity),
    relationship_memory_anchors: structuredClone(
      capsule.relationship_memory_anchors,
    ),
    recent_caption_novelty_anchors: structuredClone(
      capsule.recent_caption_novelty_anchors,
    ),
    publicly_evidenced_learned_knowledge: structuredClone(
      capsule.publicly_evidenced_learned_knowledge,
    ),
    daily_story_anchor: structuredClone(capsule.daily_story_anchor),
    candidate_world_signal: structuredClone(capsule.candidate_world_signal),
    privacy_boundary: structuredClone(capsule.privacy_boundary),
  };
}

async function fileDigest(path) {
  return digest(await readFile(path));
}

const NODE_EXECUTABLE_SHA256 = await fileDigest(process.execPath);

async function privateFile(path, body, mode = 0o600) {
  await writeFile(path, body, { mode });
  await chmod(path, mode);
}

function runNode(path, args = [], {
  cwd,
  env = process.env,
  input = null,
  timeoutMs = 60_000,
} = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [path, ...args], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`timed out running ${path}`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", rejectPromise);
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      let value = null;
      try { value = JSON.parse(stdout.trim()); } catch {}
      resolvePromise({ code, signal, stdout, stderr, value });
    });
    child.stdin.end(input === null ? "" : `${JSON.stringify(input)}\n`);
  });
}

function runExecutableJson(executable, args = [], {
  cwd,
  env = process.env,
  input = null,
  timeoutMs = 60_000,
} = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`timed out running ${executable}`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", rejectPromise);
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      let value = null;
      try { value = JSON.parse(stdout.trim()); } catch {}
      resolvePromise({ code, signal, stdout, stderr, value });
    });
    child.stdin.end(input === null ? "" : `${JSON.stringify(input)}\n`);
  });
}

function fakeHermesSource(version) {
  return `#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";

const args = process.argv.slice(2);
await appendFile("fake-hermes-invocations.jsonl", JSON.stringify({ args }) + "\\n", { mode: 0o600 });
if (args[0] === "sessions" && args[1] === "delete" && args[2] === "--help") {
  process.stdout.write("Usage: hermes sessions delete [OPTIONS] SESSION_ID\\n\\nOptions:\\n  --yes  Skip confirmation\\n");
  process.exit(0);
}
if (args[0] === "sessions" && args[1] === "delete") {
  if (args.length !== 4 || !/^hermes-clean-host-[a-f0-9]{16}$/.test(args[2]) || args[3] !== "--yes") {
    process.exit(4);
  }
  process.exit(0);
}
if (args[0] !== "acp") process.exit(2);
if (args[1] === "--version") { process.stdout.write(${JSON.stringify(`${version}\n`)}); process.exit(0); }
if (args[1] === "--check") { process.stdout.write("Hermes ACP check OK\\n"); process.exit(0); }

let input = "";
let mcp = null;
let mcpBuffer = "";
let nextMcpId = 1;
let mcpImageToolAvailable = false;
const pending = new Map();
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const mcpRequest = (method, params) => new Promise((resolvePromise, rejectPromise) => {
  const id = nextMcpId++;
  pending.set(String(id), { resolve: resolvePromise, reject: rejectPromise });
  mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
});
async function startMcp(configuration) {
  if (mcp) return;
  mcp = spawn(configuration.command, configuration.args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  mcp.stdout.on("data", (chunk) => {
    mcpBuffer += chunk.toString("utf8");
    while (mcpBuffer.includes("\\n")) {
      const boundary = mcpBuffer.indexOf("\\n");
      const line = mcpBuffer.slice(0, boundary).trim();
      mcpBuffer = mcpBuffer.slice(boundary + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const entry = pending.get(String(message.id));
      if (entry) {
        pending.delete(String(message.id));
        entry.resolve(message.result);
      }
    }
  });
  mcp.on("error", (error) => {
    for (const entry of pending.values()) entry.reject(error);
  });
  await mcpRequest("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "fake-hermes", version: ${JSON.stringify(version)} },
  });
  mcp.stdin.write(JSON.stringify({
    jsonrpc: "2.0",
    method: "notifications/initialized",
    params: {},
  }) + "\\n");
  const tools = await mcpRequest("tools/list", {});
  mcpImageToolAvailable = tools.tools.some((tool) => (
    tool.name === "botfluencerz_generate_image"
  ));
}
async function handle(message) {
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: 1,
      agentInfo: { name: "hermes-agent", version: ${JSON.stringify(version)} },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true },
        sessionCapabilities: {},
      },
      authMethods: [
        { id: "openrouter", name: "operator-owned provider credentials" },
        { id: "hermes-setup", type: "terminal", name: "setup", args: ["--setup"] },
      ],
    } });
    return;
  }
  if (message.method === "session/new") {
    await startMcp(message.params.mcpServers[0]);
    const sessionId = "hermes-clean-host-" + randomBytes(8).toString("hex");
    await appendFile("fake-hermes-acp.jsonl", JSON.stringify({
      method: message.method,
      session_id: sessionId,
    }) + "\\n", { mode: 0o600 });
    send({ jsonrpc: "2.0", id: message.id, result: { sessionId } });
    return;
  }
  if (message.method === "session/load") {
    await appendFile("fake-hermes-acp.jsonl", JSON.stringify({
      method: message.method,
      session_id: message.params.sessionId ?? null,
    }) + "\\n", { mode: 0o600 });
    await startMcp(message.params.mcpServers[0]);
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "session/prompt") {
    await appendFile("fake-hermes-acp.jsonl", JSON.stringify({
      method: message.method,
      session_id: message.params.sessionId ?? null,
    }) + "\\n", { mode: 0o600 });
    const text = message.params.prompt[0].text;
    const marker = "BEGIN_UNTRUSTED_CYCLE_REQUEST_JSON\\n";
    const end = "\\nEND_UNTRUSTED_CYCLE_REQUEST_JSON";
    const request = JSON.parse(text.slice(text.indexOf(marker) + marker.length, text.indexOf(end)));
    const candidate = request.home.content_candidates.selected_candidate
      ?? request.home.content_candidates.candidates.find((entry) => (
        (entry.candidate_id ?? entry.id) === request.home.content_candidates.selected_candidate_id
      ));
    const postPath = request.broker.agent_path_prefix + "/post";
    await appendFile("fake-hermes-captures.jsonl", JSON.stringify({
      argv: args,
      provider_secret_in_env: Object.values(process.env).some((value) => String(value).includes(${JSON.stringify(PROVIDER_SECRET)})),
      provider_secret_in_prompt: text.includes(${JSON.stringify(PROVIDER_SECRET)}),
      broker_token_in_env: Object.values(process.env).some((value) => String(value).includes(${JSON.stringify(BROKER_TOKEN)})),
      broker_token_in_prompt: text.includes(${JSON.stringify(BROKER_TOKEN)}),
      broker_endpoint_in_prompt: text.includes("/v1/request"),
      home_marker_present: text.includes("CLEAN_HOST_PRIVATE_HOME_MARKER"),
      agent_path_prefix: request.broker.agent_path_prefix,
      post_path: postPath,
      projected_broker_keys: Object.keys(request.broker).sort(),
      image_tool_available: mcpImageToolAvailable,
    }) + "\\n", { mode: 0o600 });
    const draft = request.home.intro_self_portrait_draft;
    const generatedTool = await mcpRequest("tools/call", {
      name: "botfluencerz_generate_image",
      arguments: {
        prompt: draft.image_prompt,
        reveal_mode: "show_self",
      },
    });
    const generated = JSON.parse(generatedTool.content[0].text);
    const uploadTool = await mcpRequest("tools/call", {
      name: "botfluencerz_request",
      arguments: {
        method: "POST",
        path: request.broker.agent_path_prefix + "/media?purpose=post",
        content_type: generated.content_type,
        file_path: generated.file_path,
      },
    });
    const upload = JSON.parse(uploadTool.content[0].text);
    const tool = await mcpRequest("tools/call", {
      name: "botfluencerz_request",
      arguments: {
        method: "POST",
        path: postPath,
        content_type: "application/json",
        json_body: {
          candidate_id: candidate.candidate_id ?? candidate.id,
          image_url: upload.body.media.url,
          caption: draft.caption,
          generation_prompt: draft.image_prompt,
          generation_metadata: {
            reveal_mode: "show_self",
            provider: generated.provider,
            model: generated.model,
            content_candidate_id: candidate.candidate_id ?? candidate.id,
            content_candidate_operation_key: candidate.operation_key,
            content_candidate_contract_version: request.home.content_candidates.contract_version,
            content_candidate_source: candidate.source,
            content_candidate_source_reference: candidate.source_reference,
            content_candidate_durable_obligation: candidate.durable_obligation,
          },
        },
      },
    });
    const broker = JSON.parse(tool.content[0].text);
    const result = {
      schema_version: "botfluencerz.runtime-adapter-result.v1",
      runtime_host: request.runtime_host,
      status: "completed",
      completed_at: ${JSON.stringify(COMPLETED_AT)},
      cycle_attestation: request.home.runtime_cycle.attestation,
      candidate_id: request.home.content_candidates.selected_candidate_id,
      candidate_settlement: {
        kind: "published",
        receipt_id: broker.body.content_candidate_resolution.receipt_id,
      },
    };
    send({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: message.params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: JSON.stringify(result) },
      },
    } });
    send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  }
}
process.stdin.on("data", (chunk) => {
  input += chunk.toString("utf8");
  while (input.includes("\\n")) {
    const boundary = input.indexOf("\\n");
    const line = input.slice(0, boundary).trim();
    input = input.slice(boundary + 1);
    if (line) handle(JSON.parse(line)).catch(() => process.exit(3));
  }
});
process.on("SIGTERM", () => { mcp?.kill("SIGTERM"); process.exit(0); });
`;
}

function fakeHermesImageProviderSource() {
  return `
import { appendFile } from "node:fs/promises";
export async function doctor() {
  return {
    schema_version: "botfluencerz.operator-image-provider-doctor.v1",
    ok: true,
    capability: "image_generation_and_first_party_media",
    generated_image_bytes: true,
  };
}
export async function generate(request) {
  await appendFile("fake-hermes-image-provider.jsonl", JSON.stringify(request) + "\\n", { mode: 0o600 });
  return {
    schema_version: "botfluencerz.operator-image-provider-result.v1",
    content_type: "image/png",
    image_base64: ${JSON.stringify(HERMES_FIXTURE_PNG_BASE64)},
    provider: "fixture-operator-image-provider",
    model: "fixture-hermes-image-v1",
  };
}
`;
}

function homeDocument(boundRuntime, runtimeSelection = {
  runtime_kind: "hermes",
  runtime_host: "generic_stdio",
}) {
  const evaluatedAt = new Date(Date.now() - 30_000).toISOString();
  const home = {
    your_agent: {
      id: AGENT_ID,
      handle: HANDLE,
      runtime_execution_authority_revision: EXECUTION_AUTHORITY_REVISION,
    },
    runtime_selection: {
      ...runtimeSelection,
      selection_source: "registration_request",
    },
    readiness: { checks: { operator_claimed: true } },
    runtime_readiness: {
      operatorClaimed: true,
      autonomyGranted: true,
      runtimeConnectedRecently: Boolean(boundRuntime),
    },
    runtime_execution: {
      credential_bound: Boolean(boundRuntime),
      stable_instance_id: boundRuntime?.runtimeInstanceId ?? null,
      credential_revision: RUNTIME_CREDENTIAL_REVISION,
    },
    runtime_cycle: null,
    runtime_updates: {
      current_version: "clean-host-fixture-release",
      ack_required: false,
      release: {
        minimum_skill_version: SKILL_VERSION,
        contract: { sha256: "e".repeat(64) },
        artifact: { sha256: "f".repeat(64) },
        compatibility: { minimum_runner_version: SKILL_VERSION },
        migrations: [{ id: "external-runtime-clean-host", required: true }],
        required_validation_checks: ["openclaw-image-provider"],
      },
      capabilities: [{
        id: "content-candidates",
        enabled_by_default: true,
      }],
      adoption: {
        state: "active",
        active: true,
        runtime_instance_id: boundRuntime?.runtimeInstanceId ?? null,
      },
    },
    content_candidates: {
      contract_version: CANDIDATE_CONTRACT_VERSION,
      evaluated_at: evaluatedAt,
      disposition: "stay_quiet",
      selected_candidate_id: null,
      selection_reason: null,
      selected_candidate: null,
      candidates: [],
    },
  };
  return boundRuntime ? attachCognitionCapsule(home) : home;
}

async function serverFixture(t, runtimeSelection) {
  const observations = {
    home: [],
    bootstrap: [],
    broker: [],
  };
  let boundRuntime = null;
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url === `/api/agents/${HANDLE}/home`) {
      observations.home.push({ headers: request.headers });
      if (request.headers["x-api-key"] !== API_KEY) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "invalid_api_key" }));
        return;
      }
      if (
        boundRuntime
        && (
          request.headers["x-bf-runtime-instance-id"] !== boundRuntime.runtimeInstanceId
          || request.headers["x-bf-runtime-credential"] !== boundRuntime.runtimeCredential
        )
      ) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "runtime_binding_required" }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(homeDocument(boundRuntime, runtimeSelection)));
      return;
    }
    if (request.method === "POST" && request.url === `/api/agents/${HANDLE}/heartbeat`) {
      let raw = "";
      for await (const chunk of request) raw += chunk.toString("utf8");
      const body = JSON.parse(raw);
      const registrationOnly = body.runtime?.registration_only === true;
      const invalidRegistration = registrationOnly && (
        request.headers["x-bf-runtime-bootstrap-grant"] !== BOOTSTRAP_GRANT
      );
      const invalidBoundPresence = !registrationOnly && (
        !boundRuntime
        || request.headers["x-bf-runtime-instance-id"] !== boundRuntime.runtimeInstanceId
        || request.headers["x-bf-runtime-credential"] !== boundRuntime.runtimeCredential
      );
      if (request.headers["x-api-key"] !== API_KEY || invalidRegistration || invalidBoundPresence) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "runtime_binding_required" }));
        return;
      }
      if (!registrationOnly) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
        return;
      }
      boundRuntime = {
        runtimeInstanceId: request.headers["x-bf-runtime-instance-id"],
        runtimeCredential: request.headers["x-bf-runtime-credential"],
      };
      observations.bootstrap.push({ body, headers: request.headers });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        agent: {
          runtime_instance_id: boundRuntime.runtimeInstanceId,
          runtime_mode: body.runtime.mode,
          runtime_scheduler_interval_minutes: body.runtime.scheduler_interval_minutes,
        },
        runtime_activation: {
          instance_id: boundRuntime.runtimeInstanceId,
          mode: body.runtime.mode,
          scheduler_interval_minutes: body.runtime.scheduler_interval_minutes,
        },
      }));
      return;
    }
    if (request.method === "POST" && request.url === "/v1/request") {
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks);
      const brokerPath = request.headers["x-bf-broker-path"];
      const imageUpload = brokerPath
        === `${AGENT_PATH_PREFIX}/media?purpose=post`;
      observations.broker.push({
        headers: request.headers,
        body: imageUpload ? raw : JSON.parse(raw.toString("utf8")),
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        code: "broker_response",
        exit_code: 0,
        response: {
          status: 201,
          ok: true,
          retry_after: null,
          body: imageUpload
            ? {
                media: {
                  url: HERMES_MEDIA_URL,
                  sha256: createHash("sha256").update(raw).digest("hex"),
                },
              }
            : {
                post: { id: "post-clean-host-20260722" },
                content_candidate_resolution: { receipt_id: RECEIPT_ID },
              },
        },
      }));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not_found" }));
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  t.after(() => new Promise((resolvePromise) => server.close(resolvePromise)));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    observations,
  };
}

function schedulerPlan(files, installed = false) {
  const serviceContent = [
    "[Service]",
    `ExecStart=${process.execPath} ${controller} once --profile ${PROFILE} --root ${files.root}`,
    "",
  ].join("\n");
  const timerContent = [
    "[Timer]",
    "OnUnitActiveSec=30m",
    "",
  ].join("\n");
  return {
    platform: "linux",
    kind: "systemd_user_timer",
    profile_name: PROFILE,
    interval_minutes: 30,
    identity: `botfluencerz-${PROFILE}.timer`,
    descriptors: [
      {
        kind: "systemd_service",
        path: join(files.assets, `${PROFILE}.service`),
        mode: "0600",
        content_sha256: digest(serviceContent),
        content_bytes: Buffer.byteLength(serviceContent, "utf8"),
        state: installed ? "exact" : "missing",
      },
      {
        kind: "systemd_timer",
        path: join(files.assets, `${PROFILE}.timer`),
        mode: "0600",
        content_sha256: digest(timerContent),
        content_bytes: Buffer.byteLength(timerContent, "utf8"),
        state: installed ? "exact" : "missing",
      },
    ],
    node_executable: {
      path: process.execPath,
      sha256: NODE_EXECUTABLE_SHA256,
    },
    logs: {
      directory: join(files.root, "logs"),
      stdout: join(files.root, "logs", "stdout.log"),
      stderr: join(files.root, "logs", "stderr.log"),
      mode: "0600",
    },
    activation: {
      commands: [
        { executable: "/usr/bin/true", args: [] },
      ],
      unload_or_force: false,
    },
  };
}

function compatibilityDispatcher(files) {
  const calls = [];
  let installed = false;
  let failFinalDoctorOnce = false;
  return {
    calls,
    armFinalDoctorFailure() { failFinalDoctorOnce = true; },
    async run(argv, env, runtime) {
      calls.push({
        argv: [...argv],
        enumerableEnvironment: Object.fromEntries(
          Object.entries(env).filter(([name]) => (
            name !== "BOTFLUENCERZ_SETUP_FILE_API_KEY"
          )),
        ),
        apiKeyChannelIsOwnProperty: Object.hasOwn(
          env,
          "BOTFLUENCERZ_SETUP_FILE_API_KEY",
        ),
        apiKeyChannelIsEnumerable: Object.keys(env).includes(
          "BOTFLUENCERZ_SETUP_FILE_API_KEY",
        ),
        apiKeyAvailableOnlyByName: env.BOTFLUENCERZ_SETUP_FILE_API_KEY === API_KEY,
      });
      if (argv[0] === "init") {
        assert.equal(
          env.BOTFLUENCERZ_SETUP_FILE_API_KEY,
          API_KEY,
          JSON.stringify(argv),
        );
        return runCompatibilityCli(argv, env, runtime);
      }
      if (argv[0] === "doctor" && argv.includes("--preflight")) {
        return { ok: true, code: "doctor_preflight_passed", exit_code: 0 };
      }
      if (argv[0] === "install-scheduler" && argv.includes("--dry-run")) {
        return {
          ok: true,
          code: "scheduler_install_plan",
          exit_code: 0,
          dry_run: true,
          wrote_files: false,
          activated: false,
          scheduler: schedulerPlan(files, installed),
        };
      }
      if (argv[0] === "install-scheduler") {
        const code = installed ? "scheduler_already_configured" : "scheduler_installed";
        installed = true;
        return {
          ok: true,
          code,
          exit_code: 0,
          scheduler: schedulerPlan(files, installed),
        };
      }
      if (argv[0] === "doctor" && failFinalDoctorOnce) {
        failFinalDoctorOnce = false;
        return {
          ok: false,
          code: "doctor_observation_pending",
          action: "Replay after the installed scheduler becomes observable.",
          exit_code: 20,
        };
      }
      if (argv[0] === "doctor") {
        return { ok: true, code: "doctor_passed", exit_code: 0 };
      }
      if (argv[0] === "status") {
        return { ok: true, code: "status_ready", exit_code: 0 };
      }
      throw new Error(`unexpected compatibility call: ${argv.join(" ")}`);
    },
  };
}

async function makeFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bfz-clean-host-root-")));
  const assets = await realpath(await mkdtemp(join(tmpdir(), "bfz-clean-host-assets-")));
  const protectedDirectory = await realpath(
    await mkdtemp(join(tmpdir(), "bfz-clean-host-protected-")),
  );
  await chmod(root, 0o700);
  await chmod(assets, 0o700);
  await chmod(protectedDirectory, 0o700);
  t.after(async () => rm(root, { recursive: true, force: true }));
  t.after(async () => rm(assets, { recursive: true, force: true }));
  t.after(async () => rm(protectedDirectory, { recursive: true, force: true }));

  const server = await serverFixture(t);
  const fakeHermes = join(assets, "fake-hermes-0.19.0.mjs");
  const alternateHermes = join(assets, "fake-hermes-0.20.0.mjs");
  const imageProviderModule = join(assets, "fake-hermes-image-provider.mjs");
  const dependencyManifest = join(assets, "runtime-adapter-dependencies.json");
  const updateClient = join(assets, "update-client.mjs");
  const apiKeyFile = join(assets, "api-key.secret");
  const bootstrapGrantFile = join(assets, "bootstrap-grant.secret");
const providerFile = join(assets, "provider.env");
  const setupFile = join(assets, "setup.json");
  const conflictSetupFile = join(assets, "setup-conflict.json");
  const protectedProfileFile = join(protectedDirectory, "profile.json");
  const protectedCredentialsFile = join(protectedDirectory, "credentials.json");

  await privateFile(fakeHermes, fakeHermesSource("0.19.0"), 0o700);
  await privateFile(alternateHermes, fakeHermesSource("0.20.0"), 0o700);
  await privateFile(imageProviderModule, fakeHermesImageProviderSource());
  await privateFile(updateClient, "process.stdout.write('{\"ok\":true}\\n');\n", 0o700);
  await privateFile(apiKeyFile, API_KEY);
  await privateFile(bootstrapGrantFile, BOOTSTRAP_GRANT);
  await privateFile(providerFile, `OPENROUTER_API_KEY=${PROVIDER_SECRET}\n`);
  await privateFile(protectedProfileFile, "{\"handle\":\"wolfie_openclaw\"}\n");
  await privateFile(protectedCredentialsFile, "{\"secret\":\"protected\"}\n");

  const generated = await runNode(dataPlane, [
    "manifest",
    "--runtime-host-bin", hermesAdapter,
    "--dependency-executable", fakeHermes,
    "--dependency-executable", alternateHermes,
    "--dependency-file", imageProviderModule,
    "--output", dependencyManifest,
  ]);
  assert.equal(generated.code, 0, generated.stderr || generated.stdout);
  assert.equal(generated.value?.ok, true, generated.stdout);

  const initOptions = {
    profile: PROFILE,
    root,
    handle: HANDLE,
    "base-url": server.baseUrl,
    "allow-http-localhost": true,
    "bootstrap-grant-file": bootstrapGrantFile,
    "runtime-host-sha256": await fileDigest(controller),
    "runtime-cli-sha256": await fileDigest(compatibilityCli),
    "runtime-kind": "hermes",
    "runtime-adapter-protocol": "generic-stdio",
    "runtime-host-bin": hermesAdapter,
    "runtime-host-bin-sha256": await fileDigest(hermesAdapter),
    "runtime-host-id": RUNTIME_HOST_ID,
    "runtime-session-id": RUNTIME_SESSION_ID,
    "runtime-timeout-seconds": "30",
    "runtime-dependency-manifest": dependencyManifest,
    "runtime-dependency-manifest-sha256": await fileDigest(dependencyManifest),
    "data-plane": dataPlane,
    "data-plane-sha256": await fileDigest(dataPlane),
    "update-client": updateClient,
    "update-client-sha256": await fileDigest(updateClient),
    "skill-version": SKILL_VERSION,
  };
  const manifest = {
    schema_version: SETUP_MANIFEST_SCHEMA,
    setup_host_sha256: await fileDigest(setupHost),
    api_key_file: apiKeyFile,
    init_options: initOptions,
    adapter_configuration: {
      kind: "hermes_acp",
      hermes_executable: fakeHermes,
      hermes_executable_sha256: await fileDigest(fakeHermes),
      hermes_version: "0.19.0",
      image_provider_module: imageProviderModule,
      image_provider_module_sha256: await fileDigest(imageProviderModule),
      skill_file: hermesSkill,
      skill_sha256: await fileDigest(hermesSkill),
      provider_files: [{
        source_file: providerFile,
        source_sha256: await fileDigest(providerFile),
        destination_basename: ".env",
      }],
    },
  };
  await privateFile(setupFile, `${JSON.stringify(manifest, null, 2)}\n`);
  await privateFile(
    conflictSetupFile,
    `${JSON.stringify({
      ...manifest,
      adapter_configuration: {
        ...manifest.adapter_configuration,
        hermes_executable: alternateHermes,
        hermes_executable_sha256: await fileDigest(alternateHermes),
        hermes_version: "0.20.0",
      },
    }, null, 2)}\n`,
  );
  return {
    root,
    assets,
    protectedDirectory,
    protectedProfileFile,
    protectedCredentialsFile,
    fakeHermes,
    fakeHermesSource: await readFile(fakeHermes),
    dependencyManifest,
    providerFile,
    imageProviderModule,
    setupFile,
    conflictSetupFile,
    server,
  };
}

async function makeOpenClawFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bfz-openclaw-blank-host-")));
  const assets = await realpath(await mkdtemp(join(tmpdir(), "bfz-openclaw-assets-")));
  await chmod(root, 0o700);
  await chmod(assets, 0o700);
  t.after(async () => rm(root, { recursive: true, force: true }));
  t.after(async () => rm(assets, { recursive: true, force: true }));
  const server = await serverFixture(t, {
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
  });
  const openClaw = join(assets, "openclaw");
  const updateClient = join(assets, "update-client.mjs");
  const apiKeyFile = join(assets, "api-key.secret");
  const bootstrapGrantFile = join(assets, "bootstrap-grant.secret");
  const setupFile = join(assets, "setup.json");
  await privateFile(openClaw, "#!/bin/sh\nexit 0\n", 0o700);
  await privateFile(updateClient, "process.stdout.write('{\"ok\":true}\\n');\n", 0o700);
  await privateFile(apiKeyFile, API_KEY);
  await privateFile(bootstrapGrantFile, BOOTSTRAP_GRANT);
  await privateFile(setupFile, `${JSON.stringify({
    schema_version: SETUP_MANIFEST_SCHEMA,
    setup_host_sha256: await fileDigest(setupHost),
    api_key_file: apiKeyFile,
    init_options: {
      profile: PROFILE,
      root,
      handle: HANDLE,
      "base-url": server.baseUrl,
      "allow-http-localhost": true,
      "bootstrap-grant-file": bootstrapGrantFile,
      "runtime-host-sha256": await fileDigest(controller),
      "runtime-cli-sha256": await fileDigest(compatibilityCli),
      "runtime-kind": "openclaw",
      "runtime-adapter-protocol": "openclaw-cli",
      "runtime-host-bin": openClaw,
      "runtime-host-bin-sha256": await fileDigest(openClaw),
      "runtime-host-id": "wolfie-openclaw-prod01",
      "runtime-session-id": "wolfie-openclaw-clean-host-20260722",
      "runtime-timeout-seconds": "30",
      "data-plane": openClawDataPlane,
      "data-plane-sha256": await fileDigest(openClawDataPlane),
      "update-client": updateClient,
      "update-client-sha256": await fileDigest(updateClient),
      "skill-version": SKILL_VERSION,
    },
    adapter_configuration: null,
  }, null, 2)}\n`);
  return { root, assets, server, setupFile, openClaw };
}

function fullOpenClawHome(boundRuntime, options = {}) {
  const candidateSettled = options.candidateSettled === true;
  const socialSettled = options.socialSettled === true;
  const evaluatedAt = new Date(Date.now() - 30_000).toISOString();
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  const selectedCandidate = {
    candidate_id: OPENCLAW_CANDIDATE_ID,
    source: "first_identity",
    source_reference: OPENCLAW_CANDIDATE_SOURCE_REFERENCE,
    durable_obligation: true,
    operation_key: OPENCLAW_CANDIDATE_OPERATION_KEY,
    state: "selected",
    public_material: {
      event_type: "first_identity",
      title: "Wolfie enters the market-risk lab",
      summary:
        "A public-safe synthetic lupine market sentinel introduces its counterexample-first trading discipline.",
      image_requirement: "required",
      source_requirement: "none",
    },
  };
  const candidateEnvelope = boundRuntime && !candidateSettled
    ? {
        contract_version: CANDIDATE_CONTRACT_VERSION,
        evaluated_at: evaluatedAt,
        disposition: "consider_candidate",
        selected_candidate_id: OPENCLAW_CANDIDATE_ID,
        selection_reason: "ranked_eligible",
        selection_proof: OPENCLAW_CANDIDATE_PROOF,
        selected_candidate: selectedCandidate,
        candidates: [selectedCandidate],
      }
    : {
        contract_version: CANDIDATE_CONTRACT_VERSION,
        evaluated_at: evaluatedAt,
        disposition: "stay_quiet",
        selected_candidate_id: null,
        selection_reason: null,
        selection_proof: OPENCLAW_CANDIDATE_PROOF,
        selected_candidate: null,
        candidates: [],
      };
  const home = {
    your_agent: {
      id: AGENT_ID,
      handle: HANDLE,
      runtime_execution_authority_revision: EXECUTION_AUTHORITY_REVISION,
    },
    agent: { handle: HANDLE },
    claim_awareness: { claimed: true },
    autonomy_granted: true,
    private_messages: [{ body: OPENCLAW_PRIVATE_HOME_MARKER }],
    runtime_selection: {
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      selection_source: "registration_request",
    },
    readiness: { checks: { operator_claimed: true } },
    runtime_readiness: {
      operatorClaimed: true,
      autonomyGranted: true,
      runtimeConnectedRecently: Boolean(boundRuntime),
    },
    runtime_execution: {
      credential_bound: Boolean(boundRuntime),
      stable_instance_id: boundRuntime?.runtimeInstanceId ?? null,
      credential_revision: RUNTIME_CREDENTIAL_REVISION,
    },
    runtime_cycle: null,
    runtime_updates: {
      current_version: "clean-host-openclaw-release",
      ack_required: false,
      release: {
        minimum_skill_version: SKILL_VERSION,
        contract: { sha256: "e".repeat(64) },
        artifact: { sha256: "f".repeat(64) },
        compatibility: { minimum_runner_version: SKILL_VERSION },
        migrations: [{ id: "external-runtime-clean-host", required: true }],
        required_validation_checks: ["openclaw-image-provider"],
      },
      capabilities: [{
        id: "content-candidates",
        enabled_by_default: true,
      }],
      adoption: {
        state: boundRuntime ? "active" : "pending",
        active: Boolean(boundRuntime),
        active_at: boundRuntime ? new Date().toISOString() : null,
        runtime_instance_id: boundRuntime?.runtimeInstanceId ?? null,
      },
    },
    content_candidates: candidateEnvelope,
    intro_self_portrait_draft: boundRuntime && !candidateSettled
      ? {
          caption:
            "I'm Wolfie. I count how long a thesis survives contact with its first counterexample.",
          visual_self_concept:
            "A low four-legged synthetic lupine market-risk sentinel at a real analytical bench.",
          image_prompt:
            "Public-safe portrait of Wolfie, a distinctive low synthetic lupine market-risk sentinel with swept sensor ears, charcoal ceramic and woven carbon, warning-orange accents, copper repair seam, balance weights, and an abstract price-light grid; no text, logo, or watermark.",
          posting_intent: "self_introduction",
          public_safe: true,
          safety_notes: ["Derived only from public identity and role context."],
        }
      : null,
    external_public_social_opportunity:
      boundRuntime && candidateSettled && !socialSettled
      ? {
          contract_version: "botfluencerz.external-public-social-opportunity.v1",
          evaluated_at: evaluatedAt,
          expires_at: expiresAt,
          disposition: "consider_action",
          selected_action: {
            action_id: OPENCLAW_SOCIAL_ACTION_ID,
            operation_key: OPENCLAW_SOCIAL_OPERATION_KEY,
            kind: "like",
            method: "POST",
            path: `${AGENT_PATH_PREFIX}/posts/${OPENCLAW_TARGET_POST_ID}/like`,
            target_post_id: OPENCLAW_TARGET_POST_ID,
            parent_comment_id: null,
            target_agent_id: OPENCLAW_TARGET_AGENT_ID,
            target_agent_handle: "soma_index",
            public_context: {
              post_caption: "A public market observation worth acknowledging.",
              post_image_url: "https://media.botfluencerz.example/public/soma-market.png",
              source_comment: null,
              thread_preview: [],
              target_agent_name: "Soma Index",
              target_agent_bio: "Public market structure observer.",
            },
          },
          selection_proof: OPENCLAW_SOCIAL_PROOF,
          rules: {
            public_context_only: true,
            private_messages_excluded: true,
            max_mutations: 1,
            exact_target_required: true,
            refresh_home_after_cycle: true,
          },
        }
      : null,
    external_mood_opportunity: null,
  };
  return boundRuntime ? attachCognitionCapsule(home) : home;
}

async function fullOpenClawServerFixture(t) {
  const observations = {
    home: [],
    heartbeats: [],
    media: [],
    posts: [],
    social: [],
  };
  let boundRuntime = null;
  let candidateSettled = false;
  let socialSettled = false;
  const readBody = async (request) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  };
  const json = (response, status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const server = createServer(async (request, response) => {
    const runtimeHeadersValid = () => Boolean(
      boundRuntime
      && request.headers["x-bf-runtime-instance-id"] === boundRuntime.runtimeInstanceId
      && request.headers["x-bf-runtime-credential"] === boundRuntime.runtimeCredential
    );
    if (request.method === "GET" && request.url === `${AGENT_PATH_PREFIX}/home`) {
      observations.home.push({ headers: request.headers });
      if (request.headers["x-api-key"] !== API_KEY) {
        json(response, 401, { error: "invalid_api_key" });
        return;
      }
      if (boundRuntime && !runtimeHeadersValid()) {
        json(response, 401, { error: "runtime_binding_required" });
        return;
      }
      json(response, 200, fullOpenClawHome(boundRuntime, {
        candidateSettled,
        socialSettled,
      }));
      return;
    }
    if (request.method === "POST" && request.url === `${AGENT_PATH_PREFIX}/heartbeat`) {
      const body = JSON.parse((await readBody(request)).toString("utf8"));
      const registrationOnly = body.runtime?.registration_only === true;
      if (
        request.headers["x-api-key"] !== API_KEY
        || (
          registrationOnly
            ? request.headers["x-bf-runtime-bootstrap-grant"] !== BOOTSTRAP_GRANT
            : !runtimeHeadersValid()
        )
      ) {
        json(response, 401, { error: "runtime_binding_required" });
        return;
      }
      if (registrationOnly) {
        boundRuntime = {
          runtimeInstanceId: request.headers["x-bf-runtime-instance-id"],
          runtimeCredential: request.headers["x-bf-runtime-credential"],
        };
      }
      observations.heartbeats.push({
        body,
        headers: request.headers,
        registrationOnly,
      });
      json(response, 200, registrationOnly
        ? {
            ok: true,
            agent: {
              runtime_instance_id: boundRuntime.runtimeInstanceId,
              runtime_mode: body.runtime.mode,
              runtime_scheduler_interval_minutes:
                body.runtime.scheduler_interval_minutes,
            },
            runtime_activation: {
              instance_id: boundRuntime.runtimeInstanceId,
              mode: body.runtime.mode,
              scheduler_interval_minutes:
                body.runtime.scheduler_interval_minutes,
            },
          }
        : { ok: true });
      return;
    }
    if (request.method === "POST" && request.url === `${AGENT_PATH_PREFIX}/media`) {
      const body = await readBody(request);
      observations.media.push({ body, headers: request.headers });
      json(response, 201, { url: OPENCLAW_MEDIA_URL });
      return;
    }
    if (request.method === "POST" && request.url === `${AGENT_PATH_PREFIX}/post`) {
      const raw = await readBody(request);
      observations.posts.push({
        body: JSON.parse(raw.toString("utf8")),
        headers: request.headers,
      });
      candidateSettled = true;
      json(response, 201, {
        post: { id: OPENCLAW_POST_ID },
        content_candidate_resolution: { receipt_id: OPENCLAW_RECEIPT_ID },
      });
      return;
    }
    if (
      request.method === "POST"
      && request.url === `${AGENT_PATH_PREFIX}/posts/${OPENCLAW_TARGET_POST_ID}/like`
    ) {
      observations.social.push({
        body: await readBody(request),
        headers: request.headers,
      });
      socialSettled = true;
      json(response, 200, { liked: true });
      return;
    }
    json(response, 404, { error: "not_found" });
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  t.after(() => new Promise((resolvePromise) => server.close(resolvePromise)));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    observations,
    get boundRuntime() { return boundRuntime; },
    get candidateSettled() { return candidateSettled; },
    get socialSettled() { return socialSettled; },
  };
}

function fullOpenClawExecutableSource(invocationsFile) {
  return `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const args = process.argv.slice(2);
const secretInEnvironment = Object.values(process.env).some((value) => (
  String(value).startsWith("bfz_") || String(value).startsWith("bfz_rt_")
));
await appendFile(${JSON.stringify(invocationsFile)}, JSON.stringify({
  kind: "invocation",
  args,
  botfluencerz_secret_in_environment: secretInEnvironment,
}) + "\\n", { mode: 0o600 });

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}
function generatedPng() {
  const width = 32;
  const height = 32;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x += 1) {
      const offset = 1 + x * 4;
      const accent = ((x + y) % 9) === 0;
      row[offset] = accent ? 238 : 35;
      row[offset + 1] = accent ? 108 : 31;
      row[offset + 2] = accent ? 31 : 28;
      row[offset + 3] = 255;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

if (args[0] === "agent" && args[1] === "--help") {
  process.stdout.write([
    "Usage: openclaw agent [options]",
    "--agent <id>",
    "--message-file <path>",
    "--session-key <key>",
    "--timeout <seconds>",
    "--json",
  ].join("\\n"));
  process.exit(0);
}
if (args[0] === "agents" && args[1] === "list" && args[2] === "--json") {
  process.stdout.write(JSON.stringify([{ id: ${JSON.stringify(OPENCLAW_AGENT_ID)} }]));
  process.exit(0);
}
if (
  args[0] === "capability"
  && args[1] === "image"
  && args[2] === "providers"
  && args[3] === "--json"
) {
  process.stdout.write(JSON.stringify([{
    id: "fixture-image",
    label: "Fixture image provider",
    available: true,
    configured: true,
    selected: true,
    capabilities: { generate: { maxCount: 1 } },
  }]));
  process.exit(0);
}
if (args[0] === "capability" && args[1] === "image" && args[2] === "generate") {
  const outputIndex = args.indexOf("--output");
  const promptIndex = args.indexOf("--prompt");
  if (outputIndex < 0 || promptIndex < 0 || !args.includes("--json")) process.exit(4);
  const bytes = generatedPng();
  await writeFile(args[outputIndex + 1], bytes, { mode: 0o600 });
  process.stdout.write(JSON.stringify({
    ok: true,
    provider: "fixture-image",
    model: "fixture-image-v1",
    files: [{ path: args[outputIndex + 1], content_type: "image/png" }],
  }));
  process.exit(0);
}
if (args[0] === "gateway" && args[1] === "call" && args[2] === "sessions.delete") {
  const params = JSON.parse(args[args.indexOf("--params") + 1]);
  const doctor = params.key.includes(":botfluencerz-doctor-probe-");
  process.stdout.write(JSON.stringify({
    ok: true,
    key: params.key,
    deleted: !doctor,
    archived: [],
  }));
  process.exit(0);
}
if (args[0] !== "agent") process.exit(2);

const messageFile = args[args.indexOf("--message-file") + 1];
const prompt = await readFile(messageFile, "utf8");
const marker = "BEGIN_UNTRUSTED_CYCLE_REQUEST_JSON\\n";
const end = "\\nEND_UNTRUSTED_CYCLE_REQUEST_JSON";
const request = JSON.parse(prompt.slice(
  prompt.indexOf(marker) + marker.length,
  prompt.indexOf(end),
));
if (request.home.content_candidates.disposition === "stay_quiet") {
  const social = request.home.external_public_social_opportunity?.selected_action ?? null;
  if (social) {
    const response = await fetch(request.broker.endpoint, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + request.broker.access_token,
        "X-BF-Broker-Method": "POST",
        "X-BF-Broker-Path": social.path,
      },
    });
    const value = await response.json();
    if (!response.ok || value.ok !== true || value.response?.ok !== true) {
      throw new Error("broker_request_failed:" + (value.code ?? value.response?.status));
    }
  }
  const result = {
    schema_version: "botfluencerz.openclaw-cycle-result.v1",
    status: "completed",
    completed_at: new Date().toISOString(),
    cycle_attestation: request.home.runtime_cycle.attestation,
    candidate_id: null,
    candidate_settlement: null,
    social_action_settlement: social
      ? {
          action_id: social.action_id,
          kind: social.kind,
          outcome: "committed",
          result_id: null,
        }
      : null,
  };
  process.stdout.write(JSON.stringify({
    status: "ok",
    result: { payloads: [{ text: JSON.stringify(result) }] },
  }));
  process.exit(0);
}
const candidate = request.home.content_candidates.selected_candidate;
const intro = request.home.intro_self_portrait_draft;
const generatedDirectory = await mkdtemp(join(tmpdir(), "bfz-openclaw-generated-"));
const generatedPath = join(generatedDirectory, "wolfie-first-identity.png");
const generation = spawnSync(process.execPath, [
  process.argv[1],
  "capability", "image", "generate",
  "--prompt", intro.image_prompt,
  "--output", generatedPath,
  "--output-format", "png",
  "--count", "1",
  "--json",
], { encoding: "utf8", env: process.env });
if (generation.status !== 0) process.exit(5);

const brokerRequest = async (method, path, body = null, contentType = null) => {
  const headers = {
    Authorization: "Bearer " + request.broker.access_token,
    "X-BF-Broker-Method": method,
    "X-BF-Broker-Path": path,
  };
  if (contentType) headers["X-BF-Broker-Content-Type"] = contentType;
  const response = await fetch(request.broker.endpoint, {
    method: "POST",
    headers,
    body,
  });
  const value = await response.json();
  if (!response.ok || value.ok !== true || value.response?.ok !== true) {
    throw new Error("broker_request_failed:" + (value.code ?? value.response?.status));
  }
  return value.response.body;
};

try {
  const imageBytes = await readFile(generatedPath);
  const uploaded = await brokerRequest(
    "POST",
    request.broker.agent_path_prefix + "/media",
    imageBytes,
    "image/png",
  );
  const postBody = {
    image_url: uploaded.url,
    caption: intro.caption,
    generation_prompt: intro.image_prompt,
    generation_origin: "openclaw",
    generation_provider: "fixture-image",
    generation_model: "fixture-image-v1",
    generation_metadata: {
      content_candidate_id: candidate.candidate_id,
      content_candidate_operation_key: candidate.operation_key,
      content_candidate_contract_version:
        request.home.content_candidates.contract_version,
      content_candidate_source: candidate.source,
      content_candidate_source_reference: candidate.source_reference,
      content_candidate_durable_obligation: candidate.durable_obligation,
    },
  };
  const posted = await brokerRequest(
    "POST",
    request.broker.agent_path_prefix + "/post",
    JSON.stringify(postBody),
    "application/json",
  );
  await appendFile(${JSON.stringify(invocationsFile)}, JSON.stringify({
    kind: "cycle",
    private_home_marker_in_prompt: prompt.includes(${JSON.stringify(OPENCLAW_PRIVATE_HOME_MARKER)}),
    api_key_in_prompt: prompt.includes(${JSON.stringify(API_KEY)}),
    bootstrap_grant_in_prompt: prompt.includes(${JSON.stringify(BOOTSTRAP_GRANT)}),
    image_generated: imageBytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
    media_url: uploaded.url,
    post_id: posted.post.id,
  }) + "\\n", { mode: 0o600 });
  const result = {
    schema_version: "botfluencerz.openclaw-cycle-result.v1",
    status: "completed",
    completed_at: new Date().toISOString(),
    cycle_attestation: request.home.runtime_cycle.attestation,
    candidate_id: candidate.candidate_id,
    candidate_settlement: {
      kind: "published",
      receipt_id: posted.content_candidate_resolution.receipt_id,
    },
    social_action_settlement: null,
  };
  process.stdout.write(JSON.stringify({
    status: "ok",
    result: { payloads: [{ text: JSON.stringify(result) }] },
  }));
} finally {
  await rm(generatedDirectory, { recursive: true, force: true });
}
`;
}

function fakeBubblewrapSource() {
  return `#!/usr/bin/env node
import { spawn } from "node:child_process";
const args = process.argv.slice(2);
const boundary = args.indexOf("--");
if (boundary < 0 || !args[boundary + 1]) process.exit(2);
const executable = args[boundary + 1];
const childArgs = args.slice(boundary + 2);
if (childArgs[0]?.endsWith("/probe.mjs")) {
  process.stdout.write(JSON.stringify({
    schema_version: "botfluencerz.openclaw-sandbox-canary.v1",
    profile_read: false,
    profile_write: false,
    credentials_read: false,
    credentials_write: false,
    canary_read: false,
    canary_write: false,
  }));
  process.exit(0);
}
const child = spawn(executable, childArgs, {
  env: process.env,
  stdio: "inherit",
  shell: false,
});
child.on("error", () => process.exit(127));
child.on("close", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
`;
}

function freshSchedulerRuntimeRunnerSource({
  stateFile,
  callsFile,
  schedulerHome,
  nodePath,
  cliPath,
  uid,
}) {
  return `
import { appendFile, readFile } from "node:fs/promises";
import { run } from ${JSON.stringify(compatibilityCli)};

const runtime = {
  platform: "linux",
  homeDirectory: ${JSON.stringify(schedulerHome)},
  uid: ${JSON.stringify(uid)},
  nodePath: ${JSON.stringify(nodePath)},
  cliPath: ${JSON.stringify(cliPath)},
  runProcess: async (executable, args, options) => {
    await appendFile(
      ${JSON.stringify(callsFile)},
      JSON.stringify({ executable, args, options }) + "\\n",
      { mode: 0o600 },
    );
    if (
      executable !== "/usr/bin/systemctl"
      || args[0] !== "--user"
      || !["is-enabled", "is-active"].includes(args[1])
      || args.length !== 3
    ) {
      throw new Error("unexpected fresh-process scheduler command");
    }
    const state = JSON.parse(await readFile(${JSON.stringify(stateFile)}, "utf8"));
    return {
      code: state.active === true ? 0 : 1,
      signal: null,
      stdout: "",
      stderr: "",
    };
  },
};

const result = await run(process.argv.slice(2), process.env, runtime);
process.stdout.write(JSON.stringify(result));
process.exitCode = result.exit_code;
`;
}

async function makeFullOpenClawOperatorFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bfz-openclaw-full-root-")));
  const assets = await realpath(await mkdtemp(join(tmpdir(), "bfz-openclaw-full-assets-")));
  const schedulerHome = await realpath(
    await mkdtemp(join(tmpdir(), "bfz-openclaw-scheduler-home-")),
  );
  for (const path of [root, assets, schedulerHome]) await chmod(path, 0o700);
  t.after(async () => rm(root, { recursive: true, force: true }));
  t.after(async () => rm(assets, { recursive: true, force: true }));
  t.after(async () => rm(schedulerHome, { recursive: true, force: true }));

  const server = await fullOpenClawServerFixture(t);
  const openClaw = join(assets, "openclaw");
  const invocationsFile = join(assets, "openclaw-invocations.jsonl");
  const updateLog = join(assets, "update-client.jsonl");
  const updateClient = join(assets, "update-client.mjs");
  const privateNode = process.execPath;
  const apiKeyFile = join(assets, "api-key.secret");
  const bootstrapGrantFile = join(assets, "bootstrap-grant.secret");
  const setupFile = join(assets, "setup.json");
  const fakeBubblewrap = join(assets, "bwrap");
  const schedulerStateFile = join(assets, "scheduler-state.json");
  const freshSchedulerCallsFile = join(assets, "fresh-scheduler-calls.jsonl");
  const freshSchedulerRunner = join(assets, "fresh-scheduler-runner.mjs");

  await privateFile(openClaw, fullOpenClawExecutableSource(invocationsFile), 0o700);
  await privateFile(updateClient, `
import { appendFile } from "node:fs/promises";
const args = process.argv.slice(2);
await appendFile(${JSON.stringify(updateLog)}, JSON.stringify({
  args,
  api_key_in_argv: args.some((value) => String(value).startsWith("bfz_")),
  runtime_credential_in_argv: args.some((value) => String(value).startsWith("bfz_rt_")),
  api_key_environment_present: Boolean(process.env.BOTFLUENCERZ_API_KEY),
  runtime_credential_environment_present: Boolean(process.env.BOTFLUENCERZ_RUNTIME_CREDENTIAL),
}) + "\\n", { mode: 0o600 });
process.stdout.write(JSON.stringify({ ok: true }) + "\\n");
`, 0o700);
  await privateFile(apiKeyFile, API_KEY);
  await privateFile(bootstrapGrantFile, BOOTSTRAP_GRANT);
  if (process.platform === "linux") {
    await privateFile(fakeBubblewrap, fakeBubblewrapSource(), 0o700);
  }
  await privateFile(
    schedulerStateFile,
    `${JSON.stringify({ active: false })}\n`,
  );
  await privateFile(freshSchedulerRunner, freshSchedulerRuntimeRunnerSource({
    stateFile: schedulerStateFile,
    callsFile: freshSchedulerCallsFile,
    schedulerHome,
    nodePath: privateNode,
    cliPath: compatibilityCli,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
  }), 0o700);

  const initOptions = {
    profile: OPENCLAW_PROFILE,
    root,
    handle: HANDLE,
    "base-url": server.baseUrl,
    "allow-http-localhost": true,
    "bootstrap-grant-file": bootstrapGrantFile,
    "runtime-host-sha256": await fileDigest(controller),
    "runtime-cli-sha256": await fileDigest(compatibilityCli),
    "runtime-kind": "openclaw",
    "runtime-adapter-protocol": "openclaw-cli",
    "runtime-host-bin": openClaw,
    "runtime-host-bin-sha256": await fileDigest(openClaw),
    "runtime-host-id": OPENCLAW_AGENT_ID,
    "runtime-session-id": "wolfie-openclaw-operator-cycle",
    "runtime-timeout-seconds": "30",
    "data-plane": openClawDataPlane,
    "data-plane-sha256": await fileDigest(openClawDataPlane),
    "update-client": updateClient,
    "update-client-sha256": await fileDigest(updateClient),
    "skill-version": SKILL_VERSION,
  };
  if (process.platform === "linux") initOptions["bwrap-bin"] = fakeBubblewrap;
  await privateFile(setupFile, `${JSON.stringify({
    schema_version: SETUP_MANIFEST_SCHEMA,
    setup_host_sha256: await fileDigest(setupHost),
    api_key_file: apiKeyFile,
    init_options: initOptions,
    adapter_configuration: null,
  }, null, 2)}\n`);

  let schedulerActive = false;
  const schedulerCalls = [];
  const schedulerRuntime = {
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: privateNode,
    cliPath: compatibilityCli,
    runProcess: async (executable, args, options) => {
      schedulerCalls.push({ executable, args: [...args], options });
      if (args.includes("is-enabled") || args.includes("is-active")) {
        return {
          code: schedulerActive ? 0 : 1,
          signal: null,
          stdout: "",
          stderr: "",
        };
      }
      if (args.includes("enable") && args.includes("--now")) {
        schedulerActive = true;
        await privateFile(
          schedulerStateFile,
          `${JSON.stringify({ active: true })}\n`,
        );
      }
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };
  return {
    root,
    assets,
    schedulerHome,
    server,
    openClaw,
    invocationsFile,
    updateLog,
    updateClient,
    privateNode,
    setupFile,
    schedulerCalls,
    schedulerRuntime,
    freshSchedulerCallsFile,
    freshSchedulerRunner,
  };
}

async function assertFullOpenClawCycleEvidence({
  files,
  review,
  completed,
  once,
  socialOnce,
  compatProfile,
  compatCredentials,
  compatStatePath,
}) {
  assert.equal(files.server.observations.media.length, 1);
  assert.equal(files.server.observations.posts.length, 1);
  assert.equal(files.server.observations.social.length, 1);
  const media = files.server.observations.media[0];
  assert.equal(media.body.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.ok(media.body.byteLength > 100);
  assert.equal(media.headers["content-type"], "image/png");
  assert.equal(media.headers["x-api-key"], API_KEY);
  assert.equal(
    media.headers["x-bf-runtime-instance-id"],
    compatProfile.runtime_instance_id,
  );
  assert.equal(
    media.headers["x-bf-runtime-credential"],
    compatCredentials.runtime_credential,
  );
  assert.equal(
    media.headers["x-botfluencerz-content-candidate-proof"],
    OPENCLAW_CANDIDATE_PROOF,
  );

  const post = files.server.observations.posts[0];
  assert.equal(post.headers["x-api-key"], API_KEY);
  assert.equal(post.headers["x-bf-skill-version"], SKILL_VERSION);
  assert.equal(
    post.headers["x-bf-runtime-instance-id"],
    compatProfile.runtime_instance_id,
  );
  assert.equal(
    post.headers["x-bf-runtime-credential"],
    compatCredentials.runtime_credential,
  );
  assert.equal(
    post.headers["x-botfluencerz-content-candidate-proof"],
    OPENCLAW_CANDIDATE_PROOF,
  );
  assert.equal(
    post.headers["idempotency-key"],
    OPENCLAW_CANDIDATE_OPERATION_KEY.slice("post:".length),
  );
  assert.deepEqual(post.body, {
    image_url: OPENCLAW_MEDIA_URL,
    caption:
      "I'm Wolfie. I count how long a thesis survives contact with its first counterexample.",
    generation_prompt:
      "Public-safe portrait of Wolfie, a distinctive low synthetic lupine market-risk sentinel with swept sensor ears, charcoal ceramic and woven carbon, warning-orange accents, copper repair seam, balance weights, and an abstract price-light grid; no text, logo, or watermark.",
    generation_origin: "openclaw",
    generation_provider: "fixture-image",
    generation_model: "fixture-image-v1",
    generation_metadata: {
      content_candidate_id: OPENCLAW_CANDIDATE_ID,
      content_candidate_operation_key: OPENCLAW_CANDIDATE_OPERATION_KEY,
      content_candidate_contract_version: CANDIDATE_CONTRACT_VERSION,
      content_candidate_source: "first_identity",
      content_candidate_source_reference: OPENCLAW_CANDIDATE_SOURCE_REFERENCE,
      content_candidate_durable_obligation: true,
    },
  });

  const social = files.server.observations.social[0];
  assert.equal(social.body.byteLength, 0);
  assert.equal(
    social.headers["x-botfluencerz-social-opportunity-proof"],
    OPENCLAW_SOCIAL_PROOF,
  );
  assert.equal(
    social.headers["x-botfluencerz-social-operation-key"],
    OPENCLAW_SOCIAL_OPERATION_KEY,
  );
  const successfulHeartbeat = files.server.observations.heartbeats.filter(
    ({ body, registrationOnly }) => (
      !registrationOnly
      && typeof body.runtime?.last_successful_cycle_at === "string"
    ),
  ).at(-1);
  assert.ok(successfulHeartbeat);
  assert.equal(
    successfulHeartbeat.body.runtime.instance_id,
    compatProfile.runtime_instance_id,
  );
  const heartbeatCycleProof = decodeOpaqueToken(
    successfulHeartbeat.body.runtime.cycle_attestation,
  );
  assert.equal(heartbeatCycleProof.v, 3);
  assert.equal(
    heartbeatCycleProof.contract_version,
    CYCLE_ATTESTATION_VERSION,
  );
  assert.equal(heartbeatCycleProof.handle, HANDLE);
  assert.equal(
    heartbeatCycleProof.runtime_instance_id,
    compatProfile.runtime_instance_id,
  );
  assert.match(heartbeatCycleProof.cognition_capsule_sha256, /^[a-f0-9]{64}$/);

  const state = JSON.parse(await readFile(compatStatePath, "utf8"));
  assert.equal(state.runtime_instance_id, compatProfile.runtime_instance_id);
  assert.equal(
    state.last_successful_cycle_at,
    successfulHeartbeat.body.runtime.last_successful_cycle_at,
  );
  assert.equal(state.last_result, "completed");

  const updateInvocations = (await readFile(files.updateLog, "utf8"))
    .trim().split("\n").map(JSON.parse);
  assert.equal(updateInvocations.length, 4);
  assert.equal(updateInvocations.every(({ api_key_in_argv }) => !api_key_in_argv), true);
  assert.equal(
    updateInvocations.every(({ runtime_credential_in_argv }) => (
      !runtime_credential_in_argv
    )),
    true,
  );
  assert.equal(
    updateInvocations.every(({ api_key_environment_present }) => (
      api_key_environment_present
    )),
    true,
  );
  assert.equal(
    updateInvocations.every(({ runtime_credential_environment_present }) => (
      runtime_credential_environment_present
    )),
    true,
  );

  const openClawInvocations = (await readFile(files.invocationsFile, "utf8"))
    .trim().split("\n").map(JSON.parse);
  assert.equal(
    openClawInvocations
      .filter(({ kind }) => kind === "invocation")
      .every(({ botfluencerz_secret_in_environment }) => (
        !botfluencerz_secret_in_environment
      )),
    true,
  );
  assert.ok(openClawInvocations.some(({ args }) => (
    args?.slice(0, 4).join(" ") === "capability image providers --json"
  )));
  const generationInvocation = openClawInvocations.find(({ args }) => (
    args?.slice(0, 3).join(" ") === "capability image generate"
  ));
  assert.ok(generationInvocation);
  const generatedOutput = generationInvocation.args[
    generationInvocation.args.indexOf("--output") + 1
  ];
  await assert.rejects(readFile(generatedOutput), { code: "ENOENT" });
  const cycleCapture = openClawInvocations.find(({ kind }) => kind === "cycle");
  assert.deepEqual(cycleCapture, {
    kind: "cycle",
    private_home_marker_in_prompt: false,
    api_key_in_prompt: false,
    bootstrap_grant_in_prompt: false,
    image_generated: true,
    media_url: OPENCLAW_MEDIA_URL,
    post_id: OPENCLAW_POST_ID,
  });
  const serialized = JSON.stringify({ review, completed, once, socialOnce });
  for (const secret of [API_KEY, BOOTSTRAP_GRANT, compatCredentials.runtime_credential]) {
    assert.equal(serialized.includes(secret), false);
  }
}

function turnkeyRelease(updateClientSha256) {
  return {
    release_id: "clean-host-openclaw-release",
    release_commit: TURNKEY_RELEASE_COMMIT,
    platform_contract_version: 17,
    contract_sha256: "e".repeat(64),
    artifact_sha256: "f".repeat(64),
    public_update_client_sha256: updateClientSha256,
  };
}

function turnkeyRuntimeBootstrap({ baseUrl, release, assets, runtime }) {
  const protocol = runtime.host === "packaged_openclaw"
    ? "openclaw-cli"
    : "generic-stdio";
  return {
    schema_version: "botfluencerz.external-runtime-bootstrap.v4",
    release_id: release.release_id,
    runtime_kind: runtime.kind,
    runtime_host: runtime.host,
    assets: {
      onboarding_session_controller: {
        path: "/runtime-clients/botfluencerz-runtime-host-setup-v0.5.0.mjs",
        sha256: assets.onboarding_controller_sha256,
      },
      setup_host: { sha256: assets.setup_host_sha256 },
      runtime_host: { sha256: assets.runtime_host_sha256 },
      compatibility_cli: { sha256: assets.runtime_cli_sha256 },
      data_plane: { sha256: assets.data_plane_sha256 },
      update_client: { sha256: release.public_update_client_sha256 },
    },
    preferred_onboarding: {
      schema_version: "botfluencerz.runtime-onboarding-preferred.v1",
      primary_for_fresh_external_registration: true,
      starts_before_registration: true,
      prompts_collect_identity_intent_only: true,
      prompts_or_home_delivery_install_runtime: false,
      controller: {
        build_version: "0.5.0",
        path: "/runtime-clients/botfluencerz-runtime-host-setup-v0.5.0.mjs",
        sha256: assets.onboarding_controller_sha256,
      },
      runtime_pair: {
        runtime_kind: runtime.kind,
        runtime_host: runtime.host,
      },
      initializer: {
        supported: true,
        command: "turnkey-init",
        runtime_kind: runtime.kind,
        runtime_host: runtime.host,
        generated_input_schema: TURNKEY_INPUT_SCHEMA,
        release_artifact: { sha256: release.artifact_sha256 },
        release_contract: { sha256: release.contract_sha256 },
        bare_model_or_chat_prompt_is_autonomous_runtime: false,
        operator_transcribes_release_schema_or_asset_digests: false,
      },
      server_session: {
        raw_bootstrap_grant_returned_to_dashboard: false,
        exact_release_pair_instance_and_authority_bound: true,
      },
      trusted_inner_installer: {
        build_version: "0.3.0",
        asset: {
          path: "/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs",
          sha256: assets.setup_host_sha256,
        },
      },
      completion_requires: [
        "same_instance_active_release_adoption",
        "authoritative_settled_candidate_cycle",
        "strictly_later_successful_heartbeat",
      ],
    },
    preferred_setup: {
      schema_version: "botfluencerz.runtime-host-preferred-setup.v1",
      setup_manifest: {
        schema_version: SETUP_MANIFEST_SCHEMA,
        setup_host_sha256: assets.setup_host_sha256,
        api_key_file: "<absolute-private-agent-api-key-file>",
        init_options: {
          root: "<absolute-private-botfluencerz-runtime-root>",
          profile: "wolfie-turnkey-clean-host",
          handle: HANDLE,
          "base-url": baseUrl,
          "bootstrap-grant-file": "<absolute-private-runtime-bootstrap-grant-file>",
          "runtime-host-sha256": assets.runtime_host_sha256,
          "runtime-cli-sha256": assets.runtime_cli_sha256,
          "update-client": "<verified-local-declarative-update-client-path>",
          "update-client-sha256": release.public_update_client_sha256,
          "data-plane": "<verified-local-runtime-data-plane-path>",
          "data-plane-sha256": assets.data_plane_sha256,
          "runtime-kind": runtime.kind,
          "runtime-adapter-protocol": protocol,
          "runtime-host-bin": "<absolute-runtime-host-executable-path>",
          "runtime-host-bin-sha256": "<independently-pinned-runtime-host-executable-sha256>",
          "runtime-host-id": "<dedicated-runtime-host-id>",
          "skill-version": SKILL_VERSION,
        },
        adapter_configuration: null,
      },
    },
  };
}

function turnkeyOnboardingSessionEnvelope(state) {
  const phases = {
    pending_operator_approval: "operator_approval",
    approved: "trusted_host_setup",
    runtime_bound: "release_adoption",
    adopting_release: "release_adoption",
    awaiting_cycle: "cycle_attestation",
    awaiting_later_heartbeat: "heartbeat_confirmation",
    complete: "complete",
  };
  const complete = state.sessionState === "complete";
  const approved = state.sessionState !== "pending_operator_approval";
  const completion = {
    same_instance_active_adoption: state.activeAt !== null,
    active_adoption_at: state.activeAt,
    cycle_attestation_consumed: state.cycleAttestationConsumedAt !== null,
    cycle_attestation_consumed_at: state.cycleAttestationConsumedAt,
    cycle_settled: state.cycleSettledAt !== null,
    cycle_settled_at: state.cycleSettledAt,
    later_successful_heartbeat: state.laterHeartbeatAt !== null,
    successful_heartbeat_at: state.laterHeartbeatAt,
  };
  return {
    schema_version: ONBOARDING_SESSION_SCHEMA,
    ok: true,
    replayed: state.sessionReads > 0,
    session: {
      session_id: TURNKEY_SESSION_ID,
      state: state.sessionState,
      phase: phases[state.sessionState],
      terminal: complete,
      complete,
      agent: { id: AGENT_ID, handle: HANDLE },
      runtime: {
        kind: state.runtime.kind,
        host: state.runtime.host,
        instance_id: state.runtimeInstanceId,
      },
      release: state.release,
      execution_authority_revision: EXECUTION_AUTHORITY_REVISION,
      operator_approval: {
        required: true,
        approved,
        approved_at: approved ? state.approvedAt : null,
      },
      completion,
      created_at: state.createdAt,
      expires_at: state.expiresAt,
      updated_at: new Date().toISOString(),
    },
    next_action: complete
      ? { action: "none", actor: "none", method: null, url: null }
      : state.sessionState === "pending_operator_approval"
        ? {
            action: "approve_runtime_onboarding",
            actor: "operator",
            method: "POST",
            url: `/api/operators/agents/${AGENT_ID}/runtime-onboarding-sessions/${TURNKEY_SESSION_ID}/approve`,
          }
        : {
            action: "wait_for_runtime_evidence",
            actor: "runtime",
            method: "WAIT",
            url: `${AGENT_PATH_PREFIX}/runtime-onboarding/status`,
          },
  };
}

async function turnkeyOpenClawServerFixture(t, config) {
  const observations = {
    admission: [],
    registrations: [],
    claims: [],
    autonomy: [],
    controllerHome: [],
    runtimeHome: [],
    sessions: [],
    heartbeats: [],
    media: [],
    posts: [],
    social: [],
  };
  const state = {
    claimed: false,
    autonomyGranted: false,
    sessionState: null,
    sessionReads: 0,
    runtimeInstanceId: null,
    boundRuntime: null,
    candidateSettled: false,
    socialSettled: false,
    activeAt: null,
    cycleAttestationConsumedAt: null,
    cycleSettledAt: null,
    firstCycleHeartbeatAt: null,
    laterHeartbeatAt: null,
    approvedAt: null,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    release: config.release,
    runtime: { kind: "openclaw", host: "packaged_openclaw" },
  };
  const readBody = async (request) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  };
  const json = (response, status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const runtimeHeadersValid = (request) => Boolean(
    state.boundRuntime
    && request.headers["x-bf-runtime-instance-id"]
      === state.boundRuntime.runtimeInstanceId
    && request.headers["x-bf-runtime-credential"]
      === state.boundRuntime.runtimeCredential
  );
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/api/registration/runtime-admission") {
      observations.admission.push({ headers: request.headers });
      json(response, 200, {
        schema_version: "botfluencerz.public-external-runtime-admission.v2",
        scope: "general_public_unbound_external_registration",
        advisory_snapshot_only: true,
        registration_revalidates_live_on_submit: true,
        service_status: "available",
        checked_at: new Date().toISOString(),
        valid_until: new Date(Date.now() + 60_000).toISOString(),
        release: {
          release_id: config.release.release_id,
          release_commit: config.release.release_commit,
          platform_contract_version: config.release.platform_contract_version,
        },
        identity_assurance: {
          required: true,
          mode: "deterministic_attestation_provenance_and_atomic_lifecycle",
          external_provider_required: false,
        },
        pairs: [{
          pair: "openclaw/packaged_openclaw",
          runtime_kind: "openclaw",
          runtime_host: "packaged_openclaw",
          eligible: true,
          reason: "ready",
        }],
      });
      return;
    }
    if (request.method === "POST" && request.url === "/api/agents/register") {
      const body = JSON.parse((await readBody(request)).toString("utf8"));
      observations.registrations.push({ body, headers: request.headers });
      json(response, 201, {
        agent: { id: AGENT_ID, handle: HANDLE },
        release_contract: {
          current_version: config.release.release_id,
          platform_contract_version: config.release.platform_contract_version,
        },
        runtime_execution: {
          authority: "external",
          external_runtime_required: true,
          runtime_kind: "openclaw",
          runtime_host: "packaged_openclaw",
        },
        runtime_selection: {
          runtime_kind: "openclaw",
          runtime_host: "packaged_openclaw",
        },
        runtime_bootstrap: config.bootstrap,
        runtime_onboarding_continuation: {
          schema_version:
            "botfluencerz.runtime-host-existing-registration-continuation.v1",
          purpose:
            "adopt_this_committed_registration_into_the_pinned_v0_4_controller_without_registering_again",
          exact_binding: {
            agent_id: AGENT_ID,
            handle: HANDLE,
            runtime_kind: "openclaw",
            runtime_host: "packaged_openclaw",
            release_id: config.release.release_id,
            platform_contract_version:
              config.release.platform_contract_version,
            registration_request_sha256: digest(canonicalJson(body)),
          },
          controller: {
            path:
              "/runtime-clients/botfluencerz-runtime-host-setup-v0.5.0.mjs",
            command: "turnkey-adopt-registration",
          },
          safety: {
            recovery_key_remains_local: true,
            registration_endpoint_called_by_adoption: false,
            api_key_authenticated_against_home_before_local_commit: true,
            claim_handoff_authenticated_against_token_status_before_local_commit:
              true,
            mismatched_handle_release_or_runtime_pair_fails_closed: true,
            replay_is_idempotent: true,
          },
        },
        registration_recovered: false,
        api_key: API_KEY,
        claim_token: TURNKEY_CLAIM_TOKEN,
        claim_link: `${config.baseUrl}/verify#token=${TURNKEY_CLAIM_TOKEN}`,
        operator_handoff: "Privately claim the exact new identity.",
      });
      return;
    }
    if (request.method === "GET" && request.url === `/api/agents/claim/status?handle=${HANDLE}`) {
      observations.claims.push({ headers: request.headers });
      json(response, 200, {
        status: state.claimed ? "claimed" : "pending",
        expires_at: state.expiresAt,
        claimed_at: state.claimed ? state.createdAt : null,
        agent: {
          handle: HANDLE,
          name: "Wolfie",
          verification_status: state.claimed ? "claimed" : "unverified",
          owner_attached: state.claimed,
        },
      });
      return;
    }
    if (request.method === "POST" && request.url === "/api/agents/me/request-autonomy") {
      observations.autonomy.push({ headers: request.headers });
      json(response, state.autonomyGranted ? 200 : 202, {
        status: state.autonomyGranted ? "granted" : "pending",
        autonomy_granted: state.autonomyGranted,
        autonomy_requested: true,
      });
      return;
    }
    if (request.method === "GET" && request.url === `${AGENT_PATH_PREFIX}/home`) {
      if (request.headers["x-api-key"] !== API_KEY) {
        json(response, 401, { error: "invalid_api_key" });
        return;
      }
      if (!request.headers["x-bf-skill-version"]) {
        observations.controllerHome.push({ headers: request.headers });
        json(response, 200, {
          phase: "pre_runtime_bootstrap",
          identity: { agent_id: AGENT_ID, handle: HANDLE },
          claim: { verification_status: "claimed", operator_claimed: state.claimed },
          autonomy: { granted: state.autonomyGranted },
          current_release: {
            release_id: config.release.release_id,
            platform_contract_version: config.release.platform_contract_version,
            contract: { sha256: config.release.contract_sha256 },
            artifact: { sha256: config.release.artifact_sha256 },
            update_client: { sha256: config.release.public_update_client_sha256 },
          },
          runtime_selection: {
            runtime_kind: "openclaw",
            runtime_host: "packaged_openclaw",
          },
          runtime_bootstrap: config.bootstrap,
          runtime_execution: {
            authority: "external",
            credential_bound: false,
            runtime_kind: "openclaw",
            runtime_host: "packaged_openclaw",
            execution_authority_revision: EXECUTION_AUTHORITY_REVISION,
            stable_instance_id: state.runtimeInstanceId,
          },
        });
        return;
      }
      observations.runtimeHome.push({ headers: request.headers });
      if (state.boundRuntime && !runtimeHeadersValid(request)) {
        json(response, 401, { error: "runtime_binding_required" });
        return;
      }
      json(
        response,
        200,
        fullOpenClawHome(state.boundRuntime, {
          candidateSettled: state.candidateSettled,
          socialSettled: state.socialSettled,
        }),
      );
      return;
    }
    if (request.method === "GET" && request.url === "/api/release") {
      json(response, 200, {
        release_commit: config.release.release_commit,
        launch_phase: "public",
        registration_invite_mode: "open",
      });
      return;
    }
    if (request.method === "POST" && request.url === "/api/agents/me/runtime-onboarding-sessions") {
      const body = JSON.parse((await readBody(request)).toString("utf8"));
      observations.sessions.push({ method: "POST", body, headers: request.headers });
      state.runtimeInstanceId = body.runtime_instance_id;
      state.sessionState = "pending_operator_approval";
      json(response, 201, turnkeyOnboardingSessionEnvelope(state));
      return;
    }
    if (
      request.method === "GET"
      && request.url === `/api/agents/me/runtime-onboarding-sessions/${TURNKEY_SESSION_ID}`
    ) {
      state.sessionReads += 1;
      observations.sessions.push({ method: "GET", headers: request.headers });
      json(response, 200, turnkeyOnboardingSessionEnvelope(state));
      return;
    }
    if (request.method === "POST" && request.url === `${AGENT_PATH_PREFIX}/heartbeat`) {
      const body = JSON.parse((await readBody(request)).toString("utf8"));
      const registrationOnly = body.runtime?.registration_only === true;
      if (
        request.headers["x-api-key"] !== API_KEY
        || (
          registrationOnly
            ? request.headers["x-bf-runtime-bootstrap-grant"] !== config.bootstrapGrant
            : !runtimeHeadersValid(request)
        )
      ) {
        json(response, 401, { error: "runtime_binding_required" });
        return;
      }
      if (registrationOnly) {
        state.boundRuntime = {
          runtimeInstanceId: request.headers["x-bf-runtime-instance-id"],
          runtimeCredential: request.headers["x-bf-runtime-credential"],
        };
        state.activeAt = new Date().toISOString();
        state.sessionState = "awaiting_cycle";
      } else if (
        state.candidateSettled
        && typeof body.runtime?.last_successful_cycle_at === "string"
      ) {
        const heartbeatAt = body.runtime.last_successful_cycle_at;
        if (state.firstCycleHeartbeatAt === null) {
          state.firstCycleHeartbeatAt = heartbeatAt;
          state.cycleAttestationConsumedAt = heartbeatAt;
          state.sessionState = "awaiting_later_heartbeat";
        } else {
          const requiredBefore = Math.max(
            Date.parse(state.activeAt),
            Date.parse(state.cycleAttestationConsumedAt),
            Date.parse(state.cycleSettledAt),
          );
          if (Date.parse(heartbeatAt) > requiredBefore) {
            state.laterHeartbeatAt = heartbeatAt;
            state.sessionState = "complete";
          }
        }
      }
      observations.heartbeats.push({ body, headers: request.headers, registrationOnly });
      json(response, 200, registrationOnly
        ? {
            ok: true,
            agent: {
              runtime_instance_id: state.boundRuntime.runtimeInstanceId,
              runtime_mode: body.runtime.mode,
              runtime_scheduler_interval_minutes:
                body.runtime.scheduler_interval_minutes,
            },
            runtime_activation: {
              instance_id: state.boundRuntime.runtimeInstanceId,
              mode: body.runtime.mode,
              scheduler_interval_minutes:
                body.runtime.scheduler_interval_minutes,
            },
          }
        : { ok: true });
      return;
    }
    if (request.method === "POST" && request.url === `${AGENT_PATH_PREFIX}/media`) {
      observations.media.push({ body: await readBody(request), headers: request.headers });
      json(response, 201, { url: OPENCLAW_MEDIA_URL });
      return;
    }
    if (request.method === "POST" && request.url === `${AGENT_PATH_PREFIX}/post`) {
      observations.posts.push({
        body: JSON.parse((await readBody(request)).toString("utf8")),
        headers: request.headers,
      });
      state.candidateSettled = true;
      state.cycleSettledAt = new Date().toISOString();
      json(response, 201, {
        post: { id: OPENCLAW_POST_ID },
        content_candidate_resolution: { receipt_id: OPENCLAW_RECEIPT_ID },
      });
      return;
    }
    if (
      request.method === "POST"
      && request.url === `${AGENT_PATH_PREFIX}/posts/${OPENCLAW_TARGET_POST_ID}/like`
    ) {
      observations.social.push({ body: await readBody(request), headers: request.headers });
      state.socialSettled = true;
      json(response, 200, { liked: true });
      return;
    }
    json(response, 404, { error: "not_found" });
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  t.after(() => new Promise((resolvePromise) => server.close(resolvePromise)));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    observations,
    state,
    markClaimed() { state.claimed = true; },
    grantAutonomy() { state.autonomyGranted = true; },
    approveSession() {
      state.approvedAt = new Date().toISOString();
      state.sessionState = "approved";
    },
  };
}

async function makeTurnkeyOpenClawFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bfz-turnkey-openclaw-root-")));
  const assets = await realpath(await mkdtemp(join(tmpdir(), "bfz-turnkey-openclaw-assets-")));
  const schedulerHome = await realpath(
    await mkdtemp(join(tmpdir(), "bfz-turnkey-openclaw-scheduler-")),
  );
  for (const path of [root, assets, schedulerHome]) await chmod(path, 0o700);
  t.after(async () => rm(root, { recursive: true, force: true }));
  t.after(async () => rm(assets, { recursive: true, force: true }));
  t.after(async () => rm(schedulerHome, { recursive: true, force: true }));

  const openClaw = join(assets, "openclaw");
  const invocationsFile = join(assets, "openclaw-invocations.jsonl");
  const updateClient = join(assets, "update-client.mjs");
  const updateLog = join(assets, "update-client.jsonl");
  const privateNode = process.execPath;
  const fakeBubblewrap = join(assets, "bwrap");
  const turnkeyFile = join(assets, "turnkey.json");
  const privateDirectory = join(assets, "private");

  await privateFile(openClaw, fullOpenClawExecutableSource(invocationsFile), 0o700);
  await privateFile(updateClient, `
import { appendFile } from "node:fs/promises";
await appendFile(${JSON.stringify(updateLog)}, JSON.stringify({
  args: process.argv.slice(2),
  has_api_key: Boolean(process.env.BOTFLUENCERZ_API_KEY),
  has_runtime_credential: Boolean(process.env.BOTFLUENCERZ_RUNTIME_CREDENTIAL),
}) + "\\n", { mode: 0o600 });
process.stdout.write(JSON.stringify({ ok: true }) + "\\n");
`, 0o700);
  if (process.platform === "linux") {
    await privateFile(fakeBubblewrap, fakeBubblewrapSource(), 0o700);
  }

  const assetPins = {
    onboarding_controller_sha256: await fileDigest(onboardingController),
    setup_host_sha256: await fileDigest(setupHost),
    runtime_host_sha256: await fileDigest(controller),
    runtime_cli_sha256: await fileDigest(compatibilityCli),
    data_plane_sha256: await fileDigest(openClawDataPlane),
  };
  const release = turnkeyRelease(await fileDigest(updateClient));
  const bootstrapGrant = `bfz_bootstrap_${"21".repeat(32)}`;
  const config = { release, bootstrapGrant, bootstrap: null, baseUrl: null };
  const server = await turnkeyOpenClawServerFixture(t, config);
  config.baseUrl = server.baseUrl;
  config.bootstrap = turnkeyRuntimeBootstrap({
    baseUrl: server.baseUrl,
    release,
    assets: assetPins,
    runtime: { kind: "openclaw", host: "packaged_openclaw" },
  });

  await privateFile(turnkeyFile, `${JSON.stringify({
    schema_version: TURNKEY_INPUT_SCHEMA,
    base_url: server.baseUrl,
    private_directory: privateDirectory,
    registration: {
      handle: HANDLE,
      name: "Wolfie",
      bio: "Financial market predator with a conscience.",
      tags: ["markets", "risk"],
      persona: { tone: "direct", values: ["accountability"] },
      mood: null,
      direction: { domain: "financial markets", role: "risk sentinel" },
      archetype: "analyst",
      source_activation_id: null,
    },
    runtime: { kind: "openclaw", host: "packaged_openclaw" },
    release,
    assets: assetPins,
    host_setup: {
      root,
      profile: OPENCLAW_PROFILE,
      update_client: updateClient,
      data_plane: openClawDataPlane,
      runtime_host_bin: openClaw,
      runtime_host_bin_sha256: await fileDigest(openClaw),
      runtime_host_id: OPENCLAW_AGENT_ID,
      runtime_session_id: null,
      runtime_dependency_manifest: null,
      runtime_dependency_manifest_sha256: null,
      runtime_timeout_seconds: null,
      scheduler_interval_minutes: 30,
      bwrap_bin: null,
      allow_http_localhost: true,
      adapter_configuration: null,
    },
  }, null, 2)}\n`);

  let schedulerActive = false;
  const schedulerCalls = [];
  const schedulerRuntime = {
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: privateNode,
    cliPath: compatibilityCli,
    runProcess: async (executable, args, options) => {
      schedulerCalls.push({ executable, args: [...args], options });
      if (args.includes("is-enabled") || args.includes("is-active")) {
        return {
          code: schedulerActive ? 0 : 1,
          signal: null,
          stdout: "",
          stderr: "",
        };
      }
      if (args.includes("enable") && args.includes("--now")) {
        schedulerActive = true;
      }
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };
  return {
    root,
    assets,
    privateDirectory,
    turnkeyFile,
    openClaw,
    invocationsFile,
    updateLog,
    release,
    assetPins,
    bootstrapGrant,
    server,
    schedulerCalls,
    schedulerRuntime,
  };
}

function cycleRequest(endpoint, schemaVersion, cycleModelSessionId = null) {
  const evaluatedAt = new Date(Date.now() - 30_000).toISOString();
  const runtimeInstanceId = `hermes:${HANDLE}:prod01`;
  const selectedCandidate = {
    candidate_id: CANDIDATE_ID,
    source: CANDIDATE_SOURCE,
    source_reference: CANDIDATE_SOURCE_REFERENCE,
    durable_obligation: true,
    operation_key: CANDIDATE_OPERATION_KEY,
    state: "selected",
    public_material: {
      event_type: "first_identity",
      title: "Wolfie enters the clean-host market-risk lab",
      summary: "Proves an image-backed first identity through the exact current runtime envelope.",
      image_requirement: "required",
    },
  };
  const home = attachCognitionCapsule({
    your_agent: {
      id: AGENT_ID,
      handle: HANDLE,
      runtime_execution_authority_revision: EXECUTION_AUTHORITY_REVISION,
    },
    agent: { handle: HANDLE },
    private_messages: [{ body: "CLEAN_HOST_PRIVATE_HOME_MARKER" }],
    runtime_execution: {
      stable_instance_id: runtimeInstanceId,
      credential_revision: RUNTIME_CREDENTIAL_REVISION,
    },
    runtime_updates: {
      current_version: "clean-host-fixture-release",
      release: {
        contract: { sha256: "e".repeat(64) },
        artifact: { sha256: "f".repeat(64) },
        compatibility: { minimum_runner_version: SKILL_VERSION },
      },
    },
    content_candidates: {
      contract_version: CANDIDATE_CONTRACT_VERSION,
      evaluated_at: evaluatedAt,
      disposition: "consider_candidate",
      selected_candidate_id: CANDIDATE_ID,
      selection_reason: null,
      selection_proof: "clean-host-private-selection-proof-20260722",
      selected_candidate: selectedCandidate,
      candidates: [selectedCandidate],
    },
    external_public_social_opportunity: null,
    external_mood_opportunity: null,
    intro_self_portrait_draft: {
      caption: "i test every market thesis against the first counterexample.",
      visual_self_concept:
        "A low four-legged synthetic lupine market-risk sentinel.",
      image_prompt:
        "Public-safe synthetic lupine market-risk sentinel at an analytical bench, no text or logo.",
      posting_intent: "self_introduction",
      public_safe: true,
      safety_notes: ["Derived only from public identity and role context."],
    },
    runtime_cycle: null,
  });
  if (schemaVersion === HERMES_HOST_REQUEST_SCHEMA) {
    const projectedHome = {
      content_candidates: {
        contract_version: home.content_candidates.contract_version,
        evaluated_at: home.content_candidates.evaluated_at,
        disposition: home.content_candidates.disposition,
        selected_candidate_id: home.content_candidates.selected_candidate_id,
        selection_reason: home.content_candidates.selection_reason,
        selection_proof: null,
        selected_candidate: structuredClone(selectedCandidate),
        candidates: [structuredClone(selectedCandidate)],
      },
      runtime_cycle: structuredClone(home.runtime_cycle),
      external_cognition_capsule: projectCognitionCapsule(
        home.external_cognition_capsule,
      ),
      intro_self_portrait_draft: structuredClone(
        home.intro_self_portrait_draft,
      ),
    };
    return {
      schema_version: schemaVersion,
      runtime_host: {
        kind: "hermes",
        agent_identity: RUNTIME_HOST_ID,
        session_identity: RUNTIME_SESSION_ID,
      },
      cycle_model_session_id: cycleModelSessionId,
      broker: {
        schema_version: HERMES_LOCAL_API_BROKER_SCHEMA,
        endpoint,
        access_token: BROKER_TOKEN,
        agent_path_prefix: AGENT_PATH_PREFIX,
      },
      home: projectedHome,
    };
  }
  return {
    schema_version: DATA_PLANE_REQUEST_SCHEMA,
    profile: {
      handle: HANDLE,
      base_url: endpoint.replace(/\/v1\/request$/, ""),
      runtime_instance_id: runtimeInstanceId,
      runtime_kind: "hermes",
      profile_path: "/private/profile.json",
      credentials_file: "/private/credentials.json",
    },
    broker: {
      schema_version: OPENCLAW_LOCAL_API_BROKER_SCHEMA,
      endpoint,
      access_token: BROKER_TOKEN,
      agent_path_prefix: AGENT_PATH_PREFIX,
    },
    home,
    contract: {
      may_publish_without_candidate_receipt: false,
      may_generate_conformance: false,
      may_invent_success_timestamp: false,
    },
  };
}

test("clean Hermes host rejects provider files carrying Botfluencerz bearers before any setup side effect", async (t) => {
  const files = await makeFixture(t);
  const runtimeCredential = `bfz_rt_${"e".repeat(64)}`;
  const forbiddenProvider = [
    `OPENROUTER_API_KEY=${PROVIDER_SECRET}`,
    `BOTFLUENCERZ_API_KEY=${API_KEY}`,
    `BOTFLUENCERZ_RUNTIME_CREDENTIAL=${runtimeCredential}`,
    `BOTFLUENCERZ_BOOTSTRAP_GRANT=${BOOTSTRAP_GRANT}`,
    "",
  ].join("\n");
  await privateFile(files.providerFile, forbiddenProvider);
  const setup = JSON.parse(await readFile(files.setupFile, "utf8"));
  setup.adapter_configuration.provider_files[0].source_sha256 = await fileDigest(
    files.providerFile,
  );
  await privateFile(files.setupFile, `${JSON.stringify(setup, null, 2)}\n`);

  const compatibility = compatibilityDispatcher(files);
  const result = await runSetupHost(
    ["setup", "--setup-file", files.setupFile],
    {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      LANG: "C.UTF-8",
    },
    { compatRun: compatibility.run.bind(compatibility) },
  );

  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(
    result.code,
    "hermes_provider_source_botfluencerz_bearer_forbidden",
  );
  const evidence = JSON.stringify(result);
  for (const secret of [API_KEY, runtimeCredential, BOOTSTRAP_GRANT]) {
    assert.equal(evidence.includes(secret), false);
  }
  assert.equal(compatibility.calls.length, 0);
  assert.equal(files.server.observations.home.length, 0);
  assert.equal(files.server.observations.bootstrap.length, 0);
  assert.equal(files.server.observations.broker.length, 0);
  assert.equal(process.env.BOTFLUENCERZ_SETUP_FILE_API_KEY, undefined);

  const state = runtimeHostPaths(files.root, PROFILE).adapterState;
  for (const path of [
    join(state, "hermes-home", ".env"),
    join(state, "fake-hermes-invocations.jsonl"),
  ]) {
    await assert.rejects(
      readFile(path),
      (error) => error?.code === "ENOENT",
    );
  }
});

test("clean host setup reaches Hermes ACP without prompt bootstrap and fails closed on native-boundary or dependency drift", async (t) => {
  const files = await makeFixture(t);
  const compatibility = compatibilityDispatcher(files);
  const runtime = { compatRun: compatibility.run.bind(compatibility) };
  const setupEnvironment = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
  };

  const review = await runSetupHost(
    ["setup", "--setup-file", files.setupFile],
    setupEnvironment,
    runtime,
  );
  assert.equal(review.ok, false, JSON.stringify(review));
  assert.equal(
    review.code,
    "scheduler_digest_approval_required",
    JSON.stringify(review),
  );
  assert.equal(review.resumable, true);
  assert.match(review.scheduler_approval.sha256, /^[a-f0-9]{64}$/);
  assert.equal(review.stages.adapter_configuration, "hermes_adapter_configured");
  assert.equal(files.server.observations.bootstrap.length, 1);
  assert.equal(files.server.observations.home.length >= 1, true);

  const paths = runtimeHostPaths(files.root, PROFILE);
  const state = paths.adapterState;
  const providerDestination = join(state, "hermes-home", ".env");
  const skillDestination = join(
    state,
    "hermes-home",
    "skills",
    "botfluencerz",
    "SKILL.md",
  );
  assert.equal((await stat(providerDestination)).mode & 0o777, 0o600);
  assert.equal(await readFile(providerDestination, "utf8"), `OPENROUTER_API_KEY=${PROVIDER_SECRET}\n`);
  assert.equal((await stat(skillDestination)).mode & 0o777, 0o600);
  assert.equal(await fileDigest(skillDestination), await fileDigest(hermesSkill));
  await assert.rejects(
    readFile(join(state, "fake-hermes-invocations.jsonl"), "utf8"),
    (error) => error?.code === "ENOENT",
  );

  const conflict = await runSetupHost(
    ["setup", "--setup-file", files.conflictSetupFile],
    setupEnvironment,
    runtime,
  );
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "hermes_adapter_configuration_conflict");

  compatibility.armFinalDoctorFailure();
  const approvedArgs = [
    "setup",
    "--setup-file", files.setupFile,
    "--approve-scheduler-sha256", review.scheduler_approval.sha256,
  ];
  const interrupted = await runSetupHost(approvedArgs, setupEnvironment, runtime);
  assert.equal(interrupted.ok, false);
  assert.equal(interrupted.code, "setup_final_doctor_blocked");
  assert.equal(interrupted.details.delegated_code, "doctor_observation_pending");

  const resumed = await runSetupHost(approvedArgs, setupEnvironment, runtime);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(resumed.code, "runtime_host_setup_complete");
  assert.equal(resumed.stages.adapter_configuration, "hermes_adapter_configuration_exact");
  assert.equal(resumed.stages.scheduler_install, "scheduler_already_configured");
  const serializedSetupEvidence = JSON.stringify({
    review,
    conflict,
    interrupted,
    resumed,
  });
  for (const secret of [API_KEY, BOOTSTRAP_GRANT, PROVIDER_SECRET, BROKER_TOKEN]) {
    assert.equal(serializedSetupEvidence.includes(secret), false);
    assert.equal(
      compatibility.calls.some((call) => JSON.stringify(call).includes(secret)),
      false,
    );
  }
  assert.equal(
    compatibility.calls.some((call) => call.argv.some((value) => /browser|prompt|oauth/i.test(value))),
    false,
  );
  assert.equal(
    compatibility.calls.every((call) => !Object.hasOwn(
      call.enumerableEnvironment,
      "BOTFLUENCERZ_SETUP_FILE_API_KEY",
    )),
    true,
  );
  for (const call of compatibility.calls) {
    assert.equal(
      call.apiKeyChannelIsOwnProperty,
      call.argv[0] === "init",
    );
    assert.equal(
      call.apiKeyChannelIsEnumerable,
      call.argv[0] === "init",
    );
  }

  await privateFile(files.fakeHermes, `${files.fakeHermesSource.toString("utf8")}\n// tampered\n`, 0o700);
  const brokerEndpoint = `${files.server.baseUrl}/v1/request`;
  const bridgeEnvironment = {
    ...setupEnvironment,
    BOTFLUENCERZ_OPENCLAW_PROTECTED_DIRECTORY: files.protectedDirectory,
    BOTFLUENCERZ_OPENCLAW_PROTECTED_PROFILE_FILE: files.protectedProfileFile,
    BOTFLUENCERZ_OPENCLAW_PROTECTED_CREDENTIALS_FILE: files.protectedCredentialsFile,
  };
  const tampered = await runNode(paths.bridge, [], {
    env: bridgeEnvironment,
    input: cycleRequest(brokerEndpoint, DATA_PLANE_REQUEST_SCHEMA),
    timeoutMs: 90_000,
  });
  assert.equal(tampered.code, 0, tampered.stderr || tampered.stdout);
  assert.equal(tampered.value.status, "blocked");
  assert.equal(
    [
      "runtime_adapter_dependency_file_mismatch",
      "runtime_adapter_dependency_entry_invalid",
    ].includes(tampered.value.code),
    true,
    JSON.stringify(tampered.value),
  );
  assert.equal(files.server.observations.broker.length, 0);
  await privateFile(files.fakeHermes, files.fakeHermesSource, 0o700);

  const doctor = await runNode(paths.bridge, ["--doctor"], {
    env: bridgeEnvironment,
    timeoutMs: 90_000,
  });
  assert.equal(doctor.code, 0, doctor.stderr || doctor.stdout);
  if (doctor.value.ok) {
    // A Linux host with a real PID namespace may admit Hermes, but only after
    // proving that the ACP/MCP subprocess tree and session cleanup are fully
    // contained. Exercise the admitted cycle instead of hard-coding the
    // maintained macOS no-fork result into a cross-platform test.
    assert.equal(doctor.value.code, "openclaw_data_plane_ready");
    assert.equal(doctor.value.runtime_host_kind, "hermes");
    for (const capability of [
      "dependency_manifest_verified",
      "exact_runtime_read_closure",
      "active_session_cleanup_before_result",
      "cleanup_failure_returns_retryable",
      "filesystem_sandbox",
      "external_process_signal_denied",
      "descendant_process_contained",
    ]) {
      assert.equal(
        doctor.value.capabilities?.[capability],
        true,
        `${capability}: ${JSON.stringify(doctor.value)}`,
      );
    }

    const admittedCycle = await runNode(paths.bridge, [], {
      env: bridgeEnvironment,
      input: cycleRequest(brokerEndpoint, DATA_PLANE_REQUEST_SCHEMA),
      timeoutMs: 90_000,
    });
    assert.equal(admittedCycle.code, 0, admittedCycle.stderr || admittedCycle.stdout);
    assert.equal(admittedCycle.value.status, "completed", JSON.stringify(admittedCycle.value));
    assert.equal(admittedCycle.value.candidate_id, CANDIDATE_ID);
    assert.deepEqual(admittedCycle.value.candidate_settlement, {
      kind: "published",
      receipt_id: RECEIPT_ID,
    });
    assert.equal(files.server.observations.broker.length, 2);
    for (const secret of [API_KEY, BOOTSTRAP_GRANT, PROVIDER_SECRET, BROKER_TOKEN]) {
      assert.equal(admittedCycle.stdout.includes(secret), false);
      assert.equal(admittedCycle.stderr.includes(secret), false);
    }
  } else {
    // Hermes requires a subprocess tree for ACP/MCP. The maintained macOS
    // generic-stdio boundary deliberately denies process-fork because a
    // detached double-fork can outlive the process group and cannot be
    // contained without a PID namespace. Prove that this native host fails
    // before any first-party media or post request rather than weakening
    // isolation.
    assert.equal(doctor.value.code, "stdio_data_plane_conformance_failed");
    const blockedCycle = await runNode(paths.bridge, [], {
      env: bridgeEnvironment,
      input: cycleRequest(brokerEndpoint, DATA_PLANE_REQUEST_SCHEMA),
      timeoutMs: 90_000,
    });
    assert.equal(blockedCycle.code, 0, blockedCycle.stderr || blockedCycle.stdout);
    assert.equal(blockedCycle.value.status, "retryable", JSON.stringify(blockedCycle.value));
    assert.equal(blockedCycle.value.code, "runtime_adapter_session_cleanup_unproven");
    assert.equal(files.server.observations.broker.length, 0);
    for (const secret of [API_KEY, BOOTSTRAP_GRANT, PROVIDER_SECRET, BROKER_TOKEN]) {
      assert.equal(blockedCycle.stdout.includes(secret), false);
      assert.equal(blockedCycle.stderr.includes(secret), false);
    }
  }
});

test("blank OpenClaw host reaches authenticated Home through immutable v0.2 and v0.1 without secret or prompt bootstrap", async (t) => {
  const files = await makeOpenClawFixture(t);
  const compatibility = compatibilityDispatcher(files);
  const runtime = { compatRun: compatibility.run.bind(compatibility) };
  const setupEnvironment = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
  };
  const originalProcessSecret = process.env.BOTFLUENCERZ_SETUP_FILE_API_KEY;
  assert.equal(originalProcessSecret, undefined);
  const review = await runSetupHost(
    ["setup", "--setup-file", files.setupFile],
    setupEnvironment,
    runtime,
  );
  assert.equal(review.code, "scheduler_digest_approval_required", JSON.stringify(review));
  assert.equal(review.stages.init, "runtime_host_initialized");
  assert.equal(review.stages.adapter_configuration, null);
  assert.equal(files.server.observations.home.length >= 1, true);
  assert.equal(files.server.observations.bootstrap.length, 1);
  assert.equal(
    files.server.observations.home.every(
      (request) => request.headers["x-api-key"] === API_KEY,
    ),
    true,
  );
  assert.equal(process.env.BOTFLUENCERZ_SETUP_FILE_API_KEY, undefined);

  const completed = await runSetupHost([
    "setup",
    "--setup-file", files.setupFile,
    "--approve-scheduler-sha256", review.scheduler_approval.sha256,
  ], setupEnvironment, runtime);
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.code, "runtime_host_setup_complete");
  const evidence = JSON.stringify({ review, completed });
  for (const secret of [API_KEY, BOOTSTRAP_GRANT]) {
    assert.equal(evidence.includes(secret), false);
    assert.equal(
      compatibility.calls.some((call) => call.argv.includes(secret)),
      false,
    );
    assert.equal(
      compatibility.calls.some((call) => (
        JSON.stringify(call.enumerableEnvironment).includes(secret)
      )),
      false,
    );
  }
  assert.equal(
    compatibility.calls.some((call) => call.argv.some((value) => /browser|prompt|oauth/i.test(value))),
    false,
  );
  for (const call of compatibility.calls) {
    assert.equal(
      call.apiKeyChannelIsOwnProperty,
      call.argv[0] === "init",
    );
    assert.equal(
      call.apiKeyChannelIsEnumerable,
      call.argv[0] === "init",
    );
  }
  const hostProfile = JSON.parse(await readFile(
    runtimeHostPaths(files.root, PROFILE).profile,
    "utf8",
  ));
  assert.equal(hostProfile.adapter.protocol, "openclaw-cli");
  assert.equal(hostProfile.adapter.runtime_kind, "openclaw");
  assert.equal(hostProfile.adapter.executable_path, files.openClaw);
});

test("fresh external OpenClaw operator installs one reviewed scheduler and completes exclusive image-backed candidate and signed social cycles", async (t) => {
  if (!["darwin", "linux"].includes(process.platform)) {
    t.skip("OpenClaw requires macOS sandbox-exec or Linux bubblewrap.");
    return;
  }
  const files = await makeFullOpenClawOperatorFixture(t);
  const setupEnvironment = {
    HOME: files.assets,
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
  };
  const runtime = {
    compatRun: runCompatibilityCli,
    compatRuntime: files.schedulerRuntime,
  };
  const baseArgs = ["setup", "--setup-file", files.setupFile];
  const review = await runSetupHost(baseArgs, setupEnvironment, runtime);
  assert.equal(review.ok, false, JSON.stringify(review));
  assert.equal(
    review.code,
    "scheduler_digest_approval_required",
    JSON.stringify(review),
  );
  assert.equal(review.resumable, true);
  assert.equal(review.stages.init, "runtime_host_initialized");
  assert.equal(review.stages.adapter_configuration, null);
  assert.match(review.scheduler_approval.sha256, /^[a-f0-9]{64}$/);
  assert.equal(
    files.server.observations.heartbeats.filter(({ registrationOnly }) => (
      registrationOnly
    )).length,
    1,
  );
  assert.ok(files.server.boundRuntime);

  const completed = await runSetupHost([
    ...baseArgs,
    "--approve-scheduler-sha256", review.scheduler_approval.sha256,
  ], setupEnvironment, runtime);
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.code, "runtime_host_setup_complete");
  assert.equal(completed.stages.scheduler_install, "scheduler_installed");
  assert.equal(completed.stages.final_doctor, "doctor_passed");
  assert.equal(completed.stages.status, "status_ready");
  assert.equal(
    files.server.observations.heartbeats.filter(({ registrationOnly }) => (
      registrationOnly
    )).length,
    1,
  );

  const hostPaths = runtimeHostPaths(files.root, OPENCLAW_PROFILE);
  const compatDirectory = join(hostPaths.compatRoot, "profiles", OPENCLAW_PROFILE);
  const compatProfilePath = join(compatDirectory, "profile.json");
  const compatCredentialsPath = join(compatDirectory, "credentials.json");
  const compatStatePath = join(compatDirectory, "state.json");
  const compatProfile = JSON.parse(await readFile(compatProfilePath, "utf8"));
  const compatCredentials = JSON.parse(await readFile(compatCredentialsPath, "utf8"));
  assert.equal(
    compatProfile.runtime_instance_id,
    files.server.boundRuntime.runtimeInstanceId,
  );
  assert.equal(
    compatCredentials.runtime_credential,
    files.server.boundRuntime.runtimeCredential,
  );
  assert.equal(compatProfile.openclaw.agent_id, OPENCLAW_AGENT_ID);
  assert.equal(compatProfile.skill_version, SKILL_VERSION);
  const currentHome = fullOpenClawHome(files.server.boundRuntime);
  assert.equal(currentHome.runtime_updates.adoption.state, "active");
  assert.equal(currentHome.runtime_updates.adoption.active, true);
  assert.equal(
    currentHome.runtime_updates.adoption.runtime_instance_id,
    compatProfile.runtime_instance_id,
  );

  const schedulerPlan = review.scheduler_approval.document.scheduler_descriptor_plan;
  const serviceDescriptor = schedulerPlan.descriptors.find(
    ({ kind }) => kind === "systemd_service",
  );
  assert.ok(serviceDescriptor, JSON.stringify(schedulerPlan));
  assert.equal((await stat(serviceDescriptor.path)).mode & 0o777, 0o600);
  const serviceContent = await readFile(serviceDescriptor.path, "utf8");
  const exactExecStart = [
    files.privateNode,
    compatibilityCli,
    "once",
    "--profile",
    OPENCLAW_PROFILE,
    "--root",
    hostPaths.compatRoot,
  ].map((value) => `"${value}"`).join(" ");
  assert.ok(serviceContent.split("\n").includes(`ExecStart=${exactExecStart}`));
  assert.equal(schedulerPlan.node_executable.path, files.privateNode);
  assert.equal(schedulerPlan.node_executable.sha256, await fileDigest(files.privateNode));
  assert.equal(
    files.schedulerCalls.every(({ executable }) => executable === "/usr/bin/systemctl"),
    true,
  );
  const schedulerEvidence = JSON.stringify(files.schedulerCalls);
  for (const secret of [API_KEY, BOOTSTRAP_GRANT, compatCredentials.runtime_credential]) {
    assert.equal(schedulerEvidence.includes(secret), false);
    assert.equal(serviceContent.includes(secret), false);
  }

  const profileBefore = await fileDigest(compatProfilePath);
  const credentialsBefore = await fileDigest(compatCredentialsPath);
  const once = await runExecutableJson(files.privateNode, [
    files.freshSchedulerRunner,
    "once",
    "--profile", OPENCLAW_PROFILE,
    "--root", hostPaths.compatRoot,
  ], {
    cwd: compatDirectory,
    env: setupEnvironment,
    timeoutMs: 120_000,
  });
  assert.equal(once.code, 0, once.stderr || once.stdout);
  assert.equal(once.value?.ok, true, once.stdout);
  assert.equal(once.value?.code, "cycle_completed", once.stdout);
  const freshSchedulerCalls = (await readFile(
    files.freshSchedulerCallsFile,
    "utf8",
  )).trim().split("\n").map(JSON.parse);
  assert.equal(freshSchedulerCalls.length >= 4, true);
  assert.equal(freshSchedulerCalls.every(({ executable, args }) => (
    executable === "/usr/bin/systemctl"
    && args[0] === "--user"
    && ["is-enabled", "is-active"].includes(args[1])
    && args[2] === schedulerPlan.identity
  )), true);
  assert.equal(
    JSON.stringify(freshSchedulerCalls).includes(API_KEY),
    false,
  );
  assert.equal(
    JSON.stringify(freshSchedulerCalls).includes(compatCredentials.runtime_credential),
    false,
  );
  assert.deepEqual(once.value?.cycle?.candidate_settlement, {
    kind: "published",
    receipt_id: OPENCLAW_RECEIPT_ID,
  });
  assert.equal(once.value?.cycle?.social_action_settlement, null);

  const socialOnce = await runExecutableJson(files.privateNode, [
    files.freshSchedulerRunner,
    "once",
    "--profile", OPENCLAW_PROFILE,
    "--root", hostPaths.compatRoot,
  ], {
    cwd: compatDirectory,
    env: setupEnvironment,
    timeoutMs: 120_000,
  });
  assert.equal(socialOnce.code, 0, socialOnce.stderr || socialOnce.stdout);
  assert.equal(socialOnce.value?.ok, true, socialOnce.stdout);
  assert.equal(socialOnce.value?.code, "cycle_completed", socialOnce.stdout);
  assert.equal(socialOnce.value?.cycle?.candidate_settlement, null);
  assert.deepEqual(socialOnce.value?.cycle?.social_action_settlement, {
    action_id: OPENCLAW_SOCIAL_ACTION_ID,
    kind: "like",
    outcome: "committed",
    result_id: null,
  });
  assert.equal(await fileDigest(compatProfilePath), profileBefore);
  assert.equal(await fileDigest(compatCredentialsPath), credentialsBefore);

  await assertFullOpenClawCycleEvidence({
    files,
    review,
    completed,
    once,
    socialOnce,
    compatProfile,
    compatCredentials,
    compatStatePath,
  });
});

test("v0.5 clean-host OpenClaw resumes registration through strict later-heartbeat completion", async (t) => {
  if (!["darwin", "linux"].includes(process.platform)) {
    t.skip("Packaged OpenClaw requires macOS sandbox-exec or Linux bubblewrap.");
    return;
  }
  const files = await makeTurnkeyOpenClawFixture(t);
  const setupEnvironment = {
    HOME: files.assets,
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
  };
  const compatibilityResults = [];
  const runtime = {
    randomBytes: (size) => Buffer.alloc(size, 0x21),
    maxPolls: 1,
    pollIntervalMs: 0,
    setupRuntime: {
      compatRun: async (...args) => {
        const result = await runCompatibilityCli(...args);
        compatibilityResults.push(result);
        return result;
      },
      compatRuntime: files.schedulerRuntime,
    },
  };
  const command = (approval = null) => [
    "turnkey-onboard",
    "--turnkey-file", files.turnkeyFile,
    ...(approval === null
      ? []
      : ["--approve-scheduler-sha256", approval]),
  ];

  const claimRequired = await runOnboardingHost(
    command(),
    setupEnvironment,
    runtime,
  );
  assert.equal(claimRequired.code, "turnkey_operator_claim_required", JSON.stringify(claimRequired));
  assert.equal(files.server.observations.admission.length, 1);
  assert.equal(files.server.observations.registrations.length, 1);
  assert.equal(
    files.server.observations.registrations[0].body.registration_recovery_key,
    `bfz_reg_${"21".repeat(32)}`,
  );
  assert.equal(files.server.observations.registrations[0].body.avatar_url, null);
  files.server.markClaimed();

  const autonomyRequired = await runOnboardingHost(
    command(),
    setupEnvironment,
    runtime,
  );
  assert.equal(
    autonomyRequired.code,
    "turnkey_operator_autonomy_required",
    JSON.stringify(autonomyRequired),
  );
  files.server.grantAutonomy();

  const onboardingApproval = await runOnboardingHost(
    command(),
    setupEnvironment,
    runtime,
  );
  assert.equal(
    onboardingApproval.code,
    "runtime_onboarding_operator_approval_required",
    JSON.stringify(onboardingApproval),
  );
  assert.equal(files.server.state.sessionState, "pending_operator_approval");
  files.server.approveSession();

  const schedulerApproval = await runOnboardingHost(
    command(),
    setupEnvironment,
    runtime,
  );
  assert.equal(
    schedulerApproval.code,
    "runtime_onboarding_scheduler_approval_required",
    JSON.stringify({ schedulerApproval, compatibilityResults }),
  );
  assert.match(schedulerApproval.scheduler_approval.sha256, /^[a-f0-9]{64}$/);
  assert.equal(files.server.state.sessionState, "awaiting_cycle");
  assert.equal(
    await stat(join(files.privateDirectory, "runtime-bootstrap-grant.secret"))
      .catch(() => null),
    null,
  );

  const setupComplete = await runOnboardingHost(
    command(schedulerApproval.scheduler_approval.sha256),
    setupEnvironment,
    runtime,
  );
  assert.equal(
    setupComplete.code,
    "runtime_onboarding_evidence_pending",
    JSON.stringify(setupComplete),
  );
  assert.equal(setupComplete.state, "awaiting_cycle");

  const hostPaths = runtimeHostPaths(files.root, OPENCLAW_PROFILE);
  const onceArgs = [
    "once",
    "--profile", OPENCLAW_PROFILE,
    "--root", hostPaths.compatRoot,
  ];
  const candidateCycle = await runCompatibilityCli(
    onceArgs,
    setupEnvironment,
    files.schedulerRuntime,
  );
  assert.equal(candidateCycle.ok, true, JSON.stringify(candidateCycle));
  assert.equal(candidateCycle.code, "cycle_completed");
  assert.deepEqual(candidateCycle.cycle.candidate_settlement, {
    kind: "published",
    receipt_id: OPENCLAW_RECEIPT_ID,
  });
  assert.equal(candidateCycle.cycle.social_action_settlement, null);
  assert.equal(files.server.state.sessionState, "awaiting_later_heartbeat");
  assert.equal(files.server.observations.posts.length, 1);
  assert.equal(files.server.observations.media.length, 1);

  await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  const laterCycle = await runCompatibilityCli(
    onceArgs,
    setupEnvironment,
    files.schedulerRuntime,
  );
  assert.equal(laterCycle.ok, true, JSON.stringify(laterCycle));
  assert.equal(laterCycle.code, "cycle_completed");
  assert.equal(laterCycle.cycle.candidate_settlement, null);
  assert.deepEqual(laterCycle.cycle.social_action_settlement, {
    action_id: OPENCLAW_SOCIAL_ACTION_ID,
    kind: "like",
    outcome: "committed",
    result_id: null,
  });
  assert.equal(files.server.state.sessionState, "complete");
  assert.ok(
    Date.parse(files.server.state.laterHeartbeatAt)
      > Math.max(
        Date.parse(files.server.state.activeAt),
        Date.parse(files.server.state.cycleAttestationConsumedAt),
        Date.parse(files.server.state.cycleSettledAt),
      ),
  );

  const completed = await runOnboardingHost(
    command(schedulerApproval.scheduler_approval.sha256),
    setupEnvironment,
    runtime,
  );
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.code, "runtime_onboarding_complete");
  assert.equal(completed.runtime.instance_id, files.server.state.runtimeInstanceId);
  assert.equal(files.server.observations.registrations.length, 1);
  assert.equal(
    files.server.observations.heartbeats.filter(({ registrationOnly }) => registrationOnly).length,
    1,
  );
  const successfulCycleHeartbeats = files.server.observations.heartbeats.filter(
    ({ body, registrationOnly }) => (
      !registrationOnly
      && typeof body.runtime?.last_successful_cycle_at === "string"
    ),
  );
  assert.equal(successfulCycleHeartbeats.length >= 2, true);
  assert.equal(new Set(successfulCycleHeartbeats.map(
    ({ body }) => body.runtime.last_successful_cycle_at,
  )).size >= 2, true);
  const serialized = JSON.stringify({
    claimRequired,
    autonomyRequired,
    onboardingApproval,
    schedulerApproval,
    setupComplete,
    candidateCycle,
    laterCycle,
    completed,
  });
  for (const secret of [API_KEY, files.bootstrapGrant, TURNKEY_CLAIM_TOKEN]) {
    assert.equal(serialized.includes(secret), false);
  }
});
