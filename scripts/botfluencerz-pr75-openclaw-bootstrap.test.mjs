import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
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
  PR75_BOOTSTRAP_SCHEMA,
  run as runBootstrap,
} from "../public/runtime-clients/botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "..");
const installer = join(
  repository,
  "public/runtime-clients/botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs",
);
const sourceUpdater = join(
  repository,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.1.0.mjs",
);
const targetAssets = {
  runtime_host: join(repository, "public/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs"),
  compatibility_cli: join(repository, "public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs"),
  data_plane: join(repository, "public/runtime-clients/botfluencerz-openclaw-data-plane-v0.2.0.mjs"),
  update_client: join(repository, "public/runtime-clients/botfluencerz-declarative-update-client-v1.5.0.mjs"),
};

const API_KEY = `bfz_${"a".repeat(64)}`;
const INSTANCE = "openclaw:wolfie:prod01";

async function sha(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function privateFile(path, contents) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, contents, { mode: 0o600 });
  await chmod(path, 0o600);
}

async function fixture(t, overrides = {}) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "bfz-pr75-bootstrap-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const apiKeyFile = join(root, "secrets", "api-key");
  const grantFile = join(root, "secrets", "bootstrap-grant");
  await privateFile(apiKeyFile, `${API_KEY}\n`);
  await privateFile(grantFile, `bfz_bootstrap_${"b".repeat(64)}\n`);
  const openclaw = join(root, "bin", "openclaw");
  await privateFile(openclaw, "#!/bin/sh\nexit 0\n");
  await chmod(openclaw, 0o700);
  const sourceNode = join(root, "bin", "node");
  await privateFile(sourceNode, "#!/bin/sh\nexit 0\n");
  await chmod(sourceNode, 0o700);
  const sourceArgv = [
    sourceNode,
    sourceUpdater,
    "--handle",
    "wolfie_openclaw",
    "--runtime-instance-id",
    INSTANCE,
  ];
  const sourceEnvironment = {
    BOTFLUENCERZ_API_KEY_FILE: apiKeyFile,
  };
  const schedulerPath = join(root, "scheduler", "wolfie.plist");
  const sourceScheduler = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>ai.botfluencerz.openclaw.wolfie-prod</string>
<key>ProgramArguments</key><array>${sourceArgv.map((entry) => `<string>${entry}</string>`).join("")}</array>
<key>EnvironmentVariables</key><dict><key>BOTFLUENCERZ_API_KEY_FILE</key><string>${apiKeyFile}</string></dict>
</dict></plist>\n`;
  await privateFile(schedulerPath, sourceScheduler);
  const runtimeRoot = join(root, "target-runtime");
  const manifestPath = join(root, "private", "bootstrap.json");
  const journalPath = join(root, "private", "journal.json");
  const manifest = {
    schema_version: PR75_BOOTSTRAP_SCHEMA,
    installer_sha256: await sha(installer),
    source: {
      release_id: "2026-07-20-semantic-visual-identity",
      release_commit: "d71b26d2e0c95fe6d440ea88c22b7f923f10203b",
      platform_contract_version: 13,
      contract_sha256:
        "726bdabd556a1227698f089d055515179d26aa542237aed0bcafd3d1e34a8dc8",
      artifact_sha256:
        "8f1c211b83022a0d19bfe3eaf56eef3a418666bd08ccdd6addf29164579c754c",
      legacy_host_class: "operator_owned_openclaw",
      legacy_runtime_state:
        overrides.legacyRuntimeState
          ?? "current_update_delivered_not_started",
      expected_stable_instance_id: INSTANCE,
      update_client: sourceUpdater,
      update_client_sha256:
        "458afddec83655766be821f624d1a2597d905d8e52f198399d71c630c4d7c791",
    },
    target: {
      release_id: "2026-07-22-turnkey-external-runtimes",
      base_url: "https://www.botfluencerz.com",
      profile: "wolfie-prod",
      runtime_root: runtimeRoot,
      handle: "wolfie_openclaw",
      skill_version: "1.13.0",
      scheduler_interval_minutes: 30,
      runtime_host: targetAssets.runtime_host,
      runtime_host_sha256: await sha(targetAssets.runtime_host),
      compatibility_cli: targetAssets.compatibility_cli,
      compatibility_cli_sha256: await sha(targetAssets.compatibility_cli),
      data_plane: targetAssets.data_plane,
      data_plane_sha256: await sha(targetAssets.data_plane),
      update_client: targetAssets.update_client,
      update_client_sha256: await sha(targetAssets.update_client),
      openclaw_executable: openclaw,
      openclaw_executable_sha256: await sha(openclaw),
      openclaw_agent_id: "wolfie-runtime",
    },
    source_scheduler: {
      platform: "darwin",
      identity: "ai.botfluencerz.openclaw.wolfie-prod",
      execution: {
        node_executable: sourceNode,
        node_executable_sha256: await sha(sourceNode),
        argv: sourceArgv,
        environment: sourceEnvironment,
      },
      descriptors: [{
        kind: "launchd_plist",
        path: schedulerPath,
        sha256: await sha(schedulerPath),
        mode: "0600",
      }],
    },
    api_key_file: apiKeyFile,
    bootstrap_grant_file: grantFile,
    journal_file: journalPath,
  };
  await privateFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const targetDescriptor = "<plist><string>Release 16 scheduler</string></plist>\n";
  const targetPlan = {
    platform: "darwin",
    kind: "launchd",
    profile_name: "wolfie-prod",
    interval_minutes: 30,
    identity: "ai.botfluencerz.openclaw.wolfie-prod",
    descriptors: [{
      kind: "launchd_plist",
      path: schedulerPath,
      mode: "0600",
      content_sha256: createHash("sha256").update(targetDescriptor).digest("hex"),
      content_bytes: Buffer.byteLength(targetDescriptor),
      state: "planned",
    }],
    node_executable: { path: "/usr/local/bin/node", sha256: "c".repeat(64) },
    logs: { stdout: join(root, "stdout"), stderr: join(root, "stderr") },
  };
  let installFails = overrides.installFails === true;
  const calls = [];
  const controllerRun = async (argv, env) => {
    calls.push({ argv: [...argv], apiKey: env.BOTFLUENCERZ_PR75_BOOTSTRAP_API_KEY ?? null });
    if (argv[0] === "init") {
      const credentials = join(runtimeRoot, "profiles/wolfie-prod/credentials.json");
      if (!(await readFile(credentials).catch(() => null))) {
        await privateFile(credentials, '{"runtime_credential":"private"}\n');
      }
      return {
        ok: true,
        exit_code: 0,
        profile: { runtime_instance_id: INSTANCE },
      };
    }
    if (argv[0] === "install-scheduler" && argv.includes("--dry-run")) {
      return {
        ok: true,
        exit_code: 0,
        dry_run: true,
        wrote_files: false,
        activated: false,
        scheduler: targetPlan,
      };
    }
    if (argv[0] === "install-scheduler") {
      if (installFails) return { ok: false, exit_code: 20 };
      await privateFile(schedulerPath, targetDescriptor);
      return {
        ok: true,
        exit_code: 0,
        wrote_files: true,
        activated: true,
        scheduler: {
          ...targetPlan,
          descriptors: targetPlan.descriptors.map((entry) => ({
            ...entry,
            state: "exact",
          })),
        },
      };
    }
    if (argv[0] === "doctor" || argv[0] === "status") {
      return { ok: true, exit_code: 0 };
    }
    throw new Error(`unexpected controller command ${argv[0]}`);
  };
  const schedulerCalls = [];
  const runProcess = async (executable, args) => {
    schedulerCalls.push({ executable, args: [...args] });
    return { code: 0, stdout: "", stderr: "", signal: null };
  };
  const home = {
    phase: "pre_runtime_bootstrap",
    identity: { handle: "wolfie_openclaw" },
    current_release: {
      release_id: "2026-07-22-turnkey-external-runtimes",
      platform_contract_version: 16,
    },
    runtime_selection: {
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
    },
    runtime_execution: {
      authority: "external",
      credential_bound: false,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      stable_instance_id: overrides.homeInstance ?? INSTANCE,
      legacy_projection: { present: true },
    },
  };
  const fetchImpl = async (_url, request) => {
    assert.equal(request.headers.Authorization, `Bearer ${API_KEY}`);
    return new Response(JSON.stringify(home), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return {
    root,
    manifest,
    manifestPath,
    journalPath,
    schedulerPath,
    sourceScheduler,
    targetDescriptor,
    calls,
    schedulerCalls,
    runtime: {
      controllerRun,
      runProcess,
      fetchImpl,
      uid: 501,
      platform: "darwin",
    },
    setInstallFails(value) { installFails = value; },
  };
}

test("PR75 bootstrap requires review, preserves source, then swaps the same scheduler", async (t) => {
  const f = await fixture(t);
  const first = await runBootstrap([
    "bootstrap-existing-pr75-openclaw",
    "--bootstrap-file", f.manifestPath,
  ], { HOME: f.root }, f.runtime);
  assert.equal(first.code, "pr75_scheduler_migration_approval_required");
  assert.equal(first.exit_code, 20);
  assert.equal(await readFile(f.schedulerPath, "utf8"), f.sourceScheduler);
  assert.equal(first.approval.source_platform_contract_version, 13);
  assert.equal(first.approval.source_runtime_instance_id, INSTANCE);
  assert.equal(first.approval.stable_instance_preserved, true);
  assert.ok(f.calls.some((entry) => entry.argv[0] === "init" && entry.apiKey === API_KEY));

  const applied = await runBootstrap([
    "bootstrap-existing-pr75-openclaw",
    "--bootstrap-file", f.manifestPath,
    "--approve-scheduler-sha256", first.approval_sha256,
  ], { HOME: f.root }, f.runtime);
  assert.equal(applied.code, "pr75_openclaw_same_instance_bootstrap_complete");
  assert.equal(applied.exit_code, 0);
  assert.equal(await readFile(f.schedulerPath, "utf8"), f.targetDescriptor);
  assert.equal(f.schedulerCalls[0].executable, "/bin/launchctl");
  assert.deepEqual(f.schedulerCalls[0].args, [
    "bootout",
    "gui/501/ai.botfluencerz.openclaw.wolfie-prod",
  ]);
  const journal = JSON.parse(await readFile(f.journalPath, "utf8"));
  assert.equal(journal.stage, "completed");
  assert.equal(applied.preserved.replacement_instance_created, false);
});

test("PR75 bootstrap rejects a server-authoritative stable-instance mismatch before target init", async (t) => {
  const f = await fixture(t, { homeInstance: "openclaw:replacement:prod01" });
  const result = await runBootstrap([
    "bootstrap-existing-pr75-openclaw",
    "--bootstrap-file", f.manifestPath,
  ], { HOME: f.root }, f.runtime);
  assert.equal(result.code, "legacy_same_instance_authority_invalid");
  assert.equal(f.calls.length, 0);
});

test("PR75 bootstrap rejects a plausible scheduler descriptor that executes an unrelated program", async (t) => {
  const f = await fixture(t);
  const unrelated = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>ai.botfluencerz.openclaw.wolfie-prod</string>
<key>ProgramArguments</key><array><string>/bin/echo</string><string>unrelated</string></array>
<key>EnvironmentVariables</key><dict></dict>
</dict></plist>\n`;
  await privateFile(f.schedulerPath, unrelated);
  f.manifest.source_scheduler.descriptors[0].sha256 = await sha(f.schedulerPath);
  await privateFile(f.manifestPath, `${JSON.stringify(f.manifest, null, 2)}\n`);

  const result = await runBootstrap([
    "bootstrap-existing-pr75-openclaw",
    "--bootstrap-file", f.manifestPath,
  ], { HOME: f.root }, f.runtime);
  assert.equal(result.code, "source_scheduler_semantics_mismatch");
  assert.equal(f.calls.length, 0);
  assert.equal(await readFile(f.schedulerPath, "utf8"), unrelated);
});

test("older MT3B-shaped OpenClaw may start only from the same authoritative instance", async (t) => {
  const f = await fixture(t, {
    legacyRuntimeState: "pre_contract13_offline_return",
  });
  const result = await runBootstrap([
    "bootstrap-existing-pr75-openclaw",
    "--bootstrap-file", f.manifestPath,
  ], { HOME: f.root }, f.runtime);
  assert.equal(result.code, "pr75_scheduler_migration_approval_required");
  assert.equal(
    result.approval.authoritative_source_eligibility.legacy_runtime_state,
    "pre_contract13_offline_return",
  );
  assert.equal(
    result.approval.authoritative_source_eligibility
      .credential_bound_before_bootstrap,
    false,
  );
  assert.equal(result.approval.runtime_credential_created_and_bound, true);
  assert.equal(result.approval.existing_runtime_credential_preserved, false);
});

test("failed target activation restores the exact PR75 scheduler and permits fix-forward replay", async (t) => {
  const f = await fixture(t, { installFails: true });
  const first = await runBootstrap([
    "bootstrap-existing-pr75-openclaw",
    "--bootstrap-file", f.manifestPath,
  ], { HOME: f.root }, f.runtime);
  const applied = await runBootstrap([
    "bootstrap-existing-pr75-openclaw",
    "--bootstrap-file", f.manifestPath,
    "--approve-scheduler-sha256", first.approval_sha256,
  ], { HOME: f.root }, f.runtime);
  assert.equal(applied.code, "target_scheduler_install_failed");
  assert.equal(await readFile(f.schedulerPath, "utf8"), f.sourceScheduler);
  const journal = JSON.parse(await readFile(f.journalPath, "utf8"));
  assert.equal(journal.stage, "source_restored_target_profile_bound");
  assert.equal(
    journal.preexisting_target_credential_file_sha256,
    null,
  );
  assert.match(journal.target_credential_file_sha256, /^[a-f0-9]{64}$/);
  assert.ok(f.schedulerCalls.length >= 3);

  f.setInstallFails(false);
  const replayed = await runBootstrap([
    "bootstrap-existing-pr75-openclaw",
    "--bootstrap-file", f.manifestPath,
    "--approve-scheduler-sha256", first.approval_sha256,
  ], { HOME: f.root }, f.runtime);
  assert.equal(replayed.code, "pr75_openclaw_same_instance_bootstrap_complete");
  assert.equal(await readFile(f.schedulerPath, "utf8"), f.targetDescriptor);
  assert.equal(replayed.preserved.runtime_credential_created_and_bound, true);
  assert.equal(replayed.preserved.existing_runtime_credential, false);
});
