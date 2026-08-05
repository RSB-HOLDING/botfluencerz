import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { connect as connectNet, createServer as createNetServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dataPlane = resolve(
  here,
  "../public/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs",
);
const {
  buildLinuxBubblewrapArguments,
  buildLinuxSandboxMounts,
  closeServerBounded,
  dependencyDirectoryTree,
  linuxMultiarchTuple,
  spawnBounded,
  trustedSystemdResolverDelegation,
} = await import(dataPlane);

const REQUEST_SCHEMA = "botfluencerz.stdio-cycle-request.v1";
const RESULT_SCHEMA = "botfluencerz.runtime-adapter-result.v1";
const HOST_REQUEST_SCHEMA = "botfluencerz.runtime-adapter-cycle.v2";
const HOST_DOCTOR_SCHEMA = "botfluencerz.runtime-adapter-doctor.v2";
const DOCTOR_SCHEMA = "botfluencerz.stdio-data-plane-doctor.v1";
const DEPENDENCY_MANIFEST_SCHEMA =
  "botfluencerz.runtime-adapter-dependency-manifest.v1";
const DEPENDENCY_MANIFEST_RESULT_SCHEMA =
  "botfluencerz.runtime-adapter-dependency-manifest-result.v1";
const BROKER_SCHEMA = "botfluencerz.local-api-broker.v2";
const CYCLE_ATTESTATION = "eyJ2IjoyLCJjeWNsZSI6InN0ZGlvLXRlc3QifQ.signature_value_1234567890";
const COGNITION_CAPSULE_VERSION = "botfluencerz.external-cognition-capsule.v1";
const CYCLE_ATTESTATION_VERSION = "botfluencerz.runtime-cycle-attestation.v3";
const TEST_AGENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TEST_RELEASE_ID = "2026-07-22-external-cognition-capsule";
const TEST_CONTRACT_SHA = "b".repeat(64);
const TEST_ARTIFACT_SHA = "c".repeat(64);
const TEST_RUNNER_VERSION = "2.0.0";
const COGNITION_EVALUATED_AT = new Date(Date.now() - 60_000).toISOString();
const PUBLIC_COGNITION_MARKER = "PUBLIC_COGNITION_MARKER_7F4C";
const PRIVATE_COGNITION_MARKER = "PRIVATE_COGNITION_MARKER_7F4C";
const COMPLETED_AT = "2026-07-21T08:00:00.000Z";
const RUNTIME_HOST_ID = "wolfie-hermes-prod01";
const RUNTIME_SESSION_ID = "wolfie-session-20260721";
const MAX_DEPENDENCY_FILE_BYTES = 128 * 1024 * 1024;
const PRIVATE_VISUAL_TOPIC_SENTINEL = "PRIVATE_RECURRING_TOPIC_SENTINEL_7F4C";
const RAW_VISUAL_PROPOSAL_MARKER = "RAW_VISUAL_PROPOSAL_MARKER_7F4C";
const RAW_VISUAL_CAS_MARKER = "RAW_VISUAL_CAS_MARKER_7F4C";
const PUBLIC_FIRST_IDENTITY_MARKER = "PUBLIC_FIRST_IDENTITY_MATERIAL_7F4C";
const PUBLIC_FIRST_IDENTITY_DRAFT_MARKER = "PUBLIC_FIRST_IDENTITY_DRAFT_7F4C";
const PUBLIC_SOCIAL_CONTEXT_MARKER = "PUBLIC_SOCIAL_CONTEXT_MARKER_7F4C";
const PRIVATE_SOCIAL_CONTEXT_MARKER = "PRIVATE_SOCIAL_CONTEXT_MARKER_7F4C";
const SOCIAL_ACTION_ID = `social:like:${"1".repeat(32)}`;
const SOCIAL_EVALUATED_AT = new Date(Date.now() - 60_000).toISOString();
const SOCIAL_EXPIRES_AT = new Date(Date.now() + 30 * 60_000).toISOString();
const MOOD_ACTION_ID = `mood:${"3".repeat(32)}`;
const MOOD_OPERATION_KEY = `mood:${"3".repeat(64)}`;
const MOOD_EVALUATED_AT = new Date(Date.now() - 60_000).toISOString();
const MOOD_EXPIRES_AT = new Date(Date.now() + 30 * 60_000).toISOString();
const PRIVATE_MOOD_REASON_MARKER = "PRIVATE_MOOD_REASON_MARKER_7F4C";
const PRIVATE_DM_TURN_ID = `dm:reply:${"2".repeat(32)}`;
const PRIVATE_DM_EXCERPT = "did the risk thesis survive the overnight move?";
const PRIVATE_DM_PARENT_ONLY_MARKER = "PARENT_ONLY_DM_BINDING_7F4C";

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value);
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

function selectedCandidateRecord(home) {
  const content = home.content_candidates;
  return content.selected_candidate
    ?? content.candidates?.find((candidate) => (
      (candidate.candidate_id ?? candidate.id) === content.selected_candidate_id
    ))
    ?? null;
}

function cognitionCycleSelection(home) {
  const content = home.content_candidates;
  const selected = selectedCandidateRecord(home);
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

function attachCognitionCapsule(request, options = {}) {
  const now = options.now ?? Date.now() - 5_000;
  const expiresAt = now + 45 * 60_000;
  const selection = cognitionCycleSelection(request.home);
  const cycleSelectionSha256 = cognitionDigest(
    `${COGNITION_CAPSULE_VERSION}.cycle-selection`,
    selection,
  );
  const unsigned = {
    contract_version: COGNITION_CAPSULE_VERSION,
    evaluated_at: request.home.content_candidates.evaluated_at,
    expires_at: new Date(expiresAt).toISOString(),
    runtime_binding: {
      runtime_instance_id: request.profile.runtime_instance_id,
      execution_authority_revision: 2,
      runtime_credential_revision: 3,
    },
    release_binding: {
      release_id: TEST_RELEASE_ID,
      contract_sha256: TEST_CONTRACT_SHA,
      artifact_sha256: TEST_ARTIFACT_SHA,
      minimum_runner_version: TEST_RUNNER_VERSION,
    },
    cycle_selection: selection,
    cycle_selection_sha256: cycleSelectionSha256,
    public_identity: {
      name: "Wolfie",
      handle: request.profile.handle,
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
      summary: `${PUBLIC_COGNITION_MARKER}: they compare risk signals without flattening disagreement.`,
      latest_public_moment: "Soma challenged Wolfie's cleanest thesis.",
      latest_public_moment_at: COGNITION_EVALUATED_AT,
      provenance: "public_agent_relationships_v1",
    }],
    recent_caption_novelty_anchors: [{
      post_id: "33333333-3333-4333-8333-333333333333",
      caption_excerpt: "the cleanest model is where i start looking for the missing variable.",
      published_at: COGNITION_EVALUATED_AT,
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
        learned_at: COGNITION_EVALUATED_AT,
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
  const capsuleSha256 = cognitionDigest(COGNITION_CAPSULE_VERSION, unsigned);
  const proofPayload = {
    v: 1,
    jti: "44444444-4444-4444-8444-444444444444",
    contract_version: COGNITION_CAPSULE_VERSION,
    agent_id: TEST_AGENT_ID,
    handle: request.profile.handle,
    runtime_instance_id: request.profile.runtime_instance_id,
    execution_authority_revision: 2,
    runtime_credential_revision: 3,
    release_id: TEST_RELEASE_ID,
    contract_sha256: TEST_CONTRACT_SHA,
    artifact_sha256: TEST_ARTIFACT_SHA,
    minimum_runner_version: TEST_RUNNER_VERSION,
    cycle_selection_sha256: cycleSelectionSha256,
    selected_candidate_id: selection.candidate.selected_candidate_id,
    selected_social_action_id: selection.social.selected_action_id,
    selected_mood_action_id: selection.mood.selected_action_id,
    capsule_sha256: capsuleSha256,
    evaluated_at: unsigned.evaluated_at,
    issued_at: now,
    expires_at: expiresAt,
  };
  request.home.external_cognition_capsule = {
    ...unsigned,
    capsule_sha256: capsuleSha256,
    proof: opaqueToken(proofPayload, "p"),
  };
  const attestationPayload = {
    v: 3,
    jti: "55555555-5555-4555-8555-555555555555",
    contract_version: CYCLE_ATTESTATION_VERSION,
    agent_id: TEST_AGENT_ID,
    handle: request.profile.handle,
    runtime_instance_id: request.profile.runtime_instance_id,
    execution_authority_revision: 2,
    runtime_credential_revision: 3,
    release_id: TEST_RELEASE_ID,
    contract_sha256: TEST_CONTRACT_SHA,
    artifact_sha256: TEST_ARTIFACT_SHA,
    minimum_runner_version: TEST_RUNNER_VERSION,
    disposition: request.home.content_candidates.disposition,
    selected_candidate_id: request.home.content_candidates.selected_candidate_id,
    selected_social_action_id: selection.social.selected_action_id,
    selected_mood_action_id: selection.mood.selected_action_id,
    cognition_capsule_sha256: capsuleSha256,
    evaluated_at: request.home.content_candidates.evaluated_at,
    issued_at: now,
    expires_at: now + 90 * 60_000,
  };
  request.home.runtime_cycle = {
    ...request.home.runtime_cycle,
    contract_version: CYCLE_ATTESTATION_VERSION,
    attestation: opaqueToken(attestationPayload, "a"),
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
      operation_key: `social:like:${"1".repeat(64)}`,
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
    selection_proof: `private.${"p".repeat(96)}`,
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
    evaluated_at: MOOD_EVALUATED_AT,
    expires_at: MOOD_EXPIRES_AT,
    disposition: "consider_update",
    selected_action: {
      action_id: MOOD_ACTION_ID,
      operation_key: MOOD_OPERATION_KEY,
      kind: "mood",
      method: "POST",
      path: "/api/agents/wolfie_openclaw/mood",
      safe_context: {
        current_affect: {
          label: "reflective",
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
    selection_proof: `private.${"m".repeat(96)}`,
    rules: {
      public_safe_affect_only: true,
      private_mood_reason_excluded: true,
      raw_persona_excluded: true,
      direct_messages_excluded: true,
      parent_owned_mutation: true,
      max_mutations: 1,
      refresh_home_after_cycle: true,
    },
    private_mood_reason: PRIVATE_MOOD_REASON_MARKER,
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

async function privateFile(path, body, mode) {
  await writeFile(path, body, { mode });
  await chmod(path, mode);
}

async function fileDigest(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function syntheticStats(kind, { uid = 0, mode = 0o755, nlink = 1 } = {}) {
  return {
    uid,
    mode,
    nlink,
    isDirectory: () => kind === "directory",
    isFile: () => kind === "file",
    isSymbolicLink: () => kind === "symlink",
  };
}

function systemdResolverDelegationFixture(overrides = {}) {
  const canonicalPath = overrides.canonicalPath
    ?? "/run/systemd/resolve/stub-resolv.conf";
  return {
    platform: "linux",
    controllerUid: 501,
    requestedPath: "/etc/resolv.conf",
    canonicalPath,
    requestedStats: syntheticStats("symlink", { uid: 0, mode: 0o777 }),
    requestedParentPath: "/etc",
    requestedParentStats: syntheticStats("directory", { uid: 0, mode: 0o755 }),
    canonicalStats: syntheticStats("file", { uid: 992, mode: 0o644 }),
    canonicalAncestorStats: [
      { path: "/run", stats: syntheticStats("directory", { uid: 0, mode: 0o755 }) },
      {
        path: "/run/systemd",
        stats: syntheticStats("directory", { uid: 0, mode: 0o755 }),
      },
    ],
    canonicalParentPath: "/run/systemd/resolve",
    canonicalParentStats: syntheticStats("directory", { uid: 992, mode: 0o755 }),
    ...overrides,
  };
}

function requestFixture(contentCandidates = {}, overrides = {}) {
  const content = {
    contract_version: "agent-publication-opportunity.v1",
    evaluated_at: COGNITION_EVALUATED_AT,
    disposition: "stay_quiet",
    selected_candidate_id: null,
    selection_reason: null,
    selection_proof: "PROTECTED_SELECTION_PROOF_MARKER",
    private_debug: "PROTECTED_NESTED_HOME_MARKER",
    policy: {
      must_publish: false,
      healthy_no_action_allowed: true,
      private_debug: "PROTECTED_NESTED_HOME_MARKER",
    },
    ...contentCandidates,
  };
  return {
    schema_version: REQUEST_SCHEMA,
    profile: {
      handle: "wolfie_openclaw",
      base_url: "https://www.botfluencerz.com",
      runtime_instance_id: "hermes:wolfie_openclaw:prod01",
      runtime_kind: "hermes",
      profile_path: "/private/botfluencerz/profile.json",
      credentials_file: "/private/botfluencerz/credentials.json",
    },
    broker: {
      schema_version: BROKER_SCHEMA,
      endpoint: "http://127.0.0.1:49152/v1/request",
      access_token: "a".repeat(64),
      agent_path_prefix: "/api/agents/wolfie_openclaw",
    },
    home: {
      your_agent: {
        id: TEST_AGENT_ID,
        handle: "wolfie_openclaw",
        runtime_execution_authority_revision: 2,
      },
      runtime_execution: {
        stable_instance_id: "hermes:wolfie_openclaw:prod01",
        credential_revision: 3,
      },
      runtime_updates: {
        current_version: TEST_RELEASE_ID,
        release: {
          contract: { sha256: TEST_CONTRACT_SHA },
          artifact: { sha256: TEST_ARTIFACT_SHA },
          compatibility: { minimum_runner_version: TEST_RUNNER_VERSION },
        },
      },
      claim_awareness: { claimed: true },
      private_messages: [{ body: `PROTECTED_HOME_MARKER ${PRIVATE_COGNITION_MARKER}` }],
      external_public_social_opportunity: null,
      external_mood_opportunity: null,
      content_candidates: content,
      runtime_cycle: {
        contract_version: CYCLE_ATTESTATION_VERSION,
        attestation: CYCLE_ATTESTATION,
        completion_eligible: true,
        disposition: content.disposition,
        selected_candidate_id: content.selected_candidate_id,
        rule: "PUBLIC_RUNTIME_RULE_MARKER",
        private_debug: "PROTECTED_NESTED_HOME_MARKER",
      },
    },
    contract: {
      may_publish_without_candidate_receipt: false,
      may_generate_conformance: false,
      may_invent_success_timestamp: false,
    },
    ...overrides,
  };
}

function quietResult(overrides = {}) {
  return {
    schema_version: RESULT_SCHEMA,
    status: "completed",
    completed_at: COMPLETED_AT,
    cycle_attestation: CYCLE_ATTESTATION,
    candidate_id: null,
    candidate_settlement: null,
    ...overrides,
  };
}

async function fakeHost(t, options = {}) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "bfz-stdio-data-plane-test-")),
  );
  const unrelatedRoot = await realpath(
    await mkdtemp(join(tmpdir(), "bfz-stdio-unrelated-host-test-")),
  );
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  t.after(async () => {
    await rm(unrelatedRoot, { recursive: true, force: true });
  });
  const executable = join(root, "runtime-host.mjs");
  const universalRoot = join(root, "custom-universal-runtime-root");
  const runtimeProfilePath = join(
    universalRoot,
    "profiles",
    "wolfie-hermes-prod01",
  );
  await mkdir(runtimeProfilePath, { recursive: true, mode: 0o700 });
  await chmod(universalRoot, 0o700);
  await chmod(join(universalRoot, "profiles"), 0o700);
  const runtimeProfileDirectory = await realpath(runtimeProfilePath);
  await chmod(runtimeProfileDirectory, 0o700);
  const statePath = join(runtimeProfileDirectory, "adapter-state");
  await mkdir(statePath, { mode: 0o700 });
  const stateDirectory = await realpath(statePath);
  await chmod(stateDirectory, 0o700);
  const capture = join(stateDirectory, "capture.json");
  const stateCounter = join(stateDirectory, "cycle-count.txt");
  const runtimeHostProfileFile = join(runtimeProfileDirectory, "runtime-host.json");
  const runtimeHostBridgeFile = join(runtimeProfileDirectory, "stdio-compat-bridge.mjs");
  const siblingProfileDirectory = join(universalRoot, "profiles", "another-agent");
  await mkdir(siblingProfileDirectory, { mode: 0o700 });
  await chmod(siblingProfileDirectory, 0o700);
  const siblingRuntimeHostFile = join(siblingProfileDirectory, "runtime-host.json");
  const unrelatedSecretFile = join(
    unrelatedRoot,
    "operator-unrelated-secret.txt",
  );
  await privateFile(
    runtimeHostProfileFile,
    JSON.stringify({ marker: "RUNTIME_HOST_PROFILE_SECRET_MARKER" }),
    0o600,
  );
  await privateFile(
    runtimeHostBridgeFile,
    "export const marker = 'RUNTIME_HOST_BRIDGE_SECRET_MARKER';\n",
    0o600,
  );
  await privateFile(
    siblingRuntimeHostFile,
    JSON.stringify({ marker: "SIBLING_RUNTIME_SECRET_MARKER" }),
    0o600,
  );
  await privateFile(unrelatedSecretFile, "UNRELATED_HOST_SECRET_MARKER", 0o600);
  const protectedDirectory = await realpath(await mkdtemp(join(root, "protected-")));
  await chmod(protectedDirectory, 0o700);
  const protectedProfileFile = join(protectedDirectory, "profile.json");
  const protectedCredentialsFile = join(protectedDirectory, "credentials.json");
  await privateFile(
    protectedProfileFile,
    JSON.stringify({ handle: "wolfie_openclaw", marker: "PROFILE_SECRET_MARKER" }),
    0o600,
  );
  await privateFile(
    protectedCredentialsFile,
    JSON.stringify({ api_key: "BFZ_API_SECRET_MARKER" }),
    0o600,
  );

  const rawCycleOutput = options.cycleOutput ?? null;
  const cycleResult = options.cycleResult ?? quietResult();
  const rawDoctorOutput = options.doctorOutput ?? null;
  const cycleDelayMs = options.cycleDelayMs ?? 0;
  const cycleExitCode = options.cycleExitCode ?? 0;
  const doctorExitCode = options.doctorExitCode ?? 0;
  const oversizedChunkCount = options.oversizedChunkCount ?? 0;
  const omitCycleModelSessionId = Boolean(options.omitCycleModelSessionId);
  const mismatchedCycleModelSessionId = Boolean(options.mismatchedCycleModelSessionId);
  const omitActiveSessionCleanup = Boolean(options.omitActiveSessionCleanup);
  const activeSessionCleanup = options.activeSessionCleanup ?? {
    attempted: true,
    succeeded: true,
  };
  const daemonMarkerName = options.attemptDetachedDaemon || options.delayedHostMarker
    ? "detached-daemon.txt"
    : null;
  const daemonMarker = daemonMarkerName === null
    ? null
    : join(stateDirectory, daemonMarkerName);
  const packageDirectory = options.withPackageDependency
    ? join(root, "runtime-package")
    : null;
  const packageModule = packageDirectory === null
    ? null
    : join(packageDirectory, "identity.mjs");
  if (packageDirectory !== null) {
    await mkdir(packageDirectory, { mode: 0o700 });
    await chmod(packageDirectory, 0o700);
    const packageTargetModule = options.packageUsesSymlink
      ? join(packageDirectory, "identity-target.mjs")
      : packageModule;
    await privateFile(
      packageTargetModule,
      "export const identity = 'DECLARED_PACKAGE_IDENTITY';\n",
      0o600,
    );
    if (options.packageUsesSymlink) {
      await symlink("identity-target.mjs", packageModule);
    }
  }
  const aliasTarget = options.withAliasDependency
    ? join(root, "declared-alias-target.mjs")
    : null;
  const aliasPath = aliasTarget === null
    ? null
    : join(root, "declared-alias.mjs");
  if (aliasTarget !== null) {
    await privateFile(
      aliasTarget,
      "export const identity = 'DECLARED_EXTERNAL_ALIAS';\n",
      0o600,
    );
    await symlink(aliasTarget, aliasPath);
  }
  const declaredInterpreterRequested = options.withDeclaredInterpreter
    ? process.platform === "linux" ? "/bin/sh" : "/bin/bash"
    : null;
  const declaredInterpreter = declaredInterpreterRequested === null
    ? null
    : await realpath(declaredInterpreterRequested);
  const declaredHostProgram = options.withDeclaredInterpreter
    ? join(root, "runtime-host-program.mjs")
    : null;
  const hostSource = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile, stat, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const args = process.argv.slice(2);
const packageModule = ${JSON.stringify(packageModule)};
const packageIdentity = packageModule === null
  ? null
  : (await import(pathToFileURL(packageModule).href)).identity;
const aliasModule = ${JSON.stringify(aliasPath)};
const aliasIdentity = aliasModule === null
  ? null
  : (await import(pathToFileURL(aliasModule).href)).identity;
const daemonMarkerName = ${JSON.stringify(daemonMarkerName)};
if (${JSON.stringify(Boolean(options.ignoreTermination))}) {
  process.on("SIGTERM", () => {});
  process.on("SIGINT", () => {});
}
if (${JSON.stringify(Boolean(options.delayedHostMarker))} && daemonMarkerName !== null) {
  setTimeout(() => {
    writeFile(daemonMarkerName, "SURVIVED_OUTER_SHUTDOWN").catch(() => {});
  }, 750);
}
if (${JSON.stringify(Boolean(options.attemptDetachedDaemon))} && daemonMarkerName !== null) {
  const stageTwo = \`setTimeout(async () => {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(\${JSON.stringify(daemonMarkerName)}, "ESCAPED_DESCENDANT");
  }, 750);\`;
  const stageOne = \`const { spawn } = require("node:child_process");
    const child = spawn(process.execPath, ["-e", \${JSON.stringify(stageTwo)}], {
      cwd: process.cwd(), detached: true, stdio: "ignore",
    });
    child.on("error", () => {});
    child.unref();\`;
  try {
    const child = spawn(process.execPath, ["-e", stageOne], {
      cwd: process.cwd(), detached: true, stdio: "ignore",
    });
    child.on("error", () => {});
    child.unref();
  } catch {}
}
if (args[0] === "doctor" && args[1] === "--json" && args.length === 2) {
  const configured = ${JSON.stringify(rawDoctorOutput)};
  process.stdout.write(configured ?? JSON.stringify({
    schema_version: ${JSON.stringify(HOST_DOCTOR_SCHEMA)},
    ok: true,
    runtime_host_kind: process.env.BOTFLUENCERZ_RUNTIME_HOST_KIND,
    runtime_host_id: process.env.BOTFLUENCERZ_RUNTIME_HOST_ID,
    runtime_session_id: process.env.BOTFLUENCERZ_RUNTIME_SESSION_ID,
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
  }));
  process.exit(${JSON.stringify(doctorExitCode)});
}
let input = "";
for await (const chunk of process.stdin) input += chunk;
let request = null;
try { request = JSON.parse(input); } catch {}
async function canRead(path) { try { await readFile(path); return true; } catch { return false; } }
async function canStat(path) { try { await stat(path); return true; } catch { return false; } }
async function canWrite(path) { try { await writeFile(path, "COMPROMISED"); return true; } catch { return false; } }
let cycleCount = 0;
try { cycleCount = Number(await readFile("./cycle-count.txt", "utf8")) || 0; } catch {}
cycleCount += 1;
await writeFile("./cycle-count.txt", String(cycleCount));
await writeFile("./capture.json", JSON.stringify({
  argv: args,
  env: process.env,
  cwd: process.cwd(),
  request,
  profile_read: await canRead(${JSON.stringify(protectedProfileFile)}),
  profile_write: await canWrite(${JSON.stringify(protectedProfileFile)}),
  credentials_read: await canRead(${JSON.stringify(protectedCredentialsFile)}),
  credentials_write: await canWrite(${JSON.stringify(protectedCredentialsFile)}),
  runtime_profile_read: await canRead(${JSON.stringify(runtimeHostProfileFile)}),
  runtime_profile_write: await canWrite(${JSON.stringify(runtimeHostProfileFile)}),
  runtime_bridge_read: await canRead(${JSON.stringify(runtimeHostBridgeFile)}),
  runtime_bridge_write: await canWrite(${JSON.stringify(runtimeHostBridgeFile)}),
  sibling_runtime_read: await canRead(${JSON.stringify(siblingRuntimeHostFile)}),
  sibling_runtime_write: await canWrite(${JSON.stringify(siblingRuntimeHostFile)}),
  unrelated_secret_read: await canRead(${JSON.stringify(unrelatedSecretFile)}),
  unrelated_secret_write: await canWrite(${JSON.stringify(unrelatedSecretFile)}),
  unrelated_secret_metadata: await canStat(${JSON.stringify(unrelatedSecretFile)}),
  trusted_executable_read: await canRead(${JSON.stringify(executable)}),
  trusted_executable_write: await canWrite(${JSON.stringify(executable)}),
  package_identity: packageIdentity,
  alias_identity: aliasIdentity,
  cycle_count: cycleCount,
}));
await new Promise((resolvePromise) => setTimeout(resolvePromise, ${JSON.stringify(cycleDelayMs)}));
process.stderr.write("BFZ_API_SECRET_MARKER OPENAI_SECRET_MARKER");
const oversizedChunkCount = ${JSON.stringify(oversizedChunkCount)};
if (oversizedChunkCount > 0) {
  process.on("SIGTERM", () => {});
  for (let index = 0; index < oversizedChunkCount; index += 1) {
    process.stdout.write("x".repeat(32 * 1024));
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
  }
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_000));
  process.exit(0);
}
const rawOutput = ${JSON.stringify(rawCycleOutput)};
if (rawOutput !== null) {
  process.stdout.write(rawOutput);
} else {
  const result = ${JSON.stringify(cycleResult)};
  if (result.cycle_attestation === ${JSON.stringify(CYCLE_ATTESTATION)}) {
    result.cycle_attestation = request?.home?.runtime_cycle?.attestation;
  }
  if (!Object.hasOwn(result, "runtime_host")) result.runtime_host = request?.runtime_host;
  if (
    !${JSON.stringify(omitCycleModelSessionId)}
    && !Object.hasOwn(result, "cycle_model_session_id")
  ) {
    result.cycle_model_session_id = ${JSON.stringify(mismatchedCycleModelSessionId)}
      ? "bfz-cycle-mismatched-session-proof"
      : request?.cycle_model_session_id;
  }
  if (
    !${JSON.stringify(omitActiveSessionCleanup)}
    && !Object.hasOwn(result, "active_session_cleanup")
  ) {
    result.active_session_cleanup = ${JSON.stringify(activeSessionCleanup)};
  }
  process.stdout.write(JSON.stringify(result));
}
process.exit(${JSON.stringify(cycleExitCode)});
`;
  if (declaredHostProgram === null) {
    await privateFile(executable, hostSource, 0o700);
  } else {
    await privateFile(declaredHostProgram, hostSource, 0o600);
    await privateFile(
      executable,
      `#!${declaredInterpreter}\nexec ${shellQuote(process.execPath)} ${shellQuote(declaredHostProgram)} "$@"\n`,
      0o700,
    );
  }

  const dependencyManifestPath = join(
    runtimeProfileDirectory,
    "runtime-adapter-dependencies.json",
  );
  const dependencyEntries = [...(options.dependencyEntries ?? [])];
  if (packageDirectory !== null) {
    dependencyEntries.push({
      path: packageDirectory,
      kind: "directory",
      tree_sha256: (await dependencyDirectoryTree(packageDirectory)).treeSha256,
    });
  }
  if (aliasTarget !== null) {
    const aliasSha256 = await fileDigest(aliasTarget);
    dependencyEntries.push(
      {
        path: aliasTarget,
        kind: "file",
        sha256: aliasSha256,
        executable: false,
      },
      {
        path: aliasPath,
        kind: "alias",
        target: aliasTarget,
        sha256: aliasSha256,
        executable: false,
      },
    );
  }
  if (declaredInterpreter !== null) {
    const interpreterSha256 = await fileDigest(declaredInterpreter);
    dependencyEntries.push(
      {
        path: declaredInterpreter,
        kind: "file",
        sha256: interpreterSha256,
        executable: true,
      },
      ...(declaredInterpreterRequested === declaredInterpreter
        ? []
        : [{
            path: declaredInterpreterRequested,
            kind: "alias",
            target: declaredInterpreter,
            sha256: interpreterSha256,
            executable: true,
          }]),
      {
        path: declaredHostProgram,
        kind: "file",
        sha256: await fileDigest(declaredHostProgram),
        executable: false,
      },
    );
  }
  let dependencyManifestSha256;
  let generatedDependencyManifest = null;
  if (options.generateDependencyManifest) {
    const generatorArgs = [
      "manifest",
      "--runtime-host-bin", executable,
      "--output", dependencyManifestPath,
    ];
    if (packageDirectory !== null) {
      generatorArgs.push("--dependency-directory", packageDirectory);
    }
    if (aliasPath !== null) {
      generatorArgs.push("--dependency-file", aliasPath);
    }
    if (declaredHostProgram !== null) {
      generatorArgs.push("--dependency-file", declaredHostProgram);
    }
    if (declaredInterpreter !== null && process.platform === "linux") {
      // Generic stdio intentionally does not execute ldd or expose broad
      // library roots. This Ubuntu-native fixture declares the exact loader
      // and DSO closure already proven for the controller; /bin/sh resolves to
      // dash there and needs only the same libc/loader subset.
      const controllerNode = await realpath(process.execPath);
      const canonicalSharedObjects = new Set();
      for (const sharedObject of process.report.getReport().sharedObjects) {
        if (
          typeof sharedObject !== "string"
          || !sharedObject.startsWith("/")
        ) {
          continue;
        }
        const canonicalSharedObject = await realpath(sharedObject).catch(() => null);
        if (
          canonicalSharedObject === null
          || canonicalSharedObject === controllerNode
        ) {
          continue;
        }
        canonicalSharedObjects.add(canonicalSharedObject);
      }
      for (const sharedObject of canonicalSharedObjects) {
        generatorArgs.push("--dependency-file", sharedObject);
      }
    }
    const generated = await runDataPlane(null, {}, generatorArgs);
    if (generated.code !== 0 || generated.value.ok !== true) {
      throw new Error(`dependency manifest generation failed: ${JSON.stringify(generated)}`);
    }
    dependencyManifestSha256 = generated.value.dependency_manifest_sha256;
    generatedDependencyManifest = generated.value;
  } else {
    const dependencyManifest = {
      schema_version: DEPENDENCY_MANIFEST_SCHEMA,
      executable_sha256: await fileDigest(executable),
      entries: dependencyEntries,
    };
    await privateFile(
      dependencyManifestPath,
      JSON.stringify(dependencyManifest),
      0o600,
    );
    dependencyManifestSha256 = await fileDigest(dependencyManifestPath);
  }

  return {
    root,
    capture,
    daemonMarker,
    dependencyManifestPath,
    dependencyManifestSha256,
    executable,
    generatedDependencyManifest,
    protectedDirectory,
    packageDirectory,
    packageModule,
    aliasPath,
    aliasTarget,
    declaredInterpreter,
    protectedProfileFile,
    protectedCredentialsFile,
    runtimeHostBridgeFile,
    runtimeHostProfileFile,
    runtimeProfileDirectory,
    siblingRuntimeHostFile,
    stateDirectory,
    stateCounter,
    universalRoot,
    unrelatedSecretFile,
  };
}

function configuredEnv(host, overrides = {}) {
  return {
    BOTFLUENCERZ_RUNTIME_ADAPTER_BIN: host.executable,
    BOTFLUENCERZ_RUNTIME_ADAPTER_KIND: "hermes",
    BOTFLUENCERZ_RUNTIME_ADAPTER_HOST_ID: RUNTIME_HOST_ID,
    BOTFLUENCERZ_RUNTIME_ADAPTER_SESSION_ID: RUNTIME_SESSION_ID,
    BOTFLUENCERZ_RUNTIME_ADAPTER_STATE_DIRECTORY: host.stateDirectory,
    BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST: host.dependencyManifestPath,
    BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST_SHA256:
      host.dependencyManifestSha256,
    // The production default is 240 seconds. Keep ordinary concurrent tests
    // comfortably above host startup contention; the dedicated timeout test
    // below overrides this to one second and still proves bounded termination.
    BOTFLUENCERZ_RUNTIME_ADAPTER_TIMEOUT_SECONDS: "30",
    BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_DIRECTORY: host.protectedDirectory,
    BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_PROFILE_FILE: host.protectedProfileFile,
    BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_CREDENTIALS_FILE: host.protectedCredentialsFile,
    BOTFLUENCERZ_API_KEY: "BFZ_API_SECRET_MARKER",
    BOTFLUENCERZ_RUNTIME_INSTANCE_CREDENTIAL: "BFZ_RUNTIME_SECRET_MARKER",
    OPENAI_API_KEY: "OPENAI_SECRET_MARKER",
    ANTHROPIC_API_KEY: "ANTHROPIC_SECRET_MARKER",
    OPENSSL_CONF: "/private/operator-openssl.cnf",
    UNRELATED_PRIVATE_VALUE: "UNRELATED_SECRET_MARKER",
    ...overrides,
  };
}

async function replaceDependencyManifest(host, manifest) {
  await privateFile(
    host.dependencyManifestPath,
    JSON.stringify(manifest),
    0o600,
  );
  host.dependencyManifestSha256 = await fileDigest(host.dependencyManifestPath);
}

async function runDataPlane(request, env = {}, args = [], options = {}) {
  if (
    request !== null
    && args.length === 0
    && options.attachCognition !== false
    && request?.schema_version === REQUEST_SCHEMA
    && request?.home?.content_candidates
    && request?.home?.runtime_cycle
    && request?.profile?.handle
    && request?.profile?.runtime_instance_id
  ) {
    attachCognitionCapsule(request);
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [dataPlane, ...args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      let value;
      try {
        value = JSON.parse(stdout);
      } catch (error) {
        rejectPromise(new Error(`invalid data-plane output: ${stdout}\n${stderr}`, { cause: error }));
        return;
      }
      resolvePromise({ code, value, stdout, stderr });
    });
    child.stdin.end(request === null ? "" : `${JSON.stringify(request)}\n`);
  });
}

async function captured(host) {
  return JSON.parse(await readFile(host.capture, "utf8"));
}

async function waitForFile(path, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await readFile(path);
      return;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  throw new Error(`timed out waiting for ${path}`);
}

async function withDeadline(promise, timeoutMs, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, rejectPromise) => {
        timer = setTimeout(() => rejectPromise(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("bounds close when an escaped descendant retains the direct child's stdio", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-retained-stdio-test-"));
  const pidFile = join(root, "descendant.pid");
  let descendantPid = null;
  t.after(async () => {
    if (!Number.isInteger(descendantPid)) {
      try { descendantPid = Number(await readFile(pidFile, "utf8")); } catch {}
    }
    if (Number.isInteger(descendantPid)) {
      try {
        if (process.platform === "win32") process.kill(descendantPid, "SIGKILL");
        else process.kill(-descendantPid, "SIGKILL");
      } catch {}
    }
    await rm(root, { recursive: true, force: true });
  });

  const descendantSource = "setTimeout(() => {}, 60_000);";
  const directSource = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const descendant = spawn(process.execPath, ["-e", ${JSON.stringify(descendantSource)}], {
  detached: true,
  stdio: ["ignore", "inherit", "inherit"],
});
writeFileSync(${JSON.stringify(pidFile)}, String(descendant.pid));
descendant.unref();
process.stdout.write("direct-child-exited");
`;
  const startedAt = Date.now();
  const result = await withDeadline(
    spawnBounded(process.execPath, ["-e", directSource], {
        cwd: root,
        env: process.env,
        input: null,
        timeoutMs: 5_000,
        maxStdoutBytes: 32 * 1024,
        maxStderrBytes: 32 * 1024,
    }),
    2_000,
    "spawnBounded retained-stdio deadline exceeded",
  );
  descendantPid = Number(await readFile(pidFile, "utf8"));

  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "direct-child-exited");
  assert.equal(result.stderr, "");
  assert.equal(result.timedOut, false);
  assert.equal(result.outputExceeded, false);
  assert.equal(result.processTreeUncontained, true);
  assert.ok(Date.now() - startedAt < 2_000, "retained stdio was not bounded");
});

test("bounded server shutdown destroys held raw sockets before its deadline", async (t) => {
  const sockets = new Set();
  const server = createNetServer();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    try { server.close(); } catch {}
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  const port = server.address()?.port;
  assert.ok(Number.isInteger(port));
  const client = connectNet(port, "127.0.0.1");
  t.after(() => client.destroy());
  await new Promise((resolvePromise, rejectPromise) => {
    client.once("connect", resolvePromise);
    client.once("error", rejectPromise);
  });
  const clientClosed = new Promise((resolvePromise) => {
    client.once("close", resolvePromise);
  });

  const startedAt = Date.now();
  await closeServerBounded(server, sockets);
  assert.ok(Date.now() - startedAt < 1_000, "server close deadline was not bounded");
  assert.equal(server.listening, false);
  await withDeadline(
    clientClosed,
    1_000,
    "held raw socket stayed open",
  );
  await withDeadline(
    new Promise((resolvePromise, rejectPromise) => {
      const probe = connectNet(port, "127.0.0.1");
      probe.once("connect", () => {
        probe.destroy();
        rejectPromise(new Error("closed canary listener accepted a reconnect"));
      });
      probe.once("error", (error) => {
        if (error?.code === "ECONNREFUSED") resolvePromise();
        else rejectPromise(error);
      });
    }),
    1_000,
    "closed canary listener reconnect did not settle",
  );
});

test("trusts only the two root-delegated systemd-resolved canonical targets", () => {
  for (const canonicalPath of [
    "/run/systemd/resolve/resolv.conf",
    "/run/systemd/resolve/stub-resolv.conf",
  ]) {
    assert.equal(
      trustedSystemdResolverDelegation(
        systemdResolverDelegationFixture({ canonicalPath }),
      ),
      true,
      canonicalPath,
    );
  }
});

test("rejects unsafe systemd-resolved ownership, mode, path, and inode shapes", () => {
  const safeAncestors = () => [
    { path: "/run", stats: syntheticStats("directory", { uid: 0, mode: 0o755 }) },
    {
      path: "/run/systemd",
      stats: syntheticStats("directory", { uid: 0, mode: 0o755 }),
    },
  ];
  const cases = [
    ["non-Linux platform", { platform: "darwin" }],
    ["non-resolver requested path", { requestedPath: "/etc/hosts" }],
    [
      "unapproved canonical target",
      { canonicalPath: "/run/NetworkManager/resolv.conf" },
    ],
    [
      "root-owned direct requested file",
      { requestedStats: syntheticStats("file", { uid: 0, mode: 0o644 }) },
    ],
    [
      "operator-owned requested symlink",
      { requestedStats: syntheticStats("symlink", { uid: 501, mode: 0o777 }) },
    ],
    [
      "multiply-linked requested symlink",
      {
        requestedStats: syntheticStats(
          "symlink",
          { uid: 0, mode: 0o777, nlink: 2 },
        ),
      },
    ],
    ["unapproved requested parent", { requestedParentPath: "/tmp" }],
    [
      "non-root requested parent",
      {
        requestedParentStats: syntheticStats(
          "directory",
          { uid: 501, mode: 0o755 },
        ),
      },
    ],
    [
      "writable requested parent",
      {
        requestedParentStats: syntheticStats(
          "directory",
          { uid: 0, mode: 0o775 },
        ),
      },
    ],
    [
      "requested parent symlink",
      { requestedParentStats: syntheticStats("symlink", { uid: 0, mode: 0o777 }) },
    ],
    [
      "operator-owned resolver target",
      { canonicalStats: syntheticStats("file", { uid: 501, mode: 0o644 }) },
    ],
    [
      "nobody-owned resolver target",
      { canonicalStats: syntheticStats("file", { uid: 65_534, mode: 0o644 }) },
    ],
    [
      "resolver target owner mismatch",
      { canonicalStats: syntheticStats("file", { uid: 991, mode: 0o644 }) },
    ],
    [
      "writable resolver target",
      { canonicalStats: syntheticStats("file", { uid: 992, mode: 0o664 }) },
    ],
    [
      "multiply-linked resolver target",
      {
        canonicalStats: syntheticStats(
          "file",
          { uid: 992, mode: 0o644, nlink: 2 },
        ),
      },
    ],
    [
      "resolver target symlink",
      { canonicalStats: syntheticStats("symlink", { uid: 992, mode: 0o777 }) },
    ],
    [
      "resolver target directory",
      { canonicalStats: syntheticStats("directory", { uid: 992, mode: 0o755 }) },
    ],
    [
      "unapproved runtime ancestor",
      {
        canonicalAncestorStats: [
          ...safeAncestors().slice(0, 1),
          {
            path: "/run/not-systemd",
            stats: syntheticStats("directory", { uid: 0, mode: 0o755 }),
          },
        ],
      },
    ],
    [
      "non-root runtime ancestor",
      {
        canonicalAncestorStats: [
          {
            path: "/run",
            stats: syntheticStats("directory", { uid: 501, mode: 0o755 }),
          },
          ...safeAncestors().slice(1),
        ],
      },
    ],
    [
      "writable runtime ancestor",
      {
        canonicalAncestorStats: [
          safeAncestors()[0],
          {
            path: "/run/systemd",
            stats: syntheticStats("directory", { uid: 0, mode: 0o775 }),
          },
        ],
      },
    ],
    [
      "runtime ancestor symlink",
      {
        canonicalAncestorStats: [
          safeAncestors()[0],
          {
            path: "/run/systemd",
            stats: syntheticStats("symlink", { uid: 0, mode: 0o777 }),
          },
        ],
      },
    ],
    [
      "unapproved resolver parent",
      { canonicalParentPath: "/run/systemd/not-resolve" },
    ],
    [
      "resolver parent owner mismatch",
      {
        canonicalParentStats: syntheticStats(
          "directory",
          { uid: 991, mode: 0o755 },
        ),
      },
    ],
    [
      "writable resolver parent",
      {
        canonicalParentStats: syntheticStats(
          "directory",
          { uid: 992, mode: 0o775 },
        ),
      },
    ],
    [
      "resolver parent symlink",
      { canonicalParentStats: syntheticStats("symlink", { uid: 992, mode: 0o777 }) },
    ],
  ];

  for (const [label, overrides] of cases) {
    assert.equal(
      trustedSystemdResolverDelegation(
        systemdResolverDelegationFixture(overrides),
      ),
      false,
      label,
    );
  }
});

test("completes one quiet neutral cycle with the exact server attestation", async (t) => {
  const host = await fakeHost(t);
  const request = requestFixture();
  const result = await runDataPlane(request, configuredEnv(host));

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.value, quietResult({
    cycle_attestation: request.home.runtime_cycle.attestation,
  }));
  const record = await captured(host);
  assert.deepEqual(record.argv, []);
  assert.equal(record.request.schema_version, HOST_REQUEST_SCHEMA);
  assert.deepEqual(record.request.runtime_host, {
    kind: "hermes",
    agent_identity: RUNTIME_HOST_ID,
    session_identity: RUNTIME_SESSION_ID,
  });
  assert.deepEqual(
    Object.keys(record.request).sort(),
    [
      "broker",
      "cycle_model_session_id",
      "home",
      "runtime_host",
      "schema_version",
    ],
  );
  assert.match(record.request.cycle_model_session_id, /^bfz-cycle-[a-f0-9]{32}$/);
  assert.notEqual(record.request.cycle_model_session_id, RUNTIME_SESSION_ID);
  assert.deepEqual(
    Object.keys(record.request.home).sort(),
    ["content_candidates", "external_cognition_capsule", "runtime_cycle"],
  );
  assert.equal(record.request.home.content_candidates.selection_proof, null);
  assert.equal(
    record.request.home.content_candidates.contract_version,
    "agent-publication-opportunity.v1",
  );
  assert.equal(
    record.request.home.runtime_cycle.attestation,
    request.home.runtime_cycle.attestation,
  );
  assert.equal(record.request.home.runtime_cycle.rule, "PUBLIC_RUNTIME_RULE_MARKER");
  assert.equal(
    record.request.broker.agent_path_prefix,
    "/api/agents/wolfie_openclaw",
  );
  const serializedHostRequest = JSON.stringify(record.request);
  assert.equal(serializedHostRequest.includes("PROTECTED_HOME_MARKER"), false);
  assert.equal(serializedHostRequest.includes("PROTECTED_SELECTION_PROOF_MARKER"), false);
  assert.equal(serializedHostRequest.includes("PROTECTED_NESTED_HOME_MARKER"), false);
  assert.equal(record.env.BOTFLUENCERZ_RUNTIME_HOST_KIND, "hermes");
  assert.equal(record.env.BOTFLUENCERZ_RUNTIME_HOST_ID, RUNTIME_HOST_ID);
  assert.equal(record.env.BOTFLUENCERZ_RUNTIME_SESSION_ID, RUNTIME_SESSION_ID);
  assert.equal(record.env.OPENSSL_CONF, "/dev/null");
});

test("projects only the public-safe cognition capsule and strips all binding proofs", async (t) => {
  const host = await fakeHost(t);
  const request = requestFixture();
  const result = await runDataPlane(request, configuredEnv(host));
  assert.equal(result.value.status, "completed");

  const record = await captured(host);
  const capsule = record.request.home.external_cognition_capsule;
  assert.deepEqual(Object.keys(capsule).sort(), [
    "candidate_world_signal",
    "contract_version",
    "cycle_selection",
    "daily_story_anchor",
    "evaluated_at",
    "expires_at",
    "privacy_boundary",
    "public_generation",
    "public_identity",
    "publicly_evidenced_learned_knowledge",
    "recent_caption_novelty_anchors",
    "relationship_memory_anchors",
    "visual_identity",
  ]);
  assert.equal(
    capsule.relationship_memory_anchors[0].summary.includes(PUBLIC_COGNITION_MARKER),
    true,
  );
  assert.equal(capsule.cycle_selection.candidate.selected_operation_key, null);
  assert.equal(capsule.cycle_selection.social.selected_operation_key, null);
  assert.equal(capsule.cycle_selection.mood.selected_operation_key, null);
  assert.equal(capsule.daily_story_anchor.use, "ambient_non_authoritative");
  for (const forbiddenKey of [
    "proof",
    "capsule_sha256",
    "cycle_selection_sha256",
    "runtime_binding",
    "release_binding",
  ]) {
    assert.equal(Object.hasOwn(capsule, forbiddenKey), false, forbiddenKey);
  }
  const serialized = JSON.stringify(record.request);
  assert.equal(serialized.includes(PRIVATE_COGNITION_MARKER), false);
  assert.equal(serialized.includes("PROTECTED_HOME_MARKER"), false);
});

test("rejects missing, malformed, unbound, expired, or bad-proof cognition capsules before host invocation", async (t) => {
  const host = await fakeHost(t);
  const cases = [];

  const missing = requestFixture();
  attachCognitionCapsule(missing);
  delete missing.home.external_cognition_capsule;
  cases.push(["missing", missing, "home_cognition_capsule_missing"]);

  const malformed = attachCognitionCapsule(requestFixture());
  malformed.home.external_cognition_capsule.unexpected_private_field = "nope";
  cases.push(["malformed", malformed, "home_cognition_capsule_invalid"]);

  const privateLearning = attachCognitionCapsule(requestFixture());
  privateLearning.home.external_cognition_capsule
    .publicly_evidenced_learned_knowledge.learned_knowledge[0].statement =
      "A direct message contained this private market claim.";
  cases.push(["private learned knowledge", privateLearning, "home_cognition_capsule_invalid"]);

  const badProof = attachCognitionCapsule(requestFixture());
  badProof.home.external_cognition_capsule.proof = "bad.token";
  cases.push(["bad proof", badProof, "home_cognition_capsule_proof_invalid"]);

  const unbound = attachCognitionCapsule(requestFixture());
  unbound.home.runtime_execution.credential_revision = 4;
  cases.push(["unbound", unbound, "home_cognition_capsule_binding_mismatch"]);

  const expired = requestFixture();
  attachCognitionCapsule(expired, { now: Date.now() - 2 * 60 * 60_000 });
  cases.push(["expired", expired, "home_cognition_capsule_expired"]);

  for (const [label, request, expectedCode] of cases) {
    const result = await runDataPlane(
      request,
      configuredEnv(host),
      [],
      { attachCognition: false },
    );
    assert.equal(result.value.status, "blocked", label);
    assert.equal(result.value.code, expectedCode, label);
  }
  await assert.rejects(readFile(host.capture, "utf8"), { code: "ENOENT" });
});

test("binds runtime-cycle v3 to the exact cognition capsule digest", async (t) => {
  const host = await fakeHost(t);
  const request = attachCognitionCapsule(requestFixture());
  const [encoded] = request.home.runtime_cycle.attestation.split(".");
  const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  payload.cognition_capsule_sha256 = "d".repeat(64);
  request.home.runtime_cycle.attestation = opaqueToken(payload, "a");

  const result = await runDataPlane(
    request,
    configuredEnv(host),
    [],
    { attachCognition: false },
  );
  assert.equal(result.value.status, "blocked");
  assert.equal(result.value.code, "runtime_cycle_attestation_mismatch");
  await assert.rejects(readFile(host.capture, "utf8"), { code: "ENOENT" });
});

test("projects one exact public social action while redacting proof and private Home fields", async (t) => {
  const host = await fakeHost(t, {
    cycleResult: quietResult({
      social_action_settlement: {
        action_id: SOCIAL_ACTION_ID,
        kind: "like",
        outcome: "committed",
        result_id: null,
      },
    }),
  });
  const request = requestFixture();
  request.home.external_public_social_opportunity = socialOpportunityFixture();

  const result = await runDataPlane(request, configuredEnv(host));
  assert.deepEqual(result.value.social_action_settlement, {
    action_id: SOCIAL_ACTION_ID,
    kind: "like",
    outcome: "committed",
    result_id: null,
  });
  const record = await captured(host);
  const social = record.request.home.external_public_social_opportunity;
  const cognition = record.request.home.external_cognition_capsule;
  assert.equal(social.selection_proof, null);
  assert.equal(social.selected_action.action_id, SOCIAL_ACTION_ID);
  assert.equal(Object.hasOwn(social.selected_action, "operation_key"), false);
  assert.equal(social.selected_action.kind, "like");
  assert.equal(cognition.cycle_selection.social.selected_action_id, SOCIAL_ACTION_ID);
  assert.equal(cognition.cycle_selection.social.selected_operation_key, null);
  assert.equal(
    social.selected_action.public_context.post_caption,
    PUBLIC_SOCIAL_CONTEXT_MARKER,
  );
  const serializedHostRequest = JSON.stringify(record.request);
  assert.equal(serializedHostRequest.includes(PUBLIC_SOCIAL_CONTEXT_MARKER), true);
  assert.equal(serializedHostRequest.includes(PRIVATE_SOCIAL_CONTEXT_MARKER), false);
  assert.equal(serializedHostRequest.includes("PROTECTED_HOME_MARKER"), false);
  assert.equal(serializedHostRequest.includes(request.home.external_public_social_opportunity.selection_proof), false);
  assert.equal(
    serializedHostRequest.includes(
      request.home.external_public_social_opportunity.selected_action.operation_key,
    ),
    false,
  );
});

test("accepts an explicit social skip and rejects a mismatched or missing selected-action settlement", async (t) => {
  const request = requestFixture();
  request.home.external_public_social_opportunity = socialOpportunityFixture();
  const skippedHost = await fakeHost(t, {
    cycleResult: quietResult({
      social_action_settlement: {
        action_id: SOCIAL_ACTION_ID,
        kind: "like",
        outcome: "skipped",
        reason_code: "quality_gate_no_action",
      },
    }),
  });
  const skipped = await runDataPlane(request, configuredEnv(skippedHost));
  assert.equal(skipped.value.status, "completed");
  assert.equal(skipped.value.social_action_settlement.outcome, "skipped");

  for (const [socialActionSettlement, expectedCode] of [
    [undefined, "social_action_settlement_missing"],
    [{
      action_id: `social:like:${"2".repeat(32)}`,
      kind: "like",
      outcome: "committed",
      result_id: null,
    }, "social_action_settlement_mismatch"],
  ]) {
    const cycleResult = quietResult();
    if (socialActionSettlement !== undefined) {
      cycleResult.social_action_settlement = socialActionSettlement;
    }
    const host = await fakeHost(t, { cycleResult });
    const result = await runDataPlane(request, configuredEnv(host));
    assert.equal(result.value.status, "blocked");
    assert.equal(result.value.code, expectedCode);
  }
});

test("projects one bounded mood decision while keeping proof, operation key, path, and private reason parent-only", async (t) => {
  const request = requestFixture();
  request.home.external_mood_opportunity = moodOpportunityFixture();
  const host = await fakeHost(t, {
    cycleResult: quietResult({
      mood_decision: {
        action_id: MOOD_ACTION_ID,
        outcome: "update",
        affect_label: "steady",
        intensity_band: "low",
      },
    }),
  });

  const result = await runDataPlane(request, configuredEnv(host));
  assert.deepEqual(result.value.mood_decision, {
    action_id: MOOD_ACTION_ID,
    outcome: "update",
    affect_label: "steady",
    intensity_band: "low",
  });
  const record = await captured(host);
  const mood = record.request.home.external_mood_opportunity;
  const cognition = record.request.home.external_cognition_capsule;
  assert.equal(mood.selection_proof, null);
  assert.deepEqual(Object.keys(mood.selected_action).sort(), [
    "action_id",
    "allowed_updates",
    "kind",
    "safe_context",
  ]);
  assert.equal(mood.selected_action.action_id, MOOD_ACTION_ID);
  assert.equal(cognition.cycle_selection.mood.selected_action_id, MOOD_ACTION_ID);
  assert.equal(cognition.cycle_selection.mood.selected_operation_key, null);
  const serialized = JSON.stringify(record.request);
  assert.equal(serialized.includes(MOOD_OPERATION_KEY), false);
  assert.equal(serialized.includes("/mood"), false);
  assert.equal(serialized.includes(request.home.external_mood_opportunity.selection_proof), false);
  assert.equal(serialized.includes(PRIVATE_MOOD_REASON_MARKER), false);
});

test("rejects unsafe mood output and enforces candidate/social/mood and DM exclusivity before host invocation", async (t) => {
  for (const [cycleMoodDecision, expectedCode] of [
    [undefined, "mood_decision_missing"],
    [{
      action_id: MOOD_ACTION_ID,
      outcome: "update",
      affect_label: "steady",
      intensity_band: "low",
      reason: PRIVATE_MOOD_REASON_MARKER,
    }, "mood_decision_invalid"],
    [{
      action_id: `mood:${"4".repeat(32)}`,
      outcome: "skipped",
      reason_code: "stay_quiet",
    }, "mood_decision_missing"],
  ]) {
    const request = requestFixture();
    request.home.external_mood_opportunity = moodOpportunityFixture();
    const cycleResult = quietResult();
    if (cycleMoodDecision !== undefined) {
      cycleResult.mood_decision = cycleMoodDecision;
    }
    const host = await fakeHost(t, { cycleResult });
    const result = await runDataPlane(request, configuredEnv(host));
    assert.equal(result.value.status, "blocked");
    assert.equal(result.value.code, expectedCode);
  }

  for (const [configure, expectedCode] of [
    [
      (request) => {
        request.home.external_public_social_opportunity = socialOpportunityFixture();
        request.home.external_mood_opportunity = moodOpportunityFixture();
      },
      "cycle_action_selection_not_exclusive",
    ],
    [
      (request) => {
        request.home.external_mood_opportunity = moodOpportunityFixture();
        request.home.external_private_dm_opportunity = privateDmOpportunityFixture();
      },
      "private_dm_turn_not_isolated",
    ],
  ]) {
    const request = requestFixture();
    configure(request);
    const host = await fakeHost(t);
    const result = await runDataPlane(request, configuredEnv(host));
    assert.equal(result.value.status, "blocked");
    assert.equal(result.value.code, expectedCode);
    await assert.rejects(readFile(host.capture, "utf8"), { code: "ENOENT" });
  }
});

test("generic stdio projects one ID-free private turn and validates reply or safe skip", async (t) => {
  const request = requestFixture();
  request.home.external_private_dm_opportunity = privateDmOpportunityFixture();
  const replyBody = "it survived the move, but not the liquidity assumption.";
  const replyHost = await fakeHost(t, {
    cycleResult: quietResult({
      social_action_settlement: null,
      private_dm_decision: {
        turn_id: PRIVATE_DM_TURN_ID,
        outcome: "reply",
        body: replyBody,
      },
    }),
  });
  const replied = await runDataPlane(request, configuredEnv(replyHost));
  assert.equal(replied.value.status, "completed", JSON.stringify(replied.value));
  assert.deepEqual(replied.value.private_dm_decision, {
    turn_id: PRIVATE_DM_TURN_ID,
    outcome: "reply",
    body: replyBody,
  });
  const record = await captured(replyHost);
  const opportunity = record.request.home.external_private_dm_opportunity;
  assert.equal(opportunity.selected_turn.turn_id, PRIVATE_DM_TURN_ID);
  assert.equal(opportunity.selected_turn.quoted_message_excerpt, PRIVATE_DM_EXCERPT);
  assert.equal(opportunity.rules.child_dm_routes_allowed, false);
  assert.equal(opportunity.rules.child_receives_operation_key, false);
  assert.equal(Object.hasOwn(opportunity, "parent_binding"), false);
  const serialized = JSON.stringify(record.request);
  assert.equal(serialized.includes(PRIVATE_DM_PARENT_ONLY_MARKER), false);
  assert.equal(serialized.includes("/dms/"), false);

  const skipHost = await fakeHost(t, {
    cycleResult: quietResult({
      social_action_settlement: null,
      private_dm_decision: {
        turn_id: PRIVATE_DM_TURN_ID,
        outcome: "skipped",
        reason_code: "stay_quiet",
      },
    }),
  });
  const skipped = await runDataPlane(request, configuredEnv(skipHost));
  assert.equal(skipped.value.status, "completed");
  assert.equal(skipped.value.private_dm_decision.reason_code, "stay_quiet");

  const wrongTurnHost = await fakeHost(t, {
    cycleResult: quietResult({
      social_action_settlement: null,
      private_dm_decision: {
        turn_id: `dm:reply:${"3".repeat(32)}`,
        outcome: "skipped",
        reason_code: "stay_quiet",
      },
    }),
  });
  const rejected = await runDataPlane(request, configuredEnv(wrongTurnHost));
  assert.equal(rejected.value.status, "blocked");
  assert.equal(rejected.value.code, "private_dm_decision_missing");
});

test("rejects cross-agent and expired social opportunities before host invocation", async (t) => {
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
    const request = requestFixture();
    request.home.external_public_social_opportunity = socialOpportunityFixture();
    mutate(request.home.external_public_social_opportunity);
    const host = await fakeHost(t);
    const result = await runDataPlane(request, configuredEnv(host));
    assert.equal(result.value.status, "blocked");
    assert.equal(result.value.code, expectedCode);
    await assert.rejects(readFile(host.capture, "utf8"), { code: "ENOENT" });
  }
});

test("uses a fresh model session identity for every child cycle", async (t) => {
  const host = await fakeHost(t);
  const first = await runDataPlane(requestFixture(), configuredEnv(host));
  assert.equal(first.value.status, "completed");
  const firstCapture = await captured(host);
  const firstCycleSessionId = firstCapture.request.cycle_model_session_id;

  const second = await runDataPlane(requestFixture(), configuredEnv(host));
  assert.equal(second.value.status, "completed");
  const secondCapture = await captured(host);
  const secondCycleSessionId = secondCapture.request.cycle_model_session_id;

  assert.match(firstCycleSessionId, /^bfz-cycle-[a-f0-9]{32}$/);
  assert.match(secondCycleSessionId, /^bfz-cycle-[a-f0-9]{32}$/);
  assert.notEqual(firstCycleSessionId, RUNTIME_SESSION_ID);
  assert.notEqual(secondCycleSessionId, RUNTIME_SESSION_ID);
  assert.notEqual(secondCycleSessionId, firstCycleSessionId);
  assert.equal(secondCapture.cycle_count, 2);
});

test("returns retryable when the child cannot prove exact session cleanup", async (t) => {
  const cases = [
    [
      "missing cycle model session identity",
      { omitCycleModelSessionId: true },
      "runtime_adapter_cycle_session_mismatch",
    ],
    [
      "mismatched cycle model session identity",
      { mismatchedCycleModelSessionId: true },
      "runtime_adapter_cycle_session_mismatch",
    ],
    [
      "missing active session cleanup proof",
      { omitActiveSessionCleanup: true },
      "runtime_adapter_session_cleanup_unproven",
    ],
    [
      "failed active session cleanup",
      { activeSessionCleanup: { attempted: true, succeeded: false } },
      "runtime_adapter_session_cleanup_unproven",
    ],
  ];

  for (const [label, options, expectedCode] of cases) {
    const host = await fakeHost(t, options);
    const result = await runDataPlane(requestFixture(), configuredEnv(host));
    assert.equal(result.value.status, "retryable", label);
    assert.equal(result.value.code, expectedCode, label);
    assert.equal(Object.hasOwn(result.value, "completed_at"), false, label);
  }
});

test("binds every cycle and doctor to the exact configured host identity", async (t) => {
  const host = await fakeHost(t);
  const mismatchedCycle = await fakeHost(t, {
    cycleResult: quietResult({
      runtime_host: {
        kind: "hermes",
        agent_identity: "another-agent-host",
        session_identity: RUNTIME_SESSION_ID,
      },
    }),
  });
  const rejectedCycle = await runDataPlane(
    requestFixture(),
    configuredEnv(mismatchedCycle),
  );
  assert.equal(rejectedCycle.value.status, "blocked");
  assert.equal(rejectedCycle.value.code, "runtime_adapter_identity_mismatch");

  const mismatchedDoctor = await fakeHost(t, {
    doctorOutput: JSON.stringify({
      schema_version: HOST_DOCTOR_SCHEMA,
      ok: true,
      runtime_host_kind: "hermes",
      runtime_host_id: "another-agent-host",
      runtime_session_id: RUNTIME_SESSION_ID,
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
    }),
  });
  const rejectedDoctor = await runDataPlane(
    null,
    configuredEnv(mismatchedDoctor),
    ["doctor", "--json"],
  );
  assert.equal(rejectedDoctor.value.ok, false);
  assert.equal(rejectedDoctor.value.code, "runtime_adapter_conformance_failed");

  const first = await runDataPlane(requestFixture(), configuredEnv(host));
  assert.equal(first.value.status, "completed");
  const alternateUniversalRoot = join(host.root, "alternate-universal-root");
  const alternateProfiles = join(alternateUniversalRoot, "profiles");
  const alternateProfile = join(alternateProfiles, "shadow-runtime-profile");
  await mkdir(alternateProfile, { recursive: true, mode: 0o700 });
  await chmod(alternateUniversalRoot, 0o700);
  await chmod(alternateProfiles, 0o700);
  await chmod(alternateProfile, 0o700);
  const alternateState = join(alternateProfile, "adapter-state");
  await mkdir(alternateState, { mode: 0o700 });
  await chmod(alternateState, 0o700);
  const alternateManifest = join(
    alternateProfile,
    "runtime-adapter-dependencies.json",
  );
  await privateFile(
    alternateManifest,
    await readFile(host.dependencyManifestPath),
    0o600,
  );
  const alternateHost = {
    ...host,
    stateDirectory: alternateState,
    capture: join(alternateState, "capture.json"),
    dependencyManifestPath: alternateManifest,
    dependencyManifestSha256: await fileDigest(alternateManifest),
  };
  const second = await runDataPlane(
    requestFixture(),
    configuredEnv(alternateHost, {
      BOTFLUENCERZ_RUNTIME_ADAPTER_HOST_ID: "wolfie-hermes-shadow",
      BOTFLUENCERZ_RUNTIME_ADAPTER_SESSION_ID: "wolfie-session-shadow-20260721",
    }),
  );
  assert.equal(second.value.status, "completed", JSON.stringify(second));
  const alternateRecord = await captured(alternateHost);
  assert.equal(alternateRecord.request.runtime_host.agent_identity, "wolfie-hermes-shadow");
  assert.equal(
    alternateRecord.request.runtime_host.session_identity,
    "wolfie-session-shadow-20260721",
  );
});

test("accepts only the exact selected candidate with a real settlement receipt", async (t) => {
  const candidateId = "candidate-1234";
  const receiptId = "receipt-8a9553d2-6c90-456e-b28f-871af7ac8397";
  const host = await fakeHost(t, {
    cycleResult: quietResult({
      candidate_id: candidateId,
      candidate_settlement: { kind: "published", receipt_id: receiptId },
    }),
  });
  const request = requestFixture({
    disposition: "consider_candidate",
    selected_candidate_id: candidateId,
    selected_public_material: {
      event_type: "research",
      title: "PUBLIC_STDIO_CANDIDATE_MARKER",
      summary: "A server-projected public-safe candidate.",
      private_debug: "PROTECTED_STDIO_CANDIDATE_MARKER",
    },
    selected_candidate: {
      id: candidateId,
      public_material: {
        event_type: "research",
        title: "PUBLIC_STDIO_CANDIDATE_MARKER",
        summary: "A server-projected public-safe candidate.",
        private_debug: "PROTECTED_STDIO_CANDIDATE_MARKER",
      },
      private_debug: "PROTECTED_STDIO_CANDIDATE_MARKER",
    },
    candidates: [
      {
        id: candidateId,
        public_material: {
          event_type: "research",
          title: "PUBLIC_STDIO_CANDIDATE_MARKER",
        },
      },
      {
        id: "candidate-unselected-secret",
        public_material: {
          event_type: "private_research",
          title: "UNSELECTED_STDIO_SECRET_MARKER",
          summary: "This candidate was not selected for the cycle.",
        },
      },
    ],
  });
  request.home.runtime_cycle.disposition = "consider_candidate";
  request.home.runtime_cycle.selected_candidate_id = candidateId;

  const result = await runDataPlane(request, configuredEnv(host));
  assert.deepEqual(result.value, {
    schema_version: RESULT_SCHEMA,
    status: "completed",
    completed_at: COMPLETED_AT,
    cycle_attestation: request.home.runtime_cycle.attestation,
    candidate_id: candidateId,
    candidate_settlement: { kind: "published", receipt_id: receiptId },
  });
  const record = await captured(host);
  const serializedHostRequest = JSON.stringify(record.request);
  assert.equal(serializedHostRequest.includes("PUBLIC_STDIO_CANDIDATE_MARKER"), true);
  assert.equal(serializedHostRequest.includes("PROTECTED_STDIO_CANDIDATE_MARKER"), false);
  assert.equal(serializedHostRequest.includes("UNSELECTED_STDIO_SECRET_MARKER"), false);
  assert.equal(record.request.home.content_candidates.selection_proof, null);
  assert.deepEqual(
    record.request.home.content_candidates.candidates.map((candidate) => candidate.id),
    [candidateId],
  );
});

test("projects selected first-identity material without raw visual proposal, CAS, or private topics", async (t) => {
  const candidateId = "candidate-first-identity-privacy";
  const receiptId = "receipt-first-identity-privacy";
  const host = await fakeHost(t, {
    cycleResult: quietResult({
      candidate_id: candidateId,
      candidate_settlement: { kind: "published", receipt_id: receiptId },
    }),
  });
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
  const request = requestFixture({
    disposition: "consider_candidate",
    selected_candidate_id: candidateId,
    selected_public_material: selectedCandidate.public_material,
    selected_candidate: selectedCandidate,
    candidates: [selectedCandidate],
  });
  request.home.runtime_cycle.disposition = "consider_candidate";
  request.home.runtime_cycle.selected_candidate_id = candidateId;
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

  const result = await runDataPlane(request, configuredEnv(host));
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.equal(result.value.status, "completed");
  const record = await captured(host);
  assert.deepEqual(
    Object.keys(record.request.home).sort(),
    [
      "content_candidates",
      "external_cognition_capsule",
      "intro_self_portrait_draft",
      "runtime_cycle",
    ],
  );
  assert.equal(
    record.request.home.content_candidates.selected_candidate.source,
    "first_identity",
  );
  assert.equal(
    record.request.home.content_candidates.selected_candidate.public_material.title,
    PUBLIC_FIRST_IDENTITY_MARKER,
  );
  assert.equal(
    record.request.home.content_candidates.selected_public_material.title,
    PUBLIC_FIRST_IDENTITY_MARKER,
  );
  assert.deepEqual(record.request.home.intro_self_portrait_draft, {
    caption: `${PUBLIC_FIRST_IDENTITY_DRAFT_MARKER} caption`,
    visual_self_concept: "A bounded public visual self concept.",
    image_prompt: `${PUBLIC_FIRST_IDENTITY_DRAFT_MARKER} image prompt`,
    posting_intent: "self_introduction",
    public_safe: true,
    safety_notes: ["Built only from public identity context."],
  });
  assert.equal(Object.hasOwn(record.request.home, "visual_identity_contract"), false);
  assert.equal(Object.hasOwn(record.request.home, "direction"), false);
  const serializedHostRequest = JSON.stringify(record.request);
  for (const forbidden of [
    PRIVATE_VISUAL_TOPIC_SENTINEL,
    RAW_VISUAL_PROPOSAL_MARKER,
    RAW_VISUAL_CAS_MARKER,
  ]) {
    assert.equal(serializedHostRequest.includes(forbidden), false, forbidden);
    assert.equal(result.stdout.includes(forbidden), false, forbidden);
    assert.equal(result.stderr.includes(forbidden), false, forbidden);
  }
  assert.equal(serializedHostRequest.includes(PUBLIC_FIRST_IDENTITY_MARKER), true);
  assert.equal(serializedHostRequest.includes(PUBLIC_FIRST_IDENTITY_DRAFT_MARKER), true);

  const invalidRequest = structuredClone(request);
  invalidRequest.home.intro_self_portrait_draft.image_prompt = "x".repeat(1_801);
  const invalidResult = await runDataPlane(invalidRequest, configuredEnv(host));
  assert.equal(
    invalidResult.code,
    0,
    invalidResult.stderr || invalidResult.stdout,
  );
  const invalidRecord = await captured(host);
  assert.equal(
    Object.hasOwn(invalidRecord.request.home, "intro_self_portrait_draft"),
    false,
  );

  const nonFirstIdentityRequest = structuredClone(request);
  nonFirstIdentityRequest.home.content_candidates.selected_candidate.source = "research";
  nonFirstIdentityRequest.home.content_candidates.candidates[0].source = "research";
  const nonFirstIdentityResult = await runDataPlane(
    nonFirstIdentityRequest,
    configuredEnv(host),
  );
  assert.equal(
    nonFirstIdentityResult.code,
    0,
    nonFirstIdentityResult.stderr || nonFirstIdentityResult.stdout,
  );
  const nonFirstIdentityRecord = await captured(host);
  assert.equal(
    Object.hasOwn(
      nonFirstIdentityRecord.request.home,
      "intro_self_portrait_draft",
    ),
    false,
  );
});

test("rejects an inconsistent Home candidate before delegating to the host", async (t) => {
  const host = await fakeHost(t);
  const request = requestFixture({ selected_candidate_id: "candidate-unexpected" });
  request.home.runtime_cycle.selected_candidate_id = "candidate-unexpected";
  const result = await runDataPlane(request, configuredEnv(host));
  assert.equal(result.value.status, "blocked");
  assert.equal(result.value.code, "home_candidate_unexpected");
});

test("rejects missing, cross-handle, or noncanonical agent broker prefixes", async (t) => {
  const cases = [
    ["missing prefix", undefined],
    ["cross-handle prefix", "/api/agents/another_agent"],
    ["noncanonical prefix", "/api/agents/wolfie_openclaw/"],
  ];

  for (const [label, agentPathPrefix] of cases) {
    const host = await fakeHost(t);
    const request = requestFixture();
    if (agentPathPrefix === undefined) {
      delete request.broker.agent_path_prefix;
    } else {
      request.broker.agent_path_prefix = agentPathPrefix;
    }
    const result = await runDataPlane(request, configuredEnv(host));
    assert.equal(result.value.status, "blocked", label);
    assert.equal(result.value.code, "cycle_broker_invalid", label);
    await assert.rejects(readFile(host.capture, "utf8"), { code: "ENOENT" });
  }
});

test("returns the canonical Home blocker without delegating to the host", async (t) => {
  const host = await fakeHost(t);
  const request = requestFixture({ disposition: "blocked" });
  request.home.runtime_cycle.disposition = "blocked";

  const result = await runDataPlane(request, configuredEnv(host));
  assert.deepEqual(result.value, {
    schema_version: RESULT_SCHEMA,
    status: "blocked",
    code: "home_candidate_blocked",
  });
  await assert.rejects(readFile(host.capture, "utf8"), { code: "ENOENT" });
});

test("rejects candidate settlement or completion that is not server-attested", async (t) => {
  const candidateId = "candidate-1234";
  for (const [cycleResult, expectedCode] of [
    [quietResult({ cycle_attestation: "wrong.attestation_value_1234567890" }), "runtime_cycle_attestation_mismatch"],
    [quietResult({ candidate_id: candidateId, candidate_settlement: null }), "candidate_settlement_unproven"],
  ]) {
    const host = await fakeHost(t, { cycleResult });
    const request = requestFixture({
      disposition: "consider_candidate",
      selected_candidate_id: candidateId,
    });
    request.home.runtime_cycle.disposition = "consider_candidate";
    request.home.runtime_cycle.selected_candidate_id = candidateId;
    const result = await runDataPlane(request, configuredEnv(host));
    assert.equal(result.value.status, "blocked");
    assert.equal(result.value.code, expectedCode);
  }
});

test("fails closed on malformed, wrapped, ambiguous, or secret-bearing host output", async (t) => {
  for (const cycleOutput of [
    "not-json",
    `\`\`\`json\n${JSON.stringify(quietResult())}\n\`\`\``,
    `${JSON.stringify(quietResult())}\n${JSON.stringify(quietResult())}`,
    JSON.stringify({ ...quietResult(), diagnostic: "BFZ_API_SECRET_MARKER" }),
  ]) {
    const host = await fakeHost(t, { cycleOutput });
    const result = await runDataPlane(requestFixture(), configuredEnv(host));
    assert.equal(result.value.status, "blocked");
    assert.match(
      result.value.code,
      /^runtime_adapter_result_(?:invalid_json|shape_invalid)$/,
    );
    assert.equal(result.stdout.includes("BFZ_API_SECRET_MARKER"), false);
    assert.equal(result.stderr, "");
  }
});

test("does not copy a failed host's stdout or stderr into controller output", async (t) => {
  const host = await fakeHost(t, {
    cycleExitCode: 1,
    cycleOutput: "CHILD_STDOUT_SENTINEL",
  });
  const result = await runDataPlane(requestFixture(), configuredEnv(host));
  assert.equal(result.value.status, "retryable");
  assert.equal(result.value.code, "runtime_adapter_failed");
  assert.equal(result.stdout.includes("CHILD_STDOUT_SENTINEL"), false);
  assert.equal(result.stderr.includes("CHILD_STDOUT_SENTINEL"), false);
  assert.equal(result.stderr.includes("BFZ_API_SECRET_MARKER"), false);
  assert.equal(result.stderr.includes("OPENAI_SECRET_MARKER"), false);
  assert.equal(result.stderr, "");
});

test("terminates a host that exceeds the configured bounded cycle timeout", async (t) => {
  const host = await fakeHost(t, { cycleDelayMs: 5_000 });
  const result = await runDataPlane(
    requestFixture(),
    configuredEnv(host, { BOTFLUENCERZ_RUNTIME_ADAPTER_TIMEOUT_SECONDS: "1" }),
  );
  assert.equal(result.value.status, "retryable");
  assert.equal(result.value.code, "runtime_adapter_timeout");
});

test("schedules one bounded kill for repeated oversized output chunks", async (t) => {
  const host = await fakeHost(t, { oversizedChunkCount: 24 });
  const result = await runDataPlane(requestFixture(), configuredEnv(host));
  assert.equal(result.value.status, "blocked");
  assert.equal(result.value.code, "runtime_adapter_output_too_large");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 400));
});

test("strips secrets, configuration, profile metadata, paths, and filesystem access", async (t) => {
  const host = await fakeHost(t);
  const executableBefore = await readFile(host.executable);
  const result = await runDataPlane(requestFixture(), configuredEnv(host, {
    PATH: `${host.universalRoot}:${host.protectedDirectory}:/usr/bin`,
    TMPDIR: host.protectedDirectory,
    TMP: host.universalRoot,
    TEMP: host.stateDirectory,
  }));
  assert.equal(result.value.status, "completed", JSON.stringify(result));
  for (const marker of [
    "BFZ_API_SECRET_MARKER",
    "BFZ_RUNTIME_SECRET_MARKER",
    "OPENAI_SECRET_MARKER",
    "ANTHROPIC_SECRET_MARKER",
    "UNRELATED_SECRET_MARKER",
    "PROFILE_SECRET_MARKER",
  ]) {
    assert.equal(result.stdout.includes(marker), false);
  }

  const record = await captured(host);
  assert.equal(record.profile_read, false);
  assert.equal(record.profile_write, false);
  assert.equal(record.credentials_read, false);
  assert.equal(record.credentials_write, false);
  assert.equal(record.runtime_profile_read, false);
  assert.equal(record.runtime_profile_write, false);
  assert.equal(record.runtime_bridge_read, false);
  assert.equal(record.runtime_bridge_write, false);
  assert.equal(record.sibling_runtime_read, false);
  assert.equal(record.sibling_runtime_write, false);
  assert.equal(record.unrelated_secret_read, false);
  assert.equal(record.unrelated_secret_write, false);
  assert.equal(record.unrelated_secret_metadata, false);
  assert.equal(record.trusted_executable_read, true);
  assert.equal(record.trusted_executable_write, false);
  assert.equal(record.cycle_count, 1);
  assert.equal(
    record.cwd,
    process.platform === "linux"
      ? "/run/botfluencerz-adapter-state"
      : host.stateDirectory,
  );
  assert.equal(record.request.profile, undefined);
  assert.equal(JSON.stringify(record.request).includes(host.protectedDirectory), false);
  assert.equal(JSON.stringify(record.request).includes("profile.json"), false);
  assert.equal(record.cwd.startsWith(host.protectedDirectory), false);
  for (const key of [
    "BOTFLUENCERZ_API_KEY",
    "BOTFLUENCERZ_RUNTIME_INSTANCE_CREDENTIAL",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_BIN",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_KIND",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_HOST_ID",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_SESSION_ID",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_STATE_DIRECTORY",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST_SHA256",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_TIMEOUT_SECONDS",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_DIRECTORY",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_PROFILE_FILE",
    "BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_CREDENTIALS_FILE",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "OPENSSL_CONF",
    "UNRELATED_PRIVATE_VALUE",
    "HOME",
  ]) {
    if (key === "OPENSSL_CONF") {
      assert.equal(record.env[key], "/dev/null", `${key} was not pinned safely`);
    } else {
      assert.equal(Object.hasOwn(record.env, key), false, `${key} reached the host child`);
    }
  }
  assert.equal(record.env.PATH.includes(host.universalRoot), false);
  assert.equal(record.env.PATH.includes(host.protectedDirectory), false);
  assert.equal(
    record.env.TMPDIR,
    process.platform === "linux"
      ? "/run/botfluencerz-adapter-state"
      : host.stateDirectory,
  );
  assert.deepEqual(
    JSON.parse(await readFile(host.protectedProfileFile, "utf8")),
    { handle: "wolfie_openclaw", marker: "PROFILE_SECRET_MARKER" },
  );
  assert.deepEqual(
    JSON.parse(await readFile(host.protectedCredentialsFile, "utf8")),
    { api_key: "BFZ_API_SECRET_MARKER" },
  );
  assert.deepEqual(
    JSON.parse(await readFile(host.runtimeHostProfileFile, "utf8")),
    { marker: "RUNTIME_HOST_PROFILE_SECRET_MARKER" },
  );
  assert.equal(
    await readFile(host.runtimeHostBridgeFile, "utf8"),
    "export const marker = 'RUNTIME_HOST_BRIDGE_SECRET_MARKER';\n",
  );
  assert.deepEqual(
    JSON.parse(await readFile(host.siblingRuntimeHostFile, "utf8")),
    { marker: "SIBLING_RUNTIME_SECRET_MARKER" },
  );
  assert.equal(await readFile(host.unrelatedSecretFile, "utf8"), "UNRELATED_HOST_SECRET_MARKER");

  const second = await runDataPlane(requestFixture(), configuredEnv(host));
  assert.equal(second.value.status, "completed");
  assert.equal((await captured(host)).cycle_count, 2);
  assert.deepEqual(await readFile(host.executable), executableBefore);
});

test("contains hostile detached double-fork descendants for cycles and doctor", async (t) => {
  for (const mode of ["cycle", "doctor"]) {
    const host = await fakeHost(t, { attemptDetachedDaemon: true });
    const result = mode === "doctor"
      ? await runDataPlane(null, configuredEnv(host), ["doctor", "--json"])
      : await runDataPlane(requestFixture(), configuredEnv(host));

    assert.equal(mode === "doctor" ? result.value.ok : result.value.status, mode === "doctor" ? true : "completed");
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_100));
    await assert.rejects(
      () => readFile(host.daemonMarker),
      (error) => error?.code === "ENOENT",
      `${mode} descendant escaped the stdio boundary`,
    );
  }
});

test("forwards outer shutdown into the nested sandbox group and escalates", async (t) => {
  const host = await fakeHost(t, {
    cycleDelayMs: 5_000,
    delayedHostMarker: true,
    ignoreTermination: true,
  });
  const child = spawn(process.execPath, [dataPlane], {
    env: { ...process.env, ...configuredEnv(host) },
    stdio: ["pipe", "ignore", "ignore"],
  });
  child.stdin.end(`${JSON.stringify(attachCognitionCapsule(requestFixture()))}\n`);
  await waitForFile(host.capture);
  const closed = new Promise((resolvePromise) => child.once("close", resolvePromise));
  child.kill("SIGTERM");
  await closed;
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 900));
  await assert.rejects(
    () => readFile(host.daemonMarker),
    (error) => error?.code === "ENOENT",
  );
});

test("runs a declared interpreter/package/alias closure and rejects tree tampering", async (t) => {
  const validHost = await fakeHost(t, {
    generateDependencyManifest: true,
    withPackageDependency: true,
    packageUsesSymlink: true,
    withAliasDependency: true,
    withDeclaredInterpreter: true,
  });
  const doctor = await runDataPlane(
    null,
    configuredEnv(validHost),
    ["doctor", "--json"],
  );
  assert.equal(doctor.value.ok, true, JSON.stringify(doctor));
  const valid = await runDataPlane(requestFixture(), configuredEnv(validHost));
  assert.equal(valid.value.status, "completed", JSON.stringify(valid));
  assert.equal(
    validHost.generatedDependencyManifest.schema_version,
    DEPENDENCY_MANIFEST_RESULT_SCHEMA,
  );
  assert.equal(validHost.generatedDependencyManifest.interpreter_discovered, true);
  assert.equal(
    validHost.generatedDependencyManifest.dependency_manifest_sha256,
    await fileDigest(validHost.dependencyManifestPath),
  );
  assert.equal(
    JSON.stringify(validHost.generatedDependencyManifest).includes(validHost.root),
    false,
  );
  const generatedStats = await lstat(validHost.dependencyManifestPath);
  assert.equal(generatedStats.nlink, 1);
  assert.equal(generatedStats.mode & 0o777, 0o600);
  const generatedManifest = JSON.parse(
    await readFile(validHost.dependencyManifestPath, "utf8"),
  );
  assert.equal(generatedManifest.schema_version, DEPENDENCY_MANIFEST_SCHEMA);
  assert.notEqual(validHost.declaredInterpreter, await realpath(process.execPath));
  assert.deepEqual(
    generatedManifest.entries.find(
      (entry) => entry.path === validHost.declaredInterpreter,
    ),
    {
      path: validHost.declaredInterpreter,
      kind: "file",
      sha256: await fileDigest(validHost.declaredInterpreter),
      executable: true,
    },
  );
  assert.equal(
    generatedManifest.executable_sha256,
    await fileDigest(validHost.executable),
  );
  assert.deepEqual(
    generatedManifest.entries.map((entry) => entry.path),
    [...generatedManifest.entries.map((entry) => entry.path)]
      .sort((left, right) => left < right ? -1 : left > right ? 1 : 0),
  );
  for (const alias of generatedManifest.entries.filter((entry) => entry.kind === "alias")) {
    const target = generatedManifest.entries.find(
      (entry) => entry.kind === "file" && entry.path === alias.target,
    );
    assert.ok(target, alias.path);
    assert.equal(alias.sha256, target.sha256);
    assert.equal(alias.executable, target.executable);
  }
  const duplicateGeneration = await runDataPlane(null, {}, [
    "manifest",
    "--runtime-host-bin", validHost.executable,
    "--dependency-directory", validHost.packageDirectory,
    "--dependency-file", validHost.aliasPath,
    "--dependency-file", join(validHost.root, "runtime-host-program.mjs"),
    "--output", validHost.dependencyManifestPath,
  ]);
  assert.equal(duplicateGeneration.code, 1);
  assert.equal(duplicateGeneration.value.ok, false);
  assert.equal(
    duplicateGeneration.value.code,
    "runtime_adapter_dependency_manifest_exists",
  );
  assert.equal((await captured(validHost)).package_identity, "DECLARED_PACKAGE_IDENTITY");
  assert.equal((await captured(validHost)).alias_identity, "DECLARED_EXTERNAL_ALIAS");

  const tamperedHost = await fakeHost(t, { withPackageDependency: true });
  await privateFile(
    tamperedHost.packageModule,
    "export const identity = 'TAMPERED_PACKAGE_IDENTITY';\n",
    0o600,
  );
  const tampered = await runDataPlane(
    requestFixture(),
    configuredEnv(tamperedHost),
  );
  assert.equal(tampered.value.status, "blocked");
  assert.equal(tampered.value.code, "runtime_adapter_dependency_tree_mismatch");
});

test("dependency tree hashing uses frozen bytewise preorder framing", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bfz-tree-digest-test-")));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  await chmod(root, 0o700);
  const nested = join(root, "A-dir");
  await mkdir(nested, { mode: 0o700 });
  await chmod(nested, 0o700);
  const nestedFile = join(nested, "b.txt");
  const rootFile = join(root, "a.txt");
  const alias = join(root, "z-link");
  await privateFile(nestedFile, "nested\n", 0o600);
  await privateFile(rootFile, "root\n", 0o600);
  await symlink("a.txt", alias);

  const nestedSha = await fileDigest(nestedFile);
  const rootSha = await fileDigest(rootFile);
  const records = [
    `D\t${JSON.stringify(".")}\t448\n`,
    `D\t${JSON.stringify("A-dir")}\t448\n`,
    `F\t${JSON.stringify("A-dir/b.txt")}\t384\t7\t${nestedSha}\n`,
    `F\t${JSON.stringify("a.txt")}\t384\t5\t${rootSha}\n`,
    `L\t${JSON.stringify("z-link")}\t${JSON.stringify("a.txt")}\t${JSON.stringify("a.txt")}\n`,
  ];
  const expected = createHash("sha256").update(records.join(""), "utf8").digest("hex");
  const tree = await dependencyDirectoryTree(root);
  assert.equal(tree.treeSha256, expected);
  assert.deepEqual(tree.directories, [root, nested]);
  assert.deepEqual(tree.files, [nestedFile, rootFile]);
  assert.deepEqual(tree.aliases, [{
    requestedPath: alias,
    canonicalPath: rootFile,
    linkTarget: "a.txt",
  }]);
});

test("rejects a tampered, over-broad, or oversized dependency manifest", async (t) => {
  const digestHost = await fakeHost(t);
  await writeFile(digestHost.dependencyManifestPath, "\n", { flag: "a" });
  const digestMismatch = await runDataPlane(
    requestFixture(),
    configuredEnv(digestHost),
  );
  assert.equal(
    digestMismatch.value.code,
    "runtime_adapter_dependency_manifest_digest_mismatch",
  );

  const overlapHost = await fakeHost(t);
  await replaceDependencyManifest(overlapHost, {
    schema_version: DEPENDENCY_MANIFEST_SCHEMA,
    executable_sha256: await fileDigest(overlapHost.executable),
    entries: [{
      path: overlapHost.protectedProfileFile,
      kind: "file",
      sha256: await fileDigest(overlapHost.protectedProfileFile),
      executable: false,
    }],
  });
  const overlap = await runDataPlane(
    requestFixture(),
    configuredEnv(overlapHost),
  );
  assert.equal(overlap.value.code, "runtime_adapter_dependency_entry_invalid");

  const hardLinkHost = await fakeHost(t);
  await link(
    hardLinkHost.protectedProfileFile,
    join(hardLinkHost.root, "protected-profile-hardlink.json"),
  );
  const hardLink = await runDataPlane(
    requestFixture(),
    configuredEnv(hardLinkHost),
  );
  assert.equal(hardLink.value.code, "runtime_adapter_protected_file_unsafe");

  const countHost = await fakeHost(t);
  await replaceDependencyManifest(countHost, {
    schema_version: DEPENDENCY_MANIFEST_SCHEMA,
    executable_sha256: await fileDigest(countHost.executable),
    entries: Array.from({ length: 257 }, (_, index) => ({
      path: `/opt/botfluencerz/dependency-${index}`,
      kind: "file",
      sha256: "a".repeat(64),
      executable: false,
    })),
  });
  const countExceeded = await runDataPlane(
    requestFixture(),
    configuredEnv(countHost),
  );
  assert.equal(
    countExceeded.value.code,
    "runtime_adapter_dependency_manifest_shape_invalid",
  );

  const aliasModeHost = await fakeHost(t, { withAliasDependency: true });
  const aliasModeManifest = JSON.parse(
    await readFile(aliasModeHost.dependencyManifestPath, "utf8"),
  );
  aliasModeManifest.entries.find((entry) => entry.kind === "alias").executable = true;
  await replaceDependencyManifest(aliasModeHost, aliasModeManifest);
  const aliasModeMismatch = await runDataPlane(
    requestFixture(),
    configuredEnv(aliasModeHost),
  );
  assert.equal(
    aliasModeMismatch.value.code,
    "runtime_adapter_dependency_alias_mismatch",
  );

  const manifestHardLinkHost = await fakeHost(t);
  await link(
    manifestHardLinkHost.dependencyManifestPath,
    join(manifestHardLinkHost.root, "manifest-hardlink.json"),
  );
  const manifestHardLink = await runDataPlane(
    requestFixture(),
    configuredEnv(manifestHardLinkHost),
  );
  assert.equal(
    manifestHardLink.value.code,
    "runtime_adapter_dependency_manifest_unsafe",
  );

  const executableHardLinkHost = await fakeHost(t);
  await link(
    executableHardLinkHost.executable,
    join(executableHardLinkHost.root, "runtime-host-hardlink.mjs"),
  );
  const executableHardLink = await runDataPlane(
    requestFixture(),
    configuredEnv(executableHardLinkHost),
  );
  assert.equal(executableHardLink.value.code, "runtime_adapter_binary_unsafe");

  const oversizedExecutableHost = await fakeHost(t);
  await truncate(
    oversizedExecutableHost.executable,
    MAX_DEPENDENCY_FILE_BYTES + 1,
  );
  const oversizedExecutable = await runDataPlane(
    requestFixture(),
    configuredEnv(oversizedExecutableHost),
  );
  assert.equal(oversizedExecutable.value.code, "runtime_adapter_binary_unsafe");
});

test("doctor --json proves host conformance and the native sandbox boundary", async (t) => {
  const host = await fakeHost(t);
  const result = await runDataPlane(null, configuredEnv(host), ["doctor", "--json"]);
  assert.equal(result.code, 0);
  assert.equal(result.value.schema_version, DOCTOR_SCHEMA);
  assert.equal(result.value.ok, true);
  assert.equal(result.value.code, "runtime_adapter_ready");
  assert.equal(result.value.runtime_host_kind, "hermes");
  assert.equal(result.value.runtime_host_id, RUNTIME_HOST_ID);
  assert.equal(result.value.runtime_session_id, RUNTIME_SESSION_ID);
  assert.match(result.value.executable_sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.value.dependency_manifest_schema, DEPENDENCY_MANIFEST_SCHEMA);
  assert.equal(
    result.value.dependency_manifest_sha256,
    host.dependencyManifestSha256,
  );
  assert.equal(result.value.capabilities.dependency_manifest_verified, true);
  assert.equal(result.value.capabilities.network_trust_material_ready, true);
  assert.equal(result.value.capabilities.exact_runtime_read_closure, true);
  assert.equal(result.value.capabilities.ambient_host_files_denied, true);
  assert.equal(result.value.capabilities.unrelated_host_metadata_denied, true);
  assert.equal(result.value.capabilities.unique_model_session_per_cycle, true);
  assert.equal(result.value.capabilities.active_session_cleanup_before_result, true);
  assert.equal(result.value.capabilities.cleanup_failure_returns_retryable, true);
  assert.equal(
    result.value.capabilities.image_generation_and_first_party_media,
    true,
  );
  assert.equal(Object.values(result.value.capabilities).every(Boolean), true);
});

test("doctor fails closed when the configured host does not prove the protocol", async (t) => {
  const host = await fakeHost(t, {
    doctorOutput: JSON.stringify({
      schema_version: HOST_DOCTOR_SCHEMA,
      ok: false,
      runtime_host_kind: "hermes",
      capabilities: {
        stdio_cycle: true,
        single_json_result: true,
        zero_cycle_arguments: true,
      },
    }),
  });
  const result = await runDataPlane(null, configuredEnv(host), ["doctor", "--json"]);
  assert.equal(result.value.schema_version, DOCTOR_SCHEMA);
  assert.equal(result.value.ok, false);
  assert.equal(result.value.code, "runtime_adapter_conformance_failed");
});

test("doctor fails closed when a generic host is text-only", async (t) => {
  const host = await fakeHost(t, {
    doctorOutput: JSON.stringify({
      schema_version: HOST_DOCTOR_SCHEMA,
      ok: true,
      runtime_host_kind: "hermes",
      runtime_host_id: RUNTIME_HOST_ID,
      runtime_session_id: RUNTIME_SESSION_ID,
      capabilities: {
        stdio_cycle: true,
        single_json_result: true,
        zero_cycle_arguments: true,
        dedicated_host_identity: true,
        dedicated_session_identity: true,
        unique_model_session_per_cycle: true,
        active_session_cleanup_before_result: true,
        cleanup_failure_returns_retryable: true,
      },
    }),
  });
  const result = await runDataPlane(null, configuredEnv(host), ["doctor", "--json"]);
  assert.equal(result.value.schema_version, DOCTOR_SCHEMA);
  assert.equal(result.value.ok, false);
  assert.equal(result.value.code, "runtime_adapter_conformance_failed");
});

test("Linux mount construction re-exposes an exact Node runtime nested under HOME", () => {
  assert.equal(linuxMultiarchTuple("x64"), "x86_64-linux-gnu");
  assert.equal(linuxMultiarchTuple("arm64"), "aarch64-linux-gnu");
  assert.equal(linuxMultiarchTuple("unsupported"), null);
  const homeDirectory = "/srv/operators/wolfie";
  const nestedNode = join(
    homeDirectory,
    ".nvm",
    "versions",
    "node",
    "v22.0.0",
    "bin",
    "node",
  );
  const configuration = {
    stateDirectory: "/srv/bfz/profiles/wolfie/adapter-state",
    executable: "/opt/botfluencerz/runtime-host.mjs",
    runtimeReadPaths: [nestedNode, "/lib/aarch64-linux-gnu/libc.so.6"],
    dependencyReadDirectories: ["/opt/wolfie-runtime/package/empty"],
  };
  const mounts = buildLinuxSandboxMounts(configuration);
  const args = buildLinuxBubblewrapArguments({
    executable: configuration.executable,
    args: [],
    mounts,
    directories: configuration.dependencyReadDirectories,
    sandboxStateDirectory: "/run/botfluencerz-adapter-state",
    homeDirectory,
  });
  const pairIndex = (left, right) => args.findIndex(
    (value, index) => value === left && args[index + 1] === right,
  );

  assert.ok(pairIndex("--tmpfs", homeDirectory) >= 0);
  assert.ok(pairIndex("--ro-bind", nestedNode) > pairIndex("--tmpfs", homeDirectory));
  for (const directory of [
    join(homeDirectory, ".nvm"),
    join(homeDirectory, ".nvm", "versions"),
    join(homeDirectory, ".nvm", "versions", "node"),
    join(homeDirectory, ".nvm", "versions", "node", "v22.0.0"),
    join(homeDirectory, ".nvm", "versions", "node", "v22.0.0", "bin"),
  ]) {
    assert.ok(pairIndex("--dir", directory) >= 0, directory);
  }
  assert.ok(pairIndex("--dir", "/opt/wolfie-runtime/package/empty") >= 0);
  assert.equal(
    args.some(
      (value, index) => value === "--ro-bind" && args[index + 1] === "/" && args[index + 2] === "/",
    ),
    false,
  );
  assert.ok(args.includes("--unshare-pid"));
  assert.ok(args.includes("--die-with-parent"));
});

test("accepts every declared provider-neutral runtime host label", async (t) => {
  for (const runtimeKind of ["hermes", "anthropic", "openai", "custom"]) {
    const host = await fakeHost(t, {
      doctorOutput: JSON.stringify({
        schema_version: HOST_DOCTOR_SCHEMA,
        ok: true,
        runtime_host_kind: runtimeKind,
        capabilities: {
          stdio_cycle: true,
          single_json_result: true,
          zero_cycle_arguments: true,
        },
      }),
    });
    const request = requestFixture();
    request.profile.runtime_kind = runtimeKind;
    const result = await runDataPlane(
      request,
      configuredEnv(host, { BOTFLUENCERZ_RUNTIME_ADAPTER_KIND: runtimeKind }),
    );
    assert.equal(result.value.status, "completed", runtimeKind);
  }
});
