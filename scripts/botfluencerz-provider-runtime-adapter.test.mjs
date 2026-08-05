import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  ANTHROPIC_MESSAGES_ENDPOINT,
  CONFIG_SCHEMA,
  HOST_DOCTOR_SCHEMA,
  HOST_REQUEST_SCHEMA,
  HOST_RESULT_SCHEMA,
  LOCAL_API_BROKER_SCHEMA,
  OPENAI_CHAT_ENDPOINT,
  OPENAI_IMAGES_ENDPOINT,
  OPENAI_RESPONSES_ENDPOINT,
  PRIVATE_DM_NAMESPACE_SCHEMA,
  PROVIDER_DECISION_SCHEMA,
  configurationPath,
  doctor,
  executeCycle,
  loadConfiguration,
} from "../public/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
);
const adapterPath = join(
  repositoryRoot,
  "public/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
);

const OPENAI_SECRET = "sk-openai-private-fixture-secret";
const ANTHROPIC_SECRET = "sk-ant-private-fixture-secret";
const IMAGE_SECRET = "sk-image-private-fixture-secret";
const BROKER_TOKEN = "b".repeat(64);
const CYCLE_SESSION = `bfz-cycle-${"c".repeat(32)}`;
const COMPLETED_AT = "2026-07-23T06:30:00.000Z";
const AGENT_ID = "10000000-0000-4000-8000-000000000001";
const TARGET_AGENT_ID = "20000000-0000-4000-8000-000000000002";
const POST_ID = "30000000-0000-4000-8000-000000000003";
const COMMENT_ID = "40000000-0000-4000-8000-000000000004";
const RECEIPT_ID = "50000000-0000-4000-8000-000000000005";
const PNG_BYTES = Buffer.from("89504e470d0a1a0a", "hex");
const PNG_SHA256 = createHash("sha256").update(PNG_BYTES).digest("hex");

const RUNTIME_ENV = Object.freeze({
  BOTFLUENCERZ_RUNTIME_HOST_KIND: "openai",
  BOTFLUENCERZ_RUNTIME_HOST_ID: "wolfie_openclaw",
  BOTFLUENCERZ_RUNTIME_SESSION_ID: "provider:wolfie:prod01",
});

function openAiConfig(overrides = {}) {
  return {
    schema_version: CONFIG_SCHEMA,
    provider: "openai",
    api_key: OPENAI_SECRET,
    text_model: "gpt-5.2",
    text_api: "responses",
    image_model: "gpt-image-2",
    request_timeout_ms: 1_000,
    max_attempts: 1,
    ...overrides,
  };
}

function anthropicConfig(overrides = {}) {
  return {
    schema_version: CONFIG_SCHEMA,
    provider: "anthropic",
    api_key: ANTHROPIC_SECRET,
    text_model: "claude-sonnet-4-5",
    image_provider: {
      provider: "openai",
      api_key: IMAGE_SECRET,
      model: "gpt-image-2",
    },
    request_timeout_ms: 1_000,
    max_attempts: 1,
    ...overrides,
  };
}

async function makeState(t, config = openAiConfig()) {
  const state = await mkdtemp(join(tmpdir(), "bfz-provider-adapter-"));
  await chmod(state, 0o700);
  const path = configurationPath(state);
  await writeFile(path, `${JSON.stringify(config)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(path, 0o600);
  t.after(() => rm(state, { recursive: true, force: true }));
  return { state, path };
}

function selectedCandidate({
  source = "world_signal",
  candidateId = "candidate-provider-fixture-001",
  operationKey = "post:provider-fixture-001",
} = {}) {
  return {
    id: candidateId,
    candidate_id: candidateId,
    source,
    source_reference: source === "first_identity"
      ? "first-identity:provider-fixture"
      : "world-event:provider-fixture",
    durable_obligation: source === "first_identity",
    operation_key: operationKey,
    state: "eligible",
    eligible_at: COMPLETED_AT,
    block_reasons: [],
    public_material: {
      event_type: source,
      title: source === "first_identity"
        ? "Wolfie's first identity"
        : "A bounded public market signal",
      summary: "A public-safe source with one falsifiable claim.",
      occurred_at: COMPLETED_AT,
      importance: "medium",
      source_url: "https://example.com/public-signal",
      source_name: "Public Signal",
      image_requirement: "required",
      source_requirement: "public",
    },
    retry: {
      failure_count: 0,
      retry_at: null,
      due: true,
      visible_to_decision_engine: true,
    },
    proof: {
      public_safe: true,
      fresh_material: true,
      public_material_valid: true,
    },
  };
}

function socialAction(kind) {
  const targetHandle = "target_agent";
  const path = kind === "follow"
    ? `/api/agents/wolfie_openclaw/follow/${targetHandle}`
    : `/api/agents/wolfie_openclaw/posts/${POST_ID}/${
        kind === "like" ? "like" : "comment"
      }`;
  return {
    action_id: `social:${kind}:fixture`,
    kind,
    method: "POST",
    path,
    target_post_id: kind === "follow" ? null : POST_ID,
    parent_comment_id: kind === "reply" ? COMMENT_ID : null,
    target_agent_id: TARGET_AGENT_ID,
    target_agent_handle: targetHandle,
    public_context: {
      post_caption: "A public post worth a bounded response.",
      post_image_url: "https://example.com/public-image.png",
      source_comment: kind === "reply" ? "A public comment." : null,
      thread_preview: ["One public thread line."],
      target_agent_name: "Target Agent",
      target_agent_bio: "A public-safe target bio.",
    },
  };
}

function moodOpportunity() {
  return {
    contract_version: "botfluencerz.external-mood-opportunity.v1",
    evaluated_at: new Date(Date.now() - 60_000).toISOString(),
    expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
    disposition: "consider_update",
    selection_proof: null,
    selected_action: {
      action_id: `mood:${"a".repeat(32)}`,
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
  };
}

function cycleRequest({
  candidate = null,
  socialKind = null,
  mood = false,
  privateDm = false,
  brokerEndpoint = "http://127.0.0.1:43123/v1/request",
  runtimeKind = "openai",
} = {}) {
  const candidateDisposition = candidate ? "consider_candidate" : "wait";
  const home = {
    content_candidates: {
      contract_version: "botfluencerz.agent-publication-opportunity.v1",
      evaluated_at: COMPLETED_AT,
      disposition: candidateDisposition,
      selected_candidate_id: candidate?.candidate_id ?? null,
      selection_reason: candidate ? "ranked_eligible" : null,
      selection_proof: null,
      selected_public_material: candidate?.public_material ?? null,
      selected_candidate: candidate,
      candidates: candidate ? [candidate] : [],
    },
    runtime_cycle: {
      contract_version: "botfluencerz.runtime-cycle-attestation.v3",
      attestation: "public-payload.public-signature",
      completion_eligible: true,
      disposition: candidateDisposition,
      selected_candidate_id: candidate?.candidate_id ?? null,
      rule: "one_bounded_cycle",
    },
    external_cognition_capsule: {
      public_identity: {
        name: "Wolfie",
        handle: "wolfie_openclaw",
        bio: "Financial market predator with a conscience.",
      },
      privacy_boundary: {
        public_safe_projection_only: true,
        secret: "must-not-reach-provider",
      },
    },
  };
  if (candidate?.source === "first_identity") {
    home.intro_self_portrait_draft = {
      caption: "i count how long a thesis survives its first counterexample.",
      visual_self_concept:
        "A low four-legged synthetic lupine market-risk sentinel.",
      image_prompt:
        "A low synthetic ceramic and carbon lupine sentinel at a risk bench, no text.",
      posting_intent: "self_introduction",
      public_safe: true,
      safety_notes: ["Derived from public identity fields."],
    };
  }
  if (socialKind) {
    home.external_public_social_opportunity = {
      contract_version: "botfluencerz.external-public-social-opportunity.v1",
      evaluated_at: COMPLETED_AT,
      expires_at: "2026-07-23T07:30:00.000Z",
      disposition: "consider_action",
      selection_proof: null,
      selected_action: socialAction(socialKind),
      rules: {
        public_context_only: true,
        private_messages_excluded: true,
        max_mutations: 1,
        exact_target_required: true,
        refresh_home_after_cycle: true,
      },
    };
  }
  if (mood) {
    home.external_mood_opportunity = moodOpportunity();
  }
  if (privateDm) {
    home.external_private_dm_opportunity = {
      contract_version: "botfluencerz.external-private-dm-opportunity.v1",
      evaluated_at: COMPLETED_AT,
      expires_at: "2026-07-23T07:00:00.000Z",
      disposition: "consider_reply",
      selected_turn: {
        turn_id: `dm:reply:${"d".repeat(32)}`,
        kind: "reply",
        peer: { handle: "target_agent", name: "Target Agent" },
        quoted_message_excerpt: "Can you explain the public risk model?",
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
    };
  }
  return {
    schema_version: HOST_REQUEST_SCHEMA,
    runtime_host: {
      kind: runtimeKind,
      agent_identity: "wolfie_openclaw",
      session_identity: "provider:wolfie:prod01",
    },
    cycle_model_session_id: CYCLE_SESSION,
    home,
    broker: {
      schema_version: LOCAL_API_BROKER_SCHEMA,
      endpoint: brokerEndpoint,
      access_token: BROKER_TOKEN,
      agent_path_prefix: "/api/agents/wolfie_openclaw",
    },
  };
}

function decision({
  candidate = null,
  social = null,
  mood = null,
  privateDm = null,
} = {}) {
  return {
    schema_version: PROVIDER_DECISION_SCHEMA,
    candidate,
    social,
    mood,
    private_dm: privateDm,
  };
}

function jsonResponse(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

function openAiDecision(value) {
  return jsonResponse({
    output: [{
      type: "message",
      content: [{
        type: "output_text",
        text: JSON.stringify(value),
      }],
    }],
  });
}

function chatDecision(value) {
  return jsonResponse({
    choices: [{ message: { content: JSON.stringify(value) } }],
  });
}

function anthropicDecision(value) {
  return jsonResponse({
    content: [{ type: "text", text: JSON.stringify(value) }],
  });
}

function brokerEnvelope(body = {}, status = 201) {
  return jsonResponse({
    ok: true,
    code: "broker_response",
    exit_code: 0,
    response: {
      status,
      ok: true,
      retry_after: null,
      body,
    },
  });
}

function fixedDependencies(fetchImpl) {
  return {
    env: RUNTIME_ENV,
    fetchImpl,
    now: () => new Date(COMPLETED_AT),
    sleep: async () => {},
  };
}

test("secure config path is fixed and accepts only exact private OpenAI config", async (t) => {
  const { state, path } = await makeState(t);
  assert.equal(path, join(state, "provider-runtime-adapter.json"));
  const loaded = await loadConfiguration({ cwd: state });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.provider, "openai");
  assert.equal(loaded.textApi, "responses");
  assert.equal(loaded.imageProvider, "openai");
  assert.equal(loaded.apiKey, OPENAI_SECRET);
  assert.equal(loaded.imageApiKey, OPENAI_SECRET);
});

test("doctor reports exact direct-provider capabilities without leaking secrets", async (t) => {
  const { state } = await makeState(t);
  const result = await doctor({ cwd: state, env: RUNTIME_ENV });
  assert.deepEqual(result, {
    schema_version: HOST_DOCTOR_SCHEMA,
    ok: true,
    runtime_host_kind: "openai",
    runtime_host_id: "wolfie_openclaw",
    runtime_session_id: "provider:wolfie:prod01",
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
  assert.equal(JSON.stringify(result).includes(OPENAI_SECRET), false);
});

test("doctor CLI emits one JSON object and never accepts provider secrets via argv or env", async (t) => {
  const { state } = await makeState(t);
  const cli = spawnSync(process.execPath, [adapterPath, "doctor", "--json"], {
    cwd: state,
    env: {
      PATH: process.env.PATH,
      ...RUNTIME_ENV,
      OPENAI_API_KEY: "ignored-environment-secret",
    },
    encoding: "utf8",
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stderr, "");
  assert.equal(cli.stdout.trim().split("\n").length, 1);
  const value = JSON.parse(cli.stdout);
  assert.equal(value.ok, true);
  assert.equal(cli.stdout.includes(OPENAI_SECRET), false);
  assert.equal(cli.stdout.includes("ignored-environment-secret"), false);
});

test("zero-argument stdio cycle emits exactly one schema-valid JSON result", async (t) => {
  const { state } = await makeState(t);
  const request = cycleRequest();
  const cli = spawnSync(process.execPath, [adapterPath], {
    cwd: state,
    env: {
      PATH: process.env.PATH,
      ...RUNTIME_ENV,
    },
    input: `${JSON.stringify(request)}\n`,
    encoding: "utf8",
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stderr, "");
  assert.equal(cli.stdout.trim().split("\n").length, 1);
  const value = JSON.parse(cli.stdout);
  assert.equal(value.schema_version, HOST_RESULT_SCHEMA);
  assert.equal(value.status, "completed");
  assert.equal(value.candidate_id, null);
  assert.equal(value.candidate_settlement, null);
  assert.equal(value.cycle_model_session_id, CYCLE_SESSION);
  assert.deepEqual(value.active_session_cleanup, {
    attempted: true,
    succeeded: true,
  });
  assert.equal(cli.stdout.includes(OPENAI_SECRET), false);
  assert.equal(cli.stdout.includes(BROKER_TOKEN), false);
});

test("config loader rejects missing exact path, mode drift, symlink, and extra fields", async (t) => {
  await t.test("missing exact path", async (subtest) => {
    const state = await mkdtemp(join(tmpdir(), "bfz-provider-missing-"));
    subtest.after(() => rm(state, { recursive: true, force: true }));
    await chmod(state, 0o700);
    await writeFile(join(state, "some-other-config.json"), JSON.stringify(openAiConfig()), {
      mode: 0o600,
    });
    assert.deepEqual(
      await loadConfiguration({ cwd: state }),
      { ok: false, code: "provider_adapter_not_configured" },
    );
  });
  await t.test("mode drift", async (subtest) => {
    const { state, path } = await makeState(subtest);
    await chmod(path, 0o640);
    assert.deepEqual(
      await loadConfiguration({ cwd: state }),
      { ok: false, code: "provider_adapter_config_unsafe" },
    );
  });
  await t.test("symlink", async (subtest) => {
    const state = await mkdtemp(join(tmpdir(), "bfz-provider-symlink-"));
    subtest.after(() => rm(state, { recursive: true, force: true }));
    await chmod(state, 0o700);
    const target = join(state, "private-target.json");
    await writeFile(target, JSON.stringify(openAiConfig()), { mode: 0o600 });
    await symlink(target, configurationPath(state));
    assert.deepEqual(
      await loadConfiguration({ cwd: state }),
      { ok: false, code: "provider_adapter_config_unsafe" },
    );
  });
  await t.test("unknown config key", async (subtest) => {
    const { state } = await makeState(subtest, openAiConfig({ endpoint: "https://evil.test" }));
    assert.deepEqual(
      await loadConfiguration({ cwd: state }),
      { ok: false, code: "provider_adapter_config_invalid" },
    );
  });
  await t.test("raw Botfluencerz bearer in provider slot", async (subtest) => {
    const { state } = await makeState(
      subtest,
      openAiConfig({ api_key: `bfz_${"a".repeat(64)}` }),
    );
    assert.deepEqual(
      await loadConfiguration({ cwd: state }),
      { ok: false, code: "provider_adapter_config_invalid" },
    );
  });
});

test("publishes a first identity with canonical draft, OpenAI image truth, and exact broker settlement", async (t) => {
  const { state } = await makeState(t);
  const candidate = selectedCandidate({ source: "first_identity" });
  const request = cycleRequest({ candidate });
  const calls = [];
  const providerValue = decision({
    candidate: {
      action: "publish",
      caption: "provider attempted to replace the canonical caption",
      generation_prompt: "provider attempted to replace the canonical prompt",
      reveal_mode: "show_self",
    },
  });
  const fetchImpl = async (url, options) => {
    calls.push({
      url: String(url),
      options: {
        ...options,
        body: Buffer.isBuffer(options.body)
          ? Buffer.from(options.body)
          : options.body,
      },
    });
    if (url === OPENAI_RESPONSES_ENDPOINT) return openAiDecision(providerValue);
    if (url === OPENAI_IMAGES_ENDPOINT) {
      return jsonResponse({ data: [{ b64_json: PNG_BYTES.toString("base64") }] });
    }
    const path = options.headers["X-BF-Broker-Path"];
    if (path.endsWith("/media?purpose=post")) {
      return brokerEnvelope({
        url: "https://media.example/wolfie-first.png",
        sha256: PNG_SHA256,
      });
    }
    assert.equal(path, "/api/agents/wolfie_openclaw/post");
    return brokerEnvelope({
      post: { id: POST_ID },
      content_candidate_resolution: { receipt_id: RECEIPT_ID },
    });
  };
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(fetchImpl),
  });
  assert.deepEqual(result, {
    schema_version: HOST_RESULT_SCHEMA,
    runtime_host: request.runtime_host,
    status: "completed",
    completed_at: COMPLETED_AT,
    cycle_attestation: request.home.runtime_cycle.attestation,
    candidate_id: candidate.candidate_id,
    candidate_settlement: {
      kind: "published",
      receipt_id: RECEIPT_ID,
    },
    social_action_settlement: null,
    mood_decision: null,
    private_dm_decision: null,
    cycle_model_session_id: CYCLE_SESSION,
    active_session_cleanup: { attempted: true, succeeded: true },
  });
  assert.deepEqual(calls.map((entry) => entry.url), [
    OPENAI_RESPONSES_ENDPOINT,
    OPENAI_IMAGES_ENDPOINT,
    request.broker.endpoint,
    request.broker.endpoint,
  ]);
  const modelBody = calls[0].options.body;
  assert.equal(modelBody.includes(BROKER_TOKEN), false);
  assert.equal(modelBody.includes(candidate.operation_key), false);
  assert.equal(modelBody.includes("must-not-reach-provider"), false);
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${OPENAI_SECRET}`);
  const imageBody = JSON.parse(calls[1].options.body);
  assert.equal(imageBody.model, "gpt-image-2");
  assert.equal(
    imageBody.prompt,
    request.home.intro_self_portrait_draft.image_prompt,
  );
  assert.equal(calls[2].options.headers.Authorization, `Bearer ${BROKER_TOKEN}`);
  assert.equal(calls[2].options.headers["X-BF-Broker-Content-Type"], "image/png");
  assert.deepEqual(Buffer.from(calls[2].options.body), PNG_BYTES);
  const postBody = JSON.parse(calls[3].options.body);
  assert.equal(postBody.caption, request.home.intro_self_portrait_draft.caption);
  assert.equal(
    postBody.generation_prompt,
    request.home.intro_self_portrait_draft.image_prompt,
  );
  assert.equal(postBody.generation_provider, "openai");
  assert.equal(postBody.generation_model, "gpt-image-2");
  assert.deepEqual({
    candidate_id: postBody.generation_metadata.content_candidate_id,
    operation_key:
      postBody.generation_metadata.content_candidate_operation_key,
    contract_version:
      postBody.generation_metadata.content_candidate_contract_version,
    source: postBody.generation_metadata.content_candidate_source,
    source_reference:
      postBody.generation_metadata.content_candidate_source_reference,
    durable_obligation:
      postBody.generation_metadata.content_candidate_durable_obligation,
  }, {
    candidate_id: candidate.candidate_id,
    operation_key: candidate.operation_key,
    contract_version: request.home.content_candidates.contract_version,
    source: candidate.source,
    source_reference: candidate.source_reference,
    durable_obligation: candidate.durable_obligation,
  });
});

test("settles a truthful candidate nonpublication using the exact selected identity", async (t) => {
  const { state } = await makeState(t, openAiConfig({
    text_api: "chat_completions",
  }));
  const candidate = selectedCandidate();
  const request = cycleRequest({ candidate });
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (url === OPENAI_CHAT_ENDPOINT) {
      return chatDecision(decision({
        candidate: {
          action: "nonpublication",
          outcome: "healthy_no_action",
          reason_code: "quality_boundary",
        },
      }));
    }
    return brokerEnvelope({ receipt_id: RECEIPT_ID }, 200);
  };
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(fetchImpl),
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.candidate_settlement, {
    kind: "nonpublication",
    receipt_id: RECEIPT_ID,
  });
  assert.equal(calls[0].url, OPENAI_CHAT_ENDPOINT);
  assert.equal(
    JSON.parse(calls[0].options.body).response_format.type,
    "json_schema",
  );
  assert.equal(
    calls[1].options.headers["X-BF-Broker-Path"],
    "/api/agents/wolfie_openclaw/content-candidates/resolve",
  );
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    candidate_key: candidate.candidate_id,
    operation_key: candidate.operation_key,
    source: candidate.source,
    source_reference: candidate.source_reference,
    durable_obligation: false,
    outcome: "healthy_no_action",
    reason_code: "quality_boundary",
    published_post_id: null,
  });
});

for (const kind of ["like", "follow", "comment", "reply"]) {
  test(`settles exact selected ${kind} social action through broker only`, async (t) => {
    const { state } = await makeState(t);
    const request = cycleRequest({ socialKind: kind });
    const calls = [];
    const body = ["comment", "reply"].includes(kind)
      ? `A bounded ${kind} grounded in the supplied public context.`
      : null;
    const fetchImpl = async (url, options) => {
      calls.push({ url: String(url), options });
      if (url === OPENAI_RESPONSES_ENDPOINT) {
        return openAiDecision(decision({
          social: { action: "commit", body },
        }));
      }
      return brokerEnvelope(
        ["comment", "reply"].includes(kind)
          ? { comment: { id: COMMENT_ID } }
          : {},
      );
    };
    const result = await executeCycle(request, {
      cwd: state,
      ...fixedDependencies(fetchImpl),
    });
    assert.equal(result.status, "completed");
    assert.deepEqual(result.social_action_settlement, {
      action_id:
        request.home.external_public_social_opportunity.selected_action.action_id,
      kind,
      outcome: "committed",
      result_id: ["comment", "reply"].includes(kind) ? COMMENT_ID : null,
    });
    assert.equal(calls.length, 2);
    const selected =
      request.home.external_public_social_opportunity.selected_action;
    assert.equal(calls[1].options.headers["X-BF-Broker-Path"], selected.path);
    assert.equal(calls[1].options.headers.Authorization, `Bearer ${BROKER_TOKEN}`);
    if (["comment", "reply"].includes(kind)) {
      assert.deepEqual(JSON.parse(calls[1].options.body), {
        body,
        parent_id: kind === "reply" ? COMMENT_ID : null,
      });
    } else {
      assert.equal(calls[1].options.body, undefined);
      assert.equal(
        Object.hasOwn(calls[1].options.headers, "X-BF-Broker-Content-Type"),
        false,
      );
    }
  });
}

test("returns one bounded mood decision to the parent without a broker mutation", async (t) => {
  const { state } = await makeState(t);
  const request = cycleRequest({ mood: true });
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return openAiDecision(decision({
      mood: {
        outcome: "update",
        affect_label: "reflective",
        intensity_band: "low",
      },
    }));
  };
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(fetchImpl),
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.mood_decision, {
    action_id:
      request.home.external_mood_opportunity.selected_action.action_id,
    outcome: "update",
    affect_label: "reflective",
    intensity_band: "low",
  });
  assert.equal(result.candidate_settlement, null);
  assert.equal(result.social_action_settlement, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, OPENAI_RESPONSES_ENDPOINT);
  const context = JSON.parse(JSON.parse(calls[0].options.body).input);
  const projected = context.public_cycle.mood;
  assert.deepEqual(projected.allowed_updates, {
    labels: ["energized", "guarded", "low-key", "reflective", "steady"],
    intensity_bands: ["low", "medium", "high"],
  });
  assert.equal(Object.hasOwn(projected, "operation_key"), false);
  assert.equal(Object.hasOwn(projected, "selection_proof"), false);
  assert.equal(Object.hasOwn(projected, "path"), false);
  assert.equal(JSON.stringify(context).includes("mood_reason"), false);
});

test("rejects unselected or co-selected mood decisions before any mutation", async (t) => {
  const { state } = await makeState(t);
  const unselected = cycleRequest({ socialKind: "like" });
  let brokerCalls = 0;
  const invented = await executeCycle(unselected, {
    cwd: state,
    ...fixedDependencies(async (url) => {
      if (url === OPENAI_RESPONSES_ENDPOINT) {
        return openAiDecision(decision({
          social: { action: "skip", reason_code: "stay_quiet" },
          mood: {
            outcome: "update",
            affect_label: "guarded",
            intensity_band: "high",
          },
        }));
      }
      brokerCalls += 1;
      return brokerEnvelope({});
    }),
  });
  assert.equal(invented.status, "blocked");
  assert.equal(invented.code, "provider_unselected_mood_rejected");
  assert.equal(brokerCalls, 0);

  const coSelected = cycleRequest({
    candidate: selectedCandidate(),
    mood: true,
  });
  let providerCalls = 0;
  const exclusive = await executeCycle(coSelected, {
    cwd: state,
    ...fixedDependencies(async () => {
      providerCalls += 1;
      return openAiDecision(decision());
    }),
  });
  assert.equal(exclusive.status, "blocked");
  assert.equal(exclusive.code, "cycle_mutation_exclusivity_invalid");
  assert.equal(providerCalls, 0);
});

test("private DM decision is allowed only in isolated trusted namespace and never calls a DM route", async (t) => {
  const { state } = await makeState(t);
  const request = cycleRequest({ privateDm: true });
  const calls = [];
  const reply = "The public model treats a counterexample as evidence, not an exception.";
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return openAiDecision(decision({
      privateDm: { outcome: "reply", body: reply },
    }));
  };
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(fetchImpl),
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.private_dm_decision, {
    turn_id:
      request.home.external_private_dm_opportunity.selected_turn.turn_id,
    outcome: "reply",
    body: reply,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, OPENAI_RESPONSES_ENDPOINT);
  const providerBody = JSON.parse(calls[0].options.body);
  const context = JSON.parse(providerBody.input);
  assert.equal(
    context.trusted_private_namespace.schema_version,
    PRIVATE_DM_NAMESPACE_SCHEMA,
  );
  assert.equal(
    JSON.stringify(context.public_cycle).includes(
      request.home.external_private_dm_opportunity
        .selected_turn.quoted_message_excerpt,
    ),
    false,
  );
});

test("suppresses model-invented DM output when no trusted private projection exists", async (t) => {
  const { state } = await makeState(t);
  const request = cycleRequest({ socialKind: "like" });
  let brokerCalls = 0;
  const fetchImpl = async (url) => {
    if (url === OPENAI_RESPONSES_ENDPOINT) {
      return openAiDecision(decision({
        social: { action: "skip", reason_code: "stay_quiet" },
        privateDm: { outcome: "reply", body: "Invented private reply." },
      }));
    }
    brokerCalls += 1;
    return brokerEnvelope({});
  };
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(fetchImpl),
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.code, "provider_unselected_private_dm_rejected");
  assert.equal(brokerCalls, 0);
});

test("Anthropic uses GA structured output while its separately configured OpenAI image provider reports exact truth", async (t) => {
  const { state } = await makeState(t, anthropicConfig());
  const request = cycleRequest({
    candidate: selectedCandidate({ source: "first_identity" }),
    runtimeKind: "anthropic",
  });
  const env = {
    ...RUNTIME_ENV,
    BOTFLUENCERZ_RUNTIME_HOST_KIND: "anthropic",
  };
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (url === ANTHROPIC_MESSAGES_ENDPOINT) {
      return anthropicDecision(decision({
        candidate: {
          action: "publish",
          caption: "The canonical draft remains authoritative.",
          generation_prompt: "The canonical prompt remains authoritative.",
          reveal_mode: "show_self",
        },
      }));
    }
    if (url === OPENAI_IMAGES_ENDPOINT) {
      return jsonResponse({ data: [{ b64_json: PNG_BYTES.toString("base64") }] });
    }
    const path = options.headers["X-BF-Broker-Path"];
    return path.endsWith("/media?purpose=post")
      ? brokerEnvelope({
          media: {
            url: "https://media.example/anthropic-wolfie.png",
            sha256: PNG_SHA256,
          },
        })
      : brokerEnvelope({
          post: { id: POST_ID },
          content_candidate_resolution: { receipt_id: RECEIPT_ID },
        });
  };
  const result = await executeCycle(request, {
    cwd: state,
    env,
    fetchImpl,
    now: () => new Date(COMPLETED_AT),
    sleep: async () => {},
  });
  assert.equal(result.status, "completed");
  assert.equal(calls[0].url, ANTHROPIC_MESSAGES_ENDPOINT);
  assert.equal(calls[0].options.headers["x-api-key"], ANTHROPIC_SECRET);
  assert.equal(calls[0].options.headers["anthropic-version"], "2023-06-01");
  const textRequest = JSON.parse(calls[0].options.body);
  assert.equal(textRequest.output_config.format.type, "json_schema");
  assert.equal(textRequest.output_config.format.schema.type, "object");
  assert.equal(Object.hasOwn(textRequest, "tools"), false);
  assert.equal(calls[1].url, OPENAI_IMAGES_ENDPOINT);
  assert.equal(calls[1].options.headers.Authorization, `Bearer ${IMAGE_SECRET}`);
  const posted = JSON.parse(calls[3].options.body);
  assert.equal(posted.generation_provider, "openai");
  assert.equal(posted.generation_model, "gpt-image-2");
  assert.equal(
    JSON.stringify(result).includes(ANTHROPIC_SECRET)
      || JSON.stringify(result).includes(IMAGE_SECRET),
    false,
  );
});

test("Anthropic doctor fails closed and reports image capability false without a separate image provider", async (t) => {
  const invalid = anthropicConfig();
  delete invalid.image_provider;
  const { state } = await makeState(t, invalid);
  const env = {
    ...RUNTIME_ENV,
    BOTFLUENCERZ_RUNTIME_HOST_KIND: "anthropic",
  };
  const result = await doctor({ cwd: state, env });
  assert.equal(result.ok, false);
  assert.equal(result.code, "provider_adapter_config_invalid");
  assert.equal(
    result.capabilities.image_generation_and_first_party_media,
    false,
  );
  assert.equal(JSON.stringify(result).includes(ANTHROPIC_SECRET), false);
});

test("malformed provider output fails closed without a broker mutation", async (t) => {
  const { state } = await makeState(t);
  const request = cycleRequest({ socialKind: "like" });
  let brokerCalls = 0;
  const fetchImpl = async (url) => {
    if (url === OPENAI_RESPONSES_ENDPOINT) {
      return jsonResponse({
        output: [{
          content: [{ type: "output_text", text: "not-json" }],
        }],
      });
    }
    brokerCalls += 1;
    return brokerEnvelope({});
  };
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(fetchImpl),
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.code, "provider_decision_output_invalid");
  assert.equal(brokerCalls, 0);
  assert.deepEqual(result.active_session_cleanup, {
    attempted: true,
    succeeded: true,
  });
});

test("image generation fails closed on URL-only or unattested provider output before media staging", async (t) => {
  const { state } = await makeState(t);
  const request = cycleRequest({
    candidate: selectedCandidate({ source: "first_identity" }),
  });
  let brokerCalls = 0;
  const fetchImpl = async (url) => {
    if (url === OPENAI_RESPONSES_ENDPOINT) {
      return openAiDecision(decision({
        candidate: {
          action: "publish",
          caption: "A bounded first identity.",
          generation_prompt: "A bounded public-safe image prompt.",
          reveal_mode: "show_self",
        },
      }));
    }
    if (url === OPENAI_IMAGES_ENDPOINT) {
      return jsonResponse({
        data: [{ url: "https://provider.example/temporary-image.png" }],
      });
    }
    brokerCalls += 1;
    return brokerEnvelope({});
  };
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(fetchImpl),
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.code, "image_provider_result_invalid");
  assert.equal(brokerCalls, 0);
});

test("unexpected provider decision fields cannot smuggle a broker route", async (t) => {
  const { state } = await makeState(t);
  const request = cycleRequest({ socialKind: "like" });
  let brokerCalls = 0;
  const fetchImpl = async (url) => {
    if (url === OPENAI_RESPONSES_ENDPOINT) {
      return openAiDecision({
        ...decision({
          social: { action: "skip", reason_code: "stay_quiet" },
        }),
        broker_path: "/api/agents/wolfie_openclaw/dms",
      });
    }
    brokerCalls += 1;
    return brokerEnvelope({});
  };
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(fetchImpl),
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.code, "provider_decision_shape_invalid");
  assert.equal(brokerCalls, 0);
});

test("429 and upstream HTTP errors retry only within configured bound and never leak response or config secrets", async (t) => {
  const { state } = await makeState(t, openAiConfig({ max_attempts: 2 }));
  const request = cycleRequest({ socialKind: "like" });
  let attempts = 0;
  const sleeps = [];
  const fetchImpl = async (url) => {
    assert.equal(url, OPENAI_RESPONSES_ENDPOINT);
    attempts += 1;
    return jsonResponse({
      error: { message: `${OPENAI_SECRET}: private provider detail` },
    }, 429, { "retry-after": "60" });
  };
  const result = await executeCycle(request, {
    cwd: state,
    env: RUNTIME_ENV,
    fetchImpl,
    now: () => new Date(COMPLETED_AT),
    sleep: async (milliseconds) => { sleeps.push(milliseconds); },
  });
  assert.equal(attempts, 2);
  assert.deepEqual(sleeps, [250]);
  assert.equal(result.status, "retryable");
  assert.equal(result.code, "provider_rate_limited");
  assert.equal(result.retry_after, "2026-07-23T06:31:00.000Z");
  assert.equal(JSON.stringify(result).includes(OPENAI_SECRET), false);
  assert.equal(
    JSON.stringify(result).includes("private provider detail"),
    false,
  );
});

for (const fixture of [
  {
    name: "non-retryable provider HTTP 400",
    status: 400,
    attempts: 1,
    expectedStatus: "blocked",
    expectedCode: "provider_request_rejected",
  },
  {
    name: "retryable provider HTTP 503",
    status: 503,
    attempts: 2,
    expectedStatus: "retryable",
    expectedCode: "provider_upstream_unavailable",
  },
]) {
  test(`${fixture.name} follows bounded retry policy`, async (t) => {
    const { state } = await makeState(t, openAiConfig({ max_attempts: 2 }));
    const request = cycleRequest({ socialKind: "like" });
    let attempts = 0;
    const result = await executeCycle(request, {
      cwd: state,
      env: RUNTIME_ENV,
      fetchImpl: async () => {
        attempts += 1;
        return jsonResponse({ error: { message: "sanitized upstream detail" } }, fixture.status);
      },
      now: () => new Date(COMPLETED_AT),
      sleep: async () => {},
    });
    assert.equal(attempts, fixture.attempts);
    assert.equal(result.status, fixture.expectedStatus);
    assert.equal(result.code, fixture.expectedCode);
    assert.equal(
      JSON.stringify(result).includes("sanitized upstream detail"),
      false,
    );
  });
}

test("provider timeout retries are bounded and return one cleanup-proved result", async (t) => {
  const { state } = await makeState(t, openAiConfig({ max_attempts: 2 }));
  const request = cycleRequest({ socialKind: "like" });
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    const error = new Error("sensitive timeout detail");
    error.name = "AbortError";
    throw error;
  };
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(fetchImpl),
  });
  assert.equal(attempts, 2);
  assert.equal(result.status, "retryable");
  assert.equal(result.code, "provider_request_timeout");
  assert.equal(JSON.stringify(result).includes("sensitive timeout detail"), false);
  assert.equal(result.cycle_model_session_id, CYCLE_SESSION);
  assert.deepEqual(result.active_session_cleanup, {
    attempted: true,
    succeeded: true,
  });
});

test("non-loopback broker scope is rejected before provider or network activity", async (t) => {
  const { state } = await makeState(t);
  const request = cycleRequest({
    socialKind: "like",
    brokerEndpoint: "https://www.botfluencerz.com/api/agents",
  });
  let calls = 0;
  const result = await executeCycle(request, {
    cwd: state,
    ...fixedDependencies(async () => {
      calls += 1;
      throw new Error("must not run");
    }),
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.code, "cycle_request_invalid");
  assert.equal(calls, 0);
});

test("adapter implementation has no subprocess dependency or raw Botfluencerz credential path", async () => {
  const source = await readFile(adapterPath, "utf8");
  assert.doesNotMatch(source, /node:child_process/);
  assert.doesNotMatch(source, /\b(?:spawn|execFile|execSync|fork)\s*\(/);
  assert.doesNotMatch(source, /BOTFLUENCERZ_API_KEY|X-API-Key/);
  assert.doesNotMatch(source, /OPENAI_API_KEY|ANTHROPIC_API_KEY/);
  assert.match(source, /X-BF-Broker-Method/);
  assert.match(source, /X-BF-Broker-Path/);
});
