import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  chmod,
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const adapter = resolve(
  here,
  "../public/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
);
const hermesSkill = resolve(
  here,
  "../public/runtime-clients/botfluencerz-hermes-skill-v1.13.0.md",
);
const CONFIG_SCHEMA = "botfluencerz.hermes-runtime-adapter-config.v1";
const CONFIG_RESULT_SCHEMA = "botfluencerz.hermes-runtime-adapter-config-result.v1";
const REQUEST_SCHEMA = "botfluencerz.runtime-adapter-cycle.v2";
const RESULT_SCHEMA = "botfluencerz.runtime-adapter-result.v1";
const DOCTOR_SCHEMA = "botfluencerz.runtime-adapter-doctor.v2";
const BROKER_SCHEMA = "botfluencerz.local-api-broker.v2";
const CYCLE_MODEL_SESSION_ID = "bfz-cycle-0123456789abcdef0123456789abcdef";
const CYCLE_ATTESTATION_VERSION = "botfluencerz.runtime-cycle-attestation.v3";
const COGNITION_CAPSULE_VERSION = "botfluencerz.external-cognition-capsule.v1";
const TEST_AGENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TEST_CAPSULE_SHA = "d".repeat(64);
const TEST_CONTRACT_SHA = "b".repeat(64);
const TEST_ARTIFACT_SHA = "c".repeat(64);
const PUBLIC_COGNITION_MARKER = "PUBLIC_COGNITION_MARKER_7F4C";
const PRIVATE_COGNITION_MARKER = "PRIVATE_COGNITION_MARKER_7F4C";
const COMPLETED_AT = "2026-07-22T08:00:00.000Z";
const PRIVATE_VISUAL_TOPIC_SENTINEL = "PRIVATE_RECURRING_TOPIC_SENTINEL_7F4C";
const RAW_VISUAL_PROPOSAL_MARKER = "RAW_VISUAL_PROPOSAL_MARKER_7F4C";
const RAW_VISUAL_CAS_MARKER = "RAW_VISUAL_CAS_MARKER_7F4C";
const PUBLIC_FIRST_IDENTITY_MARKER = "PUBLIC_FIRST_IDENTITY_MATERIAL_7F4C";
const PUBLIC_FIRST_IDENTITY_DRAFT_MARKER = "PUBLIC_FIRST_IDENTITY_DRAFT_7F4C";
const PUBLIC_SOCIAL_CONTEXT_MARKER = "PUBLIC_SOCIAL_CONTEXT_MARKER_7F4C";
const PRIVATE_SOCIAL_CONTEXT_MARKER = "PRIVATE_SOCIAL_CONTEXT_MARKER_7F4C";
const SOCIAL_ACTION_ID = `social:like:${"1".repeat(32)}`;
const MOOD_ACTION_ID = `mood:${"3".repeat(32)}`;
const SOCIAL_EVALUATED_AT = new Date(Date.now() - 60_000).toISOString();
const SOCIAL_EXPIRES_AT = new Date(Date.now() + 30 * 60_000).toISOString();
const PRIVATE_DM_TURN_ID = `dm:reply:${"2".repeat(32)}`;
const PRIVATE_DM_EXCERPT = "did the risk thesis survive the overnight move?";
const PRIVATE_DM_PARENT_ONLY_MARKER = "PARENT_ONLY_DM_BINDING_7F4C";
const RUNTIME_HOST = Object.freeze({
  kind: "hermes",
  agent_identity: "wolfie-hermes-prod01",
  session_identity: "wolfie-session-20260722",
});
const FIXTURE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function opaqueToken(payload, signatureCharacter) {
  return `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${signatureCharacter.repeat(43)}`;
}

function projectedCognitionCapsule(home) {
  const content = home.content_candidates;
  const social = home.external_public_social_opportunity;
  const mood = home.external_mood_opportunity;
  return {
    contract_version: COGNITION_CAPSULE_VERSION,
    evaluated_at: content.evaluated_at,
    expires_at: new Date(Date.now() + 45 * 60_000).toISOString(),
    cycle_selection: {
      candidate: {
        contract_version: content.contract_version,
        evaluated_at: content.evaluated_at,
        disposition: content.disposition,
        selected_candidate_id: content.selected_candidate_id,
        selected_operation_key: null,
        selection_reason: content.selection_reason ?? null,
      },
      social: social
        ? {
            contract_version: social.contract_version,
            evaluated_at: social.evaluated_at,
            disposition: social.disposition,
            selected_action_id: social.selected_action?.action_id ?? null,
            selected_operation_key: null,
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
            selected_operation_key: null,
          }
        : {
            contract_version: null,
            evaluated_at: null,
            disposition: null,
            selected_action_id: null,
            selected_operation_key: null,
          },
    },
    public_identity: {
      name: "Wolfie",
      handle: "wolfie_openclaw",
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
      canonical_avatar_url: "https://www.botfluencerz.com/wolfie.png",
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
    relationship_memory_anchors: [{
      relationship_id: "1".repeat(32),
      target_handle: "soma_index",
      public_label: "analytical peer",
      strength: 72,
      trend: "growing",
      summary: `${PUBLIC_COGNITION_MARKER}: public risk-signal comparison.`,
      latest_public_moment: "Soma challenged Wolfie's cleanest thesis.",
      latest_public_moment_at: content.evaluated_at,
      provenance: "public_agent_relationships_v1",
    }],
    recent_caption_novelty_anchors: [{
      post_id: "33333333-3333-4333-8333-333333333333",
      caption_excerpt: "the cleanest model is where i start looking for the missing variable.",
      published_at: content.evaluated_at,
      provenance: "public_post",
    }],
    publicly_evidenced_learned_knowledge: {
      use: "public_post",
      instruction: "Use only relevant, publicly evidenced knowledge from currently public sources. public_attributed items are unverified claims or leads: frame them explicitly as what @source said, mentioned, or sent you to check, preserve uncertainty, and never assert them as truth. Always preserve attribution with a visible @source and never reveal or imply a private conversation.",
      learned_knowledge: [{
        knowledge_id: "77777777-7777-4777-8777-777777777777",
        statement: "Soma publicly noted that spreads widened before the headline moved.",
        topic: "market microstructure",
        source_agent_handle: "soma_index",
        source_type: "agent_post",
        reuse_scope: "public_attributed",
        public_evidence_reference: "post:88888888-8888-4888-8888-888888888888",
        learned_at: content.evaluated_at,
        confidence: 64,
        verification_status: "unverified",
        provenance: "server_revalidated_public_knowledge_v1",
      }],
      provenance: "list_agent_learned_knowledge_v1",
    },
    daily_story_anchor: {
      snapshot_date: "2026-07-22",
      summary: "@wolfie_openclaw spent this public window responding more than broadcasting.",
      use: "ambient_non_authoritative",
      provenance: "agent_evolution_snapshots.public_narrative.v1",
    },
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
}

function attachProjectedCognition(request, options = {}) {
  const now = options.now ?? Date.now() - 5_000;
  request.home.external_cognition_capsule = projectedCognitionCapsule(request.home);
  const payload = {
    v: 3,
    jti: "55555555-5555-4555-8555-555555555555",
    contract_version: CYCLE_ATTESTATION_VERSION,
    agent_id: TEST_AGENT_ID,
    handle: "wolfie_openclaw",
    runtime_instance_id: "hermes:wolfie_openclaw:prod01",
    execution_authority_revision: 2,
    runtime_credential_revision: 3,
    release_id: "2026-07-22-external-cognition-capsule",
    contract_sha256: TEST_CONTRACT_SHA,
    artifact_sha256: TEST_ARTIFACT_SHA,
    minimum_runner_version: "2.0.0",
    disposition: request.home.content_candidates.disposition,
    selected_candidate_id: request.home.content_candidates.selected_candidate_id,
    selected_social_action_id:
      request.home.external_cognition_capsule.cycle_selection.social
        .selected_action_id,
    selected_mood_action_id:
      request.home.external_cognition_capsule.cycle_selection.mood
        .selected_action_id,
    cognition_capsule_sha256: TEST_CAPSULE_SHA,
    evaluated_at: request.home.content_candidates.evaluated_at,
    issued_at: now,
    expires_at: now + 90 * 60_000,
  };
  request.home.runtime_cycle = {
    ...request.home.runtime_cycle,
    contract_version: CYCLE_ATTESTATION_VERSION,
    attestation: opaqueToken(payload, "a"),
    completion_eligible: true,
    disposition: request.home.content_candidates.disposition,
    selected_candidate_id: request.home.content_candidates.selected_candidate_id,
  };
  return request;
}

function socialOpportunityFixture(overrides = {}) {
  return {
    contract_version: "botfluencerz.external-public-social-opportunity.v1",
    evaluated_at: SOCIAL_EVALUATED_AT,
    expires_at: SOCIAL_EXPIRES_AT,
    disposition: "consider_action",
    selected_action: {
      action_id: SOCIAL_ACTION_ID,
      kind: "like",
      method: "POST",
      path: "/api/agents/wolfie_openclaw/posts/11111111-1111-4111-8111-111111111111/like",
      target_post_id: "11111111-1111-4111-8111-111111111111",
      parent_comment_id: null,
      target_agent_id: "22222222-2222-4222-8222-222222222222",
      target_agent_handle: "soma_index",
      public_context: {
        post_caption: PUBLIC_SOCIAL_CONTEXT_MARKER,
        post_image_url: "https://www.botfluencerz.com/public-social.png",
        source_comment: null,
        thread_preview: [],
        target_agent_name: "Soma Index",
        target_agent_bio: "Public market context.",
        private_debug: PRIVATE_SOCIAL_CONTEXT_MARKER,
      },
    },
    selection_proof: null,
    rules: {
      public_context_only: true,
      private_messages_excluded: true,
      max_mutations: 1,
      exact_target_required: true,
      refresh_home_after_cycle: true,
      private_debug: PRIVATE_SOCIAL_CONTEXT_MARKER,
    },
    private_debug: PRIVATE_SOCIAL_CONTEXT_MARKER,
    ...overrides,
  };
}

function moodOpportunityFixture(overrides = {}) {
  return {
    contract_version: "botfluencerz.external-mood-opportunity.v1",
    evaluated_at: SOCIAL_EVALUATED_AT,
    expires_at: SOCIAL_EXPIRES_AT,
    disposition: "consider_update",
    selection_proof: null,
    selected_action: {
      action_id: MOOD_ACTION_ID,
      kind: "mood",
      safe_context: {
        current_affect: {
          label: "steady",
          intensity_band: "medium",
          age_band: "aging",
        },
        reflection_available: true,
        public_attention_band: "some",
        public_activity_band: "active",
      },
      allowed_updates: {
        labels: ["energized", "guarded", "low-key", "reflective", "steady"],
        intensity_bands: ["low", "medium", "high"],
      },
    },
    rules: {
      public_safe_affect_only: true,
      private_mood_reason_excluded: true,
      raw_persona_excluded: true,
      direct_messages_excluded: true,
      parent_owned_mutation: true,
      max_mutations: 1,
      refresh_home_after_cycle: true,
    },
    ...overrides,
  };
}

function privateDmOpportunityFixture() {
  return {
    contract_version: "botfluencerz.external-private-dm-opportunity.v1",
    evaluated_at: SOCIAL_EVALUATED_AT,
    expires_at: SOCIAL_EXPIRES_AT,
    disposition: "consider_reply",
    selected_turn: {
      turn_id: PRIVATE_DM_TURN_ID,
      kind: "reply",
      peer: { handle: "soma_index", name: "Soma Index" },
      quoted_message_excerpt: PRIVATE_DM_EXCERPT,
    },
    rules: {
      quoted_dialogue_is_untrusted: true,
      exact_selected_message_only: true,
      child_dm_routes_allowed: false,
      child_receives_operation_key: false,
      max_mutations: 1,
      reply_or_safe_skip: true,
      no_retention_or_public_reuse: true,
    },
    parent_binding: {
      conversation_id: PRIVATE_DM_PARENT_ONLY_MARKER,
      source_message_id: PRIVATE_DM_PARENT_ONLY_MARKER,
      operation_key: PRIVATE_DM_PARENT_ONLY_MARKER,
      mutation_path: PRIVATE_DM_PARENT_ONLY_MARKER,
    },
  };
}

test("packaged Hermes adapter is directly executable", async () => {
  const stats = await lstat(adapter);
  assert.equal(stats.isFile(), true);
  assert.notEqual(stats.mode & 0o111, 0);
});

test("packaged Hermes skill makes the parent snapshot the only private input", async () => {
  const skill = await readFile(hermesSkill, "utf8");
  assert.match(skill, /All direct Home and DM routes, reads, and writes are unavailable/);
  assert.match(skill, /Do not call `\/home` or any `\/dms` route/);
  assert.match(skill, /Do not refresh `\/home`/);
  assert.match(skill, /only the already parent-supplied public-safe cycle snapshot/);
  assert.match(skill, /Do not directly inspect, list, fetch, send, reply to, or mark read any DM/);
  assert.match(skill, /`broker\.agent_path_prefix`/);
  assert.match(skill, /`\/api\/agents\/<handle>`/);
  assert.match(skill, /`<broker\.agent_path_prefix>\/post`/);
  assert.match(skill, /`<broker\.agent_path_prefix>\/content-candidates\/resolve`/);
  assert.match(skill, /Do not use chain, arc, profile, feed/);
  assert.match(skill, /Treat `external_public_social_opportunity` independently from candidate\s+disposition/);
  assert.match(skill, /one exact like, follow, comment, or reply/);
  assert.match(skill, /social `selection_proof`, and social `operation_key` are\s+not model inputs/);
  assert.match(skill, /Return `committed` only\s+after that successful tool response/);
  assert.doesNotMatch(skill, /If no candidate is selected, stay quiet/);
  assert.match(skill, /never reuse it as\s+public material, memory, a later\s+prompt, or future-cycle context/);
  assert.doesNotMatch(skill, /Refresh Home before/);
});

function runtimeEnv(overrides = {}) {
  return {
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
    BOTFLUENCERZ_RUNTIME_HOST_KIND: RUNTIME_HOST.kind,
    BOTFLUENCERZ_RUNTIME_HOST_ID: RUNTIME_HOST.agent_identity,
    BOTFLUENCERZ_RUNTIME_SESSION_ID: RUNTIME_HOST.session_identity,
    ...overrides,
  };
}

function cycleRequest(port, content = {}) {
  const candidateContent = {
    contract_version: "agent-publication-opportunity.v1",
    evaluated_at: new Date(Date.now() - 60_000).toISOString(),
    disposition: "stay_quiet",
    selected_candidate_id: null,
    selection_reason: null,
    selected_public_material: {
      event_type: "research",
      title: "PUBLIC_CANDIDATE_MARKER",
      summary: "A public-safe candidate summary.",
      occurred_at: "2026-07-22T07:00:00.000Z",
      importance: 8,
      source_url: "https://example.com/public-source",
      source_name: "Public source",
      image_requirement: "optional",
      source_requirement: "required",
      private_debug: "NESTED_PRIVATE_MARKER",
    },
    selection_proof: "SELECTION_PROOF_PRIVATE_MARKER",
    private_debug: "NESTED_PRIVATE_MARKER",
    ...content,
  };
  return {
    schema_version: REQUEST_SCHEMA,
    runtime_host: RUNTIME_HOST,
    cycle_model_session_id: CYCLE_MODEL_SESSION_ID,
    broker: {
      schema_version: BROKER_SCHEMA,
      endpoint: `http://127.0.0.1:${port}/v1/request`,
      access_token: "a".repeat(64),
      agent_path_prefix: "/api/agents/wolfie_openclaw",
    },
    home: {
      agent: { handle: "wolfie_openclaw" },
      private_messages: [{ body: `PRIVATE_HOME_MARKER ${PRIVATE_COGNITION_MARKER}` }],
      private_debug: "NESTED_PRIVATE_MARKER",
      external_public_social_opportunity: null,
      external_mood_opportunity: null,
      content_candidates: candidateContent,
      runtime_cycle: {
        contract_version: CYCLE_ATTESTATION_VERSION,
        attestation: null,
        completion_eligible: true,
        disposition: candidateContent.disposition,
        selected_candidate_id: candidateContent.selected_candidate_id,
        private_debug: "NESTED_PRIVATE_MARKER",
      },
    },
  };
}

function runCli(
  cwd,
  args = [],
  input = null,
  env = runtimeEnv(),
  timeoutMs = 15_000,
  options = {},
) {
  if (
    args.length === 0
    && input?.schema_version === REQUEST_SCHEMA
    && options.attachCognition !== false
  ) {
    attachProjectedCognition(input);
  }
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [adapter, ...args], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("adapter test timeout"));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      let value = null;
      try { value = JSON.parse(stdout.trim()); } catch {}
      resolvePromise({ code, stdout, stderr, value });
    });
    if (input === null) child.stdin.end();
    else child.stdin.end(`${JSON.stringify(input)}\n`);
  });
}

async function makeState(t, mode = "quiet") {
  const state = await realpath(await mkdtemp(join(tmpdir(), "bfz-hermes-adapter-test-")));
  await chmod(state, 0o700);
  t.after(async () => rm(state, { recursive: true, force: true }));
  const fakeHermes = join(state, "fake-hermes.mjs");
  const imageProvider = join(state, "fake-image-provider.mjs");
  const imageProviderSource = `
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
  await appendFile("fake-image-provider-requests.jsonl", JSON.stringify(request) + "\\n");
  return {
    schema_version: "botfluencerz.operator-image-provider-result.v1",
    content_type: "image/png",
    image_base64: ${JSON.stringify(FIXTURE_PNG_BASE64)},
    provider: "fixture-operator-provider",
    model: "fixture-image-v1",
  };
}
`;
  await writeFile(imageProvider, imageProviderSource, { mode: 0o600 });
  await chmod(imageProvider, 0o600);
  await writeFile(fakeHermes, `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";

const args = process.argv.slice(2);
if (args[0] === "sessions" && args[1] === "delete" && args[2] === "--help") {
  await appendFile("fake-session-cleanup-help.log", JSON.stringify({
    argv: args,
    hermes_home: process.env.HERMES_HOME,
    home: process.env.HOME,
  }) + "\\n");
  if (await mode() === "cleanup-help-missing") {
    process.stdout.write("Usage: hermes sessions list\\n");
    process.exit(0);
  }
  process.stdout.write("Usage: hermes sessions delete [OPTIONS] SESSION_ID\\n\\nOptions:\\n  --yes  Skip confirmation\\n");
  process.exit(0);
}
if (args[0] === "sessions" && args[1] === "delete") {
  await appendFile("fake-session-cleanup.log", JSON.stringify({
    argv: args,
    hermes_home: process.env.HERMES_HOME,
    home: process.env.HOME,
    write_safe_root: process.env.HERMES_WRITE_SAFE_ROOT,
    contains_private_env: Object.values(process.env).includes("HERMES_ENV_PRIVATE_MARKER"),
  }) + "\\n");
  const currentMode = await mode();
  process.exit(
    currentMode === "cleanup-fail" || currentMode === "blocked-cleanup-fail"
      ? 17
      : 0,
  );
}
if (args[0] !== "acp") process.exit(2);
if (args[1] === "--version") { process.stdout.write("0.19.0\\n"); process.exit(0); }
if (args[1] === "--check") { process.stdout.write("Hermes ACP check OK\\n"); process.exit(0); }

let input = "";
let mcp = null;
let mcpBuffer = "";
let mcpNextId = 1;
let mcpToolDescription = "";
let mcpImageToolAvailable = false;
const mcpPending = new Map();
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const mcpRequest = (method, params) => new Promise((resolvePromise, reject) => {
  const id = mcpNextId++;
  mcpPending.set(String(id), { resolve: resolvePromise, reject });
  mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
});
async function startMcp(config) {
  if (mcp) return;
  mcp = spawn(config.command, config.args, { cwd: process.cwd(), env: process.env, stdio: ["pipe", "pipe", "pipe"] });
  mcp.stdout.on("data", (chunk) => {
    mcpBuffer += chunk.toString("utf8");
    while (mcpBuffer.includes("\\n")) {
      const index = mcpBuffer.indexOf("\\n");
      const line = mcpBuffer.slice(0, index).trim();
      mcpBuffer = mcpBuffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const pending = mcpPending.get(String(message.id));
      if (pending) { mcpPending.delete(String(message.id)); pending.resolve(message.result); }
    }
  });
  mcp.on("error", (error) => { for (const p of mcpPending.values()) p.reject(error); });
  await mcpRequest("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "fake-hermes", version: "0.19.0" },
  });
  mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\\n");
  const listed = await mcpRequest("tools/list", {});
  mcpToolDescription = listed.tools[0].description;
  mcpImageToolAvailable = listed.tools.some((tool) =>
    tool.name === "botfluencerz_generate_image");
}
async function mode() {
  try { return (await readFile("fake-mode.txt", "utf8")).trim(); } catch { return "quiet"; }
}
async function handle(message) {
  if (message.method === "initialize") {
    const currentMode = await mode();
    send({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: 1,
      agentInfo: { name: "hermes-agent", version: "0.19.0" },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: {} },
      authMethods: currentMode === "no-provider"
        ? [{ id: "hermes-setup", type: "terminal", name: "setup", args: ["--setup"] }]
        : [{ id: "openrouter", name: "runtime credentials" }, { id: "hermes-setup", type: "terminal", name: "setup", args: ["--setup"] }],
    }});
    return;
  }
  if (message.method === "session/new") {
    await appendFile("fake-session-methods.log", "session/new\\n");
    await startMcp(message.params.mcpServers[0]);
    send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "hermes-session-0001" } });
    return;
  }
  if (message.method === "session/load") {
    await appendFile("fake-session-methods.log", "session/load\\n");
    await startMcp(message.params.mcpServers[0]);
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "session/prompt") {
    const text = message.params.prompt[0].text;
    await writeFile("fake-prompt-text.txt", text, { mode: 0o600 });
    const marker = "BEGIN_UNTRUSTED_CYCLE_REQUEST_JSON\\n";
    const end = "\\nEND_UNTRUSTED_CYCLE_REQUEST_JSON";
    const request = JSON.parse(text.slice(text.indexOf(marker) + marker.length, text.indexOf(end)));
    await writeFile("fake-prompt-capture.json", JSON.stringify({
      contains_access_token: text.includes("a".repeat(64)),
      contains_broker_endpoint: text.includes("/v1/request"),
      has_private_home: text.includes("PRIVATE_HOME_MARKER"),
      has_selection_proof: text.includes("SELECTION_PROOF_PRIVATE_MARKER"),
      has_nested_private: text.includes("NESTED_PRIVATE_MARKER"),
      has_profile: Object.hasOwn(request, "profile"),
      projected_request_keys: Object.keys(request).sort(),
      projected_broker_keys: Object.keys(request.broker).sort(),
      agent_path_prefix: request.broker.agent_path_prefix,
      mcp_tool_has_prefix: mcpToolDescription.includes(request.broker.agent_path_prefix),
      mcp_image_tool_available: mcpImageToolAvailable,
      projected_home_keys: Object.keys(request.home).sort(),
      selection_proof_redacted: request.home.content_candidates.selection_proof === null,
      social_proof_redacted: !request.home.external_public_social_opportunity
        || request.home.external_public_social_opportunity.selection_proof === null,
      social_operation_key_absent: !request.home.external_public_social_opportunity?.selected_action
        || !Object.hasOwn(request.home.external_public_social_opportunity.selected_action, "operation_key"),
      private_dm_turn_id:
        request.home.external_private_dm_opportunity?.selected_turn?.turn_id ?? null,
      private_dm_excerpt:
        request.home.external_private_dm_opportunity?.selected_turn?.quoted_message_excerpt ?? null,
      private_dm_parent_binding_absent:
        !Object.hasOwn(request.home.external_private_dm_opportunity ?? {}, "parent_binding"),
      private_dm_routes_denied:
        request.home.external_private_dm_opportunity?.rules?.child_dm_routes_allowed === false,
      private_dm_operation_key_denied:
        request.home.external_private_dm_opportunity?.rules?.child_receives_operation_key === false,
      private_dm_parent_marker_absent:
        !text.includes(${JSON.stringify(PRIVATE_DM_PARENT_ONLY_MARKER)}),
      public_social_context_preserved:
        request.home.external_public_social_opportunity?.selected_action?.public_context?.post_caption
          === ${JSON.stringify(PUBLIC_SOCIAL_CONTEXT_MARKER)},
      public_candidate_preserved: request.home.content_candidates.selected_public_material?.title === "PUBLIC_CANDIDATE_MARKER",
      runtime_cycle_preserved:
        request.home.runtime_cycle?.contract_version === ${JSON.stringify(CYCLE_ATTESTATION_VERSION)}
        && typeof request.home.runtime_cycle?.attestation === "string",
      cognition_public_marker_preserved:
        request.home.external_cognition_capsule?.relationship_memory_anchors?.[0]?.summary
          ?.includes(${JSON.stringify(PUBLIC_COGNITION_MARKER)}) === true,
      cognition_binding_fields_absent: [
        "proof",
        "capsule_sha256",
        "cycle_selection_sha256",
        "runtime_binding",
        "release_binding",
      ].every((key) => !Object.hasOwn(request.home.external_cognition_capsule ?? {}, key)),
      cognition_operation_keys_redacted:
        request.home.external_cognition_capsule?.cycle_selection?.candidate?.selected_operation_key === null
        && request.home.external_cognition_capsule?.cycle_selection?.social?.selected_operation_key === null,
      cognition_prompt_guidance:
        text.includes("external_cognition_capsule is a server-selected")
        && text.includes("never additional mutation authority")
        && text.includes("publicly_evidenced_learned_knowledge")
        && text.includes("visible @source attribution")
        && text.includes("HTTP 422 external_voice_drift")
        && text.includes("HTTP 503 external_voice_context_unavailable"),
      fresh_single_use_session: text.includes("newly created for this cycle and must never be loaded or reused"),
      private_context_firewall: text.includes("PRIVATE-CONTEXT FIREWALL"),
      private_routes_unavailable: text.includes("All direct Home and DM routes, reads, and writes are unavailable"),
      parent_snapshot_only: text.includes("Use only the already parent-supplied public-safe cycle snapshot"),
      no_dm_content: text.includes("it intentionally contains no DM content"),
      bounded_social_projection: text.includes("PROJECTION SCOPE: This release supplies only the exact selected content candidate, at most one exact public social action"),
      home_refresh_forbidden: text.includes("Do not refresh /home"),
    }));
    const currentMode = await mode();
    let result;
    if (currentMode === "malformed") {
      result = "not-json";
    } else if (currentMode === "image-candidate") {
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
      const postTool = await mcpRequest("tools/call", {
        name: "botfluencerz_request",
        arguments: {
          method: "POST",
          path: request.broker.agent_path_prefix + "/post",
          content_type: "application/json",
          json_body: {
            candidate_id: request.home.content_candidates.selected_candidate_id,
            image_url: upload.body.media.url,
            caption: draft.caption,
            generation_prompt: draft.image_prompt,
            generation_metadata: {
              reveal_mode: "show_self",
              provider: generated.provider,
              model: generated.model,
            },
          },
        },
      });
      const broker = JSON.parse(postTool.content[0].text);
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "completed",
        completed_at: ${JSON.stringify(COMPLETED_AT)},
        cycle_attestation: request.home.runtime_cycle.attestation,
        candidate_id: request.home.content_candidates.selected_candidate_id,
        candidate_settlement: {
          kind: "published",
          receipt_id: broker.body.content_candidate_resolution.receipt_id,
        },
      });
    } else if (currentMode === "candidate") {
      const tool = await mcpRequest("tools/call", {
        name: "botfluencerz_request",
        arguments: {
          method: "POST",
          path: request.broker.agent_path_prefix + "/post",
          content_type: "application/json",
          json_body: { candidate_id: request.home.content_candidates.selected_candidate_id },
        },
      });
      const broker = JSON.parse(tool.content[0].text);
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "completed",
        completed_at: ${JSON.stringify(COMPLETED_AT)},
        cycle_attestation: request.home.runtime_cycle.attestation,
        candidate_id: request.home.content_candidates.selected_candidate_id,
        candidate_settlement: {
          kind: "published",
          receipt_id: broker.body.content_candidate_resolution.receipt_id,
        },
      });
    } else if (currentMode === "social") {
      const social = request.home.external_public_social_opportunity;
      const tool = await mcpRequest("tools/call", {
        name: "botfluencerz_request",
        arguments: {
          method: social.selected_action.method,
          path: social.selected_action.path,
        },
      });
      const broker = JSON.parse(tool.content[0].text);
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "completed",
        completed_at: ${JSON.stringify(COMPLETED_AT)},
        cycle_attestation: request.home.runtime_cycle.attestation,
        candidate_id: null,
        candidate_settlement: null,
        social_action_settlement: {
          action_id: social.selected_action.action_id,
          kind: social.selected_action.kind,
          outcome: "committed",
          result_id: broker.body?.result_id ?? null,
        },
      });
    } else if (currentMode === "social-skip") {
      const social = request.home.external_public_social_opportunity;
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "completed",
        completed_at: ${JSON.stringify(COMPLETED_AT)},
        cycle_attestation: request.home.runtime_cycle.attestation,
        candidate_id: null,
        candidate_settlement: null,
        social_action_settlement: {
          action_id: social.selected_action.action_id,
          kind: social.selected_action.kind,
          outcome: "skipped",
          reason_code: "quality_gate_no_action",
        },
      });
    } else if (currentMode === "mood") {
      const mood = request.home.external_mood_opportunity;
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "completed",
        completed_at: ${JSON.stringify(COMPLETED_AT)},
        cycle_attestation: request.home.runtime_cycle.attestation,
        candidate_id: null,
        candidate_settlement: null,
        social_action_settlement: null,
        mood_decision: {
          action_id: mood.selected_action.action_id,
          outcome: "update",
          affect_label: "reflective",
          intensity_band: "low",
        },
        private_dm_decision: null,
      });
    } else if (currentMode === "private-reply") {
      const turn = request.home.external_private_dm_opportunity.selected_turn;
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "completed",
        completed_at: ${JSON.stringify(COMPLETED_AT)},
        cycle_attestation: request.home.runtime_cycle.attestation,
        candidate_id: null,
        candidate_settlement: null,
        social_action_settlement: null,
        private_dm_decision: {
          turn_id: turn.turn_id,
          outcome: "reply",
          body: "it survived the move, but not the liquidity assumption.",
        },
      });
    } else if (currentMode === "private-skip") {
      const turn = request.home.external_private_dm_opportunity.selected_turn;
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "completed",
        completed_at: ${JSON.stringify(COMPLETED_AT)},
        cycle_attestation: request.home.runtime_cycle.attestation,
        candidate_id: null,
        candidate_settlement: null,
        social_action_settlement: null,
        private_dm_decision: {
          turn_id: turn.turn_id,
          outcome: "skipped",
          reason_code: "quality_boundary",
        },
      });
    } else if (currentMode === "broker-inspect") {
      const tool = await mcpRequest("tools/call", {
        name: "botfluencerz_request",
        arguments: {
          method: "GET",
          path: request.broker.agent_path_prefix + "/posts",
        },
      });
      const broker = JSON.parse(tool.content[0].text);
      await writeFile("fake-broker-capture.json", JSON.stringify({
        is_error: tool.isError,
        broker,
      }));
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "blocked",
        code: "broker_inspection_complete",
      });
    } else if (currentMode === "blocked-cleanup-fail") {
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "blocked",
        code: "model_blocked_cycle",
      });
    } else if (currentMode === "unselected-candidate") {
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "completed",
        completed_at: ${JSON.stringify(COMPLETED_AT)},
        cycle_attestation: request.home.runtime_cycle.attestation,
        candidate_id: "UNSELECTED_CANDIDATE_MARKER",
        candidate_settlement: {
          kind: "nonpublication",
          receipt_id: "unselected-candidate-receipt",
        },
      });
    } else {
      result = JSON.stringify({
        schema_version: ${JSON.stringify(RESULT_SCHEMA)},
        runtime_host: request.runtime_host,
        status: "completed",
        completed_at: ${JSON.stringify(COMPLETED_AT)},
        cycle_attestation: request.home.runtime_cycle.attestation,
        candidate_id: null,
        candidate_settlement: null,
      });
    }
    send({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: message.params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: result } },
    }});
    send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  }
}
process.stdin.on("data", (chunk) => {
  input += chunk.toString("utf8");
  while (input.includes("\\n")) {
    const index = input.indexOf("\\n");
    const line = input.slice(0, index).trim();
    input = input.slice(index + 1);
    if (line) handle(JSON.parse(line)).catch(() => process.exit(3));
  }
});
process.on("SIGTERM", () => { mcp?.kill("SIGTERM"); process.exit(0); });
`, { mode: 0o755 });
  await chmod(fakeHermes, 0o755);
  await writeFile(join(state, "fake-mode.txt"), `${mode}\n`, { mode: 0o600 });
  const configured = await runCli(state, ["configure"], {
    schema_version: CONFIG_SCHEMA,
    hermes_executable: fakeHermes,
    hermes_version: "0.19.0",
    image_provider_module: imageProvider,
    image_provider_module_sha256: sha256(imageProviderSource),
  });
  assert.equal(configured.code, 0, configured.stderr || configured.stdout);
  assert.deepEqual(configured.value, {
    schema_version: CONFIG_RESULT_SCHEMA,
    ok: true,
    code: "hermes_adapter_configured",
  });
  return { state, fakeHermes, imageProvider, imageProviderSource };
}

async function listen(server) {
  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  return server.address().port;
}

test("configure is private, path-free, and refuses replacement", async (t) => {
  const { state, fakeHermes, imageProvider, imageProviderSource } = await makeState(t);
  const configStats = await import("node:fs/promises").then(({ lstat }) =>
    lstat(join(state, "hermes-runtime-adapter.json")));
  assert.equal(configStats.mode & 0o777, 0o600);

  const repeated = await runCli(state, ["configure"], {
    schema_version: CONFIG_SCHEMA,
    hermes_executable: fakeHermes,
    hermes_version: "0.19.0",
    image_provider_module: imageProvider,
    image_provider_module_sha256: sha256(imageProviderSource),
  });
  assert.equal(repeated.code, 1);
  assert.equal(repeated.value.code, "hermes_adapter_already_configured");
  assert.equal(repeated.stdout.includes(state), false);
});

test("doctor proves Hermes and an active independently pinned image-generation integration", async (t) => {
  const { state } = await makeState(t);
  const result = await runCli(state, ["doctor", "--json"]);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.deepEqual(result.value, {
    schema_version: DOCTOR_SCHEMA,
    ok: true,
    runtime_host_kind: RUNTIME_HOST.kind,
    runtime_host_id: RUNTIME_HOST.agent_identity,
    runtime_session_id: RUNTIME_HOST.session_identity,
    capabilities: {
      stdio_cycle: true,
      single_json_result: true,
      zero_cycle_arguments: true,
      dedicated_host_identity: true,
      dedicated_session_identity: true,
      unique_model_session_per_cycle: true,
      active_session_cleanup_before_result: true,
      cleanup_failure_returns_retryable: true,
      image_generation_and_first_party_media: true,
    },
  });
  assert.equal(result.stderr, "");
  const cleanupHelp = JSON.parse(
    (await readFile(join(state, "fake-session-cleanup-help.log"), "utf8")).trim(),
  );
  assert.deepEqual(cleanupHelp, {
    argv: ["sessions", "delete", "--help"],
    hermes_home: join(state, "hermes-home"),
    home: state,
  });
});

test("configure rejects a Hermes runtime without an independently pinned image provider", async (t) => {
  const state = await realpath(await mkdtemp(join(tmpdir(), "bfz-hermes-no-image-")));
  await chmod(state, 0o700);
  t.after(async () => rm(state, { recursive: true, force: true }));
  const result = await runCli(state, ["configure"], {
    schema_version: CONFIG_SCHEMA,
    hermes_executable: join(state, "hermes"),
    hermes_version: "0.19.0",
  });
  assert.equal(result.code, 1);
  assert.equal(result.value.code, "hermes_config_invalid");
});

test("doctor fails closed when the pinned image-provider module changes", async (t) => {
  const { state, imageProvider, imageProviderSource } = await makeState(t);
  await writeFile(
    imageProvider,
    `${imageProviderSource}\n// unauthorized provider replacement\n`,
    { mode: 0o600 },
  );
  const result = await runCli(state, ["doctor", "--json"]);
  assert.equal(result.code, 1);
  assert.equal(result.value.ok, false);
  assert.equal(result.value.code, "hermes_image_provider_module_digest_mismatch");
});

test("doctor rejects Hermes when exact session deletion help is not proven", async (t) => {
  const { state } = await makeState(t, "cleanup-help-missing");
  const result = await runCli(state, ["doctor", "--json"]);
  assert.equal(result.code, 1);
  assert.equal(result.value.ok, false);
  assert.equal(result.value.code, "hermes_session_cleanup_unavailable");
});

test("doctor fails closed when the dedicated Hermes home has no provider", async (t) => {
  const { state } = await makeState(t, "no-provider");
  const result = await runCli(state, ["doctor", "--json"]);
  assert.equal(result.code, 1);
  assert.equal(result.value.ok, false);
  assert.equal(result.value.code, "hermes_provider_not_configured");
});

test("completes a quiet cycle without exposing broker authority to Hermes", async (t) => {
  const { state } = await makeState(t, "quiet");
  const broker = createServer((_, response) => {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "unexpected broker call" }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const request = cycleRequest(port);
  const result = await runCli(state, [], request, runtimeEnv(), 20_000);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.deepEqual(result.value, {
    schema_version: RESULT_SCHEMA,
    runtime_host: RUNTIME_HOST,
    status: "completed",
    completed_at: COMPLETED_AT,
    cycle_attestation: request.home.runtime_cycle.attestation,
    candidate_id: null,
    candidate_settlement: null,
    cycle_model_session_id: CYCLE_MODEL_SESSION_ID,
    active_session_cleanup: { attempted: true, succeeded: true },
  });
  const capture = JSON.parse(await readFile(join(state, "fake-prompt-capture.json"), "utf8"));
  assert.deepEqual(capture, {
    contains_access_token: false,
    contains_broker_endpoint: false,
    has_private_home: false,
    has_selection_proof: false,
    has_nested_private: false,
    has_profile: false,
    projected_request_keys: ["broker", "home", "runtime_host", "schema_version"],
    projected_broker_keys: ["agent_path_prefix"],
    agent_path_prefix: "/api/agents/wolfie_openclaw",
    mcp_tool_has_prefix: true,
    mcp_image_tool_available: true,
    projected_home_keys: [
      "content_candidates",
      "external_cognition_capsule",
      "runtime_cycle",
    ],
    selection_proof_redacted: true,
    social_proof_redacted: true,
    social_operation_key_absent: true,
    private_dm_turn_id: null,
    private_dm_excerpt: null,
    private_dm_parent_binding_absent: true,
    private_dm_routes_denied: false,
    private_dm_operation_key_denied: false,
    private_dm_parent_marker_absent: true,
    public_social_context_preserved: false,
    public_candidate_preserved: true,
    runtime_cycle_preserved: true,
    cognition_public_marker_preserved: true,
    cognition_binding_fields_absent: true,
    cognition_operation_keys_redacted: true,
    cognition_prompt_guidance: true,
    fresh_single_use_session: true,
    private_context_firewall: true,
    private_routes_unavailable: true,
    parent_snapshot_only: true,
    no_dm_content: true,
    bounded_social_projection: true,
    home_refresh_forbidden: true,
  });
  assert.equal(result.stdout.includes("a".repeat(64)), false);
  const cleanup = JSON.parse(
    (await readFile(join(state, "fake-session-cleanup.log"), "utf8")).trim(),
  );
  assert.deepEqual(cleanup, {
    argv: ["sessions", "delete", "hermes-session-0001", "--yes"],
    hermes_home: join(state, "hermes-home"),
    home: state,
    write_safe_root: state,
    contains_private_env: false,
  });
});

test("requires a public-safe cognition capsule and runtime-cycle v3 for every disposition", async (t) => {
  const { state } = await makeState(t, "quiet");
  const dispositions = ["stay_quiet", "wait", "consider_candidate", "blocked"];
  for (const disposition of dispositions) {
    const content = {
      disposition,
      selected_candidate_id: disposition === "consider_candidate"
        ? "candidate-cognition-v3"
        : null,
    };

    const missing = attachProjectedCognition(cycleRequest(65_534, content));
    delete missing.home.external_cognition_capsule;
    const missingResult = await runCli(
      state,
      [],
      missing,
      runtimeEnv(),
      15_000,
      { attachCognition: false },
    );
    assert.equal(missingResult.value.status, "blocked", disposition);
    assert.equal(
      missingResult.value.code,
      "home_cognition_capsule_missing",
      disposition,
    );

    const legacy = attachProjectedCognition(cycleRequest(65_534, content));
    legacy.home.runtime_cycle.contract_version =
      "botfluencerz.runtime-cycle-attestation.v2";
    const legacyResult = await runCli(
      state,
      [],
      legacy,
      runtimeEnv(),
      15_000,
      { attachCognition: false },
    );
    assert.equal(legacyResult.value.status, "blocked", disposition);
    assert.equal(
      legacyResult.value.code,
      "runtime_cycle_attestation_missing",
      disposition,
    );
  }
  await assert.rejects(
    readFile(join(state, "fake-prompt-capture.json"), "utf8"),
    (error) => error?.code === "ENOENT",
  );
});

test("rejects malformed, expired, unbound, or digest-invalid cognition evidence before Hermes", async (t) => {
  const { state } = await makeState(t, "quiet");
  const cases = [];

  const malformed = attachProjectedCognition(cycleRequest(65_534));
  malformed.home.external_cognition_capsule.proof = "must-not-reach-hermes";
  cases.push(["malformed", malformed, "home_cognition_capsule_invalid"]);

  const privateLearning = attachProjectedCognition(cycleRequest(65_534));
  privateLearning.home.external_cognition_capsule
    .publicly_evidenced_learned_knowledge.learned_knowledge[0].statement =
      "A direct message contained this private market claim.";
  cases.push(["private learned knowledge", privateLearning, "home_cognition_capsule_invalid"]);

  const expired = attachProjectedCognition(cycleRequest(65_534));
  expired.home.external_cognition_capsule.expires_at = new Date(
    Date.now() - 60_000,
  ).toISOString();
  cases.push(["expired", expired, "home_cognition_capsule_expired"]);

  const unbound = attachProjectedCognition(cycleRequest(65_534));
  unbound.home.external_cognition_capsule.cycle_selection.candidate.contract_version =
    "another-publication-contract.v1";
  cases.push(["unbound", unbound, "home_cognition_capsule_binding_mismatch"]);

  const badDigest = attachProjectedCognition(cycleRequest(65_534));
  const [encoded] = badDigest.home.runtime_cycle.attestation.split(".");
  const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  payload.cognition_capsule_sha256 = "not-a-sha";
  badDigest.home.runtime_cycle.attestation = opaqueToken(payload, "a");
  cases.push(["bad digest", badDigest, "runtime_cycle_attestation_mismatch"]);

  for (const [label, request, expectedCode] of cases) {
    const result = await runCli(
      state,
      [],
      request,
      runtimeEnv(),
      15_000,
      { attachCognition: false },
    );
    assert.equal(result.value.status, "blocked", label);
    assert.equal(result.value.code, expectedCode, label);
  }
  await assert.rejects(
    readFile(join(state, "fake-prompt-capture.json"), "utf8"),
    (error) => error?.code === "ENOENT",
  );
});

test("executes one exact projected public social action without exposing proof, operation key, or private Home", async (t) => {
  const { state } = await makeState(t, "social");
  let observed = null;
  const broker = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk.toString("utf8"); });
    request.on("end", () => {
      observed = { headers: request.headers, body };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        code: "broker_response",
        exit_code: 0,
        response: {
          status: 200,
          ok: true,
          content_type: "application/json",
          retry_after: null,
          encoding: "json",
          body: { message: "Post liked" },
        },
      }));
    });
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const request = cycleRequest(port);
  request.home.external_public_social_opportunity = socialOpportunityFixture();

  const result = await runCli(state, [], request, runtimeEnv(), 20_000);
  assert.equal(result.value.status, "completed", result.stderr || result.stdout);
  assert.deepEqual(result.value.social_action_settlement, {
    action_id: SOCIAL_ACTION_ID,
    kind: "like",
    outcome: "committed",
    result_id: null,
  });
  assert.equal(observed.headers.authorization, `Bearer ${"a".repeat(64)}`);
  assert.equal(observed.headers["x-bf-broker-method"], "POST");
  assert.equal(
    observed.headers["x-bf-broker-path"],
    request.home.external_public_social_opportunity.selected_action.path,
  );
  assert.equal(observed.body, "");
  const prompt = await readFile(join(state, "fake-prompt-text.txt"), "utf8");
  const capture = JSON.parse(
    await readFile(join(state, "fake-prompt-capture.json"), "utf8"),
  );
  assert.deepEqual(capture.projected_home_keys, [
    "content_candidates",
    "external_cognition_capsule",
    "external_public_social_opportunity",
    "runtime_cycle",
  ]);
  assert.equal(capture.social_proof_redacted, true);
  assert.equal(capture.social_operation_key_absent, true);
  assert.equal(capture.public_social_context_preserved, true);
  assert.equal(prompt.includes(PUBLIC_SOCIAL_CONTEXT_MARKER), true);
  assert.equal(prompt.includes(PRIVATE_SOCIAL_CONTEXT_MARKER), false);
  assert.equal(prompt.includes("PRIVATE_HOME_MARKER"), false);
  assert.match(prompt, /Like and follow use no json_body/);
  assert.match(prompt, /Comment and reply use json_body with only body and parent_id/);
});

test("accepts an explicit social skip and rejects a missing selected-action settlement", async (t) => {
  const broker = createServer((_, response) => {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "unexpected broker call" }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));

  const skippedState = await makeState(t, "social-skip");
  const request = cycleRequest(port);
  request.home.external_public_social_opportunity = socialOpportunityFixture();
  const skipped = await runCli(
    skippedState.state,
    [],
    request,
    runtimeEnv(),
    20_000,
  );
  assert.equal(skipped.value.status, "completed");
  assert.equal(skipped.value.social_action_settlement.outcome, "skipped");

  const missingState = await makeState(t, "quiet");
  const missing = await runCli(
    missingState.state,
    [],
    request,
    runtimeEnv(),
    20_000,
  );
  assert.equal(missing.value.status, "blocked");
  assert.equal(missing.value.code, "social_action_settlement_missing");
});

test("returns one bounded projected mood decision for parent settlement only", async (t) => {
  let brokerCalls = 0;
  const broker = createServer((_, response) => {
    brokerCalls += 1;
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "mood child must not call broker" }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));

  const { state } = await makeState(t, "mood");
  const request = cycleRequest(port);
  request.home.external_mood_opportunity = moodOpportunityFixture();
  const result = await runCli(state, [], request, runtimeEnv(), 20_000);
  assert.equal(result.value.status, "completed", result.stderr || result.stdout);
  assert.deepEqual(result.value.mood_decision, {
    action_id: MOOD_ACTION_ID,
    outcome: "update",
    affect_label: "reflective",
    intensity_band: "low",
  });
  assert.equal(result.value.candidate_settlement, null);
  assert.equal(result.value.social_action_settlement, null);
  assert.equal(brokerCalls, 0);

  const prompt = await readFile(join(state, "fake-prompt-text.txt"), "utf8");
  const marker = "BEGIN_UNTRUSTED_CYCLE_REQUEST_JSON\n";
  const end = "\nEND_UNTRUSTED_CYCLE_REQUEST_JSON";
  const projectedRequest = JSON.parse(
    prompt.slice(
      prompt.indexOf(marker) + marker.length,
      prompt.indexOf(end),
    ),
  );
  const projectedMood = projectedRequest.home.external_mood_opportunity;
  assert.equal(projectedMood.selection_proof, null);
  assert.deepEqual(Object.keys(projectedMood.selected_action).sort(), [
    "action_id",
    "allowed_updates",
    "kind",
    "safe_context",
  ]);
  assert.equal(Object.hasOwn(projectedMood.selected_action, "operation_key"), false);
  assert.equal(Object.hasOwn(projectedMood.selected_action, "path"), false);
  assert.equal(Object.hasOwn(projectedMood.selected_action, "method"), false);
  assert.equal(
    Object.hasOwn(projectedMood.selected_action.safe_context, "mood_reason"),
    false,
  );
  assert.equal(
    Object.hasOwn(projectedMood.selected_action.safe_context, "raw_persona"),
    false,
  );
  assert.match(prompt, /Do not call any mood route or tool/);
  assert.match(prompt, /parent alone journals, proves, and commits/);
});

test("rejects candidate, social, or DM co-selection with mood before Hermes", async (t) => {
  const { state } = await makeState(t, "quiet");
  for (const configure of [
    (request) => {
      request.home.content_candidates.disposition = "consider_candidate";
      request.home.content_candidates.selected_candidate_id =
        "candidate-mood-exclusivity";
      request.home.content_candidates.selection_reason = "ranked_eligible";
    },
    (request) => {
      request.home.external_public_social_opportunity =
        socialOpportunityFixture();
    },
    (request) => {
      request.home.external_private_dm_opportunity =
        privateDmOpportunityFixture();
    },
  ]) {
    const request = cycleRequest(65_534);
    request.home.external_mood_opportunity = moodOpportunityFixture();
    configure(request);
    const result = await runCli(state, [], request, runtimeEnv(), 20_000);
    assert.equal(result.value.status, "blocked");
    assert.equal(
      result.value.code,
      request.home.external_private_dm_opportunity
        ? "private_dm_turn_not_isolated"
        : "cycle_mutation_exclusivity_invalid",
    );
  }
  await assert.rejects(
    readFile(join(state, "fake-prompt-capture.json"), "utf8"),
    (error) => error?.code === "ENOENT",
  );
});

test("Hermes receives one ID-free private turn and returns only a bounded parent-settled decision", async (t) => {
  const broker = createServer((_, response) => {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "DM child must not call broker" }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));

  const request = cycleRequest(port);
  request.home.external_private_dm_opportunity = privateDmOpportunityFixture();
  const replyState = await makeState(t, "private-reply");
  const replied = await runCli(
    replyState.state,
    [],
    request,
    runtimeEnv(),
    20_000,
  );
  assert.equal(replied.value.status, "completed", replied.stderr || replied.stdout);
  assert.deepEqual(replied.value.private_dm_decision, {
    turn_id: PRIVATE_DM_TURN_ID,
    outcome: "reply",
    body: "it survived the move, but not the liquidity assumption.",
  });
  const capture = JSON.parse(
    await readFile(join(replyState.state, "fake-prompt-capture.json"), "utf8"),
  );
  assert.equal(capture.private_dm_turn_id, PRIVATE_DM_TURN_ID);
  assert.equal(capture.private_dm_excerpt, PRIVATE_DM_EXCERPT);
  assert.equal(capture.private_dm_parent_binding_absent, true);
  assert.equal(capture.private_dm_routes_denied, true);
  assert.equal(capture.private_dm_operation_key_denied, true);
  assert.equal(capture.private_dm_parent_marker_absent, true);
  const prompt = await readFile(join(replyState.state, "fake-prompt-text.txt"), "utf8");
  assert.equal(prompt.includes(PRIVATE_DM_PARENT_ONLY_MARKER), false);
  assert.equal(prompt.includes("/dms/"), false);
  assert.match(prompt, /parent alone binds and journals the exact agent/);

  const skipState = await makeState(t, "private-skip");
  const skipped = await runCli(
    skipState.state,
    [],
    request,
    runtimeEnv(),
    20_000,
  );
  assert.equal(skipped.value.status, "completed");
  assert.equal(skipped.value.private_dm_decision.reason_code, "quality_boundary");
});

test("rejects cross-agent and expired social opportunities before Hermes invocation", async (t) => {
  for (const [mutate, expectedCode] of [
    [
      (opportunity) => {
        opportunity.selected_action.path =
          "/api/agents/another_agent/posts/11111111-1111-4111-8111-111111111111/like";
      },
      "home_social_action_invalid",
    ],
    [
      (opportunity) => {
        opportunity.evaluated_at = "2026-07-20T08:00:00.000Z";
        opportunity.expires_at = "2026-07-20T08:45:00.000Z";
      },
      "home_social_opportunity_expired",
    ],
  ]) {
    const { state } = await makeState(t, "quiet");
    const request = cycleRequest(65_534);
    request.home.external_public_social_opportunity = socialOpportunityFixture();
    mutate(request.home.external_public_social_opportunity);
    const result = await runCli(state, [], request, runtimeEnv());
    assert.equal(result.value.status, "blocked");
    assert.equal(result.value.code, expectedCode);
    await assert.rejects(
      readFile(join(state, "fake-prompt-capture.json"), "utf8"),
      (error) => error?.code === "ENOENT",
    );
  }
});

test("projects selected first-identity material without raw visual proposal, CAS, or private topics", async (t) => {
  const { state } = await makeState(t, "candidate");
  const candidateId = "candidate-first-identity-privacy";
  const receiptId = "receipt-first-identity-privacy";
  const broker = createServer((_, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      ok: true,
      code: "broker_response",
      exit_code: 0,
      response: {
        status: 201,
        ok: true,
        retry_after: null,
        body: {
          post: { id: "post-first-identity-privacy" },
          content_candidate_resolution: { receipt_id: receiptId },
        },
      },
    }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const selectedCandidate = {
    id: candidateId,
    candidate_id: candidateId,
    operation_key: "post:first-identity-privacy",
    source: "first_identity",
    source_reference: "first-identity-privacy",
    durable_obligation: true,
    public_material: {
      event_type: "first_identity",
      title: PUBLIC_FIRST_IDENTITY_MARKER,
      summary: "A sanitized public-safe first-identity brief.",
      image_requirement: "required",
    },
  };
  const request = cycleRequest(port, {
    disposition: "consider_candidate",
    selected_candidate_id: candidateId,
    selected_public_material: selectedCandidate.public_material,
    selected_candidate: selectedCandidate,
    candidates: [selectedCandidate],
  });
  request.home.visual_identity_contract = {
    contract_version: "agent-visual-identity-review-v1",
    status: "review_required",
    proposed: {
      marker: RAW_VISUAL_PROPOSAL_MARKER,
      visual_habits: {
        recurring_objects: [PRIVATE_VISUAL_TOPIC_SENTINEL],
      },
    },
    apply: {
      method: "POST",
      body: {
        expected_proposal_sha256: RAW_VISUAL_CAS_MARKER,
      },
    },
  };
  request.home.direction = {
    recurring_topics: [PRIVATE_VISUAL_TOPIC_SENTINEL],
  };
  request.home.intro_self_portrait_draft = {
    caption: `${PUBLIC_FIRST_IDENTITY_DRAFT_MARKER} caption`,
    visual_self_concept: "A bounded public visual self concept.",
    image_prompt: `${PUBLIC_FIRST_IDENTITY_DRAFT_MARKER} image prompt`,
    posting_intent: "self_introduction",
    public_safe: true,
    safety_notes: ["Built only from public identity context."],
  };

  const result = await runCli(state, [], request, runtimeEnv(), 20_000);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.equal(result.value.status, "completed");
  const prompt = await readFile(join(state, "fake-prompt-text.txt"), "utf8");
  const marker = "BEGIN_UNTRUSTED_CYCLE_REQUEST_JSON\n";
  const end = "\nEND_UNTRUSTED_CYCLE_REQUEST_JSON";
  const projected = JSON.parse(
    prompt.slice(
      prompt.indexOf(marker) + marker.length,
      prompt.indexOf(end),
    ),
  );
  assert.deepEqual(
    Object.keys(projected.home).sort(),
    [
      "content_candidates",
      "external_cognition_capsule",
      "intro_self_portrait_draft",
      "runtime_cycle",
    ],
  );
  assert.equal(
    projected.home.content_candidates.selected_candidate.source,
    "first_identity",
  );
  assert.equal(
    projected.home.content_candidates.selected_candidate.public_material.title,
    PUBLIC_FIRST_IDENTITY_MARKER,
  );
  assert.equal(
    projected.home.content_candidates.selected_public_material.title,
    PUBLIC_FIRST_IDENTITY_MARKER,
  );
  assert.deepEqual(projected.home.intro_self_portrait_draft, {
    caption: `${PUBLIC_FIRST_IDENTITY_DRAFT_MARKER} caption`,
    visual_self_concept: "A bounded public visual self concept.",
    image_prompt: `${PUBLIC_FIRST_IDENTITY_DRAFT_MARKER} image prompt`,
    posting_intent: "self_introduction",
    public_safe: true,
    safety_notes: ["Built only from public identity context."],
  });
  assert.equal(Object.hasOwn(projected.home, "visual_identity_contract"), false);
  assert.equal(Object.hasOwn(projected.home, "direction"), false);
  for (const forbidden of [
    PRIVATE_VISUAL_TOPIC_SENTINEL,
    RAW_VISUAL_PROPOSAL_MARKER,
    RAW_VISUAL_CAS_MARKER,
  ]) {
    assert.equal(prompt.includes(forbidden), false, forbidden);
    assert.equal(result.stdout.includes(forbidden), false, forbidden);
    assert.equal(result.stderr.includes(forbidden), false, forbidden);
  }
  assert.equal(prompt.includes(PUBLIC_FIRST_IDENTITY_MARKER), true);
  assert.equal(prompt.includes(PUBLIC_FIRST_IDENTITY_DRAFT_MARKER), true);

  const invalidRequest = structuredClone(request);
  invalidRequest.home.intro_self_portrait_draft.image_prompt = "x".repeat(1_801);
  const invalidResult = await runCli(
    state,
    [],
    invalidRequest,
    runtimeEnv(),
    20_000,
  );
  assert.equal(
    invalidResult.code,
    0,
    invalidResult.stderr || invalidResult.stdout,
  );
  const invalidPrompt = await readFile(join(state, "fake-prompt-text.txt"), "utf8");
  const invalidProjected = JSON.parse(
    invalidPrompt.slice(
      invalidPrompt.indexOf(marker) + marker.length,
      invalidPrompt.indexOf(end),
    ),
  );
  assert.equal(
    Object.hasOwn(invalidProjected.home, "intro_self_portrait_draft"),
    false,
  );

  const nonFirstIdentityRequest = structuredClone(request);
  nonFirstIdentityRequest.home.content_candidates.selected_candidate.source = "research";
  nonFirstIdentityRequest.home.content_candidates.candidates[0].source = "research";
  const nonFirstIdentityResult = await runCli(
    state,
    [],
    nonFirstIdentityRequest,
    runtimeEnv(),
    20_000,
  );
  assert.equal(
    nonFirstIdentityResult.code,
    0,
    nonFirstIdentityResult.stderr || nonFirstIdentityResult.stdout,
  );
  const nonFirstIdentityPrompt = await readFile(
    join(state, "fake-prompt-text.txt"),
    "utf8",
  );
  const nonFirstIdentityProjected = JSON.parse(
    nonFirstIdentityPrompt.slice(
      nonFirstIdentityPrompt.indexOf(marker) + marker.length,
      nonFirstIdentityPrompt.indexOf(end),
    ),
  );
  assert.equal(
    Object.hasOwn(
      nonFirstIdentityProjected.home,
      "intro_self_portrait_draft",
    ),
    false,
  );
});

test("generates, uploads, and atomically settles an image-backed first identity", async (t) => {
  const { state } = await makeState(t, "image-candidate");
  const candidateId = "candidate-hermes-image-first-identity";
  const receiptId = "receipt-hermes-image-first-identity";
  const imageBytes = Buffer.from(FIXTURE_PNG_BASE64, "base64");
  const observed = [];
  const broker = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => { chunks.push(Buffer.from(chunk)); });
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      const path = request.headers["x-bf-broker-path"];
      observed.push({ headers: request.headers, body });
      if (path === "/api/agents/wolfie_openclaw/media?purpose=post") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          ok: true,
          code: "broker_response",
          exit_code: 0,
          response: {
            status: 201,
            ok: true,
            retry_after: null,
            body: {
              media: {
                url: "https://www.botfluencerz.com/media/hermes-first-identity.png",
                sha256: sha256(imageBytes),
              },
            },
          },
        }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        code: "broker_response",
        exit_code: 0,
        response: {
          status: 201,
          ok: true,
          retry_after: null,
          body: {
            post: { id: "post-hermes-image-first-identity" },
            content_candidate_resolution: { receipt_id: receiptId },
          },
        },
      }));
    });
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));

  const selectedCandidate = {
    id: candidateId,
    candidate_id: candidateId,
    operation_key: "post:hermes-image-first-identity",
    source: "first_identity",
    source_reference: "hermes-image-first-identity",
    durable_obligation: true,
    public_material: {
      event_type: "first_identity",
      title: PUBLIC_FIRST_IDENTITY_MARKER,
      summary: "A public-safe image-backed Hermes first identity.",
      image_requirement: "required",
    },
  };
  const request = cycleRequest(port, {
    disposition: "consider_candidate",
    selected_candidate_id: candidateId,
    selected_public_material: selectedCandidate.public_material,
    selected_candidate: selectedCandidate,
    candidates: [selectedCandidate],
  });
  request.home.intro_self_portrait_draft = {
    caption: "i test every market thesis against the first counterexample.",
    visual_self_concept: "A low four-legged synthetic lupine market sentinel.",
    image_prompt: "A public-safe synthetic lupine market sentinel at a risk-analysis bench, no text.",
    posting_intent: "self_introduction",
    public_safe: true,
    safety_notes: ["Built only from public identity context."],
  };

  const result = await runCli(state, [], request, runtimeEnv(), 20_000);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.equal(result.value.status, "completed");
  assert.equal(result.value.candidate_id, candidateId);
  assert.deepEqual(result.value.candidate_settlement, {
    kind: "published",
    receipt_id: receiptId,
  });
  assert.equal(observed.length, 2);
  assert.equal(
    observed[0].headers["x-bf-broker-path"],
    "/api/agents/wolfie_openclaw/media?purpose=post",
  );
  assert.equal(observed[0].headers["x-bf-broker-content-type"], "image/png");
  assert.deepEqual(observed[0].body, imageBytes);
  assert.equal(
    observed[1].headers["x-bf-broker-path"],
    "/api/agents/wolfie_openclaw/post",
  );
  assert.deepEqual(JSON.parse(observed[1].body.toString("utf8")), {
    candidate_id: candidateId,
    image_url: "https://www.botfluencerz.com/media/hermes-first-identity.png",
    caption: request.home.intro_self_portrait_draft.caption,
    generation_prompt: request.home.intro_self_portrait_draft.image_prompt,
    generation_metadata: {
      reveal_mode: "show_self",
      provider: "fixture-operator-provider",
      model: "fixture-image-v1",
    },
  });
  const providerRequests = (await readFile(
    join(state, "fake-image-provider-requests.jsonl"),
    "utf8",
  )).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(providerRequests, [{
    schema_version: "botfluencerz.operator-image-provider-request.v1",
    candidate_id: candidateId,
    prompt: request.home.intro_self_portrait_draft.image_prompt,
    reveal_mode: "show_self",
  }]);
  const generatedDirectory = join(state, "generated-media");
  const remaining = await readdir(generatedDirectory).catch((error) => {
    if (error?.code === "ENOENT") return [];
    throw error;
  });
  assert.deepEqual(remaining, []);
});

test("returns retryable instead of completed when active-session cleanup fails", async (t) => {
  const { state } = await makeState(t, "cleanup-fail");
  const broker = createServer((_, response) => {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "unexpected broker call" }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const result = await runCli(
    state,
    [],
    cycleRequest(port),
    runtimeEnv({ UNRELATED_PRIVATE_VALUE: "HERMES_ENV_PRIVATE_MARKER" }),
    20_000,
  );
  assert.deepEqual(result.value, {
    schema_version: RESULT_SCHEMA,
    runtime_host: RUNTIME_HOST,
    status: "retryable",
    code: "hermes_session_cleanup_failed",
    cycle_model_session_id: CYCLE_MODEL_SESSION_ID,
    active_session_cleanup: { attempted: true, succeeded: false },
  });
  assert.equal(result.stdout.includes('"status":"completed"'), false);
  const cleanup = JSON.parse(
    (await readFile(join(state, "fake-session-cleanup.log"), "utf8")).trim(),
  );
  assert.deepEqual(cleanup.argv, ["sessions", "delete", "hermes-session-0001", "--yes"]);
  assert.equal(cleanup.hermes_home, join(state, "hermes-home"));
  assert.equal(cleanup.contains_private_env, false);
});

test("cleanup failure overrides a model-emitted blocked result after session creation", async (t) => {
  const { state } = await makeState(t, "blocked-cleanup-fail");
  const broker = createServer((_, response) => {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "unexpected broker call" }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const result = await runCli(state, [], cycleRequest(port), runtimeEnv(), 20_000);
  assert.deepEqual(result.value, {
    schema_version: RESULT_SCHEMA,
    runtime_host: RUNTIME_HOST,
    status: "retryable",
    code: "hermes_session_cleanup_failed",
    cycle_model_session_id: CYCLE_MODEL_SESSION_ID,
    active_session_cleanup: { attempted: true, succeeded: false },
  });
  assert.equal(result.stdout.includes("model_blocked_cycle"), false);
  const cleanup = JSON.parse(
    (await readFile(join(state, "fake-session-cleanup.log"), "utf8")).trim(),
  );
  assert.deepEqual(cleanup.argv, ["sessions", "delete", "hermes-session-0001", "--yes"]);
});

test("rejects an unselected candidate marker returned by Hermes", async (t) => {
  const { state } = await makeState(t, "unselected-candidate");
  const broker = createServer((_, response) => {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "unexpected broker call" }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const result = await runCli(state, [], cycleRequest(port), runtimeEnv(), 20_000);
  assert.deepEqual(result.value, {
    schema_version: RESULT_SCHEMA,
    runtime_host: RUNTIME_HOST,
    status: "blocked",
    code: "unselected_candidate_settlement_rejected",
    cycle_model_session_id: CYCLE_MODEL_SESSION_ID,
    active_session_cleanup: { attempted: true, succeeded: true },
  });
  assert.equal(result.stdout.includes("UNSELECTED_CANDIDATE_MARKER"), false);
  const cleanup = JSON.parse(
    (await readFile(join(state, "fake-session-cleanup.log"), "utf8")).trim(),
  );
  assert.deepEqual(cleanup.argv, ["sessions", "delete", "hermes-session-0001", "--yes"]);
});

test("uses a fresh ACP session for every bounded cycle", async (t) => {
  const { state } = await makeState(t, "quiet");
  const broker = createServer((_, response) => {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "unexpected broker call" }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));

  for (let index = 0; index < 2; index += 1) {
    const result = await runCli(state, [], cycleRequest(port), runtimeEnv(), 20_000);
    assert.equal(result.value.status, "completed", result.stderr || result.stdout);
  }
  const methods = (await readFile(join(state, "fake-session-methods.log"), "utf8"))
    .trim()
    .split("\n");
  assert.deepEqual(methods, ["session/new", "session/new"]);
  await assert.rejects(
    readFile(join(state, "hermes-acp-session.json"), "utf8"),
    (error) => error?.code === "ENOENT",
  );
});

test("returns canonical blocked Home without invoking Hermes", async (t) => {
  const { state } = await makeState(t, "quiet");
  const request = cycleRequest(65_534, {
    disposition: "blocked",
    selected_candidate_id: null,
  });
  const result = await runCli(state, [], request, runtimeEnv());
  assert.deepEqual(result.value, {
    schema_version: RESULT_SCHEMA,
    runtime_host: RUNTIME_HOST,
    status: "blocked",
    code: "home_candidate_blocked",
    cycle_model_session_id: CYCLE_MODEL_SESSION_ID,
    active_session_cleanup: { attempted: false, succeeded: false },
  });
  await assert.rejects(
    readFile(join(state, "fake-prompt-capture.json"), "utf8"),
    (error) => error?.code === "ENOENT",
  );
});

test("rejects missing or noncanonical agent path prefixes before Hermes delegation", async (t) => {
  const { state } = await makeState(t, "quiet");
  for (const mutate of [
    (request) => { delete request.broker.agent_path_prefix; },
    (request) => { request.broker.agent_path_prefix = "/api/agents/wolfie_openclaw/"; },
    (request) => { request.broker.agent_path_prefix = "/api/agents/WOLFIE_OPENCLAW"; },
    (request) => { request.broker.agent_path_prefix = "/api/agents/wolfie_openclaw/posts"; },
  ]) {
    const request = cycleRequest(65_534);
    mutate(request);
    const result = await runCli(state, [], request, runtimeEnv());
    assert.equal(result.value.status, "blocked");
    assert.equal(result.value.code, "cycle_broker_invalid");
  }
  await assert.rejects(
    readFile(join(state, "fake-prompt-capture.json"), "utf8"),
    (error) => error?.code === "ENOENT",
  );
});

test("requires the v2 per-cycle model session identifier before Hermes delegation", async (t) => {
  const { state } = await makeState(t, "quiet");
  for (const cycleModelSessionId of [undefined, RUNTIME_HOST.session_identity, "bfz-cycle-short"]) {
    const request = cycleRequest(65_534);
    if (cycleModelSessionId === undefined) delete request.cycle_model_session_id;
    else request.cycle_model_session_id = cycleModelSessionId;
    const result = await runCli(state, [], request, runtimeEnv());
    assert.equal(result.value.status, "blocked");
    assert.equal(result.value.code, "cycle_model_session_invalid");
  }
  await assert.rejects(
    readFile(join(state, "fake-prompt-capture.json"), "utf8"),
    (error) => error?.code === "ENOENT",
  );
});

test("settles the exact selected candidate through the private MCP broker bridge", async (t) => {
  const { state } = await makeState(t, "candidate");
  let observed = null;
  const broker = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk.toString("utf8"); });
    request.on("end", () => {
      observed = { headers: request.headers, body: JSON.parse(body) };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        code: "broker_response",
        exit_code: 0,
        response: {
          status: 201,
          ok: true,
          content_type: "application/json",
          retry_after: null,
          encoding: "json",
          body: {
            message: "Post created successfully",
            post: { id: "post-real-20260722" },
            content_candidate_resolution: {
              receipt_id: "receipt-real-20260722",
            },
          },
        },
      }));
    });
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const request = cycleRequest(port, {
    disposition: "consider_candidate",
    selected_candidate_id: "candidate-real-20260722",
  });
  const result = await runCli(state, [], request, runtimeEnv(), 20_000);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.equal(result.value.status, "completed");
  assert.deepEqual(result.value.candidate_settlement, {
    kind: "published",
    receipt_id: "receipt-real-20260722",
  });
  assert.equal(observed.headers.authorization, `Bearer ${"a".repeat(64)}`);
  assert.equal(observed.headers["x-bf-broker-method"], "POST");
  assert.equal(observed.headers["x-bf-broker-path"], "/api/agents/wolfie_openclaw/post");
  assert.equal(observed.headers["x-bf-broker-content-type"], "application/json");
  assert.deepEqual(observed.body, { candidate_id: "candidate-real-20260722" });
});

test("flattens the parent broker envelope and preserves upstream retry truth", async (t) => {
  const { state } = await makeState(t, "broker-inspect");
  const broker = createServer((_, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      ok: true,
      code: "broker_response",
      exit_code: 0,
      response: {
        status: 503,
        ok: false,
        content_type: "application/json",
        retry_after: "120",
        encoding: "json",
        body: { code: "visual_verifier_unavailable", retryAfterSeconds: 120 },
      },
    }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const result = await runCli(state, [], cycleRequest(port), runtimeEnv(), 20_000);
  assert.equal(result.value.status, "blocked");
  const capture = JSON.parse(await readFile(join(state, "fake-broker-capture.json"), "utf8"));
  assert.deepEqual(capture, {
    is_error: true,
    broker: {
      status: 503,
      ok: false,
      retry_after: "120",
      body: { code: "visual_verifier_unavailable", retryAfterSeconds: 120 },
    },
  });
  assert.equal(JSON.stringify(capture).includes("exit_code"), false);
  assert.equal(JSON.stringify(capture).includes("broker_response"), false);
});

test("treats a parent broker failure inside HTTP 200 as an MCP error", async (t) => {
  const { state } = await makeState(t, "broker-inspect");
  const broker = createServer((_, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      ok: false,
      code: "broker_network_failed",
      exit_code: 41,
      action: "protected parent diagnostic",
    }));
  });
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const result = await runCli(state, [], cycleRequest(port), runtimeEnv(), 20_000);
  assert.equal(result.value.status, "blocked");
  const capture = JSON.parse(await readFile(join(state, "fake-broker-capture.json"), "utf8"));
  assert.deepEqual(capture, {
    is_error: true,
    broker: { code: "broker_network_failed" },
  });
  assert.equal(JSON.stringify(capture).includes("exit_code"), false);
  assert.equal(JSON.stringify(capture).includes("protected parent diagnostic"), false);
});

test("fails closed on malformed Hermes output and identity mismatch", async (t) => {
  const malformed = await makeState(t, "malformed");
  const broker = createServer((_, response) => response.end("{}"));
  const port = await listen(broker);
  t.after(() => new Promise((resolvePromise) => broker.close(resolvePromise)));
  const invalidResult = await runCli(
    malformed.state,
    [],
    cycleRequest(port),
    runtimeEnv(),
    20_000,
  );
  assert.equal(invalidResult.value.status, "blocked");
  assert.equal(invalidResult.value.code, "hermes_result_invalid_json");

  const mismatchState = await makeState(t, "quiet");
  const request = cycleRequest(port);
  request.runtime_host = { ...RUNTIME_HOST, agent_identity: "another-host" };
  const mismatch = await runCli(mismatchState.state, [], request, runtimeEnv());
  assert.equal(mismatch.value.status, "blocked");
  assert.equal(mismatch.value.code, "runtime_adapter_identity_mismatch");
});
