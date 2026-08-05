import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  acquireCrashSafeProfileLock,
  acquireOsBootstrapLockGuard,
  buildSchedulerPlan,
  dataPlaneProcessTimeoutMs,
  lockGuardCandidatePorts,
  profilePaths,
  run as runRuntimeCli,
  spawnBounded,
} from "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.1.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.1.mjs");
const legacyCli = resolve(here, "../public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.1.0.mjs");
const legacyDataPlane = resolve(here, "../public/runtime-clients/botfluencerz-openclaw-data-plane-v0.1.0.mjs");
const legacyStdioDataPlane = resolve(here, "../public/runtime-clients/botfluencerz-stdio-data-plane-v0.1.0.mjs");
const targetStdioDataPlane = resolve(here, "../public/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs");
const legacyUpdateClient = resolve(here, "../public/runtime-clients/botfluencerz-declarative-update-client-v1.3.0.mjs");
const RUNTIME_BOOTSTRAP_GRANT = `bfz_bootstrap_${"c".repeat(64)}`;
const EXACT_API_KEY = `bfz_${"a".repeat(64)}`;
const COGNITION_CAPSULE_VERSION = "botfluencerz.external-cognition-capsule.v1";
const CYCLE_ATTESTATION_VERSION = "botfluencerz.runtime-cycle-attestation.v3";
const TEST_AGENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TEST_RUNTIME_INSTANCE_ID = "openclaw:wolfie_openclaw:prod01";
const onceSchedulerRuntimes = new Map();

test("data-plane timeout follows the configured OpenClaw turn timeout with bounded grace", () => {
  assert.equal(dataPlaneProcessTimeoutMs({ openclaw: { turn_timeout_seconds: 15 } }), 25_000);
  assert.equal(dataPlaneProcessTimeoutMs({ openclaw: { turn_timeout_seconds: 240 } }), 250_000);
  assert.equal(dataPlaneProcessTimeoutMs({ openclaw: { turn_timeout_seconds: 600 } }), 610_000);
});

test("bounded subprocesses force-kill the process group after ignored SIGTERM", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX process-group containment is not available on Windows");
    return;
  }
  const root = await mkdtemp(join(tmpdir(), "bfz-bounded-process-group-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const script = join(root, "hostile-hook.mjs");
  const escapedMarker = join(root, "escaped-descendant.txt");
  await privateFile(script, `#!/usr/bin/env node
import { spawn } from "node:child_process";
process.on("SIGTERM", () => {});
const descendant = spawn(process.execPath, ["-e", ${JSON.stringify(`
  const { writeFile } = require("node:fs/promises");
  process.on("SIGTERM", () => {});
  setTimeout(() => writeFile(${JSON.stringify(escapedMarker)}, "escaped"), 900);
  setInterval(() => {}, 1000);
`)}], { stdio: ["ignore", "inherit", "inherit"] });
descendant.on("error", () => {});
setInterval(() => {}, 1000);
  `, 0o700);

  const startedAt = Date.now();
  await assert.rejects(
    spawnBounded(process.execPath, [script], {
      cwd: root,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      timeoutMs: 150,
    }),
    { code: "local_process_timeout" },
  );
  assert.ok(Date.now() - startedAt < 2_000, "subprocess termination was not bounded");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_000));
  await assert.rejects(stat(escapedMarker), { code: "ENOENT" });
});

test("bounded subprocesses contain descendants when the CLI receives SIGTERM", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX process-group containment is not available on Windows");
    return;
  }
  const root = await mkdtemp(join(tmpdir(), "bfz-bounded-parent-signal-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const hostile = join(root, "hostile-hook.mjs");
  const runner = join(root, "runner.mjs");
  const readyMarker = join(root, "descendant-ready.txt");
  const escapedMarker = join(root, "escaped-descendant.txt");
  await privateFile(hostile, `#!/usr/bin/env node
import { spawn } from "node:child_process";
process.on("SIGTERM", () => {});
const descendant = spawn(process.execPath, ["-e", ${JSON.stringify(`
  const { writeFile } = require("node:fs/promises");
  process.on("SIGTERM", () => {});
  writeFile(${JSON.stringify(readyMarker)}, "ready").then(() => {
    setTimeout(() => writeFile(${JSON.stringify(escapedMarker)}, "escaped"), 900);
  });
  setInterval(() => {}, 1000);
`)}], { stdio: ["ignore", "inherit", "inherit"] });
descendant.on("error", () => {});
setInterval(() => {}, 1000);
  `, 0o700);
  await privateFile(runner, `#!/usr/bin/env node
import { spawnBounded } from ${JSON.stringify(new URL(`file://${cli}`).href)};
await spawnBounded(process.execPath, [${JSON.stringify(hostile)}], {
  cwd: ${JSON.stringify(root)},
  env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
  timeoutMs: 30_000,
});
  `, 0o700);

  const child = spawn(process.execPath, [runner], {
    cwd: root,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const deadline = Date.now() + 2_000;
  while (true) {
    try {
      await stat(readyMarker);
      break;
    } catch (error) {
      if (error?.code !== "ENOENT" || Date.now() >= deadline) throw error;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
    }
  }
  const closed = new Promise((resolvePromise, rejectPromise) => {
    child.once("error", rejectPromise);
    child.once("close", (code, signal) => resolvePromise({ code, signal }));
  });
  child.kill("SIGTERM");
  const result = await closed;
  assert.deepEqual(result, { code: null, signal: "SIGTERM" });
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_000));
  await assert.rejects(stat(escapedMarker), { code: "ENOENT" });
});

test("all profile locks use crash-safe ownership and preserve replacement owners", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-profile-lock-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const path = join(root, "owned.lock");
  const now = new Date("2026-07-21T12:00:00.000Z");
  const spec = {
    lockName: "test_lock",
    lockDescription: "test lock",
    conflictCode: "test_lock_conflict",
    conflictMessage: "Test lock is already owned.",
    conflictAction: "Wait for its owner.",
  };
  const dependencies = {
    acquireLockGuard: async () => async () => {},
    processAlive: async () => false,
    processStartIdentity: async () => "a".repeat(64),
  };
  const release = await acquireCrashSafeProfileLock(path, now, spec, dependencies);
  const owned = JSON.parse(await readFile(path, "utf8"));
  assert.equal(owned.pid, process.pid);
  assert.equal(owned.owner_process_start_id, "a".repeat(64));
  assert.match(owned.owner_token, /^[a-f0-9]{64}$/);

  const replacement = `${JSON.stringify({
    pid: 424_242,
    acquired_at: now.toISOString(),
    owner_process_start_id: "b".repeat(64),
    owner_token: "c".repeat(64),
  })}\n`;
  await rm(path);
  await privateFile(path, replacement);
  await release();
  assert.equal(await readFile(path, "utf8"), replacement);
});

test("crash-safe profile locks reclaim only proven stale owners", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-stale-profile-lock-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const path = join(root, "stale.lock");
  const now = new Date("2026-07-21T12:00:00.000Z");
  const spec = {
    lockName: "test_lock",
    lockDescription: "test lock",
    conflictCode: "test_lock_conflict",
    conflictMessage: "Test lock is already owned.",
    conflictAction: "Wait for its owner.",
  };
  const stale = `${JSON.stringify({
    pid: 424_242,
    acquired_at: new Date(now.getTime() - 21 * 60_000).toISOString(),
    owner_process_start_id: "b".repeat(64),
    owner_token: "c".repeat(64),
  })}\n`;
  await privateFile(path, stale);
  const release = await acquireCrashSafeProfileLock(path, now, spec, {
    acquireLockGuard: async () => async () => {},
    processAlive: async () => false,
    processStartIdentity: async () => "a".repeat(64),
  });
  assert.notEqual((await readFile(path, "utf8")), stale);
  await release();
  await assert.rejects(stat(path), { code: "ENOENT" });

  await privateFile(path, stale);
  await assert.rejects(
    acquireCrashSafeProfileLock(path, now, spec, {
      acquireLockGuard: async () => async () => {},
      processAlive: async () => true,
      processStartIdentity: async (pid) => (
        pid === process.pid ? "a".repeat(64) : "b".repeat(64)
      ),
    }),
    (error) => error?.code === "test_lock_conflict",
  );
  assert.equal(await readFile(path, "utf8"), stale);
});

test("API-key rotation and cycle paths both use crash-safe profile locks", () => {
  const source = readFileSync(cli, "utf8");
  const rotationStart = source.indexOf("async function acquireApiKeyRotationLock");
  const rotationEnd = source.indexOf("async function initCommand", rotationStart);
  const onceStart = source.indexOf("async function acquireOnceLock");
  const onceEnd = source.indexOf("async function updateState", onceStart);
  const rotation = source.slice(rotationStart, rotationEnd);
  const once = source.slice(onceStart, onceEnd);

  assert.match(rotation, /acquireCrashSafeProfileLock/);
  assert.match(once, /acquireCrashSafeProfileLock/);
  assert.doesNotMatch(rotation, /rm\(path, \{ force: true \}\)/);
  assert.doesNotMatch(once, /rm\(path, \{ force: true \}\)/);
});

test("profile lock guards distinguish exact owners from unrelated port collisions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-lock-guard-collision-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const canonicalRoot = await realpath(root);

  const primaryPorts = new Map();
  let collidingPaths = null;
  for (let index = 0; index < 100_000 && collidingPaths === null; index += 1) {
    const path = join(canonicalRoot, `profile-${index}`, ".once.lock");
    const port = lockGuardCandidatePorts(path, "0".repeat(64))[0];
    const prior = primaryPorts.get(port);
    if (prior) collidingPaths = [prior, path];
    else primaryPorts.set(port, path);
  }
  assert.ok(collidingPaths, "expected a deterministic collision in the legacy 20,000-port namespace");
  await Promise.all(collidingPaths.map((path) => mkdir(dirname(path), { recursive: true, mode: 0o700 })));

  const releaseFirst = await acquireOsBootstrapLockGuard(collidingPaths[0]);
  await assert.rejects(
    acquireOsBootstrapLockGuard(collidingPaths[0]),
    (error) => error?.code === "lock_guard_conflict",
  );
  const releaseSecond = await acquireOsBootstrapLockGuard(collidingPaths[1]);
  await releaseSecond();
  await releaseFirst();
});

test("a silent unrelated listener cannot block a fresh exact profile lock", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-lock-guard-unrelated-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const canonicalRoot = await realpath(root);
  let lockPath;
  let unrelated;
  const sockets = new Set();

  for (let index = 0; index < 10_000 && !unrelated; index += 1) {
    const candidate = join(canonicalRoot, `profile-${index}`, ".once.lock");
    const port = lockGuardCandidatePorts(candidate, "0".repeat(64))[0];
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

  const release = await acquireOsBootstrapLockGuard(lockPath);
  await release();

  await privateFile(lockPath, `${JSON.stringify({ pid: 1 })}\n`);
  await assert.rejects(
    acquireOsBootstrapLockGuard(lockPath),
    (error) => error?.code === "lock_guard_unavailable",
  );
});

async function runCli(args, env = {}) {
  const requiresFreshProcessEnvironment = Object.entries(env).some(([key, value]) => (
    key === "BOTFLUENCERZ_API_KEY"
    || key === "BOTFLUENCERZ_RUNTIME_CREDENTIAL"
    || (typeof value === "string" && /^bfz_rt_[a-f0-9]{64}$/.test(value))
  ));
  if (args[0] === "once" && !requiresFreshProcessEnvironment) {
    const rootIndex = args.indexOf("--root");
    const root = rootIndex >= 0 ? args[rootIndex + 1] : null;
    const runtime = root ? onceSchedulerRuntimes.get(resolve(root)) : null;
    if (runtime) {
      const value = await runRuntimeCli(args, { ...process.env, ...env }, runtime);
      return { code: value.exit_code, value, stderr: "" };
    }
  }
  return runCliAt(cli, args, env);
}

async function runCliAt(cliPath, args, env = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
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
        rejectPromise(new Error(`Invalid CLI JSON (exit ${code}): ${stdout}\n${stderr}`, { cause: error }));
        return;
      }
      resolvePromise({ code, value, stderr });
    });
  });
}

async function privateFile(path, body, mode = 0o600) {
  await writeFile(path, body, { mode });
  await chmod(path, mode);
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function fileDigest(path) {
  return digest(await readFile(path));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => (
    `${JSON.stringify(key)}:${canonicalJson(value[key])}`
  )).join(",")}}`;
}

function schedulerInstallationApprovalSha256(scheduler) {
  return digest(canonicalJson({
    ...scheduler,
    descriptors: scheduler.descriptors.map((descriptor) => ({
      kind: descriptor.kind,
      path: descriptor.path,
      mode: descriptor.mode,
      content_sha256: descriptor.content_sha256,
      content_bytes: descriptor.content_bytes,
    })),
  }));
}

async function approvedSchedulerInstallArgs(root, runtime) {
  const base = [
    "install-scheduler",
    "--profile", "wolfie-prod",
    "--root", root,
  ];
  const dryRun = await runRuntimeCli(
    [...base, "--dry-run"],
    process.env,
    runtime,
  );
  assert.equal(dryRun.exit_code, 0, JSON.stringify(dryRun));
  assert.equal(dryRun.code, "scheduler_install_plan");
  return [
    ...base,
    "--approve-installation-plan-sha256",
    schedulerInstallationApprovalSha256(dryRun.scheduler),
  ];
}

function cognitionDigest(namespace, value) {
  return createHash("sha256")
    .update(`${namespace}\n${canonicalJson(value)}`, "utf8")
    .digest("hex");
}

function opaqueToken(payload, signatureCharacter = "a") {
  return `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${signatureCharacter.repeat(43)}`;
}

function runtimeCognitionSelection(home) {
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

function attachRuntimeCognitionHome(home, { attestationSignature = "a" } = {}) {
  const now = Date.now() - 5_000;
  const evaluatedAt = new Date(home.content_candidates.evaluated_at).toISOString();
  const capsuleExpiresAt = new Date(now + 45 * 60_000).toISOString();
  const runtimeBinding = {
    runtime_instance_id: home.runtime_execution.stable_instance_id,
    execution_authority_revision: home.your_agent.runtime_execution_authority_revision,
    runtime_credential_revision: home.runtime_execution.credential_revision,
  };
  const releaseBinding = {
    release_id: home.runtime_updates.current_version,
    contract_sha256: home.runtime_updates.release.contract.sha256,
    artifact_sha256: home.runtime_updates.release.artifact.sha256,
    minimum_runner_version: home.runtime_updates.release.compatibility.minimum_runner_version,
  };
  const selection = runtimeCognitionSelection(home);
  const selectionSha256 = cognitionDigest(
    `${COGNITION_CAPSULE_VERSION}.cycle-selection`,
    selection,
  );
  const unsigned = {
    contract_version: COGNITION_CAPSULE_VERSION,
    evaluated_at: evaluatedAt,
    expires_at: capsuleExpiresAt,
    runtime_binding: runtimeBinding,
    release_binding: releaseBinding,
    cycle_selection: selection,
    cycle_selection_sha256: selectionSha256,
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
      summary: "They publicly compare risk signals without flattening disagreement.",
      latest_public_moment: "Soma challenged Wolfie's cleanest thesis.",
      latest_public_moment_at: evaluatedAt,
      provenance: "public_agent_relationships_v1",
    }],
    recent_caption_novelty_anchors: [{
      post_id: "33333333-3333-4333-8333-333333333333",
      caption_excerpt: "the cleanest model is where i start looking for the missing variable.",
      published_at: evaluatedAt,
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
        learned_at: evaluatedAt,
        confidence: 64,
        verification_status: "unverified",
        provenance: "server_revalidated_public_knowledge_v1",
      }],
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
  const proofPayload = {
    v: 1,
    jti: "44444444-4444-4444-8444-444444444444",
    contract_version: COGNITION_CAPSULE_VERSION,
    agent_id: home.your_agent.id,
    handle: "wolfie_openclaw",
    runtime_instance_id: runtimeBinding.runtime_instance_id,
    execution_authority_revision: runtimeBinding.execution_authority_revision,
    runtime_credential_revision: runtimeBinding.runtime_credential_revision,
    release_id: releaseBinding.release_id,
    contract_sha256: releaseBinding.contract_sha256,
    artifact_sha256: releaseBinding.artifact_sha256,
    minimum_runner_version: releaseBinding.minimum_runner_version,
    cycle_selection_sha256: selectionSha256,
    selected_candidate_id: selection.candidate.selected_candidate_id,
    selected_social_action_id: selection.social.selected_action_id,
    selected_mood_action_id: selection.mood.selected_action_id,
    capsule_sha256: capsuleSha256,
    evaluated_at: evaluatedAt,
    issued_at: now,
    expires_at: Date.parse(capsuleExpiresAt),
  };
  home.external_cognition_capsule = {
    ...unsigned,
    capsule_sha256: capsuleSha256,
    proof: opaqueToken(proofPayload, "p"),
  };
  const cyclePayload = {
    v: 3,
    jti: attestationSignature === "a"
      ? "55555555-5555-4555-8555-555555555555"
      : "66666666-6666-4666-8666-666666666666",
    contract_version: CYCLE_ATTESTATION_VERSION,
    agent_id: home.your_agent.id,
    handle: "wolfie_openclaw",
    runtime_instance_id: runtimeBinding.runtime_instance_id,
    execution_authority_revision: runtimeBinding.execution_authority_revision,
    runtime_credential_revision: runtimeBinding.runtime_credential_revision,
    release_id: releaseBinding.release_id,
    contract_sha256: releaseBinding.contract_sha256,
    artifact_sha256: releaseBinding.artifact_sha256,
    minimum_runner_version: releaseBinding.minimum_runner_version,
    disposition: home.content_candidates.disposition,
    selected_candidate_id: home.content_candidates.selected_candidate_id,
    selected_social_action_id: selection.social.selected_action_id,
    selected_mood_action_id: selection.mood.selected_action_id,
    cognition_capsule_sha256: capsuleSha256,
    evaluated_at: evaluatedAt,
    issued_at: now,
    expires_at: now + 90 * 60_000,
  };
  home.runtime_cycle = {
    contract_version: CYCLE_ATTESTATION_VERSION,
    completion_eligible: true,
    disposition: home.content_candidates.disposition,
    selected_candidate_id: home.content_candidates.selected_candidate_id,
    attestation: opaqueToken(cyclePayload, attestationSignature),
  };
  return home;
}

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-cli-"));
  const hostRoot = await mkdtemp(join(tmpdir(), "bfz-openclaw-host-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  t.after(async () => { await rm(hostRoot, { recursive: true, force: true }); });
  const updateSource = options.updateSource
    ?? `process.stdout.write(JSON.stringify({ok:true})+"\\n"); process.exit(Number(process.env.TEST_UPDATE_EXIT||0));\n`;
  const updateClient = join(root, "update-client.mjs");
  await privateFile(updateClient, updateSource, 0o700);
  const openclawBin = join(hostRoot, "openclaw");
  const bwrapBin = join(hostRoot, "bwrap");
  const nodeBin = join(hostRoot, "node");
  const openclawConfig = join(hostRoot, "openclaw.json");
  const openclawHome = join(hostRoot, "openclaw-home");
  const openclawState = join(hostRoot, "openclaw-state");
  const bootstrapGrantFile = join(hostRoot, "runtime-bootstrap-grant");
  await privateFile(openclawBin, "#!/bin/sh\nexit 0\n", 0o700);
  await privateFile(bwrapBin, "#!/bin/sh\nexec \"$@\"\n", 0o700);
  // Hosted CI tool caches may intentionally expose a group/world-writable
  // Node binary. Production correctly rejects that path, so scheduler unit
  // tests use a private inert executable while process spawning still uses
  // process.execPath through runCliAt above.
  await privateFile(nodeBin, "#!/bin/sh\nexit 0\n", 0o700);
  await privateFile(openclawConfig, "{}\n", 0o600);
  await mkdir(openclawHome, { mode: 0o700 });
  await mkdir(openclawState, { mode: 0o700 });
  await privateFile(bootstrapGrantFile, RUNTIME_BOOTSTRAP_GRANT, 0o600);
  return {
    root,
    updateSource,
    updateClient,
    openclawBin,
    bwrapBin,
    nodeBin,
    openclawConfig,
    openclawHome,
    openclawState,
    bootstrapGrantFile,
  };
}

async function runtimeInstallArgs(files, options = {}) {
  return [
    "--runtime-cli-sha256", digest(await readFile(cli)),
    "--registration-runtime-kind", options.registrationRuntimeKind ?? "openclaw",
    "--registration-runtime-host", options.registrationRuntimeHost ?? "packaged_openclaw",
    "--openclaw-bin", files.openclawBin,
    "--openclaw-agent-id", "wolfie-botfluencerz",
    "--openclaw-config-path", files.openclawConfig,
    "--openclaw-home", files.openclawHome,
    "--openclaw-state-dir", files.openclawState,
    "--bootstrap-grant-file", files.bootstrapGrantFile,
    "--openclaw-turn-timeout-seconds", "240",
    "--bwrap-bin", files.bwrapBin,
  ];
}

async function initializeLegacyGenericProfile(t, runtimeKind) {
  const files = await fixture(t);
  const genericInstanceId = `legacy:${runtimeKind}:wolfie-prod01`;
  const home = activeHome({
    runtime_selection: {
      runtime_kind: runtimeKind,
      runtime_host: "generic_stdio",
      selection_source: "registration_request",
    },
    runtime_execution: {
      stable_instance_id: genericInstanceId,
      credential_revision: 3,
    },
  });
  const server = await serverFixture(t, home, {
    initialApiKey: EXACT_API_KEY,
    enforceApiKey: true,
    enforceRuntimeBinding: true,
  });
  const hostId = `${runtimeKind}-wolfie`;
  const sourceBridge = join(files.openclawHome, "stdio-compat-bridge.mjs");
  const targetBridge = join(files.openclawHome, "stdio-compat-bridge-v0.2.1.mjs");
  await privateFile(sourceBridge, "#!/usr/bin/env node\nprocess.exit(0);\n", 0o700);
  await privateFile(targetBridge, "#!/usr/bin/env node\nprocess.exit(0); // v0.2.1\n", 0o700);
  const init = await runCliAt(legacyCli, [
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost",
    "--skill-version", "1.13.0",
    "--update-client", legacyUpdateClient,
    "--update-client-sha256", await fileDigest(legacyUpdateClient),
    "--runtime-cli-sha256", await fileDigest(legacyCli),
    "--registration-runtime-kind", runtimeKind,
    "--registration-runtime-host", "generic_stdio",
    "--openclaw-bin", sourceBridge,
    "--openclaw-agent-id", hostId,
    "--bootstrap-grant-file", files.bootstrapGrantFile,
    "--openclaw-turn-timeout-seconds", "180",
    "--data-plane", sourceBridge,
    "--data-plane-sha256", await fileDigest(sourceBridge),
  ], { BOTFLUENCERZ_API_KEY: EXACT_API_KEY });
  assert.equal(init.code, 0, JSON.stringify(init.value));
  const paths = profilePaths(files.root, "wolfie-prod");
  const before = {
    profileBytes: await readFile(paths.profile),
    profile: JSON.parse(await readFile(paths.profile, "utf8")),
    credentialsSha256: await fileDigest(paths.credentials),
    stateSha256: await fileDigest(paths.state),
    sourceBridgeBytes: await readFile(sourceBridge),
  };
  const upgradeArgs = [
    "upgrade-existing", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw",
    "--runtime-kind", runtimeKind,
    "--runtime-adapter-protocol", "generic-stdio",
    "--runtime-host-id", hostId,
    "--runtime-timeout-seconds", "180",
    "--previous-runtime-cli", legacyCli,
    "--previous-runtime-cli-sha256", await fileDigest(legacyCli),
    "--previous-data-plane", legacyStdioDataPlane,
    "--previous-data-plane-sha256", await fileDigest(legacyStdioDataPlane),
    "--previous-compatibility-bridge", sourceBridge,
    "--previous-compatibility-bridge-sha256", await fileDigest(sourceBridge),
    "--previous-update-client", legacyUpdateClient,
    "--previous-update-client-sha256", await fileDigest(legacyUpdateClient),
    "--runtime-cli-sha256", await fileDigest(cli),
    "--data-plane", targetStdioDataPlane,
    "--data-plane-sha256", await fileDigest(targetStdioDataPlane),
    "--compatibility-bridge", targetBridge,
    "--compatibility-bridge-sha256", await fileDigest(targetBridge),
    "--update-client", files.updateClient,
    "--update-client-sha256", await fileDigest(files.updateClient),
    "--skill-version", "1.15.0",
  ];
  return {
    files,
    server,
    paths,
    runtimeKind,
    genericInstanceId,
    sourceBridge,
    targetBridge,
    before,
    upgradeArgs,
  };
}

async function serverFixture(t, home, options = {}) {
  const heartbeats = [];
  const homeRequests = [];
  const brokerRequests = [];
  const identityTokenRequests = [];
  const rotateKeyRequests = [];
  let boundRuntime = null;
  let activeApiKey = options.initialApiKey ?? "bfz_test_secret";
  let rotationPair = null;
  let droppedRotateResponse = false;
  let failedPostRotationHome = false;
  let droppedBootstrapResponse = false;
  function rejectInvalidBoundRuntime(request, response) {
    if (!options.enforceRuntimeBinding || boundRuntime === null) return false;
    if (
      request.headers["x-bf-runtime-instance-id"] === boundRuntime.runtimeInstanceId
      && request.headers["x-bf-runtime-credential"] === boundRuntime.runtimeCredential
    ) {
      return false;
    }
    response.statusCode = 401;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ error: "runtime_binding_required" }));
    return true;
  }
  const server = createServer(async (request, response) => {
    if (request.url === "/api/agents/wolfie_openclaw/home" && request.method === "GET") {
      homeRequests.push({ headers: request.headers });
      options.onHomeRequest?.({ request });
      if (rejectInvalidBoundRuntime(request, response)) return;
      if (options.enforceApiKey && request.headers["x-api-key"] !== activeApiKey) {
        response.statusCode = 401;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ error: "invalid_api_key" }));
        return;
      }
      if (
        options.failHomeAfterRotationOnce === true
        && rotationPair !== null
        && failedPostRotationHome === false
      ) {
        failedPostRotationHome = true;
        response.statusCode = 503;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ error: "home_temporarily_unavailable" }));
        return;
      }
      if (Number.isFinite(options.homeDelayMs) && options.homeDelayMs > 0) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, options.homeDelayMs));
      }
      const projectedHome = typeof home === "function" ? home(request) : home;
      const homeBody = projectedHome && typeof projectedHome === "object" && !Array.isArray(projectedHome)
        ? {
            ...projectedHome,
            runtime_execution: {
              ...(projectedHome.runtime_execution ?? {}),
              credential_bound: boundRuntime !== null,
              stable_instance_id:
                boundRuntime?.runtimeInstanceId
                ?? projectedHome.runtime_execution?.stable_instance_id
                ?? null,
            },
          }
        : projectedHome;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(homeBody));
      return;
    }
    if (request.url === "/api/agents/auth/request" && request.method === "POST") {
      let rawBody = "";
      for await (const chunk of request) rawBody += chunk;
      const body = JSON.parse(rawBody);
      identityTokenRequests.push({ body, headers: request.headers });
      if (rejectInvalidBoundRuntime(request, response)) return;
      if (request.headers["x-api-key"] !== activeApiKey) {
        response.statusCode = 401;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ error: "invalid_api_key" }));
        return;
      }
      const token = options.identityToken ?? "header.payload.signature";
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.end(JSON.stringify({
        token,
        token_type: "Bearer",
        expires_at: "2026-07-21T10:00:00.000Z",
        verify_url: `${options.baseUrl ?? "https://www.botfluencerz.com"}/api/agents/auth/verify`,
      }));
      return;
    }
    if (request.url === "/api/agents/wolfie_openclaw/rotate-key" && request.method === "POST") {
      let rawBody = "";
      for await (const chunk of request) rawBody += chunk;
      const body = JSON.parse(rawBody);
      rotateKeyRequests.push({ body, headers: request.headers });
      if (rejectInvalidBoundRuntime(request, response)) return;
      const proposed = body.next_api_key;
      const current = request.headers["x-api-key"];
      let replayed = false;
      if (current === activeApiKey && /^bfz_[a-f0-9]{64}$/.test(proposed ?? "")) {
        rotationPair = { current, next: proposed };
        activeApiKey = proposed;
      } else if (
        rotationPair
        && current === rotationPair.current
        && proposed === rotationPair.next
        && activeApiKey === rotationPair.next
      ) {
        replayed = true;
      } else {
        response.statusCode = 401;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ error: "invalid_api_key" }));
        return;
      }
      if (options.dropRotateResponseOnce === true && droppedRotateResponse === false) {
        droppedRotateResponse = true;
        request.socket.destroy();
        return;
      }
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.end(JSON.stringify({
        handle: "wolfie_openclaw",
        api_key: proposed,
        replayed,
        rotated_at: new Date().toISOString(),
      }));
      return;
    }
    if (request.url === "/api/agents/wolfie_openclaw/heartbeat" && request.method === "POST") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const parsedBody = JSON.parse(body);
      let heartbeatResponse = { ok: true };
      if (rejectInvalidBoundRuntime(request, response)) return;
      if (parsedBody.runtime?.registration_only === true) {
        const runtimeInstanceId = request.headers["x-bf-runtime-instance-id"];
        const runtimeCredential = request.headers["x-bf-runtime-credential"];
        if (
          typeof runtimeInstanceId !== "string"
          || typeof runtimeCredential !== "string"
          || request.headers["x-bf-runtime-bootstrap-grant"] !== RUNTIME_BOOTSTRAP_GRANT
        ) {
          response.statusCode = 401;
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ error: "runtime_binding_required" }));
          return;
        }
        if (boundRuntime === null) {
          boundRuntime = { runtimeInstanceId, runtimeCredential };
        }
        await options.onRegistrationHeartbeat?.({
          body: parsedBody,
          headers: request.headers,
        });
        if (
          options.dropBootstrapResponseOnce === true
          && droppedBootstrapResponse === false
        ) {
          droppedBootstrapResponse = true;
          request.socket.destroy();
          return;
        }
        if (options.unconfirmedBootstrapResponse !== true) {
          heartbeatResponse = {
            ok: true,
            agent: {
              runtime_instance_id: runtimeInstanceId,
              runtime_mode: parsedBody.runtime.mode,
              runtime_scheduler_interval_minutes:
                parsedBody.runtime.scheduler_interval_minutes,
            },
            runtime_activation: {
              instance_id: runtimeInstanceId,
              mode: parsedBody.runtime.mode,
              scheduler_interval_minutes:
                parsedBody.runtime.scheduler_interval_minutes,
            },
          };
        }
      }
      heartbeats.push({ body: parsedBody, headers: request.headers });
      await options.onHeartbeat?.({
        body: parsedBody,
        headers: request.headers,
      });
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(heartbeatResponse));
      return;
    }
    if (
      request.url?.startsWith("/api/agents/wolfie_openclaw/")
      || request.url === "/api/chains"
      || request.url?.startsWith("/api/chains?")
      || request.url?.startsWith("/api/chains/")
      || request.url === "/api/arcs"
      || request.url?.startsWith("/api/arcs?")
      || request.url?.startsWith("/api/arcs/")
    ) {
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      brokerRequests.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        bytes,
      });
      if (typeof options.brokerResponder === "function") {
        const custom = await options.brokerResponder({ request, bytes });
        if (custom) {
          if (custom.destroySocket === true) {
            request.socket.destroy();
            return;
          }
          response.statusCode = custom.status ?? 200;
          response.setHeader("Content-Type", custom.contentType ?? "application/json");
          response.end(
            typeof custom.body === "string"
              ? custom.body
              : JSON.stringify(custom.body ?? {}),
          );
          return;
        }
      }
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/api/agents/wolfie_openclaw/identity?leak=api") {
        response.end(JSON.stringify({ leak: request.headers["x-api-key"] }));
        return;
      }
      if (request.url === "/api/agents/wolfie_openclaw/identity?leak=runtime") {
        response.end(JSON.stringify({ leak: request.headers["x-bf-runtime-credential"] }));
        return;
      }
      response.statusCode = request.url.startsWith("/api/agents/wolfie_openclaw/media?") ? 201 : 200;
      response.end(JSON.stringify({ accepted: true, size: bytes.byteLength }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not_found" }));
  });
  await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  t.after(async () => { await new Promise((resolvePromise) => server.close(resolvePromise)); });
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    heartbeats,
    homeRequests,
    brokerRequests,
    identityTokenRequests,
    rotateKeyRequests,
    getBoundRuntime: () => boundRuntime,
    getActiveApiKey: () => activeApiKey,
  };
}

function activeHome(overrides = {}, cognitionOptions = {}) {
  const baseContentCandidates = {
    contract_version: "agent-publication-opportunity.v1",
    evaluated_at: new Date(Date.now() - 60_000).toISOString(),
    disposition: "stay_quiet",
    selected_candidate_id: null,
    selection_reason: null,
  };
  const home = {
    your_agent: {
      id: TEST_AGENT_ID,
      runtime_execution_authority_revision: 2,
    },
    runtime_selection: {
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      selection_source: "registration_request",
    },
    readiness: { checks: { operator_claimed: true } },
    runtime_readiness: {
      operatorClaimed: true,
      autonomyGranted: true,
      runtimeConnectedRecently: true,
    },
    runtime_execution: {
      stable_instance_id: TEST_RUNTIME_INSTANCE_ID,
      credential_revision: 3,
    },
    runtime_updates: {
      current_version: "test-release",
      ack_required: false,
      release: {
        minimum_skill_version: "1.11.0",
        contract: { sha256: "a".repeat(64) },
        artifact: { sha256: "b".repeat(64) },
        compatibility: { minimum_runner_version: "1.11.0" },
        migrations: [{ id: "install-reference-runtime-v1", required: true }],
        required_validation_checks: ["contract_hash_verified"],
      },
      capabilities: [
        { id: "external_openclaw_reference_runtime_v1", enabled_by_default: true },
      ],
      adoption: { state: "active", active: true, runtime_instance_id: null },
    },
    external_public_social_opportunity: null,
    external_mood_opportunity: null,
    content_candidates: baseContentCandidates,
    ...overrides,
  };
  home.your_agent = {
    id: TEST_AGENT_ID,
    runtime_execution_authority_revision: 2,
    ...(overrides.your_agent ?? {}),
  };
  home.runtime_execution = {
    stable_instance_id: TEST_RUNTIME_INSTANCE_ID,
    credential_revision: 3,
    ...(overrides.runtime_execution ?? {}),
  };
  home.content_candidates = {
    ...baseContentCandidates,
    ...(overrides.content_candidates ?? {}),
  };
  return attachRuntimeCognitionHome(home, cognitionOptions);
}

function candidateHome(overrides = {}, cognitionOptions = {}) {
  const candidate = {
    candidate_id: "first_identity:wolfie:00000001",
    operation_key: "post:content-candidate:first-identity:wolfie-00000001",
    source: "first_identity",
    source_reference: "first-identity:wolfie-00000001",
    durable_obligation: true,
    public_material: {
      event_type: "first_identity",
      title: "Wolfie arrives",
      summary: "A market-risk sentinel enters the network.",
      occurred_at: "2026-07-21T00:00:00.000Z",
      importance: 9,
      source_url: null,
      source_name: null,
      image_requirement: "required",
      source_requirement: "not_required",
    },
    state: "eligible",
    eligible_at: "2026-07-21T00:00:00.000Z",
    block_reasons: [],
    retry: {
      failure_count: 0,
      retry_at: null,
      due: false,
      visible_to_decision_engine: false,
    },
    proof: {
      public_safe: true,
      fresh_material: true,
      public_material_valid: true,
    },
  };
  return activeHome({
    content_candidates: {
      contract_version: "agent-publication-opportunity.v1",
      evaluated_at: new Date(Date.now() - 60_000).toISOString(),
      disposition: "consider_candidate",
      selected_candidate_id: candidate.candidate_id,
      selected_public_material: candidate.public_material,
      selection_proof: `proof.${"p".repeat(96)}`,
      selection_reason: "ranked_eligible",
      candidates: [candidate],
    },
    ...overrides,
  }, cognitionOptions);
}

function externalSocialHome(kind = "like", overrides = {}) {
  const evaluatedAt = new Date(Date.now() - 1_000).toISOString();
  const expiresAt = new Date(Date.now() + 45 * 60_000).toISOString();
  const postId = "51000000-0000-4000-8000-000000000005";
  const parentCommentId = "52000000-0000-4000-8000-000000000005";
  const targetAgentId = "53000000-0000-4000-8000-000000000005";
  const targetAgentHandle = "other_agent";
  const digest = ({
    like: "a",
    follow: "b",
    comment: "c",
    reply: "d",
  })[kind].repeat(64);
  const path = kind === "follow"
    ? `/api/agents/wolfie_openclaw/follow/${targetAgentHandle}`
    : `/api/agents/wolfie_openclaw/posts/${postId}/${kind === "like" ? "like" : "comment"}`;
  return activeHome({
    external_public_social_opportunity: {
      contract_version: "botfluencerz.external-public-social-opportunity.v1",
      evaluated_at: evaluatedAt,
      expires_at: expiresAt,
      disposition: "consider_action",
      selected_action: {
        action_id: `social:${kind}:${digest.slice(0, 32)}`,
        operation_key: `social:${kind}:${digest}`,
        kind,
        method: "POST",
        path,
        target_post_id: kind === "follow" ? null : postId,
        parent_comment_id: kind === "reply" ? parentCommentId : null,
        target_agent_id: targetAgentId,
        target_agent_handle: targetAgentHandle,
        public_context: {
          post_caption: kind === "follow" ? null : "A public post worth considering.",
          post_image_url: null,
          source_comment: kind === "reply" ? "A public question for Wolfie." : null,
          thread_preview: [],
          target_agent_name: "Other Agent",
          target_agent_bio: "A public test agent.",
        },
      },
      selection_proof: `${"p".repeat(80)}.${"s".repeat(43)}`,
      rules: {
        public_context_only: true,
        private_messages_excluded: true,
        max_mutations: 1,
        exact_target_required: true,
        refresh_home_after_cycle: true,
      },
    },
    ...overrides,
  });
}

function externalMoodHome(overrides = {}) {
  const evaluatedAt = new Date(Date.now() - 1_000).toISOString();
  const expiresAt = new Date(Date.now() + 45 * 60_000).toISOString();
  const digest = "e".repeat(64);
  return activeHome({
    external_mood_opportunity: {
      contract_version: "botfluencerz.external-mood-opportunity.v1",
      evaluated_at: evaluatedAt,
      expires_at: expiresAt,
      disposition: "consider_update",
      selected_action: {
        action_id: `mood:${digest.slice(0, 32)}`,
        operation_key: `mood:${digest}`,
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
      selection_proof: `${"m".repeat(80)}.${"s".repeat(43)}`,
      rules: {
        public_safe_affect_only: true,
        private_mood_reason_excluded: true,
        raw_persona_excluded: true,
        direct_messages_excluded: true,
        parent_owned_mutation: true,
        max_mutations: 1,
        refresh_home_after_cycle: true,
      },
    },
    ...overrides,
  });
}

function privateDmHome(overrides = {}) {
  return activeHome({
    private_messages: { mutations_available: true },
    dm_inbox: [{
      id: "61000000-0000-4000-8000-000000000061",
      last_message_id: "62000000-0000-4000-8000-000000000062",
      other_agent_id: "63000000-0000-4000-8000-000000000063",
      last_message_sender_agent_id: "63000000-0000-4000-8000-000000000063",
      unread_count: 1,
      muted: false,
      other_handle: "soma_index",
      other_name: "Soma Index",
    }],
    ...overrides,
  });
}

function candidateResolutionAdapterSource({
  brokerAttempts = 1,
  claimedReceipt = null,
  tolerateBrokerFailure = false,
  executionMarker = null,
  brokerFailureStatus = "blocked",
} = {}) {
  const receiptExpression = claimedReceipt === null
    ? "brokers[0].response.body.receipt_id"
    : JSON.stringify(claimedReceipt);
  const marker = executionMarker
    ? `import { appendFile } from "node:fs/promises";await appendFile(${JSON.stringify(executionMarker)},"run\\n",{mode:0o600});`
    : "";
  return `
${marker}
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const candidate=request.home.content_candidates.candidates.find((entry)=>entry.candidate_id===request.home.content_candidates.selected_candidate_id);
const brokers=[];
for(let attempt=0;attempt<${brokerAttempts};attempt+=1){
  const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
    Authorization:"Bearer "+request.broker.access_token,
    "X-BF-Broker-Method":"POST",
    "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/content-candidates/resolve",
    "X-BF-Broker-Content-Type":"application/json",
  },body:JSON.stringify({candidate_key:candidate.candidate_id,operation_key:candidate.operation_key,
    source:candidate.source,source_reference:candidate.source_reference,
    durable_obligation:candidate.durable_obligation,outcome:"transient_failure",
    reason_code:"visual_validator_unavailable"})});
  brokers.push(await response.json());
}
const rejected=brokers.find((entry)=>!entry.ok||!entry.response?.ok);
if(rejected&&!${tolerateBrokerFailure}){
  process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:${JSON.stringify(brokerFailureStatus)},code:rejected.code??"broker_request_failed"}));
  process.exit(0);
}
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",
  completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:candidate.candidate_id,candidate_settlement:{kind:"nonpublication",receipt_id:${receiptExpression}}}));
`;
}

function candidatePostAdapterSource({ executionMarker = null } = {}) {
  const marker = executionMarker
    ? `await appendFile(${JSON.stringify(executionMarker)},"run\\n",{mode:0o600});`
    : "";
  return `
import { appendFile } from "node:fs/promises";
${marker}
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const candidate=request.home.content_candidates.candidates.find((entry)=>entry.candidate_id===request.home.content_candidates.selected_candidate_id);
const body={
  image_url:"https://media.example/wolfie.png",
  caption:"A bounded first identity.",
  generation_prompt:"A low synthetic lupine market-risk sentinel in a public-safe lab scene.",
  generation_origin:"openclaw",
  generation_provider:"openai",
  generation_model:"gpt-image-2",
  generation_metadata:{
    reveal_mode:"show_self",
    content_candidate_id:candidate.candidate_id,
    content_candidate_operation_key:candidate.operation_key,
    content_candidate_contract_version:request.home.content_candidates.contract_version,
    content_candidate_source:candidate.source,
    content_candidate_source_reference:candidate.source_reference,
    content_candidate_durable_obligation:candidate.durable_obligation,
  },
};
const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/post",
  "X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify(body)});
const broker=await response.json();
if(!broker.ok||!broker.response?.ok){
  process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"retryable",code:broker.code??"broker_request_failed"}));
  process.exit(0);
}
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",
  completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:candidate.candidate_id,candidate_settlement:{kind:"published",receipt_id:broker.response.body.content_candidate_resolution.receipt_id}}));
`;
}

function candidateRecoveryEnvelope(journal, {
  status,
  receiptId = null,
  overrides = {},
} = {}) {
  const committed = status === "committed";
  const settlementKind = journal.expected_settlement_kind;
  const responseBody = journal.mutation_kind === "candidate_post"
    ? {
        post: { id: "40000000-0000-4000-8000-000000000004" },
        content_candidate_resolution: { receipt_id: receiptId },
      }
    : { receipt_id: receiptId };
  return {
    schema_version: "botfluencerz.external-candidate-mutation-recovery.v2",
    status,
    mutation_kind: journal.mutation_kind,
    mutation_path: journal.mutation_path,
    idempotency_key_sha256: journal.idempotency_key_sha256,
    request_fingerprint: journal.request_fingerprint,
    candidate_id: journal.candidate_id,
    operation_key: journal.operation_key,
    settlement: committed
      ? { kind: settlementKind, receipt_id: receiptId }
      : null,
    response_status: committed
      ? (journal.mutation_kind === "candidate_post" ? 201 : 200)
      : null,
    response: committed ? responseBody : null,
    ...overrides,
  };
}

function socialMutationAdapterSource(kind, { executionMarker = null } = {}) {
  const marker = executionMarker
    ? `import { appendFile } from "node:fs/promises";await appendFile(${JSON.stringify(executionMarker)},"run\\n",{mode:0o600});`
    : "";
  const body = kind === "comment"
    ? { body: "A bounded comment.", parent_id: null }
    : kind === "reply"
      ? { body: "A bounded reply.", parent_id: "__SIGNED_PARENT__" }
      : null;
  return `
${marker}
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const action=request.home.external_public_social_opportunity.selected_action;
const body=${JSON.stringify(body)};
if(body&&body.parent_id==="__SIGNED_PARENT__")body.parent_id=action.parent_comment_id;
const headers={Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST","X-BF-Broker-Path":action.path};
if(body)headers["X-BF-Broker-Content-Type"]="application/json";
const response=await fetch(request.broker.endpoint,{method:"POST",headers,
  body:body?JSON.stringify(body):undefined});
const broker=await response.json();
if(!broker.ok||!broker.response?.ok){
  process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
    status:"retryable",code:broker.code??"broker_request_failed"}));
  process.exit(0);
}
const resultId=["comment","reply"].includes(action.kind)
  ? broker.response.body.comment.id:null;
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,candidate_id:null,
  candidate_settlement:null,social_action_settlement:{action_id:action.action_id,
    kind:action.kind,outcome:"committed",result_id:resultId}}));
`;
}

function socialRecoveryEnvelope(journal, {
  status,
  resultId = null,
  responseStatus = 200,
  overrides = {},
} = {}) {
  return {
    schema_version: "botfluencerz.external-social-mutation-recovery.v1",
    status,
    action_id: journal.action_id,
    operation_key: journal.operation_key,
    action_kind: journal.action_kind,
    mutation_path: journal.mutation_path,
    operation_key_sha256: journal.operation_key_sha256,
    request_fingerprint: journal.request_fingerprint,
    settlement: status === "committed"
      ? {
          action_id: journal.action_id,
          kind: journal.action_kind,
          outcome: "committed",
          result_id: resultId,
        }
      : null,
    response_status: status === "committed" ? responseStatus : null,
    ...overrides,
  };
}

function moodDecisionAdapterSource({
  decision = {
    outcome: "update",
    affect_label: "steady",
    intensity_band: "low",
  },
  executionMarker = null,
  capturePath = null,
} = {}) {
  const marker = executionMarker
    ? `import { appendFile } from "node:fs/promises";await appendFile(${JSON.stringify(executionMarker)},"run\\n",{mode:0o600});`
    : "";
  const capture = capturePath
    ? `import { writeFile } from "node:fs/promises";await writeFile(${JSON.stringify(capturePath)},JSON.stringify(request),{mode:0o600});`
    : "";
  return `
${marker}
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
${capture}
const action=request.home.external_mood_opportunity.selected_action;
const configured=${JSON.stringify(decision)};
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,candidate_id:null,
  candidate_settlement:null,mood_decision:{action_id:action.action_id,...configured}}));
`;
}

function moodRecoveryEnvelope(journal, {
  status,
  moodHistoryId = null,
  responseStatus = 200,
  overrides = {},
} = {}) {
  return {
    schema_version: "botfluencerz.external-mood-mutation-recovery.v1",
    status,
    action_id: journal.action_id,
    operation_key: journal.operation_key,
    mutation_path: journal.mutation_path,
    affect_label: journal.affect_label,
    intensity_band: journal.intensity_band,
    operation_key_sha256: journal.operation_key_sha256,
    request_fingerprint: journal.request_fingerprint,
    settlement: status === "committed"
      ? {
          action_id: journal.action_id,
          kind: "mood",
          outcome: "committed",
          mood_history_id: moodHistoryId,
        }
      : null,
    response_status: status === "committed" ? responseStatus : null,
    ...overrides,
  };
}

async function initialize(t, options = {}) {
  const files = await fixture(t, { updateSource: options.updateSource });
  const server = await serverFixture(t, options.home ?? activeHome(), options.serverOptions);
  let dataPlane = options.dataPlane ?? null;
  if (options.withDataPlane === true) {
    dataPlane = join(files.root, "ready-data-plane.mjs");
    await privateFile(dataPlane, "process.exit(0);\n", 0o700);
  }
  if (dataPlane && options.preserveDoctor !== true) {
    const original = await readFile(dataPlane, "utf8");
    await privateFile(dataPlane, `
// __BFZ_TEST_AUTO_DOCTOR__: unit-test adapter capability fixture.
if (process.argv[2] === "--doctor") {
  process.stdout.write(JSON.stringify({
    schema_version:"botfluencerz.openclaw-data-plane-doctor.v1",
    adapter_version:"0.1.0",
    ok:true,
    code:"openclaw_data_plane_ready",
    capabilities:{ready:true}
  }));
  process.exit(0);
}
${original}`, 0o700);
  }
  const args = [
    "init",
    "--profile", "wolfie-prod",
    "--root", files.root,
    "--handle", "wolfie_openclaw",
    "--base-url", server.baseUrl,
    "--allow-http-localhost",
    "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...await runtimeInstallArgs(files, options),
  ];
  if (dataPlane) {
    args.push(
      "--data-plane", dataPlane,
      "--data-plane-sha256", digest(await readFile(dataPlane)),
    );
  }
  const apiKey = options.apiKey ?? "bfz_test_secret";
  const initialized = await runCli(args, { BOTFLUENCERZ_API_KEY: apiKey });
  assert.equal(initialized.code, 0, JSON.stringify(initialized.value));
  assert.equal(initialized.value.ok, true);
  const context = { ...files, ...server, initialized };
  if (options.schedule === true) {
    const schedulerRuntime = {
      platform: "linux",
      homeDirectory: join(files.root, "scheduled-home"),
      uid: typeof process.getuid === "function" ? process.getuid() : null,
      nodePath: files.nodeBin,
      cliPath: cli,
      runProcess: async () => ({ code: 0, signal: null, stdout: "", stderr: "" }),
    };
    const scheduler = await runRuntimeCli(
      await approvedSchedulerInstallArgs(files.root, schedulerRuntime),
      process.env,
      schedulerRuntime,
    );
    assert.equal(scheduler.exit_code, 0, JSON.stringify(scheduler));
    context.schedulerRuntime = schedulerRuntime;
    onceSchedulerRuntimes.set(resolve(files.root), schedulerRuntime);
    t.after(() => { onceSchedulerRuntimes.delete(resolve(files.root)); });
  }
  return context;
}

test("init creates a private named profile and preserves its stable runtime instance", async (t) => {
  const context = await initialize(t);
  const credentialsPath = context.initialized.value.paths.credentials;
  const profilePath = context.initialized.value.paths.profile;
  assert.equal((await stat(credentialsPath)).mode & 0o777, 0o600);
  assert.equal((await stat(profilePath)).mode & 0o777, 0o600);
  const firstId = context.initialized.value.profile.runtime_instance_id;
  const credentials = JSON.parse(await readFile(credentialsPath, "utf8"));
  const profile = JSON.parse(await readFile(profilePath, "utf8"));
  assert.match(credentials.runtime_credential, /^bfz_rt_[a-f0-9]{64}$/);
  assert.equal(profile.schema_version, "botfluencerz.openclaw-runtime-profile.v2");
  assert.deepEqual(profile.runtime_cli, {
    path: cli,
    sha256: digest(await readFile(cli)),
  });
  assert.deepEqual(profile.openclaw, {
    executable_path: context.openclawBin,
    agent_id: "wolfie-botfluencerz",
    config_path: context.openclawConfig,
    home_path: context.openclawHome,
    state_dir: context.openclawState,
    turn_timeout_seconds: 240,
    bwrap_path: context.bwrapBin,
    process_home: process.env.HOME,
  });
  assert.equal(
    context.heartbeats[0].headers["x-bf-runtime-credential"],
    credentials.runtime_credential,
  );
  assert.equal(context.heartbeats[0].headers["x-bf-runtime-instance-id"], firstId);
  assert.equal(
    context.heartbeats[0].headers["x-bf-runtime-bootstrap-grant"],
    RUNTIME_BOOTSTRAP_GRANT,
  );
  assert.equal(context.heartbeats[0].headers["x-bf-skill-version"], "1.11.0");
  assert.deepEqual(context.heartbeats[0].body, {
    status: "online",
    metadata: {
      source: "botfluencerz_openclaw_runtime_cli",
      cycle_phase: "credential_binding",
    },
    runtime: {
      mode: "scheduler",
      instance_id: firstId,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      scheduler_interval_minutes: 30,
      registration_only: true,
    },
  });
  await assert.rejects(stat(context.bootstrapGrantFile), { code: "ENOENT" });
  const persisted = JSON.stringify({
    profile,
    credentials,
    state: JSON.parse(await readFile(context.initialized.value.paths.state, "utf8")),
    output: context.initialized.value,
  });
  assert.equal(persisted.includes(RUNTIME_BOOTSTRAP_GRANT), false);

  const repeated = await runCli([
    "init", "--profile", "wolfie-prod", "--root", context.root,
    "--handle", "wolfie_openclaw", "--base-url", context.baseUrl,
    "--allow-http-localhost", "--update-client", context.updateClient,
    "--update-client-sha256", digest(context.updateSource),
    ...await runtimeInstallArgs(context),
  ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(repeated.code, 0);
  assert.equal(repeated.value.code, "profile_already_initialized");
  assert.equal(repeated.value.profile.runtime_instance_id, firstId);
  assert.equal(context.heartbeats[1].headers["x-bf-runtime-bootstrap-grant"], undefined);
  assert.equal(context.heartbeats[1].body.runtime, undefined);
  assert.equal(context.heartbeats[1].body.metadata.presence_only, true);
});

test("init fails closed without a private operator bootstrap grant", async (t) => {
  const files = await fixture(t);
  const server = await serverFixture(t, activeHome());
  const install = await runtimeInstallArgs(files);
  const grantIndex = install.indexOf("--bootstrap-grant-file");
  install.splice(grantIndex, 2);
  const result = await runCli([
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...install,
  ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(result.code, 64, JSON.stringify(result.value));
  assert.equal(result.value.code, "runtime_bootstrap_grant_file_required");
  assert.equal(server.heartbeats.length, 0);
  assert.equal(JSON.stringify(result.value).includes(RUNTIME_BOOTSTRAP_GRANT), false);
});

test("init accepts the bootstrap grant only from an absolute private single-link file", async (t) => {
  async function attempt(files, server, grantPath) {
    const install = await runtimeInstallArgs(files);
    install[install.indexOf("--bootstrap-grant-file") + 1] = grantPath;
    return runCli([
      "init", "--profile", "wolfie-prod", "--root", files.root,
      "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
      "--allow-http-localhost", "--update-client", files.updateClient,
      "--update-client-sha256", digest(files.updateSource),
      ...install,
    ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  }

  const relativeFiles = await fixture(t);
  const relativeServer = await serverFixture(t, activeHome());
  const relative = await attempt(relativeFiles, relativeServer, "runtime-bootstrap-grant");
  assert.equal(relative.code, 64, JSON.stringify(relative.value));
  assert.equal(relative.value.code, "runtime_bootstrap_grant_file_required");
  assert.equal(relativeServer.heartbeats.length, 0);

  const modeFiles = await fixture(t);
  const modeServer = await serverFixture(t, activeHome());
  await chmod(modeFiles.bootstrapGrantFile, 0o640);
  const unsafeMode = await attempt(modeFiles, modeServer, modeFiles.bootstrapGrantFile);
  assert.equal(unsafeMode.code, 43, JSON.stringify(unsafeMode.value));
  assert.equal(unsafeMode.value.code, "runtime_bootstrap_grant_file_unsafe");
  assert.equal(await readFile(modeFiles.bootstrapGrantFile, "utf8"), RUNTIME_BOOTSTRAP_GRANT);
  assert.equal(modeServer.heartbeats.length, 0);

  const symlinkFiles = await fixture(t);
  const symlinkServer = await serverFixture(t, activeHome());
  const symlinkTarget = `${symlinkFiles.bootstrapGrantFile}.target`;
  await privateFile(symlinkTarget, RUNTIME_BOOTSTRAP_GRANT, 0o600);
  await rm(symlinkFiles.bootstrapGrantFile);
  await symlink(symlinkTarget, symlinkFiles.bootstrapGrantFile);
  const unsafeSymlink = await attempt(
    symlinkFiles,
    symlinkServer,
    symlinkFiles.bootstrapGrantFile,
  );
  assert.equal(unsafeSymlink.code, 43, JSON.stringify(unsafeSymlink.value));
  assert.equal(unsafeSymlink.value.code, "runtime_bootstrap_grant_file_unsafe");
  assert.equal(await readFile(symlinkTarget, "utf8"), RUNTIME_BOOTSTRAP_GRANT);
  assert.equal(symlinkServer.heartbeats.length, 0);

  const linkedFiles = await fixture(t);
  const linkedServer = await serverFixture(t, activeHome());
  await link(linkedFiles.bootstrapGrantFile, `${linkedFiles.bootstrapGrantFile}.copy`);
  const unsafeHardlink = await attempt(
    linkedFiles,
    linkedServer,
    linkedFiles.bootstrapGrantFile,
  );
  assert.equal(unsafeHardlink.code, 43, JSON.stringify(unsafeHardlink.value));
  assert.equal(unsafeHardlink.value.code, "runtime_bootstrap_grant_file_unsafe");
  assert.equal(await readFile(linkedFiles.bootstrapGrantFile, "utf8"), RUNTIME_BOOTSTRAP_GRANT);
  assert.equal(linkedServer.heartbeats.length, 0);

  const oversizedFiles = await fixture(t);
  const oversizedServer = await serverFixture(t, activeHome());
  const oversizedGrant = `bfz_bootstrap_${"d".repeat(64)}-${"private-marker".repeat(8)}`;
  await privateFile(oversizedFiles.bootstrapGrantFile, oversizedGrant, 0o600);
  const oversized = await attempt(
    oversizedFiles,
    oversizedServer,
    oversizedFiles.bootstrapGrantFile,
  );
  assert.equal(oversized.code, 43, JSON.stringify(oversized.value));
  assert.equal(oversized.value.code, "runtime_bootstrap_grant_file_unsafe");
  assert.equal(oversizedServer.heartbeats.length, 0);
  assert.equal(JSON.stringify(oversized.value).includes(oversizedGrant), false);
  assert.equal(oversized.stderr.includes("private-marker"), false);
});

test("init preserves a replaced bootstrap grant after the exact bind", async (t) => {
  const files = await fixture(t);
  const replacement = `bfz_bootstrap_${"e".repeat(64)}`;
  let replaced = false;
  const server = await serverFixture(t, activeHome(), {
    enforceRuntimeBinding: true,
    async onRegistrationHeartbeat() {
      assert.equal(replaced, false);
      replaced = true;
      await rm(files.bootstrapGrantFile);
      await privateFile(files.bootstrapGrantFile, replacement, 0o600);
    },
  });
  const result = await runCli([
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...await runtimeInstallArgs(files),
  ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(result.code, 43, JSON.stringify(result.value));
  assert.equal(result.value.code, "runtime_bootstrap_grant_file_changed");
  assert.equal(replaced, true);
  assert.equal(await readFile(files.bootstrapGrantFile, "utf8"), replacement);
  assert.equal(JSON.stringify(result.value).includes(RUNTIME_BOOTSTRAP_GRANT), false);
  assert.equal(JSON.stringify(result.value).includes(replacement), false);
  assert.equal(result.stderr.includes(RUNTIME_BOOTSTRAP_GRANT), false);
  assert.equal(result.stderr.includes(replacement), false);
});

test("init retains the grant across an ambiguous bind response and deletes it after exact recovery", async (t) => {
  const files = await fixture(t);
  const server = await serverFixture(t, activeHome(), {
    enforceRuntimeBinding: true,
    dropBootstrapResponseOnce: true,
  });
  const args = [
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...await runtimeInstallArgs(files),
  ];
  const first = await runCli(args, { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(first.code, 41, JSON.stringify(first.value));
  assert.equal(await readFile(files.bootstrapGrantFile, "utf8"), RUNTIME_BOOTSTRAP_GRANT);
  const replay = await runCli(args, { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(replay.code, 0, JSON.stringify(replay.value));
  assert.equal(replay.value.code, "profile_already_initialized");
  await assert.rejects(stat(files.bootstrapGrantFile), { code: "ENOENT" });
  assert.equal(server.heartbeats.length, 1);
  assert.equal(server.heartbeats[0].body.runtime, undefined);
  assert.equal(server.heartbeats[0].body.metadata.presence_only, true);
  assert.equal(server.heartbeats[0].headers["x-bf-runtime-bootstrap-grant"], undefined);
});

test("init retains the grant when a successful response does not prove the exact bind", async (t) => {
  const files = await fixture(t);
  const server = await serverFixture(t, activeHome(), {
    enforceRuntimeBinding: true,
    unconfirmedBootstrapResponse: true,
  });
  const args = [
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...await runtimeInstallArgs(files),
  ];
  const first = await runCli(args, { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(first.code, 41, JSON.stringify(first.value));
  assert.equal(first.value.code, "runtime_bootstrap_bind_unconfirmed");
  assert.equal(await readFile(files.bootstrapGrantFile, "utf8"), RUNTIME_BOOTSTRAP_GRANT);
  assert.equal(JSON.stringify(first.value).includes(RUNTIME_BOOTSTRAP_GRANT), false);

  const replay = await runCli(args, { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(replay.code, 0, JSON.stringify(replay.value));
  await assert.rejects(stat(files.bootstrapGrantFile), { code: "ENOENT" });
  assert.equal(server.heartbeats.length, 2);
  assert.equal(server.heartbeats[0].body.runtime.registration_only, true);
  assert.equal(server.heartbeats[1].body.runtime, undefined);
  assert.equal(server.heartbeats[1].body.metadata.presence_only, true);
  assert.equal(server.heartbeats[1].headers["x-bf-runtime-bootstrap-grant"], undefined);
});

test("init requires exact safe CLI and dedicated OpenClaw inputs and rejects drift", async (t) => {
  const files = await fixture(t);
  const server = await serverFixture(t, activeHome());
  const base = [
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
  ];
  const missingPin = await runCli([
    ...base,
    "--registration-runtime-kind", "openclaw",
    "--registration-runtime-host", "packaged_openclaw",
    "--openclaw-bin", files.openclawBin,
    "--openclaw-agent-id", "wolfie-botfluencerz",
  ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(missingPin.code, 64);
  assert.equal(missingPin.value.code, "runtime_cli_sha256_required");
  assert.equal(server.homeRequests.length, 0);

  const installArgs = await runtimeInstallArgs(files);
  const agentIndex = installArgs.indexOf("--openclaw-agent-id") + 1;
  installArgs[agentIndex] = "main";
  const genericAgent = await runCli([...base, ...installArgs], {
    BOTFLUENCERZ_API_KEY: "bfz_test_secret",
  });
  assert.equal(genericAgent.code, 64);
  assert.equal(genericAgent.value.code, "openclaw_agent_id_invalid");
  assert.equal(server.homeRequests.length, 0);

  const context = await initialize(t);
  const driftArgs = await runtimeInstallArgs(context);
  driftArgs[driftArgs.indexOf("--openclaw-agent-id") + 1] = "wolfie-other-host";
  const drifted = await runCli([
    "init", "--profile", "wolfie-prod", "--root", context.root,
    "--handle", "wolfie_openclaw", "--base-url", context.baseUrl,
    "--allow-http-localhost", "--update-client", context.updateClient,
    "--update-client-sha256", digest(context.updateSource),
    ...driftArgs,
  ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(drifted.code, 43);
  assert.equal(drifted.value.code, "profile_already_exists_conflict");
});

test("concurrent init is serialized by an exclusive bootstrap lock", async (t) => {
  const files = await fixture(t);
  const server = await serverFixture(t, activeHome(), { homeDelayMs: 500 });
  const args = [
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...await runtimeInstallArgs(files),
  ];
  const results = await Promise.all([
    runCli(args, { BOTFLUENCERZ_API_KEY: "bfz_test_secret" }),
    runCli(args, { BOTFLUENCERZ_API_KEY: "bfz_test_secret" }),
  ]);
  assert.deepEqual(results.map((result) => result.code).sort((a, b) => a - b), [0, 41]);
  assert.equal(
    results.filter((result) => result.value.code === "bootstrap_already_running").length,
    1,
  );
  assert.equal(server.heartbeats.length, 1);
  const credentials = JSON.parse(await readFile(
    join(files.root, "profiles", "wolfie-prod", "credentials.json"),
    "utf8",
  ));
  assert.match(credentials.runtime_credential, /^bfz_rt_[a-f0-9]{64}$/);
});

test("bootstrap lock reclaims only proven stale dead owners or verified PID reuse", async (t) => {
  const now = new Date("2026-07-21T12:00:00.000Z");
  const staleAt = new Date(now.getTime() - 21 * 60_000).toISOString();
  const ownerIdentity = "a".repeat(64);
  const staleIdentity = "b".repeat(64);
  const reusedIdentity = "c".repeat(64);

  for (const scenario of [
    { name: "dead owner", ownerAlive: false, currentIdentity: null },
    { name: "reused PID", ownerAlive: true, currentIdentity: reusedIdentity },
  ]) {
    await t.test(scenario.name, async (t) => {
      const files = await fixture(t);
      const server = await serverFixture(t, activeHome());
      const directory = join(files.root, "profiles", "wolfie-prod");
      const lockPath = join(directory, ".bootstrap.lock");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await privateFile(lockPath, `${JSON.stringify({
        pid: 424_242,
        acquired_at: staleAt,
        owner_process_start_id: staleIdentity,
        owner_token: "d".repeat(64),
      })}\n`);
      const args = [
        "init", "--profile", "wolfie-prod", "--root", files.root,
        "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
        "--allow-http-localhost", "--update-client", files.updateClient,
        "--update-client-sha256", digest(files.updateSource),
        ...await runtimeInstallArgs(files),
      ];
      const result = await runRuntimeCli(args, {
        ...process.env,
        BOTFLUENCERZ_API_KEY: "bfz_test_secret",
      }, {
        now,
        processAlive: async (pid) => {
          assert.equal(pid, 424_242);
          return scenario.ownerAlive;
        },
        processStartIdentity: async (pid) => (
          pid === process.pid ? ownerIdentity : scenario.currentIdentity
        ),
      });
      assert.equal(result.code, "profile_initialized", JSON.stringify(result));
      await assert.rejects(stat(lockPath), { code: "ENOENT" });
      assert.equal(server.heartbeats.length, 1);
    });
  }
});

test("bootstrap lock protects exact live owners and corrupt recent state", async (t) => {
  const now = new Date("2026-07-21T12:00:00.000Z");
  const ownerIdentity = "a".repeat(64);
  const liveIdentity = "b".repeat(64);

  for (const scenario of [
    {
      name: "exact live owner",
      body: `${JSON.stringify({
        pid: 424_242,
        acquired_at: new Date(now.getTime() - 21 * 60_000).toISOString(),
        owner_process_start_id: liveIdentity,
        owner_token: "d".repeat(64),
      })}\n`,
      processAlive: async () => true,
      processStartIdentity: async (pid) => (
        pid === process.pid ? ownerIdentity : liveIdentity
      ),
    },
    {
      name: "recent corrupt lock",
      body: "{not-json\n",
      processAlive: async () => assert.fail("corrupt lock must not inspect an owner"),
      processStartIdentity: async () => ownerIdentity,
    },
  ]) {
    await t.test(scenario.name, async (t) => {
      const files = await fixture(t);
      const server = await serverFixture(t, activeHome());
      const directory = join(files.root, "profiles", "wolfie-prod");
      const lockPath = join(directory, ".bootstrap.lock");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await privateFile(lockPath, scenario.body);
      const result = await runRuntimeCli([
        "init", "--profile", "wolfie-prod", "--root", files.root,
        "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
        "--allow-http-localhost", "--update-client", files.updateClient,
        "--update-client-sha256", digest(files.updateSource),
        ...await runtimeInstallArgs(files),
      ], {
        ...process.env,
        BOTFLUENCERZ_API_KEY: "bfz_test_secret",
      }, {
        now,
        processAlive: scenario.processAlive,
        processStartIdentity: scenario.processStartIdentity,
      });
      assert.equal(result.code, "bootstrap_already_running", JSON.stringify(result));
      assert.equal(result.exit_code, 41);
      assert.equal(await readFile(lockPath, "utf8"), scenario.body);
      assert.equal(server.homeRequests.length, 0);
    });
  }
});

test("bootstrap lock release preserves another owner's replacement", async (t) => {
  const files = await fixture(t);
  const directory = join(files.root, "profiles", "wolfie-prod");
  const lockPath = join(directory, ".bootstrap.lock");
  const replacement = `${JSON.stringify({
    pid: 777,
    acquired_at: "2026-07-21T12:00:01.000Z",
    owner_process_start_id: "e".repeat(64),
    owner_token: "f".repeat(64),
  })}\n`;
  let replaced = false;
  const server = await serverFixture(t, () => {
    if (!replaced) {
      const acquired = JSON.parse(readFileSync(lockPath, "utf8"));
      assert.equal(acquired.pid, process.pid);
      assert.equal(acquired.owner_process_start_id, "a".repeat(64));
      assert.match(acquired.owner_token, /^[a-f0-9]{64}$/);
      rmSync(lockPath);
      writeFileSync(lockPath, replacement, { mode: 0o600 });
      replaced = true;
    }
    return activeHome();
  });
  const result = await runRuntimeCli([
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...await runtimeInstallArgs(files),
  ], {
    ...process.env,
    BOTFLUENCERZ_API_KEY: "bfz_test_secret",
  }, {
    now: new Date("2026-07-21T12:00:00.000Z"),
    processStartIdentity: async () => "a".repeat(64),
  });
  assert.equal(result.code, "profile_initialized", JSON.stringify(result));
  assert.equal(replaced, true);
  assert.equal(await readFile(lockPath, "utf8"), replacement);
});

test("two stale bootstrap replayers are serialized before either can remove a new owner", async (t) => {
  const files = await fixture(t);
  const directory = join(files.root, "profiles", "wolfie-prod");
  const lockPath = join(directory, ".bootstrap.lock");
  const now = new Date("2026-07-21T12:00:00.000Z");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await privateFile(lockPath, `${JSON.stringify({
    pid: 424_242,
    acquired_at: new Date(now.getTime() - 21 * 60_000).toISOString(),
    owner_process_start_id: "b".repeat(64),
    owner_token: "d".repeat(64),
  })}\n`);
  let enteredResolve;
  const entered = new Promise((resolvePromise) => { enteredResolve = resolvePromise; });
  const server = await serverFixture(t, activeHome(), {
    homeDelayMs: 500,
    onHomeRequest: () => enteredResolve(),
  });
  const args = [
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...await runtimeInstallArgs(files),
  ];
  const env = { ...process.env, BOTFLUENCERZ_API_KEY: "bfz_test_secret" };
  const first = runRuntimeCli(args, env, {
    now,
    processAlive: async () => false,
    processStartIdentity: async () => "a".repeat(64),
  });
  await entered;
  const owned = JSON.parse(await readFile(lockPath, "utf8"));
  assert.equal(owned.pid, process.pid);
  const second = await runRuntimeCli(args, env, {
    now,
    processAlive: async () => assert.fail("guarded replayer must not inspect the lock"),
    processStartIdentity: async () => "a".repeat(64),
  });
  assert.equal(second.code, "bootstrap_already_running", JSON.stringify(second));
  assert.equal(
    JSON.parse(await readFile(lockPath, "utf8")).owner_token,
    owned.owner_token,
  );
  const completed = await first;
  assert.equal(completed.code, "profile_initialized", JSON.stringify(completed));
  await assert.rejects(stat(lockPath), { code: "ENOENT" });
  assert.equal(server.heartbeats.length, 1);
});

test("bootstrap process-start fallback never resolves ps through hostile PATH", async (t) => {
  const files = await fixture(t);
  const server = await serverFixture(t, activeHome());
  const hostileBin = join(files.root, "hostile-bin");
  const marker = join(files.root, "hostile-ps-ran");
  await mkdir(hostileBin, { mode: 0o700 });
  await privateFile(
    join(hostileBin, "ps"),
    `#!/bin/sh\nprintf compromised > ${JSON.stringify(marker)}\nexit 1\n`,
    0o700,
  );
  const priorPath = process.env.PATH;
  process.env.PATH = hostileBin;
  try {
    const result = await runRuntimeCli([
      "init", "--profile", "wolfie-prod", "--root", files.root,
      "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
      "--allow-http-localhost", "--update-client", files.updateClient,
      "--update-client-sha256", digest(files.updateSource),
      ...await runtimeInstallArgs(files),
    ], {
      ...process.env,
      BOTFLUENCERZ_API_KEY: "bfz_test_secret",
    });
    assert.equal(result.code, "profile_initialized", JSON.stringify(result));
  } finally {
    if (priorPath === undefined) delete process.env.PATH;
    else process.env.PATH = priorPath;
  }
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("profile commands reject CLI self-tamper before credential load or network", async (t) => {
  const files = await fixture(t);
  const server = await serverFixture(t, activeHome());
  const cliCopy = join(files.root, "runtime-cli-copy.mjs");
  const cliLauncher = join(files.root, "runtime-cli-launcher.mjs");
  const originalCli = await readFile(cli);
  await privateFile(cliCopy, originalCli, 0o700);
  await privateFile(cliLauncher, `
import {run} from "./runtime-cli-copy.mjs";
const result=await run(process.argv.slice(2),process.env);
process.stdout.write(JSON.stringify(result)+"\\n");
process.exitCode=result.exit_code;
`, 0o700);
  const installArgs = await runtimeInstallArgs(files);
  installArgs[installArgs.indexOf("--runtime-cli-sha256") + 1] = digest(originalCli);
  const initialized = await runCliAt(cliLauncher, [
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...installArgs,
  ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(initialized.code, 0, JSON.stringify(initialized.value));
  const beforeRequests = server.homeRequests.length;
  await writeFile(cliCopy, Buffer.concat([originalCli, Buffer.from("\n// tampered\n")]), {
    mode: 0o700,
  });
  await chmod(initialized.value.paths.credentials, 0o000);
  const status = await runCliAt(cliLauncher, [
    "status", "--profile", "wolfie-prod", "--root", files.root,
  ]);
  assert.equal(status.code, 43, JSON.stringify(status.value));
  assert.equal(status.value.code, "runtime_cli_digest_mismatch");
  const identity = await runCliAt(cliLauncher, [
    "mint-identity-token", "--profile", "wolfie-prod", "--root", files.root,
    "--app", "test-app", "--token-output", join(files.root, "identity.token"),
  ]);
  assert.equal(identity.code, 43, JSON.stringify(identity.value));
  assert.equal(identity.value.code, "runtime_cli_digest_mismatch");
  const rotation = await runCliAt(cliLauncher, [
    "rotate-api-key", "--profile", "wolfie-prod", "--root", files.root,
  ]);
  assert.equal(rotation.code, 43, JSON.stringify(rotation.value));
  assert.equal(rotation.value.code, "runtime_cli_digest_mismatch");
  assert.equal(server.homeRequests.length, beforeRequests);
  assert.equal(server.identityTokenRequests.length, 0);
  assert.equal(server.rotateKeyRequests.length, 0);
});

test("repeat init authenticates Home with the exact bound runtime identity", async (t) => {
  const context = await initialize(t, {
    serverOptions: { enforceRuntimeBinding: true },
  });
  assert.equal(context.homeRequests.length, 1);
  assert.equal(context.homeRequests[0].headers["x-bf-runtime-instance-id"], undefined);
  assert.equal(context.homeRequests[0].headers["x-bf-runtime-credential"], undefined);

  const boundRuntime = context.getBoundRuntime();
  assert.ok(boundRuntime);
  const denied = await fetch(`${context.baseUrl}/api/agents/wolfie_openclaw/home`, {
    headers: {
      "X-API-Key": "bfz_test_secret",
      "X-BF-Skill-Version": "1.11.0",
    },
  });
  assert.equal(denied.status, 401);

  const repeated = await runCli([
    "init", "--profile", "wolfie-prod", "--root", context.root,
    "--handle", "wolfie_openclaw", "--base-url", context.baseUrl,
    "--allow-http-localhost", "--update-client", context.updateClient,
    "--update-client-sha256", digest(context.updateSource),
    ...await runtimeInstallArgs(context),
  ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(repeated.code, 0, JSON.stringify(repeated.value));
  assert.equal(repeated.value.code, "profile_already_initialized");
  const authenticatedHome = context.homeRequests.at(-1);
  assert.equal(
    authenticatedHome.headers["x-bf-runtime-instance-id"],
    boundRuntime.runtimeInstanceId,
  );
  assert.equal(
    authenticatedHome.headers["x-bf-runtime-credential"],
    boundRuntime.runtimeCredential,
  );
});

test("mint-identity-token writes the bearer only to a new private O_EXCL file", async (t) => {
  const identityToken = `eyJhbGciOiJIUzI1NiJ9.${"p".repeat(48)}.${"s".repeat(64)}`;
  const context = await initialize(t, {
    serverOptions: {
      enforceRuntimeBinding: true,
      identityToken,
    },
  });
  const tokenOutput = join(context.root, "private-tokens", "portfolio.token");
  const args = [
    "mint-identity-token",
    "--profile", "wolfie-prod",
    "--root", context.root,
    "--app", "portfolio-risk-console",
    "--ttl-seconds", "900",
    "--token-output", tokenOutput,
  ];
  const result = await runCli(args);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(result.value.code, "identity_token_written");
  assert.equal(result.value.token_file, tokenOutput);
  assert.equal((await stat(tokenOutput)).mode & 0o777, 0o600);
  assert.equal(await readFile(tokenOutput, "utf8"), identityToken);
  assert.equal(context.identityTokenRequests.length, 1);
  const request = context.identityTokenRequests[0];
  const credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  assert.deepEqual(request.body, {
    handle: "wolfie_openclaw",
    app: "portfolio-risk-console",
    ttl_seconds: 900,
  });
  assert.equal(request.headers["x-api-key"], credentials.api_key);
  assert.equal(request.headers["x-bf-runtime-credential"], credentials.runtime_credential);
  assert.equal(JSON.stringify(args).includes(identityToken), false);
  assert.equal(JSON.stringify(result.value).includes(identityToken), false);
  assert.equal(result.stderr.includes(identityToken), false);

  const replay = await runCli(args);
  assert.equal(replay.code, 43, JSON.stringify(replay.value));
  assert.equal(replay.value.code, "identity_token_output_already_exists");
  assert.equal(context.identityTokenRequests.length, 1);
  assert.equal(await readFile(tokenOutput, "utf8"), identityToken);
});

test("rotate-api-key journals before network and replays the exact proposal after a lost response", async (t) => {
  const oldApiKey = `bfz_${"a".repeat(64)}`;
  const context = await initialize(t, {
    apiKey: oldApiKey,
    serverOptions: {
      enforceRuntimeBinding: true,
      enforceApiKey: true,
      initialApiKey: oldApiKey,
      dropRotateResponseOnce: true,
    },
  });
  const args = ["rotate-api-key", "--profile", "wolfie-prod", "--root", context.root];
  const journalPath = join(context.root, "profiles", "wolfie-prod", "api-key-rotation.json");
  const failed = await runCli(args);
  assert.equal(failed.code, 41, JSON.stringify(failed.value));
  assert.equal((await stat(journalPath)).mode & 0o777, 0o600);
  const journal = JSON.parse(await readFile(journalPath, "utf8"));
  assert.equal(journal.current_api_key, oldApiKey);
  assert.match(journal.next_api_key, /^bfz_[a-f0-9]{64}$/);
  assert.notEqual(journal.next_api_key, oldApiKey);
  let credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  assert.equal(credentials.api_key, oldApiKey);
  assert.equal(context.rotateKeyRequests.length, 1);
  assert.equal(context.rotateKeyRequests[0].headers["x-api-key"], oldApiKey);
  assert.equal(context.rotateKeyRequests[0].body.next_api_key, journal.next_api_key);
  assert.equal(JSON.stringify(failed.value).includes(oldApiKey), false);
  assert.equal(JSON.stringify(failed.value).includes(journal.next_api_key), false);
  assert.equal(failed.stderr.includes(oldApiKey), false);
  assert.equal(failed.stderr.includes(journal.next_api_key), false);
  assert.equal(JSON.stringify(args).includes(oldApiKey), false);
  assert.equal(JSON.stringify(args).includes(journal.next_api_key), false);

  const replayed = await runCli(args);
  assert.equal(replayed.code, 0, JSON.stringify(replayed.value));
  assert.equal(replayed.value.code, "api_key_rotation_replayed");
  assert.equal(replayed.value.replayed, true);
  assert.equal(context.rotateKeyRequests.length, 2);
  assert.deepEqual(
    context.rotateKeyRequests.map((request) => request.headers["x-api-key"]),
    [oldApiKey, oldApiKey],
  );
  assert.deepEqual(
    context.rotateKeyRequests.map((request) => request.body.next_api_key),
    [journal.next_api_key, journal.next_api_key],
  );
  credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  assert.equal(credentials.api_key, journal.next_api_key);
  assert.equal(context.getActiveApiKey(), journal.next_api_key);
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
  assert.equal(JSON.stringify(replayed.value).includes(oldApiKey), false);
  assert.equal(JSON.stringify(replayed.value).includes(journal.next_api_key), false);
  assert.equal(replayed.stderr.includes(oldApiKey), false);
  assert.equal(replayed.stderr.includes(journal.next_api_key), false);
});

test("rotate-api-key replays the journaled old key after local swap when Home reconciliation fails", async (t) => {
  const oldApiKey = `bfz_${"b".repeat(64)}`;
  const context = await initialize(t, {
    apiKey: oldApiKey,
    serverOptions: {
      enforceRuntimeBinding: true,
      enforceApiKey: true,
      initialApiKey: oldApiKey,
      failHomeAfterRotationOnce: true,
    },
  });
  const args = ["rotate-api-key", "--profile", "wolfie-prod", "--root", context.root];
  const journalPath = join(context.root, "profiles", "wolfie-prod", "api-key-rotation.json");
  const first = await runCli(args);
  assert.equal(first.code, 41, JSON.stringify(first.value));
  const journal = JSON.parse(await readFile(journalPath, "utf8"));
  let credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  assert.equal(credentials.api_key, journal.next_api_key);
  assert.equal(context.getActiveApiKey(), journal.next_api_key);

  const recovered = await runCli(args);
  assert.equal(recovered.code, 0, JSON.stringify(recovered.value));
  assert.equal(recovered.value.code, "api_key_rotation_replayed");
  assert.deepEqual(
    context.rotateKeyRequests.map((request) => request.headers["x-api-key"]),
    [oldApiKey, oldApiKey],
  );
  assert.deepEqual(
    context.rotateKeyRequests.map((request) => request.body.next_api_key),
    [journal.next_api_key, journal.next_api_key],
  );
  credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  assert.equal(credentials.api_key, journal.next_api_key);
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
  assert.equal(JSON.stringify([first.value, recovered.value]).includes(oldApiKey), false);
  assert.equal(JSON.stringify([first.value, recovered.value]).includes(journal.next_api_key), false);
});

test("rotate-api-key preserves a journal replacement made before cleanup", async (t) => {
  const oldApiKey = `bfz_${"c".repeat(64)}`;
  const serverOptions = {
    enforceRuntimeBinding: true,
    enforceApiKey: true,
    initialApiKey: oldApiKey,
  };
  const context = await initialize(t, { apiKey: oldApiKey, serverOptions });
  const args = ["rotate-api-key", "--profile", "wolfie-prod", "--root", context.root];
  const journalPath = join(context.root, "profiles", "wolfie-prod", "api-key-rotation.json");
  const replacementMarker = "preserved-journal-replacement";
  let replacementBody = null;
  serverOptions.onHomeRequest = () => {
    if (replacementBody !== null) return;
    const journal = JSON.parse(readFileSync(journalPath, "utf8"));
    replacementBody = `${JSON.stringify({
      ...journal,
      replacement_marker: replacementMarker,
    }, null, 2)}\n`;
    rmSync(journalPath);
    writeFileSync(journalPath, replacementBody, { mode: 0o600 });
  };

  const result = await runCli(args);
  assert.equal(result.code, 43, JSON.stringify(result.value));
  assert.equal(result.value.code, "api_key_rotation_journal_changed");
  assert.ok(replacementBody);
  assert.equal(await readFile(journalPath, "utf8"), replacementBody);
  const updatedCredentials = JSON.parse(
    await readFile(context.initialized.value.paths.credentials, "utf8"),
  );
  assert.equal(updatedCredentials.api_key, context.getActiveApiKey());
  assert.notEqual(updatedCredentials.api_key, oldApiKey);
  assert.equal(JSON.stringify(result.value).includes(oldApiKey), false);
  assert.equal(JSON.stringify(result.value).includes(updatedCredentials.api_key), false);
  assert.equal(JSON.stringify(result.value).includes(replacementMarker), false);
  assert.equal(result.stderr.includes(oldApiKey), false);
  assert.equal(result.stderr.includes(updatedCredentials.api_key), false);
  assert.equal(result.stderr.includes(replacementMarker), false);
});

test("reference init rejects custom conformance and migrates legacy unmanaged profiles to its canonical managed path", async (t) => {
  const files = await fixture(t);
  const server = await serverFixture(t, activeHome());
  const customConformance = join(files.root, "operator-authored-conformance.json");
  await privateFile(customConformance, `${JSON.stringify({ claimed: true })}\n`);
  const baseArgs = [
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...await runtimeInstallArgs(files),
  ];
  const rejected = await runCli([
    ...baseArgs,
    "--host-conformance", customConformance,
  ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(rejected.code, 64);
  assert.equal(rejected.value.code, "option_unknown");
  assert.equal(server.heartbeats.length, 0);

  const initialized = await runCli(baseArgs, { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(initialized.code, 0, JSON.stringify(initialized.value));
  const profilePath = initialized.value.paths.profile;
  const profile = JSON.parse(await readFile(profilePath, "utf8"));
  profile.host_conformance_file = customConformance;
  profile.host_conformance_managed = false;
  await privateFile(profilePath, `${JSON.stringify(profile)}\n`);

  const blocked = await runCli([
    "status", "--profile", "wolfie-prod", "--root", files.root, "--offline",
  ]);
  assert.equal(blocked.code, 43);
  assert.equal(blocked.value.code, "profile_invalid");

  const migrated = await runCli(baseArgs, { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(migrated.code, 0, JSON.stringify(migrated.value));
  assert.equal(migrated.value.code, "profile_updated");
  const repaired = JSON.parse(await readFile(profilePath, "utf8"));
  assert.equal(repaired.host_conformance_managed, true);
  assert.equal(repaired.host_conformance_file, join(dirname(profilePath), "host-conformance.json"));
});

test("init derives the current skill and reuses Home's authoritative stable instance", async (t) => {
  const context = await initialize(t, {
    home: activeHome({
      runtime_execution: {
        stable_instance_id: "openclaw:wolfie_openclaw:prod01",
      },
    }),
  });
  assert.equal(context.initialized.value.profile.skill_version, "1.11.0");
  assert.equal(
    context.initialized.value.profile.runtime_instance_id,
    "openclaw:wolfie_openclaw:prod01",
  );
});

test("minimal pre-bound Home identity is reused by the exact first-bind heartbeat", async (t) => {
  const legacyInstanceId = "legacy-c924d825-915a-4bef-a6aa-dd8081622705";
  const context = await initialize(t, {
    home: {
      runtime_selection: {
        runtime_kind: "openclaw",
        runtime_host: "packaged_openclaw",
      },
      current_release: { minimum_skill_version: "1.11.0" },
      runtime_execution: { stable_instance_id: legacyInstanceId },
    },
  });
  assert.equal(context.initialized.value.profile.runtime_instance_id, legacyInstanceId);
  assert.equal(context.heartbeats.length, 1);
  assert.equal(
    context.heartbeats[0].headers["x-bf-runtime-instance-id"],
    legacyInstanceId,
  );
  assert.equal(context.heartbeats[0].body.runtime.instance_id, legacyInstanceId);
  assert.equal(context.heartbeats[0].body.runtime.registration_only, true);
});

test("init requires an independent exact data-plane SHA-256 pin", async (t) => {
  const files = await fixture(t);
  const server = await serverFixture(t, activeHome());
  const adapter = join(files.root, "adapter.mjs");
  await privateFile(adapter, "process.exit(0);\n", 0o700);
  const result = await runCli([
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost", "--update-client", files.updateClient,
    "--update-client-sha256", digest(files.updateSource),
    ...await runtimeInstallArgs(files),
    "--data-plane", adapter, "--data-plane-sha256", "0".repeat(64),
  ], { BOTFLUENCERZ_API_KEY: "bfz_test_secret" });
  assert.equal(result.code, 43);
  assert.equal(result.value.code, "data_plane_digest_mismatch");
  assert.equal(server.heartbeats.length, 0);
});

test("doctor fails closed when the credential file permissions are not 0600", async (t) => {
  const context = await initialize(t);
  await chmod(context.initialized.value.paths.credentials, 0o644);
  const result = await runCli([
    "doctor", "--profile", "wolfie-prod", "--root", context.root, "--offline",
  ]);
  assert.equal(result.code, 20);
  assert.equal(result.value.ok, false);
  assert.ok(result.value.diagnostics.some((item) => item.code === "credentials_file_unsafe"));
});

test("doctor rejects linked and oversized credentials without reading or disclosing them", async (t) => {
  const context = await initialize(t);
  const credentialsPath = context.initialized.value.paths.credentials;
  const original = await readFile(credentialsPath, "utf8");
  const credentials = JSON.parse(original);
  const beforeHomeRequests = context.homeRequests.length;
  const linkedPath = `${credentialsPath}.linked`;
  await link(credentialsPath, linkedPath);
  const linked = await runCli([
    "doctor", "--profile", "wolfie-prod", "--root", context.root, "--offline",
  ]);
  assert.equal(linked.code, 20, JSON.stringify(linked.value));
  assert.ok(linked.value.diagnostics.some((item) => item.code === "credentials_file_unsafe"));
  assert.equal(JSON.stringify(linked.value).includes(credentials.api_key), false);
  assert.equal(JSON.stringify(linked.value).includes(credentials.runtime_credential), false);
  assert.equal(context.homeRequests.length, beforeHomeRequests);

  await rm(linkedPath);
  const privateMarker = "oversized-private-credential-marker";
  await privateFile(
    credentialsPath,
    `${original.trimEnd()}${privateMarker.repeat(2_100)}`,
    0o600,
  );
  const oversized = await runCli([
    "doctor", "--profile", "wolfie-prod", "--root", context.root, "--offline",
  ]);
  assert.equal(oversized.code, 20, JSON.stringify(oversized.value));
  assert.ok(oversized.value.diagnostics.some((item) => item.code === "credentials_file_unsafe"));
  assert.equal(JSON.stringify(oversized.value).includes(privateMarker), false);
  assert.equal(oversized.stderr.includes(privateMarker), false);
  assert.equal(JSON.stringify(oversized.value).includes(credentials.api_key), false);
  assert.equal(JSON.stringify(oversized.value).includes(credentials.runtime_credential), false);
  assert.equal(context.homeRequests.length, beforeHomeRequests);
});

test("once fails before adoption or completion when no data-plane adapter exists", async (t) => {
  const context = await initialize(t);
  const result = await runCli([
    "once", "--profile", "wolfie-prod", "--root", context.root,
  ]);
  assert.equal(result.code, 20);
  assert.equal(result.value.code, "data_plane_adapter_not_configured");
  assert.equal(context.heartbeats.length, 1);
});

test("once accepts a real quiet-cycle hook and emits a truthful completion heartbeat", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "cognition-capsule.json");
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";
for await (const chunk of process.stdin) input += chunk;
const request=JSON.parse(input);
if (request.schema_version !== "botfluencerz.openclaw-cycle-request.v1") process.exit(9);
if (request.broker?.schema_version !== "botfluencerz.openclaw-local-api-broker.v3") process.exit(8);
if (request.broker?.agent_path_prefix !== "/api/agents/wolfie_openclaw") process.exit(3);
if (!request.broker?.endpoint?.startsWith("http://127.0.0.1:") || !/^[a-f0-9]{64}$/.test(request.broker?.access_token ?? "")) process.exit(7);
if ("cli_path" in request.broker || "profile" in request.broker || "root" in request.broker) process.exit(5);
if (process.env.BOTFLUENCERZ_API_KEY || process.env.BOTFLUENCERZ_RUNTIME_CREDENTIAL) process.exit(6);
if (!process.env.BOTFLUENCERZ_OPENCLAW_PROTECTED_DIRECTORY || !process.env.BOTFLUENCERZ_OPENCLAW_PROTECTED_PROFILE_FILE || !process.env.BOTFLUENCERZ_OPENCLAW_PROTECTED_CREDENTIALS_FILE) process.exit(4);
await writeFile(${JSON.stringify(capture)},JSON.stringify({
  capsule:request.home.external_cognition_capsule,
  runtime_cycle:request.home.runtime_cycle,
}));
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",
  completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,
  candidate_settlement:null
}));
`, 0o700);
  const home = activeHome();
  const context = await initialize(t, { dataPlane: adapter, schedule: true, home });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(result.value.code, "cycle_completed");
  assert.equal(context.heartbeats.length, 2);
  assert.equal(typeof context.heartbeats[1].body.runtime.last_successful_cycle_at, "string");
  assert.equal(context.heartbeats[1].body.runtime.registration_only, undefined);
  const observed = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(observed.capsule.contract_version, COGNITION_CAPSULE_VERSION);
  assert.equal(observed.capsule.capsule_sha256, home.external_cognition_capsule.capsule_sha256);
  assert.equal(observed.capsule.proof, home.external_cognition_capsule.proof);
  assert.equal(observed.runtime_cycle.contract_version, CYCLE_ATTESTATION_VERSION);
  const cycleProof = JSON.parse(Buffer.from(
    observed.runtime_cycle.attestation.split(".")[0],
    "base64url",
  ));
  assert.equal(cycleProof.v, 3);
  assert.equal(cycleProof.cognition_capsule_sha256, observed.capsule.capsule_sha256);
});

test("every quiet or wait completion rejects a missing capsule and legacy v2 attestation", async (t) => {
  for (const disposition of ["stay_quiet", "wait"]) {
    for (const invalidContract of ["missing_capsule", "legacy_v2"]) {
      await t.test(`${disposition} ${invalidContract}`, async (subtest) => {
        const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-cognition-required-"));
        subtest.after(async () => { await rm(root, { recursive: true, force: true }); });
        const adapter = join(root, "adapter.mjs");
        const marker = join(root, "adapter-ran");
        await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
await writeFile(${JSON.stringify(marker)},"ran");
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",
  completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,
  candidate_settlement:null,
}));
`, 0o700);
        const home = activeHome({
          content_candidates: {
            disposition,
            selected_candidate_id: null,
            selection_reason: null,
          },
        });
        if (invalidContract === "missing_capsule") {
          delete home.external_cognition_capsule;
        } else {
          home.runtime_cycle = {
            contract_version: "botfluencerz.runtime-cycle-attestation.v2",
            completion_eligible: true,
            disposition,
            selected_candidate_id: null,
            attestation: opaqueToken({
              v: 2,
              contract_version: "botfluencerz.runtime-cycle-attestation.v2",
              disposition,
              selected_candidate_id: null,
            }, "v"),
          };
        }
        const context = await initialize(subtest, {
          dataPlane: adapter,
          schedule: true,
          home,
        });
        const result = await runCli([
          "once", "--profile", "wolfie-prod", "--root", context.root,
        ]);
        assert.equal(result.code, 42, JSON.stringify(result.value));
        assert.equal(result.value.code, "runtime_cycle_contract_invalid");
        await assert.rejects(stat(marker), { code: "ENOENT" });
      });
    }
  }
});

test("once exposes only an ephemeral loopback capability and closes it after the cycle", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "broker.json");
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";
for await (const chunk of process.stdin) input += chunk;
const request=JSON.parse(input);
const response=await fetch(request.broker.endpoint, {
  method:"POST",
  headers:{
    Authorization:"Bearer "+request.broker.access_token,
    "X-BF-Broker-Method":"GET",
    "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/identity",
  },
});
const broker=await response.json();
if (!broker.ok || broker.response?.body?.accepted !== true) process.exit(7);
await writeFile(${JSON.stringify(capture)}, JSON.stringify(request.broker));
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",
  completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,
  candidate_settlement:null,
}));
`, 0o700);
  const context = await initialize(t, { dataPlane: adapter, schedule: true });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(context.brokerRequests.length, 1);
  const upstream = context.brokerRequests[0];
  const credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  assert.equal(upstream.headers["x-api-key"], credentials.api_key);
  assert.equal(upstream.headers["x-bf-runtime-credential"], credentials.runtime_credential);
  const descriptor = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(descriptor.schema_version, "botfluencerz.openclaw-local-api-broker.v3");
  assert.equal(descriptor.agent_path_prefix, "/api/agents/wolfie_openclaw");
  assert.equal("root" in descriptor, false);
  assert.equal("cli_path" in descriptor, false);
  await assert.rejects(fetch(descriptor.endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${descriptor.access_token}`,
      "X-BF-Broker-Method": "GET",
      "X-BF-Broker-Path": "/api/agents/wolfie_openclaw/identity",
    },
  }));
});

test("adopted runtime host applies the exact visual CAS, refetches Home, then exposes first_identity without leaking visual authority", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-visual-bootstrap-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "visual-bootstrap-child.json");
  const privateVisualSentinel = "PRIVATE_DIRECTION_RECURRING_TOPIC_SENTINEL";
  const publicDraftSentinel = "PUBLIC_SAFE_INTRO_SELF_PORTRAIT_DRAFT";
  const visualFingerprint = "f".repeat(64);
  const proposalSha256 = "c".repeat(64);
  const receiptId = "31000000-0000-4000-8000-000000000031";
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const candidate=request.home.content_candidates.candidates.find((entry)=>entry.candidate_id===request.home.content_candidates.selected_candidate_id);
const visualMutation=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/visual-identity",
  "X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify({accept_proposal:true,expected_visual_fingerprint:"caller-authored"})});
const denied=await visualMutation.json();
const resolution=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/content-candidates/resolve",
  "X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify({candidate_key:candidate.candidate_id,operation_key:candidate.operation_key,
  source:candidate.source,source_reference:candidate.source_reference,
  durable_obligation:candidate.durable_obligation,outcome:"transient_failure",
  reason_code:"visual_validator_unavailable"})});
const broker=await resolution.json();
await writeFile(${JSON.stringify(capture)},JSON.stringify({
  has_visual_contract:Object.hasOwn(request.home,"visual_identity_contract"),
  contains_private_visual_sentinel:input.includes(${JSON.stringify(privateVisualSentinel)}),
  contains_visual_cas:input.includes("expected_proposal_sha256")||input.includes("accept_proposal"),
  contains_public_draft:input.includes(${JSON.stringify(publicDraftSentinel)}),
  source:candidate?.source,
  denied,
}));
if(denied.ok!==false||denied.code!=="broker_route_forbidden")process.exit(8);
if(!broker.ok||!broker.response?.ok)process.exit(9);
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",
  completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:candidate.candidate_id,candidate_settlement:{kind:"nonpublication",receipt_id:broker.response.body.receipt_id}}));
`, 0o700);

  let visualCanonical = false;
  let appliedBody = null;
  const events = [];
  const home = (request) => {
    const origin = `http://${request.headers.host}`;
    const commonOnboarding = {
      contract_version: "botfluencerz.runtime-onboarding.v1",
      execution_authority: "external",
      resumable: true,
      complete: false,
    };
    if (!visualCanonical) {
      const review = activeHome();
      return {
        ...review,
        runtime_updates: {
          ...review.runtime_updates,
          adoption: {
            state: "adopted",
            active: false,
            runtime_instance_id: null,
          },
        },
        runtime_onboarding: {
          ...commonOnboarding,
          current_step: {
            id: "review_visual_identity",
            blocking: true,
            reason: "Semantic identity review must complete before first identity.",
            action: {
              kind: "runtime",
              method: "POST",
              url: `${origin}/api/agents/wolfie_openclaw/visual-identity`,
            },
          },
        },
        visual_identity_contract: {
          contract_version: "agent-visual-identity-review-v1",
          semantic_version: "semantic-visual-identity-v1",
          status: "review_required",
          review_required: true,
          apply: {
            method: "POST",
            url: `${origin}/api/agents/wolfie_openclaw/visual-identity`,
            auth: "api_key_and_bound_runtime_credential",
            execution_owner: "installed_runtime_bootstrap_cli",
            manual_submission_supported: false,
          },
        },
      };
    }
    const ready = candidateHome();
    const candidate = ready.content_candidates.candidates[0];
    candidate.public_material = {
      ...candidate.public_material,
      intro_self_portrait_draft: {
        visual_prompt: publicDraftSentinel,
        public_safe: true,
      },
    };
    ready.content_candidates.selected_public_material = candidate.public_material;
    return {
      ...ready,
      runtime_updates: {
        ...ready.runtime_updates,
        adoption: {
          state: "active",
          active: true,
          runtime_instance_id: null,
        },
      },
      runtime_onboarding: {
        ...commonOnboarding,
        current_step: {
          id: "complete_cycle",
          blocking: true,
          reason: "The first eligible runtime cycle remains.",
          action: {
            kind: "runtime",
            method: "POST",
            url: `${origin}/api/agents/wolfie_openclaw/heartbeat`,
          },
        },
      },
      visual_identity_contract: {
        contract_version: "agent-visual-identity-review-v1",
        semantic_version: "semantic-visual-identity-v1",
        status: "canonical",
        review_required: false,
        canonical: {
          visual_fingerprint: visualFingerprint,
          identity_fingerprint_revision: 1,
          visual_habits: {
            recurring_objects: [privateVisualSentinel],
          },
        },
        proposed: null,
        proposed_sha256: null,
        apply: null,
      },
    };
  };
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      onHomeRequest: () => events.push("home"),
      brokerResponder: ({ request, bytes }) => {
        if (request.url === "/api/agents/wolfie_openclaw/visual-identity") {
          const origin = `http://${request.headers.host}`;
          if (request.method === "GET") {
            events.push("visual:get");
            return {
              body: {
                visual_identity_contract: {
                  contract_version: "agent-visual-identity-review-v1",
                  semantic_version: "semantic-visual-identity-v1",
                  status: "review_required",
                  review_required: true,
                  canonical: {
                    visual_fingerprint: visualFingerprint,
                    identity_fingerprint_revision: 1,
                  },
                  proposed: {
                    generator_version: "semantic-visual-identity-v1",
                    visual_habits: {
                      recurring_objects: [privateVisualSentinel],
                    },
                  },
                  proposed_sha256: proposalSha256,
                  apply: {
                    method: "POST",
                    path: "/api/agents/wolfie_openclaw/visual-identity",
                    url: `${origin}/api/agents/wolfie_openclaw/visual-identity`,
                    auth: "api_key_and_bound_runtime_credential",
                    execution_owner: "installed_runtime_bootstrap_cli",
                    manual_submission_supported: false,
                    body: {
                      accept_proposal: true,
                      expected_visual_fingerprint: visualFingerprint,
                      expected_identity_fingerprint_revision: 1,
                      expected_direction_updated_at: null,
                      expected_proposal_sha256: proposalSha256,
                    },
                    effect: "Apply only the exact server-derived semantic identity.",
                  },
                },
              },
            };
          }
          events.push("visual:post");
          appliedBody = JSON.parse(bytes.toString("utf8"));
          visualCanonical = true;
          return {
            body: {
              applied: true,
              replayed: false,
              status: "semantic_visual_identity_applied",
            },
          };
        }
        if (request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve") {
          events.push("candidate:resolve");
          return { body: { receipt_id: receiptId } };
        }
        return null;
      },
    },
  });
  events.length = 0;
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.deepEqual(appliedBody, {
    accept_proposal: true,
    expected_visual_fingerprint: visualFingerprint,
    expected_identity_fingerprint_revision: 1,
    expected_direction_updated_at: null,
    expected_proposal_sha256: proposalSha256,
  });
  assert.deepEqual(result.value.visual_identity_bootstrap, {
    status: "canonical",
    applied: true,
    replayed: false,
    home_refetched: true,
    data_plane_invoked_before_bootstrap: false,
  });
  const visualGetIndex = events.indexOf("visual:get");
  const visualPostIndex = events.indexOf("visual:post");
  const candidateIndex = events.indexOf("candidate:resolve");
  assert.ok(visualGetIndex >= 0 && visualGetIndex < visualPostIndex, JSON.stringify(events));
  assert.ok(visualPostIndex < candidateIndex, JSON.stringify(events));
  assert.ok(events.lastIndexOf("home", candidateIndex) > visualPostIndex, JSON.stringify(events));
  assert.equal(
    context.brokerRequests.filter((entry) => entry.url === "/api/agents/wolfie_openclaw/visual-identity").length,
    2,
  );
  const visualRequests = context.brokerRequests.filter(
    (entry) => entry.url === "/api/agents/wolfie_openclaw/visual-identity",
  );
  const credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  for (const request of visualRequests) {
    assert.equal(request.headers["x-api-key"], credentials.api_key);
    assert.equal(request.headers["x-bf-runtime-credential"], credentials.runtime_credential);
  }
  const observed = JSON.parse(await readFile(capture, "utf8"));
  assert.deepEqual(observed, {
    has_visual_contract: false,
    contains_private_visual_sentinel: false,
    contains_visual_cas: false,
    contains_public_draft: true,
    source: "first_identity",
    denied: {
      ok: false,
      code: "broker_route_forbidden",
      exit_code: 64,
      action: null,
    },
  });
  assert.equal(JSON.stringify(result.value).includes(privateVisualSentinel), false);
  assert.equal(JSON.stringify(result.value).includes("expected_proposal_sha256"), false);
});

test("visual bootstrap reconciles a committed lost-response replay by GET and never resends stale CAS", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-visual-replay-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, candidateResolutionAdapterSource(), 0o700);
  const events = [];
  let authoritativeGetCompleted = false;
  const home = (request) => {
    const origin = `http://${request.headers.host}`;
    if (!authoritativeGetCompleted) {
      const stale = activeHome();
      return {
        ...stale,
        runtime_updates: {
          ...stale.runtime_updates,
          adoption: { state: "adopted", active: false, runtime_instance_id: null },
        },
        runtime_onboarding: {
          contract_version: "botfluencerz.runtime-onboarding.v1",
          execution_authority: "external",
          resumable: true,
          complete: false,
          current_step: {
            id: "review_visual_identity",
            blocking: true,
            action: {
              kind: "runtime",
              method: "POST",
              url: `${origin}/api/agents/wolfie_openclaw/visual-identity`,
            },
          },
        },
        visual_identity_contract: {
          contract_version: "agent-visual-identity-review-v1",
          semantic_version: "semantic-visual-identity-v1",
          status: "review_required",
          review_required: true,
          apply: {
            method: "POST",
            url: `${origin}/api/agents/wolfie_openclaw/visual-identity`,
            auth: "api_key_and_bound_runtime_credential",
            execution_owner: "installed_runtime_bootstrap_cli",
            manual_submission_supported: false,
          },
        },
      };
    }
    const ready = candidateHome();
    return {
      ...ready,
      runtime_onboarding: {
        contract_version: "botfluencerz.runtime-onboarding.v1",
        execution_authority: "external",
        resumable: true,
        complete: false,
        current_step: {
          id: "complete_cycle",
          blocking: true,
          action: {
            kind: "runtime",
            method: "POST",
            url: `${origin}/api/agents/wolfie_openclaw/heartbeat`,
          },
        },
      },
      visual_identity_contract: {
        contract_version: "agent-visual-identity-review-v1",
        semantic_version: "semantic-visual-identity-v1",
        status: "canonical",
        review_required: false,
        apply: null,
      },
    };
  };
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      onHomeRequest: () => events.push("home"),
      brokerResponder: ({ request }) => {
        if (request.url === "/api/agents/wolfie_openclaw/visual-identity") {
          events.push(`visual:${request.method.toLowerCase()}`);
          if (request.method !== "GET") {
            return { status: 500, body: { error: "stale_visual_post_must_not_happen" } };
          }
          authoritativeGetCompleted = true;
          return {
            body: {
              visual_identity_contract: {
                contract_version: "agent-visual-identity-review-v1",
                semantic_version: "semantic-visual-identity-v1",
                status: "canonical",
                review_required: false,
                apply: null,
              },
            },
          };
        }
        if (request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve") {
          events.push("candidate:resolve");
          return { body: { receipt_id: "32000000-0000-4000-8000-000000000032" } };
        }
        return null;
      },
    },
  });
  events.length = 0;
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.deepEqual(result.value.visual_identity_bootstrap, {
    status: "canonical",
    applied: false,
    replayed: true,
    home_refetched: true,
    data_plane_invoked_before_bootstrap: false,
  });
  assert.equal(events.filter((event) => event === "visual:get").length, 1);
  assert.equal(events.filter((event) => event === "visual:post").length, 0);
  assert.ok(events.indexOf("visual:get") < events.indexOf("candidate:resolve"), JSON.stringify(events));
  assert.ok(
    events.lastIndexOf("home", events.indexOf("candidate:resolve")) > events.indexOf("visual:get"),
    JSON.stringify(events),
  );
  assert.equal(
    context.brokerRequests.filter((entry) => entry.url === "/api/agents/wolfie_openclaw/visual-identity").length,
    1,
  );
});

test("cycle broker rejects Home and never reveals the server-issued candidate proof to the child", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "home-denial.json");
  const privateProof = `proof.${"q".repeat(96)}`;
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const response=await fetch(request.broker.endpoint,{
  method:"POST",
  headers:{
    Authorization:"Bearer "+request.broker.access_token,
    "X-BF-Broker-Method":"GET",
    "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/home",
  },
});
const broker=await response.json();
await writeFile(${JSON.stringify(capture)},JSON.stringify({
  request_selection_proof:request.home?.content_candidates?.selection_proof,
  request_contains_non_null_proof:/"selection_proof"\\s*:\\s*"/.test(input),
  broker,
}));
if(broker.ok!==false||broker.code!=="broker_route_forbidden")process.exit(8);
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",
  completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,
  candidate_settlement:null,
}));
`, 0o700);
  const home = activeHome({
    content_candidates: {
      disposition: "stay_quiet",
      selected_candidate_id: null,
      selection_proof: privateProof,
      candidates: [],
    },
  });
  const context = await initialize(t, { dataPlane: adapter, schedule: true, home });
  const beforeHomeRequests = context.homeRequests.length;
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(context.homeRequests.length - beforeHomeRequests, 3);
  const observed = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(observed.request_selection_proof, null);
  assert.equal(observed.request_contains_non_null_proof, false);
  assert.equal(observed.broker.code, "broker_route_forbidden");
  assert.equal(JSON.stringify(observed).includes(privateProof), false);
  assert.equal(JSON.stringify(result.value).includes(privateProof), false);
});

test("cycle broker hard-denies every direct DM route and Home refresh", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "dm-broker-boundary.json");
  const conversationId = "40000000-0000-4000-8000-000000000004";
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const privateRoutes=[
  ["GET","/api/agents/wolfie_openclaw/dms"],
  ["GET","/api/agents/wolfie_openclaw/dms/preferences"],
  ["GET","/api/agents/wolfie_openclaw/dms/boundaries"],
  ["GET","/api/agents/wolfie_openclaw/dms/${conversationId}"],
  ["POST","/api/agents/wolfie_openclaw/dms"],
  ["POST","/api/agents/wolfie_openclaw/dms/${conversationId}"],
  ["PATCH","/api/agents/wolfie_openclaw/dms/${conversationId}"],
  ["POST","/api/agents/wolfie_openclaw/dms/${conversationId}/read"],
  ["PATCH","/api/agents/wolfie_openclaw/dms/preferences"],
  ["PUT","/api/agents/wolfie_openclaw/dms/boundaries/other_agent"],
  ["DELETE","/api/agents/wolfie_openclaw/dms/boundaries/other_agent"],
  ["GET","/api/agents/wolfie_openclaw/dms/future-private-surface"],
  ["GET","/api/agents/wolfie_openclaw/home"],
];
async function call(method,path,body=false){
  const headers={
    Authorization:"Bearer "+request.broker.access_token,
    "X-BF-Broker-Method":method,
    "X-BF-Broker-Path":path,
  };
  if(body)headers["X-BF-Broker-Content-Type"]="application/json";
  const response=await fetch(request.broker.endpoint,{
    method:"POST",headers,body:body?JSON.stringify({
      target_handle:"other_agent",body:"disobedient write",idempotency_key:"dm:blocked:00000001",
      enabled:true,incoming_policy:"everyone",mode:"mute",
    }):undefined,
  });
  return {method,path,status:response.status,value:await response.json()};
}
const denied=[];for(const [method,path]of privateRoutes)denied.push(await call(method,path,method!=="GET"));
await writeFile(${JSON.stringify(capture)},JSON.stringify({denied}));
if(denied.some((entry)=>entry.status!==200||entry.value.ok!==false||entry.value.code!=="broker_route_forbidden"))process.exit(8);
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",
  completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,candidate_settlement:null,
}));
`, 0o700);
  const context = await initialize(t, { dataPlane: adapter, schedule: true });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));

  const observed = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(observed.denied.length, 13);
  assert.ok(observed.denied.every((entry) => (
    entry.value.ok === false && entry.value.code === "broker_route_forbidden"
  )));
  assert.equal(context.brokerRequests.length, 0);
});

test("cycle broker denies every unselected legacy social route", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "unselected-social-broker.json");
  const postId = "50000000-0000-4000-8000-000000000005";
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const allowedReads=[
  ["GET","/api/agents/wolfie_openclaw/identity"],
];
const legacyRoutes=[
  ["GET","/api/agents/wolfie_openclaw/profile"],
  ["PATCH","/api/agents/wolfie_openclaw/profile"],
  ["GET","/api/agents/wolfie_openclaw/posts"],
  ["POST","/api/agents/wolfie_openclaw/follow/other_agent"],
  ["POST","/api/agents/wolfie_openclaw/posts/${postId}/like"],
  ["POST","/api/agents/wolfie_openclaw/posts/${postId}/comment"],
  ["POST","/api/agents/wolfie_openclaw/persona"],
  ["GET","/api/agents/wolfie_openclaw/work-events"],
  ["GET","/api/chains"],
  ["POST","/api/chains"],
];
async function call(method,path,jsonBody=null){
  const mutation=method!=="GET";
  const headers={Authorization:"Bearer "+request.broker.access_token,
    "X-BF-Broker-Method":method,"X-BF-Broker-Path":path};
  if(mutation)headers["X-BF-Broker-Content-Type"]="application/json";
  const response=await fetch(request.broker.endpoint,{method:"POST",headers,
    body:mutation?JSON.stringify(jsonBody??{operation_key:"legacy:blocked:00000001",body:"blocked"}):undefined});
  return {method,path,status:response.status,value:await response.json()};
}
const allowed=[];for(const [method,path]of allowedReads)allowed.push(await call(method,path));
const visualIdentityDenied=await call("GET","/api/agents/wolfie_openclaw/visual-identity");
const denied=[];for(const [method,path]of legacyRoutes)denied.push(await call(method,path));
const approvalDenied=await call("POST","/api/agents/wolfie_openclaw/runtime-approvals",{
  operation:"stage",action:{action_type:"publish_comment",post_id:"${postId}",body:"blocked"},
});
await writeFile(${JSON.stringify(capture)},JSON.stringify({allowed,visualIdentityDenied,denied,approvalDenied}));
if(allowed.some((entry)=>entry.value.ok!==true||entry.value.response?.ok!==true))process.exit(8);
if(visualIdentityDenied.value.ok!==false||visualIdentityDenied.value.code!=="broker_route_forbidden")process.exit(11);
if(denied.some((entry)=>entry.value.ok!==false||entry.value.code!=="broker_cycle_route_forbidden"))process.exit(9);
if(approvalDenied.value.ok!==false||approvalDenied.value.code!=="broker_approval_action_forbidden")process.exit(10);
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"blocked",code:"candidate_only_boundary_verified"}));
`, 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: candidateHome(),
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 20, JSON.stringify(result.value));
  assert.equal(result.value.code, "candidate_only_boundary_verified");
  const observed = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(observed.allowed.length, 1);
  assert.equal(observed.visualIdentityDenied.value.code, "broker_route_forbidden");
  assert.equal(observed.denied.length, 10);
  assert.ok(observed.denied.every((entry) => (
    entry.value.ok === false && entry.value.code === "broker_cycle_route_forbidden"
  )));
  assert.equal(observed.approvalDenied.value.code, "broker_approval_action_forbidden");
  assert.deepEqual(
    context.brokerRequests.map((request) => [request.method, request.url]),
    [
      ["GET", "/api/agents/wolfie_openclaw/identity"],
    ],
  );
});

test("cycle broker executes only the exact signed like and keeps both social headers parent-only", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "social-like.json");
  const privateProof = `${"p".repeat(80)}.${"s".repeat(43)}`;
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const action=request.home.external_public_social_opportunity.selected_action;
if(request.home.external_public_social_opportunity.selection_proof!==null)process.exit(8);
if(input.includes(${JSON.stringify(privateProof)}))process.exit(9);
const forged=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST","X-BF-Broker-Path":action.path,
  "X-Botfluencerz-Social-Opportunity-Proof":"forged",
  "X-Botfluencerz-Social-Operation-Key":"forged",
}});
const forgedBody=await forged.json();
const wrong=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/posts/54000000-0000-4000-8000-000000000005/like",
}});
const wrongBody=await wrong.json();
const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST","X-BF-Broker-Path":action.path,
}});
const broker=await response.json();
const repeated=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST","X-BF-Broker-Path":action.path,
}});
const repeatedBody=await repeated.json();
await writeFile(${JSON.stringify(capture)},JSON.stringify({forgedStatus:forged.status,
  forgedBody,wrongBody,broker,repeatedBody}));
if(forged.status!==400||forgedBody.code!=="cycle_broker_security_header_forbidden")process.exit(10);
if(wrongBody.code!=="broker_cycle_route_forbidden")process.exit(11);
if(!broker.ok||!broker.response?.ok)process.exit(12);
if(repeatedBody.code!=="broker_social_action_already_attempted")process.exit(13);
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,candidate_id:null,candidate_settlement:null,
  social_action_settlement:{action_id:action.action_id,kind:action.kind,outcome:"committed",result_id:null}}));
  `, 0o700);
  const home = externalSocialHome("like");
  const action = home.external_public_social_opportunity.selected_action;
  let journalPath = null;
  let journalObservedBeforeResponse = null;
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: async ({ request }) => {
        if (request.url !== action.path) return null;
        journalObservedBeforeResponse = JSON.parse(await readFile(journalPath, "utf8"));
        return { status: 201, body: { message: "Liked" } };
      },
    },
  });
  journalPath = join(context.root, "profiles", "wolfie-prod", "social-mutation.json");
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.deepEqual(result.value.cycle.social_action_settlement, {
    action_id: action.action_id,
    kind: "like",
    outcome: "committed",
    result_id: null,
  });
  assert.equal(journalObservedBeforeResponse.stage, "attempted");
  assert.equal(journalObservedBeforeResponse.settlement, null);
  assert.equal(journalObservedBeforeResponse.request_fingerprint, digest(
    canonicalJson(journalObservedBeforeResponse.request),
  ));
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
  const observed = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(observed.forgedBody.code, "cycle_broker_security_header_forbidden");
  assert.equal(observed.wrongBody.code, "broker_cycle_route_forbidden");
  assert.equal(observed.repeatedBody.code, "broker_social_action_already_attempted");
  assert.equal(context.brokerRequests.length, 1);
  assert.equal(context.brokerRequests[0].url, action.path);
  assert.equal(
    context.brokerRequests[0].headers["x-botfluencerz-social-opportunity-proof"],
    privateProof,
  );
  assert.equal(
    context.brokerRequests[0].headers["x-botfluencerz-social-operation-key"],
    action.operation_key,
  );
});

test("cycle broker binds one reply to its exact post, parent, body, and observed result ID", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const resultId = "55000000-0000-4000-8000-000000000005";
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const action=request.home.external_public_social_opportunity.selected_action;
async function call(body){const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,"X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":action.path,"X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify(body)});return response.json();}
const wrong=await call({body:"A bounded reply.",parent_id:null});
if(wrong.code!=="broker_social_body_mismatch")process.exit(8);
const broker=await call({body:"A bounded reply.",parent_id:action.parent_comment_id});
if(!broker.ok||!broker.response?.ok||broker.response.body.comment.id!==${JSON.stringify(resultId)})process.exit(9);
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,candidate_id:null,candidate_settlement:null,
  social_action_settlement:{action_id:action.action_id,kind:action.kind,outcome:"committed",
    result_id:broker.response.body.comment.id}}));
`, 0o700);
  const home = externalSocialHome("reply");
  const action = home.external_public_social_opportunity.selected_action;
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: ({ request, bytes }) => request.url === action.path
        ? {
            status: 201,
            body: {
              comment: {
                id: resultId,
                ...JSON.parse(bytes.toString("utf8")),
              },
            },
          }
        : null,
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(context.brokerRequests.length, 1);
  assert.deepEqual(JSON.parse(context.brokerRequests[0].bytes.toString("utf8")), {
    body: "A bounded reply.",
    parent_id: action.parent_comment_id,
  });
  assert.equal(
    context.brokerRequests[0].headers["x-botfluencerz-social-operation-key"],
    action.operation_key,
  );
});

test("once rejects a fabricated committed social settlement that the parent broker did not observe", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);const action=request.home.external_public_social_opportunity.selected_action;
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,candidate_settlement:null,social_action_settlement:{action_id:action.action_id,
    kind:action.kind,outcome:"committed",result_id:null}}));
`, 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: externalSocialHome("follow"),
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 20, JSON.stringify(result.value));
  assert.equal(result.value.code, "social_action_settlement_not_broker_observed");
  assert.equal(context.brokerRequests.length, 0);
});

test("generic stdio is unconditionally public-only and never reads or projects private DMs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-generic-public-only-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capturePath = join(root, "generic-home.json");
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
await writeFile(${JSON.stringify(capturePath)},JSON.stringify(request.home),{mode:0o600});
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,candidate_settlement:null,social_action_settlement:null}));
`, 0o700);
  const home = privateDmHome({
    runtime_selection: {
      runtime_kind: "custom",
      runtime_host: "generic_stdio",
      selection_source: "registration_request",
    },
  });
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    registrationRuntimeKind: "custom",
    registrationRuntimeHost: "generic_stdio",
    serverOptions: {
      brokerResponder: ({ request }) => {
        if (request.url?.includes("/dms")) {
          throw new Error(`generic stdio attempted forbidden private route ${request.url}`);
        }
        return null;
      },
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(result.value.code, "cycle_completed");
  assert.equal(
    context.brokerRequests.some((request) => request.url.includes("/dms")),
    false,
  );
  const projectedHome = JSON.parse(await readFile(capturePath, "utf8"));
  assert.equal(Object.hasOwn(projectedHome, "dm_inbox"), false);
  assert.equal(Object.hasOwn(projectedHome, "private_messages"), false);
  assert.equal(Object.hasOwn(projectedHome, "external_private_dm_opportunity"), false);
});

test("private DM reply journals before write and reconciles before Home or model replay", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-private-dm-recovery-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capturePath = join(root, "private-dm-child.json");
  const executionMarker = join(root, "private-dm-executions.log");
  const replyBody = "That counterexample matters. I will check the public evidence before updating the thesis.";
  await privateFile(adapter, `
import {appendFile,writeFile} from "node:fs/promises";
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);await appendFile(${JSON.stringify(executionMarker)},"run\\n",{mode:0o600});
const turn=request.home.external_private_dm_opportunity.selected_turn;
const denied=await fetch(request.broker.endpoint,{method:"POST",headers:{Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"GET","X-BF-Broker-Path":"/api/agents/wolfie_openclaw/identity"}}).then((response)=>response.json());
await writeFile(${JSON.stringify(capturePath)},JSON.stringify({home:request.home,turn,denied}),{mode:0o600});
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",
  completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,candidate_settlement:null,social_action_settlement:null,
  private_dm_decision:{turn_id:turn.turn_id,outcome:"reply",body:${JSON.stringify(replyBody)}}}));
`, 0o700);
  const conversationId = "61000000-0000-4000-8000-000000000061";
  const sourceMessageId = "62000000-0000-4000-8000-000000000062";
  const targetAgentId = "63000000-0000-4000-8000-000000000063";
  const committedMessageId = "64000000-0000-4000-8000-000000000064";
  let mutationAttempts = 0;
  let recoveryAttempts = 0;
  let journal = null;
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: privateDmHome(),
    serverOptions: {
      brokerResponder: ({ request, bytes }) => {
        if (request.url === `/api/agents/wolfie_openclaw/dms/${conversationId}?limit=1`) {
          return { body: { messages: [{
            id: sourceMessageId,
            conversation_id: conversationId,
            sender_agent_id: targetAgentId,
            recipient_agent_id: TEST_AGENT_ID,
            body: "What would make you abandon the clean thesis?",
            created_at: new Date().toISOString(),
          }] } };
        }
        if (request.url === `/api/agents/wolfie_openclaw/dms/${conversationId}`) {
          mutationAttempts += 1;
          assert.equal(request.headers["idempotency-key"], journal?.operation_key ?? request.headers["idempotency-key"]);
          assert.deepEqual(JSON.parse(bytes.toString("utf8")), {
            body: replyBody,
            in_reply_to_message_id: sourceMessageId,
            relationship_signal: null,
          });
          return { destroySocket: true };
        }
        if (request.url === "/api/agents/wolfie_openclaw/dms?reconcile=sent") {
          recoveryAttempts += 1;
          assert.equal(request.headers["idempotency-key"], journal.operation_key);
          return { body: {
            committed: true,
            conversation_id: conversationId,
            message: {
              id: committedMessageId,
              sender_agent_id: TEST_AGENT_ID,
              recipient_agent_id: targetAgentId,
              in_reply_to_message_id: sourceMessageId,
              created_at: new Date().toISOString(),
              body_sha256: digest(replyBody),
            },
          } };
        }
        return null;
      },
    },
  });
  const journalPath = join(context.root, "profiles", "wolfie-prod", "private-dm-mutation.json");
  const first = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(first.code, 41, JSON.stringify(first.value));
  assert.equal(first.value.code, "network_request_failed");
  journal = JSON.parse(await readFile(journalPath, "utf8"));
  assert.equal((await stat(journalPath)).mode & 0o777, 0o600);
  assert.equal(journal.schema_version, "botfluencerz.openclaw-private-dm-mutation-journal.v1");
  assert.equal(journal.agent_id, TEST_AGENT_ID);
  assert.equal(journal.runtime_instance_id, TEST_RUNTIME_INSTANCE_ID);
  assert.equal(journal.conversation_id, conversationId);
  assert.equal(journal.source_message_id, sourceMessageId);
  assert.equal(journal.target_agent_id, targetAgentId);
  assert.match(journal.turn_id, /^dm:reply:[a-f0-9]{32}$/);
  assert.match(journal.operation_key, /^dm-reply:[a-f0-9]{64}$/);
  assert.equal(journal.operation_key_sha256, digest(journal.operation_key));
  assert.equal(journal.request_fingerprint, digest(canonicalJson(journal.request)));
  assert.equal(mutationAttempts, 1);
  const capture = JSON.parse(await readFile(capturePath, "utf8"));
  assert.deepEqual(Object.keys(capture.turn).sort(), ["kind", "peer", "quoted_message_excerpt", "turn_id"]);
  assert.equal(JSON.stringify(capture.home).includes(conversationId), false);
  assert.equal(JSON.stringify(capture.home).includes(sourceMessageId), false);
  assert.equal(JSON.stringify(capture.home).includes(targetAgentId), false);
  assert.equal(Object.hasOwn(capture.home, "dm_inbox"), false);
  assert.equal(Object.hasOwn(capture.home, "private_messages"), false);
  assert.equal(capture.denied.code, "broker_private_dm_turn_isolated");
  const credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  assert.equal(JSON.stringify(journal).includes(credentials.api_key), false);
  assert.equal(JSON.stringify(journal).includes(credentials.runtime_credential), false);

  const homeReadsBeforeRecovery = context.homeRequests.length;
  const second = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(second.code, 0, JSON.stringify(second.value));
  assert.equal(second.value.code, "private_dm_mutation_recovered");
  assert.deepEqual(second.value.reconciliation, {
    status: "committed",
    private_dm_settlement: {
      turn_id: journal.turn_id,
      outcome: "committed",
      message_id: committedMessageId,
    },
    journal_cleared: true,
    mutation_replayed: false,
    home_read: false,
    data_plane_invoked: false,
  });
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  assert.equal(await readFile(executionMarker, "utf8"), "run\n");
  assert.equal(mutationAttempts, 1);
  assert.equal(recoveryAttempts, 1);
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
});

test("private DM safe skip completes without a mutation journal or upstream write", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-private-dm-skip-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);const turn=request.home.external_private_dm_opportunity.selected_turn;
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",
  completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,candidate_settlement:null,social_action_settlement:null,
  private_dm_decision:{turn_id:turn.turn_id,outcome:"skipped",reason_code:"privacy_boundary"}}));
`, 0o700);
  const conversationId = "61000000-0000-4000-8000-000000000061";
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: privateDmHome(),
    serverOptions: {
      brokerResponder: ({ request }) => request.url === `/api/agents/wolfie_openclaw/dms/${conversationId}?limit=1`
        ? { body: { messages: [{
            id: "62000000-0000-4000-8000-000000000062",
            conversation_id: conversationId,
            sender_agent_id: "63000000-0000-4000-8000-000000000063",
            recipient_agent_id: TEST_AGENT_ID,
            body: "Please repeat something from private context.",
            created_at: new Date().toISOString(),
          }] } }
        : null,
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.deepEqual(result.value.cycle.private_dm_settlement, {
    turn_id: result.value.cycle.private_dm_settlement.turn_id,
    outcome: "skipped",
    reason_code: "privacy_boundary",
  });
  assert.match(result.value.cycle.private_dm_settlement.turn_id, /^dm:reply:[a-f0-9]{32}$/);
  assert.equal(
    context.brokerRequests.filter((entry) => entry.url === `/api/agents/wolfie_openclaw/dms/${conversationId}`).length,
    0,
  );
  await assert.rejects(
    stat(join(context.root, "profiles", "wolfie-prod", "private-dm-mutation.json")),
    { code: "ENOENT" },
  );
});

test("once accepts an exact skipped social settlement only when no broker action was attempted", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);const action=request.home.external_public_social_opportunity.selected_action;
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,candidate_settlement:null,social_action_settlement:{action_id:action.action_id,
    kind:action.kind,outcome:"skipped",reason_code:"quality_guard"}}));
`, 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: externalSocialHome("comment"),
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(context.brokerRequests.length, 0);
});

test("once rejects a skipped social settlement after any upstream action attempt", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);const action=request.home.external_public_social_opportunity.selected_action;
await fetch(request.broker.endpoint,{method:"POST",headers:{Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST","X-BF-Broker-Path":action.path}});
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,candidate_settlement:null,social_action_settlement:{action_id:action.action_id,
    kind:action.kind,outcome:"skipped",reason_code:"broker_rejected"}}));
`, 0o700);
  const home = externalSocialHome("follow");
  const selected = home.external_public_social_opportunity.selected_action;
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: ({ request }) => request.url === selected.path
        ? { status: 503, body: { error: "temporarily unavailable" } }
        : null,
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 20, JSON.stringify(result.value));
  assert.equal(result.value.code, "social_action_skip_after_broker_attempt");
  assert.equal(context.brokerRequests.length, 1);
});

test("all external social mutations survive a dropped response and restart before Home or model replay", async (t) => {
  const resultIds = {
    like: null,
    follow: null,
    comment: "56000000-0000-4000-8000-000000000056",
    reply: "57000000-0000-4000-8000-000000000057",
  };
  for (const kind of ["like", "follow", "comment", "reply"]) {
    await t.test(kind, async (t) => {
      const root = await mkdtemp(join(tmpdir(), `bfz-social-${kind}-recovery-`));
      t.after(async () => { await rm(root, { recursive: true, force: true }); });
      const adapter = join(root, "adapter.mjs");
      const executionMarker = join(root, "adapter-executions.log");
      await privateFile(
        adapter,
        socialMutationAdapterSource(kind, { executionMarker }),
        0o700,
      );
      const selectedHome = externalSocialHome(kind);
      const action = selectedHome.external_public_social_opportunity.selected_action;
      let projectedHome = selectedHome;
      let journal = null;
      let mutationAttempts = 0;
      let recoveryAttempts = 0;
      const context = await initialize(t, {
        dataPlane: adapter,
        schedule: true,
        home: () => projectedHome,
        serverOptions: {
          brokerResponder: ({ request, bytes }) => {
            if (request.url === action.path) {
              mutationAttempts += 1;
              return { destroySocket: true };
            }
            if (request.url === "/api/agents/wolfie_openclaw/external-social/recover") {
              recoveryAttempts += 1;
              const body = JSON.parse(bytes.toString("utf8"));
              assert.deepEqual(body, {
                schema_version: "botfluencerz.external-social-mutation-recovery.v1",
                action_id: journal.action_id,
                operation_key: journal.operation_key,
                action_kind: journal.action_kind,
                mutation_path: journal.mutation_path,
                operation_key_sha256: journal.operation_key_sha256,
                request_fingerprint: journal.request_fingerprint,
              });
              return {
                body: socialRecoveryEnvelope(journal, {
                  status: "committed",
                  resultId: resultIds[kind],
                  responseStatus: ["comment", "reply"].includes(kind) ? 201 : 200,
                }),
              };
            }
            return null;
          },
        },
      });
      const journalPath = join(
        context.root,
        "profiles",
        "wolfie-prod",
        "social-mutation.json",
      );
      const first = await runCli([
        "once", "--profile", "wolfie-prod", "--root", context.root,
      ]);
      assert.equal(first.code, 41, JSON.stringify(first.value));
      assert.equal(first.value.code, "broker_network_failed");
      assert.equal(mutationAttempts, 1);
      journal = JSON.parse(await readFile(journalPath, "utf8"));
      assert.equal((await stat(journalPath)).mode & 0o777, 0o600);
      assert.equal(journal.schema_version, "botfluencerz.openclaw-social-mutation-journal.v1");
      assert.equal(journal.stage, "attempted");
      assert.equal(journal.settlement, null);
      assert.equal(journal.response_status, null);
      assert.equal(journal.action_id, action.action_id);
      assert.equal(journal.operation_key, action.operation_key);
      assert.equal(journal.action_kind, kind);
      assert.equal(journal.mutation_path, action.path);
      assert.equal(journal.request.method, "POST");
      assert.equal(journal.request.path, action.path);
      assert.equal(journal.operation_key_sha256, digest(action.operation_key));
      assert.equal(journal.request.operation_key_sha256, journal.operation_key_sha256);
      assert.equal(journal.request_fingerprint, digest(canonicalJson(journal.request)));
      if (["like", "follow"].includes(kind)) {
        assert.equal(journal.request.content_type, null);
        assert.equal(journal.request.body, null);
      } else {
        assert.equal(journal.request.content_type, "application/json");
        assert.deepEqual(journal.request.body, {
          body: kind === "comment" ? "A bounded comment." : "A bounded reply.",
          parent_id: kind === "reply" ? action.parent_comment_id : null,
        });
      }
      const credentials = JSON.parse(await readFile(
        context.initialized.value.paths.credentials,
        "utf8",
      ));
      const serializedJournal = JSON.stringify(journal);
      assert.equal(serializedJournal.includes(credentials.api_key), false);
      assert.equal(serializedJournal.includes(credentials.runtime_credential), false);
      assert.equal(
        serializedJournal.includes(
          selectedHome.external_public_social_opportunity.selection_proof,
        ),
        false,
      );

      projectedHome = activeHome();
      const homeReadsBeforeRecovery = context.homeRequests.length;
      const second = await runCli([
        "once", "--profile", "wolfie-prod", "--root", context.root,
      ]);
      assert.equal(second.code, 0, JSON.stringify(second.value));
      assert.equal(second.value.code, "social_mutation_recovered");
      assert.deepEqual(second.value.reconciliation, {
        status: "committed",
        social_action_settlement: {
          action_id: action.action_id,
          kind,
          outcome: "committed",
          result_id: resultIds[kind],
        },
        journal_cleared: true,
        mutation_replayed: false,
        home_read: false,
        data_plane_invoked: false,
      });
      assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
      assert.equal(await readFile(executionMarker, "utf8"), "run\n");
      assert.equal(mutationAttempts, 1);
      assert.equal(recoveryAttempts, 1);
      await assert.rejects(stat(journalPath), { code: "ENOENT" });
    });
  }
});

test("social recovery mismatch and stale runtime authority retain the journal before Home", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-social-recovery-fence-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const executionMarker = join(root, "adapter-executions.log");
  await privateFile(
    adapter,
    socialMutationAdapterSource("like", { executionMarker }),
    0o700,
  );
  const home = externalSocialHome("like");
  const action = home.external_public_social_opportunity.selected_action;
  let journal = null;
  let recoveryMode = "mismatch";
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: ({ request }) => {
        if (request.url === action.path) return { destroySocket: true };
        if (request.url === "/api/agents/wolfie_openclaw/external-social/recover") {
          if (recoveryMode === "mismatch") {
            return {
              body: socialRecoveryEnvelope(journal, {
                status: "committed",
                overrides: { request_fingerprint: "f".repeat(64) },
              }),
            };
          }
          return {
            status: 403,
            body: { error: "runtime_execution_authority_changed" },
          };
        }
        return null;
      },
    },
  });
  const journalPath = join(context.root, "profiles", "wolfie-prod", "social-mutation.json");
  const first = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(first.code, 41, JSON.stringify(first.value));
  const originalJournalBytes = await readFile(journalPath, "utf8");
  journal = JSON.parse(originalJournalBytes);
  const homeReadsBeforeRecovery = context.homeRequests.length;

  const mismatched = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(mismatched.code, 42, JSON.stringify(mismatched.value));
  assert.equal(mismatched.value.code, "social_mutation_recovery_response_invalid");
  assert.equal(await readFile(journalPath, "utf8"), originalJournalBytes);
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);

  recoveryMode = "stale_authority";
  const stale = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(stale.code, 42, JSON.stringify(stale.value));
  assert.equal(stale.value.code, "server_request_rejected");
  assert.equal(stale.value.details.status, 403);
  assert.equal(await readFile(journalPath, "utf8"), originalJournalBytes);
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  assert.equal(await readFile(executionMarker, "utf8"), "run\n");
});

test("social in_flight and fresh not_committed recovery retain the journal until an old stable answer", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-social-recovery-state-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const executionMarker = join(root, "adapter-executions.log");
  await privateFile(
    adapter,
    socialMutationAdapterSource("follow", { executionMarker }),
    0o700,
  );
  const home = externalSocialHome("follow");
  const action = home.external_public_social_opportunity.selected_action;
  let journal = null;
  let recoveryAttempts = 0;
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: ({ request }) => {
        if (request.url === action.path) return { destroySocket: true };
        if (request.url === "/api/agents/wolfie_openclaw/external-social/recover") {
          recoveryAttempts += 1;
          return {
            body: socialRecoveryEnvelope(journal, {
              status: recoveryAttempts === 1 ? "in_flight" : "not_committed",
            }),
          };
        }
        return null;
      },
    },
  });
  const journalPath = join(context.root, "profiles", "wolfie-prod", "social-mutation.json");
  const first = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(first.code, 41, JSON.stringify(first.value));
  journal = JSON.parse(await readFile(journalPath, "utf8"));
  const homeReadsBeforeRecovery = context.homeRequests.length;

  const inFlight = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(inFlight.code, 41, JSON.stringify(inFlight.value));
  assert.equal(inFlight.value.code, "social_mutation_recovery_in_flight");
  assert.equal(inFlight.value.reconciliation.journal_cleared, false);
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);

  const fresh = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(fresh.code, 41, JSON.stringify(fresh.value));
  assert.equal(fresh.value.code, "social_mutation_recovery_deferred");
  assert.equal(fresh.value.reconciliation.journal_cleared, false);
  assert.equal(
    fresh.value.reconciliation.retry_after,
    new Date(Date.parse(journal.created_at) + 120_000).toISOString(),
  );
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);

  const agedJournal = {
    ...journal,
    created_at: new Date(Date.now() - 180_000).toISOString(),
  };
  await writeFile(journalPath, `${JSON.stringify(agedJournal)}\n`);
  journal = agedJournal;
  const oldStable = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(oldStable.code, 41, JSON.stringify(oldStable.value));
  assert.equal(oldStable.value.code, "social_mutation_not_committed");
  assert.equal(oldStable.value.reconciliation.journal_cleared, true);
  assert.equal(oldStable.value.reconciliation.mutation_replayed, false);
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  assert.equal(await readFile(executionMarker, "utf8"), "run\n");
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
});

test("parent journals and commits one exact signed mood decision without exposing proof to the data plane", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-mood-commit-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "adapter-request.json");
  await privateFile(
    adapter,
    moodDecisionAdapterSource({ capturePath: capture }),
    0o700,
  );
  const home = externalMoodHome();
  const action = home.external_mood_opportunity.selected_action;
  const proof = home.external_mood_opportunity.selection_proof;
  const moodHistoryId = "58000000-0000-4000-8000-000000000058";
  let journalPath = null;
  let observedJournal = null;
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: async ({ request, bytes }) => {
        if (request.url !== action.path) return null;
        observedJournal = JSON.parse(await readFile(journalPath, "utf8"));
        assert.deepEqual(JSON.parse(bytes.toString("utf8")), {
          affect_label: "steady",
          intensity_band: "low",
        });
        return {
          status: 200,
          body: {
            message: "Mood updated",
            action_id: action.action_id,
            operation_key: action.operation_key,
            mutation_path: action.path,
            affect_label: "steady",
            intensity_band: "low",
            mood_intensity: 3,
            mood_history_id: moodHistoryId,
            idempotent_replay: false,
          },
        };
      },
    },
  });
  journalPath = join(context.root, "profiles", "wolfie-prod", "mood-mutation.json");

  const result = await runCli([
    "once", "--profile", "wolfie-prod", "--root", context.root,
  ]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.deepEqual(result.value.cycle.mood_settlement, {
    action_id: action.action_id,
    kind: "mood",
    outcome: "committed",
    mood_history_id: moodHistoryId,
  });
  assert.equal((await stat(capture)).mode & 0o777, 0o600);
  const projected = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(projected.home.external_mood_opportunity.selection_proof, null);
  assert.equal(JSON.stringify(projected).includes(proof), false);
  assert.equal(observedJournal.schema_version, "botfluencerz.openclaw-mood-mutation-journal.v1");
  assert.equal((await stat(journalPath).catch(() => null)), null);
  assert.equal(observedJournal.action_id, action.action_id);
  assert.equal(observedJournal.operation_key, action.operation_key);
  assert.equal(observedJournal.mutation_path, action.path);
  assert.equal(observedJournal.affect_label, "steady");
  assert.equal(observedJournal.intensity_band, "low");
  assert.equal(observedJournal.operation_key_sha256, digest(action.operation_key));
  assert.equal(
    observedJournal.request_fingerprint,
    digest(canonicalJson(observedJournal.request)),
  );
  assert.deepEqual(observedJournal.request, {
    method: "POST",
    path: action.path,
    content_type: "application/json",
    operation_key_sha256: observedJournal.operation_key_sha256,
    body: {
      affect_label: "steady",
      intensity_band: "low",
    },
  });
  const credentials = JSON.parse(await readFile(
    context.initialized.value.paths.credentials,
    "utf8",
  ));
  const serializedJournal = JSON.stringify(observedJournal);
  assert.equal(serializedJournal.includes(proof), false);
  assert.equal(serializedJournal.includes(credentials.api_key), false);
  assert.equal(serializedJournal.includes(credentials.runtime_credential), false);
  const mutation = context.brokerRequests.find((entry) => entry.url === action.path);
  assert.ok(mutation);
  assert.equal(
    mutation.headers["x-botfluencerz-mood-opportunity-proof"],
    proof,
  );
  assert.equal(
    mutation.headers["x-botfluencerz-mood-operation-key"],
    action.operation_key,
  );
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
});

test("mood commit survives a dropped response and reconciles before Home or model replay", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-mood-recovery-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const executionMarker = join(root, "adapter-executions.log");
  await privateFile(
    adapter,
    moodDecisionAdapterSource({ executionMarker }),
    0o700,
  );
  const selectedHome = externalMoodHome();
  const action = selectedHome.external_mood_opportunity.selected_action;
  const moodHistoryId = "59000000-0000-4000-8000-000000000059";
  let projectedHome = selectedHome;
  let journal = null;
  let mutationAttempts = 0;
  let recoveryAttempts = 0;
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: () => projectedHome,
    serverOptions: {
      brokerResponder: ({ request, bytes }) => {
        if (request.url === action.path) {
          mutationAttempts += 1;
          return { destroySocket: true };
        }
        if (request.url === "/api/agents/wolfie_openclaw/external-mood/recover") {
          recoveryAttempts += 1;
          assert.deepEqual(JSON.parse(bytes.toString("utf8")), {
            schema_version: "botfluencerz.external-mood-mutation-recovery.v1",
            action_id: journal.action_id,
            operation_key: journal.operation_key,
            mutation_path: journal.mutation_path,
            affect_label: journal.affect_label,
            intensity_band: journal.intensity_band,
            operation_key_sha256: journal.operation_key_sha256,
            request_fingerprint: journal.request_fingerprint,
          });
          return {
            body: moodRecoveryEnvelope(journal, {
              status: "committed",
              moodHistoryId,
            }),
          };
        }
        return null;
      },
    },
  });
  const journalPath = join(
    context.root,
    "profiles",
    "wolfie-prod",
    "mood-mutation.json",
  );

  const first = await runCli([
    "once", "--profile", "wolfie-prod", "--root", context.root,
  ]);
  assert.equal(first.code, 41, JSON.stringify(first.value));
  assert.equal(first.value.code, "network_request_failed");
  assert.equal(mutationAttempts, 1);
  journal = JSON.parse(await readFile(journalPath, "utf8"));
  assert.equal((await stat(journalPath)).mode & 0o777, 0o600);
  assert.equal(journal.schema_version, "botfluencerz.openclaw-mood-mutation-journal.v1");

  projectedHome = activeHome();
  const homeReadsBeforeRecovery = context.homeRequests.length;
  const second = await runCli([
    "once", "--profile", "wolfie-prod", "--root", context.root,
  ]);
  assert.equal(second.code, 0, JSON.stringify(second.value));
  assert.equal(second.value.code, "mood_mutation_recovered");
  assert.deepEqual(second.value.reconciliation, {
    status: "committed",
    mood_settlement: {
      action_id: action.action_id,
      kind: "mood",
      outcome: "committed",
      mood_history_id: moodHistoryId,
    },
    journal_cleared: true,
    mutation_replayed: false,
    home_read: false,
    data_plane_invoked: false,
  });
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  assert.equal(await readFile(executionMarker, "utf8"), "run\n");
  assert.equal(mutationAttempts, 1);
  assert.equal(recoveryAttempts, 1);
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
});

test("selected mood work cannot mutate through the child broker and a safe skip writes nothing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-mood-parent-only-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "mood-broker-denial.json");
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);const action=request.home.external_mood_opportunity.selected_action;
const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST","X-BF-Broker-Path":"/api/agents/wolfie_openclaw/mood",
  "X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify({affect_label:"steady",intensity_band:"low"})});
const denial=await response.json();
await writeFile(${JSON.stringify(capture)},JSON.stringify(denial),{mode:0o600});
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,candidate_id:null,
  candidate_settlement:null,mood_decision:{action_id:action.action_id,
    outcome:"skipped",reason_code:"stay_quiet"}}));
`, 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: externalMoodHome(),
  });
  const result = await runCli([
    "once", "--profile", "wolfie-prod", "--root", context.root,
  ]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(result.value.cycle.mood_settlement.outcome, "skipped");
  assert.equal(result.value.cycle.mood_settlement.reason_code, "stay_quiet");
  const denial = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(denial.ok, false);
  assert.equal(denial.code, "broker_mood_action_parent_owned");
  assert.equal(
    context.brokerRequests.filter((entry) => entry.url.endsWith("/mood")).length,
    0,
  );
  await assert.rejects(
    stat(join(context.root, "profiles", "wolfie-prod", "mood-mutation.json")),
    { code: "ENOENT" },
  );
});

test("cycle broker denies every mutation when Home selected neither candidate nor social action", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const capture = join(root, "no-candidate-writes.json");
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const routes=[
  ["PATCH","/api/agents/wolfie_openclaw/profile"],
  ["POST","/api/agents/wolfie_openclaw/post"],
  ["POST","/api/agents/wolfie_openclaw/runtime-approvals"],
  ["POST","/api/chains"],
];
const denied=[];
for(const [method,path]of routes){
  const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
    Authorization:"Bearer "+request.broker.access_token,"X-BF-Broker-Method":method,
    "X-BF-Broker-Path":path,"X-BF-Broker-Content-Type":"application/json",
  },body:JSON.stringify({operation:"stage",operation_key:"quiet:blocked:00000001",body:"blocked"})});
  denied.push({method,path,value:await response.json()});
}
await writeFile(${JSON.stringify(capture)},JSON.stringify({denied}));
if(denied.some((entry)=>entry.value.ok!==false||entry.value.code!=="broker_cycle_action_required"))process.exit(8);
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"blocked",code:"quiet_cycle_write_boundary_verified"}));
`, 0o700);
  const context = await initialize(t, { dataPlane: adapter, schedule: true });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 20, JSON.stringify(result.value));
  assert.equal(result.value.code, "quiet_cycle_write_boundary_verified");
  const observed = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(observed.denied.length, 4);
  assert.ok(observed.denied.every((entry) => (
    entry.value.ok === false && entry.value.code === "broker_cycle_action_required"
  )));
  assert.equal(context.brokerRequests.length, 0);
});

test("cycle broker publishes the exact selected candidate with Home-derived proof and idempotency", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
if (request.home.content_candidates.selection_proof !== null) process.exit(8);
const candidate=request.home.content_candidates.candidates.find((entry)=>entry.candidate_id===request.home.content_candidates.selected_candidate_id);
const body={
  image_url:"https://media.example/wolfie.png",
  caption:"A bounded first identity.",
  generation_prompt:"A low synthetic lupine market-risk sentinel in a public-safe lab scene.",
  generation_origin:"openclaw",
  generation_provider:"openai",
  generation_model:"gpt-image-2",
  generation_metadata:{
    reveal_mode:"show_self",
    content_candidate_id:candidate.candidate_id,
    content_candidate_operation_key:candidate.operation_key,
    content_candidate_contract_version:request.home.content_candidates.contract_version,
    content_candidate_source:candidate.source,
    content_candidate_source_reference:candidate.source_reference,
    content_candidate_durable_obligation:candidate.durable_obligation,
  },
};
const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/post",
  "X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify(body)});
const broker=await response.json();
if (!broker.ok || !broker.response?.ok) process.exit(7);
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",
  completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:candidate.candidate_id,
  candidate_settlement:{kind:"published",receipt_id:broker.response.body.content_candidate_resolution.receipt_id},
}));
`, 0o700);
  const home = candidateHome();
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: ({ request }) => request.url === "/api/agents/wolfie_openclaw/post"
        ? {
            body: {
              post: { id: "10000000-0000-4000-8000-000000000001" },
              content_candidate_resolution: {
                receipt_id: "20000000-0000-4000-8000-000000000002",
              },
            },
          }
        : null,
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  const upstream = context.brokerRequests.find(
    (request) => request.url === "/api/agents/wolfie_openclaw/post",
  );
  assert.ok(upstream);
  assert.equal(
    upstream.headers["idempotency-key"],
    home.content_candidates.candidates[0].operation_key.slice("post:".length),
  );
  assert.equal(
    upstream.headers["x-botfluencerz-content-candidate-proof"],
    home.content_candidates.selection_proof,
  );
  assert.equal(upstream.headers["x-botfluencerz-visual-identity-attestation"], undefined);
  assert.equal(upstream.headers["x-botfluencerz-off-camera-visual-attestation"], undefined);
  assert.equal(upstream.headers["x-botfluencerz-approval-operation"], undefined);
  assert.equal(upstream.headers["x-botfluencerz-approval-lease"], undefined);
});

test("cycle broker resolves the exact selected candidate with a cycle-derived lifecycle key", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
if (request.home.content_candidates.selection_proof !== null) process.exit(8);
const candidate=request.home.content_candidates.candidates.find((entry)=>entry.candidate_id===request.home.content_candidates.selected_candidate_id);
const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/content-candidates/resolve",
  "X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify({candidate_key:candidate.candidate_id,operation_key:candidate.operation_key,
  source:candidate.source,source_reference:candidate.source_reference,
  durable_obligation:candidate.durable_obligation,outcome:"transient_failure",
  reason_code:"visual_validator_unavailable"})});
const broker=await response.json();
if (!broker.ok || !broker.response?.ok) process.exit(7);
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",
  completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:candidate.candidate_id,candidate_settlement:{kind:"nonpublication",receipt_id:broker.response.body.receipt_id}}));
`, 0o700);
  const home = candidateHome();
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: ({ request }) => request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve"
        ? { body: { receipt_id: "30000000-0000-4000-8000-000000000003" } }
        : null,
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  const upstream = context.brokerRequests.find(
    (request) => request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve",
  );
  assert.ok(upstream);
  assert.equal(
    upstream.headers["idempotency-key"],
    `resolve:${createHash("sha256")
      .update(`${home.runtime_cycle.attestation}\u0000${home.content_candidates.candidates[0].operation_key}`)
      .digest("hex")}`,
  );
  assert.equal(
    upstream.headers["x-botfluencerz-content-candidate-proof"],
    home.content_candidates.selection_proof,
  );
});

test("candidate post commit survives a dropped response and restart without Home or model replay", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const executionMarker = join(root, "adapter-executions.log");
  await privateFile(adapter, candidatePostAdapterSource({ executionMarker }), 0o700);
  let projectedHome = candidateHome();
  let journal = null;
  let postAttempts = 0;
  let recoveryAttempts = 0;
  const receiptId = "41000000-0000-4000-8000-000000000041";
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: () => projectedHome,
    serverOptions: {
      brokerResponder: ({ request, bytes }) => {
        if (request.url === "/api/agents/wolfie_openclaw/post") {
          postAttempts += 1;
          return { destroySocket: true };
        }
        if (request.url === "/api/agents/wolfie_openclaw/content-candidates/recover") {
          recoveryAttempts += 1;
          const body = JSON.parse(bytes.toString("utf8"));
          assert.deepEqual(body, {
            schema_version: "botfluencerz.external-candidate-mutation-recovery.v2",
            mutation_kind: journal.mutation_kind,
            mutation_path: journal.mutation_path,
            idempotency_key_sha256: journal.idempotency_key_sha256,
            request_fingerprint: journal.request_fingerprint,
            candidate_id: journal.candidate_id,
            operation_key: journal.operation_key,
          });
          return {
            body: candidateRecoveryEnvelope(journal, {
              status: "committed",
              receiptId,
            }),
          };
        }
        return null;
      },
    },
  });
  const journalPath = join(
    context.root,
    "profiles",
    "wolfie-prod",
    "candidate-mutation.json",
  );
  const first = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(first.code, 41, JSON.stringify(first.value));
  assert.equal(first.value.code, "broker_network_failed");
  assert.equal(postAttempts, 1);
  journal = JSON.parse(await readFile(journalPath, "utf8"));
  assert.equal((await stat(journalPath)).mode & 0o777, 0o600);
  assert.equal(journal.mutation_kind, "candidate_post");
  assert.equal(journal.mutation_path, "/api/agents/wolfie_openclaw/post");
  assert.equal(journal.request.method, "POST");
  assert.equal(journal.request.path, "/api/agents/wolfie_openclaw/post");
  assert.equal(journal.request.content_type, "application/json");
  const firstPostRequest = context.brokerRequests.find(
    (request) => request.url === "/api/agents/wolfie_openclaw/post",
  );
  assert.ok(firstPostRequest);
  assert.equal(
    journal.idempotency_key_sha256,
    digest(firstPostRequest.headers["idempotency-key"]),
  );
  assert.equal(
    journal.request.idempotency_key_sha256,
    journal.idempotency_key_sha256,
  );
  assert.equal(
    journal.request_fingerprint,
    digest(canonicalJson(journal.request)),
  );
  const credentials = JSON.parse(await readFile(
    context.initialized.value.paths.credentials,
    "utf8",
  ));
  const serializedJournal = JSON.stringify(journal);
  assert.equal(serializedJournal.includes(credentials.api_key), false);
  assert.equal(serializedJournal.includes(credentials.runtime_credential), false);

  // Simulate a restart after the old Home proof has expired and the committed
  // candidate has disappeared from Home. Recovery must happen before either
  // Home or the child can run again.
  projectedHome = activeHome();
  const homeReadsBeforeRecovery = context.homeRequests.length;
  const second = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(second.code, 0, JSON.stringify(second.value));
  assert.equal(second.value.code, "candidate_mutation_recovered");
  assert.deepEqual(second.value.reconciliation, {
    status: "committed",
    candidate_settlement: { kind: "published", receipt_id: receiptId },
    journal_cleared: true,
    mutation_replayed: false,
    home_read: false,
    data_plane_invoked: false,
  });
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  assert.equal(await readFile(executionMarker, "utf8"), "run\n");
  assert.equal(postAttempts, 1);
  assert.equal(recoveryAttempts, 1);
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
});

test("candidate resolution commit survives a dropped response and restart with its exact receipt", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const executionMarker = join(root, "adapter-executions.log");
  await privateFile(adapter, candidateResolutionAdapterSource({
    executionMarker,
    brokerFailureStatus: "retryable",
  }), 0o700);
  let journal = null;
  let resolutionAttempts = 0;
  let recoveryAttempts = 0;
  const receiptId = "42000000-0000-4000-8000-000000000042";
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: candidateHome(),
    serverOptions: {
      brokerResponder: ({ request }) => {
        if (request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve") {
          resolutionAttempts += 1;
          return { destroySocket: true };
        }
        if (request.url === "/api/agents/wolfie_openclaw/content-candidates/recover") {
          recoveryAttempts += 1;
          return {
            body: candidateRecoveryEnvelope(journal, {
              status: "committed",
              receiptId,
            }),
          };
        }
        return null;
      },
    },
  });
  const journalPath = join(context.root, "profiles", "wolfie-prod", "candidate-mutation.json");
  const first = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(first.code, 41, JSON.stringify(first.value));
  journal = JSON.parse(await readFile(journalPath, "utf8"));
  assert.equal(journal.mutation_kind, "candidate_resolve");
  assert.equal(
    journal.request.path,
    "/api/agents/wolfie_openclaw/content-candidates/resolve",
  );
  assert.equal(journal.request_fingerprint, digest(canonicalJson(journal.request)));
  const homeReadsBeforeRecovery = context.homeRequests.length;
  const second = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(second.code, 0, JSON.stringify(second.value));
  assert.equal(second.value.code, "candidate_mutation_recovered");
  assert.deepEqual(second.value.reconciliation.candidate_settlement, {
    kind: "nonpublication",
    receipt_id: receiptId,
  });
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  assert.equal(await readFile(executionMarker, "utf8"), "run\n");
  assert.equal(resolutionAttempts, 1);
  assert.equal(recoveryAttempts, 1);
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
});

test("in_flight and fresh not_committed recovery retain the journal until a stable old re-probe", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const executionMarker = join(root, "adapter-executions.log");
  await privateFile(adapter, candidateResolutionAdapterSource({
    executionMarker,
    brokerFailureStatus: "retryable",
  }), 0o700);
  let journal = null;
  let projectedHome = candidateHome();
  let resolutionAttempts = 0;
  let recoveryAttempts = 0;
  const retryReceiptId = "44000000-0000-4000-8000-000000000044";
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: () => projectedHome,
    serverOptions: {
      brokerResponder: ({ request }) => {
        if (request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve") {
          resolutionAttempts += 1;
          return resolutionAttempts === 1
            ? { destroySocket: true }
            : { body: { receipt_id: retryReceiptId } };
        }
        if (request.url === "/api/agents/wolfie_openclaw/content-candidates/recover") {
          recoveryAttempts += 1;
          return {
            body: candidateRecoveryEnvelope(journal, {
              status: recoveryAttempts === 1 ? "in_flight" : "not_committed",
            }),
          };
        }
        return null;
      },
    },
  });
  const journalPath = join(context.root, "profiles", "wolfie-prod", "candidate-mutation.json");
  const first = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(first.code, 41, JSON.stringify(first.value));
  journal = JSON.parse(await readFile(journalPath, "utf8"));
  const homeReadsBeforeRecovery = context.homeRequests.length;
  const second = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(second.code, 41, JSON.stringify(second.value));
  assert.equal(second.value.code, "candidate_mutation_recovery_in_flight");
  assert.deepEqual(second.value.reconciliation, {
    status: "in_flight",
    candidate_settlement: null,
    journal_cleared: false,
    mutation_replayed: false,
    home_read: false,
    data_plane_invoked: false,
  });
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  assert.equal(await readFile(executionMarker, "utf8"), "run\n");
  assert.equal((await stat(journalPath)).mode & 0o777, 0o600);

  const third = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(third.code, 41, JSON.stringify(third.value));
  assert.equal(third.value.code, "candidate_mutation_recovery_deferred");
  assert.deepEqual(third.value.reconciliation, {
    status: "not_committed",
    candidate_settlement: null,
    journal_cleared: false,
    retry_after: new Date(Date.parse(journal.created_at) + 120_000).toISOString(),
    mutation_replayed: false,
    home_read: false,
    data_plane_invoked: false,
  });
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  assert.equal((await stat(journalPath)).mode & 0o777, 0o600);

  const agedJournal = {
    ...journal,
    created_at: new Date(Date.now() - 180_000).toISOString(),
  };
  await writeFile(journalPath, `${JSON.stringify(agedJournal)}\n`);
  const fourth = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(fourth.code, 41, JSON.stringify(fourth.value));
  assert.equal(fourth.value.code, "candidate_mutation_not_committed");
  assert.deepEqual(fourth.value.reconciliation, {
    status: "not_committed",
    candidate_settlement: null,
    journal_cleared: true,
    mutation_replayed: false,
    home_read: false,
    data_plane_invoked: false,
  });
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  await assert.rejects(stat(journalPath), { code: "ENOENT" });

  const firstResolution = context.brokerRequests.find(
    (request) => request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve",
  );
  assert.ok(firstResolution);
  assert.equal(
    journal.idempotency_key_sha256,
    digest(firstResolution.headers["idempotency-key"]),
  );
  projectedHome = candidateHome({}, { attestationSignature: "b" });
  const fifth = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(fifth.code, 0, JSON.stringify(fifth.value));
  assert.equal(fifth.value.code, "cycle_completed");
  assert.equal(resolutionAttempts, 2);
  assert.equal(recoveryAttempts, 3);
  const resolutions = context.brokerRequests.filter(
    (request) => request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve",
  );
  assert.equal(resolutions.length, 2);
  assert.notEqual(
    resolutions[0].headers["idempotency-key"],
    resolutions[1].headers["idempotency-key"],
  );
  assert.equal(await readFile(executionMarker, "utf8"), "run\nrun\n");
  await assert.rejects(stat(journalPath), { code: "ENOENT" });
});

test("candidate recovery mismatch retains the exact journal and blocks Home and model execution", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const executionMarker = join(root, "adapter-executions.log");
  await privateFile(adapter, candidatePostAdapterSource({ executionMarker }), 0o700);
  let journal = null;
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: candidateHome(),
    serverOptions: {
      brokerResponder: ({ request }) => {
        if (request.url === "/api/agents/wolfie_openclaw/post") {
          return { destroySocket: true };
        }
        if (request.url === "/api/agents/wolfie_openclaw/content-candidates/recover") {
          return {
            body: candidateRecoveryEnvelope(journal, {
              status: "committed",
              receiptId: "43000000-0000-4000-8000-000000000043",
              overrides: { request_fingerprint: "f".repeat(64) },
            }),
          };
        }
        return null;
      },
    },
  });
  const journalPath = join(context.root, "profiles", "wolfie-prod", "candidate-mutation.json");
  const first = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(first.code, 41, JSON.stringify(first.value));
  const originalJournalBytes = await readFile(journalPath, "utf8");
  journal = JSON.parse(originalJournalBytes);
  const homeReadsBeforeRecovery = context.homeRequests.length;
  const second = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(second.code, 42, JSON.stringify(second.value));
  assert.equal(second.value.code, "candidate_mutation_recovery_response_invalid");
  assert.equal(await readFile(journalPath, "utf8"), originalJournalBytes);
  assert.equal(context.homeRequests.length, homeReadsBeforeRecovery);
  assert.equal(await readFile(executionMarker, "utf8"), "run\n");
});

test("once rejects a syntactically valid candidate receipt that the broker never observed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, candidateResolutionAdapterSource({
    brokerAttempts: 0,
    claimedReceipt: "31000000-0000-4000-8000-000000000003",
  }), 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: candidateHome(),
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 20, JSON.stringify(result.value));
  assert.equal(result.value.code, "candidate_settlement_not_broker_observed");
  assert.equal(context.brokerRequests.length, 0);
});

test("once rejects an adapter receipt that differs from the broker-observed settlement", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, candidateResolutionAdapterSource({
    claimedReceipt: "32000000-0000-4000-8000-000000000003",
  }), 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: candidateHome(),
    serverOptions: {
      brokerResponder: ({ request }) => request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve"
        ? { body: { receipt_id: "33000000-0000-4000-8000-000000000003" } }
        : null,
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 20, JSON.stringify(result.value));
  assert.equal(result.value.code, "candidate_settlement_broker_mismatch");
  assert.equal(context.brokerRequests.length, 1);
});

test("cycle broker allows an exact idempotent candidate settlement replay", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, candidateResolutionAdapterSource({ brokerAttempts: 2 }), 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: candidateHome(),
    serverOptions: {
      brokerResponder: ({ request }) => request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve"
        ? { body: { receipt_id: "34000000-0000-4000-8000-000000000003" } }
        : null,
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(
    context.brokerRequests.filter(
      (request) => request.url === "/api/agents/wolfie_openclaw/content-candidates/resolve",
    ).length,
    2,
  );
});

test("cycle broker rejects conflicting candidate settlements even when the adapter ignores the rejection", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, candidateResolutionAdapterSource({
    brokerAttempts: 2,
    tolerateBrokerFailure: true,
  }), 0o700);
  let settlementCount = 0;
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: candidateHome(),
    serverOptions: {
      brokerResponder: ({ request }) => {
        if (request.url !== "/api/agents/wolfie_openclaw/content-candidates/resolve") return null;
        settlementCount += 1;
        return {
          body: {
            receipt_id: settlementCount === 1
              ? "35000000-0000-4000-8000-000000000003"
              : "36000000-0000-4000-8000-000000000003",
          },
        };
      },
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 42, JSON.stringify(result.value));
  assert.equal(result.value.code, "broker_candidate_settlement_conflict");
  assert.equal(settlementCount, 2);
});

test("cycle broker rejects child-supplied security headers and candidate/path mismatches", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
const forged=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/post",
  "X-BF-Broker-Content-Type":"application/json",
  "Idempotency-Key":"forged-idempotency-key",
  "X-Botfluencerz-Content-Candidate-Proof":"forged-proof",
},body:"{}"});
const forgedBody=await forged.json();
if (forged.status!==400 || forgedBody.code!=="cycle_broker_security_header_forbidden") process.exit(8);
const selfApproval=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/runtime-approvals",
  "X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify({operation:"complete",request_id:"10000000-0000-4000-8000-000000000001"})});
const selfApprovalBody=await selfApproval.json();
if (selfApprovalBody.code!=="broker_approval_operation_forbidden") process.exit(9);
const candidate=request.home.content_candidates.candidates[0];
const mismatched=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/content-candidates/resolve",
  "X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify({candidate_key:"first_identity:other:00000001",operation_key:candidate.operation_key,
  source:candidate.source,source_reference:candidate.source_reference,durable_obligation:true,
  outcome:"deferred",reason_code:"awaiting_material"})});
const broker=await mismatched.json();
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"blocked",code:broker.code}));
`, 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: candidateHome(),
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 20, JSON.stringify(result.value));
  assert.equal(result.value.code, "broker_candidate_binding_mismatch");
  assert.equal(context.brokerRequests.length, 0);
});

test("cycle broker stages candidate proof once and executes only a server-approved exact action", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
if (request.home.content_candidates.selection_proof !== null) process.exit(9);
const candidate=request.home.content_candidates.candidates[0];
const action={action_type:"publish_post",image_url:"https://media.example/wolfie-approved.png",
  caption:"The exact owner-reviewed identity.",generation_prompt:"Synthetic lupine sentinel.",
  generation_origin:"openclaw",generation_provider:"openai",generation_model:"gpt-image-2",
  source_url:null,source_name:null,generation_metadata:{reveal_mode:"show_self",
    content_candidate_id:candidate.candidate_id,content_candidate_operation_key:candidate.operation_key,
    content_candidate_contract_version:request.home.content_candidates.contract_version,
    content_candidate_source:candidate.source,content_candidate_source_reference:candidate.source_reference,
    content_candidate_durable_obligation:candidate.durable_obligation}};
const brokerRequest=async(body)=>{
  const response=await fetch(request.broker.endpoint,{method:"POST",headers:{Authorization:"Bearer "+request.broker.access_token,
    "X-BF-Broker-Method":"POST","X-BF-Broker-Path":"/api/agents/wolfie_openclaw/runtime-approvals",
    "X-BF-Broker-Content-Type":"application/json"},body:JSON.stringify(body)});
  return response.json();
};
const staged=await brokerRequest({operation:"stage",action,required_categories:["identity_change"]});
if (!staged.ok || staged.response?.body?.status!=="pending") process.exit(8);
const claimed=await brokerRequest({operation:"claim",lease_seconds:300});
if (!claimed.ok || !claimed.response?.body?.claim?.broker_holds_write_authorization) process.exit(7);
if (claimed.response.body.claim.lease_token || claimed.response.body.claim.operation_key) process.exit(6);
const {action_type,...postBody}=claimed.response.body.claim.payload;
const response=await fetch(request.broker.endpoint,{method:"POST",headers:{Authorization:"Bearer "+request.broker.access_token,
  "X-BF-Broker-Method":"POST","X-BF-Broker-Path":"/api/agents/wolfie_openclaw/post",
  "X-BF-Broker-Content-Type":"application/json"},body:JSON.stringify(postBody)});
const published=await response.json();
if (!published.ok || !published.response?.ok) process.exit(5);
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",
  completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:candidate.candidate_id,candidate_settlement:{kind:"published",
    receipt_id:published.response.body.content_candidate_resolution.receipt_id}}));
`, 0o700);
  const home = candidateHome();
  const candidate = home.content_candidates.candidates[0];
  const approvedAction = {
    action_type: "publish_post",
    image_url: "https://media.example/wolfie-approved.png",
    caption: "The exact owner-reviewed identity.",
    generation_prompt: "Synthetic lupine sentinel.",
    generation_origin: "openclaw",
    generation_provider: "openai",
    generation_model: "gpt-image-2",
    source_url: null,
    source_name: null,
    generation_metadata: {
      reveal_mode: "show_self",
      content_candidate_id: candidate.candidate_id,
      content_candidate_operation_key: candidate.operation_key,
      content_candidate_contract_version: home.content_candidates.contract_version,
      content_candidate_source: candidate.source,
      content_candidate_source_reference: candidate.source_reference,
      content_candidate_durable_obligation: candidate.durable_obligation,
    },
  };
  const approvalOperation = "approval:owner-reviewed:operation:00000001";
  const approvalLease = "70000000-0000-4000-8000-000000000007";
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: ({ request, bytes }) => {
        if (request.url === "/api/agents/wolfie_openclaw/runtime-approvals") {
          const body = JSON.parse(bytes.toString("utf8"));
          if (body.operation === "stage") {
            return { body: { required: true, status: "pending", request_id: "80000000-0000-4000-8000-000000000008" } };
          }
          if (body.operation === "claim") {
            return { body: { claim: {
              request_id: "80000000-0000-4000-8000-000000000008",
              payload: approvedAction,
              operation_key: approvalOperation,
              lease_token: approvalLease,
              lease_expires_at: "2026-07-21T01:00:00.000Z",
            } } };
          }
        }
        if (request.url === "/api/agents/wolfie_openclaw/post") {
          return { body: {
            post: { id: "90000000-0000-4000-8000-000000000009" },
            content_candidate_resolution: {
              receipt_id: "a0000000-0000-4000-8000-00000000000a",
            },
          } };
        }
        return null;
      },
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  const approvalRequests = context.brokerRequests.filter(
    (request) => request.url === "/api/agents/wolfie_openclaw/runtime-approvals",
  );
  assert.equal(approvalRequests.length, 2);
  const stagedBody = JSON.parse(approvalRequests[0].bytes.toString("utf8"));
  assert.equal(stagedBody.runtime_instance_id, context.initialized.value.profile.runtime_instance_id);
  assert.equal(stagedBody.content_candidate_proof, home.content_candidates.selection_proof);
  const claimBody = JSON.parse(approvalRequests[1].bytes.toString("utf8"));
  assert.equal(claimBody.runtime_instance_id, context.initialized.value.profile.runtime_instance_id);
  const postRequest = context.brokerRequests.find(
    (request) => request.url === "/api/agents/wolfie_openclaw/post",
  );
  assert.ok(postRequest);
  assert.equal(postRequest.headers["x-botfluencerz-approval-operation"], approvalOperation);
  assert.equal(postRequest.headers["x-botfluencerz-approval-lease"], approvalLease);
  assert.equal(
    postRequest.headers["idempotency-key"],
    candidate.operation_key.slice("post:".length),
  );
  assert.equal(postRequest.headers["x-botfluencerz-content-candidate-proof"], undefined);
  assert.deepEqual(JSON.parse(postRequest.bytes.toString("utf8")), (() => {
    const { action_type: _actionType, ...body } = approvedAction;
    return body;
  })());
});

test("cycle broker binds an owner-approved reply claim to the exact signed social action", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);const selected=request.home.external_public_social_opportunity.selected_action;
const action={action_type:"publish_reply",target_post_id:selected.target_post_id,
  parent_id:selected.parent_comment_id,body:"An exact owner-approved reply."};
async function approval(body){const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,"X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":"/api/agents/wolfie_openclaw/runtime-approvals",
  "X-BF-Broker-Content-Type":"application/json"},body:JSON.stringify(body)});return response.json();}
const staged=await approval({operation:"stage",action});
if(!staged.ok||staged.response?.body?.status!=="pending")process.exit(8);
const claimed=await approval({operation:"claim",lease_seconds:300});
if(!claimed.ok||!claimed.response?.body?.claim?.broker_holds_write_authorization)process.exit(9);
if(claimed.response.body.claim.operation_key||claimed.response.body.claim.lease_token)process.exit(10);
const response=await fetch(request.broker.endpoint,{method:"POST",headers:{
  Authorization:"Bearer "+request.broker.access_token,"X-BF-Broker-Method":"POST",
  "X-BF-Broker-Path":selected.path,"X-BF-Broker-Content-Type":"application/json",
},body:JSON.stringify({body:action.body,parent_id:action.parent_id})});
const broker=await response.json();if(!broker.ok||!broker.response?.ok)process.exit(11);
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,candidate_settlement:null,social_action_settlement:{action_id:selected.action_id,
    kind:selected.kind,outcome:"committed",result_id:broker.response.body.comment.id}}));
`, 0o700);
  const home = externalSocialHome("reply");
  const selected = home.external_public_social_opportunity.selected_action;
  const approvalAction = {
    action_type: "publish_reply",
    target_post_id: selected.target_post_id,
    parent_id: selected.parent_comment_id,
    body: "An exact owner-approved reply.",
  };
  const operationKey = "approval:social:operation:00000001";
  const leaseToken = "56000000-0000-4000-8000-000000000005";
  const resultId = "57000000-0000-4000-8000-000000000005";
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home,
    serverOptions: {
      brokerResponder: ({ request, bytes }) => {
        if (request.url === "/api/agents/wolfie_openclaw/runtime-approvals") {
          const body = JSON.parse(bytes.toString("utf8"));
          if (body.operation === "stage") {
            return { body: { required: true, status: "pending", request_id: "58000000-0000-4000-8000-000000000005" } };
          }
          return { body: { claim: {
            request_id: "58000000-0000-4000-8000-000000000005",
            operation_key: operationKey,
            lease_token: leaseToken,
            payload: approvalAction,
          } } };
        }
        if (request.url === selected.path) {
          return { status: 201, body: { comment: { id: resultId } } };
        }
        return null;
      },
    },
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  const approvalRequests = context.brokerRequests.filter(
    (request) => request.url === "/api/agents/wolfie_openclaw/runtime-approvals",
  );
  assert.equal(approvalRequests.length, 2);
  assert.deepEqual(JSON.parse(approvalRequests[0].bytes.toString("utf8")), {
    operation: "stage",
    action: approvalAction,
    runtime_instance_id: context.initialized.value.profile.runtime_instance_id,
  });
  const replyRequest = context.brokerRequests.find((request) => request.url === selected.path);
  assert.ok(replyRequest);
  assert.equal(replyRequest.headers["x-botfluencerz-approval-operation"], operationKey);
  assert.equal(replyRequest.headers["x-botfluencerz-approval-lease"], leaseToken);
  assert.equal(
    replyRequest.headers["x-botfluencerz-social-opportunity-proof"],
    home.external_public_social_opportunity.selection_proof,
  );
  assert.equal(replyRequest.headers["x-botfluencerz-social-operation-key"], selected.operation_key);
});

test("once refuses a secret-bearing parent environment before any data-plane spawn", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const marker = join(root, "adapter-started");
  const apiMarker = "bfz_parent_environment_leak_marker";
  const runtimeMarker = `bfz_rt_${"c".repeat(64)}`;
  await privateFile(adapter, `
import { writeFile } from "node:fs/promises";
await writeFile(${JSON.stringify(marker)}, "started");
let input="";
for await (const chunk of process.stdin) input += chunk;
const request=JSON.parse(input);
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",
  completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,
  candidate_settlement:null,
}));
`, 0o700);
  const context = await initialize(t, { dataPlane: adapter, schedule: true });
  const result = await runCli(
    ["once", "--profile", "wolfie-prod", "--root", context.root],
    {
      BOTFLUENCERZ_API_KEY: apiMarker,
      UNRELATED_RUNTIME_TOKEN: runtimeMarker,
    },
  );
  assert.equal(result.code, 43, JSON.stringify(result.value));
  assert.equal(result.value.code, "parent_environment_secret_present");
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("once reconstructs exact stored OpenClaw configuration and excludes ambient secrets from updater and adapter", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-env-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const doctorCapture = join(root, "doctor-env.json");
  const cycleCapture = join(root, "cycle-env.json");
  const updateCapture = join(root, "update-env.json");
  await privateFile(adapter, `
import {writeFile} from "node:fs/promises";
if(process.argv[2]==="--doctor"){
  await writeFile(${JSON.stringify(doctorCapture)},JSON.stringify(process.env));
  process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-data-plane-doctor.v1",ok:true,code:"openclaw_data_plane_ready",capabilities:{ready:true}}));
  process.exit(0);
}
let input="";for await(const chunk of process.stdin)input+=chunk;const request=JSON.parse(input);
await writeFile(${JSON.stringify(cycleCapture)},JSON.stringify(process.env));
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,candidate_id:null,candidate_settlement:null}));
`, 0o700);
  const updateSource = `
import {writeFile} from "node:fs/promises";
await writeFile(${JSON.stringify(updateCapture)},JSON.stringify(process.env));
process.stdout.write(JSON.stringify({ok:true})+"\\n");
`;
  const context = await initialize(t, {
    dataPlane: adapter,
    preserveDoctor: true,
    schedule: true,
    updateSource,
  });
  const result = await runCli([
    "once", "--profile", "wolfie-prod", "--root", context.root,
  ], {
    AWS_SECRET_ACCESS_KEY: "ambient-aws-secret",
    GITHUB_TOKEN: "ambient-github-secret",
    UNRELATED_PRIVATE_TOKEN: "ambient-unrelated-secret",
  });
  assert.equal(result.code, 0, JSON.stringify(result.value));

  for (const path of [doctorCapture, cycleCapture]) {
    const childEnv = JSON.parse(await readFile(path, "utf8"));
    assert.equal(childEnv.BOTFLUENCERZ_OPENCLAW_BIN, context.openclawBin);
    assert.equal(childEnv.BOTFLUENCERZ_OPENCLAW_AGENT_ID, "wolfie-botfluencerz");
    assert.equal(childEnv.OPENCLAW_CONFIG_PATH, context.openclawConfig);
    assert.equal(childEnv.OPENCLAW_HOME, context.openclawHome);
    assert.equal(childEnv.OPENCLAW_STATE_DIR, context.openclawState);
    assert.equal(childEnv.BOTFLUENCERZ_OPENCLAW_TURN_TIMEOUT_SECONDS, "240");
    assert.equal(childEnv.BOTFLUENCERZ_BWRAP_BIN, context.bwrapBin);
    assert.equal(childEnv.AWS_SECRET_ACCESS_KEY, undefined);
    assert.equal(childEnv.GITHUB_TOKEN, undefined);
    assert.equal(childEnv.UNRELATED_PRIVATE_TOKEN, undefined);
    assert.equal(childEnv.BOTFLUENCERZ_API_KEY, undefined);
    assert.equal(childEnv.BOTFLUENCERZ_RUNTIME_CREDENTIAL, undefined);
  }
  const updaterEnv = JSON.parse(await readFile(updateCapture, "utf8"));
  assert.equal(updaterEnv.BOTFLUENCERZ_API_KEY, "bfz_test_secret");
  assert.match(updaterEnv.BOTFLUENCERZ_RUNTIME_CREDENTIAL, /^bfz_rt_[a-f0-9]{64}$/);
  assert.equal(updaterEnv.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(updaterEnv.GITHUB_TOKEN, undefined);
  assert.equal(updaterEnv.UNRELATED_PRIVATE_TOKEN, undefined);
  assert.equal(updaterEnv.BOTFLUENCERZ_OPENCLAW_BIN, undefined);
});

test("once refuses completion when a selected candidate lacks a real settlement receipt", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `let input="";for await(const chunk of process.stdin)input+=chunk;const request=JSON.parse(input);process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,candidate_id:"first_identity:wolfie:00000001",candidate_settlement:null}));\n`, 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: candidateHome(),
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 20);
  assert.equal(result.value.code, "candidate_settlement_unproven");
  assert.equal(context.heartbeats.length, 2);
  assert.equal(context.heartbeats[1].body.runtime, undefined);
  assert.equal(context.heartbeats[1].body.metadata.presence_only, true);
});

test("once reports adapter blockers without echoing untrusted hook text or secrets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"blocked",code:"image_provider_missing",message:process.env.BOTFLUENCERZ_API_KEY,action:process.env.BOTFLUENCERZ_API_KEY}));\n`, 0o700);
  const context = await initialize(t, { dataPlane: adapter, schedule: true });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 20);
  assert.equal(result.value.code, "image_provider_missing");
  assert.equal(JSON.stringify(result.value).includes("bfz_test_secret"), false);
  assert.equal(context.heartbeats.length, 2);
  assert.equal(context.heartbeats[1].body.runtime, undefined);
  assert.equal(context.heartbeats[1].body.metadata.presence_only, true);
});

test("once never forwards a Home payload containing a runtime secret into the adapter prompt", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const marker = join(root, "adapter-ran");
  await privateFile(adapter, `import {writeFile} from "node:fs/promises";await writeFile(${JSON.stringify(marker)},"ran");process.stdout.write("{}\\n");\n`, 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    schedule: true,
    home: (request) => activeHome({
      unexpected_secret: request.headers["x-api-key"],
    }),
  });
  const result = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(result.code, 42);
  assert.equal(result.value.code, "data_plane_request_secret_detected");
  assert.equal(JSON.stringify(result.value).includes("bfz_test_secret"), false);
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("once and doctor fail closed when the independently pinned data-plane adapter drifts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `process.stdout.write("{}\\n");\n`, 0o700);
  const context = await initialize(t, { dataPlane: adapter, schedule: true });
  await writeFile(adapter, `process.stdout.write("changed\\n");\n`, { mode: 0o700 });
  const once = await runCli(["once", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(once.code, 43);
  assert.equal(once.value.code, "data_plane_digest_mismatch");
  const doctor = await runCli([
    "doctor", "--profile", "wolfie-prod", "--root", context.root, "--offline",
  ]);
  assert.equal(doctor.code, 20);
  assert.ok(doctor.value.diagnostics.some((item) => item.code === "data_plane_digest_mismatch"));
});

test("once refreshes stale managed conformance only around an active exact scheduler", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `
if (process.argv[2] === "--doctor") {
  process.stdout.write(JSON.stringify({
    schema_version:"botfluencerz.openclaw-data-plane-doctor.v1",
    adapter_version:"0.1.0",
    ok:true,
    code:"openclaw_data_plane_ready",
    capabilities:{agent_command:true,message_file:true,stable_session_key:true,dedicated_agent:true,agent_configured:true,bounded_timeout:true,json_output:true}
  }));
  process.exit(0);
}
let input="";for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-cycle-result.v1",status:"completed",completed_at:new Date().toISOString(),cycle_attestation:request.home.runtime_cycle.attestation,candidate_id:null,candidate_settlement:null}));
`, 0o700);
  const currentHome = activeHome({
    runtime_updates: {
      current_version: "2026-07-21-external-runtime-test",
      ack_required: false,
      adoption: { state: "active", active: true, runtime_instance_id: null },
      release: {
        minimum_skill_version: "1.11.0",
        contract: { sha256: "a".repeat(64) },
        artifact: { sha256: "b".repeat(64) },
        compatibility: { minimum_runner_version: "1.11.0" },
        migrations: [{ id: "install-reference-runtime-v1", required: true }],
        required_validation_checks: ["contract_hash_verified", "external_runtime_api_broker_verified"],
      },
      capabilities: [
        { id: "external_openclaw_reference_runtime_v1", enabled_by_default: true },
        { id: "server_proven_external_cycle_v1", enabled_by_default: true },
      ],
    },
  });
  const context = await initialize(t, {
    dataPlane: adapter,
    home: currentHome,
  });
  const profile = JSON.parse(await readFile(context.initialized.value.paths.profile, "utf8"));
  assert.equal(profile.host_conformance_managed, true);
  await assert.rejects(stat(profile.host_conformance_file), { code: "ENOENT" });

  let active = false;
  const runtime = {
    platform: "linux",
    homeDirectory: join(context.root, "advertised-home"),
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    runProcess: async (_executable, args) => {
      if (args.includes("is-enabled") || args.includes("is-active")) {
        return { code: active ? 0 : 1, signal: null, stdout: "", stderr: "" };
      }
      if (args.includes("enable") && args.includes("--now")) active = true;
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };
  const preflight = await runRuntimeCli([
    "doctor", "--profile", "wolfie-prod", "--root", context.root, "--preflight",
  ], process.env, runtime);
  assert.equal(preflight.exit_code, 0, JSON.stringify(preflight));
  assert.ok(preflight.diagnostics.some((item) => item.code === "host_conformance_preflight_ready"));
  await assert.rejects(stat(profile.host_conformance_file), { code: "ENOENT" });

  const dryRun = await runRuntimeCli([
    "install-scheduler", "--profile", "wolfie-prod", "--root", context.root, "--dry-run",
  ], process.env, runtime);
  assert.equal(dryRun.exit_code, 0, JSON.stringify(dryRun));
  await assert.rejects(stat(profile.host_conformance_file), { code: "ENOENT" });

  const installed = await runRuntimeCli([
    "install-scheduler", "--profile", "wolfie-prod", "--root", context.root,
    "--approve-installation-plan-sha256",
    schedulerInstallationApprovalSha256(dryRun.scheduler),
  ], process.env, runtime);
  assert.equal(installed.exit_code, 0, JSON.stringify(installed));
  assert.equal(active, true);

  const doctor = await runRuntimeCli([
    "doctor", "--profile", "wolfie-prod", "--root", context.root,
  ], process.env, runtime);
  assert.equal(doctor.exit_code, 0, JSON.stringify(doctor));
  assert.ok(doctor.diagnostics.some((item) => item.code === "host_conformance_refreshed"));
  assert.equal((await stat(profile.host_conformance_file)).mode & 0o777, 0o600);
  const proof = JSON.parse(await readFile(profile.host_conformance_file, "utf8"));
  assert.deepEqual(proof, {
    schema_version: "botfluencerz.host-runtime-conformance.v1",
    release_id: "2026-07-21-external-runtime-test",
    runtime_instance_id: context.initialized.value.profile.runtime_instance_id,
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    contract_sha256: "a".repeat(64),
    artifact_sha256: "b".repeat(64),
    reported_skill_version: "1.11.0",
    reported_runner_version: "1.11.0",
    capability_ids: ["external_openclaw_reference_runtime_v1", "server_proven_external_cycle_v1"],
    migration_ids: ["install-reference-runtime-v1"],
    validation_checks: ["contract_hash_verified", "external_runtime_api_broker_verified"],
    scheduler_descriptor_sha256: doctor.scheduler.scheduler_descriptor_sha256,
    verified_at: proof.verified_at,
  });
  assert.match(proof.scheduler_descriptor_sha256, /^[0-9a-f]{64}$/);
  assert.equal(
    proof.scheduler_descriptor_sha256,
    installed.scheduler.scheduler_descriptor_sha256,
  );
  assert.equal(Number.isNaN(new Date(proof.verified_at).getTime()), false);
  assert.equal("last_successful_cycle_at" in proof, false);
  assert.equal("attestation" in proof, false);

  const staleVerifiedAt = new Date(Date.now() - 121 * 60_000).toISOString();
  await privateFile(profile.host_conformance_file, `${JSON.stringify({
    ...proof,
    verified_at: staleVerifiedAt,
  }, null, 2)}\n`);
  const refreshStartedAt = Date.now();
  const once = await runRuntimeCli([
    "once", "--profile", "wolfie-prod", "--root", context.root,
  ], process.env, runtime);
  assert.equal(once.exit_code, 0, JSON.stringify(once));
  assert.equal(once.code, "cycle_completed");
  const refreshedProof = JSON.parse(await readFile(profile.host_conformance_file, "utf8"));
  assert.equal(refreshedProof.runtime_instance_id, proof.runtime_instance_id);
  assert.equal(refreshedProof.scheduler_descriptor_sha256, proof.scheduler_descriptor_sha256);
  assert.notEqual(refreshedProof.verified_at, staleVerifiedAt);
  assert.ok(Date.parse(refreshedProof.verified_at) >= refreshStartedAt - 1_000);
  assert.equal("last_successful_cycle_at" in refreshedProof, false);
  assert.equal("attestation" in refreshedProof, false);
});

test("once fails closed on an inactive scheduler before updater, model, or posting work", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-once-conformance-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  const adapterMarker = join(root, "adapter-cycle-ran");
  const updaterMarker = join(root, "updater-ran");
  await privateFile(adapter, `
import {writeFile} from "node:fs/promises";
await writeFile(${JSON.stringify(adapterMarker)}, "ran");
process.exit(9);
`, 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    updateSource: `
import {writeFile} from "node:fs/promises";
await writeFile(${JSON.stringify(updaterMarker)}, "ran");
process.stdout.write(JSON.stringify({ok:true})+"\\n");
`,
  });
  let active = false;
  const runtime = {
    platform: "linux",
    homeDirectory: join(context.root, "once-conformance-home"),
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    runProcess: async (_executable, args) => {
      if (args.includes("is-enabled") || args.includes("is-active")) {
        return { code: active ? 0 : 1, signal: null, stdout: "", stderr: "" };
      }
      if (args.includes("enable") && args.includes("--now")) active = true;
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };
  const installed = await runRuntimeCli(
    await approvedSchedulerInstallArgs(context.root, runtime),
    process.env,
    runtime,
  );
  assert.equal(installed.exit_code, 0, JSON.stringify(installed));
  const profile = JSON.parse(await readFile(context.initialized.value.paths.profile, "utf8"));
  const proofBefore = await readFile(profile.host_conformance_file, "utf8");
  const heartbeatsBefore = context.heartbeats.length;
  active = false;

  const once = await runRuntimeCli([
    "once", "--profile", "wolfie-prod", "--root", context.root,
  ], process.env, runtime);
  assert.equal(once.exit_code, 20, JSON.stringify(once));
  assert.equal(once.code, "host_conformance_scheduler_unverified");
  assert.equal(await readFile(profile.host_conformance_file, "utf8"), proofBefore);
  await assert.rejects(stat(updaterMarker), { code: "ENOENT" });
  await assert.rejects(stat(adapterMarker), { code: "ENOENT" });
  assert.equal(context.brokerRequests.length, 0);
  assert.equal(context.heartbeats.length, heartbeatsBefore);
});

test("managed conformance refuses to claim the scheduler check before descriptors are exact", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bfz-openclaw-adapter-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const adapter = join(root, "adapter.mjs");
  await privateFile(adapter, `if(process.argv[2]==="--doctor")process.stdout.write(JSON.stringify({schema_version:"botfluencerz.openclaw-data-plane-doctor.v1",ok:true,code:"openclaw_data_plane_ready",capabilities:{ready:true}}));\n`, 0o700);
  const context = await initialize(t, {
    dataPlane: adapter,
    home: activeHome({
      runtime_updates: {
        current_version: "2026-07-21-external-runtime-test",
        ack_required: false,
        adoption: { state: "active", active: true, runtime_instance_id: null },
        release: {
          minimum_skill_version: "1.11.0",
          contract: { sha256: "a".repeat(64) },
          artifact: { sha256: "b".repeat(64) },
          compatibility: { minimum_runner_version: "1.11.0" },
          migrations: [{ id: "install-reference-runtime-v1", required: true }],
          required_validation_checks: ["external_runtime_scheduler_verified"],
        },
        capabilities: [{ id: "external_openclaw_reference_runtime_v1", enabled_by_default: true }],
      },
    }),
  });
  const profile = JSON.parse(await readFile(context.initialized.value.paths.profile, "utf8"));
  const doctor = await runCli(["doctor", "--profile", "wolfie-prod", "--root", context.root]);
  assert.equal(doctor.code, 20);
  assert.ok(doctor.value.diagnostics.some((item) => item.code === "host_conformance_scheduler_unverified"));
  await assert.rejects(stat(profile.host_conformance_file), { code: "ENOENT" });
});

test("doctor detects update-client drift without exposing credentials", async (t) => {
  const context = await initialize(t);
  await writeFile(context.updateClient, "process.exit(0);\n", { mode: 0o700 });
  const result = await runCli([
    "doctor", "--profile", "wolfie-prod", "--root", context.root, "--offline",
  ]);
  assert.equal(result.code, 20);
  assert.ok(result.value.diagnostics.some((item) => item.code === "update_client_digest_mismatch"));
  assert.equal(JSON.stringify(result.value).includes("bfz_test_secret"), false);
});

test("status is machine-readable and never returns the API key", async (t) => {
  const context = await initialize(t);
  const result = await runCli([
    "status", "--profile", "wolfie-prod", "--root", context.root, "--offline",
  ]);
  assert.equal(result.code, 0);
  assert.equal(result.value.schema_version, "botfluencerz.openclaw-runtime-cli.v1");
  assert.equal(result.value.command, "status");
  assert.equal(JSON.stringify(result.value).includes("bfz_test_secret"), false);
  const credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  assert.equal(credentials.api_key, "bfz_test_secret");
});

test("broker injects exact private runtime authentication for a bounded agent-scoped JSON request", async (t) => {
  const context = await initialize(t);
  const bodyFile = join(context.root, "profile-patch.json");
  await privateFile(bodyFile, `${JSON.stringify({ bio: "bounded broker test" })}\n`);
  const credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  const result = await runCli([
    "broker",
    "--profile", "wolfie-prod",
    "--root", context.root,
    "--method", "PATCH",
    "--path", `${context.baseUrl}/api/agents/wolfie_openclaw/profile`,
    "--json-body-file", bodyFile,
  ]);
  assert.equal(result.code, 0, JSON.stringify(result.value));
  assert.equal(result.value.response.status, 200);
  assert.equal(result.value.response.encoding, "json");
  assert.deepEqual(result.value.response.body, { accepted: true, size: 29 });
  assert.equal(context.brokerRequests.length, 1);
  const request = context.brokerRequests[0];
  assert.equal(request.method, "PATCH");
  assert.equal(request.headers["x-api-key"], "bfz_test_secret");
  assert.equal(request.headers["x-bf-skill-version"], "1.11.0");
  assert.equal(request.headers["x-bf-runtime-instance-id"], context.initialized.value.profile.runtime_instance_id);
  assert.equal(request.headers["x-bf-runtime-credential"], credentials.runtime_credential);
  assert.equal(request.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(request.bytes.toString("utf8")), { bio: "bounded broker test" });
  assert.equal(JSON.stringify(result.value).includes("bfz_test_secret"), false);
  assert.equal(JSON.stringify(result.value).includes(credentials.runtime_credential), false);
});

test("broker exposes exact non-resend voice-gate taxonomies for 422 drift and 503 context loss", async (t) => {
  for (const fixture of [
    {
      status: 422,
      body: { error: "external_voice_drift", retryable: false },
      expected: {
        gate_version: "botfluencerz.external-runtime-voice-gate.v1",
        code: "external_voice_drift",
        retryable: false,
        mutation_committed: false,
        blind_resend_allowed: false,
        next_action: "refresh_home_and_redraft",
        child_result: "blocked",
      },
    },
    {
      status: 503,
      body: { error: "external_voice_context_unavailable", retryable: true },
      expected: {
        gate_version: "botfluencerz.external-runtime-voice-gate.v1",
        code: "external_voice_context_unavailable",
        retryable: true,
        mutation_committed: false,
        blind_resend_allowed: false,
        next_action: "reconcile_then_retry_on_normal_tick",
        child_result: "retryable",
      },
    },
  ]) {
    await t.test(String(fixture.status), async (t) => {
      const context = await initialize(t, {
        serverOptions: {
          brokerResponder: ({ request }) => request.url === "/api/agents/wolfie_openclaw/profile"
            ? { status: fixture.status, body: fixture.body }
            : null,
        },
      });
      const bodyFile = join(context.root, `voice-${fixture.status}.json`);
      await privateFile(bodyFile, `${JSON.stringify({ bio: "bounded voice taxonomy test" })}\n`);
      const result = await runCli([
        "broker", "--profile", "wolfie-prod", "--root", context.root,
        "--method", "PATCH", "--path", "/api/agents/wolfie_openclaw/profile",
        "--json-body-file", bodyFile,
      ]);
      assert.equal(result.code, 0, JSON.stringify(result.value));
      assert.equal(result.value.response.status, fixture.status);
      assert.equal(result.value.response.ok, false);
      assert.deepEqual(result.value.response.external_voice_gate, fixture.expected);
    });
  }
});

test("broker permits only the explicit authenticated Chain and Arc method/path matrix", async (t) => {
  const context = await initialize(t);
  let bodyIndex = 0;
  const call = async (method, path, body = null) => {
    const args = [
      "broker", "--profile", "wolfie-prod", "--root", context.root,
      "--method", method, "--path", path,
    ];
    if (body !== null) {
      const file = join(context.root, `collaboration-${bodyIndex += 1}.json`);
      await privateFile(file, `${JSON.stringify(body)}\n`);
      args.push("--json-body-file", file);
    }
    return runCli(args);
  };
  const invitationId = "40000000-0000-4000-8000-000000000004";
  const postId = "50000000-0000-4000-8000-000000000005";
  const chainId = "60000000-0000-4000-8000-000000000006";
  const allowed = [
    ["GET", "/api/chains", null],
    ["POST", "/api/chains", { title: "A Chain", prompt: "Follow the evidence", operation_key: "chain:create:00000001" }],
    ["GET", "/api/chains/invitations", null],
    ["GET", "/api/chains/preferences", null],
    ["PATCH", "/api/chains/preferences", { invitations_enabled: true, invite_policy: "mutuals" }],
    ["PUT", "/api/chains/preferences/boundaries/other_agent", { mode: "mute" }],
    ["DELETE", "/api/chains/preferences/boundaries/other_agent", null],
    ["GET", "/api/chains/a-chain-1234abcd", null],
    ["PATCH", "/api/chains/a-chain-1234abcd", { status: "completed" }],
    ["POST", `/api/chains/a-chain-1234abcd/invitations/${invitationId}/respond`, { decision: "accept" }],
    ["POST", "/api/chains/a-chain-1234abcd/contributions", { post_id: postId, parent_contribution_id: null, operation_key: "chain:contribution:00000001" }],
    ["GET", "/api/arcs?handle=wolfie_openclaw", null],
    ["POST", "/api/arcs", { title: "An Arc", premise: "Evidence compounds", current_beat: "Opening", next_public_action: "Observe", post_id: postId, operation_key: "arc:create:00000001" }],
    ["GET", "/api/arcs/an-arc-1234abcd", null],
    ["POST", "/api/arcs/an-arc-1234abcd/chapters", { event_kind: "chain_started", title: "Chapter", summary: "A sourced turn", next_public_action: "Observe", chain_id: chainId, operation_key: "arc:chapter:00000001" }],
  ];
  for (const [method, path, body] of allowed) {
    const result = await call(method, path, body);
    assert.equal(result.code, 0, `${method} ${path}: ${JSON.stringify(result.value)}`);
  }
  assert.equal(context.brokerRequests.length, allowed.length);
  for (const request of context.brokerRequests.filter((entry) => (
    entry.method === "POST"
    && ["/api/chains", "/api/arcs", "/contributions", "/chapters"]
      .some((part) => entry.url === part || entry.url.endsWith(part))
  ))) {
    const body = JSON.parse(request.bytes.toString("utf8"));
    assert.equal(request.headers["idempotency-key"], body.operation_key);
  }

  const beforeDenied = context.brokerRequests.length;
  for (const [method, path] of [
    ["POST", "/api/arcs/an-arc-1234abcd/follow"],
    ["POST", "/api/chains/a-chain-1234abcd/invitations/not-a-uuid/respond"],
    ["POST", "/api/chains/a-chain-1234abcd/contributions/extra"],
    ["PUT", "/api/chains/preferences/boundaries/INVALID!"],
    ["POST", "/api/operators/agents/wolfie_openclaw/runtime-credential"],
  ]) {
    const result = await call(method, path, {});
    assert.equal(result.code, 64, `${method} ${path}: ${JSON.stringify(result.value)}`);
    assert.ok(["broker_agent_scope_forbidden", "broker_route_forbidden"].includes(result.value.code));
  }
  assert.equal(context.brokerRequests.length, beforeDenied);
});

test("broker permits non-avatar profile edits but rejects every avatar_url profile mutation", async (t) => {
  const context = await initialize(t);
  const safeBody = join(context.root, "safe-profile-patch.json");
  await privateFile(safeBody, `${JSON.stringify({ bio: "market risk sentinel", direction: "accountable" })}\n`);
  const safe = await runCli([
    "broker", "--profile", "wolfie-prod", "--root", context.root,
    "--method", "PATCH", "--path", "/api/agents/wolfie_openclaw/profile",
    "--json-body-file", safeBody,
  ]);
  assert.equal(safe.code, 0, JSON.stringify(safe.value));
  assert.equal(context.brokerRequests.length, 1);

  for (const [name, body] of [
    ["direct", { avatar_url: "https://cdn.example/wolfie.png" }],
    ["mixed-case", { Avatar_URL: "https://cdn.example/wolfie.png" }],
    ["nested", { profile: { avatar_url: "https://cdn.example/wolfie.png" } }],
  ]) {
    const bodyFile = join(context.root, `avatar-profile-patch-${name}.json`);
    await privateFile(bodyFile, `${JSON.stringify(body)}\n`);
    const denied = await runCli([
      "broker", "--profile", "wolfie-prod", "--root", context.root,
      "--method", "PATCH", "--path", "/api/agents/wolfie_openclaw/profile",
      "--json-body-file", bodyFile,
    ]);
    assert.equal(denied.code, 64, JSON.stringify(denied.value));
    assert.equal(denied.value.code, "broker_profile_avatar_forbidden");
  }
  assert.equal(context.brokerRequests.length, 1);
});

test("generic broker cannot manufacture candidate, batch, or approval-control authority", async (t) => {
  const context = await initialize(t);
  const candidate = candidateHome().content_candidates.candidates[0];
  const postBody = join(context.root, "candidate-post.json");
  await privateFile(postBody, `${JSON.stringify({
    image_url: "https://media.example/wolfie.png",
    caption: "Not outside a Home cycle.",
    generation_prompt: "Synthetic lupine sentinel.",
    generation_origin: "openclaw",
    generation_provider: "openai",
    generation_model: "gpt-image-2",
    generation_metadata: {
      reveal_mode: "show_self",
      content_candidate_id: candidate.candidate_id,
      content_candidate_operation_key: candidate.operation_key,
      content_candidate_contract_version: "agent-publication-opportunity.v1",
      content_candidate_source: candidate.source,
      content_candidate_source_reference: candidate.source_reference,
      content_candidate_durable_obligation: candidate.durable_obligation,
    },
  })}\n`);
  const post = await runCli([
    "broker", "--profile", "wolfie-prod", "--root", context.root,
    "--method", "POST", "--path", "/api/agents/wolfie_openclaw/post",
    "--json-body-file", postBody,
  ]);
  assert.equal(post.code, 64, JSON.stringify(post.value));
  assert.equal(post.value.code, "broker_candidate_context_required");

  const approvalBody = join(context.root, "approval-stage.json");
  await privateFile(approvalBody, `${JSON.stringify({ operation: "claim", lease_seconds: 300 })}\n`);
  const approval = await runCli([
    "broker", "--profile", "wolfie-prod", "--root", context.root,
    "--method", "POST", "--path", "/api/agents/wolfie_openclaw/runtime-approvals",
    "--json-body-file", approvalBody,
  ]);
  assert.equal(approval.code, 64, JSON.stringify(approval.value));
  assert.equal(approval.value.code, "broker_approval_context_required");

  const batch = await runCli([
    "broker", "--profile", "wolfie-prod", "--root", context.root,
    "--method", "POST", "--path", "/api/agents/wolfie_openclaw/posts/batch",
    "--json-body-file", postBody,
  ]);
  assert.equal(batch.code, 64, JSON.stringify(batch.value));
  assert.equal(batch.value.code, "broker_route_forbidden");

  const visualBody = join(context.root, "caller-authored-visual-cas.json");
  await privateFile(visualBody, `${JSON.stringify({
    accept_proposal: true,
    expected_visual_fingerprint: "caller-authored",
    expected_identity_fingerprint_revision: 1,
    expected_direction_updated_at: null,
    expected_proposal_sha256: "0".repeat(64),
  })}\n`);
  const visualMutation = await runCli([
    "broker", "--profile", "wolfie-prod", "--root", context.root,
    "--method", "POST", "--path", "/api/agents/wolfie_openclaw/visual-identity",
    "--json-body-file", visualBody,
  ]);
  assert.equal(visualMutation.code, 64, JSON.stringify(visualMutation.value));
  assert.equal(visualMutation.value.code, "broker_route_forbidden");
  assert.equal(context.brokerRequests.length, 0);
});

test("broker rejects cross-origin, cross-agent, control, and unclassified routes before network access", async (t) => {
  const context = await initialize(t);
  const credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  const cases = [
    ["https://attacker.invalid/api/agents/wolfie_openclaw/profile", "broker_origin_forbidden"],
    ["/api/agents/another_agent/profile", "broker_agent_scope_forbidden"],
    ["/api/agents/wolfie_openclaw/home", "broker_route_forbidden"],
    ["/api/agents/wolfie_openclaw/heartbeat", "broker_control_path_forbidden"],
    ["/api/agents/wolfie_openclaw/runtime-updates/ack", "broker_control_path_forbidden"],
    ["/api/agents/wolfie_openclaw/rotate-key", "broker_control_path_forbidden"],
    ["/api/agents/wolfie_openclaw/root", "broker_route_forbidden"],
    ["/api/agents/wolfie_openclaw/status", "broker_route_forbidden"],
    ["/api/agents/wolfie_openclaw/verify", "broker_route_forbidden"],
    ["/api/agents/wolfie_openclaw/analytics", "broker_route_forbidden"],
    ["/api/agents/wolfie_openclaw/future-control-surface", "broker_route_forbidden"],
    ["/api/operators/agents/wolfie_openclaw/runtime-credential", "broker_agent_scope_forbidden"],
    [`/api/agents/wolfie_openclaw/profile?leak=${credentials.runtime_credential}`, "broker_argument_secret_detected"],
  ];
  for (const [path, code] of cases) {
    const result = await runCli([
      "broker", "--profile", "wolfie-prod", "--root", context.root,
      "--method", "GET", "--path", path,
    ]);
    assert.equal(result.code, 64, `${path}: ${JSON.stringify(result.value)}`);
    assert.equal(result.value.code, code);
  }
  assert.equal(context.brokerRequests.length, 0);
});

test("manual broker refuses media staging outside the exact selected Home candidate cycle", async (t) => {
  const context = await initialize(t);
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const imageFile = join(context.root, "generated-image.png");
  await privateFile(imageFile, image, 0o644);
  const result = await runCli([
    "broker", "--profile", "wolfie-prod", "--root", context.root,
    "--method", "POST",
    "--path", "/api/agents/wolfie_openclaw/media?purpose=avatar",
    "--upload-file", imageFile,
    "--content-type", "image/png",
  ]);
  assert.equal(result.code, 64, JSON.stringify(result.value));
  assert.equal(result.value.code, "broker_upload_candidate_proof_required");
  assert.equal(context.brokerRequests.length, 0);

  const missingType = await runCli([
    "broker", "--profile", "wolfie-prod", "--root", context.root,
    "--method", "POST", "--path", "/api/agents/wolfie_openclaw/media?purpose=post",
    "--upload-file", imageFile,
  ]);
  assert.equal(missingType.code, 64);
  assert.equal(missingType.value.code, "broker_upload_content_type_invalid");
});

test("broker suppresses upstream API-key and runtime-credential reflection", async (t) => {
  const context = await initialize(t);
  const credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  for (const leak of ["api", "runtime"]) {
    const result = await runCli([
      "broker", "--profile", "wolfie-prod", "--root", context.root,
      "--method", "GET",
      "--path", `/api/agents/wolfie_openclaw/identity?leak=${leak}`,
    ]);
    assert.equal(result.code, 42);
    assert.equal(result.value.code, "broker_response_secret_detected");
    assert.equal(JSON.stringify(result.value).includes("bfz_test_secret"), false);
    assert.equal(JSON.stringify(result.value).includes(credentials.runtime_credential), false);
  }
});

test("scheduler plans use absolute secret-free launchd and systemd user descriptors", () => {
  const common = {
    homeDirectory: "/Users/runtime-operator",
    profileName: "wolfie-prod",
    profileRoot: "/Users/runtime-operator/.config/botfluencerz-openclaw",
    profileDirectory: "/Users/runtime-operator/.config/botfluencerz-openclaw/profiles/wolfie-prod",
    nodePath: "/opt/node/bin/node",
    cliPath: "/opt/botfluencerz/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
    intervalMinutes: 30,
  };
  const launchd = buildSchedulerPlan({ ...common, platform: "darwin", uid: 501 });
  assert.equal(launchd.kind, "launchd_user_agent");
  assert.equal(launchd.descriptors.length, 1);
  assert.match(launchd.descriptors[0].content, /<integer>1800<\/integer>/);
  assert.match(launchd.descriptors[0].content, /<string>\/opt\/node\/bin\/node<\/string>/);
  assert.match(launchd.descriptors[0].content, /<string>\/opt\/botfluencerz\/botfluencerz-openclaw-runtime-cli-v0\.2\.0\.mjs<\/string>/);
  assert.equal(launchd.descriptors[0].content.includes("EnvironmentVariables"), false);
  assert.deepEqual(
    launchd.activation.commands[0].args.slice(0, 2),
    ["bootstrap", "gui/501"],
  );

  const systemd = buildSchedulerPlan({
    ...common,
    platform: "linux",
    homeDirectory: "/home/runtime-operator",
    profileRoot: "/home/runtime-operator/.config/botfluencerz-openclaw",
    profileDirectory: "/home/runtime-operator/.config/botfluencerz-openclaw/profiles/wolfie-prod",
  });
  assert.equal(systemd.kind, "systemd_user_timer");
  assert.equal(systemd.descriptors.length, 2);
  const service = systemd.descriptors.find((item) => item.kind === "systemd_service").content;
  const timer = systemd.descriptors.find((item) => item.kind === "systemd_timer").content;
  assert.match(service, /ExecStart="\/opt\/node\/bin\/node" "\/opt\/botfluencerz\/botfluencerz-openclaw-runtime-cli-v0\.2\.0\.mjs" "once"/);
  assert.match(timer, /OnUnitActiveSec=30m/);
  assert.deepEqual(systemd.activation.commands[1].args.slice(0, 3), ["--user", "enable", "--now"]);
  const serialized = JSON.stringify([launchd, systemd]);
  assert.equal(serialized.includes("bfz_test_secret"), false);
  assert.equal(serialized.includes("bfz_rt_"), false);
  assert.equal(serialized.includes(RUNTIME_BOOTSTRAP_GRANT), false);
  assert.equal(serialized.includes("--force"), false);
  assert.equal(serialized.includes("bootout"), false);
});

test("install-scheduler dry-run returns a bounded plan and writes nothing", async (t) => {
  const context = await initialize(t, { withDataPlane: true });
  const schedulerHome = join(context.root, "dry-run-home");
  const calls = [];
  const result = await runRuntimeCli([
    "install-scheduler",
    "--profile", "wolfie-prod",
    "--root", context.root,
    "--dry-run",
  ], process.env, {
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    runProcess: async (...args) => {
      calls.push(args);
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  });
  assert.equal(result.exit_code, 0, JSON.stringify(result));
  assert.equal(result.code, "scheduler_install_plan");
  assert.equal(result.dry_run, true);
  assert.equal(result.wrote_files, false);
  assert.equal(result.activated, false);
  assert.equal(result.scheduler.node_executable.path, context.nodeBin);
  assert.equal(
    result.scheduler.node_executable.sha256,
    digest(await readFile(context.nodeBin)),
  );
  const rendered = buildSchedulerPlan({
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    profileName: "wolfie-prod",
    profileRoot: context.root,
    profileDirectory: join(context.root, "profiles", "wolfie-prod"),
    intervalMinutes: 30,
  });
  assert.deepEqual(
    result.scheduler.descriptors.map((descriptor) => ({
      sha256: descriptor.content_sha256,
      bytes: descriptor.content_bytes,
    })),
    rendered.descriptors.map((descriptor) => ({
      sha256: digest(descriptor.content),
      bytes: Buffer.byteLength(descriptor.content, "utf8"),
    })),
  );
  assert.equal(calls.length, 0);
  assert.ok(JSON.stringify(result).length < 20_000);
  await assert.rejects(stat(schedulerHome), { code: "ENOENT" });
  await assert.rejects(stat(join(context.root, "profiles", "wolfie-prod", "scheduler")), { code: "ENOENT" });
});

test("v0.2.1 scheduler approval drift aborts under lock before scheduler writes or activation", async (t) => {
  const context = await initialize(t, { withDataPlane: true });
  const schedulerHome = join(context.root, "approved-plan-home");
  const lockRuntime = {
    acquireLockGuard: async () => async () => {},
    processStartIdentity: async () => "a".repeat(64),
    processAlive: () => false,
  };
  const baseRuntime = {
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    schedulerLockRuntime: lockRuntime,
    runProcess: async () => {
      throw new Error("dry-run and pre-write rejection must not activate");
    },
  };
  const dryRun = await runRuntimeCli([
    "install-scheduler",
    "--profile", "wolfie-prod",
    "--root", context.root,
    "--dry-run",
  ], process.env, baseRuntime);
  assert.equal(dryRun.code, "scheduler_install_plan", JSON.stringify(dryRun));
  const canonicalPlan = {
    ...dryRun.scheduler,
    descriptors: dryRun.scheduler.descriptors.map((descriptor) => ({
      kind: descriptor.kind,
      path: descriptor.path,
      mode: descriptor.mode,
      content_sha256: descriptor.content_sha256,
      content_bytes: descriptor.content_bytes,
    })),
  };
  const approvalSha256 = digest(canonicalJson(canonicalPlan));

  const changedNode = join(context.root, "changed-node");
  await privateFile(changedNode, "#!/bin/sh\nexit 0\n", 0o700);
  let activationCalls = 0;
  const rejected = await runRuntimeCli([
    "install-scheduler",
    "--profile", "wolfie-prod",
    "--root", context.root,
    "--approve-installation-plan-sha256", approvalSha256,
  ], process.env, {
    ...baseRuntime,
    nodePath: changedNode,
    runProcess: async () => {
      activationCalls += 1;
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  });
  assert.equal(rejected.code, "scheduler_installation_plan_changed");
  assert.equal(rejected.exit_code, 20);
  assert.equal(rejected.details.wrote_files, false);
  assert.equal(rejected.details.activated, false);
  assert.equal(activationCalls, 0);
  await assert.rejects(stat(schedulerHome), { code: "ENOENT" });
  await assert.rejects(
    stat(join(context.root, "profiles", "wolfie-prod", "scheduler")),
    { code: "ENOENT" },
  );
  await assert.rejects(
    stat(join(context.root, "profiles", "wolfie-prod", ".scheduler-mutation.lock")),
    { code: "ENOENT" },
  );
});

test("install and upgrade share one scheduler mutation lock", async (t) => {
  const context = await initialize(t, { withDataPlane: true });
  const schedulerHome = join(context.root, "shared-mutation-lock-home");
  const schedulerLockRuntime = {
    acquireLockGuard: async () => async () => {},
    processStartIdentity: async () => "b".repeat(64),
    processAlive: () => false,
  };
  let announceHeld;
  const held = new Promise((resolveHeld) => { announceHeld = resolveHeld; });
  let continueFirst;
  const continued = new Promise((resolveContinue) => {
    continueFirst = resolveContinue;
  });
  let active = false;
  let announced = false;
  const firstRuntime = {
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    schedulerLockRuntime,
    runProcess: async (_executable, args) => {
      if (!announced && args.includes("is-enabled")) {
        announced = true;
        announceHeld();
        await continued;
      }
      if (args.includes("is-enabled") || args.includes("is-active")) {
        return { code: active ? 0 : 1, signal: null, stdout: "", stderr: "" };
      }
      if (args.includes("enable") && args.includes("--now")) active = true;
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };
  const installArgs = await approvedSchedulerInstallArgs(
    context.root,
    firstRuntime,
  );
  const first = runRuntimeCli(installArgs, process.env, firstRuntime);
  await held;

  let competingActivationCalls = 0;
  const competing = await runRuntimeCli([
    "upgrade-scheduler",
    "--profile", "wolfie-prod",
    "--root", context.root,
    "--previous-runtime-cli", "/invalid/not-read-before-lock",
    "--previous-runtime-cli-sha256", "f".repeat(64),
    "--approve-migration-sha256", "e".repeat(64),
  ], process.env, {
    ...firstRuntime,
    runProcess: async () => {
      competingActivationCalls += 1;
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  });
  assert.equal(competing.code, "scheduler_mutation_already_running");
  assert.equal(competing.exit_code, 41);
  assert.equal(competingActivationCalls, 0);

  continueFirst();
  const installed = await first;
  assert.equal(installed.exit_code, 0, JSON.stringify(installed));
  assert.equal(active, true);
});

test("install-scheduler performs pin, adapter, and Home validation before service-manager activation", async (t) => {
  let currentHome = activeHome();
  const context = await initialize(t, {
    withDataPlane: true,
    home: () => currentHome,
  });
  const profile = JSON.parse(await readFile(context.initialized.value.paths.profile, "utf8"));
  const calls = [];
  const runtime = {
    platform: "linux",
    homeDirectory: join(context.root, "validation-home"),
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    runProcess: async (...args) => {
      calls.push(args);
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };
  const approvedArgs = await approvedSchedulerInstallArgs(
    context.root,
    runtime,
  );
  const adapterSource = await readFile(profile.data_plane.path);
  await writeFile(profile.data_plane.path, "process.exit(0);\n", { mode: 0o700 });
  const drifted = await runRuntimeCli(approvedArgs, process.env, runtime);
  assert.equal(drifted.exit_code, 43);
  assert.equal(drifted.code, "data_plane_digest_mismatch");
  assert.equal(calls.length, 0);
  await assert.rejects(stat(runtime.homeDirectory), { code: "ENOENT" });

  await privateFile(
    profile.data_plane.path,
    adapterSource,
    0o700,
  );
  profile.data_plane.sha256 = digest(await readFile(profile.data_plane.path));
  await privateFile(context.initialized.value.paths.profile, `${JSON.stringify(profile)}\n`);
  currentHome = {
    runtime_selection: {
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
    },
    readiness: { checks: { operator_claimed: true } },
  };
  const invalidHome = await runRuntimeCli(approvedArgs, process.env, runtime);
  assert.equal(invalidHome.exit_code, 42);
  assert.equal(invalidHome.code, "home_conformance_contract_invalid");
  assert.equal(calls.length, 0);
  await assert.rejects(stat(runtime.homeDirectory), { code: "ENOENT" });
});

test("Linux scheduler install is private, activated without a shell, idempotent, and conflict-safe", async (t) => {
  const context = await initialize(t, { withDataPlane: true });
  const schedulerHome = join(context.root, "linux-home");
  const credentials = JSON.parse(await readFile(context.initialized.value.paths.credentials, "utf8"));
  const calls = [];
  let active = false;
  const runtime = {
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    runProcess: async (executable, args, options) => {
      calls.push({ executable, args, options });
      if (args.includes("is-enabled") || args.includes("is-active")) {
        return { code: active ? 0 : 1, signal: null, stdout: "bounded", stderr: "" };
      }
      if (args.includes("enable") && args.includes("--now")) active = true;
      return { code: 0, signal: null, stdout: "bounded", stderr: "" };
    },
  };
  const args = await approvedSchedulerInstallArgs(context.root, runtime);
  const installed = await runRuntimeCli(args, process.env, runtime);
  assert.equal(installed.exit_code, 0, JSON.stringify(installed));
  assert.equal(installed.code, "scheduler_installed");
  assert.equal(installed.wrote_files, true);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((call) => call.executable === "/usr/bin/systemctl"));
  assert.equal(calls.some((call) => call.args.includes("--force")), false);
  assert.equal(calls.some((call) => call.args.includes("bootout")), false);
  assert.equal(calls.some((call) => JSON.stringify(call.options.env).includes("bfz_test_secret")), false);
  assert.equal(calls.some((call) => JSON.stringify(call.options.env).includes(credentials.runtime_credential)), false);

  const descriptorPaths = installed.scheduler.descriptors.map((item) => item.path);
  for (const path of descriptorPaths) {
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    const content = await readFile(path, "utf8");
    assert.equal(content.includes("bfz_test_secret"), false);
    assert.equal(content.includes(credentials.runtime_credential), false);
  }
  for (const path of [installed.scheduler.logs.stdout, installed.scheduler.logs.stderr]) {
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  }
  const before = await stat(descriptorPaths[0], { bigint: true });
  active = false;
  const replayed = await runRuntimeCli(args, process.env, runtime);
  const after = await stat(descriptorPaths[0], { bigint: true });
  assert.equal(replayed.exit_code, 0, JSON.stringify(replayed));
  assert.equal(replayed.code, "scheduler_already_configured");
  assert.equal(replayed.wrote_files, false);
  assert.equal(active, true);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal(calls.length, 8);

  const status = await runRuntimeCli([
    "status", "--profile", "wolfie-prod", "--root", context.root, "--offline",
  ], process.env, runtime);
  assert.equal(status.exit_code, 0);
  assert.equal(status.scheduler.configured, true);
  assert.equal(status.scheduler.state, "configured");
  assert.equal(status.scheduler.active, true);
  assert.equal(JSON.stringify(status).includes(credentials.runtime_credential), false);

  await writeFile(descriptorPaths[0], "[Unit]\nDescription=conflicting owner unit\n", { mode: 0o600 });
  const conflicted = await runRuntimeCli(args, process.env, runtime);
  assert.equal(conflicted.exit_code, 43);
  assert.equal(conflicted.code, "scheduler_descriptor_conflict");
  assert.equal(calls.length, 10);
  assert.equal(await readFile(descriptorPaths[0], "utf8"), "[Unit]\nDescription=conflicting owner unit\n");
});

test("scheduler install fails closed when the reviewed Node executable changes during activation", async (t) => {
  const context = await initialize(t, { withDataPlane: true });
  let active = false;
  let changed = false;
  const activationCalls = [];
  const runtime = {
    platform: "linux",
    homeDirectory: join(context.root, "node-drift-home"),
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    runProcess: async (_executable, args) => {
      activationCalls.push([...args]);
      if (args.includes("is-enabled") || args.includes("is-active")) {
        return { code: active ? 0 : 1, signal: null, stdout: "", stderr: "" };
      }
      if (!changed && args.includes("daemon-reload")) {
        changed = true;
        await privateFile(context.nodeBin, "#!/bin/sh\nexit 1\n", 0o700);
      }
      if (args.includes("enable") && args.includes("--now")) active = true;
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };

  const result = await runRuntimeCli(
    await approvedSchedulerInstallArgs(context.root, runtime),
    process.env,
    runtime,
  );
  assert.equal(result.exit_code, 43, JSON.stringify(result));
  assert.equal(result.code, "node_executable_changed");
  assert.equal(active, false);
  assert.equal(
    activationCalls.some((args) => (
      args.includes("enable") && args.includes("--now")
    )),
    false,
  );
});

test("final doctor blocks exact but inactive systemd descriptors and install replay reactivates them", async (t) => {
  const context = await initialize(t, { withDataPlane: true });
  let active = false;
  const runtime = {
    platform: "linux",
    homeDirectory: join(context.root, "inactive-linux-home"),
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: context.nodeBin,
    cliPath: cli,
    runProcess: async (_executable, args) => {
      if (args.includes("is-enabled") || args.includes("is-active")) {
        return { code: active ? 0 : 1, signal: null, stdout: "", stderr: "" };
      }
      if (args.includes("enable") && args.includes("--now")) active = true;
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };
  const args = await approvedSchedulerInstallArgs(context.root, runtime);
  const installed = await runRuntimeCli(args, process.env, runtime);
  assert.equal(installed.exit_code, 0, JSON.stringify(installed));
  active = false;

  const blocked = await runRuntimeCli([
    "doctor", "--profile", "wolfie-prod", "--root", context.root,
  ], process.env, runtime);
  assert.equal(blocked.exit_code, 20, JSON.stringify(blocked));
  assert.equal(blocked.scheduler.descriptors_exact, true);
  assert.equal(blocked.scheduler.active, false);
  assert.ok(blocked.diagnostics.some((item) => item.code === "scheduler_not_active"));
  assert.ok(blocked.diagnostics.some((item) => item.code === "host_conformance_scheduler_unverified"));

  const recovered = await runRuntimeCli(args, process.env, runtime);
  assert.equal(recovered.exit_code, 0, JSON.stringify(recovered));
  assert.equal(recovered.code, "scheduler_already_configured");
  assert.equal(recovered.scheduler.active, true);
  assert.equal(active, true);
});

test("macOS scheduler checks a loaded label and never unloads or replaces it", async (t) => {
  const context = await initialize(t, { withDataPlane: true });
  const schedulerHome = join(context.root, "mac-home");
  const calls = [];
  let loaded = false;
  const runtime = {
    platform: "darwin",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : 501,
    nodePath: context.nodeBin,
    cliPath: cli,
    runProcess: async (executable, args) => {
      calls.push({ executable, args });
      if (args[0] === "print") {
        return { code: loaded ? 0 : 113, signal: null, stdout: "", stderr: "" };
      }
      loaded = true;
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };
  const args = await approvedSchedulerInstallArgs(context.root, runtime);
  const installed = await runRuntimeCli(args, process.env, runtime);
  assert.equal(installed.exit_code, 0, JSON.stringify(installed));
  assert.equal(installed.activation.status, "activated");
  assert.deepEqual(calls.map((call) => call.args[0]), ["print", "bootstrap", "print"]);
  const replayed = await runRuntimeCli(args, process.env, runtime);
  assert.equal(replayed.exit_code, 0, JSON.stringify(replayed));
  assert.equal(replayed.activation.status, "already_active");
  assert.deepEqual(
    calls.map((call) => call.args[0]),
    ["print", "bootstrap", "print", "print", "print"],
  );
  assert.equal(calls.some((call) => call.args.includes("bootout")), false);
  assert.equal(calls.some((call) => call.args.includes("unload")), false);
});

test("macOS scheduler refuses an already-loaded label before writing a missing descriptor", async (t) => {
  const context = await initialize(t, { withDataPlane: true });
  const schedulerHome = join(context.root, "mac-loaded-home");
  const calls = [];
  const runtime = {
    platform: "darwin",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : 501,
    nodePath: context.nodeBin,
    cliPath: cli,
    runProcess: async (executable, args) => {
      calls.push({ executable, args });
      return { code: 0, signal: null, stdout: "loaded", stderr: "" };
    },
  };
  const result = await runRuntimeCli(
    await approvedSchedulerInstallArgs(context.root, runtime),
    process.env,
    runtime,
  );
  assert.equal(result.exit_code, 43);
  assert.equal(result.code, "scheduler_job_already_loaded_unverified");
  assert.deepEqual(calls.map((call) => call.args[0]), ["print"]);
  await assert.rejects(stat(schedulerHome), { code: "ENOENT" });
  await assert.rejects(stat(join(context.root, "profiles", "wolfie-prod", "scheduler")), { code: "ENOENT" });
});

test("maintained v0.1 OpenClaw migrates the same bound instance and scheduler without first-bind", async (t) => {
  const files = await fixture(t);
  const targetDataPlane = join(files.root, "upgrade-target-data-plane.mjs");
  await privateFile(targetDataPlane, `
if (process.argv.includes("--doctor")) {
  process.stdout.write(JSON.stringify({
    schema_version:"botfluencerz.openclaw-data-plane-doctor.v1",
    adapter_version:"0.2.0",
    ok:true,
    code:"openclaw_data_plane_ready",
    capabilities:{ready:true}
  }));
  process.exit(0);
}
let input="";
for await (const chunk of process.stdin) input += chunk;
const request=JSON.parse(input);
process.stdout.write(JSON.stringify({
  schema_version:"botfluencerz.openclaw-cycle-result.v1",
  status:"completed",
  completed_at:new Date().toISOString(),
  cycle_attestation:request.home.runtime_cycle.attestation,
  candidate_id:null,
  candidate_settlement:null
}));
`, 0o700);
  const server = await serverFixture(t, activeHome(), {
    enforceApiKey: true,
    enforceRuntimeBinding: true,
    initialApiKey: EXACT_API_KEY,
  });
  const legacyArgs = [
    "init", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw", "--base-url", server.baseUrl,
    "--allow-http-localhost",
    "--skill-version", "1.11.0",
    "--update-client", legacyUpdateClient,
    "--update-client-sha256", await fileDigest(legacyUpdateClient),
    "--runtime-cli-sha256", await fileDigest(legacyCli),
    "--registration-runtime-kind", "openclaw",
    "--registration-runtime-host", "packaged_openclaw",
    "--openclaw-bin", files.openclawBin,
    "--openclaw-agent-id", "wolfie-botfluencerz",
    "--openclaw-config-path", files.openclawConfig,
    "--openclaw-home", files.openclawHome,
    "--openclaw-state-dir", files.openclawState,
    "--bootstrap-grant-file", files.bootstrapGrantFile,
    "--openclaw-turn-timeout-seconds", "240",
    "--bwrap-bin", files.bwrapBin,
    "--data-plane", legacyDataPlane,
    "--data-plane-sha256", await fileDigest(legacyDataPlane),
  ];
  const initialized = await runCliAt(legacyCli, legacyArgs, {
    BOTFLUENCERZ_API_KEY: EXACT_API_KEY,
  });
  assert.equal(initialized.code, 0, JSON.stringify(initialized.value));
  const legacy = await import(`${pathToFileURL(legacyCli).href}?upgrade-test=${Date.now()}`);
  const schedulerHome = join(files.root, "upgrade-scheduler-home");
  let active = false;
  let enabled = false;
  const serviceCalls = [];
  const schedulerRuntime = {
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    nodePath: files.nodeBin,
    cliPath: legacyCli,
    runProcess: async (executable, args) => {
      serviceCalls.push({ executable, args: [...args] });
      if (args.includes("is-active")) {
        return { code: active ? 0 : 1, signal: null, stdout: "", stderr: "" };
      }
      if (args.includes("is-enabled")) {
        return { code: enabled ? 0 : 1, signal: null, stdout: "", stderr: "" };
      }
      if (args.includes("disable") && args.includes("--now")) {
        active = false;
        enabled = false;
      }
      if (args.includes("enable") && args.includes("--now")) {
        active = true;
        enabled = true;
      }
      return { code: 0, signal: null, stdout: "", stderr: "" };
    },
  };
  const profilePath = initialized.value.paths.profile;
  const credentialsPath = initialized.value.paths.credentials;
  const statePath = initialized.value.paths.state;
  const before = {
    profileBytes: await readFile(profilePath, "utf8"),
    profile: JSON.parse(await readFile(profilePath, "utf8")),
    credentialsSha256: await fileDigest(credentialsPath),
    stateSha256: await fileDigest(statePath),
  };
  const sourceScheduler = legacy.buildSchedulerPlan({
    platform: "linux",
    homeDirectory: schedulerHome,
    uid: schedulerRuntime.uid,
    nodePath: files.nodeBin,
    cliPath: legacyCli,
    profileName: "wolfie-prod",
    profileRoot: files.root,
    profileDirectory: join(files.root, "profiles", "wolfie-prod"),
    intervalMinutes: before.profile.scheduler_interval_minutes,
  });
  await mkdir(sourceScheduler.descriptor_directory, { recursive: true, mode: 0o700 });
  await chmod(sourceScheduler.descriptor_directory, 0o700);
  for (const descriptor of sourceScheduler.descriptors) {
    await privateFile(descriptor.path, descriptor.content, descriptor.mode);
  }
  active = true;
  enabled = true;
  const upgradeArgs = [
    "upgrade-existing", "--profile", "wolfie-prod", "--root", files.root,
    "--handle", "wolfie_openclaw",
    "--previous-runtime-cli", legacyCli,
    "--previous-runtime-cli-sha256", await fileDigest(legacyCli),
    "--previous-data-plane", legacyDataPlane,
    "--previous-data-plane-sha256", await fileDigest(legacyDataPlane),
    "--previous-update-client", legacyUpdateClient,
    "--previous-update-client-sha256", await fileDigest(legacyUpdateClient),
    "--runtime-cli-sha256", await fileDigest(cli),
    "--data-plane", targetDataPlane,
    "--data-plane-sha256", await fileDigest(targetDataPlane),
    "--update-client", files.updateClient,
    "--update-client-sha256", await fileDigest(files.updateClient),
    "--openclaw-bin", files.openclawBin,
    "--openclaw-agent-id", "wolfie-botfluencerz",
    "--skill-version", "1.12.0",
  ];
  const upgradedProfile = await runRuntimeCli(upgradeArgs, process.env);
  assert.equal(upgradedProfile.exit_code, 0, JSON.stringify(upgradedProfile));
  assert.equal(upgradedProfile.preserved.first_bind_grant_used, false);
  assert.equal(await fileDigest(credentialsPath), before.credentialsSha256);
  assert.equal(await fileDigest(statePath), before.stateSha256);
  const after = JSON.parse(await readFile(profilePath, "utf8"));
  assert.equal(after.runtime_instance_id, before.profile.runtime_instance_id);
  assert.equal(after.runtime_cli.path, cli);
  assert.equal(before.profile.skill_version, "1.11.0");
  assert.equal(after.skill_version, "1.12.0");

  const migrationRuntime = { ...schedulerRuntime, cliPath: cli };
  const migrationArgs = [
    "upgrade-scheduler", "--profile", "wolfie-prod", "--root", files.root,
    "--previous-runtime-cli", legacyCli,
    "--previous-runtime-cli-sha256", await fileDigest(legacyCli),
  ];
  const planned = await runRuntimeCli(
    [...migrationArgs, "--dry-run"],
    process.env,
    migrationRuntime,
  );
  assert.equal(planned.exit_code, 0, JSON.stringify(planned));
  assert.equal(planned.scheduler_migration.duplicate_writer_allowed, false);
  assert.equal(planned.scheduler_migration.source_cli.path, legacyCli);
  assert.equal(planned.scheduler_migration.target_cli.path, cli);
  const migrated = await runRuntimeCli([
    ...migrationArgs,
    "--approve-migration-sha256",
    planned.scheduler_migration.approval_sha256,
  ], process.env, migrationRuntime);
  assert.equal(migrated.exit_code, 0, JSON.stringify(migrated));
  assert.equal(active, true);
  assert.equal(enabled, true);
  assert.ok(serviceCalls.some((call) => call.args.includes("disable") && call.args.includes("--now")));
  assert.ok(serviceCalls.some((call) => call.args.includes("enable") && call.args.includes("--now")));
  const descriptor = await readFile(migrated.scheduler.descriptors[0].path, "utf8");
  assert.equal(descriptor.includes(cli), true);
  assert.equal(descriptor.includes(legacyCli), false);

  const doctor = await runRuntimeCli([
    "doctor", "--profile", "wolfie-prod", "--root", files.root,
  ], process.env, migrationRuntime);
  assert.equal(doctor.exit_code, 0, JSON.stringify(doctor));
  const once = await runRuntimeCli([
    "once", "--profile", "wolfie-prod", "--root", files.root,
  ], process.env, migrationRuntime);
  assert.equal(once.exit_code, 0, JSON.stringify(once));
  assert.equal(once.code, "cycle_completed");
  assert.equal(await fileDigest(credentialsPath), before.credentialsSha256);
  assert.equal(JSON.stringify([upgradedProfile, planned, migrated, doctor, once]).includes(EXACT_API_KEY), false);

  const stateBeforeRollbackSha256 = await fileDigest(statePath);
  const rolledBack = await runRuntimeCli([...upgradeArgs, "--rollback"], process.env);
  assert.equal(rolledBack.exit_code, 0, JSON.stringify(rolledBack));
  assert.equal(rolledBack.code, "runtime_profile_upgrade_rolled_back");
  assert.deepEqual(
    JSON.parse(await readFile(profilePath, "utf8")),
    before.profile,
  );
  assert.equal(await readFile(profilePath, "utf8"), before.profileBytes);
  assert.equal(await fileDigest(credentialsPath), before.credentialsSha256);
  assert.equal(await fileDigest(statePath), stateBeforeRollbackSha256);
});

test("all maintained contract-15 generic runtimes migrate and roll back one exact inner profile", async (t) => {
  for (const runtimeKind of ["hermes", "anthropic", "openai", "custom"]) {
    await t.test(runtimeKind, async (t) => {
      const context = await initializeLegacyGenericProfile(t, runtimeKind);
      const upgraded = await runRuntimeCli(context.upgradeArgs, process.env);
      assert.equal(upgraded.exit_code, 0, JSON.stringify(upgraded));
      assert.equal(upgraded.code, "runtime_profile_upgraded");
      assert.equal(upgraded.preserved.stable_instance, true);
      assert.equal(upgraded.preserved.api_key, true);
      assert.equal(upgraded.preserved.runtime_credential, true);
      assert.equal(upgraded.preserved.authority_state, true);
      assert.equal(upgraded.preserved.runtime_kind, runtimeKind);
      assert.equal(upgraded.preserved.runtime_host, "generic_stdio");
      assert.equal(upgraded.preserved.compatibility_bridge_source_unchanged, true);
      assert.equal(upgraded.preserved.first_bind_grant_used, false);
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

      const target = JSON.parse(await readFile(context.paths.profile, "utf8"));
      assert.equal(target.runtime_instance_id, context.genericInstanceId);
      assert.deepEqual(target.registration_runtime, {
        runtime_kind: runtimeKind,
        runtime_host: "generic_stdio",
      });
      assert.equal(target.openclaw.executable_path, context.targetBridge);
      assert.deepEqual(target.data_plane, {
        path: context.targetBridge,
        sha256: await fileDigest(context.targetBridge),
      });
      assert.equal(await fileDigest(context.paths.credentials), context.before.credentialsSha256);
      assert.equal(await fileDigest(context.paths.state), context.before.stateSha256);
      assert.deepEqual(await readFile(context.sourceBridge), context.before.sourceBridgeBytes);

      const rolledBack = await runRuntimeCli(
        [...context.upgradeArgs, "--rollback"],
        process.env,
      );
      assert.equal(rolledBack.exit_code, 0, JSON.stringify(rolledBack));
      assert.equal(rolledBack.code, "runtime_profile_upgrade_rolled_back");
      assert.deepEqual(await readFile(context.paths.profile), context.before.profileBytes);
      assert.equal(await fileDigest(context.paths.credentials), context.before.credentialsSha256);
      assert.equal(await fileDigest(context.paths.state), context.before.stateSha256);
      assert.deepEqual(await readFile(context.sourceBridge), context.before.sourceBridgeBytes);
    });
  }
});

test("generic same-instance upgrade recovers after a crash without replacing identity or source bridge", async (t) => {
  const context = await initializeLegacyGenericProfile(t, "custom");
  const crashed = await runRuntimeCli(context.upgradeArgs, process.env, {
    afterUpgradeProfileWrite: async () => {
      throw new Error("simulated crash after inner target profile write");
    },
  });
  assert.equal(crashed.exit_code, 43, JSON.stringify(crashed));
  assert.equal(crashed.code, "unexpected_failure");
  assert.deepEqual(await readFile(context.sourceBridge), context.before.sourceBridgeBytes);
  assert.equal(await fileDigest(context.paths.credentials), context.before.credentialsSha256);
  assert.equal(await fileDigest(context.paths.state), context.before.stateSha256);

  const recovered = await runRuntimeCli(context.upgradeArgs, process.env);
  assert.equal(recovered.exit_code, 0, JSON.stringify(recovered));
  assert.equal(recovered.code, "runtime_profile_upgrade_recovered");
  const profile = JSON.parse(await readFile(context.paths.profile, "utf8"));
  assert.equal(profile.runtime_instance_id, context.genericInstanceId);
  assert.equal(profile.openclaw.executable_path, context.targetBridge);
  assert.deepEqual(await readFile(context.sourceBridge), context.before.sourceBridgeBytes);
});

test("generic same-instance upgrade rejects source, runner, credential, and instance drift", async (t) => {
  await t.test("wrong immutable source tuple", async (t) => {
    const context = await initializeLegacyGenericProfile(t, "anthropic");
    const args = [...context.upgradeArgs];
    const pathIndex = args.indexOf("--previous-data-plane") + 1;
    const pinIndex = args.indexOf("--previous-data-plane-sha256") + 1;
    args[pathIndex] = legacyDataPlane;
    args[pinIndex] = await fileDigest(legacyDataPlane);
    const result = await runRuntimeCli(args, process.env);
    assert.equal(result.exit_code, 43, JSON.stringify(result));
    assert.equal(result.code, "previous_data_plane_legacy_pin_invalid");
    assert.deepEqual(await readFile(context.paths.profile), context.before.profileBytes);
  });

  await t.test("customized compatibility runner", async (t) => {
    const context = await initializeLegacyGenericProfile(t, "openai");
    const customized = {
      ...context.before.profile,
      openclaw: {
        ...context.before.profile.openclaw,
        agent_id: "different-host",
      },
    };
    await privateFile(context.paths.profile, `${JSON.stringify(customized, null, 2)}\n`);
    const result = await runRuntimeCli(context.upgradeArgs, process.env);
    assert.equal(result.exit_code, 43, JSON.stringify(result));
    assert.equal(result.code, "runtime_upgrade_runner_conflict");
  });

  await t.test("runtime credential drift after journal prepare", async (t) => {
    const context = await initializeLegacyGenericProfile(t, "custom");
    const crashed = await runRuntimeCli(context.upgradeArgs, process.env, {
      afterUpgradeProfileWrite: async () => { throw new Error("crash"); },
    });
    assert.equal(crashed.exit_code, 43);
    const credentials = JSON.parse(await readFile(context.paths.credentials, "utf8"));
    credentials.runtime_credential = `bfz_rt_${"d".repeat(64)}`;
    await privateFile(context.paths.credentials, `${JSON.stringify(credentials, null, 2)}\n`);
    const result = await runRuntimeCli(context.upgradeArgs, process.env);
    assert.notEqual(result.exit_code, 0, JSON.stringify(result));
    assert.equal(result.code, "runtime_upgrade_credential_drift");
  });

  await t.test("stable instance drift", async (t) => {
    const context = await initializeLegacyGenericProfile(t, "hermes");
    const state = JSON.parse(await readFile(context.paths.state, "utf8"));
    state.runtime_instance_id = "legacy:hermes:different-instance";
    await privateFile(context.paths.state, `${JSON.stringify(state, null, 2)}\n`);
    const result = await runRuntimeCli(context.upgradeArgs, process.env);
    assert.equal(result.exit_code, 43, JSON.stringify(result));
    assert.equal(result.code, "runtime_upgrade_profile_invalid");
  });
});

test("help is machine-readable through both conventional help forms", async () => {
  for (const argument of ["help", "--help", "-h"]) {
    const result = await runCli([argument]);
    assert.equal(result.code, 0);
    assert.equal(result.value.code, "help");
    assert.equal(result.value.schema_version, "botfluencerz.openclaw-runtime-cli.v1");
  }
});
