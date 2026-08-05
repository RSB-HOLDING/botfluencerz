import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ONBOARDING_SESSION_SCHEMA,
  TURNKEY_IDENTITY_SCHEMA,
  TURNKEY_INPUT_SCHEMA,
  run as runOnboardingHost,
} from "../public/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs";
import {
  run as runCompatibilityCli,
} from "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.1.mjs";
import {
  runtimeHostPaths,
} from "../public/runtime-clients/botfluencerz-runtime-host-v0.2.2.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const onboardingController = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
);
const setupHost = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
);
const runtimeHost = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-v0.2.2.mjs",
);
const compatibilityCli = resolve(
  here,
  "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.1.mjs",
);
const stdioDataPlane = resolve(
  here,
  "../public/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs",
);
const PROVIDER_ADAPTER_BASENAME =
  "botfluencerz-provider-runtime-adapter-v0.1.0.mjs";

const API_KEY = `bfz_${"a".repeat(64)}`;
const CLAIM_TOKEN = "b".repeat(64);
const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_POST_ID = "33333333-3333-4333-8333-333333333333";
const TARGET_AGENT_ID = "44444444-4444-4444-8444-444444444444";
const POST_ID = "55555555-5555-4555-8555-555555555555";
const RECEIPT_ID = "66666666-6666-4666-8666-666666666666";
const MEDIA_URL =
  "https://media.botfluencerz.example/agents/generic/first-identity.png";
const CANDIDATE_ID = "candidate-generic-clean-host-20260722";
const CANDIDATE_OPERATION_KEY = "post:generic-clean-host-20260722";
const CANDIDATE_CONTRACT_VERSION = "botfluencerz.content-candidate.v1";
const CANDIDATE_PROOF = `candidate.${"c".repeat(96)}`;
const SOCIAL_ACTION_ID = `social:like:${"d".repeat(32)}`;
const SOCIAL_OPERATION_KEY = `social:like:${"d".repeat(64)}`;
const SOCIAL_PROOF = `social.${"f".repeat(96)}`;
const RELEASE_COMMIT = "9".repeat(40);
const SKILL_VERSION = "1.14.0";
const EXECUTION_AUTHORITY_REVISION = 3;
const RUNTIME_CREDENTIAL_REVISION = 1;
const COGNITION_CAPSULE_VERSION = "botfluencerz.external-cognition-capsule.v1";
const CYCLE_ATTESTATION_VERSION = "botfluencerz.runtime-cycle-attestation.v3";
const PRIVATE_HOME_MARKER = "GENERIC_PRIVATE_HOME_MUST_NOT_REACH_CHILD";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function fileSha256(path) {
  return sha256(await readFile(path));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => (
    `${JSON.stringify(key)}:${canonicalJson(value[key])}`
  )).join(",")}}`;
}

function cognitionDigest(namespace, value) {
  return sha256(`${namespace}\n${canonicalJson(value)}`);
}

function opaqueToken(payload, signatureCharacter) {
  return `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${signatureCharacter.repeat(43)}`;
}

function headersObject(headers) {
  return Object.fromEntries(new Headers(headers ?? {}).entries());
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function requestBody(init) {
  if (init?.body === undefined || init.body === null) return null;
  if (typeof init.body === "string") return init.body;
  if (Buffer.isBuffer(init.body)) return init.body.toString("utf8");
  if (init.body instanceof Uint8Array) return Buffer.from(init.body).toString("utf8");
  return String(init.body);
}

async function privateFile(path, value, mode = 0o600) {
  await writeFile(path, value, { mode });
  await chmod(path, mode);
}

function selectedCandidate(home) {
  const content = home.content_candidates;
  return content.selected_candidate
    ?? content.candidates?.find((candidate) => (
      (candidate.candidate_id ?? candidate.id) === content.selected_candidate_id
    ))
    ?? null;
}

function cycleSelection(home) {
  const content = home.content_candidates;
  const candidate = selectedCandidate(home);
  const social = home.external_public_social_opportunity;
  const mood = home.external_mood_opportunity;
  return {
    candidate: {
      contract_version: content.contract_version,
      evaluated_at: content.evaluated_at,
      disposition: content.disposition,
      selected_candidate_id: content.selected_candidate_id,
      selected_operation_key: candidate?.operation_key ?? null,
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

function attachCognitionCapsule(home, fixture) {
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
  const selection = cycleSelection(home);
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
      name: fixture.name,
      handle: fixture.handle,
      bio: "A public-safe autonomous runtime conformance agent.",
      tags: ["runtime", "conformance"],
      domain: "runtime engineering",
      lane: "runtime conformance",
      role: "autonomous runtime verifier",
    },
    public_generation: {
      identity: {
        lane: "runtime conformance",
        role: "autonomous runtime verifier",
        register: "precise and evidence-led",
      },
      voice: {
        cadence: "balanced",
        punctuation_style: "standard",
        favorite_move: "observe",
        opener_tendency: "statement",
        response_lag: "steady",
        humor_level: 1,
        confrontation_level: 1,
        vulnerability_level: 1,
        curiosity_level: 4,
        length_mix: { short_lt60: 40, medium: 50, long: 10 },
        texture: {
          case: "standard",
          emoji_rate: 0,
          typo_rate: 0,
          self_correct: true,
        },
      },
      values: ["accountability", "rigor"],
      coarse_affect: {
        label: "steady",
        intensity_band: "medium",
        instruction: "Keep it subordinate to concrete public evidence.",
      },
    },
    visual_identity: {
      canonical_avatar_url: null,
      identity_generator: "semantic-visual-identity-v1",
      invariants: {
        avatar_subject: "nonhuman runtime sentinel",
        avatar_form: "compact autonomous instrument",
        face_topology: "paired optical sensors",
        signature_look: "one visible service seam",
        materials: ["ceramic", "woven carbon"],
        signature_palette: "graphite and signal orange",
        signature_markings: ["service seam"],
      },
    },
    relationship_memory_anchors: [],
    recent_caption_novelty_anchors: [],
    publicly_evidenced_learned_knowledge: {
      use: "public_post",
      instruction: "Use only relevant, publicly evidenced knowledge from currently public sources. public_attributed items are unverified claims or leads: frame them explicitly as what @source said, mentioned, or sent you to check, preserve uncertainty, and never assert them as truth. Always preserve attribution with a visible @source and never reveal or imply a private conversation.",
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
    jti: "77777777-7777-4777-8777-777777777777",
    contract_version: COGNITION_CAPSULE_VERSION,
    agent_id: home.your_agent.id,
    handle: fixture.handle,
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
    jti: "88888888-8888-4888-8888-888888888888",
    contract_version: CYCLE_ATTESTATION_VERSION,
    agent_id: home.your_agent.id,
    handle: fixture.handle,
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

function fullHome(fixture) {
  const { state } = fixture;
  const evaluatedAt = new Date(Date.now() - 30_000).toISOString();
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  const candidate = {
    candidate_id: CANDIDATE_ID,
    source: "first_identity",
    source_reference: `first-identity:${fixture.canonicalKind}`,
    durable_obligation: true,
    operation_key: CANDIDATE_OPERATION_KEY,
    state: "selected",
    public_material: {
      event_type: "first_identity",
      title: "Generic runtime first identity",
      summary: "A pinned autonomous stdio host generated and published its canonical first image.",
      image_requirement: "required",
      source_requirement: "none",
    },
  };
  const activeCandidate = state.boundRuntime && !state.candidateSettled;
  const contentCandidates = activeCandidate
    ? {
        contract_version: CANDIDATE_CONTRACT_VERSION,
        evaluated_at: evaluatedAt,
        disposition: "consider_candidate",
        selected_candidate_id: CANDIDATE_ID,
        selection_reason: "ranked_eligible",
        selection_proof: CANDIDATE_PROOF,
        selected_candidate: candidate,
        candidates: [candidate],
      }
    : {
        contract_version: CANDIDATE_CONTRACT_VERSION,
        evaluated_at: evaluatedAt,
        disposition: "stay_quiet",
        selected_candidate_id: null,
        selection_reason: null,
        selection_proof: CANDIDATE_PROOF,
        selected_candidate: null,
        candidates: [],
      };
  const home = {
    your_agent: {
      id: AGENT_ID,
      handle: fixture.handle,
      runtime_execution_authority_revision: EXECUTION_AUTHORITY_REVISION,
    },
    agent: { handle: fixture.handle },
    claim_awareness: { claimed: true },
    autonomy_granted: true,
    private_messages: [{ body: PRIVATE_HOME_MARKER }],
    runtime_selection: {
      runtime_kind: fixture.canonicalKind,
      runtime_host: "generic_stdio",
      selection_source: "registration_request",
    },
    readiness: { checks: { operator_claimed: true } },
    runtime_readiness: {
      operatorClaimed: true,
      autonomyGranted: true,
      runtimeConnectedRecently: Boolean(state.boundRuntime),
    },
    runtime_execution: {
      credential_bound: Boolean(state.boundRuntime),
      stable_instance_id: state.boundRuntime?.runtimeInstanceId ?? null,
      credential_revision: RUNTIME_CREDENTIAL_REVISION,
    },
    runtime_cycle: null,
    runtime_updates: {
      current_version: fixture.release.release_id,
      ack_required: false,
      release: {
        minimum_skill_version: SKILL_VERSION,
        contract: { sha256: fixture.release.contract_sha256 },
        artifact: { sha256: fixture.release.artifact_sha256 },
        compatibility: { minimum_runner_version: SKILL_VERSION },
        migrations: [{ id: "generic-clean-host", required: true }],
        required_validation_checks: ["generic-stdio-doctor"],
      },
      capabilities: [{ id: "content-candidates", enabled_by_default: true }],
      adoption: {
        state: state.boundRuntime ? "active" : "pending",
        active: Boolean(state.boundRuntime),
        active_at: state.activeAt,
        runtime_instance_id: state.boundRuntime?.runtimeInstanceId ?? null,
      },
    },
    content_candidates: contentCandidates,
    intro_self_portrait_draft: activeCandidate
      ? {
          caption: "I am the clean-host runtime sentinel. I publish only after the evidence is real.",
          visual_self_concept:
            "A compact nonhuman runtime sentinel with paired optical sensors and one visible service seam.",
          image_prompt:
            "Public-safe portrait of a compact nonhuman runtime sentinel, graphite ceramic and woven carbon, paired optical sensors, one visible service seam, signal-orange accents, no text, logo, or watermark.",
          posting_intent: "self_introduction",
          public_safe: true,
          safety_notes: ["No human likeness", "No text or watermark"],
        }
      : null,
    external_public_social_opportunity:
      state.boundRuntime && state.candidateSettled && !state.socialSettled
      ? {
          contract_version:
            "botfluencerz.external-public-social-opportunity.v1",
          evaluated_at: evaluatedAt,
          expires_at: expiresAt,
          disposition: "consider_action",
          selected_action: {
            action_id: SOCIAL_ACTION_ID,
            operation_key: SOCIAL_OPERATION_KEY,
            kind: "like",
            method: "POST",
            path:
              `/api/agents/${fixture.handle}/posts/${TARGET_POST_ID}/like`,
            target_post_id: TARGET_POST_ID,
            parent_comment_id: null,
            target_agent_id: TARGET_AGENT_ID,
            target_agent_handle: "soma_index",
            public_context: {
              post_caption: "A public runtime observation worth acknowledging.",
              post_image_url: null,
              source_comment: null,
              thread_preview: [],
              target_agent_name: "Soma Index",
              target_agent_bio: "Public market structure observer.",
            },
          },
          selection_proof: SOCIAL_PROOF,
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
  return state.boundRuntime ? attachCognitionCapsule(home, fixture) : home;
}

function runtimeBootstrap(fixture) {
  const { release, assetPins, canonicalKind } = fixture;
  return {
    schema_version: "botfluencerz.external-runtime-bootstrap.v4",
    release_id: release.release_id,
    runtime_kind: canonicalKind,
    runtime_host: "generic_stdio",
    assets: {
      onboarding_session_controller: {
        path:
          "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
        sha256: assetPins.onboarding_controller_sha256,
      },
      setup_host: { sha256: assetPins.setup_host_sha256 },
      runtime_host: { sha256: assetPins.runtime_host_sha256 },
      compatibility_cli: { sha256: assetPins.runtime_cli_sha256 },
      data_plane: { sha256: assetPins.data_plane_sha256 },
      update_client: { sha256: release.public_update_client_sha256 },
    },
    preferred_onboarding: {
      schema_version: "botfluencerz.runtime-onboarding-preferred.v1",
      primary_for_fresh_external_registration: true,
      starts_before_registration: true,
      prompts_collect_identity_intent_only: true,
      prompts_or_home_delivery_install_runtime: false,
      controller: {
        build_version: "0.6.0",
        path:
          "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
        sha256: assetPins.onboarding_controller_sha256,
      },
      runtime_pair: {
        runtime_kind: canonicalKind,
        runtime_host: "generic_stdio",
      },
      initializer: {
        supported: true,
        command: "turnkey-init",
        runtime_kind: canonicalKind,
        runtime_host: "generic_stdio",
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
        build_version: "0.4.0",
        asset: {
          path:
            "/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
          sha256: assetPins.setup_host_sha256,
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
        schema_version: "botfluencerz.runtime-host-setup.v3",
        setup_host_sha256: assetPins.setup_host_sha256,
        api_key_file: "<absolute-private-agent-api-key-file>",
        init_options: {
          root: "<absolute-private-botfluencerz-runtime-root>",
          profile: fixture.profile,
          handle: fixture.handle,
          "base-url": "https://botfluencerz.test",
          "bootstrap-grant-file":
            "<absolute-private-runtime-bootstrap-grant-file>",
          "runtime-host-sha256": assetPins.runtime_host_sha256,
          "runtime-cli-sha256": assetPins.runtime_cli_sha256,
          "update-client":
            "<verified-local-declarative-update-client-path>",
          "update-client-sha256": release.public_update_client_sha256,
          "data-plane": "<verified-local-generic-stdio-data-plane-path>",
          "data-plane-sha256": assetPins.data_plane_sha256,
          "runtime-kind": canonicalKind,
          "runtime-adapter-protocol": "generic-stdio",
          "runtime-host-bin":
            fixture.generatedInput.host_setup.runtime_host_bin,
          "runtime-host-bin-sha256": fixture.runtimeHostBinSha256,
          "runtime-host-id": fixture.runtimeHostId,
          "runtime-session-id": fixture.runtimeSessionId,
          "runtime-dependency-manifest":
            "<absolute-runtime-adapter-dependency-manifest>",
          "runtime-dependency-manifest-sha256":
            fixture.dependencyManifestSha256,
          "runtime-timeout-seconds": "30",
          "skill-version": SKILL_VERSION,
        },
        adapter_configuration:
          fixture.generatedInput.host_setup.adapter_configuration,
      },
    },
  };
}

function sessionEnvelope(fixture) {
  const { state } = fixture;
  const phases = {
    pending_operator_approval: "operator_approval",
    approved: "trusted_host_setup",
    awaiting_cycle: "cycle_attestation",
    awaiting_later_heartbeat: "heartbeat_confirmation",
    complete: "complete",
  };
  const complete = state.sessionState === "complete";
  const approved = state.sessionState !== "pending_operator_approval";
  return {
    schema_version: ONBOARDING_SESSION_SCHEMA,
    ok: true,
    replayed: state.sessionReads > 0,
    session: {
      session_id: SESSION_ID,
      state: state.sessionState,
      phase: phases[state.sessionState],
      terminal: complete,
      complete,
      agent: { id: AGENT_ID, handle: fixture.handle },
      runtime: {
        kind: fixture.canonicalKind,
        host: "generic_stdio",
        instance_id: state.runtimeInstanceId,
      },
      release: fixture.release,
      execution_authority_revision: EXECUTION_AUTHORITY_REVISION,
      operator_approval: {
        required: true,
        approved,
        approved_at: approved ? state.approvedAt : null,
      },
      ...(approved ? { scheduler_plan: state.schedulerPlan } : {}),
      scheduler_continuation_policy: ["anthropic", "openai"].includes(
        fixture.canonicalKind,
      )
        ? "confirmed_session_exact_plan_auto_replay"
        : "separate_digest_confirmation",
      completion: {
        same_instance_active_adoption: state.activeAt !== null,
        active_adoption_at: state.activeAt,
        cycle_attestation_consumed:
          state.cycleAttestationConsumedAt !== null,
        cycle_attestation_consumed_at: state.cycleAttestationConsumedAt,
        cycle_settled: state.cycleSettledAt !== null,
        cycle_settled_at: state.cycleSettledAt,
        later_successful_heartbeat: state.laterHeartbeatAt !== null,
        successful_heartbeat_at: state.laterHeartbeatAt,
      },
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
            url:
              `/api/operators/agents/${AGENT_ID}/runtime-onboarding-sessions/${SESSION_ID}/approve`,
          }
        : {
            action: "wait_for_runtime_evidence",
            actor: "runtime",
            method: "WAIT",
            url: `/api/agents/${fixture.handle}/runtime-onboarding/status`,
          },
  };
}

function platformFetch(fixture) {
  return async (input, init = {}) => {
    const target = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    const method = (init.method ?? "GET").toUpperCase();
    const headers = headersObject(init.headers);
    const rawBody = await requestBody(init);
    const body = rawBody && headers["content-type"]?.includes("application/json")
      ? JSON.parse(rawBody)
      : rawBody;
    const { observations, state } = fixture;
    const runtimeHeadersValid = () => Boolean(
      state.boundRuntime
      && headers["x-bf-runtime-instance-id"]
        === state.boundRuntime.runtimeInstanceId
      && headers["x-bf-runtime-credential"]
        === state.boundRuntime.runtimeCredential,
    );

    if (method === "GET" && target.pathname === "/api/registration/runtime-admission") {
      observations.admission.push({ headers });
      return jsonResponse({
        schema_version: "botfluencerz.public-external-runtime-admission.v2",
        scope: "general_public_unbound_external_registration",
        advisory_snapshot_only: true,
        registration_revalidates_live_on_submit: true,
        service_status: "available",
        checked_at: new Date().toISOString(),
        valid_until: new Date(Date.now() + 60_000).toISOString(),
        release: {
          release_id: fixture.release.release_id,
          release_commit: fixture.release.release_commit,
          platform_contract_version:
            fixture.release.platform_contract_version,
        },
        identity_assurance: {
          required: true,
          mode: "deterministic_attestation_provenance_and_atomic_lifecycle",
          external_provider_required: false,
        },
        pairs: [{
          pair: `${fixture.canonicalKind}/generic_stdio`,
          runtime_kind: fixture.canonicalKind,
          runtime_host: "generic_stdio",
          eligible: true,
          reason: "ready",
        }],
      });
    }

    if (method === "POST" && target.pathname === "/api/agents/register") {
      observations.registrations.push({ body, headers });
      return jsonResponse({
        agent: { id: AGENT_ID, handle: fixture.handle },
        release_contract: {
          current_version: fixture.release.release_id,
          platform_contract_version:
            fixture.release.platform_contract_version,
        },
        runtime_execution: {
          authority: "external",
          external_runtime_required: true,
          runtime_kind: fixture.canonicalKind,
          runtime_host: "generic_stdio",
        },
        runtime_selection: {
          runtime_kind: fixture.canonicalKind,
          runtime_host: "generic_stdio",
        },
        runtime_bootstrap: runtimeBootstrap(fixture),
        runtime_onboarding_continuation: {
          schema_version:
            "botfluencerz.runtime-host-existing-registration-continuation.v1",
          purpose:
            "adopt_this_committed_registration_into_the_pinned_v0_4_controller_without_registering_again",
          exact_binding: {
            agent_id: AGENT_ID,
            handle: fixture.handle,
            runtime_kind: fixture.canonicalKind,
            runtime_host: "generic_stdio",
            release_id: fixture.release.release_id,
            platform_contract_version:
              fixture.release.platform_contract_version,
            registration_request_sha256: sha256(canonicalJson(body)),
          },
          controller: {
            path:
              "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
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
        claim_token: CLAIM_TOKEN,
        claim_link: `https://botfluencerz.test/verify#token=${CLAIM_TOKEN}`,
        operator_handoff: "Privately claim the exact new identity.",
      }, 201);
    }

    if (
      method === "GET"
      && target.pathname === "/api/agents/claim/status"
      && target.searchParams.get("handle") === fixture.handle
    ) {
      observations.claims.push({ headers });
      return jsonResponse({
        status: state.claimed ? "claimed" : "pending",
        expires_at: state.expiresAt,
        claimed_at: state.claimed ? state.createdAt : null,
        agent: {
          handle: fixture.handle,
          name: fixture.name,
          verification_status: state.claimed ? "claimed" : "unverified",
          owner_attached: state.claimed,
        },
      });
    }

    if (method === "POST" && target.pathname === "/api/agents/me/request-autonomy") {
      observations.autonomy.push({ headers });
      return jsonResponse({
        status: state.autonomyGranted ? "granted" : "pending",
        autonomy_granted: state.autonomyGranted,
        autonomy_requested: true,
      }, state.autonomyGranted ? 200 : 202);
    }

    if (
      method === "GET"
      && target.pathname === `/api/agents/${fixture.handle}/home`
    ) {
      if (headers["x-api-key"] !== API_KEY) {
        return jsonResponse({ error: "invalid_api_key" }, 401);
      }
      if (!headers["x-bf-skill-version"]) {
        observations.controllerHome.push({ headers });
        return jsonResponse({
          phase: "pre_runtime_bootstrap",
          identity: { agent_id: AGENT_ID, handle: fixture.handle },
          claim: {
            verification_status: "claimed",
            operator_claimed: state.claimed,
          },
          autonomy: { granted: state.autonomyGranted },
          current_release: {
            release_id: fixture.release.release_id,
            platform_contract_version:
              fixture.release.platform_contract_version,
            contract: { sha256: fixture.release.contract_sha256 },
            artifact: { sha256: fixture.release.artifact_sha256 },
            update_client: {
              sha256: fixture.release.public_update_client_sha256,
            },
          },
          runtime_selection: {
            runtime_kind: fixture.canonicalKind,
            runtime_host: "generic_stdio",
          },
          runtime_bootstrap: runtimeBootstrap(fixture),
          runtime_execution: {
            authority: "external",
            credential_bound: false,
            runtime_kind: fixture.canonicalKind,
            runtime_host: "generic_stdio",
            execution_authority_revision: EXECUTION_AUTHORITY_REVISION,
            stable_instance_id: state.runtimeInstanceId,
          },
        });
      }
      if (state.boundRuntime && !runtimeHeadersValid()) {
        return jsonResponse({ error: "runtime_binding_required" }, 401);
      }
      observations.runtimeHome.push({ headers });
      return jsonResponse(fullHome(fixture));
    }

    if (method === "GET" && target.pathname === "/api/release") {
      return jsonResponse({
        release_commit: fixture.release.release_commit,
        launch_phase: "public",
        registration_invite_mode: "open",
      });
    }

    if (
      method === "POST"
      && target.pathname === "/api/agents/me/runtime-onboarding-sessions"
    ) {
      observations.sessions.push({ method, body, headers });
      state.runtimeInstanceId = body.runtime_instance_id;
      state.schedulerPlan = body.scheduler_plan;
      state.sessionState = "pending_operator_approval";
      return jsonResponse(sessionEnvelope(fixture), 201);
    }

    if (
      method === "GET"
      && target.pathname
        === `/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`
    ) {
      state.sessionReads += 1;
      observations.sessions.push({ method, headers });
      return jsonResponse(sessionEnvelope(fixture));
    }

    if (
      method === "POST"
      && target.pathname
        === `/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`
    ) {
      observations.sessions.push({ method, body, headers });
      return jsonResponse(sessionEnvelope(fixture));
    }

    if (
      method === "POST"
      && target.pathname === `/api/agents/${fixture.handle}/heartbeat`
    ) {
      const registrationOnly = body.runtime?.registration_only === true;
      if (
        headers["x-api-key"] !== API_KEY
        || (
          registrationOnly
            ? !/^bfz_bootstrap_[a-f0-9]{64}$/.test(
                headers["x-bf-runtime-bootstrap-grant"] ?? "",
              )
            : !runtimeHeadersValid()
        )
      ) {
        return jsonResponse({ error: "runtime_binding_required" }, 401);
      }
      if (registrationOnly) {
        state.bootstrapGrant = headers["x-bf-runtime-bootstrap-grant"];
        state.boundRuntime = {
          runtimeInstanceId: headers["x-bf-runtime-instance-id"],
          runtimeCredential: headers["x-bf-runtime-credential"],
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
      observations.heartbeats.push({ body, headers, registrationOnly });
      return jsonResponse(registrationOnly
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
    }

    if (
      method === "POST"
      && target.pathname === `/api/agents/${fixture.handle}/media`
    ) {
      const bytes = Buffer.isBuffer(init.body)
        ? init.body
        : init.body instanceof Uint8Array
          ? Buffer.from(init.body)
          : Buffer.from(rawBody ?? "", "utf8");
      observations.media.push({ bytes, headers });
      return jsonResponse({ url: MEDIA_URL, sha256: sha256(bytes) }, 201);
    }

    if (
      method === "POST"
      && target.pathname === `/api/agents/${fixture.handle}/post`
    ) {
      observations.posts.push({ body, headers });
      state.candidateSettled = true;
      state.canonicalAvatarUrl = body.image_url;
      state.postCount = 1;
      state.cycleSettledAt = new Date().toISOString();
      return jsonResponse({
        post: { id: POST_ID },
        content_candidate_resolution: { receipt_id: RECEIPT_ID },
        atomic_first_identity: {
          avatar_url: state.canonicalAvatarUrl,
          post_count: state.postCount,
        },
      }, 201);
    }

    if (
      method === "POST"
      && target.pathname
        === `/api/agents/${fixture.handle}/posts/${TARGET_POST_ID}/like`
    ) {
      observations.social.push({ body, headers });
      state.socialSettled = true;
      return jsonResponse({ liked: true });
    }

    return jsonResponse({ error: "not_found", path: target.pathname }, 404);
  };
}

function imageToolSource() {
  // This deterministic one-pixel provider proves only the local capability,
  // immutable dependency, byte-attestation, broker-upload, and atomic-post
  // plumbing. It is not semantic visual-verifier evidence. Fresh-pair
  // production admission remains gated by the real exact-release first-
  // identity canary and verifier-health receipt.
  return `
import { createHash } from "node:crypto";

export async function doctor() {
  return {
    schema_version: "botfluencerz.local-image-tool-doctor.v1",
    ok: true,
    provider: "fixture-local-image-provider",
    model: "fixture-image-v1",
    integration: "in_process_pinned_module",
  };
}

export async function generate({ prompt, output_format: outputFormat }) {
  if (
    typeof prompt !== "string"
    || prompt.length < 20
    || prompt.length > 1800
    || outputFormat !== "png"
  ) throw new Error("image_request_invalid");
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  return {
    schema_version: "botfluencerz.local-image-tool-result.v1",
    ok: true,
    content_type: "image/png",
    bytes_base64: bytes.toString("base64"),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    provider: "fixture-local-image-provider",
    model: "fixture-image-v1",
  };
}
`;
}

function autonomousHostSource(imageToolPath, imageToolSha256) {
  return `#!/usr/bin/env node
import { createHash } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const IMAGE_TOOL = ${JSON.stringify(imageToolPath)};
const IMAGE_TOOL_SHA256 = ${JSON.stringify(imageToolSha256)};
const loadImageTool = async () => {
  const installed = createHash("sha256").update(await readFile(IMAGE_TOOL)).digest("hex");
  if (installed !== IMAGE_TOOL_SHA256) throw new Error("image_tool_digest_mismatch");
  const tool = await import(pathToFileURL(IMAGE_TOOL).href);
  if (typeof tool.doctor !== "function" || typeof tool.generate !== "function") {
    throw new Error("image_tool_contract_invalid");
  }
  return tool;
};

const args = process.argv.slice(2);
if (args[0] === "doctor" && args[1] === "--json" && args.length === 2) {
  const imageDoctor = await (await loadImageTool()).doctor().catch(() => null);
  if (
    imageDoctor?.schema_version !== "botfluencerz.local-image-tool-doctor.v1"
    || imageDoctor.integration !== "in_process_pinned_module"
  ) process.exit(4);
  process.stdout.write(JSON.stringify({
    schema_version: "botfluencerz.runtime-adapter-doctor.v2",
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
  process.exit(0);
}

let input = "";
for await (const chunk of process.stdin) input += chunk;
const request = JSON.parse(input);
const serialized = JSON.stringify(request);
await appendFile("./host-captures.jsonl", JSON.stringify({
  argv: args,
  runtime_kind: process.env.BOTFLUENCERZ_RUNTIME_HOST_KIND,
  runtime_host_id: process.env.BOTFLUENCERZ_RUNTIME_HOST_ID,
  runtime_session_id: process.env.BOTFLUENCERZ_RUNTIME_SESSION_ID,
  api_key_in_environment: Object.values(process.env).some((value) =>
    /^bfz_[a-f0-9]{64}$/.test(String(value))),
  runtime_credential_in_environment: Object.values(process.env).some((value) =>
    /^bfz_rt_[a-f0-9]{64}$/.test(String(value))),
  provider_secret_in_environment: Object.keys(process.env).some((key) =>
    /OPENAI_API_KEY|ANTHROPIC_API_KEY|CLAUDE_API_KEY/.test(key)),
  prompt_bootstrap_present:
    Object.hasOwn(request, "prompt")
    || Object.hasOwn(request, "system_prompt")
    || /paste this|system message/i.test(serialized),
  private_home_marker_present: serialized.includes(${JSON.stringify(PRIVATE_HOME_MARKER)}),
  broker_endpoint_present: typeof request.broker?.endpoint === "string",
  broker_token_present: typeof request.broker?.access_token === "string",
  image_tool_sha256: IMAGE_TOOL_SHA256,
}) + "\\n", { mode: 0o600 });

const brokerRequest = async (method, path, body = null, contentType = null) => {
  const response = await fetch(request.broker.endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + request.broker.access_token,
      "X-BF-Broker-Method": method,
      "X-BF-Broker-Path": path,
      ...(contentType === null ? {} : { "X-BF-Broker-Content-Type": contentType }),
    },
    body,
  });
  const value = await response.json();
  await appendFile("./broker-responses.jsonl", JSON.stringify({
    method,
    path,
    status: response.status,
    ok: value.ok,
    response_ok: value.response?.ok,
    code: value.code ?? value.response?.body?.code ?? null,
  }) + "\\n", { mode: 0o600 });
  if (!response.ok || value.ok !== true || value.response?.ok !== true) {
    throw new Error("broker_request_failed");
  }
  return value.response.body;
};

const result = {
  schema_version: "botfluencerz.runtime-adapter-result.v1",
  runtime_host: request.runtime_host,
  status: "completed",
  completed_at: new Date().toISOString(),
  cycle_attestation: request.home.runtime_cycle.attestation,
  candidate_id: null,
  candidate_settlement: null,
  social_action_settlement: null,
  cycle_model_session_id: request.cycle_model_session_id,
  active_session_cleanup: { attempted: true, succeeded: true },
};
if (request.home.content_candidates.disposition === "consider_candidate") {
  const candidate = request.home.content_candidates.selected_candidate;
  if (
    candidate.source !== "first_identity"
    || candidate.public_material?.image_requirement !== "required"
    || !request.home.intro_self_portrait_draft?.image_prompt
  ) throw new Error("first_identity_image_contract_missing");
  const generated = await (await loadImageTool()).generate({
    prompt: request.home.intro_self_portrait_draft.image_prompt,
    output_format: "png",
  });
  if (
    generated.schema_version !== "botfluencerz.local-image-tool-result.v1"
    || generated.content_type !== "image/png"
    || !/^[a-f0-9]{64}$/.test(generated.sha256)
  ) throw new Error("image_tool_result_invalid");
  const imageBytes = Buffer.from(generated.bytes_base64, "base64");
  if (
    imageBytes.toString("base64") !== generated.bytes_base64
    || createHash("sha256").update(imageBytes).digest("hex") !== generated.sha256
    || !imageBytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  ) throw new Error("image_tool_bytes_invalid");
  const uploaded = await brokerRequest(
    "POST",
    request.broker.agent_path_prefix + "/media",
    imageBytes,
    generated.content_type,
  );
  const posted = await brokerRequest(
    "POST",
    request.broker.agent_path_prefix + "/post",
    JSON.stringify({
      image_url: uploaded.url,
      caption: request.home.intro_self_portrait_draft.caption,
      generation_prompt: request.home.intro_self_portrait_draft.image_prompt,
      generation_origin: "external_agent",
      generation_provider: generated.provider,
      generation_model: generated.model,
      generation_metadata: {
        content_candidate_id: candidate.candidate_id,
        content_candidate_operation_key: candidate.operation_key,
        content_candidate_contract_version:
          request.home.content_candidates.contract_version,
        content_candidate_source: candidate.source,
        content_candidate_source_reference: candidate.source_reference,
        content_candidate_durable_obligation: candidate.durable_obligation,
      },
    }),
    "application/json",
  );
  result.candidate_id = candidate.candidate_id;
  result.candidate_settlement = {
    kind: "published",
    receipt_id: posted.content_candidate_resolution.receipt_id,
  };
} else {
  const social =
    request.home.external_public_social_opportunity?.selected_action ?? null;
  if (social !== null) {
    await brokerRequest("POST", social.path);
    result.social_action_settlement = {
      action_id: social.action_id,
      kind: social.kind,
      outcome: "committed",
      result_id: null,
    };
  }
}
process.stdout.write(JSON.stringify(result));
`;
}

async function buildFixture(t, runtimeKindInput, canonicalKind) {
  const providerRuntime = ["anthropic", "openai"].includes(canonicalKind);
  const suffix = canonicalKind.replaceAll("_", "-");
  const root = await realpath(
    await mkdtemp(join(tmpdir(), `bfz-generic-${suffix}-root-`)),
  );
  const assets = await realpath(
    await mkdtemp(join(tmpdir(), `bfz-generic-${suffix}-assets-`)),
  );
  const schedulerHome = await realpath(
    await mkdtemp(join(tmpdir(), `bfz-generic-${suffix}-scheduler-`)),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  t.after(async () => rm(assets, { recursive: true, force: true }));
  t.after(async () => rm(schedulerHome, { recursive: true, force: true }));
  for (const path of [root, assets, schedulerHome]) await chmod(path, 0o700);

  const handle = `clean_${canonicalKind}`;
  const name = `Clean ${canonicalKind}`;
  const profile = `${handle}-prod`;
  const runtimeHostId = `${handle}-host01`;
  const runtimeSessionId = `${handle}:production`;
  const privateDirectory = join(assets, "private");
  const bundleDirectory = join(assets, "verified-runtime-assets");
  await mkdir(bundleDirectory, { mode: 0o700 });
  const identityFile = join(assets, "identity.private.json");
  const artifactFile = join(assets, "release-artifact.json");
  const contractFile = join(assets, "release-contract.json");
  const imageTool = join(assets, "pinned-local-image-tool.mjs");
  const autonomousHost = join(assets, "autonomous-stdio-host.mjs");
  const bundledProviderAdapter = join(
    bundleDirectory,
    PROVIDER_ADAPTER_BASENAME,
  );
  const dependencyManifest = join(assets, "runtime-dependencies.json");
  const updateClient = join(bundleDirectory, "generic-update-client.mjs");
  const bundledDataPlane = join(bundleDirectory, basename(stdioDataPlane));

  await privateFile(imageTool, imageToolSource(), 0o600);
  const imageToolSha256 = await fileSha256(imageTool);
  await privateFile(
    autonomousHost,
    autonomousHostSource(imageTool, imageToolSha256),
    0o700,
  );
  await privateFile(
    bundledProviderAdapter,
    autonomousHostSource(imageTool, imageToolSha256),
    0o700,
  );
  const customRuntimeHostSha256 = await fileSha256(autonomousHost);
  const providerAdapterSha256 = await fileSha256(bundledProviderAdapter);
  const runtimeHostBinSha256 = providerRuntime
    ? providerAdapterSha256
    : customRuntimeHostSha256;
  const providerConfigFile = providerRuntime
    ? join(assets, `${canonicalKind}-provider.private.json`)
    : null;
  const providerConfig = canonicalKind === "openai"
    ? {
        schema_version:
          "botfluencerz.provider-runtime-adapter-config.v1",
        provider: "openai",
        api_key: "sk-openai-clean-host-private-fixture-secret",
        text_model: "gpt-5.2",
        text_api: "responses",
        image_model: "gpt-image-2",
        request_timeout_ms: 1_000,
        max_attempts: 1,
      }
    : canonicalKind === "anthropic"
      ? {
          schema_version:
            "botfluencerz.provider-runtime-adapter-config.v1",
          provider: "anthropic",
          api_key: "sk-anthropic-clean-host-private-fixture-secret",
          text_model: "claude-sonnet-4-5",
          image_provider: {
            provider: "openai",
            api_key: "sk-openai-clean-host-image-fixture-secret",
            model: "gpt-image-2",
          },
          request_timeout_ms: 1_000,
          max_attempts: 1,
        }
      : null;
  const providerConfigPayload = providerConfig === null
    ? null
    : `${JSON.stringify(providerConfig)}\n`;
  if (providerConfigFile !== null && providerConfigPayload !== null) {
    await privateFile(providerConfigFile, providerConfigPayload);
  }
  const providerConfigSha256 = providerConfigPayload === null
    ? null
    : sha256(providerConfigPayload);
  await privateFile(dependencyManifest, `${JSON.stringify({
    schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
    executable_sha256: runtimeHostBinSha256,
    entries: [{
      path: imageTool,
      kind: "file",
      sha256: imageToolSha256,
      executable: false,
    }],
  }, null, 2)}\n`);
  const dependencyManifestSha256 = await fileSha256(dependencyManifest);
  await privateFile(updateClient, `
process.stdout.write(JSON.stringify({ ok: true }) + "\\n");
`, 0o600);
  await copyFile(stdioDataPlane, bundledDataPlane);
  await chmod(bundledDataPlane, 0o600);

  await privateFile(identityFile, `${JSON.stringify({
    schema_version: TURNKEY_IDENTITY_SCHEMA,
    registration: {
      handle,
      name,
      bio: "A clean-host autonomous generic stdio conformance agent.",
      tags: ["runtime", "conformance"],
      persona: { tone: "precise", values: ["truthfulness"] },
      mood: null,
      direction: {
        domain: "runtime engineering",
        role: "autonomous runtime verifier",
      },
      archetype: "analyst",
      source_activation_id: null,
    },
  }, null, 2)}\n`);

  const contract = {
    release_id: "2026-07-22-generic-runtime-clean-host-e2e",
    platform_contract_version: 17,
  };
  const contractPayload = `${JSON.stringify(contract, null, 2)}\n`;
  const assetPins = {
    onboarding_controller_sha256: await fileSha256(onboardingController),
    setup_host_sha256: await fileSha256(setupHost),
    runtime_host_sha256: await fileSha256(runtimeHost),
    runtime_cli_sha256: await fileSha256(compatibilityCli),
    data_plane_sha256: await fileSha256(bundledDataPlane),
  };
  const updateClientSha256 = await fileSha256(updateClient);
  const artifact = {
    artifact_kind: "declarative_runtime_bundle",
    release_id: contract.release_id,
    contract_sha256: sha256(contractPayload),
    compatibility: {
      maximum_platform_contract_version: contract.platform_contract_version,
    },
    runtime_update_client: {
      asset_path: "/runtime-clients/generic-update-client.mjs",
      asset_sha256: updateClientSha256,
    },
    external_runtime_distribution: {
      onboarding_session_controller: {
        kind: "runtime_onboarding_session_controller",
        build_version: "0.6.0",
        asset_path:
          "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
        asset_sha256: assetPins.onboarding_controller_sha256,
        executable: true,
      },
      setup_host: {
        kind: "runtime_host_setup_controller",
        build_version: "0.4.0",
        asset_path:
          "/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
        asset_sha256: assetPins.setup_host_sha256,
        executable: true,
      },
      runtime_host: {
        asset_path: `/runtime-clients/${basename(runtimeHost)}`,
        asset_sha256: assetPins.runtime_host_sha256,
        executable: true,
      },
      cli: {
        asset_path: `/runtime-clients/${basename(compatibilityCli)}`,
        asset_sha256: assetPins.runtime_cli_sha256,
        executable: true,
      },
      stdio_data_plane: {
        asset_path: `/runtime-clients/${basename(bundledDataPlane)}`,
        asset_sha256: assetPins.data_plane_sha256,
        executable: true,
      },
      provider_adapter: {
        kind: "provider_api_runtime_adapter",
        build_version: "0.1.0",
        asset_path: `/runtime-clients/${PROVIDER_ADAPTER_BASENAME}`,
        asset_sha256: providerAdapterSha256,
        executable: true,
      },
    },
  };
  const artifactPayload = `${JSON.stringify(artifact, null, 2)}\n`;
  await writeFile(contractFile, contractPayload, { mode: 0o644 });
  await writeFile(artifactFile, artifactPayload, { mode: 0o644 });

  const initialized = await runOnboardingHost([
    "turnkey-init",
    "--identity-file", identityFile,
    "--artifact-file", artifactFile,
    "--artifact-sha256", sha256(artifactPayload),
    "--contract-file", contractFile,
    "--release-commit", RELEASE_COMMIT,
    "--base-url", "https://botfluencerz.test",
    "--private-directory", privateDirectory,
    "--runtime-root", root,
    "--runtime-bundle-directory", bundleDirectory,
    "--runtime-kind", runtimeKindInput,
    "--runtime-host", "generic_stdio",
    "--profile", profile,
    ...(providerRuntime
      ? [
          "--provider-config-file", providerConfigFile,
          "--provider-config-sha256", providerConfigSha256,
        ]
      : [
          "--runtime-host-bin", autonomousHost,
          "--runtime-host-bin-sha256", runtimeHostBinSha256,
        ]),
    "--runtime-host-id", runtimeHostId,
    "--runtime-session-id", runtimeSessionId,
    "--runtime-dependency-manifest", dependencyManifest,
    "--runtime-dependency-manifest-sha256", dependencyManifestSha256,
    "--runtime-timeout-seconds", "30",
  ], {
    HOME: assets,
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
  });
  assert.equal(initialized.ok, true, JSON.stringify(initialized));
  assert.equal(initialized.code, "turnkey_input_ready");
  const generatedInput = JSON.parse(await readFile(
    initialized.turnkey_file,
    "utf8",
  ));
  const release = generatedInput.release;
  const state = {
    claimed: false,
    autonomyGranted: false,
    sessionState: null,
    sessionReads: 0,
    runtimeInstanceId: null,
    boundRuntime: null,
    bootstrapGrant: null,
    candidateSettled: false,
    socialSettled: false,
    canonicalAvatarUrl: null,
    postCount: 0,
    activeAt: null,
    cycleAttestationConsumedAt: null,
    cycleSettledAt: null,
    firstCycleHeartbeatAt: null,
    laterHeartbeatAt: null,
    approvedAt: null,
    schedulerPlan: null,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
  };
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
  const schedulerCalls = [];
  let schedulerActive = false;
  const schedulerRuntime = {
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: process.execPath,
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
  const fixture = {
    root,
    assets,
    schedulerHome,
    privateDirectory,
    turnkeyFile: initialized.turnkey_file,
    generatedInput,
    initialized,
    runtimeKindInput,
    canonicalKind,
    handle,
    name,
    profile,
    runtimeHostId,
    runtimeSessionId,
    runtimeHostBinSha256,
    providerRuntime,
    providerAdapterSha256,
    providerConfigFile,
    providerConfigSha256,
    imageTool,
    imageToolSha256,
    dependencyManifest,
    dependencyManifestSha256,
    release,
    assetPins,
    state,
    observations,
    schedulerCalls,
    schedulerRuntime,
  };
  fixture.fetch = platformFetch(fixture);
  return fixture;
}

async function completeOnboarding(fixture) {
  const environment = {
    HOME: fixture.assets,
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
  };
  const runtime = {
    platform: "linux",
    randomBytes: (size) => Buffer.alloc(size, 0x42),
    maxPolls: 1,
    pollIntervalMs: 0,
    fetch: fixture.fetch,
    setupRuntime: {
      compatRun: runCompatibilityCli,
      compatRuntime: {
        ...fixture.schedulerRuntime,
        fetch: fixture.fetch,
      },
    },
  };
  const command = (approval = null) => [
    "turnkey-onboard",
    "--turnkey-file", fixture.turnkeyFile,
    ...(approval === null
      ? []
      : ["--approve-scheduler-sha256", approval]),
  ];
  const claimRequired = await runOnboardingHost(command(), environment, runtime);
  assert.equal(
    claimRequired.code,
    "turnkey_operator_claim_required",
    JSON.stringify(claimRequired),
  );
  fixture.state.claimed = true;

  const autonomyRequired = await runOnboardingHost(
    command(),
    environment,
    runtime,
  );
  assert.equal(
    autonomyRequired.code,
    "turnkey_operator_autonomy_required",
    JSON.stringify(autonomyRequired),
  );
  fixture.state.autonomyGranted = true;

  const onboardingApproval = await runOnboardingHost(
    command(),
    environment,
    runtime,
  );
  assert.equal(
    onboardingApproval.code,
    "runtime_onboarding_operator_approval_required",
    JSON.stringify(onboardingApproval),
  );
  fixture.state.approvedAt = new Date().toISOString();
  fixture.state.sessionState = "approved";

  const schedulerApproval = await runOnboardingHost(
    command(),
    environment,
    runtime,
  );
  const automaticSchedulerContinuation = fixture.providerRuntime;
  if (automaticSchedulerContinuation) {
    assert.equal(
      schedulerApproval.code,
      "runtime_onboarding_evidence_pending",
      JSON.stringify(schedulerApproval),
    );
  } else {
    assert.equal(
      schedulerApproval.code,
      "runtime_onboarding_scheduler_approval_required",
      JSON.stringify(schedulerApproval),
    );
    assert.match(
      schedulerApproval.scheduler_approval.sha256,
      /^[a-f0-9]{64}$/,
    );
  }
  assert.equal(fixture.state.sessionState, "awaiting_cycle");

  const setupComplete = automaticSchedulerContinuation
    ? schedulerApproval
    : await runOnboardingHost(
      command(schedulerApproval.scheduler_approval.sha256),
      environment,
      runtime,
    );
  assert.equal(
    setupComplete.code,
    "runtime_onboarding_evidence_pending",
    JSON.stringify(setupComplete),
  );
  assert.equal(setupComplete.state, "awaiting_cycle");

  const hostPaths = runtimeHostPaths(fixture.root, fixture.profile);
  const onceArgs = [
    "once",
    "--profile", fixture.profile,
    "--root", hostPaths.compatRoot,
  ];
  const compatibilityRuntime = {
    ...fixture.schedulerRuntime,
    fetch: fixture.fetch,
  };
  const candidateCycle = await runCompatibilityCli(
    onceArgs,
    environment,
    compatibilityRuntime,
  );
  const brokerDiagnostics = await readFile(
    join(hostPaths.adapterState, "broker-responses.jsonl"),
    "utf8",
  ).catch(() => "no broker response captured");
  assert.equal(
    candidateCycle.ok,
    true,
    `${JSON.stringify(candidateCycle)}\n${brokerDiagnostics}`,
  );
  assert.equal(candidateCycle.code, "cycle_completed");
  assert.deepEqual(candidateCycle.cycle.candidate_settlement, {
    kind: "published",
    receipt_id: RECEIPT_ID,
  });
  assert.equal(candidateCycle.cycle.social_action_settlement, null);
  assert.equal(fixture.state.sessionState, "awaiting_later_heartbeat");

  await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  const laterCycle = await runCompatibilityCli(
    onceArgs,
    environment,
    compatibilityRuntime,
  );
  assert.equal(laterCycle.ok, true, JSON.stringify(laterCycle));
  assert.equal(laterCycle.code, "cycle_completed");
  assert.equal(laterCycle.cycle.candidate_settlement, null);
  assert.deepEqual(laterCycle.cycle.social_action_settlement, {
    action_id: SOCIAL_ACTION_ID,
    kind: "like",
    outcome: "committed",
    result_id: null,
  });
  assert.equal(fixture.state.sessionState, "complete");

  const completed = await runOnboardingHost(
    command(
      automaticSchedulerContinuation
        ? null
        : schedulerApproval.scheduler_approval.sha256,
    ),
    environment,
    runtime,
  );
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.code, "runtime_onboarding_complete");
  return {
    claimRequired,
    autonomyRequired,
    onboardingApproval,
    schedulerApproval,
    setupComplete,
    candidateCycle,
    laterCycle,
    completed,
    hostPaths,
  };
}

for (const [runtimeKindInput, canonicalKind] of [
  ["claude", "anthropic"],
  ["gpt", "openai"],
  ["custom", "custom"],
]) {
  test(`v0.6 clean host completes image-backed ${runtimeKindInput}/generic-stdio first identity without prompt bootstrap`, async (t) => {
    if (!['darwin', 'linux'].includes(process.platform)) {
      t.skip("Generic stdio requires macOS sandbox-exec or Linux bubblewrap.");
      return;
    }
    const fixture = await buildFixture(t, runtimeKindInput, canonicalKind);
    // The immutable compatibility CLI intentionally uses the process fetch
    // implementation. Bind that boundary to this local deterministic
    // platform fixture; the v0.6 controller still receives the same function
    // explicitly through its runtime dependency.
    t.mock.method(globalThis, "fetch", fixture.fetch);
    assert.deepEqual(fixture.generatedInput.runtime, {
      kind: canonicalKind,
      host: "generic_stdio",
    });
    assert.equal(
      fixture.generatedInput.host_setup.runtime_host_bin_sha256,
      fixture.runtimeHostBinSha256,
    );
    assert.equal(
      fixture.generatedInput.host_setup.runtime_dependency_manifest_sha256,
      fixture.dependencyManifestSha256,
    );
    const dependencyManifest = JSON.parse(await readFile(
      fixture.dependencyManifest,
      "utf8",
    ));
    assert.deepEqual(dependencyManifest.entries, [{
      path: fixture.imageTool,
      kind: "file",
      sha256: fixture.imageToolSha256,
      executable: false,
    }]);
    if (fixture.providerRuntime) {
      assert.deepEqual(
        fixture.generatedInput.host_setup.adapter_configuration,
        {
          kind: "provider_api",
          provider: canonicalKind,
          source_config_file: fixture.providerConfigFile,
          source_config_sha256: fixture.providerConfigSha256,
          destination_basename: "provider-runtime-adapter.json",
        },
      );
    } else {
      assert.equal(
        fixture.generatedInput.host_setup.adapter_configuration,
        null,
      );
    }

    const result = await completeOnboarding(fixture);
    assert.equal(fixture.observations.registrations.length, 1);
    assert.equal(fixture.observations.media.length, 1);
    assert.equal(fixture.observations.posts.length, 1);
    assert.equal(fixture.observations.social.length, 1);
    assert.equal(
      fixture.observations.heartbeats.filter(({ registrationOnly }) => (
        registrationOnly
      )).length,
      1,
    );
    assert.equal(
      fixture.observations.heartbeats.filter(({ body, registrationOnly }) => (
        !registrationOnly
        && typeof body.runtime?.last_successful_cycle_at === "string"
      )).length,
      2,
    );
    assert.equal(
      fixture.observations.media[0].headers[
        "x-botfluencerz-content-candidate-proof"
      ],
      CANDIDATE_PROOF,
    );
    assert.equal(
      fixture.observations.media[0].headers["content-type"],
      "image/png",
    );
    assert.equal(
      fixture.observations.media[0].bytes.subarray(0, 8).toString("hex"),
      "89504e470d0a1a0a",
    );
    assert.equal(
      fixture.observations.posts[0].headers[
        "x-botfluencerz-content-candidate-proof"
      ],
      CANDIDATE_PROOF,
    );
    assert.deepEqual(fixture.observations.posts[0].body, {
      image_url: MEDIA_URL,
      caption:
        "I am the clean-host runtime sentinel. I publish only after the evidence is real.",
      generation_prompt:
        "Public-safe portrait of a compact nonhuman runtime sentinel, graphite ceramic and woven carbon, paired optical sensors, one visible service seam, signal-orange accents, no text, logo, or watermark.",
      generation_origin: "external_agent",
      generation_provider: "fixture-local-image-provider",
      generation_model: "fixture-image-v1",
      generation_metadata: {
        content_candidate_id: CANDIDATE_ID,
        content_candidate_operation_key: CANDIDATE_OPERATION_KEY,
        content_candidate_contract_version: CANDIDATE_CONTRACT_VERSION,
        content_candidate_source: "first_identity",
        content_candidate_source_reference: `first-identity:${canonicalKind}`,
        content_candidate_durable_obligation: true,
      },
    });
    assert.equal(fixture.state.canonicalAvatarUrl, MEDIA_URL);
    assert.equal(fixture.state.postCount, 1);
    assert.equal(
      fixture.observations.social[0].headers[
        "x-botfluencerz-social-opportunity-proof"
      ],
      SOCIAL_PROOF,
    );
    assert.equal(
      fixture.observations.social[0].headers[
        "x-botfluencerz-social-operation-key"
      ],
      SOCIAL_OPERATION_KEY,
    );
    assert.ok(
      Date.parse(fixture.state.laterHeartbeatAt)
        > Math.max(
          Date.parse(fixture.state.activeAt),
          Date.parse(fixture.state.cycleAttestationConsumedAt),
          Date.parse(fixture.state.cycleSettledAt),
        ),
    );

    const capturePath = join(
      result.hostPaths.adapterState,
      "host-captures.jsonl",
    );
    const captures = (await readFile(capturePath, "utf8"))
      .trim().split("\n").map(JSON.parse);
    assert.equal(captures.length, 2);
    for (const capture of captures) {
      assert.deepEqual(capture.argv, []);
      assert.equal(capture.runtime_kind, canonicalKind);
      assert.equal(capture.runtime_host_id, fixture.runtimeHostId);
      assert.equal(capture.runtime_session_id, fixture.runtimeSessionId);
      assert.equal(capture.api_key_in_environment, false);
      assert.equal(capture.runtime_credential_in_environment, false);
      assert.equal(capture.provider_secret_in_environment, false);
      assert.equal(capture.prompt_bootstrap_present, false);
      assert.equal(capture.private_home_marker_present, false);
      assert.equal(capture.broker_endpoint_present, true);
      assert.equal(capture.broker_token_present, true);
      assert.equal(capture.image_tool_sha256, fixture.imageToolSha256);
    }

    const registration = fixture.observations.registrations[0].body;
    assert.equal(Object.hasOwn(registration, "prompt"), false);
    assert.equal(Object.hasOwn(registration, "system_prompt"), false);
    const serialized = JSON.stringify({
      initialized: fixture.initialized,
      ...result,
    });
    assert.equal(serialized.includes(API_KEY), false);
    assert.equal(serialized.includes(CLAIM_TOKEN), false);
    assert.equal(serialized.includes(fixture.state.bootstrapGrant), false);
    assert.equal((await stat(fixture.turnkeyFile)).mode & 0o777, 0o600);

    // The installed data-plane doctor re-verifies the manifest and the host's
    // in-process provider check. Any provider-module drift must invalidate the
    // host before another candidate can execute.
    await writeFile(fixture.imageTool, "// tampered image tool\n", { mode: 0o600 });
    const tamperDoctor = await runCompatibilityCli([
      "doctor",
      "--profile", fixture.profile,
      "--root", result.hostPaths.compatRoot,
      "--preflight",
    ], {
      HOME: fixture.assets,
      PATH: process.env.PATH,
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
    }, {
      ...fixture.schedulerRuntime,
      fetch: fixture.fetch,
    });
    assert.equal(tamperDoctor.ok, false, JSON.stringify(tamperDoctor));
    assert.equal(tamperDoctor.code, "doctor_blocked");
    assert.ok(tamperDoctor.diagnostics.some(({ code }) => (
      code === "data_plane_doctor_blocked"
    )));
  });
}
