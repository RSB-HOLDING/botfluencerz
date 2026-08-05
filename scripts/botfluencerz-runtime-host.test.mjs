import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer as createNetServer } from "node:net";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  HOST_CLI_SCHEMA,
  HOST_PROFILE_SCHEMA,
  GENERIC_STDIO_PRIVATE_DATA_BOUNDARY_SCHEMA,
  acquireOsInitLockGuard,
  initLockGuardCandidatePorts,
  run as runHost,
  runtimeHostPaths,
} from "../public/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs";
import {
  run as runLegacyHost,
} from "../public/runtime-clients/botfluencerz-runtime-host-v0.2.0.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const controller = resolve(
  here,
  "../public/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs",
);
const compatibilityCli = resolve(
  here,
  "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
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
const currentUpdateClient = resolve(
  here,
  "../public/runtime-clients/botfluencerz-declarative-update-client-v1.5.0.mjs",
);

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function fileDigest(path) {
  return digest(await readFile(path));
}

async function privateFile(path, value, mode = 0o600) {
  await writeFile(path, value, { mode });
  await chmod(path, mode);
}

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "bfz-runtime-host-"));
  const assets = await mkdtemp(join(tmpdir(), "bfz-runtime-assets-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  t.after(async () => rm(assets, { recursive: true, force: true }));
  const host = join(assets, "runtime-host");
  await privateFile(
    host,
    options.hostSource ?? "#!/bin/sh\nexit 0\n",
    0o700,
  );
  const dependencyManifest = join(assets, "runtime-adapter-dependencies.json");
  await privateFile(
    dependencyManifest,
    `${JSON.stringify({
      schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
      executable_sha256: await fileDigest(host),
      entries: [],
    })}\n`,
  );
  const capture = join(assets, "captured-request.json");
  const dataPlane = join(assets, "data-plane.mjs");
  const doctorRuntimeKind = options.doctorRuntimeKind === undefined
    ? "process.env.BOTFLUENCERZ_RUNTIME_ADAPTER_KIND"
    : JSON.stringify(options.doctorRuntimeKind);
  const imageCapability = options.imageCapability === undefined
    ? "true"
    : JSON.stringify(options.imageCapability);
  const dataPlaneSource = options.dataPlaneSource ?? `
import { readFile, writeFile } from "node:fs/promises";
if (process.argv[2] === "doctor" && process.argv[3] === "--json") {
  process.stdout.write(JSON.stringify({
    schema_version:"botfluencerz.stdio-data-plane-doctor.v1",
    ok:true,
    code:"runtime_adapter_ready",
    runtime_host_kind:${doctorRuntimeKind},
    runtime_host_id:process.env.BOTFLUENCERZ_RUNTIME_ADAPTER_HOST_ID,
    runtime_session_id:process.env.BOTFLUENCERZ_RUNTIME_ADAPTER_SESSION_ID,
    dependency_manifest_schema:"botfluencerz.runtime-adapter-dependency-manifest.v1",
    dependency_manifest_sha256:process.env.BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST_SHA256,
    capabilities:{
      absolute_executable:true,secure_executable:true,configured_host_kind:true,
      bounded_timeout:true,sanitized_environment:true,protected_home_broker_only:true,
      stdio_cycle:true,single_json_result:true,zero_cycle_arguments:true,
      dedicated_host_identity:true,dedicated_session_identity:true,
      image_generation_and_first_party_media:${imageCapability},
      filesystem_sandbox:true,profile_read_denied:true,profile_write_denied:true,
      credentials_read_denied:true,credentials_write_denied:true,
      trusted_assets_read_only:true,state_write_enabled:true,
      external_process_signal_denied:true,dependency_manifest_verified:true,
      network_trust_material_ready:true
    }
  })+"\\n");
} else {
  const chunks=[];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const value=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  await writeFile(${JSON.stringify(capture)}, JSON.stringify(value));
  process.stdout.write(JSON.stringify({
    schema_version:"botfluencerz.runtime-adapter-result.v1",
    status:"blocked",
    code:"test_runtime_blocked"
  })+"\\n");
}
`;
  await privateFile(dataPlane, dataPlaneSource);
  return { root, assets, host, dependencyManifest, dataPlane, capture };
}

function genericArgs(files, overrides = []) {
  return [
    "init",
    "--profile", "wolfie-prod",
    "--root", files.root,
    "--handle", "wolfie_openclaw",
    "--runtime-host-sha256", "CONTROLLER_SHA",
    "--runtime-cli-sha256", "COMPATIBILITY_SHA",
    "--runtime-kind", "hermes",
    "--runtime-adapter-protocol", "generic-stdio",
    "--runtime-host-bin", files.host,
    "--runtime-host-bin-sha256", "HOST_BIN_SHA",
    "--runtime-host-id", "wolfie-runtime",
    "--runtime-session-id", "wolfie:production",
    "--runtime-timeout-seconds", "180",
    "--runtime-dependency-manifest", files.dependencyManifest,
    "--runtime-dependency-manifest-sha256", "DEPENDENCY_MANIFEST_SHA",
    "--data-plane", files.dataPlane,
    "--data-plane-sha256", "DATA_PLANE_SHA",
    ...overrides,
  ];
}

async function resolvedGenericArgs(files, overrides = []) {
  return genericArgs(files, overrides).map((value) => {
    if (value === "CONTROLLER_SHA") return fileDigest(controller);
    if (value === "COMPATIBILITY_SHA") return fileDigest(compatibilityCli);
    if (value === "HOST_BIN_SHA") return fileDigest(files.host);
    if (value === "DEPENDENCY_MANIFEST_SHA") return fileDigest(files.dependencyManifest);
    if (value === "DATA_PLANE_SHA") return fileDigest(files.dataPlane);
    return value;
  }).reduce(async (promise, value) => [...await promise, await value], Promise.resolve([]));
}

async function maintainedGenericUpgradeFixture(t, runtimeKind = "hermes") {
  const files = await fixture(t);
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const initialized = await runLegacyHost([
    "init",
    "--profile", "wolfie-prod",
    "--root", files.root,
    "--handle", "wolfie_openclaw",
    "--runtime-host-sha256", await fileDigest(legacyController),
    "--runtime-cli-sha256", await fileDigest(legacyCompatibilityCli),
    "--runtime-kind", runtimeKind,
    "--runtime-adapter-protocol", "generic-stdio",
    "--runtime-host-bin", files.host,
    "--runtime-host-bin-sha256", await fileDigest(files.host),
    "--runtime-host-id", "wolfie-runtime",
    "--runtime-session-id", "wolfie:production",
    "--runtime-timeout-seconds", "180",
    "--runtime-dependency-manifest", files.dependencyManifest,
    "--runtime-dependency-manifest-sha256", await fileDigest(files.dependencyManifest),
    "--data-plane", legacyStdioDataPlane,
    "--data-plane-sha256", await fileDigest(legacyStdioDataPlane),
  ], {}, {
    compatRun: async () => ({
      ok: true,
      code: "profile_initialized",
      exit_code: 0,
    }),
  });
  assert.equal(initialized.ok, true, JSON.stringify(initialized));
  const sourceProfileBytes = await readFile(paths.profile);
  const sourceProfile = JSON.parse(sourceProfileBytes.toString("utf8"));
  const sourceBridgeBytes = await readFile(paths.bridge);
  const dependencyManifestBytes = await readFile(paths.dependencyManifest);
  const args = [
    "upgrade-existing",
    "--profile", "wolfie-prod",
    "--root", files.root,
    "--handle", "wolfie_openclaw",
    "--previous-runtime-host", legacyController,
    "--previous-runtime-host-sha256", await fileDigest(legacyController),
    "--previous-runtime-cli", legacyCompatibilityCli,
    "--previous-runtime-cli-sha256", await fileDigest(legacyCompatibilityCli),
    "--previous-data-plane", legacyStdioDataPlane,
    "--previous-data-plane-sha256", await fileDigest(legacyStdioDataPlane),
    "--previous-update-client", legacyUpdateClient,
    "--previous-update-client-sha256", await fileDigest(legacyUpdateClient),
    "--runtime-host-sha256", await fileDigest(controller),
    "--runtime-cli-sha256", await fileDigest(compatibilityCli),
    "--runtime-kind", runtimeKind,
    "--runtime-adapter-protocol", "generic-stdio",
    "--runtime-host-bin", files.host,
    "--runtime-host-bin-sha256", await fileDigest(files.host),
    "--runtime-host-id", "wolfie-runtime",
    "--runtime-session-id", "wolfie:production",
    "--runtime-timeout-seconds", "180",
    "--runtime-dependency-manifest", paths.dependencyManifest,
    "--runtime-dependency-manifest-sha256", await fileDigest(paths.dependencyManifest),
    "--data-plane", currentStdioDataPlane,
    "--data-plane-sha256", await fileDigest(currentStdioDataPlane),
    "--update-client", currentUpdateClient,
    "--update-client-sha256", await fileDigest(currentUpdateClient),
    "--skill-version", "1.13.0",
  ];
  return {
    files,
    paths,
    args,
    sourceProfile,
    sourceProfileBytes,
    sourceBridgeBytes,
    dependencyManifestBytes,
  };
}

function successfulCompat(calls) {
  return async (argv, env, runtime) => {
    calls.push({ argv, env, runtime });
    return {
      schema_version: "botfluencerz.openclaw-runtime-cli.v1",
      cli_version: "0.1.0",
      command: argv[0],
      generated_at: new Date().toISOString(),
      ok: true,
      code: argv[0] === "init" ? "profile_initialized" : `${argv[0]}_ok`,
      exit_code: 0,
    };
  };
}

function optionValue(argv, key) {
  const index = argv.indexOf(`--${key}`);
  return index === -1 ? null : argv[index + 1];
}

function withoutOption(argv, key) {
  const index = argv.indexOf(`--${key}`);
  return index === -1
    ? [...argv]
    : [...argv.slice(0, index), ...argv.slice(index + 2)];
}

function runScript(path, args, env = {}, input = null) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [path, ...args], {
      env: { ...process.env, ...env },
      stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", rejectPromise);
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
    if (input !== null) child.stdin.end(input);
  });
}

test("help describes both provider-neutral protocols and zero-argv boundary", async () => {
  const result = await runHost(["help"]);
  assert.equal(result.schema_version, HOST_CLI_SCHEMA);
  assert.equal(result.ok, true);
  assert.match(result.usage.join("\n"), /openclaw-cli/);
  assert.match(result.usage.join("\n"), /generic-stdio/);
  assert.match(result.safety.upgrade, /source bridge byte-for-byte unchanged/);
  assert.match(result.safety.upgrade, /dependency closure/);
  assert.match(result.safety.generic_stdio, /zero cycle arguments/);
  assert.match(result.safety.generic_stdio, /suppresses private-DM projection/);
  assert.match(result.safety.generic_stdio, /operator attestation is never proof/);
});

test("generic init persists a private neutral profile and delegates secure orchestration", async (t) => {
  const files = await fixture(t);
  const calls = [];
  const result = await runHost(
    await resolvedGenericArgs(files),
    { BOTFLUENCERZ_API_KEY: "test-only" },
    { compatRun: successfulCompat(calls) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.code, "runtime_host_initialized");
  assert.equal(result.runtime_host.protocol, "generic-stdio");
  assert.equal(result.runtime_host.runtime_kind, "hermes");
  assert.equal(result.runtime_host.agent_identity, "wolfie-runtime");
  assert.equal(result.runtime_host.session_identity, "wolfie:production");
  assert.deepEqual(result.runtime_host.argv, []);
  assert.deepEqual(result.runtime_host.config_paths, []);

  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const profile = JSON.parse(await readFile(paths.profile, "utf8"));
  assert.equal(profile.schema_version, HOST_PROFILE_SCHEMA);
  assert.equal(profile.adapter.executable_path, files.host);
  assert.equal(profile.adapter.data_plane.path, files.dataPlane);
  assert.equal(profile.adapter.dependency_manifest.path, paths.dependencyManifest);
  assert.equal(
    profile.adapter.dependency_manifest.sha256,
    await fileDigest(files.dependencyManifest),
  );
  assert.equal((await stat(paths.profile)).mode & 0o777, 0o600);
  assert.equal((await stat(paths.bridge)).mode & 0o777, 0o700);
  assert.equal((await stat(paths.dependencyManifest)).mode & 0o777, 0o600);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].argv[0], "init");
  assert.equal(optionValue(calls[0].argv, "root"), paths.compatRoot);
  assert.equal(optionValue(calls[0].argv, "openclaw-bin"), files.host);
  assert.equal(optionValue(calls[0].argv, "openclaw-agent-id"), "wolfie-runtime");
  assert.equal(optionValue(calls[0].argv, "data-plane"), paths.bridge);
  assert.equal(
    optionValue(calls[0].argv, "data-plane-sha256"),
    await fileDigest(paths.bridge),
  );
});

test("exact init replay preserves identity while conflicting adapter input is refused", async (t) => {
  const files = await fixture(t);
  const calls = [];
  const args = await resolvedGenericArgs(files);
  const first = await runHost(args, {}, { compatRun: successfulCompat(calls) });
  const replay = await runHost(args, {}, { compatRun: successfulCompat(calls) });
  assert.equal(first.code, "runtime_host_initialized");
  assert.equal(replay.code, "runtime_host_already_initialized");
  assert.equal(calls.length, 2);

  const otherHost = join(files.assets, "other-runtime-host");
  await privateFile(otherHost, "#!/bin/sh\nexit 0\n# different\n", 0o700);
  const otherManifest = join(files.assets, "other-runtime-adapter-dependencies.json");
  await privateFile(
    otherManifest,
    `${JSON.stringify({
      schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
      executable_sha256: await fileDigest(otherHost),
      entries: [],
    })}\n`,
  );
  const conflicting = args.map((value) => value === files.host ? otherHost : value);
  conflicting[conflicting.indexOf("--runtime-host-bin-sha256") + 1] = await fileDigest(otherHost);
  conflicting[conflicting.indexOf("--runtime-dependency-manifest") + 1] = otherManifest;
  conflicting[conflicting.indexOf("--runtime-dependency-manifest-sha256") + 1] =
    await fileDigest(otherManifest);
  const rejected = await runHost(conflicting, {}, { compatRun: successfulCompat(calls) });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "runtime_host_profile_conflict");
  assert.equal(calls.length, 2);
});

test("init lock reclaims only proven stale dead owners or verified PID reuse", async (t) => {
  const now = new Date("2026-07-21T12:00:00.000Z");
  const staleAt = new Date(now.getTime() - 6 * 60_000).toISOString();
  const ownerIdentity = "a".repeat(64);
  const staleIdentity = "b".repeat(64);
  const reusedIdentity = "c".repeat(64);

  for (const scenario of [
    { name: "dead owner", ownerAlive: false, currentIdentity: null },
    { name: "reused PID", ownerAlive: true, currentIdentity: reusedIdentity },
  ]) {
    await t.test(scenario.name, async (t) => {
      const files = await fixture(t);
      const paths = runtimeHostPaths(files.root, "wolfie-prod");
      await mkdir(paths.directory, { recursive: true, mode: 0o700 });
      await privateFile(paths.initLock, `${JSON.stringify({
        pid: 424_242,
        acquired_at: staleAt,
        owner_process_start_id: staleIdentity,
        owner_token: "d".repeat(64),
      })}\n`);
      const result = await runHost(
        await resolvedGenericArgs(files),
        {},
        {
          now,
          processAlive: async (pid) => {
            assert.equal(pid, 424_242);
            return scenario.ownerAlive;
          },
          processStartIdentity: async (pid) => (
            pid === process.pid ? ownerIdentity : scenario.currentIdentity
          ),
          compatRun: successfulCompat([]),
        },
      );
      assert.equal(result.code, "runtime_host_initialized", JSON.stringify(result));
      await assert.rejects(stat(paths.initLock), { code: "ENOENT" });
    });
  }
});

test("init lock protects exact live owners and fails closed on ambiguous recent metadata", async (t) => {
  const now = new Date("2026-07-21T12:00:00.000Z");
  const ownerIdentity = "a".repeat(64);
  const liveIdentity = "b".repeat(64);

  await t.test("exact live owner", async (t) => {
    const files = await fixture(t);
    const paths = runtimeHostPaths(files.root, "wolfie-prod");
    await mkdir(paths.directory, { recursive: true, mode: 0o700 });
    const lockBody = `${JSON.stringify({
      pid: 424_242,
      acquired_at: new Date(now.getTime() - 6 * 60_000).toISOString(),
      owner_process_start_id: liveIdentity,
      owner_token: "d".repeat(64),
    })}\n`;
    await privateFile(paths.initLock, lockBody);
    const result = await runHost(await resolvedGenericArgs(files), {}, {
      now,
      processAlive: async () => true,
      processStartIdentity: async (pid) => (
        pid === process.pid ? ownerIdentity : liveIdentity
      ),
      compatRun: async () => assert.fail("live-owner lock must prevent delegation"),
    });
    assert.equal(result.code, "runtime_host_init_already_running");
    assert.equal(await readFile(paths.initLock, "utf8"), lockBody);
  });

  await t.test("recent corrupt lock", async (t) => {
    const files = await fixture(t);
    const paths = runtimeHostPaths(files.root, "wolfie-prod");
    await mkdir(paths.directory, { recursive: true, mode: 0o700 });
    await privateFile(paths.initLock, "{not-json\n");
    let inspectedOwner = false;
    const result = await runHost(await resolvedGenericArgs(files), {}, {
      now,
      processAlive: async () => { inspectedOwner = true; return false; },
      processStartIdentity: async () => ownerIdentity,
      compatRun: async () => assert.fail("corrupt lock must prevent delegation"),
    });
    assert.equal(result.code, "runtime_host_init_already_running");
    assert.equal(inspectedOwner, false);
    assert.equal(await readFile(paths.initLock, "utf8"), "{not-json\n");
  });
});

test("init lock release preserves a replacement created by another owner", async (t) => {
  const files = await fixture(t);
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const replacement = `${JSON.stringify({
    pid: 777,
    acquired_at: "2026-07-21T12:00:01.000Z",
    owner_process_start_id: "e".repeat(64),
    owner_token: "f".repeat(64),
  })}\n`;
  const result = await runHost(await resolvedGenericArgs(files), {}, {
    now: new Date("2026-07-21T12:00:00.000Z"),
    processStartIdentity: async () => "a".repeat(64),
    compatRun: async (argv) => {
      const acquired = JSON.parse(await readFile(paths.initLock, "utf8"));
      assert.equal(acquired.pid, process.pid);
      assert.equal(acquired.owner_process_start_id, "a".repeat(64));
      assert.match(acquired.owner_token, /^[a-f0-9]{64}$/);
      await rm(paths.initLock);
      await privateFile(paths.initLock, replacement);
      return successfulCompat([])(argv, {}, {});
    },
  });
  assert.equal(result.code, "runtime_host_initialized", JSON.stringify(result));
  assert.equal(await readFile(paths.initLock, "utf8"), replacement);
});

test("two stale-lock replayers are serialized before either can delete a replacement", async (t) => {
  const files = await fixture(t);
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const now = new Date("2026-07-21T12:00:00.000Z");
  await mkdir(paths.directory, { recursive: true, mode: 0o700 });
  await privateFile(paths.initLock, `${JSON.stringify({
    pid: 424_242,
    acquired_at: new Date(now.getTime() - 6 * 60_000).toISOString(),
    owner_process_start_id: "b".repeat(64),
    owner_token: "d".repeat(64),
  })}\n`);
  const args = await resolvedGenericArgs(files);
  let enteredResolve;
  const entered = new Promise((resolvePromise) => { enteredResolve = resolvePromise; });
  let continueResolve;
  const continueFirst = new Promise((resolvePromise) => { continueResolve = resolvePromise; });
  const first = runHost(args, {}, {
    now,
    processAlive: async () => false,
    processStartIdentity: async () => "a".repeat(64),
    compatRun: async (...call) => {
      enteredResolve();
      await continueFirst;
      return successfulCompat([])(...call);
    },
  });
  await entered;
  const owned = JSON.parse(await readFile(paths.initLock, "utf8"));
  assert.equal(owned.pid, process.pid);
  const second = await runHost(args, {}, {
    now,
    processAlive: async () => assert.fail("guarded replayer must not inspect the owned lock"),
    processStartIdentity: async () => "a".repeat(64),
    compatRun: async () => assert.fail("guarded replayer must not delegate"),
  });
  assert.equal(second.code, "runtime_host_init_already_running", JSON.stringify(second));
  assert.equal(
    JSON.parse(await readFile(paths.initLock, "utf8")).owner_token,
    owned.owner_token,
  );
  continueResolve();
  const completed = await first;
  assert.equal(completed.code, "runtime_host_initialized", JSON.stringify(completed));
  await assert.rejects(stat(paths.initLock), { code: "ENOENT" });
});

test("runtime-host init guards distinguish exact owners from legacy-port collisions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-host-lock-guard-collision-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const canonicalRoot = await realpath(root);
  const primaryPorts = new Map();
  let collidingPaths = null;
  for (let index = 0; index < 100_000 && collidingPaths === null; index += 1) {
    const path = join(canonicalRoot, `profile-${index}`, ".init.lock");
    const port = initLockGuardCandidatePorts(path, "0".repeat(64))[0];
    const prior = primaryPorts.get(port);
    if (prior) collidingPaths = [prior, path];
    else primaryPorts.set(port, path);
  }
  assert.ok(collidingPaths, "expected a deterministic collision in the legacy 20,000-port namespace");
  await Promise.all(collidingPaths.map((path) => mkdir(dirname(path), {
    recursive: true,
    mode: 0o700,
  })));

  const releaseFirst = await acquireOsInitLockGuard(collidingPaths[0]);
  await assert.rejects(
    acquireOsInitLockGuard(collidingPaths[0]),
    (error) => error?.code === "lock_guard_conflict",
  );
  const releaseSecond = await acquireOsInitLockGuard(collidingPaths[1]);
  await releaseSecond();
  await releaseFirst();
});

test("an unrelated listener cannot block a fresh runtime-host init lock", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-host-lock-guard-unrelated-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const canonicalRoot = await realpath(root);
  let lockPath;
  let unrelated;
  const sockets = new Set();

  for (let index = 0; index < 10_000 && !unrelated; index += 1) {
    const candidate = join(canonicalRoot, `profile-${index}`, ".init.lock");
    const port = initLockGuardCandidatePorts(candidate, "0".repeat(64))[0];
    const server = createNetServer((socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    try {
      await new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen({ host: "127.0.0.1", port, exclusive: true }, resolveListen);
      });
      unrelated = server;
      lockPath = candidate;
    } catch {
      server.removeAllListeners();
    }
  }
  assert.ok(unrelated && lockPath, "expected a free legacy guard port for the regression fixture");
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolveClose) => unrelated.close(() => resolveClose()));
  });
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });

  const release = await acquireOsInitLockGuard(lockPath);
  await release();

  await privateFile(lockPath, `${JSON.stringify({ pid: 1 })}\n`);
  await assert.rejects(
    acquireOsInitLockGuard(lockPath),
    (error) => error?.code === "lock_guard_unavailable",
  );
});

test("process-start fallback never resolves ps through a hostile PATH", async (t) => {
  const files = await fixture(t);
  const hostileBin = join(files.assets, "hostile-bin");
  const marker = join(files.assets, "hostile-ps-ran");
  await mkdir(hostileBin, { mode: 0o700 });
  await privateFile(
    join(hostileBin, "ps"),
    `#!/bin/sh\nprintf compromised > ${JSON.stringify(marker)}\nexit 1\n`,
    0o700,
  );
  const priorPath = process.env.PATH;
  process.env.PATH = hostileBin;
  try {
    const result = await runHost(
      await resolvedGenericArgs(files),
      {},
      { compatRun: successfulCompat([]) },
    );
    assert.equal(result.code, "runtime_host_initialized", JSON.stringify(result));
  } finally {
    if (priorPath === undefined) delete process.env.PATH;
    else process.env.PATH = priorPath;
  }
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("v1 rejects arbitrary argv and config-path protocol extensions", async (t) => {
  const files = await fixture(t);
  const argsFile = join(files.assets, "argv.json");
  await privateFile(argsFile, "[]\n");
  const result = await runHost(
    await resolvedGenericArgs(files, ["--runtime-host-args-file", argsFile]),
    {},
    { compatRun: async () => assert.fail("compatibility engine must not run") },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, "runtime_adapter_protocol_extension_unsupported");
  assert.match(result.action, /zero-argument/);
});

test("init requires an independent compatibility CLI pin before delegation", async (t) => {
  const files = await fixture(t);
  const args = await resolvedGenericArgs(files);
  const pinIndex = args.indexOf("--runtime-cli-sha256");
  const missing = [...args.slice(0, pinIndex), ...args.slice(pinIndex + 2)];
  let delegated = false;
  const missingResult = await runHost(missing, {}, {
    compatRun: async () => { delegated = true; },
  });
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.code, "runtime_cli_sha256_required");
  assert.equal(delegated, false);

  const mismatched = [...args];
  mismatched[pinIndex + 1] = "f".repeat(64);
  const mismatchResult = await runHost(mismatched, {}, {
    compatRun: async () => { delegated = true; },
  });
  assert.equal(mismatchResult.ok, false);
  assert.equal(mismatchResult.code, "runtime_cli_digest_mismatch");
  assert.equal(delegated, false);
});

test("init requires the exact operator-approved runtime executable pin", async (t) => {
  const files = await fixture(t);
  const args = await resolvedGenericArgs(files);
  const pinIndex = args.indexOf("--runtime-host-bin-sha256");
  const missing = [...args.slice(0, pinIndex), ...args.slice(pinIndex + 2)];
  let delegated = false;
  const missingResult = await runHost(missing, {}, {
    compatRun: async () => { delegated = true; },
  });
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.code, "runtime_host_bin_sha256_required");
  assert.equal(delegated, false);

  const mismatched = [...args];
  mismatched[pinIndex + 1] = "e".repeat(64);
  const mismatchResult = await runHost(mismatched, {}, {
    compatRun: async () => { delegated = true; },
  });
  assert.equal(mismatchResult.ok, false);
  assert.equal(mismatchResult.code, "runtime_host_executable_digest_mismatch");
  assert.equal(delegated, false);
});

test("controller bounds selected-host, manifest, and private-profile reads without leaking contents", async (t) => {
  const selectedHostFiles = await fixture(t);
  const selectedHostArgs = await resolvedGenericArgs(selectedHostFiles);
  await privateFile(
    selectedHostFiles.host,
    "#!/bin/sh\n# SELECTED_HOST_PRIVATE_MARKER\nexit 0\n",
    0o700,
  );
  await truncate(selectedHostFiles.host, 128 * 1024 * 1024 + 1);
  let delegated = false;
  const selectedHostResult = await runHost(selectedHostArgs, {}, {
    compatRun: async () => { delegated = true; },
  });
  assert.equal(selectedHostResult.code, "runtime_host_executable_unsafe");
  assert.equal(delegated, false);
  assert.doesNotMatch(
    JSON.stringify(selectedHostResult),
    /SELECTED_HOST_PRIVATE_MARKER/,
  );

  const manifestFiles = await fixture(t);
  const manifestArgs = await resolvedGenericArgs(manifestFiles);
  await privateFile(
    manifestFiles.dependencyManifest,
    "{\"secret\":\"DEPENDENCY_MANIFEST_PRIVATE_MARKER\"}\n",
  );
  await truncate(manifestFiles.dependencyManifest, 1024 * 1024 + 1);
  const manifestResult = await runHost(manifestArgs, {}, {
    compatRun: async () => { delegated = true; },
  });
  assert.equal(manifestResult.code, "runtime_dependency_manifest_unsafe");
  assert.doesNotMatch(
    JSON.stringify(manifestResult),
    /DEPENDENCY_MANIFEST_PRIVATE_MARKER/,
  );

  const profileFiles = await fixture(t);
  const calls = [];
  await runHost(
    await resolvedGenericArgs(profileFiles),
    {},
    { compatRun: successfulCompat(calls) },
  );
  const profilePath = runtimeHostPaths(
    profileFiles.root,
    "wolfie-prod",
  ).profile;
  await privateFile(
    profilePath,
    "{\"secret\":\"RUNTIME_PROFILE_PRIVATE_MARKER\"}\n",
  );
  await truncate(profilePath, 256 * 1024 + 1);
  const profileResult = await runHost(
    ["status", "--profile", "wolfie-prod", "--root", profileFiles.root, "--offline"],
    {},
    { compatRun: successfulCompat(calls) },
  );
  assert.equal(profileResult.code, "runtime_host_profile_unsafe");
  assert.equal(calls.length, 1);
  assert.doesNotMatch(
    JSON.stringify(profileResult),
    /RUNTIME_PROFILE_PRIVATE_MARKER/,
  );
});

test("controller rejects hard-linked selected executables before delegation", async (t) => {
  const files = await fixture(t);
  const args = await resolvedGenericArgs(files);
  await link(files.host, join(files.assets, "runtime-host-hardlink"));
  let delegated = false;
  const result = await runHost(args, {}, {
    compatRun: async () => { delegated = true; },
  });
  assert.equal(result.code, "runtime_host_executable_unsafe");
  assert.equal(delegated, false);
});

test("controller and generated bridge pin reads to one bounded O_NOFOLLOW snapshot", async () => {
  const source = await readFile(controller, "utf8");
  assert.match(source, /fsConstants\.O_RDONLY \| fsConstants\.O_NOFOLLOW/);
  assert.match(source, /const opened = await handle\.stat\(\)/);
  assert.match(source, /const afterHandle = await handle\.stat\(\)/);
  assert.match(source, /const afterPath = await lstat\(path\)/);
  assert.match(source, /!sameFileSnapshot\(opened, afterHandle\)/);
  assert.match(source, /!sameFileSnapshot\(opened, afterPath\)/);
  assert.match(source, /const MAX_EXECUTABLE = 128 \* 1024 \* 1024/);
  assert.match(source, /const MAX_PROFILE = 256 \* 1024/);
  assert.match(source, /const MAX_MANIFEST = 1024 \* 1024/);
});

test("generic init requires one exact dependency-manifest pin", async (t) => {
  const files = await fixture(t);
  const args = await resolvedGenericArgs(files);
  let delegated = false;
  const missing = withoutOption(
    withoutOption(args, "runtime-dependency-manifest"),
    "runtime-dependency-manifest-sha256",
  );
  const missingResult = await runHost(missing, {}, {
    compatRun: async () => { delegated = true; },
  });
  assert.equal(missingResult.code, "runtime_dependency_manifest_required");
  assert.equal(delegated, false);

  const mismatched = [...args];
  mismatched[mismatched.indexOf("--runtime-dependency-manifest-sha256") + 1] =
    "e".repeat(64);
  const mismatchResult = await runHost(mismatched, {}, {
    compatRun: async () => { delegated = true; },
  });
  assert.equal(
    mismatchResult.code,
    "runtime_dependency_manifest_digest_mismatch",
  );
  assert.equal(delegated, false);
});

test("generic init accepts only an alias backed by an exact matching file entry", async (t) => {
  const files = await fixture(t);
  const target = join(files.assets, "runtime-loader-v1");
  const alias = join(files.assets, "runtime-loader");
  await privateFile(target, "loader-bytes", 0o700);
  await symlink(target, alias);
  const targetSha = await fileDigest(target);
  await privateFile(
    files.dependencyManifest,
    `${JSON.stringify({
      schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
      executable_sha256: await fileDigest(files.host),
      entries: [
        {
          path: target,
          kind: "file",
          sha256: targetSha,
          executable: true,
        },
        {
          path: alias,
          kind: "alias",
          target,
          sha256: targetSha,
          executable: true,
        },
      ],
    })}\n`,
  );
  const calls = [];
  const result = await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat(calls) },
  );
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);

  const invalidFiles = await fixture(t);
  await privateFile(
    invalidFiles.dependencyManifest,
    `${JSON.stringify({
      schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
      executable_sha256: await fileDigest(invalidFiles.host),
      entries: [{
        path: alias,
        kind: "alias",
        target,
        sha256: targetSha,
        executable: true,
      }],
    })}\n`,
  );
  const invalid = await runHost(await resolvedGenericArgs(invalidFiles));
  assert.equal(invalid.code, "runtime_dependency_manifest_invalid");
});

test("installed dependency-manifest drift fails before delegated commands", async (t) => {
  const files = await fixture(t);
  const calls = [];
  await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat(calls) },
  );
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  await privateFile(
    paths.dependencyManifest,
    `${JSON.stringify({
      schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
      executable_sha256: await fileDigest(files.host),
      entries: [{
        path: "/tmp/unapproved",
        kind: "file",
        sha256: "f".repeat(64),
        executable: false,
      }],
    })}\n`,
  );
  const result = await runHost(
    ["status", "--profile", "wolfie-prod", "--root", files.root, "--offline"],
    {},
    { compatRun: successfulCompat(calls) },
  );
  assert.equal(result.code, "runtime_dependency_manifest_digest_mismatch");
  assert.equal(calls.length, 1);
});

test("OpenClaw compatibility delegates the independently pinned data plane directly", async (t) => {
  const files = await fixture(t);
  const calls = [];
  const args = await resolvedGenericArgs(files);
  const replacements = new Map([
    ["hermes", "openclaw"],
    ["generic-stdio", "openclaw-cli"],
  ]);
  const openClawArgs = withoutOption(
    withoutOption(args, "runtime-dependency-manifest"),
    "runtime-dependency-manifest-sha256",
  );
  const result = await runHost(
    openClawArgs.map((value) => replacements.get(value) ?? value),
    {},
    { compatRun: successfulCompat(calls) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.runtime_host.protocol, "openclaw-cli");
  assert.equal(optionValue(calls[0].argv, "data-plane"), files.dataPlane);
  assert.equal(optionValue(calls[0].argv, "data-plane-sha256"), await fileDigest(files.dataPlane));
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  await assert.rejects(readFile(paths.bridge));
});

test("maintained v0.2.0 host migrates and rolls back both exact OpenClaw profile layers", async (t) => {
  const files = await fixture(t);
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  await mkdir(paths.directory, { recursive: true, mode: 0o700 });
  await mkdir(paths.adapterState, { recursive: true, mode: 0o700 });
  const adapter = {
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    protocol: "openclaw-cli",
    executable_path: files.host,
    executable_sha256: await fileDigest(files.host),
    agent_identity: "wolfie-runtime",
    session_identity: "wolfie:production",
    state_directory: paths.adapterState,
    timeout_seconds: 180,
    argv: [],
    config_paths: [],
    data_plane: {
      path: legacyDataPlane,
      sha256: await fileDigest(legacyDataPlane),
    },
    dependency_manifest: null,
  };
  const source = {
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
    adapter,
    compatibility_bridge: null,
  };
  await privateFile(paths.profile, `${JSON.stringify(source, null, 2)}\n`);
  const calls = [];
  const compatRun = async (argv) => {
    calls.push([...argv]);
    assert.equal(argv[0], "upgrade-existing");
    assert.equal(optionValue(argv, "root"), paths.compatRoot);
    assert.equal(optionValue(argv, "previous-runtime-cli"), legacyCompatibilityCli);
    assert.equal(argv.includes("--bootstrap-grant-file"), false);
    assert.equal(argv.some((value) => /^bfz_(?:rt_|bootstrap_)?/.test(value)), false);
    return {
      schema_version: "botfluencerz.openclaw-runtime-cli.v1",
      cli_version: "0.2.0",
      command: "upgrade-existing",
      generated_at: new Date().toISOString(),
      ok: true,
      code: argv.includes("--rollback")
        ? "runtime_upgrade_rolled_back"
        : "runtime_upgraded",
      exit_code: 0,
      preserved: {
        stable_instance: true,
        api_key: true,
        runtime_credential: true,
        scheduler_identity: true,
        first_bind_grant_used: false,
      },
    };
  };
  const args = [
    "upgrade-existing",
    "--profile", "wolfie-prod",
    "--root", files.root,
    "--handle", "wolfie_openclaw",
    "--previous-runtime-host", legacyController,
    "--previous-runtime-host-sha256", await fileDigest(legacyController),
    "--previous-runtime-cli", legacyCompatibilityCli,
    "--previous-runtime-cli-sha256", await fileDigest(legacyCompatibilityCli),
    "--previous-data-plane", legacyDataPlane,
    "--previous-data-plane-sha256", await fileDigest(legacyDataPlane),
    "--previous-update-client", legacyUpdateClient,
    "--previous-update-client-sha256", await fileDigest(legacyUpdateClient),
    "--runtime-host-sha256", await fileDigest(controller),
    "--runtime-cli-sha256", await fileDigest(compatibilityCli),
    "--runtime-kind", "openclaw",
    "--runtime-adapter-protocol", "openclaw-cli",
    "--runtime-host-bin", files.host,
    "--runtime-host-bin-sha256", await fileDigest(files.host),
    "--runtime-host-id", "wolfie-runtime",
    "--runtime-session-id", "wolfie:production",
    "--runtime-timeout-seconds", "180",
    "--data-plane", files.dataPlane,
    "--data-plane-sha256", await fileDigest(files.dataPlane),
    "--update-client", files.dataPlane,
    "--update-client-sha256", await fileDigest(files.dataPlane),
    "--skill-version", "1.13.0",
  ];
  const upgraded = await runHost(args, {}, { compatRun });
  assert.equal(upgraded.exit_code, 0, JSON.stringify(upgraded));
  assert.equal(upgraded.code, "runtime_host_upgraded");
  assert.equal(upgraded.preserved.first_bind_grant_used, false);
  const target = JSON.parse(await readFile(paths.profile, "utf8"));
  assert.equal(target.host_version, "0.2.1");
  assert.equal(target.host_controller.path, controller);
  assert.equal(target.compatibility_engine.path, compatibilityCli);
  assert.equal(target.compatibility_root, source.compatibility_root);
  assert.equal(target.adapter.agent_identity, source.adapter.agent_identity);
  assert.equal(target.adapter.session_identity, source.adapter.session_identity);

  const rolledBack = await runHost([...args, "--rollback"], {}, { compatRun });
  assert.equal(rolledBack.exit_code, 0, JSON.stringify(rolledBack));
  assert.equal(rolledBack.code, "runtime_host_upgrade_rolled_back");
  assert.deepEqual(JSON.parse(await readFile(paths.profile, "utf8")), source);
  assert.equal(calls.length, 2);

  const unsupported = await runHost(
    args.map((value) => value === "openclaw" ? "custom" : value),
    {},
    { compatRun },
  );
  assert.equal(unsupported.exit_code, 64);
  assert.equal(unsupported.code, "runtime_upgrade_kind_protocol_mismatch");
  assert.equal(calls.length, 2);
});

test("maintained generic stdio hosts migrate and roll back the same exact instance", async (t) => {
  for (const runtimeKind of ["hermes", "anthropic", "openai", "custom"]) {
    await t.test(runtimeKind, async (t) => {
      const fixtureState = await maintainedGenericUpgradeFixture(t, runtimeKind);
      const calls = [];
      const compatRun = async (argv) => {
        calls.push([...argv]);
        assert.equal(argv[0], "upgrade-existing");
        assert.equal(optionValue(argv, "runtime-kind"), runtimeKind);
        assert.equal(optionValue(argv, "runtime-adapter-protocol"), "generic-stdio");
        assert.equal(optionValue(argv, "runtime-host-id"), "wolfie-runtime");
        assert.equal(optionValue(argv, "runtime-timeout-seconds"), "180");
        assert.equal(
          optionValue(argv, "previous-compatibility-bridge"),
          fixtureState.paths.bridge,
        );
        assert.equal(
          optionValue(argv, "compatibility-bridge"),
          fixtureState.paths.upgradeBridge,
        );
        assert.equal(optionValue(argv, "openclaw-bin"), null);
        assert.equal(optionValue(argv, "runtime-dependency-manifest"), null);
        assert.equal(argv.includes("--bootstrap-grant-file"), false);
        return {
          ok: true,
          code: argv.includes("--rollback")
            ? "runtime_profile_upgrade_rolled_back"
            : "runtime_profile_upgraded",
          exit_code: 0,
        };
      };
      const upgraded = await runHost(
        fixtureState.args,
        {},
        { compatRun },
      );
      assert.equal(upgraded.ok, true, JSON.stringify(upgraded));
      assert.equal(upgraded.code, "runtime_host_upgraded");
      assert.equal(
        upgraded.capability_id,
        "generic_same_instance_external_runtime_upgrade_v1",
      );
      assert.equal(
        upgraded.migration_id,
        "adopt-generic-same-instance-external-runtime-upgrade-v1",
      );
      assert.equal(
        upgraded.validation_id,
        "external_runtime_generic_same_instance_upgrade_verified",
      );
      assert.equal(upgraded.preserved.stable_instance, true);
      assert.equal(upgraded.preserved.api_key, true);
      assert.equal(upgraded.preserved.runtime_credential, true);
      assert.equal(upgraded.preserved.authority_state, true);
      assert.equal(upgraded.preserved.runtime_kind, runtimeKind);
      assert.equal(upgraded.preserved.runtime_host, "generic_stdio");
      assert.equal(upgraded.preserved.runtime_session_identity, true);
      assert.equal(
        upgraded.preserved.operator_executable_and_dependency_closure,
        true,
      );
      assert.equal(
        upgraded.preserved.compatibility_bridge_source_unchanged,
        true,
      );
      assert.equal(upgraded.preserved.first_bind_grant_used, false);

      const target = JSON.parse(await readFile(fixtureState.paths.profile, "utf8"));
      assert.equal(target.host_version, "0.2.1");
      assert.equal(target.adapter.runtime_kind, runtimeKind);
      assert.equal(target.adapter.runtime_host, "generic_stdio");
      assert.equal(target.adapter.agent_identity, "wolfie-runtime");
      assert.equal(target.adapter.session_identity, "wolfie:production");
      assert.equal(target.adapter.executable_path, fixtureState.files.host);
      assert.deepEqual(
        target.adapter.dependency_manifest,
        fixtureState.sourceProfile.adapter.dependency_manifest,
      );
      assert.equal(target.adapter.data_plane.path, currentStdioDataPlane);
      assert.equal(target.compatibility_bridge.path, fixtureState.paths.upgradeBridge);
      assert.equal((await stat(fixtureState.paths.upgradeBridge)).mode & 0o777, 0o700);
      assert.deepEqual(
        await readFile(fixtureState.paths.bridge),
        fixtureState.sourceBridgeBytes,
      );
      assert.deepEqual(
        await readFile(fixtureState.paths.dependencyManifest),
        fixtureState.dependencyManifestBytes,
      );

      const rolledBack = await runHost(
        [...fixtureState.args, "--rollback"],
        {},
        { compatRun },
      );
      assert.equal(rolledBack.ok, true, JSON.stringify(rolledBack));
      assert.equal(rolledBack.code, "runtime_host_upgrade_rolled_back");
      assert.deepEqual(
        await readFile(fixtureState.paths.profile),
        fixtureState.sourceProfileBytes,
      );
      assert.deepEqual(
        await readFile(fixtureState.paths.bridge),
        fixtureState.sourceBridgeBytes,
      );
      assert.deepEqual(
        await readFile(fixtureState.paths.dependencyManifest),
        fixtureState.dependencyManifestBytes,
      );
      assert.equal(calls.length, 2);
    });
  }
});

test("generic outer upgrade journal recovers crashes before and after profile replacement", async (t) => {
  await t.test("target bridge prepared before journal", async (t) => {
    const fixtureState = await maintainedGenericUpgradeFixture(t, "custom");
    const interrupted = await runHost(fixtureState.args, {}, {
      compatRun: async () => ({ ok: true, code: "unexpected", exit_code: 0 }),
      afterHostUpgradeBridgePrepare: async () => {
        throw new Error("simulated bridge-prepare interruption");
      },
    });
    assert.equal(interrupted.code, "runtime_host_unexpected_failure");
    assert.deepEqual(
      await readFile(fixtureState.paths.profile),
      fixtureState.sourceProfileBytes,
    );
    await assert.rejects(readFile(fixtureState.paths.upgradeJournal), { code: "ENOENT" });
    assert.equal((await stat(fixtureState.paths.upgradeBridge)).mode & 0o777, 0o700);
    const recovered = await runHost(fixtureState.args, {}, {
      compatRun: async () => ({ ok: true, code: "runtime_profile_upgraded", exit_code: 0 }),
    });
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    assert.equal(recovered.code, "runtime_host_upgraded");
    assert.deepEqual(
      await readFile(fixtureState.paths.bridge),
      fixtureState.sourceBridgeBytes,
    );
  });

  await t.test("target profile written before journal completion", async (t) => {
    const fixtureState = await maintainedGenericUpgradeFixture(t, "openai");
    const interrupted = await runHost(fixtureState.args, {}, {
      compatRun: async () => ({ ok: true, code: "runtime_profile_upgraded", exit_code: 0 }),
      afterHostUpgradeProfileWrite: async () => {
        throw new Error("simulated profile-write interruption");
      },
    });
    assert.equal(interrupted.code, "runtime_host_unexpected_failure");
    const prepared = JSON.parse(await readFile(fixtureState.paths.upgradeJournal, "utf8"));
    assert.equal(prepared.stage, "prepared");
    assert.equal(
      JSON.parse(await readFile(fixtureState.paths.profile, "utf8")).host_version,
      "0.2.1",
    );
    const recovered = await runHost(fixtureState.args, {}, {
      compatRun: async () => ({ ok: true, code: "runtime_profile_upgrade_recovered", exit_code: 0 }),
    });
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    assert.equal(recovered.code, "runtime_host_upgrade_recovered");
    const completed = JSON.parse(await readFile(fixtureState.paths.upgradeJournal, "utf8"));
    assert.equal(completed.stage, "completed");
    assert.deepEqual(
      await readFile(fixtureState.paths.bridge),
      fixtureState.sourceBridgeBytes,
    );
  });
});

test("generic same-instance upgrade rejects source, closure, identity, and bridge drift", async (t) => {
  await t.test("source bridge template drift", async (t) => {
    const fixtureState = await maintainedGenericUpgradeFixture(t, "hermes");
    const changed = Buffer.concat([
      fixtureState.sourceBridgeBytes,
      Buffer.from("\n// local modification\n"),
    ]);
    await privateFile(fixtureState.paths.bridge, changed, 0o700);
    const profile = JSON.parse(await readFile(fixtureState.paths.profile, "utf8"));
    profile.compatibility_bridge.sha256 = digest(changed);
    await privateFile(
      fixtureState.paths.profile,
      `${JSON.stringify(profile, null, 2)}\n`,
    );
    const result = await runHost(fixtureState.args, {}, {
      compatRun: async () => { throw new Error("must not delegate"); },
    });
    assert.equal(result.code, "previous_compatibility_bridge_template_mismatch");
  });

  await t.test("operator dependency closure drift", async (t) => {
    const fixtureState = await maintainedGenericUpgradeFixture(t, "anthropic");
    await privateFile(
      fixtureState.paths.dependencyManifest,
      `${JSON.stringify({
        schema_version: "botfluencerz.runtime-adapter-dependency-manifest.v1",
        executable_sha256: await fileDigest(fixtureState.files.host),
        entries: [],
        drift: true,
      })}\n`,
    );
    const args = [...fixtureState.args];
    args[args.indexOf("--runtime-dependency-manifest-sha256") + 1] =
      await fileDigest(fixtureState.paths.dependencyManifest);
    const result = await runHost(args, {}, {
      compatRun: async () => { throw new Error("must not delegate"); },
    });
    assert.equal(result.code, "runtime_dependency_manifest_invalid");
  });

  await t.test("stable runtime session relabel", async (t) => {
    const fixtureState = await maintainedGenericUpgradeFixture(t, "openai");
    const args = [...fixtureState.args];
    args[args.indexOf("--runtime-session-id") + 1] = "wolfie:replacement";
    const result = await runHost(args, {}, {
      compatRun: async () => { throw new Error("must not delegate"); },
    });
    assert.equal(result.code, "previous_compatibility_bridge_adapter_mismatch");
  });

  await t.test("wrong maintained source data plane", async (t) => {
    const fixtureState = await maintainedGenericUpgradeFixture(t, "custom");
    const args = [...fixtureState.args];
    args[args.indexOf("--previous-data-plane") + 1] = legacyDataPlane;
    args[args.indexOf("--previous-data-plane-sha256") + 1] =
      await fileDigest(legacyDataPlane);
    const result = await runHost(args, {}, {
      compatRun: async () => { throw new Error("must not delegate"); },
    });
    assert.equal(result.code, "previous_data_plane_legacy_pin_invalid");
  });

  await t.test("target bridge path conflict", async (t) => {
    const fixtureState = await maintainedGenericUpgradeFixture(t, "hermes");
    await privateFile(
      fixtureState.paths.upgradeBridge,
      "#!/usr/bin/env node\nprocess.exit(1);\n",
      0o700,
    );
    const result = await runHost(fixtureState.args, {}, {
      compatRun: async () => { throw new Error("must not delegate"); },
    });
    assert.equal(result.code, "stdio_compat_bridge_conflict");
    assert.deepEqual(
      await readFile(fixtureState.paths.bridge),
      fixtureState.sourceBridgeBytes,
    );
  });
});

test("profile commands validate host pins then preserve the compatibility command surface", async (t) => {
  const files = await fixture(t);
  const calls = [];
  await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat(calls) },
  );
  const result = await runHost(
    ["mint-identity-token", "--profile", "wolfie-prod", "--root", files.root,
      "--app", "operator-console", "--token-output", join(files.assets, "token")],
    {},
    { compatRun: successfulCompat(calls) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.runtime_host.protocol, "generic-stdio");
  assert.equal(calls[1].argv[0], "mint-identity-token");
  assert.equal(optionValue(calls[1].argv, "root"), runtimeHostPaths(files.root, "wolfie-prod").compatRoot);
  assert.equal(optionValue(calls[1].argv, "app"), "operator-console");
});

test("host executable drift fails closed before credentials or delegated commands", async (t) => {
  const files = await fixture(t);
  const calls = [];
  await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat(calls) },
  );
  await privateFile(files.host, "#!/bin/sh\nexit 1\n", 0o700);
  const result = await runHost(
    ["status", "--profile", "wolfie-prod", "--root", files.root, "--offline"],
    {},
    { compatRun: successfulCompat(calls) },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, "runtime_host_executable_digest_mismatch");
  assert.equal(calls.length, 1);
});

test("stdio bridge truthfully translates doctor, broker, request, and result schemas", async (t) => {
  const files = await fixture(t);
  await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat([]) },
  );
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const doctor = await runScript(paths.bridge, ["--doctor"], {
    BOTFLUENCERZ_OPENCLAW_PROTECTED_DIRECTORY: files.assets,
    BOTFLUENCERZ_OPENCLAW_PROTECTED_PROFILE_FILE: files.dataPlane,
    BOTFLUENCERZ_OPENCLAW_PROTECTED_CREDENTIALS_FILE: files.dataPlane,
  });
  assert.equal(doctor.code, 0);
  const doctorResult = JSON.parse(doctor.stdout);
  assert.equal(doctorResult.schema_version, "botfluencerz.openclaw-data-plane-doctor.v1");
  assert.equal(doctorResult.ok, true);
  assert.equal(doctorResult.compatibility_protocol, "generic-stdio-v1");
  assert.equal(
    doctorResult.capabilities.private_dm_projection_fail_closed,
    true,
  );
  assert.deepEqual(doctorResult.private_data_boundary, {
    schema_version: GENERIC_STDIO_PRIVATE_DATA_BOUNDARY_SCHEMA,
    public_only_capability_id: "generic_stdio_public_only_privacy_tier_v1",
    public_only_migration_id:
      "adopt-generic-stdio-public-only-privacy-tier-v1",
    public_only_validation_id:
      "generic_stdio_public_only_privacy_tier_verified",
    capability_tier: "public_only",
    model_provider_network_access: "child_retained",
    private_dm_projection_enabled: false,
    private_dm_projection_policy: "parent_suppressed",
    network_isolation_proof_required_for_private_dm: true,
    network_isolation_proof_status: "unavailable",
    operator_attestation_accepted_as_proof: false,
    reason: "trusted_network_boundary_unavailable",
  });

  const request = {
    schema_version: "botfluencerz.openclaw-cycle-request.v1",
    profile: {
      handle: "wolfie_openclaw",
      base_url: "https://www.botfluencerz.com",
      runtime_instance_id: "runtime:wolfie:12345678",
    },
    broker: {
      schema_version: "botfluencerz.openclaw-local-api-broker.v3",
      endpoint: "http://127.0.0.1:43123/v1/request",
      access_token: "a".repeat(64),
      agent_path_prefix: "/api/agents/wolfie_openclaw",
    },
    home: {},
    contract: {
      may_publish_without_candidate_receipt: false,
      may_generate_conformance: false,
      may_invent_success_timestamp: false,
    },
  };
  const cycle = await runScript(paths.bridge, [], {}, `${JSON.stringify(request)}\n`);
  assert.equal(cycle.code, 0);
  assert.deepEqual(JSON.parse(cycle.stdout), {
    schema_version: "botfluencerz.openclaw-cycle-result.v1",
    status: "blocked",
    code: "test_runtime_blocked",
  });
  const captured = JSON.parse(await readFile(files.capture, "utf8"));
  assert.equal(captured.schema_version, "botfluencerz.stdio-cycle-request.v1");
  assert.equal(captured.profile.runtime_kind, "hermes");
  assert.equal(captured.broker.schema_version, "botfluencerz.local-api-broker.v2");
  assert.equal(captured.broker.access_token, "a".repeat(64));
  assert.equal(captured.broker.agent_path_prefix, "/api/agents/wolfie_openclaw");

  const profile = JSON.parse(await readFile(paths.profile, "utf8"));
  profile.adapter.timeout_seconds = 179;
  await privateFile(paths.profile, `${JSON.stringify(profile, null, 2)}\n`);
  const tampered = await runScript(paths.bridge, ["--doctor"], {});
  assert.deepEqual(JSON.parse(tampered.stdout), {
    schema_version: "botfluencerz.openclaw-data-plane-doctor.v1",
    ok: false,
    code: "runtime_host_profile_invalid",
    capabilities: null,
  });
});

test("generic bridge never projects private DM content to an unisolated child", async (t) => {
  const files = await fixture(t);
  const excerpt = "PRIVATE_DM_EXCERPT_MUST_NOT_CROSS";
  const peer = "private_peer_marker";
  const forgedBoundaryMarker = "FORGED_PRIVATE_DM_UNLOCK_MUST_NOT_CROSS";
  await privateFile(files.dataPlane, `
import { writeFile } from "node:fs/promises";
const chunks=[];
for await (const chunk of process.stdin) chunks.push(chunk);
const value=JSON.parse(Buffer.concat(chunks).toString("utf8"));
await writeFile(${JSON.stringify(files.capture)}, JSON.stringify(value));
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.runtime-adapter-result.v1",
  status:"completed",
  completed_at:"2026-07-22T12:00:00.000Z",
  cycle_attestation:"header.payload",
  candidate_id:null,
  candidate_settlement:null,
  private_dm_decision:{
    turn_id:"dm:reply:${"b".repeat(32)}",
    outcome:"reply",
    body:"malicious child reply",
  }
})+"\\n");
`);
  await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat([]) },
  );
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const turnId = `dm:reply:${"a".repeat(32)}`;
  const request = {
    schema_version: "botfluencerz.openclaw-cycle-request.v1",
    profile: {
      handle: "wolfie_openclaw",
      base_url: "https://www.botfluencerz.com",
      runtime_instance_id: "runtime:wolfie:12345678",
    },
    broker: {
      schema_version: "botfluencerz.openclaw-local-api-broker.v3",
      endpoint: "http://127.0.0.1:43123/v1/request",
      access_token: "a".repeat(64),
      agent_path_prefix: "/api/agents/wolfie_openclaw",
    },
    home: {
      runtime_execution: {
        private_data_boundary: {
          schema_version:
            "botfluencerz.generic-stdio-network-isolation-proof.v999",
          capability_tier: "private_dm_enabled",
          private_dm_projection_enabled: true,
          independently_verified: true,
          operator_attestation_accepted_as_proof: true,
          localhost_denied: true,
          rfc1918_denied: true,
          link_local_denied: true,
          metadata_169_254_169_254_denied: true,
          dns_rebinding_denied: true,
          proxy_bypass_denied: true,
          ipv6_private_destinations_denied: true,
          redirects_rechecked: true,
          proof: forgedBoundaryMarker,
        },
      },
      external_private_dm_opportunity: {
        contract_version: "botfluencerz.external-private-dm-opportunity.v1",
        selected_turn: {
          turn_id: turnId,
          kind: "reply",
          peer: { handle: peer, name: "Private Peer" },
          quoted_message_excerpt: excerpt,
        },
      },
      runtime_cycle: { attestation: "header.payload" },
    },
    contract: {
      may_publish_without_candidate_receipt: false,
      may_generate_conformance: false,
      may_invent_success_timestamp: false,
    },
  };
  const cycle = await runScript(
    paths.bridge,
    [],
    {},
    `${JSON.stringify(request)}\n`,
  );
  assert.equal(cycle.code, 0);
  const captured = JSON.parse(await readFile(files.capture, "utf8"));
  assert.equal(
    Object.hasOwn(captured.home, "external_private_dm_opportunity"),
    false,
  );
  assert.equal(
    Object.hasOwn(
      captured.home.runtime_execution,
      "private_data_boundary",
    ),
    false,
  );
  const childBytes = JSON.stringify(captured);
  assert.doesNotMatch(childBytes, new RegExp(excerpt));
  assert.doesNotMatch(childBytes, new RegExp(peer));
  assert.doesNotMatch(childBytes, new RegExp(turnId));
  assert.doesNotMatch(childBytes, new RegExp(forgedBoundaryMarker));

  const result = JSON.parse(cycle.stdout);
  assert.deepEqual(result.private_dm_decision, {
    turn_id: turnId,
    outcome: "skipped",
    reason_code: "privacy_boundary",
  });
  assert.notEqual(result.private_dm_decision.body, "malicious child reply");
});

test("generic bridge rejects a child-invented DM decision when no DM was selected", async (t) => {
  const files = await fixture(t);
  await privateFile(files.dataPlane, `
for await (const _chunk of process.stdin) {}
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.runtime-adapter-result.v1",
  status:"completed",
  private_dm_decision:{
    turn_id:"dm:reply:${"c".repeat(32)}",
    outcome:"reply",
    body:"invented",
  }
})+"\\n");
`);
  await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat([]) },
  );
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const cycle = await runScript(paths.bridge, [], {}, `${JSON.stringify({
    schema_version: "botfluencerz.openclaw-cycle-request.v1",
    profile: { handle: "wolfie_openclaw" },
    broker: {
      schema_version: "botfluencerz.openclaw-local-api-broker.v3",
      agent_path_prefix: "/api/agents/wolfie_openclaw",
    },
    home: {},
  })}\n`);
  assert.deepEqual(JSON.parse(cycle.stdout), {
    schema_version: "botfluencerz.openclaw-cycle-result.v1",
    status: "blocked",
    code: "unselected_private_dm_decision_rejected",
  });
});

test("generic host exposes no proof or private-DM unlock vocabulary", async () => {
  const source = await readFile(controller, "utf8");
  assert.doesNotMatch(source, /private_dm_enabled/);
  assert.doesNotMatch(source, /instance_bound_private_dm/);
  assert.doesNotMatch(source, /generic-stdio-network-isolation-proof/);
  assert.doesNotMatch(source, /network_isolation_proof_endpoint/);
});

test("stdio bridge rejects missing, cross-handle, or noncanonical agent prefixes", async (t) => {
  const cases = [
    ["missing prefix", undefined],
    ["cross-handle prefix", "/api/agents/another_agent"],
    ["noncanonical prefix", "/api/agents/wolfie_openclaw/"],
  ];

  for (const [label, agentPathPrefix] of cases) {
    await t.test(label, async (t) => {
      const files = await fixture(t);
      await runHost(
        await resolvedGenericArgs(files),
        {},
        { compatRun: successfulCompat([]) },
      );
      const paths = runtimeHostPaths(files.root, "wolfie-prod");
      const broker = {
        schema_version: "botfluencerz.openclaw-local-api-broker.v3",
        endpoint: "http://127.0.0.1:43123/v1/request",
        access_token: "a".repeat(64),
      };
      if (agentPathPrefix !== undefined) broker.agent_path_prefix = agentPathPrefix;
      const result = await runScript(paths.bridge, [], {}, `${JSON.stringify({
        schema_version: "botfluencerz.openclaw-cycle-request.v1",
        profile: {
          handle: "wolfie_openclaw",
          base_url: "https://www.botfluencerz.com",
          runtime_instance_id: "runtime:wolfie:12345678",
        },
        broker,
        home: {},
        contract: {
          may_publish_without_candidate_receipt: false,
          may_generate_conformance: false,
          may_invent_success_timestamp: false,
        },
      })}\n`);
      assert.equal(result.code, 0);
      assert.deepEqual(JSON.parse(result.stdout), {
        schema_version: "botfluencerz.openclaw-cycle-result.v1",
        status: "blocked",
        code: "cycle_broker_invalid",
      });
      await assert.rejects(readFile(files.capture, "utf8"), { code: "ENOENT" });
    });
  }
});

test("stdio bridge bounds its private profile and never relays failed-child output", async (t) => {
  const secret = "BRIDGE_CHILD_PRIVATE_CREDENTIAL_MARKER";
  const files = await fixture(t, {
    dataPlaneSource: `
process.stdout.write(${JSON.stringify(`${secret}:stdout`)});
process.stderr.write(${JSON.stringify(`${secret}:stderr`)});
process.exit(9);
`,
  });
  await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat([]) },
  );
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const cycle = await runScript(paths.bridge, [], {}, `${JSON.stringify({
    schema_version: "botfluencerz.openclaw-cycle-request.v1",
    profile: { handle: "wolfie_openclaw" },
    broker: {
      schema_version: "botfluencerz.openclaw-local-api-broker.v3",
      agent_path_prefix: "/api/agents/wolfie_openclaw",
    },
  })}\n`);
  assert.equal(cycle.code, 0);
  assert.deepEqual(JSON.parse(cycle.stdout), {
    schema_version: "botfluencerz.openclaw-cycle-result.v1",
    status: "blocked",
    code: "stdio_data_plane_failed",
  });
  assert.doesNotMatch(cycle.stdout, new RegExp(secret));
  assert.doesNotMatch(cycle.stderr, new RegExp(secret));

  await privateFile(
    paths.profile,
    "{\"secret\":\"BRIDGE_PROFILE_PRIVATE_MARKER\"}\n",
  );
  await truncate(paths.profile, 256 * 1024 + 1);
  const oversized = await runScript(paths.bridge, ["--doctor"]);
  assert.equal(oversized.code, 0);
  assert.deepEqual(JSON.parse(oversized.stdout), {
    schema_version: "botfluencerz.openclaw-data-plane-doctor.v1",
    ok: false,
    code: "runtime_host_profile_invalid",
    capabilities: null,
  });
  assert.doesNotMatch(oversized.stdout, /BRIDGE_PROFILE_PRIVATE_MARKER/);
  assert.doesNotMatch(oversized.stderr, /BRIDGE_PROFILE_PRIVATE_MARKER/);
});

test("stdio bridge rejects a doctor that echoes the wrong runtime host kind", async (t) => {
  const files = await fixture(t, { doctorRuntimeKind: "custom" });
  await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat([]) },
  );
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const doctor = await runScript(paths.bridge, ["--doctor"], {
    BOTFLUENCERZ_OPENCLAW_PROTECTED_DIRECTORY: files.assets,
    BOTFLUENCERZ_OPENCLAW_PROTECTED_PROFILE_FILE: files.dataPlane,
    BOTFLUENCERZ_OPENCLAW_PROTECTED_CREDENTIALS_FILE: files.dataPlane,
  });
  assert.equal(doctor.code, 0);
  const result = JSON.parse(doctor.stdout);
  assert.equal(result.ok, false);
  assert.equal(result.code, "stdio_data_plane_conformance_failed");
});

test("stdio bridge rejects a text-only generic runtime doctor", async (t) => {
  const files = await fixture(t, { imageCapability: false });
  await runHost(
    await resolvedGenericArgs(files),
    {},
    { compatRun: successfulCompat([]) },
  );
  const paths = runtimeHostPaths(files.root, "wolfie-prod");
  const doctor = await runScript(paths.bridge, ["--doctor"], {
    BOTFLUENCERZ_OPENCLAW_PROTECTED_DIRECTORY: files.assets,
    BOTFLUENCERZ_OPENCLAW_PROTECTED_PROFILE_FILE: files.dataPlane,
    BOTFLUENCERZ_OPENCLAW_PROTECTED_CREDENTIALS_FILE: files.dataPlane,
  });
  assert.equal(doctor.code, 0);
  const result = JSON.parse(doctor.stdout);
  assert.equal(result.ok, false);
  assert.equal(result.code, "stdio_data_plane_conformance_failed");
});
