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
  writeFile,
} from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  HOST_VERSION,
  RUNTIME_COMMAND_IDENTITY_SCHEMA,
  SCHEDULER_INSTALLATION_INTENT_SCHEMA,
  SETUP_MANIFEST_SCHEMA,
  UPGRADE_MANIFEST_SCHEMA,
  run as runSetupHost,
} from "../public/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs";
import {
  HOST_PROFILE_SCHEMA,
  runtimeHostPaths,
} from "../public/runtime-clients/botfluencerz-runtime-host-v0.2.2.mjs";
import {
  run as runLegacyHost,
} from "../public/runtime-clients/botfluencerz-runtime-host-v0.2.0.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const setupHost = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
);
const controller = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-v0.2.2.mjs",
);
const compatibilityCli = resolve(
  here,
  "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.1.mjs",
);
const legacyController = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-v0.2.0.mjs",
);
const legacyCompatibilityCli = resolve(
  here,
  "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.1.0.mjs",
);
const legacyDataPlane = resolve(
  here,
  "../public/runtime-clients/botfluencerz-openclaw-data-plane-v0.1.0.mjs",
);
const legacyStdioDataPlane = resolve(
  here,
  "../public/runtime-clients/botfluencerz-stdio-data-plane-v0.1.0.mjs",
);
const currentStdioDataPlane = resolve(
  here,
  "../public/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs",
);
const legacyUpdateClient = resolve(
  here,
  "../public/runtime-clients/botfluencerz-declarative-update-client-v1.3.0.mjs",
);
const hermesAdapter = resolve(
  here,
  "../public/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
);
const hermesSkill = resolve(
  here,
  "../public/runtime-clients/botfluencerz-hermes-skill-v1.13.0.md",
);
const API_KEY = `bfz_${"a".repeat(64)}`;
const BOOTSTRAP_GRANT = `bfz_bootstrap_${"b".repeat(64)}`;
const RUNTIME_INSTANCE_ID = "custom:wolfie_openclaw:prod01";
const RELEASE = Object.freeze({
  release_id: "2026-07-29-scheduler-intent",
  release_commit: "d".repeat(40),
  platform_contract_version: 17,
  contract_sha256: "1".repeat(64),
  artifact_sha256: "2".repeat(64),
  public_update_client_sha256: null,
});

function digest(value) {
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

async function fileDigest(path) {
  return digest(await readFile(path));
}

function runtimeCommandIdentity(initOptions, setupHostSha256) {
  const runtime = {
    kind: initOptions["runtime-kind"],
    host: initOptions["runtime-adapter-protocol"] === "openclaw-cli"
      ? "packaged_openclaw"
      : "generic_stdio",
    instance_id: RUNTIME_INSTANCE_ID,
  };
  const binding = {
    schema_version: RUNTIME_COMMAND_IDENTITY_SCHEMA,
    invocation_semantics:
      "node_pinned_compatibility_cli_once_from_exact_runtime_profile_v1",
    profile_name: initOptions.profile,
    root: initOptions.root,
    runtime,
    pinned_assets: {
      setup_host_sha256: setupHostSha256,
      runtime_host_controller_sha256: initOptions["runtime-host-sha256"],
      runtime_cli_sha256: initOptions["runtime-cli-sha256"],
      runtime_host_executable: {
        path: initOptions["runtime-host-bin"],
        sha256: initOptions["runtime-host-bin-sha256"],
      },
      dependency_manifest: initOptions["runtime-dependency-manifest"] === undefined
        ? null
        : {
            path: initOptions["runtime-dependency-manifest"],
            sha256: initOptions["runtime-dependency-manifest-sha256"],
          },
      data_plane: {
        path: initOptions["data-plane"],
        sha256: initOptions["data-plane-sha256"],
      },
      update_client: {
        path: initOptions["update-client"],
        sha256: initOptions["update-client-sha256"],
      },
    },
  };
  return `botfluencerz.runtime-host-once.v1:sha256:${digest(canonicalJson(binding))}`;
}

async function privateFile(path, value, mode = 0o600) {
  await writeFile(path, value, { mode });
  await chmod(path, mode);
}

function optionValue(argv, key) {
  const index = argv.indexOf(`--${key}`);
  return index === -1 ? null : argv[index + 1];
}

async function fixture(t, overrides = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bfz-setup-root-")));
  const assets = await realpath(await mkdtemp(join(tmpdir(), "bfz-setup-assets-")));
  t.after(async () => rm(root, { recursive: true, force: true }));
  t.after(async () => rm(assets, { recursive: true, force: true }));

  const runtimeBin = overrides.hermes === true
    ? hermesAdapter
    : join(assets, "custom-runtime");
  const hermesExecutable = join(assets, "hermes");
  const providerFile = join(assets, "hermes-provider.env");
  const providerAdapterConfig = join(
    assets,
    "provider-runtime-adapter-source.json",
  );
  const imageProviderModule = join(assets, "hermes-image-provider.mjs");
  const dataPlane = join(assets, "stdio-data-plane.mjs");
  const updateClient = join(assets, "update-client.mjs");
  const dependencyManifest = join(assets, "dependencies.json");
  const apiKeyFile = overrides.apiKeyFile ?? join(assets, "api-key.secret");
  const bootstrapGrantFile = join(assets, "bootstrap-grant.secret");
  const setupFile = join(assets, "setup.json");

  if (overrides.hermes !== true) {
    await privateFile(runtimeBin, "#!/bin/sh\nexit 0\n", 0o700);
  } else {
    await privateFile(
      hermesExecutable,
      "#!/bin/sh\n# The setup host must never execute Hermes directly.\nexit 97\n",
      0o700,
    );
    await privateFile(providerFile, "OPENAI_API_KEY=operator-owned-provider-secret\n");
    await privateFile(
      imageProviderModule,
      "export const doctor = async () => ({ ok: true });\nexport const generate = async () => ({ ok: true });\n",
    );
  }
  if (overrides.provider === "openai") {
    await privateFile(providerAdapterConfig, `${JSON.stringify({
      schema_version: "botfluencerz.provider-runtime-adapter-config.v1",
      provider: "openai",
      api_key: "operator-owned-openai-secret",
      text_model: "gpt-5-mini",
      text_api: "responses",
      image_model: "gpt-image-2",
      request_timeout_ms: 30_000,
      max_attempts: 2,
    })}\n`);
  } else if (overrides.provider === "anthropic") {
    await privateFile(providerAdapterConfig, `${JSON.stringify({
      schema_version: "botfluencerz.provider-runtime-adapter-config.v1",
      provider: "anthropic",
      api_key: "operator-owned-anthropic-secret",
      text_model: "claude-sonnet-4-6",
      image_provider: {
        provider: "openai",
        api_key: "operator-owned-openai-image-secret",
        model: "gpt-image-2",
      },
      request_timeout_ms: 30_000,
      max_attempts: 2,
    })}\n`);
  }
  await privateFile(dataPlane, "export const adapter = true;\n");
  await privateFile(updateClient, "export const updater = true;\n");
  if (overrides.writeApiKey !== false) await privateFile(apiKeyFile, API_KEY);
  await privateFile(bootstrapGrantFile, BOOTSTRAP_GRANT);
  await privateFile(
    dependencyManifest,
    `${JSON.stringify({
      schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
      executable_sha256: await fileDigest(runtimeBin),
      entries: overrides.hermes === true
        ? [
            {
              path: hermesExecutable,
              kind: "file",
              sha256: await fileDigest(hermesExecutable),
              executable: true,
            },
            {
              path: imageProviderModule,
              kind: "file",
              sha256: await fileDigest(imageProviderModule),
              executable: false,
            },
          ]
        : [],
    })}\n`,
  );

  const initOptions = {
    profile: "wolfie-prod",
    root,
    handle: "wolfie_openclaw",
    "bootstrap-grant-file": bootstrapGrantFile,
    "runtime-host-sha256": await fileDigest(controller),
    "runtime-cli-sha256": await fileDigest(compatibilityCli),
    "runtime-kind": overrides.hermes === true
      ? "hermes"
      : overrides.provider ?? "custom",
    "runtime-adapter-protocol": "generic-stdio",
    "runtime-host-bin": runtimeBin,
    "runtime-host-bin-sha256": await fileDigest(runtimeBin),
    "runtime-host-id": "wolfie-runtime",
    "runtime-session-id": "wolfie:production",
    "runtime-dependency-manifest": dependencyManifest,
    "runtime-dependency-manifest-sha256": await fileDigest(dependencyManifest),
    "data-plane": dataPlane,
    "data-plane-sha256": await fileDigest(dataPlane),
    "update-client": updateClient,
    "update-client-sha256": await fileDigest(updateClient),
  };
  const setupHostSha256 = overrides.setupHostSha256 ?? await fileDigest(setupHost);
  const runtime = {
    kind: initOptions["runtime-kind"],
    host: initOptions["runtime-adapter-protocol"] === "openclaw-cli"
      ? "packaged_openclaw"
      : "generic_stdio",
    instance_id: RUNTIME_INSTANCE_ID,
  };
  const release = {
    ...RELEASE,
    public_update_client_sha256: initOptions["update-client-sha256"],
  };
  const reviewedHostSummary = {
    schema_version: "botfluencerz.runtime-host-reviewed-summary.v1",
    handle: initOptions.handle,
    runtime,
    release,
    profile_name: initOptions.profile,
    runtime_adapter_protocol: initOptions["runtime-adapter-protocol"],
    runtime_host_id: initOptions["runtime-host-id"],
    runtime_session_id: initOptions["runtime-session-id"] ?? null,
    setup_host_sha256: setupHostSha256,
    runtime_host_controller_sha256: initOptions["runtime-host-sha256"],
    runtime_cli_sha256: initOptions["runtime-cli-sha256"],
    runtime_host_executable_sha256: initOptions["runtime-host-bin-sha256"],
    data_plane_sha256: initOptions["data-plane-sha256"],
    update_client_sha256: initOptions["update-client-sha256"],
    dependency_manifest_sha256:
      initOptions["runtime-dependency-manifest-sha256"] ?? null,
  };
  const schedulerInstallationIntent = {
    schema_version: SCHEDULER_INSTALLATION_INTENT_SCHEMA,
    scheduler_mechanism: "systemd_user",
    scheduler_interval_minutes: Number(
      initOptions["scheduler-interval-minutes"] ?? 30,
    ),
    runtime_command_identity: runtimeCommandIdentity(
      initOptions,
      setupHostSha256,
    ),
    profile_name: initOptions.profile,
    root: initOptions.root,
    runtime,
    release,
    reviewed_host_summary: reviewedHostSummary,
  };
  const setupManifest = {
    schema_version: SETUP_MANIFEST_SCHEMA,
    setup_host_sha256: setupHostSha256,
    api_key_file: apiKeyFile,
    init_options: initOptions,
    adapter_configuration: overrides.hermes === true
      ? {
          kind: "hermes_acp",
          hermes_executable: hermesExecutable,
          hermes_executable_sha256: await fileDigest(hermesExecutable),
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
        }
      : overrides.provider === "openai" || overrides.provider === "anthropic"
        ? {
            kind: "provider_api",
            provider: overrides.provider,
            source_config_file: providerAdapterConfig,
            source_config_sha256: await fileDigest(providerAdapterConfig),
            destination_basename: "provider-runtime-adapter.json",
          }
        : null,
    scheduler_installation_intent: schedulerInstallationIntent,
  };
  await privateFile(setupFile, `${JSON.stringify(setupManifest, null, 2)}\n`);
  return {
    root,
    assets,
    setupFile,
    apiKeyFile,
    bootstrapGrantFile,
    providerFile,
    providerAdapterConfig,
    imageProviderModule,
    dependencyManifest,
  };
}

async function upgradeFixture(t, { runtimeKind = "openclaw" } = {}) {
  const generic = runtimeKind !== "openclaw";
  const root = await realpath(await mkdtemp(join(tmpdir(), "bfz-upgrade-root-")));
  const assets = await realpath(await mkdtemp(join(tmpdir(), "bfz-upgrade-assets-")));
  t.after(async () => rm(root, { recursive: true, force: true }));
  t.after(async () => rm(assets, { recursive: true, force: true }));
  const runtimeBin = join(assets, "openclaw");
  const dataPlane = generic
    ? currentStdioDataPlane
    : join(assets, "data-plane-v0.2.mjs");
  const updateClient = join(assets, "update-client-v1.4.mjs");
  const upgradeFile = join(assets, "upgrade.json");
  await privateFile(runtimeBin, "#!/bin/sh\nexit 0\n", 0o700);
  if (!generic) await privateFile(dataPlane, "export const version = '0.2.0';\n");
  await privateFile(updateClient, "export const version = '1.4.0';\n");
  const paths = runtimeHostPaths(root, "wolfie-prod");
  await mkdir(paths.directory, { recursive: true, mode: 0o700 });
  await mkdir(paths.adapterState, { recursive: true, mode: 0o700 });
  const dependencyManifestSource = join(assets, "runtime-dependencies.json");
  if (generic) {
    await privateFile(dependencyManifestSource, `${JSON.stringify({
      schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
      executable_sha256: await fileDigest(runtimeBin),
      entries: [],
    })}\n`);
  }
  let sourceProfile = {
    schema_version: HOST_PROFILE_SCHEMA,
    host_version: "0.2.0",
    profile_name: "wolfie-prod",
    host_controller: {
      path: legacyController,
      sha256: await fileDigest(legacyController),
    },
    compatibility_engine: {
      path: legacyCompatibilityCli,
      sha256: await fileDigest(legacyCompatibilityCli),
    },
    compatibility_root: paths.compatRoot,
    adapter: {
      runtime_kind: runtimeKind,
      runtime_host: generic ? "generic_stdio" : "packaged_openclaw",
      protocol: generic ? "generic-stdio" : "openclaw-cli",
      executable_path: runtimeBin,
      executable_sha256: await fileDigest(runtimeBin),
      agent_identity: "wolfie-runtime",
      session_identity: "wolfie:production",
      state_directory: paths.adapterState,
      timeout_seconds: 180,
      argv: [],
      config_paths: [],
      data_plane: {
        path: generic ? legacyStdioDataPlane : legacyDataPlane,
        sha256: await fileDigest(generic ? legacyStdioDataPlane : legacyDataPlane),
      },
      dependency_manifest: generic
        ? {
            schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
            path: paths.dependencyManifest,
            sha256: await fileDigest(dependencyManifestSource),
          }
        : null,
    },
    compatibility_bridge: null,
  };
  if (generic) {
    const initialized = await runLegacyHost([
      "init",
      "--profile", "wolfie-prod",
      "--root", root,
      "--handle", "wolfie_openclaw",
      "--runtime-host-sha256", await fileDigest(legacyController),
      "--runtime-cli-sha256", await fileDigest(legacyCompatibilityCli),
      "--runtime-kind", runtimeKind,
      "--runtime-adapter-protocol", "generic-stdio",
      "--runtime-host-bin", runtimeBin,
      "--runtime-host-bin-sha256", await fileDigest(runtimeBin),
      "--runtime-host-id", "wolfie-runtime",
      "--runtime-session-id", "wolfie:production",
      "--runtime-timeout-seconds", "180",
      "--runtime-dependency-manifest", dependencyManifestSource,
      "--runtime-dependency-manifest-sha256", await fileDigest(dependencyManifestSource),
      "--data-plane", legacyStdioDataPlane,
      "--data-plane-sha256", await fileDigest(legacyStdioDataPlane),
    ], {}, {
      compatRun: async () => ({ ok: true, code: "profile_initialized", exit_code: 0 }),
    });
    assert.equal(initialized.ok, true, JSON.stringify(initialized));
    sourceProfile = JSON.parse(await readFile(paths.profile, "utf8"));
  } else {
    await privateFile(paths.profile, `${JSON.stringify(sourceProfile, null, 2)}\n`);
  }
  const dependencyManifest = generic ? paths.dependencyManifest : null;
  const upgradeOptions = {
    profile: "wolfie-prod",
    root,
    handle: "wolfie_openclaw",
    "previous-runtime-host": legacyController,
    "previous-runtime-host-sha256": await fileDigest(legacyController),
    "previous-runtime-cli": legacyCompatibilityCli,
    "previous-runtime-cli-sha256": await fileDigest(legacyCompatibilityCli),
    "previous-data-plane": generic ? legacyStdioDataPlane : legacyDataPlane,
    "previous-data-plane-sha256": await fileDigest(generic ? legacyStdioDataPlane : legacyDataPlane),
    "previous-update-client": legacyUpdateClient,
    "previous-update-client-sha256": await fileDigest(legacyUpdateClient),
    "runtime-host-sha256": await fileDigest(controller),
    "runtime-cli-sha256": await fileDigest(compatibilityCli),
    "runtime-kind": runtimeKind,
    "runtime-adapter-protocol": generic ? "generic-stdio" : "openclaw-cli",
    "runtime-host-bin": runtimeBin,
    "runtime-host-bin-sha256": await fileDigest(runtimeBin),
    "runtime-host-id": "wolfie-runtime",
    "runtime-session-id": "wolfie:production",
    "runtime-timeout-seconds": "180",
    "data-plane": dataPlane,
    "data-plane-sha256": await fileDigest(dataPlane),
    "update-client": updateClient,
    "update-client-sha256": await fileDigest(updateClient),
    "skill-version": "1.13.0",
    ...(generic
      ? {
          "runtime-dependency-manifest": dependencyManifest,
          "runtime-dependency-manifest-sha256": await fileDigest(dependencyManifest),
        }
      : {}),
  };
  await privateFile(upgradeFile, `${JSON.stringify({
    schema_version: UPGRADE_MANIFEST_SCHEMA,
    setup_host_sha256: await fileDigest(setupHost),
    upgrade_options: upgradeOptions,
  }, null, 2)}\n`);
  return {
    root,
    assets,
    paths,
    sourceProfile,
    sourceBridgeBytes: generic ? await readFile(paths.bridge) : null,
    upgradeOptions,
    upgradeFile,
  };
}

function schedulerPlan(files, installed, overrides = {}) {
  const schedulerHome = join(files.assets, "scheduler-home");
  const serviceContent = overrides.serviceContent
    ?? "[Service]\nExecStart=/fixture/node /fixture/runtime.mjs once\n";
  const timerContent = overrides.timerContent
    ?? "[Timer]\nOnUnitActiveSec=30m\n";
  return {
    platform: "linux",
    kind: "systemd_user_timer",
    profile_name: "wolfie-prod",
    interval_minutes: 30,
    identity: "botfluencerz-wolfie-prod.timer",
    descriptors: [
      {
        kind: "systemd_service",
        path: join(schedulerHome, "botfluencerz-wolfie-prod.service"),
        mode: "0600",
        content_sha256: digest(serviceContent),
        content_bytes: Buffer.byteLength(serviceContent, "utf8"),
        state: installed ? "exact" : "missing",
      },
      {
        kind: "systemd_timer",
        path: join(schedulerHome, "botfluencerz-wolfie-prod.timer"),
        mode: "0600",
        content_sha256: digest(timerContent),
        content_bytes: Buffer.byteLength(timerContent, "utf8"),
        state: installed ? "exact" : "missing",
      },
    ],
    node_executable: {
      path: overrides.nodePath ?? process.execPath,
      sha256: overrides.nodeSha256 ?? digest("fixture-node-executable"),
    },
    logs: {
      directory: join(files.root, "logs"),
      stdout: join(files.root, "logs", "stdout.log"),
      stderr: join(files.root, "logs", "stderr.log"),
      mode: "0600",
    },
    activation: {
      commands: [
        { executable: "/usr/bin/systemctl", args: ["--user", "daemon-reload"] },
        {
          executable: "/usr/bin/systemctl",
          args: ["--user", "enable", "--now", "botfluencerz-wolfie-prod.timer"],
        },
      ],
      unload_or_force: false,
    },
  };
}

function setupCompatibility(files, state = {}) {
  const calls = [];
  let installed = false;
  let failFinalDoctorOnce = state.failFinalDoctorOnce === true;
  const compatRun = async (argv, env) => {
    calls.push({
      argv: [...argv],
      enumerableEnvironment: Object.fromEntries(
        Object.entries(env).filter(([name]) => (
          name !== "BOTFLUENCERZ_SETUP_FILE_API_KEY"
        )),
      ),
      apiKeyChannelIsOwnProperty: Object.hasOwn(env, "BOTFLUENCERZ_SETUP_FILE_API_KEY"),
      apiKeyChannelIsEnumerable: Object.keys(env).includes(
        "BOTFLUENCERZ_SETUP_FILE_API_KEY",
      ),
      apiKeyChannelAvailable: env.BOTFLUENCERZ_SETUP_FILE_API_KEY === API_KEY,
    });
    const command = argv[0];
    if (command === "init") {
      assert.equal(env.BOTFLUENCERZ_SETUP_FILE_API_KEY, API_KEY);
      return { ok: true, code: "profile_initialized", exit_code: 0 };
    }
    if (command === "install-scheduler" && argv.includes("--dry-run")) {
      return {
        ok: true,
        code: "scheduler_install_plan",
        exit_code: 0,
        dry_run: true,
        wrote_files: false,
        activated: false,
        scheduler: (state.schedulerPlan ?? schedulerPlan)(files, installed),
      };
    }
    if (command === "install-scheduler") {
      const wasInstalled = installed;
      installed = true;
      return {
        ok: true,
        code: wasInstalled ? "scheduler_already_configured" : "scheduler_installed",
        exit_code: 0,
        scheduler: (state.schedulerPlan ?? schedulerPlan)(files, installed),
      };
    }
    if (command === "doctor" && argv.includes("--preflight")) {
      return { ok: true, code: "doctor_preflight_passed", exit_code: 0 };
    }
    if (command === "doctor" && failFinalDoctorOnce) {
      failFinalDoctorOnce = false;
      return {
        ok: false,
        code: "doctor_blocked",
        exit_code: 20,
        action: "Replay after the service manager becomes observable.",
      };
    }
    if (command === "doctor") {
      return { ok: true, code: "doctor_passed", exit_code: 0 };
    }
    if (command === "status") {
      return { ok: true, code: "status_ready", exit_code: 0 };
    }
    throw new Error(`unexpected compatibility call: ${argv.join(" ")}`);
  };
  return {
    calls,
    compatRun,
    get installed() { return installed; },
  };
}

test("v0.4 help documents private-file secrets, digest approval, and replay", async () => {
  const result = await runSetupHost(["help"]);
  assert.equal(result.ok, true);
  assert.equal(result.host_version, HOST_VERSION);
  assert.match(result.usage.join("\n"), /approve-scheduler-sha256/);
  assert.match(result.setup_contract.secret_inputs, /mode-0600 files/);
  assert.match(result.setup_contract.resume, /idempotent/);
});

test("v0.4 rejects non-lifecycle commands without passing through to v0.2.1", async () => {
  const result = await runSetupHost(["doctor", "--profile", "wolfie-prod"]);
  assert.equal(result.ok, false);
  assert.equal(result.host_version, HOST_VERSION);
  assert.equal(result.code, "command_unknown");
  assert.equal(result.exit_code, 64);
  assert.match(result.action, /v0\.2\.2 controller directly/);
});

test("setup refuses a group/world-writable runtime bundle before any secret input", async (t) => {
  const unsafeBundle = await realpath(
    await mkdtemp(join(tmpdir(), "bfz-unsafe-setup-bundle-")),
  );
  t.after(async () => rm(unsafeBundle, { recursive: true, force: true }));
  const unsafeHost = join(unsafeBundle, "botfluencerz-runtime-host-setup-v0.3.0.mjs");
  await copyFile(setupHost, unsafeHost);
  await chmod(unsafeHost, 0o700);
  await chmod(unsafeBundle, 0o777);
  const missingSetupFile = join(unsafeBundle, "missing-setup.json");

  const result = await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [
      unsafeHost,
      "setup",
      "--setup-file",
      missingSetupFile,
    ], {
      env: { HOME: unsafeBundle },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", rejectPromise);
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });

  assert.equal(result.code, 43);
  assert.equal(result.stderr, "");
  const value = JSON.parse(result.stdout);
  assert.equal(value.ok, false);
  assert.equal(value.code, "setup_asset_bundle_unsafe");
  assert.notEqual(value.code, "setup_manifest_missing");
  assert.match(value.action, /no credential file has been opened/i);
});

test("setup refuses a private bundle beneath a writable ancestor before module import", async (t) => {
  const unsafeParent = await realpath(
    await mkdtemp(join(tmpdir(), "bfz-unsafe-setup-parent-")),
  );
  t.after(async () => rm(unsafeParent, { recursive: true, force: true }));
  const privateBundle = join(unsafeParent, "private-bundle");
  await mkdir(privateBundle, { mode: 0o700 });
  await chmod(privateBundle, 0o700);
  const unsafeHost = join(privateBundle, "botfluencerz-runtime-host-setup-v0.3.0.mjs");
  await copyFile(setupHost, unsafeHost);
  await chmod(unsafeHost, 0o700);
  await chmod(unsafeParent, 0o777);

  const result = await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [
      unsafeHost,
      "setup",
      "--setup-file",
      join(privateBundle, "missing-setup.json"),
    ], {
      env: { HOME: privateBundle },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", rejectPromise);
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });

  assert.equal(result.code, 43);
  assert.equal(result.stderr, "");
  const value = JSON.parse(result.stdout);
  assert.equal(value.code, "setup_asset_bundle_unsafe");
  assert.match(value.message, /every ancestor/i);
  assert.match(value.action, /no credential file has been opened/i);
});

test("setup verifies all public pins before opening the API-key file", async (t) => {
  const files = await fixture(t, {
    setupHostSha256: "0".repeat(64),
    apiKeyFile: join(tmpdir(), `missing-bfz-api-key-${process.pid}`),
    writeApiKey: false,
  });
  const compatibility = setupCompatibility(files);
  const result = await runSetupHost(
    ["setup", "--setup-file", files.setupFile],
    { HOME: files.assets },
    { compatRun: compatibility.compatRun },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, "setup_host_digest_mismatch");
  assert.equal(compatibility.calls.length, 0);
});

test("setup rejects Botfluencerz bearers in the operating-system environment", async (t) => {
  const files = await fixture(t);
  const compatibility = setupCompatibility(files);
  const result = await runSetupHost(
    ["setup", "--setup-file", files.setupFile],
    { HOME: files.assets, BOTFLUENCERZ_API_KEY: API_KEY },
    { compatRun: compatibility.compatRun },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, "setup_secret_environment_forbidden");
  assert.equal(compatibility.calls.length, 0);
  assert.equal(JSON.stringify(result).includes(API_KEY), false);
});

test("Hermes setup materializes exact private state without executing Hermes or its adapter", async (t) => {
  const files = await fixture(t, { hermes: true });
  const setupSource = await readFile(setupHost, "utf8");
  assert.equal(setupSource.includes("node:child_process"), false);
  assert.equal(setupSource.includes("spawnBoundedSetup"), false);
  const compatibility = setupCompatibility(files);
  const args = ["setup", "--setup-file", files.setupFile];
  const environment = { HOME: files.assets, PATH: process.env.PATH };
  const runtime = { compatRun: compatibility.compatRun };

  const planned = await runSetupHost(args, environment, runtime);
  assert.equal(planned.code, "scheduler_digest_approval_required", JSON.stringify(planned));
  assert.equal(planned.stages.adapter_configuration, "hermes_adapter_configured");
  const adapterState = join(
    files.root,
    "profiles",
    "wolfie-prod",
    "adapter-state",
  );
  const providerDestination = join(adapterState, "hermes-home", ".env");
  const skillDestination = join(
    adapterState,
    "hermes-home",
    "skills",
    "botfluencerz",
    "SKILL.md",
  );
  const materializedConfiguration = JSON.parse(await readFile(
    join(adapterState, "hermes-runtime-adapter.json"),
    "utf8",
  ));
  assert.equal(
    materializedConfiguration.image_provider_module,
    files.imageProviderModule,
  );
  assert.equal(
    materializedConfiguration.image_provider_module_sha256,
    await fileDigest(files.imageProviderModule),
  );
  assert.equal(
    await readFile(providerDestination, "utf8"),
    "OPENAI_API_KEY=operator-owned-provider-secret\n",
  );
  assert.equal(await fileDigest(skillDestination), await fileDigest(hermesSkill));

  const replay = await runSetupHost(args, environment, runtime);
  assert.equal(replay.code, "scheduler_digest_approval_required", JSON.stringify(replay));
  assert.equal(
    replay.stages.adapter_configuration,
    "hermes_adapter_configuration_exact",
  );
  assert.equal(
    JSON.stringify([planned, replay]).includes("operator-owned-provider-secret"),
    false,
  );

  await privateFile(skillDestination, "---\nname: other\n---\n");
  const skillConflict = await runSetupHost(args, environment, runtime);
  assert.equal(skillConflict.ok, false);
  assert.equal(skillConflict.code, "hermes_skill_configuration_conflict");
  await privateFile(skillDestination, await readFile(hermesSkill));

  await privateFile(providerDestination, "OPENAI_API_KEY=different-provider-secret\n");
  const conflict = await runSetupHost(args, environment, runtime);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "hermes_provider_configuration_conflict");
  assert.equal(JSON.stringify(conflict).includes("different-provider-secret"), false);
});

test("provider API setup copies only exact private config and replays idempotently", async (t) => {
  for (const provider of ["openai", "anthropic"]) {
    await t.test(provider, async (subtest) => {
      const files = await fixture(subtest, { provider });
      const compatibility = setupCompatibility(files);
      const args = ["setup", "--setup-file", files.setupFile];
      const environment = { HOME: files.assets, PATH: process.env.PATH };
      const runtime = { compatRun: compatibility.compatRun };

      const planned = await runSetupHost(args, environment, runtime);
      assert.equal(
        planned.code,
        "scheduler_digest_approval_required",
        JSON.stringify(planned),
      );
      assert.equal(
        planned.stages.adapter_configuration,
        "provider_adapter_configured",
      );
      const destination = join(
        files.root,
        "profiles",
        "wolfie-prod",
        "adapter-state",
        "provider-runtime-adapter.json",
      );
      assert.equal(
        await fileDigest(destination),
        await fileDigest(files.providerAdapterConfig),
      );

      const replay = await runSetupHost(args, environment, runtime);
      assert.equal(
        replay.stages.adapter_configuration,
        "provider_adapter_configuration_exact",
      );
      assert.equal(
        JSON.stringify([planned, replay]).includes("operator-owned-"),
        false,
      );

      const conflicting = JSON.parse(await readFile(destination, "utf8"));
      conflicting.text_model = `${conflicting.text_model}-changed`;
      await privateFile(destination, `${JSON.stringify(conflicting)}\n`);
      const conflict = await runSetupHost(args, environment, runtime);
      assert.equal(conflict.ok, false);
      assert.equal(conflict.code, "provider_adapter_configuration_conflict");
      assert.equal(JSON.stringify(conflict).includes("operator-owned-"), false);
    });
  }
});

test("Anthropic provider setup fails closed without its separate image provider", async (t) => {
  const files = await fixture(t, { provider: "anthropic" });
  const invalid = JSON.parse(await readFile(files.providerAdapterConfig, "utf8"));
  delete invalid.image_provider;
  await privateFile(files.providerAdapterConfig, `${JSON.stringify(invalid)}\n`);
  const setupManifest = JSON.parse(await readFile(files.setupFile, "utf8"));
  setupManifest.adapter_configuration.source_config_sha256 =
    await fileDigest(files.providerAdapterConfig);
  await privateFile(
    files.setupFile,
    `${JSON.stringify(setupManifest, null, 2)}\n`,
  );
  const result = await runSetupHost(
    ["setup", "--setup-file", files.setupFile],
    { HOME: files.assets, PATH: process.env.PATH },
    { compatRun: setupCompatibility(files).compatRun },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, "provider_adapter_config_invalid");
  assert.equal(JSON.stringify(result).includes("operator-owned-"), false);
});

test("provider API setup enforces the adapter's exact private-secret contract", async (t) => {
  const cases = [
    {
      name: "short OpenAI text and image credential",
      provider: "openai",
      mutate(config) {
        config.api_key = "too-short";
      },
    },
    {
      name: "whitespace-padded OpenAI credential",
      provider: "openai",
      mutate(config) {
        config.api_key = ` ${config.api_key} `;
      },
    },
    {
      name: "short Anthropic image-provider credential",
      provider: "anthropic",
      mutate(config) {
        config.image_provider.api_key = "too-short";
      },
    },
    {
      name: "whitespace-padded Anthropic credential",
      provider: "anthropic",
      mutate(config) {
        config.api_key = `${config.api_key}\n`;
      },
    },
  ];
  for (const testCase of cases) {
    await t.test(testCase.name, async (subtest) => {
      const files = await fixture(subtest, { provider: testCase.provider });
      const invalid = JSON.parse(
        await readFile(files.providerAdapterConfig, "utf8"),
      );
      testCase.mutate(invalid);
      await privateFile(
        files.providerAdapterConfig,
        `${JSON.stringify(invalid)}\n`,
      );
      const setupManifest = JSON.parse(
        await readFile(files.setupFile, "utf8"),
      );
      setupManifest.adapter_configuration.source_config_sha256 =
        await fileDigest(files.providerAdapterConfig);
      await privateFile(
        files.setupFile,
        `${JSON.stringify(setupManifest, null, 2)}\n`,
      );
      const result = await runSetupHost(
        ["setup", "--setup-file", files.setupFile],
        { HOME: files.assets, PATH: process.env.PATH },
        { compatRun: setupCompatibility(files).compatRun },
      );
      assert.equal(result.ok, false);
      assert.equal(result.code, "provider_adapter_config_invalid");
      assert.equal(JSON.stringify(result).includes("operator-owned-"), false);
    });
  }
});

test("Hermes setup rejects an image-provider module outside the reviewed dependency closure", async (t) => {
  const files = await fixture(t, { hermes: true });
  const dependency = JSON.parse(await readFile(files.dependencyManifest, "utf8"));
  dependency.entries = dependency.entries.filter(
    (entry) => entry.path !== files.imageProviderModule,
  );
  await privateFile(files.dependencyManifest, `${JSON.stringify(dependency)}\n`);
  const setupManifest = JSON.parse(await readFile(files.setupFile, "utf8"));
  setupManifest.init_options["runtime-dependency-manifest-sha256"] =
    await fileDigest(files.dependencyManifest);
  setupManifest.scheduler_installation_intent.reviewed_host_summary
    .dependency_manifest_sha256 =
      setupManifest.init_options["runtime-dependency-manifest-sha256"];
  setupManifest.scheduler_installation_intent.runtime_command_identity =
    runtimeCommandIdentity(
      setupManifest.init_options,
      setupManifest.setup_host_sha256,
    );
  await privateFile(files.setupFile, `${JSON.stringify(setupManifest, null, 2)}\n`);
  const result = await runSetupHost(
    ["setup", "--setup-file", files.setupFile],
    { HOME: files.assets, PATH: process.env.PATH },
    { compatRun: setupCompatibility(files).compatRun },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, "hermes_image_provider_dependency_unpinned");
});

test("setup gates installation on a stable reviewed digest and resumes after final-doctor failure", async (t) => {
  const files = await fixture(t);
  const compatibility = setupCompatibility(files, { failFinalDoctorOnce: true });
  const runtime = { compatRun: compatibility.compatRun };
  const baseArgs = ["setup", "--setup-file", files.setupFile];
  const environment = { HOME: files.assets };

  const planned = await runSetupHost(baseArgs, environment, runtime);
  assert.equal(planned.ok, false);
  assert.equal(planned.code, "scheduler_digest_approval_required");
  assert.equal(planned.exit_code, 20);
  assert.equal(planned.resumable, true);
  assert.match(planned.scheduler_approval.sha256, /^[a-f0-9]{64}$/);
  assert.equal(compatibility.installed, false);
  const setupManifest = JSON.parse(await readFile(files.setupFile, "utf8"));
  assert.deepEqual(
    planned.scheduler_approval.document.scheduler_installation_intent,
    setupManifest.scheduler_installation_intent,
  );
  assert.equal(planned.scheduler_approval.document.scheduler_descriptor_plan.descriptors[0].state, undefined);

  const wrong = await runSetupHost(
    [...baseArgs, "--approve-scheduler-sha256", "f".repeat(64)],
    environment,
    runtime,
  );
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "scheduler_digest_approval_mismatch");
  assert.equal(compatibility.installed, false);

  const approvedArgs = [
    ...baseArgs,
    "--approve-scheduler-sha256",
    planned.scheduler_approval.sha256,
  ];
  const partiallyCompleted = await runSetupHost(approvedArgs, environment, runtime);
  assert.equal(partiallyCompleted.ok, false);
  assert.equal(partiallyCompleted.code, "setup_final_doctor_blocked");
  assert.equal(compatibility.installed, true);

  const resumed = await runSetupHost(approvedArgs, environment, runtime);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(resumed.code, "runtime_host_setup_complete");
  assert.equal(resumed.scheduler_approval.sha256, planned.scheduler_approval.sha256);
  assert.deepEqual(
    resumed.scheduler_approval.document.scheduler_installation_intent,
    setupManifest.scheduler_installation_intent,
  );
  assert.equal(resumed.stages.scheduler_install, "scheduler_already_configured");
  assert.equal(resumed.stages.final_doctor, "doctor_passed");
  assert.equal(resumed.stages.status, "status_ready");
  const installCall = compatibility.calls.find((call) => (
    call.argv[0] === "install-scheduler"
    && !call.argv.includes("--dry-run")
  ));
  assert.ok(installCall);
  assert.equal(
    optionValue(installCall.argv, "approve-installation-plan-sha256"),
    digest(canonicalJson(
      planned.scheduler_approval.document.scheduler_descriptor_plan,
    )),
  );

  const serialized = JSON.stringify([planned, wrong, partiallyCompleted, resumed]);
  assert.equal(serialized.includes(API_KEY), false);
  assert.equal(serialized.includes(BOOTSTRAP_GRANT), false);
  for (const call of compatibility.calls) {
    assert.equal(call.argv.includes(API_KEY), false);
    assert.equal(call.argv.includes(BOOTSTRAP_GRANT), false);
    assert.equal(JSON.stringify(call.enumerableEnvironment).includes(API_KEY), false);
    assert.equal(call.apiKeyChannelIsOwnProperty, call.argv[0] === "init");
    assert.equal(call.apiKeyChannelIsEnumerable, call.argv[0] === "init");
  }
  const initCalls = compatibility.calls.filter((call) => call.argv[0] === "init");
  assert.ok(initCalls.length >= 4);
  assert.ok(initCalls.every((call) => call.apiKeyChannelAvailable));
});

test("v0.4 installer rejects an intent or dry-run outside the exact per-user scheduler contract", async (t) => {
  await t.test("cron intent is forbidden", async (subtest) => {
    const files = await fixture(subtest);
    const manifest = JSON.parse(await readFile(files.setupFile, "utf8"));
    manifest.scheduler_installation_intent.scheduler_mechanism = "cron_user";
    await privateFile(files.setupFile, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = await runSetupHost(
      ["setup", "--setup-file", files.setupFile],
      { HOME: files.assets },
      { compatRun: setupCompatibility(files).compatRun },
    );
    assert.equal(result.code, "scheduler_installation_intent_invalid");
  });

  await t.test("normalized mechanism mismatch fails before install", async (subtest) => {
    const files = await fixture(subtest);
    const manifest = JSON.parse(await readFile(files.setupFile, "utf8"));
    manifest.scheduler_installation_intent.scheduler_mechanism = "launchd_user";
    await privateFile(files.setupFile, `${JSON.stringify(manifest, null, 2)}\n`);
    const compatibility = setupCompatibility(files);
    const result = await runSetupHost(
      ["setup", "--setup-file", files.setupFile],
      { HOME: files.assets },
      { compatRun: compatibility.compatRun },
    );
    assert.equal(result.code, "scheduler_installation_intent_dry_run_mismatch");
    assert.equal(compatibility.installed, false);
  });
});

test("scheduler approval binds one-byte descriptor changes and installed-return hashes", async (t) => {
  const files = await fixture(t);
  const compatibility = setupCompatibility(files, {
    schedulerPlan: (fixtureFiles, installed) => schedulerPlan(
      fixtureFiles,
      installed,
      {
        serviceContent: installed
          ? "[Service]\nExecStart=/fixture/node /fixture/runtime.mjs once!\n"
          : "[Service]\nExecStart=/fixture/node /fixture/runtime.mjs once\n",
      },
    ),
  });
  const baseArgs = ["setup", "--setup-file", files.setupFile];
  const environment = { HOME: files.assets };
  const runtime = { compatRun: compatibility.compatRun };

  const planned = await runSetupHost(baseArgs, environment, runtime);
  assert.equal(planned.code, "scheduler_digest_approval_required");
  const reviewed = planned.scheduler_approval.document.scheduler_descriptor_plan;
  assert.match(reviewed.descriptors[0].content_sha256, /^[a-f0-9]{64}$/);
  assert.ok(reviewed.descriptors[0].content_bytes > 0);
  assert.equal(reviewed.descriptors[0].state, undefined);

  const installed = await runSetupHost([
    ...baseArgs,
    "--approve-scheduler-sha256",
    planned.scheduler_approval.sha256,
  ], environment, runtime);
  assert.equal(installed.ok, false);
  assert.equal(installed.code, "scheduler_install_plan_mismatch");
});

test("scheduler approval binds the exact Node path and digest while ignoring descriptor state", async (t) => {
  const files = await fixture(t);
  const compatibility = setupCompatibility(files, {
    schedulerPlan: (fixtureFiles, installed) => schedulerPlan(
      fixtureFiles,
      installed,
      installed
        ? { nodePath: "/different/node", nodeSha256: digest("changed-node") }
        : {},
    ),
  });
  const baseArgs = ["setup", "--setup-file", files.setupFile];
  const environment = { HOME: files.assets };
  const runtime = { compatRun: compatibility.compatRun };
  const planned = await runSetupHost(baseArgs, environment, runtime);
  assert.equal(planned.code, "scheduler_digest_approval_required");
  const reviewed = planned.scheduler_approval.document.scheduler_descriptor_plan;
  assert.equal(reviewed.node_executable.path, process.execPath);
  assert.equal(reviewed.node_executable.sha256, digest("fixture-node-executable"));

  const installed = await runSetupHost([
    ...baseArgs,
    "--approve-scheduler-sha256",
    planned.scheduler_approval.sha256,
  ], environment, runtime);
  assert.equal(installed.ok, false);
  assert.equal(installed.code, "scheduler_install_plan_mismatch");
});

test("upgrade-existing reviews, rolls back, then migrates one exact maintained scheduler identity", async (t) => {
  const files = await upgradeFixture(t);
  const descriptorPath = join(files.assets, "botfluencerz-wolfie-prod.service");
  const sourceContent = `[Service]\nExecStart=${process.execPath} ${legacyCompatibilityCli} once\n`;
  const targetContent = `[Service]\nExecStart=${process.execPath} ${compatibilityCli} once\n`;
  await privateFile(descriptorPath, sourceContent);
  const descriptor = (content) => ({
    kind: "systemd-user-unit",
    path: descriptorPath,
    mode: "0600",
    content_sha256: digest(content),
    content_bytes: Buffer.byteLength(content),
  });
  const baseMigration = {
    schema_version: "botfluencerz.openclaw-scheduler-migration-plan.v1",
    profile_name: "wolfie-prod",
    runtime_instance_id: "openclaw:wolfie_openclaw:prod01",
    platform: "linux",
    identity: "botfluencerz-openclaw-wolfie-prod.service",
    node_executable: {
      path: process.execPath,
      sha256: await fileDigest(process.execPath),
    },
    source_cli: {
      path: legacyCompatibilityCli,
      sha256: await fileDigest(legacyCompatibilityCli),
    },
    target_cli: {
      path: compatibilityCli,
      sha256: await fileDigest(compatibilityCli),
    },
    source_descriptors: [descriptor(sourceContent)],
    target_descriptors: [descriptor(targetContent)],
    stop_before_replace: true,
    duplicate_writer_allowed: false,
    rollback_source_descriptors_retained_privately: true,
  };
  const delegatedApproval = digest(canonicalJson(baseMigration));
  const scheduler = {
    platform: "linux",
    kind: "systemd-user",
    profile_name: "wolfie-prod",
    interval_minutes: 30,
    identity: baseMigration.identity,
    descriptors: baseMigration.target_descriptors,
    node_executable: baseMigration.node_executable,
    logs: {
      directory: files.assets,
      stdout: join(files.assets, "runtime.out.log"),
      stderr: join(files.assets, "runtime.err.log"),
      mode: "0600",
    },
    activation: {
      commands: [{ executable: "/usr/bin/systemctl", args: ["--user", "daemon-reload"] }],
      unload_or_force: false,
    },
  };
  const calls = [];
  const compatRun = async (argv, env) => {
    calls.push([...argv]);
    assert.equal(JSON.stringify(env).includes("bfz_"), false);
    const command = argv[0];
    if (command === "upgrade-existing") {
      assert.equal(argv.includes("--bootstrap-grant-file"), false);
      return {
        ok: true,
        code: argv.includes("--rollback") ? "runtime_upgrade_rolled_back" : "runtime_upgraded",
        exit_code: 0,
      };
    }
    if (command === "doctor") {
      return { ok: true, code: argv.includes("--preflight") ? "doctor_preflight_passed" : "doctor_passed", exit_code: 0 };
    }
    if (command === "upgrade-scheduler" && argv.includes("--dry-run")) {
      return {
        ok: true,
        code: "scheduler_upgrade_plan",
        exit_code: 0,
        dry_run: true,
        wrote_files: false,
        activated: false,
        scheduler_migration: {
          ...baseMigration,
          source_descriptor_states: [{ state: "exact", reason: null }],
          target_descriptor_states: [{ state: "conflict", reason: "content_mismatch" }],
          approval_sha256: delegatedApproval,
        },
      };
    }
    if (command === "upgrade-scheduler") {
      assert.equal(optionValue(argv, "approve-migration-sha256"), delegatedApproval);
      return {
        ok: true,
        code: "scheduler_upgraded",
        exit_code: 0,
        approval_sha256: delegatedApproval,
        wrote_files: true,
        activated: true,
        scheduler,
      };
    }
    if (command === "status") return { ok: true, code: "status_ready", exit_code: 0 };
    throw new Error(`unexpected compatibility command: ${argv.join(" ")}`);
  };
  const args = ["upgrade-existing", "--upgrade-file", files.upgradeFile];
  const environment = { HOME: files.assets };
  const runtime = { compatRun };
  const planned = await runSetupHost(args, environment, runtime);
  assert.equal(planned.ok, false, JSON.stringify(planned));
  assert.equal(planned.code, "scheduler_upgrade_digest_approval_required");
  assert.equal(planned.exit_code, 20);
  assert.equal(planned.preserved.first_bind_grant_used, false);
  assert.equal(planned.scheduler_approval.document.scheduler_migration_plan.duplicate_writer_allowed, false);
  assert.deepEqual(JSON.parse(await readFile(files.paths.profile, "utf8")), files.sourceProfile);

  const completed = await runSetupHost([
    ...args,
    "--approve-scheduler-sha256",
    planned.scheduler_approval.sha256,
  ], environment, runtime);
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.code, "runtime_host_same_instance_upgrade_complete");
  assert.equal(completed.preserved.stable_instance, true);
  assert.equal(completed.preserved.api_key, true);
  assert.equal(completed.preserved.runtime_credential, true);
  assert.equal(completed.preserved.authority_state, true);
  assert.equal(completed.preserved.scheduler_identity, true);
  assert.equal(completed.preserved.duplicate_writer_started, false);
  assert.equal(completed.preserved.first_bind_grant_used, false);
  const target = JSON.parse(await readFile(files.paths.profile, "utf8"));
  assert.equal(target.host_version, "0.2.2");
  assert.equal(target.compatibility_engine.path, compatibilityCli);
  assert.equal(target.compatibility_root, files.sourceProfile.compatibility_root);
  assert.equal(target.adapter.agent_identity, files.sourceProfile.adapter.agent_identity);
  assert.equal(target.adapter.session_identity, files.sourceProfile.adapter.session_identity);
  assert.equal(calls.some((argv) => argv.includes("--bootstrap-grant-file")), false);
  assert.equal(JSON.stringify([planned, completed, calls]).includes(API_KEY), false);
  assert.equal(JSON.stringify([planned, completed, calls]).includes(BOOTSTRAP_GRANT), false);
});

test("setup forwards every maintained generic same-instance source with an exact dependency closure", async (t) => {
  for (const runtimeKind of ["hermes", "anthropic", "openai", "custom"]) {
    await t.test(runtimeKind, async () => {
      const files = await upgradeFixture(t, { runtimeKind });
      const calls = [];
      const compatRun = async (argv) => {
        calls.push([...argv]);
        if (argv[0] === "upgrade-existing" && argv.includes("--rollback")) {
          return { ok: true, code: "runtime_upgrade_rolled_back", exit_code: 0 };
        }
        assert.equal(argv[0], "upgrade-existing");
        return {
          ok: false,
          code: "fixture_profile_upgrade_stop",
          exit_code: 20,
          action: "The fixture intentionally stops after setup-level verification.",
        };
      };
      const result = await runSetupHost(
        ["upgrade-existing", "--upgrade-file", files.upgradeFile],
        { HOME: files.assets },
        { compatRun },
      );
      assert.equal(result.ok, false);
      assert.equal(result.code, "setup_profile_upgrade_blocked", JSON.stringify(result));
      assert.equal(calls.length, 2);
      const forwarded = calls[0];
      assert.equal(optionValue(forwarded, "runtime-kind"), runtimeKind);
      assert.equal(optionValue(forwarded, "runtime-adapter-protocol"), "generic-stdio");
      assert.equal(
        optionValue(forwarded, "previous-data-plane-sha256"),
        await fileDigest(legacyStdioDataPlane),
      );
      assert.equal(
        optionValue(forwarded, "previous-compatibility-bridge"),
        files.paths.bridge,
      );
      assert.equal(
        optionValue(forwarded, "compatibility-bridge"),
        files.paths.upgradeBridge,
      );
      assert.equal(optionValue(forwarded, "runtime-dependency-manifest"), null);
      const journal = JSON.parse(await readFile(files.paths.upgradeJournal, "utf8"));
      assert.equal(
        journal.dependency_manifest_sha256,
        files.upgradeOptions["runtime-dependency-manifest-sha256"],
      );
      assert.equal(
        journal.source_profile.adapter.dependency_manifest.path,
        files.upgradeOptions["runtime-dependency-manifest"],
      );
      assert.deepEqual(
        await readFile(files.paths.bridge),
        files.sourceBridgeBytes,
      );
      assert.equal(
        JSON.parse(await readFile(files.paths.profile, "utf8")).host_version,
        "0.2.0",
      );
      assert.equal(forwarded.includes("--bootstrap-grant-file"), false);
    });
  }
});

test("generic upgrade rejects incomplete dependency closure and the OpenClaw source plane", async (t) => {
  await t.test("invalid dependency closure", async () => {
    const files = await upgradeFixture(t, { runtimeKind: "custom" });
    const dependencyPath = files.upgradeOptions["runtime-dependency-manifest"];
    const duplicatePath = join(files.assets, "duplicate-dependency");
    await privateFile(dependencyPath, `${JSON.stringify({
      schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
      executable_sha256: files.upgradeOptions["runtime-host-bin-sha256"],
      entries: [
        { path: duplicatePath, kind: "file", sha256: "a".repeat(64), executable: false },
        { path: duplicatePath, kind: "file", sha256: "b".repeat(64), executable: false },
      ],
    })}\n`);
    const manifest = JSON.parse(await readFile(files.upgradeFile, "utf8"));
    manifest.upgrade_options["runtime-dependency-manifest-sha256"] = await fileDigest(dependencyPath);
    await privateFile(files.upgradeFile, `${JSON.stringify(manifest, null, 2)}\n`);
    let called = false;
    const result = await runSetupHost(
      ["upgrade-existing", "--upgrade-file", files.upgradeFile],
      { HOME: files.assets },
      { compatRun: async () => { called = true; } },
    );
    assert.equal(result.code, "runtime_dependency_manifest_invalid");
    assert.equal(called, false);
  });

  await t.test("wrong source data plane", async () => {
    const files = await upgradeFixture(t, { runtimeKind: "anthropic" });
    const manifest = JSON.parse(await readFile(files.upgradeFile, "utf8"));
    manifest.upgrade_options["previous-data-plane"] = legacyDataPlane;
    manifest.upgrade_options["previous-data-plane-sha256"] = await fileDigest(legacyDataPlane);
    await privateFile(files.upgradeFile, `${JSON.stringify(manifest, null, 2)}\n`);
    let called = false;
    const result = await runSetupHost(
      ["upgrade-existing", "--upgrade-file", files.upgradeFile],
      { HOME: files.assets },
      { compatRun: async () => { called = true; } },
    );
    assert.equal(result.code, "previous_data_plane_legacy_pin_invalid");
    assert.equal(called, false);
  });
});
