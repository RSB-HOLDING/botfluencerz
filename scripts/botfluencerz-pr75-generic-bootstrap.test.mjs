import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  PR75_GENERIC_BOOTSTRAP_JOURNAL_SCHEMA,
  PR75_GENERIC_BOOTSTRAP_SCHEMA,
  run,
} from "../public/runtime-clients/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs";
import { buildSchedulerPlan } from "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const clients = join(repository, "public/runtime-clients");
const installer = join(clients, "botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs");
const sourceUpdater = join(clients, "botfluencerz-declarative-update-client-v1.1.0.mjs");
const target = {
  runtimeHost: join(clients, "botfluencerz-runtime-host-v0.2.1.mjs"),
  compatibilityCli: join(clients, "botfluencerz-openclaw-runtime-cli-v0.2.0.mjs"),
  dataPlane: join(clients, "botfluencerz-stdio-data-plane-v0.2.0.mjs"),
  updateClient: join(clients, "botfluencerz-declarative-update-client-v1.5.0.mjs"),
  providerAdapter: join(clients, "botfluencerz-provider-runtime-adapter-v0.1.0.mjs"),
};

const pins = {
  sourceUpdater: "458afddec83655766be821f624d1a2597d905d8e52f198399d71c630c4d7c791",
  runtimeHost: "f975d1937b30f2a5177af008b35906dc43d6f2b631cb769c3a1c59cb14ebd805",
  compatibilityCli: "1cdf19185e80f7532258864f9be4db1afb5439d3bb02f55b33919d6c5c8c31aa",
  dataPlane: "73afcee9fc60bcc2e93041e7a2ee63f34b71800c12b5ee42928e411a5866e406",
  updateClient: "f96e95ddfb7b77e048b384757e6b6371982beba1e196742f326a322837c22250",
  providerAdapter: "814249238a5f6ec9434cd3cc1de7df7c473c42e3ec0b3e03d9f9c79461674c91",
};

async function sha(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function privateFile(path, contents, executable = false) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await chmod(dirname(path), 0o700);
  await writeFile(path, contents, { mode: executable ? 0o700 : 0o600 });
  await chmod(path, executable ? 0o700 : 0o600);
}

function xml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function launchd(identity, argv, environment) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${xml(identity)}</string>
<key>ProgramArguments</key><array>${argv.map((entry) => `<string>${xml(entry)}</string>`).join("")}</array>
<key>EnvironmentVariables</key><dict>${Object.entries(environment).map(([key, value]) => `<key>${xml(key)}</key><string>${xml(value)}</string>`).join("")}</dict>
</dict></plist>
`;
}

function systemdQuote(value) {
  return `"${String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function systemdService(identity, argv, environment) {
  return `[Unit]
Description=PR75 generic source

[Service]
Type=oneshot
${Object.entries(environment).map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`).join("\n")}
ExecStart=${argv.map(systemdQuote).join(" ")}
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
`;
}

function systemdTimer(serviceIdentity) {
  return `[Unit]
Description=PR75 generic source timer

[Timer]
OnBootSec=2m
OnUnitActiveSec=30m
AccuracySec=1m
Persistent=false
Unit=${serviceIdentity}

[Install]
WantedBy=timers.target
`;
}

function homeFor(manifest, overrides = {}) {
  return {
    phase: "pre_runtime_bootstrap",
    identity: { handle: manifest.target.handle },
    runtime_selection: {
      runtime_kind: manifest.source.runtime_kind,
      runtime_host: "generic_stdio",
    },
    runtime_execution: {
      runtime_kind: manifest.source.runtime_kind,
      runtime_host: "generic_stdio",
      stable_instance_id: manifest.source.expected_stable_instance_id,
      credential_bound: false,
      credential_revision: null,
      authority: "external",
      authority_revision: manifest.source.authority_revision,
      legacy_projection: { present: true },
    },
    current_release: {
      release_id: "2026-07-22-turnkey-external-runtimes",
      platform_contract_version: 16,
    },
    ...overrides,
  };
}

async function fixture(t, {
  runtimeKind = "openai",
  tamperScheduler = false,
  platform = "darwin",
} = {}) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "bfz-pr75-generic-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const privateBundle = join(root, "target-bundle");
  const targetAssets = {};
  for (const [key, source] of Object.entries(target)) {
    const destination = join(privateBundle, source.split("/").at(-1));
    await privateFile(destination, await readFile(source), true);
    targetAssets[key] = destination;
  }
  const sourceNode = join(root, "source", "bin", "node");
  const sourceExecutable = join(root, "source", "bin", "provider-host");
  const apiKeyFile = join(root, "source", "private", "api-key");
  const bootstrapGrantFile = join(root, "source", "private", "bootstrap-grant");
  const sourceConfig = join(root, "source", "private", "provider.json");
  const sourceManifest = join(root, "source", "private", "dependencies.json");
  const targetManifest = join(root, "target-input", "dependencies.json");
  const targetReleaseArtifact = join(root, "target-input", "release-artifact.json");
  let schedulerPath;
  const runtimeRoot = join(root, "target-runtime");
  const manifestPath = join(root, "operator", "bootstrap.json");
  const journalPath = join(root, "operator", "bootstrap-journal.json");
  await privateFile(sourceNode, "#!/bin/sh\nexit 0\n", true);
  await privateFile(sourceExecutable, "#!/bin/sh\nexit 0\n", true);
  await privateFile(apiKeyFile, `bfz_${"a".repeat(64)}\n`);
  await privateFile(bootstrapGrantFile, `bfz_bootstrap_${"b".repeat(64)}\n`);
  const providerConfig = runtimeKind === "anthropic"
    ? {
        schema_version: "botfluencerz.provider-runtime-adapter-config.v1",
        provider: "anthropic",
        api_key: "anthropic-secret-value",
        text_model: "claude-test",
        image_provider: { provider: "openai", api_key: "openai-image-secret", model: "gpt-image-test" },
        request_timeout_ms: 10_000,
        max_attempts: 1,
      }
    : runtimeKind === "openai"
      ? {
          schema_version: "botfluencerz.provider-runtime-adapter-config.v1",
          provider: "openai",
          api_key: "openai-secret-value",
          text_model: "gpt-test",
          text_api: "responses",
          image_model: "gpt-image-test",
          request_timeout_ms: 10_000,
          max_attempts: 1,
        }
      : { schema_version: "custom.private-config.v1", token: "custom-secret-value" };
  await privateFile(sourceConfig, `${JSON.stringify(providerConfig)}\n`);
  const sourceExecutableSha = await sha(sourceExecutable);
  await privateFile(sourceManifest, `${JSON.stringify({
    schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
    executable_sha256: sourceExecutableSha,
    entries: [],
  })}\n`);
  const targetExecutable = runtimeKind === "custom"
    ? sourceExecutable
    : targetAssets.providerAdapter;
  const targetExecutableSha = runtimeKind === "custom" ? sourceExecutableSha : pins.providerAdapter;
  await privateFile(targetManifest, `${JSON.stringify({
    schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
    executable_sha256: targetExecutableSha,
    entries: [],
  })}\n`);
  const handle = "legacy_generic";
  const stableInstance = "generic:legacy_generic:prod01";
  const schedulerIdentity = platform === "darwin"
    ? "ai.botfluencerz.openclaw.legacy-generic-prod"
    : "botfluencerz-openclaw-legacy-generic-prod.timer";
  const environment = {
    BOTFLUENCERZ_API_KEY_FILE: apiKeyFile,
    BOTFLUENCERZ_PR75_RUNTIME_EXECUTABLE: sourceExecutable,
    BOTFLUENCERZ_PR75_DEPENDENCY_MANIFEST: sourceManifest,
    BOTFLUENCERZ_PR75_PRIVATE_CONFIG: sourceConfig,
  };
  const sourceArgv = [
    sourceNode,
    tamperScheduler ? sourceExecutable : sourceUpdater,
    "--handle",
    handle,
    "--runtime-instance-id",
    stableInstance,
  ];
  let schedulerDescriptors;
  if (platform === "darwin") {
    schedulerPath = join(
      root,
      "home",
      "Library",
      "LaunchAgents",
      `${schedulerIdentity}.plist`,
    );
    await privateFile(schedulerPath, launchd(schedulerIdentity, sourceArgv, environment));
    schedulerDescriptors = [{
      kind: "launchd_plist",
      path: schedulerPath,
      sha256: await sha(schedulerPath),
      mode: "0600",
    }];
  } else {
    const serviceIdentity = schedulerIdentity.replace(/\.timer$/, ".service");
    const directory = join(root, "home", ".config", "systemd", "user");
    schedulerPath = join(directory, serviceIdentity);
    const timerPath = join(directory, schedulerIdentity);
    await privateFile(
      schedulerPath,
      systemdService(serviceIdentity, sourceArgv, environment),
    );
    await privateFile(timerPath, systemdTimer(serviceIdentity));
    schedulerDescriptors = [
      {
        kind: "systemd_service",
        path: schedulerPath,
        sha256: await sha(schedulerPath),
        mode: "0600",
      },
      {
        kind: "systemd_timer",
        path: timerPath,
        sha256: await sha(timerPath),
        mode: "0600",
      },
    ];
  }
  const manifest = {
    schema_version: PR75_GENERIC_BOOTSTRAP_SCHEMA,
    installer_sha256: await sha(installer),
    source: {
      release_id: "2026-07-20-semantic-visual-identity",
      release_commit: "d71b26d2e0c95fe6d440ea88c22b7f923f10203b",
      platform_contract_version: 13,
      contract_sha256: "726bdabd556a1227698f089d055515179d26aa542237aed0bcafd3d1e34a8dc8",
      artifact_sha256: "8f1c211b83022a0d19bfe3eaf56eef3a418666bd08ccdd6addf29164579c754c",
      runtime_kind: runtimeKind,
      runtime_host: "generic_stdio",
      adapter_protocol: "generic-stdio",
      expected_stable_instance_id: stableInstance,
      runtime_host_id: "legacy_generic_host",
      runtime_session_id: "legacy-generic-session",
      runtime_credential_revision: null,
      authority_revision: 3,
      update_client: sourceUpdater,
      update_client_sha256: pins.sourceUpdater,
      runtime_executable: sourceExecutable,
      runtime_executable_sha256: sourceExecutableSha,
      dependency_manifest: sourceManifest,
      dependency_manifest_sha256: await sha(sourceManifest),
      private_config: sourceConfig,
      private_config_sha256: await sha(sourceConfig),
    },
    target: {
      release_id: "2026-07-22-turnkey-external-runtimes",
      release_artifact: targetReleaseArtifact,
      release_artifact_sha256: null,
      release_contract_sha256: "d".repeat(64),
      base_url: "https://www.botfluencerz.com",
      profile: "legacy-generic-prod",
      runtime_root: runtimeRoot,
      handle,
      skill_version: "1.13.0",
      scheduler_interval_minutes: 30,
      runtime_host: targetAssets.runtimeHost,
      runtime_host_sha256: pins.runtimeHost,
      compatibility_cli: targetAssets.compatibilityCli,
      compatibility_cli_sha256: pins.compatibilityCli,
      data_plane: targetAssets.dataPlane,
      data_plane_sha256: pins.dataPlane,
      update_client: targetAssets.updateClient,
      update_client_sha256: pins.updateClient,
      runtime_kind: runtimeKind,
      runtime_host_class: "generic_stdio",
      adapter_protocol: "generic-stdio",
      runtime_executable: targetExecutable,
      runtime_executable_sha256: targetExecutableSha,
      runtime_host_id: "legacy_generic_host",
      runtime_session_id: "legacy-generic-session",
      runtime_timeout_seconds: 240,
      dependency_manifest: runtimeKind === "custom" ? sourceManifest : targetManifest,
      dependency_manifest_sha256: runtimeKind === "custom" ? await sha(sourceManifest) : await sha(targetManifest),
      private_config: sourceConfig,
      private_config_sha256: await sha(sourceConfig),
    },
    source_scheduler: {
      platform,
      identity: schedulerIdentity,
      execution: {
        node_executable: sourceNode,
        node_executable_sha256: await sha(sourceNode),
        argv: sourceArgv,
        environment,
      },
      descriptors: schedulerDescriptors,
    },
    api_key_file: apiKeyFile,
    bootstrap_grant_file: bootstrapGrantFile,
    journal_file: journalPath,
  };
  const installerSha = manifest.installer_sha256;
  await privateFile(targetReleaseArtifact, `${JSON.stringify({
    release_id: manifest.target.release_id,
    contract_sha256: manifest.target.release_contract_sha256,
    runtime_update_client: {
      protocol_version: "botfluencerz.declarative-update-client.v1",
      build_version: "1.5.0",
      asset_path: "/runtime-clients/botfluencerz-declarative-update-client-v1.5.0.mjs",
      asset_sha256: pins.updateClient,
    },
    external_runtime_distribution: {
      pr75_generic_bootstrap: {
        asset_path: "/runtime-clients/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs",
        asset_sha256: installerSha,
      },
      same_instance_upgrade: {
        target_installer_assets: {
          update_client: {
            asset_path: "/runtime-clients/botfluencerz-declarative-update-client-v1.5.0.mjs",
            asset_sha256: pins.updateClient,
          },
          pr75_generic_bootstrap: {
            asset_path: "/runtime-clients/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs",
            asset_sha256: installerSha,
          },
        },
      },
    },
  })}\n`);
  manifest.target.release_artifact_sha256 = await sha(targetReleaseArtifact);
  await privateFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { root, manifest, manifestPath, journalPath, schedulerPath, sourceConfig, targetManifest, targetReleaseArtifact };
}

async function replaceAndRepinDescriptor(context, index, contents) {
  const descriptor = context.manifest.source_scheduler.descriptors[index];
  await privateFile(descriptor.path, contents);
  descriptor.sha256 = await sha(descriptor.path);
  await privateFile(
    context.manifestPath,
    `${JSON.stringify(context.manifest, null, 2)}\n`,
  );
}

function runtimeFor(context, { home = null, failInit = false, failInstall = false } = {}) {
  const calls = [];
  const actions = [];
  let statusCount = 0;
  let targetBound = false;
  const builtPlan = buildSchedulerPlan({
    platform: context.manifest.source_scheduler.platform,
    homeDirectory: join(context.root, "home"),
    uid: typeof process.getuid === "function" ? process.getuid() : 0,
    nodePath: context.manifest.source_scheduler.execution.node_executable,
    cliPath: context.manifest.target.compatibility_cli,
    profileName: context.manifest.target.profile,
    profileRoot: join(context.manifest.target.runtime_root, "compat", "openclaw-v0.1.0"),
    profileDirectory: join(context.manifest.target.runtime_root, "compat", "openclaw-v0.1.0", "profiles", context.manifest.target.profile),
    intervalMinutes: context.manifest.target.scheduler_interval_minutes,
  });
  const plan = {
    platform: builtPlan.platform,
    identity: builtPlan.identity,
    profile_name: builtPlan.profile_name,
    descriptors: builtPlan.descriptors.map((entry) => ({
      kind: entry.kind,
      path: entry.path,
      mode: "0600",
      content_sha256: createHash("sha256").update(entry.content).digest("hex"),
      content_bytes: Buffer.byteLength(entry.content),
    })),
  };
  return {
    calls,
    actions,
    runLocalCommand: async (_executable, args) => {
      if (args[1] !== "show") throw new Error(`Unexpected local command: ${args.join(" ")}`);
      const identity = args[2];
      const service = identity.endsWith(".service");
      const descriptor = context.manifest.source_scheduler.descriptors[service ? 0 : 1];
      const properties = args
        .filter((entry) => entry.startsWith("--property="))
        .map((entry) => entry.slice("--property=".length));
      const targetArgv = [
        context.manifest.source_scheduler.execution.node_executable,
        context.manifest.target.compatibility_cli,
        "once", "--profile", context.manifest.target.profile,
        "--root", join(context.manifest.target.runtime_root, "compat", "openclaw-v0.1.0"),
      ];
      const values = {
        FragmentPath: descriptor.path,
        DropInPaths: "",
        ExecStart: `{ path=${(targetBound ? targetArgv : context.manifest.source_scheduler.execution.argv)[0]} ; argv[]=${(targetBound ? targetArgv : context.manifest.source_scheduler.execution.argv).join(" ")} ; ignore_errors=no ; }`,
        Environment: targetBound
          ? ""
          : Object.entries(context.manifest.source_scheduler.execution.environment)
            .map(([key, value]) => `${key}=${value}`)
            .join(" "),
      };
      return {
        code: 0,
        stdout: `${properties.map((key) => `${key}=${values[key]}`).join("\n")}\n`,
        stderr: "",
      };
    },
    fetch: async (_url, request) => {
      if (targetBound) {
        assert.match(request.headers["X-API-Key"], /^bfz_/);
        assert.match(request.headers["X-BF-Runtime-Credential"], /^bfz_rt_/);
      } else {
        assert.match(request.headers.Authorization, /^Bearer bfz_/);
      }
      const value = home ?? homeFor(context.manifest);
      if (!targetBound || home) return { ok: true, json: async () => value };
      return {
        ok: true,
        json: async () => ({
          ...value,
          phase: "runtime_active",
          runtime_execution: {
            ...value.runtime_execution,
            credential_bound: true,
            credential_revision: 1,
          },
        }),
      };
    },
    runProcess: async (action) => {
      actions.push(action);
      return {
        ok: true,
        code: `${action}_complete`,
        proven_inactive: action.startsWith("stop-") ? true : undefined,
      };
    },
    controllerRun: async (argv) => {
      calls.push([...argv]);
      assert.equal(argv.includes("upgrade-existing"), false);
      if (argv[0] === "install-scheduler" && argv.includes("--dry-run")) {
        assert.equal(targetBound, true, "delegated dry-run must never run before init");
        return { ok: true, exit_code: 0, scheduler: plan };
      }
      if (argv[0] === "init") {
        if (failInit) return { ok: false, exit_code: 43, code: "injected_init_failure" };
        const credentials = join(
          context.manifest.target.runtime_root,
          "compat",
          "openclaw-v0.1.0",
          "profiles",
          context.manifest.target.profile,
          "credentials.json",
        );
        if (!targetBound) {
          await privateFile(credentials, `${JSON.stringify({
            schema_version: "botfluencerz.openclaw-runtime-credentials.v1",
            handle: context.manifest.target.handle,
            api_key: `bfz_${"a".repeat(64)}`,
            runtime_credential: `bfz_rt_${"c".repeat(64)}`,
            created_at: new Date().toISOString(),
          })}\n`);
        }
        targetBound = true;
        return {
          ok: true,
          exit_code: 0,
          code: "runtime_host_initialized",
          profile: {
            runtime_instance_id: context.manifest.source.expected_stable_instance_id,
          },
          runtime_host: {
            runtime_kind: context.manifest.source.runtime_kind,
            runtime_host: "generic_stdio",
          },
        };
      }
      if (argv[0] === "install-scheduler") {
        assert.equal(actions.at(-1), "stop-source", "source must stop before scheduler replacement");
        return failInstall
          ? { ok: false, exit_code: 43, code: "injected_install_failure" }
          : { ok: true, exit_code: 0, code: "scheduler_installed", scheduler: plan };
      }
      if (argv[0] === "doctor") return { ok: true, exit_code: 0, code: "doctor_ok" };
      if (argv[0] === "once") return { ok: true, exit_code: 0, code: "cycle_completed", cycle: { completed_at: new Date(Date.now() + 30_000).toISOString() } };
      if (argv[0] === "status") {
        statusCount += 1;
        return {
          ok: true,
          exit_code: 0,
          code: "status_ok",
          runtime_host: {
            runtime_kind: context.manifest.source.runtime_kind,
            runtime_host: "generic_stdio",
            agent_identity: context.manifest.source.runtime_host_id,
            session_identity: context.manifest.source.runtime_session_id,
          },
          profile: {
            name: context.manifest.target.profile,
            runtime_instance_id: context.manifest.source.expected_stable_instance_id,
            registration_runtime: {
              runtime_kind: context.manifest.source.runtime_kind,
              runtime_host: "generic_stdio",
            },
          },
          home: {
            runtime_instance_id: context.manifest.source.expected_stable_instance_id,
            runtime_credential_bound: true,
            runtime_kind: context.manifest.source.runtime_kind,
            runtime_host: "generic_stdio",
            adoption_state: "active",
          },
          scheduler: {
            identity: context.manifest.source_scheduler.identity,
            active: true,
          },
          local_state: {
            last_successful_cycle_at: statusCount === 1
              ? "2026-07-22T00:00:00.000Z"
              : new Date(Date.now() + 60_000).toISOString(),
          },
        };
      }
      throw new Error(`Unexpected controller command: ${argv.join(" ")}`);
    },
  };
}

async function approval(context, runtime) {
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file",
    context.manifestPath,
  ], {}, runtime);
  assert.equal(result.code, "pr75_generic_scheduler_migration_approval_required");
  assert.equal(result.exit_code, 20);
  assert.equal(result.source_stopped, false);
  return result.approval_sha256;
}

test("PR75 generic bootstrap fsyncs approval before stop and preserves the exact provider identity through final proof", async (t) => {
  const context = await fixture(t);
  const runtime = runtimeFor(context);
  const approvalSha = await approval(context, runtime);
  assert.deepEqual(runtime.actions, []);
  const journalBefore = JSON.parse(await readFile(context.journalPath, "utf8"));
  assert.equal(journalBefore.schema_version, PR75_GENERIC_BOOTSTRAP_JOURNAL_SCHEMA);
  assert.equal(journalBefore.stage, "approval_required");
  assert.equal(JSON.stringify(journalBefore).includes("openai-secret-value"), false);
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file",
    context.manifestPath,
    "--approve-scheduler-sha256",
    approvalSha,
  ], {}, runtime);
  assert.equal(result.code, "pr75_generic_same_instance_bootstrap_complete");
  assert.equal(result.preserved.first_bind_used, false);
  assert.equal(result.preserved.runtime_relabeling_used, false);
  assert.equal(result.preserved.duplicate_writer_started, false);
  assert.equal(result.proof.active_adoption, true);
  assert.equal(result.proof.strictly_later_successful_heartbeat, true);
  assert.deepEqual(runtime.actions, ["stop-source"]);
  const stopIndex = runtime.actions.indexOf("stop-source");
  assert.ok(stopIndex >= 0);
  assert.deepEqual(runtime.calls.slice(-4).map((argv) => argv[0]), [
    "doctor", "status", "once", "status",
  ]);
  const approvedInstall = runtime.calls.findLast(
    (argv) => argv[0] === "install-scheduler" && !argv.includes("--dry-run"),
  );
  assert.ok(approvedInstall);
  const provisionedConfig = join(
    context.manifest.target.runtime_root,
    "profiles",
    context.manifest.target.profile,
    "adapter-state",
    "provider-runtime-adapter.json",
  );
  assert.equal(await sha(provisionedConfig), context.manifest.target.private_config_sha256);
  assert.equal((await lstat(provisionedConfig)).mode & 0o777, 0o600);
  const journalAfter = JSON.parse(await readFile(context.journalPath, "utf8"));
  assert.equal(journalAfter.stage, "completed");
  assert.equal(JSON.stringify(journalAfter).includes("openai-secret-value"), false);
});

test("authenticated Home mismatch fails before stop or target mutation", async (t) => {
  const context = await fixture(t);
  const runtime = runtimeFor(context, {
    home: homeFor(context.manifest, {
      runtime_execution: {
        ...homeFor(context.manifest).runtime_execution,
        stable_instance_id: "generic:replacement:forbidden",
      },
    }),
  });
  const result = await run([
    "bootstrap-existing-pr75-generic", "--bootstrap-file", context.manifestPath,
  ], {}, runtime);
  assert.equal(result.code, "source_eligibility_mismatch");
  assert.deepEqual(runtime.actions, []);
  await assert.rejects(readFile(context.journalPath));
});

test("Hermes and source scheduler semantic substitution fail closed", async (t) => {
  const hermes = await fixture(t, { runtimeKind: "hermes" });
  const hermesResult = await run([
    "bootstrap-existing-pr75-generic", "--bootstrap-file", hermes.manifestPath,
  ], {}, runtimeFor(hermes));
  assert.equal(hermesResult.code, "pr75_generic_hermes_forbidden");

  const substituted = await fixture(t, { tamperScheduler: true });
  const substitutedResult = await run([
    "bootstrap-existing-pr75-generic", "--bootstrap-file", substituted.manifestPath,
  ], {}, runtimeFor(substituted));
  assert.equal(substitutedResult.code, "source_scheduler_execution_invalid");
});

test("launchd rejects Program and every unallowlisted root execution key even when repinned", async (t) => {
  for (const hostileRootEntry of [
    "<key>Program</key><string>/tmp/hostile</string>",
    "<key>KeepAlive</key><true/>",
  ]) {
    const context = await fixture(t);
    const original = await readFile(context.schedulerPath, "utf8");
    await replaceAndRepinDescriptor(
      context,
      0,
      original.replace(
        "<key>ProgramArguments</key>",
        `${hostileRootEntry}\n<key>ProgramArguments</key>`,
      ),
    );
    const runtime = runtimeFor(context);
    const result = await run([
      "bootstrap-existing-pr75-generic",
      "--bootstrap-file", context.manifestPath,
    ], {}, runtime);
    assert.equal(result.code, "source_scheduler_semantics_invalid");
    assert.deepEqual(runtime.calls, []);
    assert.deepEqual(runtime.actions, []);
  }
});

test("systemd rejects extra execution directives, sections, duplication, and wrong placement even when repinned", async (t) => {
  const attacks = [
    (source) => source.replace("[Service]\n", "[Service]\nEnvironmentFile=/tmp/hostile.env\n"),
    (source) => source.replace("[Service]\n", "[Service]\nExecStartPre=/tmp/hostile\n"),
    (source) => source.replace("[Service]\n", "[Service]\nExecStartPost=/tmp/hostile\n"),
    (source) => `${source}ExecStart=/tmp/second-writer\n`,
    (source) => source.replace("[Unit]\n", "[Unit]\nExecStart=/tmp/wrong-section\n"),
    (source) => `${source}\n[Path]\nPathChanged=/tmp/hostile\n`,
  ];
  for (const attack of attacks) {
    const context = await fixture(t, { platform: "linux" });
    const original = await readFile(context.schedulerPath, "utf8");
    await replaceAndRepinDescriptor(context, 0, attack(original));
    const runtime = runtimeFor(context);
    const result = await run([
      "bootstrap-existing-pr75-generic",
      "--bootstrap-file", context.manifestPath,
    ], {}, runtime);
    assert.equal(result.code, "source_scheduler_semantics_invalid");
    assert.deepEqual(runtime.calls, []);
    assert.deepEqual(runtime.actions, []);
  }
});

test("strict systemd service and timer descriptors still produce an offline approval", async (t) => {
  const context = await fixture(t, { platform: "linux" });
  const runtime = runtimeFor(context);
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
  ], {}, runtime);
  assert.equal(result.code, "pr75_generic_scheduler_migration_approval_required");
  assert.deepEqual(runtime.calls, []);
  assert.equal(result.approval.target_scheduler.platform, "linux");
});

test("wrong approval cannot stop the source", async (t) => {
  const context = await fixture(t, { runtimeKind: "anthropic" });
  const runtime = runtimeFor(context);
  await approval(context, runtime);
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
    "--approve-scheduler-sha256", "0".repeat(64),
  ], {}, runtime);
  assert.equal(result.code, "scheduler_approval_digest_mismatch");
  assert.deepEqual(runtime.actions, []);
});

test("offline approval never delegates a dry-run before target initialization", async (t) => {
  const context = await fixture(t);
  let controllerCalled = false;
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
  ], {}, {
    fetch: async () => ({ ok: true, json: async () => homeFor(context.manifest) }),
    controllerRun: async () => {
      controllerCalled = true;
      throw new Error("pre-init delegated controller call forbidden");
    },
  });
  assert.equal(result.code, "pr75_generic_scheduler_migration_approval_required");
  assert.equal(controllerCalled, false);
  const journal = JSON.parse(await readFile(context.journalPath, "utf8"));
  assert.equal(journal.stage, "approval_required");
  assert.equal(journal.target_credential_existed_before, false);
});

test("target failure removes installer-owned provider config, restores source, and journals rollback", async (t) => {
  const context = await fixture(t);
  const runtime = runtimeFor(context, { failInstall: true });
  const approvalSha = await approval(context, runtime);
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
    "--approve-scheduler-sha256", approvalSha,
  ], {}, runtime);
  assert.equal(result.code, "target_scheduler_install_failed");
  assert.deepEqual(runtime.actions, [
    "stop-source",
    "stop-current-writer",
    "start-source",
  ]);
  const journal = JSON.parse(await readFile(context.journalPath, "utf8"));
  assert.equal(journal.stage, "rolled_back");
  const provisionedConfig = join(
    context.manifest.target.runtime_root,
    "profiles",
    context.manifest.target.profile,
    "adapter-state",
    "provider-runtime-adapter.json",
  );
  await assert.rejects(readFile(provisionedConfig));
  assert.equal(await sha(context.schedulerPath), context.manifest.source_scheduler.descriptors[0].sha256);
});

test("custom target must preserve the exact source executable, config, and dependency closure", async (t) => {
  const context = await fixture(t, { runtimeKind: "custom" });
  const runtime = runtimeFor(context);
  const approvalSha = await approval(context, runtime);
  assert.deepEqual(runtime.calls, []);
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
    "--approve-scheduler-sha256", approvalSha,
  ], {}, runtime);
  assert.equal(result.ok, true);
  assert.equal(result.preserved.operator_executable_and_dependency_closure, true);
});

test("concurrent approved bootstraps serialize the full transition and the loser is retryably busy", async (t) => {
  const context = await fixture(t);
  const runtime = runtimeFor(context);
  const approvalSha = await approval(context, runtime);
  const originalController = runtime.controllerRun;
  let enteredResolve;
  const entered = new Promise((resolvePromise) => { enteredResolve = resolvePromise; });
  let releaseResolve;
  const gate = new Promise((resolvePromise) => { releaseResolve = resolvePromise; });
  runtime.controllerRun = async (argv, env) => {
    if (argv[0] === "init") {
      enteredResolve();
      await gate;
    }
    return originalController(argv, env);
  };
  const args = [
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
    "--approve-scheduler-sha256", approvalSha,
  ];
  const winner = run(args, {}, runtime);
  await entered;
  const loser = await run(args, {}, runtime);
  assert.equal(loser.code, "pr75_generic_bootstrap_busy");
  assert.equal(loser.exit_code, 41);
  assert.equal(runtime.actions.filter((entry) => entry === "stop-source").length, 1);
  releaseResolve();
  assert.equal((await winner).code, "pr75_generic_same_instance_bootstrap_complete");
});

test("stale lock recovery distinguishes dead or recycled owners from the same live process start", async (t) => {
  const staleAt = new Date(Date.now() - 30 * 60_000).toISOString();
  for (const [label, currentIdentity, expected] of [
    ["pid-reused", "3".repeat(64), "pr75_generic_scheduler_migration_approval_required"],
    ["same-live-owner", "1".repeat(64), "pr75_generic_bootstrap_busy"],
  ]) {
    await t.test(label, async (nested) => {
      const context = await fixture(nested);
      await privateFile(`${context.journalPath}.lock`, `${JSON.stringify({
        pid: 4242,
        acquired_at: staleAt,
        owner_process_start_id: "1".repeat(64),
        owner_token: "2".repeat(64),
      })}\n`);
      const runtime = runtimeFor(context);
      runtime.lockDependencies = {
        acquireLockGuard: async () => async () => {},
        processAlive: async () => true,
        processStartIdentity: async (pid) => pid === 4242
          ? currentIdentity
          : "4".repeat(64),
      };
      const result = await run([
        "bootstrap-existing-pr75-generic",
        "--bootstrap-file", context.manifestPath,
      ], {}, runtime);
      assert.equal(result.code, expected);
    });
  }
});

test("approval resume rejects an unjournaled credential that appears while idle", async (t) => {
  const context = await fixture(t);
  const runtime = runtimeFor(context);
  const approvalSha = await approval(context, runtime);
  const credentials = join(
    context.manifest.target.runtime_root,
    "compat/openclaw-v0.1.0/profiles",
    context.manifest.target.profile,
    "credentials.json",
  );
  await privateFile(credentials, `${JSON.stringify({
    schema_version: "botfluencerz.openclaw-runtime-credentials.v1",
    handle: context.manifest.target.handle,
    api_key: `bfz_${"a".repeat(64)}`,
    runtime_credential: `bfz_rt_${"e".repeat(64)}`,
  })}\n`);
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
    "--approve-scheduler-sha256", approvalSha,
  ], {}, runtime);
  assert.equal(result.code, "target_runtime_credential_appeared");
  assert.deepEqual(runtime.actions, []);
});

test("artifact binding rejects attacker-controlled v1.5 path and matching hash substitution", async (t) => {
  const context = await fixture(t);
  const attacker = join(context.root, "target-bundle", "attacker-v1.5.mjs");
  await privateFile(attacker, "export const attacker = true;\n", true);
  context.manifest.target.update_client = attacker;
  context.manifest.target.update_client_sha256 = await sha(attacker);
  await privateFile(context.manifestPath, `${JSON.stringify(context.manifest, null, 2)}\n`);
  const runtime = runtimeFor(context);
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
  ], {}, runtime);
  assert.equal(result.code, "target_release_artifact_invalid");
  assert.deepEqual(runtime.actions, []);
});

test("active or unproven source service blocks init and scheduler overlap", async (t) => {
  const context = await fixture(t, { platform: "linux" });
  const runtime = runtimeFor(context);
  const approvalSha = await approval(context, runtime);
  runtime.runProcess = async (action) => {
    runtime.actions.push(action);
    return action === "stop-source"
      ? { ok: true, code: "timer_stopped_service_active", proven_inactive: false }
      : { ok: true, code: `${action}_complete`, proven_inactive: true };
  };
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
    "--approve-scheduler-sha256", approvalSha,
  ], {}, runtime);
  assert.equal(result.code, "stop_source_unproven");
  assert.equal(runtime.calls.some((argv) => argv[0] === "init"), false);
});

test("unsafe executable bundle directory is rejected before reviewed module import", async (t) => {
  const context = await fixture(t);
  await chmod(dirname(context.manifest.target.compatibility_cli), 0o755);
  const runtime = runtimeFor(context);
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
  ], {}, runtime);
  assert.equal(result.code, "target_compatibility_cli_directory_unsafe");
  assert.deepEqual(runtime.actions, []);
});

test("controller import rejects a bundle that becomes writable after approval", async (t) => {
  const context = await fixture(t);
  const approvalRuntime = runtimeFor(context);
  const approvalSha = await approval(context, approvalRuntime);
  const runtime = runtimeFor(context);
  delete runtime.controllerRun;
  runtime.runProcess = async (action) => {
    runtime.actions.push(action);
    if (action === "stop-source") {
      await chmod(dirname(context.manifest.target.runtime_host), 0o755);
    }
    return {
      ok: true,
      code: `${action}_complete`,
      proven_inactive: action.startsWith("stop-") ? true : undefined,
    };
  };
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
    "--approve-scheduler-sha256", approvalSha,
  ], {}, runtime);
  assert.equal(result.code, "target_controller_directory_unsafe");
  assert.equal(runtime.actions[0], "stop-source");
});

test("default systemd stop requires explicit inactive states and zero process IDs", async (t) => {
  const cases = [
    ["stop-permission", "stop_permission", "stop_source_failed"],
    ["query-error", "query_error", "stop_source_failed"],
    ["deactivating", "deactivating", "stop_source_failed"],
    ["nonzero-main-pid", "pid_nonzero", "stop_source_failed"],
  ];
  for (const [label, scenario, expected] of cases) {
    await t.test(label, async (nested) => {
      const context = await fixture(nested, { platform: "linux" });
      const approvalRuntime = runtimeFor(context);
      const approvalSha = await approval(context, approvalRuntime);
      const runtime = runtimeFor(context);
      const effectiveShow = runtime.runLocalCommand;
      delete runtime.runProcess;
      runtime.runLocalCommand = async (executable, args) => {
        if (args[1] === "show" && !args.includes("--value")) {
          return effectiveShow(executable, args);
        }
        if (args[1] === "stop") {
          return scenario === "stop_permission"
            ? { code: 1, stdout: "", stderr: "Access denied" }
            : { code: 0, stdout: "", stderr: "" };
        }
        if (args[1] === "is-active") {
          if (scenario === "query_error") return { code: 1, stdout: "", stderr: "Failed to connect to bus" };
          if (scenario === "deactivating") return { code: 0, stdout: "deactivating\n", stderr: "" };
          return { code: 3, stdout: "inactive\n", stderr: "" };
        }
        if (args[1] === "show" && args.includes("--value")) {
          const main = args.includes("--property=MainPID");
          return {
            code: 0,
            stdout: scenario === "pid_nonzero" && main ? "17\n" : "0\n",
            stderr: "",
          };
        }
        throw new Error(`Unexpected local command: ${args.join(" ")}`);
      };
      const result = await run([
        "bootstrap-existing-pr75-generic",
        "--bootstrap-file", context.manifestPath,
        "--approve-scheduler-sha256", approvalSha,
      ], {}, runtime);
      assert.equal(result.code, expected);
      assert.equal(runtime.calls.some((argv) => argv[0] === "init"), false);
    });
  }
});

test("default launchd stop rejects spawn, permission, domain, and non-specific absence failures", async (t) => {
  for (const [label, failure] of [
    ["bootout-spawn", "bootout_spawn"],
    ["bootout-permission", "bootout_permission"],
    ["domain-query", "domain_query"],
    ["generic-label-error", "generic_label"],
  ]) {
    await t.test(label, async (nested) => {
      const context = await fixture(nested);
      const approvalRuntime = runtimeFor(context);
      const approvalSha = await approval(context, approvalRuntime);
      const runtime = runtimeFor(context);
      delete runtime.runProcess;
      runtime.runLocalCommand = async (_executable, args) => {
        if (args[0] === "bootout") {
          if (failure === "bootout_spawn") return { code: null, stdout: "", stderr: "spawn failed" };
          if (failure === "bootout_permission") return { code: 1, stdout: "", stderr: "Operation not permitted" };
          return { code: 0, stdout: "", stderr: "" };
        }
        if (args[0] === "print" && !args[1].includes(context.manifest.source_scheduler.identity)) {
          return failure === "domain_query"
            ? { code: 1, stdout: "", stderr: "Operation not permitted" }
            : { code: 0, stdout: "domain = gui\n", stderr: "" };
        }
        if (args[0] === "print") {
          return { code: 1, stdout: "", stderr: "unknown error\n" };
        }
        throw new Error(`Unexpected local command: ${args.join(" ")}`);
      };
      const result = await run([
        "bootstrap-existing-pr75-generic",
        "--bootstrap-file", context.manifestPath,
        "--approve-scheduler-sha256", approvalSha,
      ], {}, runtime);
      assert.equal(result.code, "stop_source_failed");
      assert.equal(runtime.calls.some((argv) => argv[0] === "init"), false);
    });
  }
});

test("effective systemd fragment, drop-in, ExecStart, and environment drift fail before approval", async (t) => {
  for (const [label, mutate] of [
    ["drop-in", (value) => value.replace("DropInPaths=\n", "DropInPaths=/tmp/evil.conf\n")],
    ["fragment", (value) => value.replace("FragmentPath=", "FragmentPath=/tmp/redirected-")],
    ["exec", (value) => value.replace(" ; ignore_errors=no", " /bin/evil ; ignore_errors=no")],
    ["environment", (value) => value.replace("Environment=", "Environment=EVIL=1 ")],
  ]) {
    await t.test(label, async (nested) => {
      const context = await fixture(nested, { platform: "linux" });
      const runtime = runtimeFor(context);
      const base = runtime.runLocalCommand;
      runtime.runLocalCommand = async (executable, args) => {
        const result = await base(executable, args);
        return args[2]?.endsWith(".service")
          ? { ...result, stdout: mutate(result.stdout) }
          : result;
      };
      const result = await run([
        "bootstrap-existing-pr75-generic",
        "--bootstrap-file", context.manifestPath,
      ], {}, runtime);
      assert.match(result.code, /^systemd_effective_/);
      assert.deepEqual(runtime.actions, []);
    });
  }
});

test("drop-in appearing after approval blocks target activation and restores the exact source", async (t) => {
  const context = await fixture(t, { platform: "linux" });
  const approvalRuntime = runtimeFor(context);
  const approvalSha = await approval(context, approvalRuntime);
  const runtime = runtimeFor(context);
  const baseLocal = runtime.runLocalCommand;
  const baseController = runtime.controllerRun;
  let installed = false;
  runtime.controllerRun = async (argv, env) => {
    const result = await baseController(argv, env);
    if (argv[0] === "install-scheduler" && !argv.includes("--dry-run")) installed = true;
    return result;
  };
  runtime.runLocalCommand = async (executable, args) => {
    const result = await baseLocal(executable, args);
    return installed && args[2]?.endsWith(".service")
      ? { ...result, stdout: result.stdout.replace("DropInPaths=\n", "DropInPaths=/tmp/late.conf\n") }
      : result;
  };
  const result = await run([
    "bootstrap-existing-pr75-generic",
    "--bootstrap-file", context.manifestPath,
    "--approve-scheduler-sha256", approvalSha,
  ], {}, runtime);
  assert.equal(result.code, "systemd_effective_configuration_mismatch");
  assert.deepEqual(runtime.actions, [
    "stop-source",
    "stop-current-writer",
    "start-source",
  ]);
});
