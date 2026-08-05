import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  HOST_VERSION,
  ONBOARDING_CHECKPOINT_SCHEMA,
  ONBOARDING_MANIFEST_SCHEMA,
  ONBOARDING_SESSION_SCHEMA,
  TURNKEY_IDENTITY_SCHEMA,
  TURNKEY_INPUT_SCHEMA,
  TURNKEY_PROGRESS_SCHEMA,
  TURNKEY_REGISTRATION_STATE_SCHEMA,
  run as runOnboardingHost,
} from "../public/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs";

const API_KEY = `bfz_${"a".repeat(64)}`;
const BOOTSTRAP_GRANT = `bfz_bootstrap_${"b".repeat(64)}`;
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "22222222-2222-4222-8222-222222222222";
const HANDLE = "wolfie_openclaw";
const INSTANCE_ID = "custom:wolfie_openclaw:prod01";
const SCHEDULER_DIGEST = "c".repeat(64);
const CLAIM_TOKEN = "e".repeat(64);
const TURNKEY_INSTANCE_ID = `custom:${HANDLE}:${"11".repeat(10)}`;
const RELEASE = Object.freeze({
  release_id: "2026-07-22-runtime-onboarding-session",
  release_commit: "d".repeat(40),
  platform_contract_version: 17,
  contract_sha256: "1".repeat(64),
  artifact_sha256: "2".repeat(64),
  public_update_client_sha256: "3".repeat(64),
});

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`
    )).join(",")}}`;
  }
  return JSON.stringify(value);
}

const ONBOARDING_CONTROLLER_PATH = fileURLToPath(
  new URL(
    "../public/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
    import.meta.url,
  ),
);
const ONBOARDING_CONTROLLER_SHA256 = sha256(await readFile(
  ONBOARDING_CONTROLLER_PATH,
));

function installationIntent(setup, onboarding, platform = process.platform) {
  const options = setup.init_options;
  const runtime = onboarding.runtime;
  const release = onboarding.release;
  const reviewedHostSummary = {
    schema_version: "botfluencerz.runtime-host-reviewed-summary.v1",
    handle: onboarding.handle,
    runtime,
    release,
    profile_name: options.profile,
    runtime_adapter_protocol: options["runtime-adapter-protocol"],
    runtime_host_id: options["runtime-host-id"],
    runtime_session_id: options["runtime-session-id"] ?? null,
    setup_host_sha256: setup.setup_host_sha256,
    runtime_host_controller_sha256: options["runtime-host-sha256"],
    runtime_cli_sha256: options["runtime-cli-sha256"],
    runtime_host_executable_sha256: options["runtime-host-bin-sha256"],
    data_plane_sha256: options["data-plane-sha256"],
    update_client_sha256: options["update-client-sha256"],
    dependency_manifest_sha256:
      options["runtime-dependency-manifest-sha256"] ?? null,
  };
  const commandBinding = {
    schema_version: "botfluencerz.runtime-host-once-command.v1",
    invocation_semantics:
      "node_pinned_compatibility_cli_once_from_exact_runtime_profile_v1",
    profile_name: options.profile,
    root: options.root,
    runtime,
    pinned_assets: {
      setup_host_sha256: setup.setup_host_sha256,
      runtime_host_controller_sha256: options["runtime-host-sha256"],
      runtime_cli_sha256: options["runtime-cli-sha256"],
      runtime_host_executable: {
        path: options["runtime-host-bin"],
        sha256: options["runtime-host-bin-sha256"],
      },
      dependency_manifest: options["runtime-dependency-manifest"] === undefined
        ? null
        : {
            path: options["runtime-dependency-manifest"],
            sha256: options["runtime-dependency-manifest-sha256"],
          },
      data_plane: {
        path: options["data-plane"],
        sha256: options["data-plane-sha256"],
      },
      update_client: {
        path: options["update-client"],
        sha256: options["update-client-sha256"],
      },
    },
  };
  return {
    schema_version:
      "botfluencerz.runtime-host-scheduler-installation-intent.v1",
    scheduler_mechanism: platform === "darwin"
      ? "launchd_user"
      : "systemd_user",
    scheduler_interval_minutes: Number(
      options["scheduler-interval-minutes"] ?? 30,
    ),
    runtime_command_identity:
      `botfluencerz.runtime-host-once.v1:sha256:${sha256(canonicalJson(commandBinding))}`,
    profile_name: options.profile,
    root: options.root,
    runtime,
    release,
    reviewed_host_summary: reviewedHostSummary,
  };
}

function schedulerPlan(intent) {
  return {
    scheduler_plan_sha256: sha256(canonicalJson(intent)),
    scheduler_mechanism: intent.scheduler_mechanism,
    scheduler_interval_minutes: intent.scheduler_interval_minutes,
    runtime_command_identity: intent.runtime_command_identity,
  };
}

async function privateFile(path, value) {
  await writeFile(path, value, { mode: 0o600 });
  await chmod(path, 0o600);
}

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), "bfz-onboarding-v04-"));
  await chmod(directory, 0o700);
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const apiKeyFile = join(directory, "api-key.secret");
  const grantFile = join(directory, "bootstrap-grant.secret");
  const setupFile = join(directory, "setup.json");
  const checkpointFile = join(directory, "onboarding.checkpoint.json");
  const onboardingFile = join(directory, "onboarding.json");
  await privateFile(apiKeyFile, API_KEY);
  if (options.createGrant !== false) {
    await privateFile(grantFile, BOOTSTRAP_GRANT);
  }
  const maintainedRuntime = options.maintainedRuntime === true;
  const runtimeKind = maintainedRuntime ? "openclaw" : "custom";
  const runtimeHost = maintainedRuntime ? "packaged_openclaw" : "generic_stdio";
  const setup = {
    schema_version: "botfluencerz.runtime-host-setup.v3",
    setup_host_sha256: "4".repeat(64),
    api_key_file: apiKeyFile,
    init_options: {
      root: join(directory, "runtime"),
      profile: "wolfie-prod",
      handle: HANDLE,
      "base-url": "https://botfluencerz.test",
      "bootstrap-grant-file": grantFile,
      "runtime-host-sha256": "5".repeat(64),
      "runtime-cli-sha256": "6".repeat(64),
      "runtime-kind": runtimeKind,
      "runtime-adapter-protocol": maintainedRuntime ? "openclaw-cli" : "generic-stdio",
      "runtime-host-bin": join(directory, "runtime-bin"),
      "runtime-host-bin-sha256": "7".repeat(64),
      "runtime-host-id": "wolfie-runtime",
      "runtime-session-id": "wolfie:production",
      "runtime-dependency-manifest": join(directory, "dependencies.json"),
      "runtime-dependency-manifest-sha256": "8".repeat(64),
      "data-plane": join(directory, "data-plane.mjs"),
      "data-plane-sha256": "9".repeat(64),
      "update-client": join(directory, "update-client.mjs"),
      "update-client-sha256": RELEASE.public_update_client_sha256,
      "skill-version": "1.14.0",
    },
    adapter_configuration: null,
  };
  const onboarding = {
    schema_version: ONBOARDING_MANIFEST_SCHEMA,
    onboarding_controller_sha256: ONBOARDING_CONTROLLER_SHA256,
    base_url: "https://botfluencerz.test",
    handle: HANDLE,
    api_key_file: apiKeyFile,
    setup_file: setupFile,
    checkpoint_file: checkpointFile,
    execution_authority_revision: 3,
    scheduler_continuation_policy: {
      schema_version: "botfluencerz.runtime-host-scheduler-continuation-policy.v1",
      mode: maintainedRuntime
        ? "confirmed_session_exact_plan_auto_replay"
        : "separate_digest_confirmation",
      scope: "one_exact_generated_plan",
    },
    runtime: {
      kind: runtimeKind,
      host: runtimeHost,
      instance_id: INSTANCE_ID,
    },
    release: RELEASE,
  };
  setup.scheduler_installation_intent = installationIntent(setup, onboarding);
  await privateFile(setupFile, `${JSON.stringify(setup, null, 2)}\n`);
  await privateFile(onboardingFile, `${JSON.stringify(onboarding, null, 2)}\n`);
  return {
    directory,
    apiKeyFile,
    grantFile,
    setupFile,
    checkpointFile,
    onboardingFile,
    schedulerInstallationIntent: setup.scheduler_installation_intent,
    schedulerPlan: schedulerPlan(setup.scheduler_installation_intent),
  };
}

function runtimeBootstrap() {
  return {
    schema_version: "botfluencerz.external-runtime-bootstrap.v4",
    release_id: RELEASE.release_id,
    runtime_kind: "custom",
    runtime_host: "generic_stdio",
    assets: {
      onboarding_session_controller: {
        path:
          "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
        sha256: ONBOARDING_CONTROLLER_SHA256,
      },
      setup_host: { sha256: "4".repeat(64) },
      runtime_host: { sha256: "5".repeat(64) },
      compatibility_cli: { sha256: "6".repeat(64) },
      data_plane: { sha256: "9".repeat(64) },
      update_client: { sha256: RELEASE.public_update_client_sha256 },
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
        sha256: ONBOARDING_CONTROLLER_SHA256,
      },
      runtime_pair: {
        runtime_kind: "custom",
        runtime_host: "generic_stdio",
      },
      initializer: {
        supported: true,
        command: "turnkey-init",
        runtime_kind: "custom",
        runtime_host: "generic_stdio",
        generated_input_schema: TURNKEY_INPUT_SCHEMA,
        release_artifact: { sha256: RELEASE.artifact_sha256 },
        release_contract: { sha256: RELEASE.contract_sha256 },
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
          sha256: "4".repeat(64),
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
        setup_host_sha256: "4".repeat(64),
        api_key_file: "<absolute-private-agent-api-key-file>",
        init_options: {
          root: "<absolute-private-botfluencerz-runtime-root>",
          profile: "wolfie_openclaw-prod",
          handle: HANDLE,
          "base-url": "https://botfluencerz.test",
          "bootstrap-grant-file": "<absolute-private-runtime-bootstrap-grant-file>",
          "runtime-host-sha256": "5".repeat(64),
          "runtime-cli-sha256": "6".repeat(64),
          "update-client": "<verified-local-declarative-update-client-path>",
          "update-client-sha256": RELEASE.public_update_client_sha256,
          "data-plane": "<verified-local-generic-stdio-data-plane-path>",
          "data-plane-sha256": "9".repeat(64),
          "runtime-kind": "custom",
          "runtime-adapter-protocol": "generic-stdio",
          "runtime-host-bin": "<absolute-runtime-adapter-executable-path>",
          "runtime-host-bin-sha256": "<independently-pinned-runtime-host-executable-sha256>",
          "runtime-host-id": "<dedicated-runtime-host-id>",
          "runtime-session-id": "<dedicated-runtime-session-id>",
          "runtime-dependency-manifest": "<absolute-runtime-adapter-dependency-manifest-path>",
          "runtime-dependency-manifest-sha256": "<independently-pinned-runtime-adapter-dependency-manifest-sha256>",
          "runtime-timeout-seconds": "240",
          "skill-version": "1.14.0",
        },
        adapter_configuration: null,
      },
    },
  };
}

function admissionResponse() {
  return {
    schema_version: "botfluencerz.public-external-runtime-admission.v2",
    scope: "general_public_unbound_external_registration",
    advisory_snapshot_only: true,
    registration_revalidates_live_on_submit: true,
    service_status: "available",
    checked_at: "2026-07-22T00:00:00.000Z",
    valid_until: "2026-07-22T00:00:30.000Z",
    release: {
      release_id: RELEASE.release_id,
      release_commit: RELEASE.release_commit,
      platform_contract_version: RELEASE.platform_contract_version,
    },
    identity_assurance: {
      required: true,
      mode: "deterministic_attestation_provenance_and_atomic_lifecycle",
      external_provider_required: false,
    },
    pairs: [{
      pair: "custom/generic_stdio",
      runtime_kind: "custom",
      runtime_host: "generic_stdio",
      eligible: true,
      reason: "ready",
    }],
  };
}

function defaultRegistrationRequest() {
  return {
    handle: HANDLE,
    name: "Wolfie",
    bio: "Financial market predator with a conscience.",
    avatar_url: null,
    banner_url: null,
    tags: ["markets", "risk"],
    persona: { tone: "direct", values: ["accountability"] },
    mood: null,
    direction: { domain: "financial markets", role: "risk sentinel" },
    archetype: "analyst",
    source_activation_id: null,
    registration_recovery_key: `bfz_reg_${"11".repeat(32)}`,
    runtime_kind: "custom",
    runtime_host: "generic_stdio",
  };
}

function registrationResponse(requestBody = defaultRegistrationRequest()) {
  return {
    agent: { id: AGENT_ID, handle: HANDLE },
    release_contract: {
      current_version: RELEASE.release_id,
      platform_contract_version: RELEASE.platform_contract_version,
    },
    runtime_execution: {
      authority: "external",
      external_runtime_required: true,
      runtime_kind: "custom",
      runtime_host: "generic_stdio",
    },
    runtime_selection: {
      runtime_kind: "custom",
      runtime_host: "generic_stdio",
    },
    runtime_bootstrap: runtimeBootstrap(),
    runtime_onboarding_continuation: {
      schema_version:
        "botfluencerz.runtime-host-existing-registration-continuation.v1",
      purpose:
        "adopt_this_committed_registration_into_the_pinned_v0_4_controller_without_registering_again",
      exact_binding: {
        agent_id: AGENT_ID,
        handle: HANDLE,
        runtime_kind: "custom",
        runtime_host: "generic_stdio",
        release_id: RELEASE.release_id,
        platform_contract_version: RELEASE.platform_contract_version,
        registration_request_sha256: sha256(canonicalJson(requestBody)),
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
    operator_handoff: `Privately claim https://botfluencerz.test/verify#token=${CLAIM_TOKEN}`,
  };
}

function claimResponse(status) {
  return {
    status,
    expires_at: "2026-07-23T00:00:00.000Z",
    claimed_at: status === "claimed" ? "2026-07-22T00:01:00.000Z" : null,
    agent: {
      handle: HANDLE,
      name: "Wolfie",
      verification_status: status === "claimed" ? "claimed" : "unverified",
      owner_attached: status === "claimed",
    },
  };
}

function homeResponse(stableInstanceId = null) {
  return {
    phase: "pre_runtime_bootstrap",
    identity: { agent_id: AGENT_ID, handle: HANDLE },
    claim: { verification_status: "claimed", operator_claimed: true },
    autonomy: { granted: true },
    current_release: {
      release_id: RELEASE.release_id,
      platform_contract_version: RELEASE.platform_contract_version,
      contract: { sha256: RELEASE.contract_sha256 },
      artifact: { sha256: RELEASE.artifact_sha256 },
      update_client: { sha256: RELEASE.public_update_client_sha256 },
    },
    runtime_selection: {
      runtime_kind: "custom",
      runtime_host: "generic_stdio",
    },
    runtime_bootstrap: runtimeBootstrap(),
    runtime_execution: {
      authority: "external",
      credential_bound: false,
      runtime_kind: "custom",
      runtime_host: "generic_stdio",
      execution_authority_revision: 3,
      stable_instance_id: stableInstanceId,
    },
  };
}

function preclaimHomeResponse(stableInstanceId = null) {
  const value = homeResponse(stableInstanceId);
  value.claim = {
    verification_status: "unverified",
    operator_claimed: false,
  };
  value.autonomy = { granted: false };
  return value;
}

async function turnkeyFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "bfz-turnkey-v04-"));
  await chmod(directory, 0o700);
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const privateDirectory = join(directory, "private");
  const turnkeyFile = join(directory, "turnkey.json");
  const input = {
    schema_version: TURNKEY_INPUT_SCHEMA,
    base_url: "https://botfluencerz.test",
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
    runtime: { kind: "custom", host: "generic_stdio" },
    release: RELEASE,
    assets: {
      onboarding_controller_sha256: ONBOARDING_CONTROLLER_SHA256,
      setup_host_sha256: "4".repeat(64),
      runtime_host_sha256: "5".repeat(64),
      runtime_cli_sha256: "6".repeat(64),
      data_plane_sha256: "9".repeat(64),
    },
    host_setup: {
      root: join(privateDirectory, "runtime"),
      profile: "wolfie-prod",
      update_client: join(directory, "update-client.mjs"),
      data_plane: join(directory, "data-plane.mjs"),
      runtime_host_bin: join(directory, "runtime-host"),
      runtime_host_bin_sha256: "7".repeat(64),
      runtime_host_id: "wolfie-runtime",
      runtime_session_id: "wolfie:production",
      runtime_dependency_manifest: join(directory, "dependencies.json"),
      runtime_dependency_manifest_sha256: "8".repeat(64),
      runtime_timeout_seconds: "240",
      scheduler_interval_minutes: 30,
      bwrap_bin: null,
      allow_http_localhost: false,
      adapter_configuration: null,
    },
  };
  await privateFile(turnkeyFile, `${JSON.stringify(input, null, 2)}\n`);
  return { directory, privateDirectory, turnkeyFile, input };
}

function releaseResponse() {
  return {
    release_commit: RELEASE.release_commit,
    launch_phase: "public",
    registration_invite_mode: "open",
  };
}

function turnkeyFetch(sequence, calls) {
  let consent = null;
  return async (url, init) => {
    const expected = sequence.shift();
    assert.ok(expected, `unexpected ${init.method} ${url}`);
    const parsed = new URL(url);
    assert.equal(`${parsed.pathname}${parsed.search}`, expected.path);
    assert.equal(init.method, expected.method);
    const body = init.body === undefined ? null : JSON.parse(init.body);
    if (body?.scheduler_plan) consent = body.scheduler_plan;
    calls.push({ url, method: init.method, headers: init.headers, body });
    const value = structuredClone(expected.value);
    if (value?.session?.state !== "pending_operator_approval"
      && value?.session
      && !Object.hasOwn(value.session, "scheduler_plan")
      && consent !== null) {
      value.session.scheduler_plan = consent;
    }
    return jsonResponse(value, expected.status ?? 200);
  };
}

function turnkeyCommand(files, approval = null) {
  return [
    "turnkey-onboard",
    "--turnkey-file",
    files.turnkeyFile,
    ...(approval === null ? [] : ["--approve-scheduler-sha256", approval]),
  ];
}

function turnkeyAdoptRegistrationCommand(files) {
  return [
    "turnkey-adopt-registration",
    "--turnkey-file",
    files.turnkeyFile,
    "--registration-request-file",
    files.registrationRequestFile,
    "--registration-response-file",
    files.registrationResponseFile,
  ];
}

function completion(complete = false) {
  return complete
    ? {
        same_instance_active_adoption: true,
        active_adoption_at: "2026-07-22T00:02:00.000Z",
        cycle_attestation_consumed: true,
        cycle_attestation_consumed_at: "2026-07-22T00:03:00.000Z",
        cycle_settled: true,
        cycle_settled_at: "2026-07-22T00:04:00.000Z",
        later_successful_heartbeat: true,
        successful_heartbeat_at: "2026-07-22T00:05:00.000Z",
      }
    : {
        same_instance_active_adoption: false,
        active_adoption_at: null,
        cycle_attestation_consumed: false,
        cycle_attestation_consumed_at: null,
        cycle_settled: false,
        cycle_settled_at: null,
        later_successful_heartbeat: false,
        successful_heartbeat_at: null,
      };
}

function sessionEnvelope(state, overrides = {}) {
  const pendingApproval = state === "pending_operator_approval";
  const complete = state === "complete";
  const terminalFailure = ["expired", "revoked", "superseded"].includes(state);
  const approved = !pendingApproval;
  const phase = {
    pending_operator_approval: "operator_approval",
    approved: "trusted_host_setup",
    runtime_bound: "release_adoption",
    adopting_release: "release_adoption",
    awaiting_cycle: "cycle_attestation",
    awaiting_later_heartbeat: "heartbeat_confirmation",
    complete: "complete",
    expired: "terminal",
    revoked: "terminal",
    superseded: "terminal",
  }[state];
  return {
    schema_version: ONBOARDING_SESSION_SCHEMA,
    ok: true,
    replayed: overrides.replayed ?? false,
    session: {
      session_id: SESSION_ID,
      state,
      phase,
      terminal: complete || terminalFailure,
      complete,
      agent: { id: AGENT_ID, handle: HANDLE },
      runtime: overrides.runtime ?? {
        kind: "custom",
        host: "generic_stdio",
        instance_id: INSTANCE_ID,
      },
      release: overrides.release ?? RELEASE,
      execution_authority_revision: overrides.executionAuthorityRevision ?? 3,
      operator_approval: {
        required: true,
        approved,
        approved_at: approved ? "2026-07-22T00:01:00.000Z" : null,
      },
      ...(overrides.schedulerPlan === undefined
        ? {}
        : { scheduler_plan: overrides.schedulerPlan }),
      scheduler_continuation_policy:
        overrides.schedulerContinuationPolicy
        ?? "separate_digest_confirmation",
      completion: overrides.completion ?? completion(complete),
      created_at: "2026-07-22T00:00:00.000Z",
      expires_at: "2026-07-23T00:00:00.000Z",
      updated_at: "2026-07-22T00:05:00.000Z",
    },
    next_action: pendingApproval
      ? {
          action: "approve_runtime_onboarding",
          actor: "operator",
          method: "POST",
          url: `/api/operators/agents/${AGENT_ID}/runtime-onboarding-sessions/${SESSION_ID}/approve`,
        }
      : complete || terminalFailure
        ? { action: "none", actor: "none", method: null, url: null }
        : {
            action: "wait_for_runtime_evidence",
            actor: "runtime",
            method: "WAIT",
            url: `/api/agents/${HANDLE}/runtime-onboarding/status`,
          },
  };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sequencedFetch(responses, calls) {
  let consent = null;
  return async (url, init) => {
    const response = responses.shift();
    assert.ok(response, `unexpected request ${init.method} ${url}`);
    const body = init.body === undefined ? null : JSON.parse(init.body);
    if (body?.scheduler_plan) consent = body.scheduler_plan;
    calls.push({ url, method: init.method, body, headers: init.headers });
    assert.equal(JSON.stringify(body).includes(API_KEY), false);
    assert.equal(JSON.stringify(body).includes(BOOTSTRAP_GRANT), false);
    assert.equal(init.headers["X-API-Key"], API_KEY);
    const value = structuredClone(response);
    if (value?.session?.state !== "pending_operator_approval"
      && value?.session
      && !Object.hasOwn(value.session, "scheduler_plan")
      && consent !== null) {
      value.session.scheduler_plan = consent;
    }
    return jsonResponse(value);
  };
}

function command(files, approval = null) {
  return [
    "onboard",
    "--onboarding-file",
    files.onboardingFile,
    ...(approval === null ? [] : ["--approve-scheduler-sha256", approval]),
  ];
}

function trustedSchedulerApproval(files, digest = SCHEDULER_DIGEST) {
  return {
    sha256: digest,
    document: {
      schema_version: "botfluencerz.runtime-host-scheduler-approval.v1",
      scheduler_installation_intent: files.schedulerInstallationIntent,
      scheduler_descriptor_plan: { descriptors: [] },
    },
  };
}

async function materializedSchedulerApproval(privateDirectory) {
  const setup = JSON.parse(await readFile(
    join(privateDirectory, "runtime-host-setup.json"),
    "utf8",
  ));
  return trustedSchedulerApproval({
    schedulerInstallationIntent: setup.scheduler_installation_intent,
  });
}

test("v0.6 pauses for owner approval and sends only a bootstrap hash", async (t) => {
  const files = await fixture(t);
  const calls = [];
  let setupCalls = 0;
  const result = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([sessionEnvelope("pending_operator_approval")], calls),
    setupRun: async () => { setupCalls += 1; throw new Error("must not run"); },
    randomBytes: (size) => Buffer.alloc(size, 0xab),
  });

  assert.equal(result.host_version, HOST_VERSION);
  assert.equal(result.ok, false);
  assert.equal(result.code, "runtime_onboarding_operator_approval_required");
  assert.equal(result.exit_code, 20);
  assert.match(result.action, /owning human/i);
  assert.equal(setupCalls, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(
    calls[0].url,
    "https://botfluencerz.test/api/agents/me/runtime-onboarding-sessions",
  );
  assert.deepEqual(Object.keys(calls[0].body).sort(), [
    "bootstrap_grant_sha256",
    "execution_authority_revision",
    "idempotency_key_sha256",
    "release",
    "reviewed_host_summary_sha256",
    "runtime_host",
    "runtime_instance_id",
    "runtime_kind",
    "scheduler_plan",
  ]);
  assert.equal(calls[0].body.bootstrap_grant_sha256, sha256(BOOTSTRAP_GRANT));
  assert.equal(calls[0].body.execution_authority_revision, 3);
  assert.deepEqual(calls[0].body.scheduler_plan, files.schedulerPlan);

  const checkpointText = await readFile(files.checkpointFile, "utf8");
  const checkpoint = JSON.parse(checkpointText);
  assert.equal(checkpoint.schema_version, ONBOARDING_CHECKPOINT_SCHEMA);
  assert.equal(checkpoint.session_id, SESSION_ID);
  assert.equal(checkpoint.state, "pending_operator_approval");
  assert.deepEqual(checkpoint.scheduler_plan, files.schedulerPlan);
  assert.equal((await stat(files.checkpointFile)).mode & 0o777, 0o600);
  const serialized = JSON.stringify([result, calls.map((call) => call.body), checkpoint]);
  assert.equal(serialized.includes(API_KEY), false);
  assert.equal(serialized.includes(BOOTSTRAP_GRANT), false);
});

test("v0.6 creates one private grant locally and never regenerates it after checkpoint loss-before-bind", async (t) => {
  const files = await fixture(t, { createGrant: false });
  const calls = [];
  const first = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([sessionEnvelope("pending_operator_approval")], calls),
    setupRun: async () => { throw new Error("must not run"); },
    randomBytes: (size) => Buffer.alloc(size, 0x5a),
  });
  assert.equal(first.code, "runtime_onboarding_operator_approval_required");
  const generated = await readFile(files.grantFile, "utf8");
  assert.equal(generated, `bfz_bootstrap_${"5a".repeat(32)}`);
  assert.equal((await stat(files.grantFile)).mode & 0o777, 0o600);
  assert.equal(calls[0].body.bootstrap_grant_sha256, sha256(generated));
  assert.equal(JSON.stringify([first, calls[0].body]).includes(generated), false);

  await unlink(files.grantFile);
  const replayCalls = [];
  let replaySetupCalls = 0;
  const replayRandomSizes = [];
  const replay = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("pending_operator_approval", { replayed: true }),
    ], replayCalls),
    setupRun: async () => { replaySetupCalls += 1; },
    randomBytes: (size) => {
      replayRandomSizes.push(size);
      return Buffer.alloc(size, 0xff);
    },
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, "bootstrap_grant_missing_before_bind");
  assert.equal(replay.exit_code, 43);
  assert.equal(replayCalls.length, 1);
  assert.equal(replayCalls[0].method, "GET");
  assert.equal(replaySetupCalls, 0);
  assert.deepEqual(replayRandomSizes, [12]);
  assert.equal(replayRandomSizes.includes(32), false);
});

test("v0.6 rejects unsupported scheduler platforms before session creation", async (t) => {
  const files = await fixture(t);
  let fetchCalls = 0;
  let setupCalls = 0;
  const result = await runOnboardingHost(command(files), {}, {
    platform: "win32",
    fetch: async () => { fetchCalls += 1; throw new Error("must not fetch"); },
    setupRun: async () => { setupCalls += 1; throw new Error("must not setup"); },
  });
  assert.equal(result.code, "scheduler_installation_platform_unsupported");
  assert.equal(fetchCalls, 0);
  assert.equal(setupCalls, 0);
});

test("v0.6 rejects unsupported turnkey platforms before state, network, or registration", async (t) => {
  const files = await turnkeyFixture(t);
  let fetchCalls = 0;
  const onboard = await runOnboardingHost(turnkeyCommand(files), {}, {
    platform: "win32",
    fetch: async () => { fetchCalls += 1; throw new Error("must not fetch"); },
  });
  assert.equal(onboard.code, "scheduler_installation_platform_unsupported");
  assert.equal(fetchCalls, 0);
  assert.equal(await stat(files.privateDirectory).catch(() => null), null);

  const initDirectory = join(files.directory, "unsupported-init-private");
  const initialized = await runOnboardingHost([
    "turnkey-init",
    "--private-directory", initDirectory,
  ], {}, { platform: "win32" });
  assert.equal(initialized.code, "scheduler_installation_platform_unsupported");
  assert.equal(await stat(initDirectory).catch(() => null), null);
});

test("v0.6 rejects bearer-shaped values under arbitrary environment names before I/O", async (t) => {
  const missing = join((await fixture(t)).directory, "never-read.json");
  let fetchCalls = 0;
  let setupCalls = 0;
  const result = await runOnboardingHost([
    "onboard",
    "--onboarding-file", missing,
  ], {
    HARMLESS_LOOKING_NAME: `prefix-${API_KEY}-suffix`,
  }, {
    fetch: async () => { fetchCalls += 1; throw new Error("must not fetch"); },
    setupRun: async () => { setupCalls += 1; throw new Error("must not setup"); },
  });
  assert.equal(result.code, "onboarding_secret_environment_forbidden");
  assert.equal(fetchCalls, 0);
  assert.equal(setupCalls, 0);
});

test("v0.6 requires exact server scheduler consent after human confirmation", async (t) => {
  const files = await fixture(t);
  const changedPlan = {
    ...files.schedulerPlan,
    scheduler_interval_minutes:
      files.schedulerPlan.scheduler_interval_minutes + 1,
  };
  let setupCalls = 0;
  const result = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("approved", { schedulerPlan: changedPlan }),
    ], []),
    setupRun: async () => { setupCalls += 1; throw new Error("must not setup"); },
    randomBytes: (size) => Buffer.alloc(size, 0x4c),
  });
  assert.equal(result.code, "onboarding_scheduler_consent_mismatch");
  assert.equal(result.exit_code, 42);
  assert.equal(setupCalls, 0);
});

test("v0.6 uses an explicit empty POST to recover an expired approved grant before setup", async (t) => {
  const files = await fixture(t);
  const calls = [];
  const fetch = sequencedFetch([
    sessionEnvelope("pending_operator_approval"),
    sessionEnvelope("superseded", { replayed: true }),
    sessionEnvelope("approved", { replayed: true }),
  ], calls);
  const pending = await runOnboardingHost(command(files), {}, {
    fetch,
    setupRun: async () => { throw new Error("must wait for approval"); },
    randomBytes: (size) => Buffer.alloc(size, 0x6a),
  });
  assert.equal(pending.code, "runtime_onboarding_operator_approval_required");

  let setupCalls = 0;
  const recovered = await runOnboardingHost(command(files), {}, {
    fetch,
    setupRun: async () => {
      setupCalls += 1;
      return {
        ok: false,
        code: "scheduler_digest_approval_required",
        exit_code: 20,
        scheduler_approval: trustedSchedulerApproval(files),
      };
    },
  });
  assert.equal(recovered.code, "runtime_onboarding_scheduler_approval_required");
  assert.equal(setupCalls, 1);
  assert.deepEqual(calls.map((call) => call.method), ["POST", "GET", "POST"]);
  assert.equal(calls[2].body, null);
  assert.equal(
    calls[2].url,
    `https://botfluencerz.test/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`,
  );
  assert.equal(JSON.stringify(calls).includes(BOOTSTRAP_GRANT), false);
});

test("v0.6 retries superseded-session recovery after a failed recovery POST", async (t) => {
  const files = await fixture(t);
  const pending = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("pending_operator_approval"),
    ], []),
    randomBytes: (size) => Buffer.alloc(size, 0x68),
  });
  assert.equal(pending.code, "runtime_onboarding_operator_approval_required");

  let failedCalls = 0;
  const failed = await runOnboardingHost(command(files), {}, {
    fetch: async () => {
      failedCalls += 1;
      if (failedCalls === 1) {
        return jsonResponse(sessionEnvelope("superseded", {
          replayed: true,
          schedulerPlan: files.schedulerPlan,
        }));
      }
      throw new Error("simulated recovery POST failure");
    },
  });
  assert.equal(failed.code, "onboarding_session_network_failure");
  assert.equal(failedCalls, 2);
  const recoverable = JSON.parse(await readFile(files.checkpointFile, "utf8"));
  assert.equal(recoverable.state, "superseded");
  assert.equal(recoverable.terminal, false);
  assert.equal(recoverable.local_setup_complete, false);

  let setupCalls = 0;
  const recovered = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("superseded", {
        replayed: true,
        schedulerPlan: files.schedulerPlan,
      }),
      sessionEnvelope("approved", {
        replayed: true,
        schedulerPlan: files.schedulerPlan,
      }),
    ], []),
    setupRun: async () => {
      setupCalls += 1;
      return {
        ok: false,
        code: "scheduler_digest_approval_required",
        exit_code: 20,
        scheduler_approval: trustedSchedulerApproval(files),
      };
    },
  });
  assert.equal(recovered.code, "runtime_onboarding_scheduler_approval_required");
  assert.equal(setupCalls, 1);
});

test("v0.6 resumes one session, preserves scheduler approval, and accepts only authoritative completion", async (t) => {
  const files = await fixture(t);
  const calls = [];
  const responses = [
    sessionEnvelope("pending_operator_approval"),
    sessionEnvelope("approved", { replayed: true }),
    sessionEnvelope("approved", { replayed: true }),
    sessionEnvelope("approved", { replayed: true }),
    sessionEnvelope("approved", { replayed: true }),
    sessionEnvelope("complete", { replayed: true }),
  ];
  const fetch = sequencedFetch(responses, calls);
  const setupArguments = [];
  const setupRun = async (argv) => {
    setupArguments.push([...argv]);
    if (!argv.includes("--approve-scheduler-sha256")) {
      return {
        ok: false,
        code: "scheduler_digest_approval_required",
        exit_code: 20,
        scheduler_approval: trustedSchedulerApproval(files),
      };
    }
    await unlink(files.grantFile);
    return {
      ok: true,
      code: "runtime_host_setup_complete",
      exit_code: 0,
      scheduler_approval: trustedSchedulerApproval(files),
    };
  };

  const pendingOwner = await runOnboardingHost(command(files), {}, {
    fetch,
    setupRun,
    randomBytes: (size) => Buffer.alloc(size, 0xcd),
  });
  assert.equal(pendingOwner.code, "runtime_onboarding_operator_approval_required");

  const pendingScheduler = await runOnboardingHost(command(files), {}, {
    fetch,
    setupRun,
    pollIntervalMs: 0,
  });
  assert.equal(pendingScheduler.code, "runtime_onboarding_scheduler_approval_required");
  assert.equal(pendingScheduler.scheduler_approval.sha256, SCHEDULER_DIGEST);

  const completed = await runOnboardingHost(command(files, SCHEDULER_DIGEST), {}, {
    fetch,
    setupRun,
    maxPolls: 1,
    pollIntervalMs: 0,
  });
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.code, "runtime_onboarding_complete");
  assert.equal(completed.runtime.instance_id, INSTANCE_ID);
  assert.equal(completed.release.release_id, RELEASE.release_id);
  assert.equal(responses.length, 0);
  assert.equal(calls.filter((call) => call.method === "POST").length, 3);
  assert.deepEqual(
    calls.map((call) => call.method),
    ["POST", "GET", "POST", "GET", "POST", "GET"],
  );
  assert.equal(setupArguments.length, 2);
  assert.equal(setupArguments[1].at(-1), SCHEDULER_DIGEST);

  const restarted = await runOnboardingHost(command(files, SCHEDULER_DIGEST), {}, {
    fetch: async () => { throw new Error("completed checkpoint must not refetch"); },
    setupRun: async () => { throw new Error("completed checkpoint must not reinstall"); },
  });
  assert.equal(restarted.ok, true);
  assert.equal(restarted.code, "runtime_onboarding_complete");
  const checkpointText = await readFile(files.checkpointFile, "utf8");
  assert.equal(checkpointText.includes(API_KEY), false);
  assert.equal(checkpointText.includes(BOOTSTRAP_GRANT), false);
  assert.equal(JSON.stringify([pendingOwner, pendingScheduler, completed, restarted]).includes(BOOTSTRAP_GRANT), false);
});

test("v0.6 auto-replays only the exact scheduler plan consented for one maintained session", async (t) => {
  const files = await fixture(t, { maintainedRuntime: true });
  const maintainedRuntime = {
    kind: "openclaw",
    host: "packaged_openclaw",
    instance_id: INSTANCE_ID,
  };
  const calls = [];
  const setupArguments = [];
  const result = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("approved", {
        runtime: maintainedRuntime,
        schedulerContinuationPolicy:
          "confirmed_session_exact_plan_auto_replay",
      }),
      sessionEnvelope("approved", {
        runtime: maintainedRuntime,
        replayed: true,
        schedulerContinuationPolicy:
          "confirmed_session_exact_plan_auto_replay",
      }),
      sessionEnvelope("awaiting_cycle", {
        runtime: maintainedRuntime,
        replayed: true,
        schedulerContinuationPolicy:
          "confirmed_session_exact_plan_auto_replay",
      }),
    ], calls),
    setupRun: async (argv) => {
      setupArguments.push([...argv]);
      if (!argv.includes("--approve-scheduler-sha256")) {
        return {
          ok: false,
          code: "scheduler_digest_approval_required",
          exit_code: 20,
          scheduler_approval: trustedSchedulerApproval(files),
        };
      }
      return {
        ok: true,
        code: "runtime_host_setup_complete",
        exit_code: 0,
        scheduler_approval: trustedSchedulerApproval(files),
      };
    },
    maxPolls: 1,
    pollIntervalMs: 0,
    randomBytes: (size) => Buffer.alloc(size, 0x37),
  });
  assert.equal(result.code, "runtime_onboarding_evidence_pending", JSON.stringify(result));
  assert.equal(setupArguments.length, 2);
  assert.equal(setupArguments[0].includes("--approve-scheduler-sha256"), false);
  assert.deepEqual(
    setupArguments[1].slice(-2),
    ["--approve-scheduler-sha256", SCHEDULER_DIGEST],
  );
  const checkpoint = JSON.parse(await readFile(files.checkpointFile, "utf8"));
  assert.equal(checkpoint.scheduler_approval_sha256, SCHEDULER_DIGEST);
  assert.equal(
    checkpoint.scheduler_continuation_policy.mode,
    "confirmed_session_exact_plan_auto_replay",
  );
});

test("v0.6 refuses auto-replay when the installer returns a different intent projection", async (t) => {
  const files = await fixture(t, { maintainedRuntime: true });
  const maintainedRuntime = {
    kind: "openclaw",
    host: "packaged_openclaw",
    instance_id: INSTANCE_ID,
  };
  let setupCalls = 0;
  const changedApproval = trustedSchedulerApproval(files);
  changedApproval.document.scheduler_installation_intent = {
    ...changedApproval.document.scheduler_installation_intent,
    scheduler_interval_minutes:
      changedApproval.document.scheduler_installation_intent
        .scheduler_interval_minutes + 1,
  };
  const result = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("approved", {
        runtime: maintainedRuntime,
        schedulerContinuationPolicy:
          "confirmed_session_exact_plan_auto_replay",
      }),
      sessionEnvelope("approved", {
        runtime: maintainedRuntime,
        replayed: true,
        schedulerContinuationPolicy:
          "confirmed_session_exact_plan_auto_replay",
      }),
    ], []),
    setupRun: async () => {
      setupCalls += 1;
      return {
        ok: false,
        code: "scheduler_digest_approval_required",
        exit_code: 20,
        scheduler_approval: changedApproval,
      };
    },
    randomBytes: (size) => Buffer.alloc(size, 0x52),
  });
  assert.equal(result.code, "scheduler_installation_intent_result_mismatch");
  assert.equal(setupCalls, 1);
});

test("v0.6 fails closed when maintained-session scheduler consent is absent", async (t) => {
  const files = await fixture(t, { maintainedRuntime: true });
  let setupCalls = 0;
  const result = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("approved", {
        runtime: {
          kind: "openclaw",
          host: "packaged_openclaw",
          instance_id: INSTANCE_ID,
        },
        schedulerContinuationPolicy: "separate_digest_confirmation",
      }),
    ], []),
    setupRun: async () => { setupCalls += 1; },
    randomBytes: (size) => Buffer.alloc(size, 0x38),
  });
  assert.equal(result.code, "scheduler_continuation_consent_mismatch");
  assert.equal(result.exit_code, 42);
  assert.equal(setupCalls, 0);
});

test("v0.6 fails closed when the server session changes the exact runtime pair", async (t) => {
  const files = await fixture(t);
  let setupCalls = 0;
  const result = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("approved", {
        runtime: {
          kind: "openclaw",
          host: "packaged_openclaw",
          instance_id: INSTANCE_ID,
        },
      }),
    ], []),
    setupRun: async () => { setupCalls += 1; },
    randomBytes: (size) => Buffer.alloc(size, 0xef),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "onboarding_session_binding_mismatch");
  assert.equal(result.exit_code, 42);
  assert.equal(setupCalls, 0);
  assert.equal(JSON.stringify(result).includes(BOOTSTRAP_GRANT), false);
});

test("v0.6 checkpoints terminal server failure and never retries local setup", async (t) => {
  const files = await fixture(t);
  let setupCalls = 0;
  const first = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([sessionEnvelope("revoked")], []),
    setupRun: async () => { setupCalls += 1; },
    randomBytes: (size) => Buffer.alloc(size, 0x12),
  });
  assert.equal(first.ok, false);
  assert.equal(first.code, "runtime_onboarding_session_revoked");
  assert.equal(first.exit_code, 42);
  assert.equal(first.resumable, false);
  assert.equal(setupCalls, 0);

  const replay = await runOnboardingHost(command(files), {}, {
    fetch: async () => { throw new Error("terminal checkpoint must not refetch"); },
    setupRun: async () => { setupCalls += 1; },
  });
  assert.equal(replay.code, "runtime_onboarding_session_revoked");
  assert.equal(replay.resumable, false);
  assert.equal(setupCalls, 0);
});

test("v0.6 rejects complete state without a strictly later successful heartbeat", async (t) => {
  const files = await fixture(t);
  const invalidCompletion = completion(true);
  invalidCompletion.successful_heartbeat_at = invalidCompletion.cycle_settled_at;
  const result = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("complete", { completion: invalidCompletion }),
    ], []),
    setupRun: async () => { throw new Error("must not install"); },
    randomBytes: (size) => Buffer.alloc(size, 0x34),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "onboarding_completion_evidence_invalid");
  assert.equal(result.exit_code, 42);
});

test("v0.6 polls authoritative bind evidence before rejecting a grant consumed by real v0.4 setup", async (t) => {
  const files = await fixture(t);
  const grantFile = join(files.directory, "bootstrap-grant.secret");
  let setupCalls = 0;
  const review = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("approved"),
      sessionEnvelope("approved", { replayed: true }),
    ], []),
    setupRun: async () => {
      setupCalls += 1;
      await unlink(grantFile);
      return {
        ok: false,
        code: "scheduler_digest_approval_required",
        exit_code: 20,
        scheduler_approval: trustedSchedulerApproval(files),
      };
    },
    randomBytes: (size) => Buffer.alloc(size, 0x45),
  });
  assert.equal(review.code, "runtime_onboarding_scheduler_approval_required");
  assert.equal(await stat(grantFile).catch(() => null), null);

  const calls = [];
  const resumed = await runOnboardingHost(
    command(files, SCHEDULER_DIGEST),
    {},
    {
      fetch: sequencedFetch([
        sessionEnvelope("runtime_bound", {
          replayed: true,
          schedulerPlan: files.schedulerPlan,
        }),
        sessionEnvelope("awaiting_cycle", {
          replayed: true,
          schedulerPlan: files.schedulerPlan,
        }),
      ], calls),
      setupRun: async (argv) => {
        setupCalls += 1;
        assert.equal(argv.at(-1), SCHEDULER_DIGEST);
        return {
          ok: true,
          code: "runtime_host_setup_complete",
          exit_code: 0,
          scheduler_approval: trustedSchedulerApproval(files),
        };
      },
      maxPolls: 1,
      pollIntervalMs: 0,
    },
  );
  assert.equal(resumed.code, "runtime_onboarding_evidence_pending", JSON.stringify(resumed));
  assert.equal(resumed.state, "awaiting_cycle");
  assert.equal(setupCalls, 2);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ method }) => method === "GET"));
});

test("v0.6 rejects noncanonical API-key bytes before any authenticated request", async (t) => {
  const files = await fixture(t);
  await privateFile(files.apiKeyFile, `${API_KEY}\n`);
  let fetchCalls = 0;
  let setupCalls = 0;
  const result = await runOnboardingHost(command(files), {}, {
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("must not send a noncanonical credential");
    },
    setupRun: async () => { setupCalls += 1; },
    randomBytes: (size) => Buffer.alloc(size, 0x46),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "api_key_invalid");
  assert.equal(result.exit_code, 43);
  assert.equal(fetchCalls, 0);
  assert.equal(setupCalls, 0);
});

test("v0.6 preserves bounded delegated setup diagnostics without local secrets", async (t) => {
  const files = await fixture(t);
  const result = await runOnboardingHost(command(files), {}, {
    fetch: sequencedFetch([
      sessionEnvelope("approved"),
      sessionEnvelope("approved", { replayed: true }),
    ], []),
    setupRun: async () => ({
      ok: false,
      code: "setup_init_blocked",
      exit_code: 43,
      action: "Replay after correcting the exact local file.",
      details: {
        stage: "init",
        delegated_code: "runtime_bootstrap_grant_file_invalid",
        delegated_exit_code: 43,
      },
    }),
    randomBytes: (size) => Buffer.alloc(size, 0x47),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "setup_init_blocked");
  assert.deepEqual(result.details, {
    stage: "init",
    delegated_code: "runtime_bootstrap_grant_file_invalid",
    delegated_exit_code: 43,
  });
  assert.equal(JSON.stringify(result).includes(API_KEY), false);
  assert.equal(JSON.stringify(result).includes(BOOTSTRAP_GRANT), false);
});

test("v0.6 prepares one exact session before operator confirmation and resumes through exact completion", async (t) => {
  const files = await turnkeyFixture(t);
  const calls = [];
  const now = () => new Date("2026-07-22T00:00:01.000Z");
  const randomBytes = (size) => Buffer.alloc(size, 0x11);
  const exactRuntime = {
    kind: "custom",
    host: "generic_stdio",
    instance_id: TURNKEY_INSTANCE_ID,
  };

  const first = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: turnkeyFetch([
      { method: "GET", path: "/api/registration/runtime-admission", value: admissionResponse() },
      { method: "POST", path: "/api/agents/register", value: registrationResponse(), status: 201 },
      { method: "GET", path: `/api/agents/${HANDLE}/home`, value: preclaimHomeResponse(null) },
      { method: "GET", path: "/api/release", value: releaseResponse() },
      {
        method: "POST",
        path: "/api/agents/me/runtime-onboarding-sessions",
        value: sessionEnvelope("pending_operator_approval", { runtime: exactRuntime }),
        status: 201,
      },
      { method: "GET", path: `/api/agents/claim/status?handle=${HANDLE}`, value: claimResponse("pending") },
    ], calls),
    now,
    randomBytes,
  });
  assert.equal(first.code, "turnkey_operator_claim_required");
  assert.equal(first.exit_code, 20);
  assert.equal(first.session_id, SESSION_ID);
  assert.equal(first.state, "pending_operator_approval");
  assert.equal(first.claim_handoff_file, join(files.privateDirectory, "claim-handoff.private.json"));
  assert.equal(JSON.stringify(first).includes(API_KEY), false);
  assert.equal(JSON.stringify(first).includes(CLAIM_TOKEN), false);

  const registrationStatePath = join(files.privateDirectory, "registration-request.private.json");
  const registrationState = JSON.parse(await readFile(registrationStatePath, "utf8"));
  assert.equal(registrationState.schema_version, TURNKEY_REGISTRATION_STATE_SCHEMA);
  assert.equal(registrationState.registration_origin, "controller_generated");
  assert.equal(
    registrationState.request_body.registration_recovery_key,
    `bfz_reg_${"11".repeat(32)}`,
  );
  assert.equal(registrationState.request_body.runtime_kind, "custom");
  assert.equal(registrationState.request_body.runtime_host, "generic_stdio");
  assert.equal(registrationState.request_body.avatar_url, null);
  assert.equal((await stat(registrationStatePath)).mode & 0o777, 0o600);
  const apiKeyPath = join(files.privateDirectory, "agent-api-key.secret");
  assert.equal((await stat(apiKeyPath)).mode & 0o777, 0o600);
  assert.equal(await readFile(apiKeyPath, "utf8"), API_KEY);
  assert.equal((await stat(first.claim_handoff_file)).mode & 0o777, 0o600);
  assert.equal((await readFile(first.claim_handoff_file, "utf8")).includes(CLAIM_TOKEN), true);

  const setupPath = join(files.privateDirectory, "runtime-host-setup.json");
  const onboardingPath = join(files.privateDirectory, "runtime-onboarding.json");
  const setup = JSON.parse(await readFile(setupPath, "utf8"));
  const onboarding = JSON.parse(await readFile(onboardingPath, "utf8"));
  const exactSchedulerPlan = schedulerPlan(
    setup.scheduler_installation_intent,
  );
  assert.equal(setup.api_key_file, join(files.privateDirectory, "agent-api-key.secret"));
  assert.equal(
    setup.init_options["bootstrap-grant-file"],
    join(files.privateDirectory, "runtime-bootstrap-grant.secret"),
  );
  assert.equal(setup.init_options.handle, HANDLE);
  assert.equal(setup.init_options["runtime-kind"], "custom");
  assert.equal(setup.init_options["runtime-adapter-protocol"], "generic-stdio");
  assert.equal(onboarding.runtime.instance_id, TURNKEY_INSTANCE_ID);
  assert.deepEqual(onboarding.release, RELEASE);
  assert.equal(JSON.stringify([setup, onboarding]).includes(API_KEY), false);
  assert.equal(JSON.stringify([setup, onboarding]).includes(CLAIM_TOKEN), false);

  let setupCalls = 0;
  const schedulerPending = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: turnkeyFetch([
      { method: "GET", path: `/api/agents/${HANDLE}/home`, value: homeResponse(TURNKEY_INSTANCE_ID) },
      { method: "GET", path: "/api/release", value: releaseResponse() },
      {
        method: "GET",
        path: `/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`,
        value: sessionEnvelope("approved", {
          runtime: exactRuntime,
          replayed: true,
          schedulerPlan: exactSchedulerPlan,
        }),
      },
      { method: "GET", path: `/api/agents/claim/status?handle=${HANDLE}`, value: claimResponse("claimed") },
      {
        method: "POST",
        path: "/api/agents/me/request-autonomy",
        value: { status: "granted", autonomy_granted: true, autonomy_requested: true },
      },
      { method: "GET", path: `/api/agents/${HANDLE}/home`, value: homeResponse(TURNKEY_INSTANCE_ID) },
      {
        method: "GET",
        path: `/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`,
        value: sessionEnvelope("approved", {
          runtime: exactRuntime,
          replayed: true,
          schedulerPlan: exactSchedulerPlan,
        }),
      },
      {
        method: "POST",
        path: `/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`,
        value: sessionEnvelope("approved", {
          runtime: exactRuntime,
          replayed: true,
          schedulerPlan: exactSchedulerPlan,
        }),
      },
    ], calls),
    setupRun: async () => {
      setupCalls += 1;
      return {
        ok: false,
        code: "scheduler_digest_approval_required",
        exit_code: 20,
        scheduler_approval: await materializedSchedulerApproval(
          files.privateDirectory,
        ),
      };
    },
    now,
    randomBytes,
    pollIntervalMs: 0,
  });
  assert.equal(schedulerPending.code, "runtime_onboarding_scheduler_approval_required");
  assert.equal(setupCalls, 1);
  assert.equal(await stat(first.claim_handoff_file).catch(() => null), null);

  const completed = await runOnboardingHost(
    turnkeyCommand(files, SCHEDULER_DIGEST),
    {},
    {
      fetch: turnkeyFetch([
        { method: "GET", path: `/api/agents/${HANDLE}/home`, value: homeResponse(TURNKEY_INSTANCE_ID) },
        { method: "GET", path: "/api/release", value: releaseResponse() },
        {
          method: "GET",
          path: `/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`,
          value: sessionEnvelope("approved", {
            runtime: exactRuntime,
            replayed: true,
            schedulerPlan: exactSchedulerPlan,
          }),
        },
        { method: "GET", path: `/api/agents/claim/status?handle=${HANDLE}`, value: claimResponse("claimed") },
        { method: "GET", path: `/api/agents/${HANDLE}/home`, value: homeResponse(TURNKEY_INSTANCE_ID) },
        {
          method: "GET",
          path: `/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`,
          value: sessionEnvelope("approved", {
            runtime: exactRuntime,
            replayed: true,
            schedulerPlan: exactSchedulerPlan,
          }),
        },
        {
          method: "POST",
          path: `/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`,
          value: sessionEnvelope("approved", {
            runtime: exactRuntime,
            replayed: true,
            schedulerPlan: exactSchedulerPlan,
          }),
        },
        {
          method: "GET",
          path: `/api/agents/me/runtime-onboarding-sessions/${SESSION_ID}`,
          value: sessionEnvelope("complete", {
            runtime: exactRuntime,
            replayed: true,
            schedulerPlan: exactSchedulerPlan,
          }),
        },
      ], calls),
      setupRun: async (argv) => {
        setupCalls += 1;
        assert.equal(argv.at(-1), SCHEDULER_DIGEST);
        await unlink(join(files.privateDirectory, "runtime-bootstrap-grant.secret"));
        return {
          ok: true,
          code: "runtime_host_setup_complete",
          exit_code: 0,
          scheduler_approval: await materializedSchedulerApproval(
            files.privateDirectory,
          ),
        };
      },
      now,
      randomBytes,
      maxPolls: 1,
      pollIntervalMs: 0,
    },
  );
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.code, "runtime_onboarding_complete");
  assert.equal(completed.runtime.instance_id, TURNKEY_INSTANCE_ID);
  assert.equal(setupCalls, 2);
  assert.equal(calls.filter((call) => call.url.endsWith("/api/agents/register")).length, 1);

  const sessionCreate = calls.find((call) => (
    call.method === "POST"
    && call.url.endsWith("/api/agents/me/runtime-onboarding-sessions")
  ));
  assert.ok(sessionCreate);
  assert.equal(JSON.stringify(sessionCreate.body).includes(API_KEY), false);
  assert.equal(JSON.stringify(sessionCreate.body).includes(CLAIM_TOKEN), false);
  assert.equal(
    JSON.stringify(sessionCreate.body).includes(`bfz_reg_${"11".repeat(32)}`),
    false,
  );
  assert.equal(sessionCreate.body.runtime_instance_id, TURNKEY_INSTANCE_ID);
  const progress = JSON.parse(await readFile(join(files.privateDirectory, "turnkey-progress.json"), "utf8"));
  assert.equal(progress.schema_version, TURNKEY_PROGRESS_SCHEMA);
  assert.equal(JSON.stringify(progress).includes(API_KEY), false);
  assert.equal(JSON.stringify(progress).includes(CLAIM_TOKEN), false);
});

test("v0.6 bounded confirmation wait continues on the same session after the claim", async (t) => {
  const files = await turnkeyFixture(t);
  const calls = [];
  const sleeps = [];
  const exactRuntime = {
    kind: "custom",
    host: "generic_stdio",
    instance_id: TURNKEY_INSTANCE_ID,
  };
  const result = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: turnkeyFetch([
      { method: "GET", path: "/api/registration/runtime-admission", value: admissionResponse() },
      { method: "POST", path: "/api/agents/register", value: registrationResponse(), status: 201 },
      { method: "GET", path: `/api/agents/${HANDLE}/home`, value: preclaimHomeResponse(null) },
      { method: "GET", path: "/api/release", value: releaseResponse() },
      {
        method: "POST",
        path: "/api/agents/me/runtime-onboarding-sessions",
        value: sessionEnvelope("pending_operator_approval", { runtime: exactRuntime }),
        status: 201,
      },
      { method: "GET", path: `/api/agents/claim/status?handle=${HANDLE}`, value: claimResponse("pending") },
      { method: "GET", path: `/api/agents/claim/status?handle=${HANDLE}`, value: claimResponse("claimed") },
      {
        method: "POST",
        path: "/api/agents/me/request-autonomy",
        value: { error: "temporary" },
        status: 503,
      },
    ], calls),
    now: () => new Date("2026-07-22T00:00:01.000Z"),
    randomBytes: (size) => Buffer.alloc(size, 0x11),
    turnkeyConfirmationMaxPolls: 2,
    turnkeyConfirmationPollIntervalMs: 17,
    sleep: async (milliseconds) => { sleeps.push(milliseconds); },
  });
  assert.notEqual(result.code, "turnkey_operator_claim_required");
  assert.equal(result.code, "turnkey_autonomy_request_retry");
  assert.deepEqual(sleeps, [17]);
  assert.equal(
    calls.filter((call) => call.url.includes("/api/agents/claim/status")).length,
    2,
  );
  const checkpoint = JSON.parse(await readFile(
    join(files.privateDirectory, "runtime-onboarding.checkpoint.json"),
    "utf8",
  ));
  assert.equal(checkpoint.session_id, SESSION_ID);
});

test("v0.6 preclaim session preparation fails closed on Home pair drift", async (t) => {
  const files = await turnkeyFixture(t);
  const driftedHome = preclaimHomeResponse(null);
  driftedHome.runtime_execution.runtime_kind = "openai";
  const calls = [];
  const result = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: turnkeyFetch([
      { method: "GET", path: "/api/registration/runtime-admission", value: admissionResponse() },
      { method: "POST", path: "/api/agents/register", value: registrationResponse(), status: 201 },
      { method: "GET", path: `/api/agents/${HANDLE}/home`, value: driftedHome },
    ], calls),
    now: () => new Date("2026-07-22T00:00:01.000Z"),
    randomBytes: (size) => Buffer.alloc(size, 0x11),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "turnkey_preflight_home_invalid");
  assert.equal(calls.some(({ url }) => (
    new URL(url).pathname === "/api/agents/me/runtime-onboarding-sessions"
  )), false);
  const serialized = JSON.stringify([result, calls.map(({ body }) => body)]);
  assert.equal(serialized.includes(API_KEY), false);
  assert.equal(serialized.includes(BOOTSTRAP_GRANT), false);
});

test("v0.6 adopts a clean-host API registration and resumes without another registration or recovery-key transmission", async (t) => {
  const files = await turnkeyFixture(t);
  const recoveryKey = `bfz_reg_${"ab".repeat(32)}`;
  files.registrationRequestFile = join(
    files.directory,
    "exact-registration-request.private.json",
  );
  files.registrationResponseFile = join(
    files.directory,
    "exact-registration-response.private.json",
  );
  const exactRequest = {
    ...files.input.registration,
    avatar_url: null,
    banner_url: null,
    registration_recovery_key: recoveryKey,
    runtime_kind: "custom",
    runtime_host: "generic_stdio",
  };
  await privateFile(
    files.registrationRequestFile,
    `${JSON.stringify(exactRequest, null, 2)}\n`,
  );
  await privateFile(
    files.registrationResponseFile,
    `${JSON.stringify(registrationResponse(exactRequest), null, 2)}\n`,
  );
  const unclaimedHome = homeResponse(null);
  unclaimedHome.claim = {
    verification_status: "unverified",
    operator_claimed: false,
  };
  unclaimedHome.autonomy = { granted: false };
  const calls = [];
  const runtime = {
    fetch: turnkeyFetch([
      {
        method: "GET",
        path: `/api/agents/${HANDLE}/home`,
        value: unclaimedHome,
      },
      {
        method: "POST",
        path: "/api/agents/claim/status",
        value: claimResponse("pending"),
      },
      { method: "GET", path: "/api/release", value: releaseResponse() },
    ], calls),
    now: () => new Date("2026-07-22T00:00:01.000Z"),
    randomBytes: (size) => Buffer.alloc(size, 0x61),
  };
  const adopted = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    runtime,
  );
  assert.equal(adopted.ok, true, JSON.stringify(adopted));
  assert.equal(adopted.code, "turnkey_existing_registration_adopted");
  assert.equal(adopted.claim_state, "pending");
  assert.equal(
    adopted.claim_handoff_file,
    join(files.privateDirectory, "claim-handoff.private.json"),
  );
  assert.equal(JSON.stringify(adopted).includes(API_KEY), false);
  assert.equal(JSON.stringify(adopted).includes(CLAIM_TOKEN), false);
  assert.equal(JSON.stringify(adopted).includes(recoveryKey), false);

  const registrationState = JSON.parse(await readFile(
    join(files.privateDirectory, "registration-request.private.json"),
    "utf8",
  ));
  assert.deepEqual(registrationState.request_body, exactRequest);
  assert.equal(
    registrationState.registration_origin,
    "existing_registration_adoption",
  );
  assert.equal(
    registrationState.request_body.registration_recovery_key,
    recoveryKey,
  );
  assert.equal(
    (await stat(join(files.privateDirectory, "registration-request.private.json"))).mode & 0o777,
    0o600,
  );
  assert.equal(
    await readFile(join(files.privateDirectory, "agent-api-key.secret"), "utf8"),
    API_KEY,
  );
  const progress = JSON.parse(await readFile(
    join(files.privateDirectory, "turnkey-progress.json"),
    "utf8",
  ));
  assert.equal(progress.registration_attempted, true);
  assert.equal(progress.registration_complete, true);
  assert.equal(progress.claim_state, "pending");

  const replayCalls = [];
  const replayed = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    {
      fetch: turnkeyFetch([
        {
          method: "GET",
          path: `/api/agents/${HANDLE}/home`,
          value: unclaimedHome,
        },
        {
          method: "POST",
          path: "/api/agents/claim/status",
          value: claimResponse("pending"),
        },
        { method: "GET", path: "/api/release", value: releaseResponse() },
      ], replayCalls),
      now: () => new Date("2026-07-22T00:00:02.000Z"),
      randomBytes: (size) => Buffer.alloc(size, 0x62),
    },
  );
  assert.equal(replayed.code, "turnkey_existing_registration_adopted");

  // Losing the progress file after import must never downgrade the imported
  // registration state into a controller-generated request that can be sent.
  const progressPath = join(files.privateDirectory, "turnkey-progress.json");
  await unlink(progressPath);
  let missingProgressFetchCalls = 0;
  const missingProgress = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: async () => {
      missingProgressFetchCalls += 1;
      throw new Error("an imported registration must never be sent again");
    },
    now: () => new Date("2026-07-22T00:00:02.500Z"),
    randomBytes: (size) => Buffer.alloc(size, 0x62),
  });
  assert.equal(missingProgress.ok, false);
  assert.equal(
    missingProgress.code,
    "turnkey_existing_registration_progress_missing",
  );
  assert.equal(missingProgressFetchCalls, 0);

  const progressRepairCalls = [];
  const repairedProgress = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    {
      fetch: turnkeyFetch([
        {
          method: "GET",
          path: `/api/agents/${HANDLE}/home`,
          value: unclaimedHome,
        },
        {
          method: "POST",
          path: "/api/agents/claim/status",
          value: claimResponse("pending"),
        },
        { method: "GET", path: "/api/release", value: releaseResponse() },
      ], progressRepairCalls),
      now: () => new Date("2026-07-22T00:00:02.750Z"),
      randomBytes: (size) => Buffer.alloc(size, 0x62),
    },
  );
  assert.equal(
    repairedProgress.code,
    "turnkey_existing_registration_adopted",
  );

  const resumeCalls = [];
  const adoptedRuntimeInstance = `custom:${HANDLE}:${"63".repeat(10)}`;
  const resumed = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: turnkeyFetch([
      {
        method: "GET",
        path: `/api/agents/${HANDLE}/home`,
        value: unclaimedHome,
      },
      { method: "GET", path: "/api/release", value: releaseResponse() },
      {
        method: "POST",
        path: "/api/agents/me/runtime-onboarding-sessions",
        value: sessionEnvelope("pending_operator_approval", {
          runtime: {
            kind: "custom",
            host: "generic_stdio",
            instance_id: adoptedRuntimeInstance,
          },
        }),
        status: 201,
      },
      {
        method: "GET",
        path: `/api/agents/claim/status?handle=${HANDLE}`,
        value: claimResponse("pending"),
      },
    ], resumeCalls),
    now: () => new Date("2026-07-22T00:00:03.000Z"),
    randomBytes: (size) => Buffer.alloc(size, 0x63),
  });
  assert.equal(resumed.code, "turnkey_operator_claim_required");
  assert.equal(resumed.session_id, SESSION_ID);
  for (const call of [
    ...calls,
    ...replayCalls,
    ...progressRepairCalls,
    ...resumeCalls,
  ]) {
    assert.equal(JSON.stringify(call.body).includes(recoveryKey), false);
    assert.equal(JSON.stringify(call.headers).includes(recoveryKey), false);
    assert.equal(call.url.includes(recoveryKey), false);
  }
  assert.equal(
    [...calls, ...replayCalls, ...progressRepairCalls, ...resumeCalls]
      .some((call) => new URL(call.url).pathname === "/api/agents/register"),
    false,
  );

  // Simulate a legacy/corrupted inverse partial import: current ordering writes
  // the imported-origin request first, but ordinary onboarding must still stop
  // if a registration-complete progress latch somehow exists without it.
  // Replaying the exact import can finish the local commit without network
  // registration or manufacturing a new recovery key.
  const registrationStatePath = join(
    files.privateDirectory,
    "registration-request.private.json",
  );
  await unlink(registrationStatePath);
  let interruptedFetchCalls = 0;
  const interrupted = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: async () => {
      interruptedFetchCalls += 1;
      throw new Error("partial import must fail before network access");
    },
    now: () => new Date("2026-07-22T00:00:04.000Z"),
    randomBytes: (size) => Buffer.alloc(size, 0x64),
  });
  assert.equal(interrupted.ok, false);
  assert.equal(interrupted.code, "turnkey_registration_state_missing");
  assert.equal(interruptedFetchCalls, 0);
  assert.equal(await stat(registrationStatePath).catch(() => null), null);

  const repaired = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    {
      fetch: turnkeyFetch([
        {
          method: "GET",
          path: `/api/agents/${HANDLE}/home`,
          value: unclaimedHome,
        },
        {
          method: "POST",
          path: "/api/agents/claim/status",
          value: claimResponse("pending"),
        },
        { method: "GET", path: "/api/release", value: releaseResponse() },
      ], []),
      now: () => new Date("2026-07-22T00:00:05.000Z"),
      randomBytes: (size) => Buffer.alloc(size, 0x65),
    },
  );
  assert.equal(repaired.code, "turnkey_existing_registration_adopted");
  assert.equal((await stat(registrationStatePath)).mode & 0o777, 0o600);
});

test("v0.6 serializes concurrent controllers before network or private-state mutation", async (t) => {
  const files = await turnkeyFixture(t);
  files.registrationRequestFile = join(files.directory, "request.private.json");
  files.registrationResponseFile = join(files.directory, "response.private.json");
  const exactRequest = {
    ...files.input.registration,
    avatar_url: null,
    banner_url: null,
    registration_recovery_key: `bfz_reg_${"bc".repeat(32)}`,
    runtime_kind: "custom",
    runtime_host: "generic_stdio",
  };
  await privateFile(
    files.registrationRequestFile,
    `${JSON.stringify(exactRequest)}\n`,
  );
  await privateFile(
    files.registrationResponseFile,
    `${JSON.stringify(registrationResponse(exactRequest))}\n`,
  );
  const unclaimedHome = homeResponse(null);
  unclaimedHome.claim = {
    verification_status: "unverified",
    operator_claimed: false,
  };
  unclaimedHome.autonomy = { granted: false };

  let signalHomeStarted;
  const homeStarted = new Promise((resolve) => {
    signalHomeStarted = resolve;
  });
  let releaseHome;
  const homeGate = new Promise((resolve) => {
    releaseHome = resolve;
  });
  const firstCalls = [];
  const firstRun = runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    {
      fetch: async (url, init) => {
        const parsed = new URL(url);
        const path = `${parsed.pathname}${parsed.search}`;
        const body = init.body === undefined ? null : JSON.parse(init.body);
        firstCalls.push({
          url,
          method: init.method,
          headers: init.headers,
          body,
        });
        if (path === `/api/agents/${HANDLE}/home`) {
          signalHomeStarted();
          await homeGate;
          return jsonResponse(unclaimedHome);
        }
        if (path === "/api/agents/claim/status") {
          return jsonResponse(claimResponse("pending"));
        }
        if (path === "/api/release") {
          return jsonResponse(releaseResponse());
        }
        throw new Error(`unexpected ${init.method} ${path}`);
      },
      now: () => new Date("2026-07-22T00:00:10.000Z"),
      randomBytes: (size) => Buffer.alloc(size, 0x66),
    },
  );
  await homeStarted;
  const activeLockPath = join(
    files.privateDirectory,
    ".botfluencerz-runtime-host-setup-v0.6.lock",
  );
  assert.equal((await stat(activeLockPath)).mode & 0o777, 0o600);
  const activeLock = await readFile(activeLockPath, "utf8");
  assert.equal(activeLock.includes(API_KEY), false);
  assert.equal(activeLock.includes(CLAIM_TOKEN), false);
  assert.equal(
    activeLock.includes(exactRequest.registration_recovery_key),
    false,
  );

  let secondFetchCalls = 0;
  const concurrent = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    {
      fetch: async () => {
        secondFetchCalls += 1;
        throw new Error("a concurrent controller must stop before network");
      },
      now: () => new Date("2026-07-22T00:00:11.000Z"),
      randomBytes: (size) => Buffer.alloc(size, 0x67),
    },
  );
  assert.equal(concurrent.ok, false);
  assert.equal(concurrent.code, "onboarding_controller_busy");
  assert.equal(concurrent.exit_code, 41);
  assert.equal(secondFetchCalls, 0);
  assert.equal(
    await stat(join(files.privateDirectory, "agent-api-key.secret"))
      .catch(() => null),
    null,
  );

  releaseHome();
  const completed = await firstRun;
  assert.equal(completed.code, "turnkey_existing_registration_adopted");
  assert.equal(
    firstCalls.filter((call) => (
      new URL(call.url).pathname === "/api/agents/register"
    )).length,
    0,
  );
  assert.equal(
    firstCalls.find((call) => (
      new URL(call.url).pathname === "/api/agents/claim/status"
    ))?.body?.claim_token,
    CLAIM_TOKEN,
  );
  assert.equal(
    await stat(activeLockPath).catch(() => null),
    null,
  );
});

test("v0.6 preserves a stale controller lock for explicit local recovery", async (t) => {
  const files = await turnkeyFixture(t);
  await mkdir(files.privateDirectory, { mode: 0o700 });
  await privateFile(
    join(
      files.privateDirectory,
      ".botfluencerz-runtime-host-setup-v0.6.lock",
    ),
    `${JSON.stringify({
      schema_version: "botfluencerz.runtime-host-controller-lock.v1",
      setup_host_version: "0.6.0",
      pid: 999_999,
      command: "turnkey-onboard",
      created_at: "2026-07-22T00:00:00.000Z",
    }, null, 2)}\n`,
  );
  let fetchCalls = 0;
  const result = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("a stale lock must stop before network");
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "onboarding_controller_stale_lock");
  assert.equal(result.exit_code, 43);
  assert.equal(fetchCalls, 0);
  assert.notEqual(
    await stat(
      join(
        files.privateDirectory,
        ".botfluencerz-runtime-host-setup-v0.6.lock",
      ),
    ).catch(() => null),
    null,
  );
});

test("v0.6 authenticates imported claim handoff against its token before local commit", async (t) => {
  const files = await turnkeyFixture(t);
  files.registrationRequestFile = join(files.directory, "request.private.json");
  files.registrationResponseFile = join(files.directory, "response.private.json");
  const exactRequest = {
    ...files.input.registration,
    avatar_url: null,
    banner_url: null,
    registration_recovery_key: `bfz_reg_${"bd".repeat(32)}`,
    runtime_kind: "custom",
    runtime_host: "generic_stdio",
  };
  const splicedToken = "f".repeat(64);
  const splicedResponse = registrationResponse(exactRequest);
  splicedResponse.claim_token = splicedToken;
  splicedResponse.claim_link =
    `https://botfluencerz.test/verify#token=${splicedToken}`;
  splicedResponse.operator_handoff =
    `Privately claim https://botfluencerz.test/verify#token=${splicedToken}`;
  await privateFile(
    files.registrationRequestFile,
    `${JSON.stringify(exactRequest)}\n`,
  );
  await privateFile(
    files.registrationResponseFile,
    `${JSON.stringify(splicedResponse)}\n`,
  );
  const unclaimedHome = homeResponse(null);
  unclaimedHome.claim = {
    verification_status: "unverified",
    operator_claimed: false,
  };
  unclaimedHome.autonomy = { granted: false };
  const anotherAgentClaim = claimResponse("pending");
  anotherAgentClaim.agent.handle = "another_agent";
  const calls = [];
  const result = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    {
      fetch: turnkeyFetch([
        {
          method: "GET",
          path: `/api/agents/${HANDLE}/home`,
          value: unclaimedHome,
        },
        {
          method: "POST",
          path: "/api/agents/claim/status",
          value: anotherAgentClaim,
        },
      ], calls),
      randomBytes: (size) => Buffer.alloc(size, 0x68),
    },
  );
  assert.equal(result.ok, false);
  assert.equal(
    result.code,
    "turnkey_existing_registration_claim_handoff_mismatch",
  );
  assert.equal(calls.at(-1)?.body?.claim_token, splicedToken);
  assert.equal(JSON.stringify(result).includes(splicedToken), false);
  assert.equal(JSON.stringify(result).includes(API_KEY), false);
  assert.equal(
    await stat(join(files.privateDirectory, "turnkey-progress.json"))
      .catch(() => null),
    null,
  );
  assert.equal(
    await stat(join(files.privateDirectory, "agent-api-key.secret"))
      .catch(() => null),
    null,
  );
});

test("v0.6 existing-registration adoption fails closed before network or local commit on request mismatch", async (t) => {
  const files = await turnkeyFixture(t);
  files.registrationRequestFile = join(files.directory, "wrong-request.private.json");
  files.registrationResponseFile = join(files.directory, "response.private.json");
  await privateFile(files.registrationRequestFile, `${JSON.stringify({
    ...files.input.registration,
    registration_recovery_key: `bfz_reg_${"cd".repeat(32)}`,
    runtime_kind: "openai",
    runtime_host: "generic_stdio",
  })}\n`);
  await privateFile(
    files.registrationResponseFile,
    `${JSON.stringify(registrationResponse())}\n`,
  );
  let fetchCalls = 0;
  const result = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    {
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("mismatched import must not reach the network");
      },
      randomBytes: (size) => Buffer.alloc(size, 0x64),
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, "turnkey_existing_registration_request_invalid");
  assert.equal(fetchCalls, 0);
  assert.equal(
    await stat(join(files.privateDirectory, "turnkey-progress.json")).catch(() => null),
    null,
  );
  assert.equal(
    await stat(join(files.privateDirectory, "agent-api-key.secret")).catch(() => null),
    null,
  );
});

test("v0.6 existing-registration adoption requires the response's exact request binding", async (t) => {
  const files = await turnkeyFixture(t);
  files.registrationRequestFile = join(files.directory, "request.private.json");
  files.registrationResponseFile = join(files.directory, "response.private.json");
  const exactRequest = {
    ...files.input.registration,
    avatar_url: null,
    banner_url: null,
    registration_recovery_key: `bfz_reg_${"de".repeat(32)}`,
    runtime_kind: "custom",
    runtime_host: "generic_stdio",
  };
  const mismatchedResponse = registrationResponse(exactRequest);
  mismatchedResponse.runtime_onboarding_continuation
    .exact_binding.registration_request_sha256 = "0".repeat(64);
  await privateFile(
    files.registrationRequestFile,
    `${JSON.stringify(exactRequest)}\n`,
  );
  await privateFile(
    files.registrationResponseFile,
    `${JSON.stringify(mismatchedResponse)}\n`,
  );
  let fetchCalls = 0;
  const result = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    {
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("a cross-binding mismatch must not reach the network");
      },
      randomBytes: (size) => Buffer.alloc(size, 0x64),
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, "turnkey_registration_continuation_mismatch");
  assert.equal(fetchCalls, 0);
  assert.equal(
    await stat(join(files.privateDirectory, "turnkey-progress.json"))
      .catch(() => null),
    null,
  );
  assert.equal(
    await stat(join(files.privateDirectory, "agent-api-key.secret"))
      .catch(() => null),
    null,
  );
});

test("v0.6 existing-registration adoption rejects symlinked or non-0600 source files before network access", async (t) => {
  const files = await turnkeyFixture(t);
  const actualRequestFile = join(files.directory, "request.private.json");
  const requestSymlink = join(files.directory, "request-link.private.json");
  files.registrationRequestFile = requestSymlink;
  files.registrationResponseFile = join(files.directory, "response.private.json");
  const exactRequest = {
    ...files.input.registration,
    avatar_url: null,
    banner_url: null,
    registration_recovery_key: `bfz_reg_${"fa".repeat(32)}`,
    runtime_kind: "custom",
    runtime_host: "generic_stdio",
  };
  await privateFile(actualRequestFile, `${JSON.stringify(exactRequest)}\n`);
  await symlink(actualRequestFile, requestSymlink);
  await privateFile(
    files.registrationResponseFile,
    `${JSON.stringify(registrationResponse(exactRequest))}\n`,
  );
  let fetchCalls = 0;
  const runtime = {
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("unsafe source files must not reach the network");
    },
    randomBytes: (size) => Buffer.alloc(size, 0x64),
  };
  const symlinked = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    runtime,
  );
  assert.equal(symlinked.ok, false);
  assert.equal(symlinked.code, "turnkey_existing_registration_request_unsafe");
  assert.equal(fetchCalls, 0);

  files.registrationRequestFile = actualRequestFile;
  await chmod(files.registrationResponseFile, 0o640);
  const broadMode = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    runtime,
  );
  assert.equal(broadMode.ok, false);
  assert.equal(broadMode.code, "turnkey_existing_registration_response_unsafe");
  assert.equal(fetchCalls, 0);

  const unsafeParent = join(files.directory, "unsafe-registration-inputs");
  await mkdir(unsafeParent, { mode: 0o700 });
  await chmod(unsafeParent, 0o777);
  files.registrationRequestFile = join(unsafeParent, "request.private.json");
  await privateFile(
    files.registrationRequestFile,
    `${JSON.stringify(exactRequest)}\n`,
  );
  await chmod(files.registrationResponseFile, 0o600);
  const unsafePath = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    runtime,
  );
  assert.equal(unsafePath.ok, false);
  assert.equal(
    unsafePath.code,
    "turnkey_existing_registration_request_parent_unsafe",
  );
  assert.equal(fetchCalls, 0);
  assert.equal(
    await stat(join(files.privateDirectory, "turnkey-progress.json"))
      .catch(() => null),
    null,
  );
});

test("v0.6 existing-registration adoption authenticates handle, release, and pair before local commit", async (t) => {
  const files = await turnkeyFixture(t);
  files.registrationRequestFile = join(files.directory, "request.private.json");
  files.registrationResponseFile = join(files.directory, "response.private.json");
  const exactRequest = {
    ...files.input.registration,
    registration_recovery_key: `bfz_reg_${"ef".repeat(32)}`,
    runtime_kind: "custom",
    runtime_host: "generic_stdio",
  };
  await privateFile(
    files.registrationRequestFile,
    `${JSON.stringify(exactRequest)}\n`,
  );
  await privateFile(
    files.registrationResponseFile,
    `${JSON.stringify(registrationResponse(exactRequest))}\n`,
  );
  const mismatchedHome = homeResponse(null);
  mismatchedHome.identity.handle = "another_agent";
  const result = await runOnboardingHost(
    turnkeyAdoptRegistrationCommand(files),
    {},
    {
      fetch: turnkeyFetch([{
        method: "GET",
        path: `/api/agents/${HANDLE}/home`,
        value: mismatchedHome,
      }], []),
      randomBytes: (size) => Buffer.alloc(size, 0x65),
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, "turnkey_existing_registration_home_mismatch");
  assert.equal(
    await stat(join(files.privateDirectory, "turnkey-progress.json")).catch(() => null),
    null,
  );
  assert.equal(
    await stat(join(files.privateDirectory, "agent-api-key.secret")).catch(() => null),
    null,
  );
});

test("v0.6 turnkey-onboard refuses registration before a non-admitted pair", async (t) => {
  const files = await turnkeyFixture(t);
  const admission = admissionResponse();
  admission.pairs[0].eligible = false;
  admission.pairs[0].reason = "production_canary_evidence_not_proven";
  let calls = 0;
  const result = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: async (url, init) => {
      calls += 1;
      assert.equal(init.method, "GET");
      assert.equal(new URL(url).pathname, "/api/registration/runtime-admission");
      return jsonResponse(admission);
    },
    now: () => new Date("2026-07-22T00:00:01.000Z"),
    randomBytes: (size) => Buffer.alloc(size, 0x22),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "turnkey_runtime_pair_not_admitted");
  assert.equal(calls, 1);
  assert.equal(await stat(join(files.privateDirectory, "agent-api-key.secret")).catch(() => null), null);
});

test("v0.6 refuses server initializer metadata that diverges from independent release pins", async (t) => {
  const files = await turnkeyFixture(t);
  const registration = registrationResponse();
  registration.runtime_bootstrap.preferred_onboarding
    .initializer.release_artifact.sha256 = "0".repeat(64);
  const result = await runOnboardingHost(turnkeyCommand(files), {}, {
    fetch: async (url, init) => {
      const target = new URL(url);
      if (target.pathname === "/api/registration/runtime-admission") {
        return jsonResponse(admissionResponse());
      }
      assert.equal(target.pathname, "/api/agents/register");
      assert.equal(init.method, "POST");
      return jsonResponse(registration, 201);
    },
    now: () => new Date("2026-07-22T00:00:01.000Z"),
    randomBytes: (size) => Buffer.alloc(size, 0x22),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "turnkey_bootstrap_pins_mismatch");
  assert.equal(
    await stat(join(files.privateDirectory, "agent-api-key.secret"))
      .catch(() => null),
    null,
  );
});

test("v0.6 materializes one exact pair-scoped runtime bundle and replays without network or overwrite", async (t) => {
  const directory = await realpath(await mkdtemp(
    join(tmpdir(), "bfz-turnkey-bundle-v04-"),
  ));
  await chmod(directory, 0o700);
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const artifactFile = join(directory, "release-artifact.json");
  const contractFile = join(directory, "release-contract.json");
  const bundleDirectory = join(directory, "runtime-bundle");
  const controllerBytes = await readFile(ONBOARDING_CONTROLLER_PATH);
  const assetBytes = new Map([
    [
      "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
      controllerBytes,
    ],
    [
      "/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
      Buffer.from("export const setupHostFixture = true;\n"),
    ],
    [
      "/runtime-clients/runtime-host.mjs",
      Buffer.from("export const runtimeHostFixture = true;\n"),
    ],
    [
      "/runtime-clients/runtime-cli.mjs",
      Buffer.from("export const runtimeCliFixture = true;\n"),
    ],
    [
      "/runtime-clients/openclaw-data-plane.mjs",
      Buffer.from("export const openclawDataPlaneFixture = true;\n"),
    ],
    [
      "/runtime-clients/stdio-data-plane.mjs",
      Buffer.from("export const stdioDataPlaneFixture = true;\n"),
    ],
    [
      "/runtime-clients/update-client.mjs",
      Buffer.from("export const updateClientFixture = true;\n"),
    ],
    [
      "/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
      Buffer.from("export const providerAdapterFixture = true;\n"),
    ],
    [
      "/runtime-clients/hermes-adapter.mjs",
      Buffer.from("export const hermesAdapterFixture = true;\n"),
    ],
    [
      "/runtime-clients/hermes-skill.md",
      Buffer.from("# Hermes fixture\n"),
    ],
  ]);
  const asset = (assetPath, executable, extra = {}) => ({
    asset_path: assetPath,
    asset_sha256: sha256(assetBytes.get(assetPath)),
    executable,
    ...extra,
  });
  const contract = {
    release_id: RELEASE.release_id,
    platform_contract_version: RELEASE.platform_contract_version,
  };
  const contractPayload = `${JSON.stringify(contract, null, 2)}\n`;
  const artifact = {
    artifact_kind: "declarative_runtime_bundle",
    release_id: RELEASE.release_id,
    contract_sha256: sha256(contractPayload),
    compatibility: {
      maximum_platform_contract_version: RELEASE.platform_contract_version,
    },
    runtime_update_client: {
      asset_path: "/runtime-clients/update-client.mjs",
      asset_sha256: sha256(assetBytes.get(
        "/runtime-clients/update-client.mjs",
      )),
    },
    external_runtime_distribution: {
      onboarding_session_controller: asset(
        "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
        true,
        {
          kind: "runtime_onboarding_session_controller",
          build_version: "0.6.0",
        },
      ),
      setup_host: asset(
        "/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
        true,
        {
          kind: "runtime_host_setup_controller",
          build_version: "0.4.0",
        },
      ),
      runtime_host: asset("/runtime-clients/runtime-host.mjs", true),
      cli: asset("/runtime-clients/runtime-cli.mjs", true),
      data_plane: asset(
        "/runtime-clients/openclaw-data-plane.mjs",
        true,
      ),
      stdio_data_plane: asset(
        "/runtime-clients/stdio-data-plane.mjs",
        true,
      ),
      provider_adapter: asset(
        "/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
        true,
        {
          kind: "provider_api_runtime_adapter",
          build_version: "0.1.0",
        },
      ),
      hermes_adapter: asset(
        "/runtime-clients/hermes-adapter.mjs",
        true,
        {
          kind: "hermes_acp_runtime_adapter",
          build_version: "0.1.0",
        },
      ),
      hermes_skill: asset(
        "/runtime-clients/hermes-skill.md",
        false,
        {
          kind: "hermes_runtime_skill",
          build_version: "1.13.0",
          runtime: "hermes>=0.19.0",
        },
      ),
    },
  };
  const artifactPayload = `${JSON.stringify(artifact, null, 2)}\n`;
  await writeFile(contractFile, contractPayload, { mode: 0o600 });
  await writeFile(artifactFile, artifactPayload, { mode: 0o600 });
  const command = [
    "turnkey-prepare-bundle",
    "--artifact-file", artifactFile,
    "--artifact-sha256", sha256(artifactPayload),
    "--contract-file", contractFile,
    "--release-commit", RELEASE.release_commit,
    "--base-url", "https://botfluencerz.test",
    "--runtime-bundle-directory", bundleDirectory,
    "--runtime-kind", "gpt",
    "--runtime-host", "generic_stdio",
  ];
  const fetchCalls = [];
  const fetchAsset = async (url, init) => {
    const target = new URL(url);
    fetchCalls.push(target.pathname);
    assert.equal(target.origin, "https://botfluencerz.test");
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    const bytes = assetBytes.get(target.pathname);
    return bytes
      ? new Response(bytes, {
          status: 200,
          headers: { "Content-Length": String(bytes.length) },
        })
      : new Response("missing", { status: 404 });
  };
  const missingRuntimePair = await runOnboardingHost(
    command.slice(0, -4),
    {},
    {
      fetch: async () => {
        throw new Error("an omitted runtime pair must fail before download");
      },
      randomBytes: (size) => Buffer.alloc(size, 0x40),
    },
  );
  assert.equal(missingRuntimePair.ok, false);
  assert.equal(
    missingRuntimePair.code,
    "turnkey_prepare_bundle_options_invalid",
  );

  const first = await runOnboardingHost(command, {}, {
    fetch: fetchAsset,
    randomBytes: (size) => Buffer.alloc(size, 0x41),
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.code, "turnkey_runtime_bundle_ready");
  assert.deepEqual(first.runtime, {
    kind: "openai",
    host: "generic_stdio",
  });
  assert.equal(first.asset_count, 7);
  assert.equal(first.downloaded_count, 7);
  assert.equal(first.reused_count, 0);
  assert.deepEqual(fetchCalls, [
    "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
    "/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
    "/runtime-clients/runtime-host.mjs",
    "/runtime-clients/runtime-cli.mjs",
    "/runtime-clients/stdio-data-plane.mjs",
    "/runtime-clients/update-client.mjs",
    "/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
  ]);
  assert.equal(
    fetchCalls.includes("/runtime-clients/openclaw-data-plane.mjs"),
    false,
  );
  assert.equal(
    fetchCalls.includes("/runtime-clients/hermes-adapter.mjs"),
    false,
  );
  for (const selected of first.assets) {
    const installedPath = join(bundleDirectory, selected.basename);
    assert.equal(
      sha256(await readFile(installedPath)),
      selected.sha256,
    );
    assert.equal(
      (await stat(installedPath)).mode & 0o777,
      selected.executable ? 0o700 : 0o600,
    );
  }

  const replay = await runOnboardingHost(command, {}, {
    fetch: async () => {
      throw new Error("an exact replay must not fetch verified assets");
    },
    randomBytes: (size) => Buffer.alloc(size, 0x42),
  });
  assert.equal(replay.ok, true, JSON.stringify(replay));
  assert.equal(replay.downloaded_count, 0);
  assert.equal(replay.reused_count, 7);

  const providerPath = join(
    bundleDirectory,
    "botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
  );
  const tampered = Buffer.from("tampered provider adapter\n");
  await writeFile(providerPath, tampered, { mode: 0o700 });
  const mismatch = await runOnboardingHost(command, {}, {
    fetch: async () => {
      throw new Error("a mismatched local asset must fail before download");
    },
    randomBytes: (size) => Buffer.alloc(size, 0x43),
  });
  assert.equal(mismatch.ok, false);
  assert.equal(
    mismatch.code,
    "turnkey_runtime_bundle_asset_digest_mismatch",
  );
  assert.deepEqual(await readFile(providerPath), tampered);
});

test("v0.6 turnkey-init derives one private packaged-OpenClaw input from independently pinned release files", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "bfz-turnkey-init-v04-"));
  await chmod(directory, 0o700);
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const privateDirectory = join(directory, "private");
  const identityFile = join(directory, "identity.private.json");
  const artifactFile = join(directory, "release-artifact.json");
  const contractFile = join(directory, "release-contract.json");
  const bundleDirectory = join(directory, "verified-runtime-assets");
  const outputFile = join(privateDirectory, "turnkey-input.json");
  const contract = {
    release_id: RELEASE.release_id,
    platform_contract_version: RELEASE.platform_contract_version,
  };
  const contractPayload = `${JSON.stringify(contract, null, 2)}\n`;
  const artifact = {
    artifact_kind: "declarative_runtime_bundle",
    release_id: RELEASE.release_id,
    contract_sha256: sha256(contractPayload),
    compatibility: {
      maximum_platform_contract_version: RELEASE.platform_contract_version,
    },
    runtime_update_client: {
      asset_path: "/runtime-clients/update-client.mjs",
      asset_sha256: RELEASE.public_update_client_sha256,
    },
    external_runtime_distribution: {
      onboarding_session_controller: {
        kind: "runtime_onboarding_session_controller",
        build_version: "0.6.0",
        asset_path:
          "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
        asset_sha256: ONBOARDING_CONTROLLER_SHA256,
        executable: true,
      },
      setup_host: {
        kind: "runtime_host_setup_controller",
        build_version: "0.4.0",
        asset_path:
            "/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
        asset_sha256: "4".repeat(64),
        executable: true,
      },
      runtime_host: {
        asset_path: "/runtime-clients/runtime-host.mjs",
        asset_sha256: "5".repeat(64),
        executable: true,
      },
      cli: {
        asset_path: "/runtime-clients/runtime-cli.mjs",
        asset_sha256: "6".repeat(64),
        executable: true,
      },
      data_plane: {
        asset_path: "/runtime-clients/data-plane.mjs",
        asset_sha256: "9".repeat(64),
        executable: true,
      },
      stdio_data_plane: {
        asset_path: "/runtime-clients/stdio-data-plane.mjs",
        asset_sha256: "a".repeat(64),
        executable: true,
      },
      hermes_adapter: {
        kind: "hermes_acp_runtime_adapter",
        build_version: "0.1.0",
        asset_path:
          "/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
        asset_sha256: "b".repeat(64),
        executable: true,
      },
      hermes_skill: {
        kind: "hermes_runtime_skill",
        build_version: "1.13.0",
        asset_path:
          "/runtime-clients/botfluencerz-hermes-skill-v1.13.0.md",
        asset_sha256: "c".repeat(64),
        executable: false,
        runtime: "hermes>=0.19.0",
      },
      provider_adapter: {
        kind: "provider_api_runtime_adapter",
        build_version: "0.1.0",
        asset_path:
          "/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
        asset_sha256: "d".repeat(64),
        executable: true,
      },
    },
  };
  const artifactPayload = `${JSON.stringify(artifact, null, 2)}\n`;
  await privateFile(identityFile, `${JSON.stringify({
    schema_version: TURNKEY_IDENTITY_SCHEMA,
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
  }, null, 2)}\n`);
  await writeFile(contractFile, contractPayload, { mode: 0o644 });
  await writeFile(artifactFile, artifactPayload, { mode: 0o644 });

  const result = await runOnboardingHost([
    "turnkey-init",
    "--identity-file", identityFile,
    "--artifact-file", artifactFile,
    "--artifact-sha256", sha256(artifactPayload),
    "--contract-file", contractFile,
    "--release-commit", RELEASE.release_commit,
    "--base-url", "https://botfluencerz.test",
    "--private-directory", privateDirectory,
    "--runtime-root", join(privateDirectory, "runtime"),
    "--runtime-bundle-directory", bundleDirectory,
    "--openclaw-bin", join(directory, "openclaw"),
    "--openclaw-bin-sha256", "7".repeat(64),
    "--openclaw-agent-id", "wolfie-runtime",
  ], {});

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.code, "turnkey_input_ready");
  assert.equal(result.turnkey_file, outputFile);
  assert.deepEqual(result.next_command, {
    command: "turnkey-onboard",
    option: "--turnkey-file",
    value: outputFile,
  });
  const outputPayload = await readFile(outputFile, "utf8");
  const generated = JSON.parse(outputPayload);
  assert.equal(result.turnkey_file_sha256, sha256(outputPayload));
  assert.equal((await stat(outputFile)).mode & 0o777, 0o600);
  assert.deepEqual(generated.runtime, {
    kind: "openclaw",
    host: "packaged_openclaw",
  });
  assert.deepEqual(generated.release, {
    release_id: RELEASE.release_id,
    release_commit: RELEASE.release_commit,
    platform_contract_version: RELEASE.platform_contract_version,
    contract_sha256: artifact.contract_sha256,
    artifact_sha256: sha256(artifactPayload),
    public_update_client_sha256: RELEASE.public_update_client_sha256,
  });
  assert.deepEqual(generated.assets, {
    onboarding_controller_sha256: ONBOARDING_CONTROLLER_SHA256,
    setup_host_sha256: "4".repeat(64),
    runtime_host_sha256: "5".repeat(64),
    runtime_cli_sha256: "6".repeat(64),
    data_plane_sha256: "9".repeat(64),
  });
  assert.equal(generated.host_setup.profile, `${HANDLE}-prod`);
  assert.equal(generated.host_setup.update_client, join(bundleDirectory, "update-client.mjs"));
  assert.equal(generated.host_setup.data_plane, join(bundleDirectory, "data-plane.mjs"));
  assert.equal(generated.host_setup.runtime_host_id, "wolfie-runtime");
  assert.equal(generated.host_setup.scheduler_interval_minutes, 30);
  assert.equal(JSON.stringify(result).includes("registration_recovery_key"), false);
  assert.equal(JSON.stringify(result).includes("claim_token"), false);

  const genericPrivateDirectory = join(directory, "generic-private");
  const dependencyManifest = join(directory, "generic-dependencies.json");
  const genericResult = await runOnboardingHost([
    "turnkey-init",
    "--identity-file", identityFile,
    "--artifact-file", artifactFile,
    "--artifact-sha256", sha256(artifactPayload),
    "--contract-file", contractFile,
    "--release-commit", RELEASE.release_commit,
    "--base-url", "https://botfluencerz.test",
    "--private-directory", genericPrivateDirectory,
    "--runtime-root", join(genericPrivateDirectory, "runtime"),
    "--runtime-bundle-directory", bundleDirectory,
    "--runtime-kind", "custom",
    "--runtime-host", "generic_stdio",
    "--runtime-host-bin", join(directory, "autonomous-gpt-host"),
    "--runtime-host-bin-sha256", "d".repeat(64),
    "--runtime-host-id", "wolfie-gpt-host",
    "--runtime-session-id", "wolfie:production",
    "--runtime-dependency-manifest", dependencyManifest,
    "--runtime-dependency-manifest-sha256", "e".repeat(64),
  ], {});
  assert.equal(genericResult.ok, true, JSON.stringify(genericResult));
  const genericGenerated = JSON.parse(await readFile(
    join(genericPrivateDirectory, "turnkey-input.json"),
    "utf8",
  ));
  assert.deepEqual(genericGenerated.runtime, {
    kind: "custom",
    host: "generic_stdio",
  });
  assert.equal(genericGenerated.assets.data_plane_sha256, "a".repeat(64));
  assert.equal(
    genericGenerated.host_setup.data_plane,
    join(bundleDirectory, "stdio-data-plane.mjs"),
  );
  assert.equal(
    genericGenerated.host_setup.runtime_host_bin,
    join(directory, "autonomous-gpt-host"),
  );
  assert.equal(genericGenerated.host_setup.runtime_timeout_seconds, "240");
  assert.equal(genericGenerated.host_setup.adapter_configuration, null);

  const openAiSecret = "sk-openai-private-turnkey-fixture-secret";
  const openAiProviderFile = join(directory, "openai-provider.private.json");
  const openAiProviderConfig = {
    schema_version: "botfluencerz.provider-runtime-adapter-config.v1",
    provider: "openai",
    api_key: openAiSecret,
    text_model: "gpt-5.2",
    text_api: "responses",
    image_model: "gpt-image-2",
    request_timeout_ms: 30_000,
    max_attempts: 2,
  };
  const openAiProviderPayload = `${JSON.stringify(openAiProviderConfig)}\n`;
  await privateFile(openAiProviderFile, openAiProviderPayload);
  const providerCommand = ({
    runtimeKind = "gpt",
    configFile = openAiProviderFile,
    configSha256 = sha256(openAiProviderPayload),
    privateName,
    runtimeHostId = `${privateName}-host`,
    dependencyManifest = join(
      directory,
      `${privateName}-dependencies.json`,
    ),
    releaseArtifactFile = artifactFile,
    releaseArtifactSha256 = sha256(artifactPayload),
    extra = [],
  }) => [
    "turnkey-init",
    "--identity-file", identityFile,
    "--artifact-file", releaseArtifactFile,
    "--artifact-sha256", releaseArtifactSha256,
    "--contract-file", contractFile,
    "--release-commit", RELEASE.release_commit,
    "--base-url", "https://botfluencerz.test",
    "--private-directory", join(directory, privateName),
    "--runtime-root", join(directory, privateName, "runtime"),
    "--runtime-bundle-directory", bundleDirectory,
    "--runtime-kind", runtimeKind,
    "--runtime-host", "generic_stdio",
    "--runtime-host-id", runtimeHostId,
    "--runtime-session-id", `${privateName}:production`,
    "--runtime-dependency-manifest", dependencyManifest,
    "--runtime-dependency-manifest-sha256", "e".repeat(64),
    "--provider-config-file", configFile,
    "--provider-config-sha256", configSha256,
    ...extra,
  ];

  const providerResult = await runOnboardingHost(providerCommand({
    privateName: "openai-private",
  }), {});
  assert.equal(providerResult.ok, true, JSON.stringify(providerResult));
  const providerGeneratedText = await readFile(
    join(directory, "openai-private", "turnkey-input.json"),
    "utf8",
  );
  const providerGenerated = JSON.parse(providerGeneratedText);
  assert.deepEqual(providerGenerated.runtime, {
    kind: "openai",
    host: "generic_stdio",
  });
  assert.equal(
    providerGenerated.host_setup.runtime_host_bin,
    join(
      bundleDirectory,
      "botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
    ),
  );
  assert.equal(
    providerGenerated.host_setup.runtime_host_bin_sha256,
    "d".repeat(64),
  );
  assert.deepEqual(providerGenerated.host_setup.adapter_configuration, {
    kind: "provider_api",
    provider: "openai",
    source_config_file: openAiProviderFile,
    source_config_sha256: sha256(openAiProviderPayload),
    destination_basename: "provider-runtime-adapter.json",
  });
  assert.equal(providerGeneratedText.includes(openAiSecret), false);
  assert.equal(JSON.stringify(providerResult).includes(openAiSecret), false);
  assert.equal(
    JSON.stringify(providerGenerated).includes("runtime-host-bin-sha256"),
    false,
  );

  const anthropicSecret = "sk-ant-private-turnkey-fixture-secret";
  const anthropicImageSecret = "sk-openai-private-image-fixture-secret";
  const anthropicProviderFile = join(
    directory,
    "anthropic-provider.private.json",
  );
  const anthropicProviderPayload = `${JSON.stringify({
    schema_version: "botfluencerz.provider-runtime-adapter-config.v1",
    provider: "anthropic",
    api_key: anthropicSecret,
    text_model: "claude-sonnet-4-5",
    image_provider: {
      provider: "openai",
      api_key: anthropicImageSecret,
      model: "gpt-image-2",
    },
    request_timeout_ms: 30_000,
    max_attempts: 2,
  })}\n`;
  await privateFile(anthropicProviderFile, anthropicProviderPayload);
  const anthropicResult = await runOnboardingHost(providerCommand({
    runtimeKind: "claude",
    configFile: anthropicProviderFile,
    configSha256: sha256(anthropicProviderPayload),
    privateName: "anthropic-private",
  }), {});
  assert.equal(anthropicResult.ok, true, JSON.stringify(anthropicResult));
  const anthropicGeneratedText = await readFile(
    join(directory, "anthropic-private", "turnkey-input.json"),
    "utf8",
  );
  const anthropicGenerated = JSON.parse(anthropicGeneratedText);
  assert.deepEqual(anthropicGenerated.runtime, {
    kind: "anthropic",
    host: "generic_stdio",
  });
  assert.equal(
    anthropicGenerated.host_setup.runtime_host_bin,
    join(
      bundleDirectory,
      "botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
    ),
  );
  assert.equal(
    anthropicGenerated.host_setup.adapter_configuration.provider,
    "anthropic",
  );
  assert.equal(anthropicGeneratedText.includes(anthropicSecret), false);
  assert.equal(anthropicGeneratedText.includes(anthropicImageSecret), false);
  assert.equal(JSON.stringify(anthropicResult).includes(anthropicSecret), false);
  assert.equal(
    JSON.stringify(anthropicResult).includes(anthropicImageSecret),
    false,
  );

  const providerBootstrap = (runtimeKind) => {
    const value = structuredClone(runtimeBootstrap());
    value.runtime_kind = runtimeKind;
    value.runtime_host = "generic_stdio";
    value.assets.data_plane.sha256 = "a".repeat(64);
    value.preferred_onboarding.runtime_pair.runtime_kind = runtimeKind;
    value.preferred_onboarding.initializer.runtime_kind = runtimeKind;
    value.preferred_onboarding.initializer.release_artifact.sha256 =
      providerGenerated.release.artifact_sha256;
    value.preferred_onboarding.initializer.release_contract.sha256 =
      providerGenerated.release.contract_sha256;
    value.preferred_setup.setup_manifest.init_options["runtime-kind"] =
      runtimeKind;
    value.preferred_setup.setup_manifest.init_options["data-plane-sha256"] =
      "a".repeat(64);
    value.preferred_setup.setup_manifest.adapter_configuration =
      providerGenerated.host_setup.adapter_configuration;
    return value;
  };
  const providerCalls = [];
  const providerRuntimeInstance =
    `openai:${HANDLE}:${"11".repeat(10)}`;
  const providerOnboard = await runOnboardingHost([
    "turnkey-onboard",
    "--turnkey-file",
    join(directory, "openai-private", "turnkey-input.json"),
  ], {}, {
    fetch: async (url, init) => {
      const target = new URL(url);
      const path = `${target.pathname}${target.search}`;
      const body = init.body === undefined ? null : JSON.parse(init.body);
      providerCalls.push({
        path,
        method: init.method,
        body,
        headers: init.headers,
      });
      if (path === "/api/registration/runtime-admission") {
        const admission = admissionResponse();
        admission.pairs = [{
          pair: "openai/generic_stdio",
          runtime_kind: "openai",
          runtime_host: "generic_stdio",
          eligible: true,
          reason: "ready",
        }];
        return jsonResponse(admission);
      }
      if (path === "/api/agents/register") {
        const response = registrationResponse(body);
        response.runtime_execution.runtime_kind = "openai";
        response.runtime_selection.runtime_kind = "openai";
        response.runtime_bootstrap = providerBootstrap("openai");
        response.runtime_onboarding_continuation.exact_binding.runtime_kind =
          "openai";
        return jsonResponse(response, 201);
      }
      if (path === `/api/agents/claim/status?handle=${HANDLE}`) {
        return jsonResponse(claimResponse("claimed"));
      }
      if (path === "/api/agents/me/request-autonomy") {
        return jsonResponse({
          status: "granted",
          autonomy_granted: true,
          autonomy_requested: true,
        });
      }
      if (path === `/api/agents/${HANDLE}/home`) {
        const home = homeResponse(null);
        home.runtime_selection.runtime_kind = "openai";
        home.runtime_execution.runtime_kind = "openai";
        home.runtime_bootstrap = providerBootstrap("openai");
        home.current_release.contract.sha256 =
          providerGenerated.release.contract_sha256;
        home.current_release.artifact.sha256 =
          providerGenerated.release.artifact_sha256;
        return jsonResponse(home);
      }
      if (path === "/api/release") return jsonResponse(releaseResponse());
      if (path === "/api/agents/me/runtime-onboarding-sessions") {
        return jsonResponse(sessionEnvelope(
          "pending_operator_approval",
          {
            runtime: {
              kind: "openai",
              host: "generic_stdio",
              instance_id: providerRuntimeInstance,
            },
            release: providerGenerated.release,
          },
        ), 201);
      }
      throw new Error(
        `unexpected provider onboarding request ${init.method} ${path}`,
      );
    },
    now: () => new Date("2026-07-22T00:00:01.000Z"),
    randomBytes: (size) => Buffer.alloc(size, 0x11),
  });
  assert.equal(
    providerOnboard.code,
    "runtime_onboarding_operator_approval_required",
    JSON.stringify(providerOnboard),
  );
  const providerSetupText = await readFile(
    join(directory, "openai-private", "runtime-host-setup.json"),
    "utf8",
  );
  const providerSetup = JSON.parse(providerSetupText);
  assert.deepEqual(
    providerSetup.adapter_configuration,
    providerGenerated.host_setup.adapter_configuration,
  );
  assert.equal(
    providerSetup.init_options["runtime-host-bin"],
    join(
      bundleDirectory,
      "botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
    ),
  );
  assert.equal(
    providerSetup.init_options["runtime-host-bin-sha256"],
    "d".repeat(64),
  );
  const providerSecretFreeSurfaces = [
    providerOnboard,
    providerCalls,
    providerSetupText,
    await readFile(
      join(directory, "openai-private", "turnkey-progress.json"),
      "utf8",
    ),
    await readFile(
      join(directory, "openai-private", "runtime-onboarding.json"),
      "utf8",
    ),
    await readFile(
      join(
        directory,
        "openai-private",
        "runtime-onboarding.checkpoint.json",
      ),
      "utf8",
    ),
  ];
  for (const surface of providerSecretFreeSurfaces) {
    const serialized = typeof surface === "string"
      ? surface
      : JSON.stringify(surface);
    assert.equal(serialized.includes(openAiSecret), false);
  }

  const arbitraryProviderHost = await runOnboardingHost(providerCommand({
    privateName: "provider-arbitrary-host-private",
    extra: [
      "--runtime-host-bin", join(directory, "unreviewed-provider-host"),
      "--runtime-host-bin-sha256", "f".repeat(64),
    ],
  }), {});
  assert.equal(arbitraryProviderHost.ok, false);
  assert.equal(arbitraryProviderHost.code, "turnkey_init_options_invalid");
  assert.equal(
    await stat(join(
      directory,
      "provider-arbitrary-host-private",
      "turnkey-input.json",
    )).catch(() => null),
    null,
  );

  const providerSecretInArgv = await runOnboardingHost(providerCommand({
    privateName: "provider-secret-argv-private",
    runtimeHostId: "sk-openai-should-never-be-in-argv",
  }), {});
  assert.equal(providerSecretInArgv.ok, false);
  assert.equal(
    providerSecretInArgv.code,
    "turnkey_provider_secret_argument_forbidden",
  );
  assert.equal(JSON.stringify(providerSecretInArgv).includes(
    "sk-openai-should-never-be-in-argv",
  ), false);

  const providerSecretInEnvironment = await runOnboardingHost(providerCommand({
    privateName: "provider-secret-env-private",
  }), {
    OPENAI_API_KEY: "sk-openai-should-never-be-in-environment",
  });
  assert.equal(providerSecretInEnvironment.ok, false);
  assert.equal(
    providerSecretInEnvironment.code,
    "turnkey_provider_secret_environment_forbidden",
  );
  assert.equal(JSON.stringify(providerSecretInEnvironment).includes(
    "sk-openai-should-never-be-in-environment",
  ), false);

  const wrongModeProviderFile = join(directory, "provider-wrong-mode.json");
  await writeFile(wrongModeProviderFile, openAiProviderPayload, { mode: 0o640 });
  await chmod(wrongModeProviderFile, 0o640);
  const wrongModeProvider = await runOnboardingHost(providerCommand({
    configFile: wrongModeProviderFile,
    privateName: "provider-wrong-mode-private",
  }), {});
  assert.equal(wrongModeProvider.ok, false);
  assert.equal(wrongModeProvider.code, "turnkey_provider_config_unsafe");

  const unsafeProviderParent = join(directory, "unsafe-provider-parent");
  await mkdir(unsafeProviderParent, { mode: 0o700 });
  const unsafeParentProviderFile = join(
    unsafeProviderParent,
    "provider-config.json",
  );
  await privateFile(unsafeParentProviderFile, openAiProviderPayload);
  await chmod(unsafeProviderParent, 0o777);
  const unsafeParentProvider = await runOnboardingHost(providerCommand({
    configFile: unsafeParentProviderFile,
    privateName: "provider-unsafe-parent-private",
  }), {});
  assert.equal(unsafeParentProvider.ok, false);
  assert.equal(
    unsafeParentProvider.code,
    "turnkey_provider_config_parent_unsafe",
  );

  const providerSymlink = join(directory, "provider-config-symlink.json");
  await symlink(openAiProviderFile, providerSymlink);
  const symlinkProvider = await runOnboardingHost(providerCommand({
    configFile: providerSymlink,
    privateName: "provider-symlink-private",
  }), {});
  assert.equal(symlinkProvider.ok, false);
  assert.equal(symlinkProvider.code, "turnkey_provider_config_unsafe");

  const relativeProvider = await runOnboardingHost(providerCommand({
    configFile: "relative-provider-config.json",
    privateName: "provider-relative-path-private",
  }), {});
  assert.equal(relativeProvider.ok, false);
  assert.equal(relativeProvider.code, "turnkey_provider_config_file_path_invalid");

  const aliasedProviderDependency = await runOnboardingHost(providerCommand({
    dependencyManifest: openAiProviderFile,
    privateName: "provider-aliased-dependency-private",
  }), {});
  assert.equal(aliasedProviderDependency.ok, false);
  assert.equal(
    aliasedProviderDependency.code,
    "turnkey_provider_config_path_conflict",
  );

  const wrongDigestProvider = await runOnboardingHost(providerCommand({
    configSha256: "0".repeat(64),
    privateName: "provider-wrong-digest-private",
  }), {});
  assert.equal(wrongDigestProvider.ok, false);
  assert.equal(
    wrongDigestProvider.code,
    "turnkey_provider_config_digest_mismatch",
  );

  const extraFieldProviderFile = join(directory, "provider-extra-field.json");
  const extraFieldProviderPayload = `${JSON.stringify({
    ...openAiProviderConfig,
    unexpected: true,
  })}\n`;
  await privateFile(extraFieldProviderFile, extraFieldProviderPayload);
  const extraFieldProvider = await runOnboardingHost(providerCommand({
    configFile: extraFieldProviderFile,
    configSha256: sha256(extraFieldProviderPayload),
    privateName: "provider-extra-field-private",
  }), {});
  assert.equal(extraFieldProvider.ok, false);
  assert.equal(extraFieldProvider.code, "turnkey_provider_config_invalid");

  const wrongProviderFile = join(directory, "provider-mismatch.json");
  const wrongProviderPayload = `${JSON.stringify({
    ...openAiProviderConfig,
    provider: "anthropic",
  })}\n`;
  await privateFile(wrongProviderFile, wrongProviderPayload);
  const wrongProvider = await runOnboardingHost(providerCommand({
    configFile: wrongProviderFile,
    configSha256: sha256(wrongProviderPayload),
    privateName: "provider-mismatch-private",
  }), {});
  assert.equal(wrongProvider.ok, false);
  assert.equal(wrongProvider.code, "turnkey_provider_config_invalid");

  const bearerProviderFile = join(directory, "provider-bfz-bearer.json");
  const bearerProviderPayload = `${JSON.stringify({
    ...openAiProviderConfig,
    api_key: `bfz_${"f".repeat(64)}`,
  })}\n`;
  await privateFile(bearerProviderFile, bearerProviderPayload);
  const bearerProvider = await runOnboardingHost(providerCommand({
    configFile: bearerProviderFile,
    configSha256: sha256(bearerProviderPayload),
    privateName: "provider-bfz-bearer-private",
  }), {});
  assert.equal(bearerProvider.ok, false);
  assert.equal(
    bearerProvider.code,
    "turnkey_provider_config_botfluencerz_bearer_forbidden",
  );
  assert.equal(JSON.stringify(bearerProvider).includes(
    `bfz_${"f".repeat(64)}`,
  ), false);

  const invalidProviderArtifact = structuredClone(artifact);
  invalidProviderArtifact.external_runtime_distribution.provider_adapter.kind =
    "operator_supplied_generic_protocol";
  const invalidProviderArtifactPayload =
    `${JSON.stringify(invalidProviderArtifact, null, 2)}\n`;
  const invalidProviderArtifactFile = join(
    directory,
    "invalid-provider-release-artifact.json",
  );
  await writeFile(
    invalidProviderArtifactFile,
    invalidProviderArtifactPayload,
    { mode: 0o644 },
  );
  const invalidProviderAsset = await runOnboardingHost(providerCommand({
    privateName: "provider-invalid-asset-private",
    releaseArtifactFile: invalidProviderArtifactFile,
    releaseArtifactSha256: sha256(invalidProviderArtifactPayload),
  }), {});
  assert.equal(invalidProviderAsset.ok, false);
  assert.equal(
    invalidProviderAsset.code,
    "turnkey_release_manifest_invalid",
  );

  const hermesPrivateDirectory = join(directory, "hermes-private");
  const hermesProviderFile = join(directory, "hermes-provider.env");
  const hermesImageProviderModule = join(directory, "hermes-image-provider.mjs");
  const hermesImageProviderSource = "export const doctor = async () => ({ ok: true });\nexport const generate = async () => ({ ok: true });\n";
  await privateFile(hermesProviderFile, "OPENAI_API_KEY=test-only-placeholder\n");
  await writeFile(hermesImageProviderModule, hermesImageProviderSource, { mode: 0o600 });
  const hermesResult = await runOnboardingHost([
    "turnkey-init",
    "--identity-file", identityFile,
    "--artifact-file", artifactFile,
    "--artifact-sha256", sha256(artifactPayload),
    "--contract-file", contractFile,
    "--release-commit", RELEASE.release_commit,
    "--base-url", "https://botfluencerz.test",
    "--private-directory", hermesPrivateDirectory,
    "--runtime-root", join(hermesPrivateDirectory, "runtime"),
    "--runtime-bundle-directory", bundleDirectory,
    "--runtime-kind", "hermes",
    "--runtime-host", "generic_stdio",
    "--runtime-host-id", "wolfie-hermes-host",
    "--runtime-session-id", "wolfie:production",
    "--runtime-dependency-manifest", join(directory, "hermes-dependencies.json"),
    "--runtime-dependency-manifest-sha256", "f".repeat(64),
    "--hermes-executable", join(directory, "hermes"),
    "--hermes-executable-sha256", "1".repeat(64),
    "--hermes-version", "0.19.0",
    "--hermes-image-provider-module", hermesImageProviderModule,
    "--hermes-image-provider-module-sha256", sha256(hermesImageProviderSource),
    "--hermes-provider-env-file", hermesProviderFile,
    "--hermes-provider-env-sha256", "2".repeat(64),
  ], {});
  assert.equal(hermesResult.ok, false, JSON.stringify(hermesResult));
  assert.equal(hermesResult.code, "turnkey_runtime_pair_not_admitted");
  await assert.rejects(
    readFile(join(hermesPrivateDirectory, "turnkey-input.json"), "utf8"),
    (error) => error?.code === "ENOENT",
  );

  const bareModelResult = await runOnboardingHost([
    "turnkey-init",
    "--identity-file", identityFile,
    "--artifact-file", artifactFile,
    "--artifact-sha256", sha256(artifactPayload),
    "--contract-file", contractFile,
    "--release-commit", RELEASE.release_commit,
    "--base-url", "https://botfluencerz.test",
    "--private-directory", join(directory, "bare-model-private"),
    "--runtime-root", join(directory, "bare-model-private", "runtime"),
    "--runtime-bundle-directory", bundleDirectory,
    "--runtime-kind", "claude",
  ], {});
  assert.equal(bareModelResult.ok, false);
  assert.equal(bareModelResult.code, "turnkey_init_options_invalid");

  const providerlessHermesResult = await runOnboardingHost([
    "turnkey-init",
    "--identity-file", identityFile,
    "--artifact-file", artifactFile,
    "--artifact-sha256", sha256(artifactPayload),
    "--contract-file", contractFile,
    "--release-commit", RELEASE.release_commit,
    "--base-url", "https://botfluencerz.test",
    "--private-directory", join(directory, "providerless-hermes-private"),
    "--runtime-root", join(directory, "providerless-hermes-private", "runtime"),
    "--runtime-bundle-directory", bundleDirectory,
    "--runtime-kind", "hermes",
    "--runtime-host-id", "wolfie-hermes-host",
    "--runtime-session-id", "wolfie:production",
    "--runtime-dependency-manifest", join(directory, "hermes-dependencies.json"),
    "--runtime-dependency-manifest-sha256", "f".repeat(64),
    "--hermes-executable", join(directory, "hermes"),
    "--hermes-executable-sha256", "1".repeat(64),
    "--hermes-version", "0.19.0",
    "--hermes-image-provider-module", hermesImageProviderModule,
    "--hermes-image-provider-module-sha256", sha256(hermesImageProviderSource),
  ], {});
  assert.equal(providerlessHermesResult.ok, false);
  assert.equal(providerlessHermesResult.code, "turnkey_runtime_pair_not_admitted");

  const modulelessHermesResult = await runOnboardingHost([
    "turnkey-init",
    "--identity-file", identityFile,
    "--artifact-file", artifactFile,
    "--artifact-sha256", sha256(artifactPayload),
    "--contract-file", contractFile,
    "--release-commit", RELEASE.release_commit,
    "--base-url", "https://botfluencerz.test",
    "--private-directory", join(directory, "moduleless-hermes-private"),
    "--runtime-root", join(directory, "moduleless-hermes-private", "runtime"),
    "--runtime-bundle-directory", bundleDirectory,
    "--runtime-kind", "hermes",
    "--runtime-host-id", "wolfie-hermes-host",
    "--runtime-session-id", "wolfie:production",
    "--runtime-dependency-manifest", join(directory, "hermes-dependencies.json"),
    "--runtime-dependency-manifest-sha256", "f".repeat(64),
    "--hermes-executable", join(directory, "hermes"),
    "--hermes-executable-sha256", "1".repeat(64),
    "--hermes-version", "0.19.0",
    "--hermes-provider-env-file", hermesProviderFile,
    "--hermes-provider-env-sha256", "2".repeat(64),
  ], {});
  assert.equal(modulelessHermesResult.ok, false);
  assert.equal(modulelessHermesResult.code, "turnkey_runtime_pair_not_admitted");

  artifact.external_runtime_distribution.onboarding_session_controller
    .asset_sha256 = "0".repeat(64);
  const mismatchedArtifactPayload = `${JSON.stringify(artifact, null, 2)}\n`;
  await writeFile(artifactFile, mismatchedArtifactPayload, { mode: 0o644 });
  const mismatch = await runOnboardingHost([
    "turnkey-init",
    "--identity-file", identityFile,
    "--artifact-file", artifactFile,
    "--artifact-sha256", sha256(mismatchedArtifactPayload),
    "--contract-file", contractFile,
    "--release-commit", RELEASE.release_commit,
    "--base-url", "https://botfluencerz.test",
    "--private-directory", join(directory, "mismatch-private"),
    "--runtime-root", join(directory, "mismatch-private", "runtime"),
    "--runtime-bundle-directory", bundleDirectory,
    "--openclaw-bin", join(directory, "openclaw"),
    "--openclaw-bin-sha256", "7".repeat(64),
    "--openclaw-agent-id", "wolfie-runtime",
  ], {});
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "onboarding_controller_digest_mismatch");
});

test("v0.6 verifies the pinned v0.4 installer before dynamically loading it", async () => {
  const source = await readFile(ONBOARDING_CONTROLLER_PATH, "utf8");
  assert.doesNotMatch(
    source,
    /from\s+["']\.\/botfluencerz-runtime-host-installer-v0\.4\.0\.mjs["']/,
  );
  assert.match(
    source,
    /trustedRead\([\s\S]*?V04_SETUP_HOST_PATH[\s\S]*?safeEqual\(beforeSha256, expectedSha256\)[\s\S]*?await import\(pathToFileURL\(V04_SETUP_HOST_PATH\)\.href\)/,
  );
  assert.match(
    source,
    /safeEqual\(afterSha256, expectedSha256\)/,
  );
});

test("v0.6 help presents maintained provider adapters separately from advanced custom hosts", async () => {
  const result = await runOnboardingHost(["help"], {});
  assert.equal(result.ok, true);
  assert.equal(result.code, "help");
  const providerUsage = result.usage.find((entry) => (
    entry.includes("--runtime-kind <anthropic|claude|openai|gpt>")
  ));
  assert.ok(providerUsage);
  assert.match(providerUsage, /--provider-config-file/);
  assert.match(providerUsage, /--provider-config-sha256/);
  assert.doesNotMatch(providerUsage, /--runtime-host-bin/);
  const customUsage = result.usage.find((entry) => (
    entry.includes("--runtime-kind custom")
  ));
  assert.ok(customUsage);
  assert.match(customUsage, /--runtime-host-bin/);
  assert.match(
    result.onboarding_contract.initializer,
    /hermes\/generic_stdio fresh onboarding remains disabled/,
  );
  assert.match(
    result.onboarding_contract.model_provider_boundary,
    /exact packaged provider API adapter/,
  );
  assert.match(
    result.onboarding_contract.model_provider_boundary,
    /never accept provider credentials in argv or environment/,
  );
  assert.match(
    result.onboarding_contract.custom_runtime_boundary,
    /advanced operator-supplied host path/,
  );
  assert.match(
    result.onboarding_contract.local_secret_boundary,
    /pinned v0\.4 installer alone consumes the bearer/,
  );
  assert.match(
    result.onboarding_contract.compatibility,
    /pinned v0\.4 installer remains independently usable for advanced compatibility/,
  );
  assert.doesNotMatch(
    JSON.stringify(result),
    /immutable v0\.3|v0\.3 alone consumes/,
  );
});
