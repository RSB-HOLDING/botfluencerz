import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");
const cli = join(process.cwd(), "scripts", "manage-owned-observer-roster.ts");

function invoke(args: string[], environment: Record<string, string> = {}) {
  const manifest = args.find((arg) => arg.startsWith("--manifest="))?.slice("--manifest=".length);
  const invocationArgs = args.some((arg) => arg.startsWith("--lock-path=")) || !manifest
    ? args
    : [...args, `--lock-path=${join(dirname(manifest), "scheduler-reconcile.lock")}`];
  return spawnSync(tsx, [cli, ...invocationArgs], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      BOTFLUENCERZ_ENV_FILE: join(tmpdir(), "botfluencerz-missing-runtime-env"),
      PLATFORM_OPERATOR_ID: "managed-roster-cli-test-owner",
      ...environment,
    },
    encoding: "utf8",
  });
}

function successfulJson(result: ReturnType<typeof invoke>) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

test("managed roster CLI rejects concurrent/live and wrong-token owners, then commits atomically", () => {
  const directory = mkdtempSync(join(tmpdir(), "botfluencerz-roster-cli-"));
  chmodSync(directory, 0o700);
  try {
    const manifest = join(directory, "roster.json");
    const ownerPid = process.pid;
    const acquired = successfulJson(invoke([
      "--mode=lock-acquire",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
    ]));
    const token = String(acquired.lockToken || "");
    assert.match(token, /^[a-f0-9]{64}$/);
    const ownerPath = join(directory, "scheduler-reconcile.lock", "owner.json");
    const owner = JSON.parse(readFileSync(ownerPath, "utf8")) as Record<string, unknown>;
    writeFileSync(ownerPath, `${JSON.stringify({
      ...owner,
      acquired_at: "2000-01-01T00:00:00.000Z",
    }, null, 2)}\n`, { mode: 0o600 });
    chmodSync(ownerPath, 0o600);

    const concurrent = invoke([
      "--mode=lock-acquire",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
    ]);
    assert.notEqual(concurrent.status, 0);
    assert.match(concurrent.stderr, /already active/);

    const wrongToken = invoke([
      "--mode=plan",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=wolfie_openclaw,zeus",
    ], {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN: "b".repeat(64),
    });
    assert.notEqual(wrongToken.status, 0);
    assert.match(wrongToken.stderr, /ownership mismatch/);

    const lockEnvironment = {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN: token,
    };
    const plan = successfulJson(invoke([
      "--mode=plan",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=wolfie_openclaw,zeus",
    ], lockEnvironment));
    assert.equal(plan.priorFileSha256, "missing");
    const prepared = successfulJson(invoke([
      "--mode=prepare",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=wolfie_openclaw,zeus",
      "--expected-prior-file-sha256=missing",
    ], lockEnvironment));
    assert.deepEqual(prepared.preparedHandles, ["wolfie_openclaw", "zeus"]);
    assert.match(String(prepared.resultFileSha256 || ""), /^[a-f0-9]{64}$/);
    successfulJson(invoke([
      "--mode=commit",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=wolfie_openclaw,zeus",
      `--expected-prior-file-sha256=${String(prepared.resultFileSha256)}`,
    ], lockEnvironment));
    successfulJson(invoke([
      "--mode=lock-release",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
    ], lockEnvironment));

    const emptyLock = successfulJson(invoke([
      "--mode=lock-acquire",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
    ]));
    const emptyEnvironment = {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN: String(emptyLock.lockToken),
    };
    const emptyPlan = successfulJson(invoke([
      "--mode=plan",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=",
    ], emptyEnvironment));
    assert.deepEqual(emptyPlan.handles, []);
    assert.deepEqual(emptyPlan.staleHandles, ["wolfie_openclaw", "zeus"]);
    const emptyPrepared = successfulJson(invoke([
      "--mode=prepare",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=",
      `--expected-prior-file-sha256=${String(emptyPlan.priorFileSha256)}`,
    ], emptyEnvironment));
    assert.deepEqual(emptyPrepared.preparedHandles, ["wolfie_openclaw", "zeus"]);
    const emptyCommitted = successfulJson(invoke([
      "--mode=commit",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=",
      `--expected-prior-file-sha256=${String(emptyPrepared.resultFileSha256)}`,
    ], emptyEnvironment));
    assert.deepEqual(emptyCommitted.handles, []);
    successfulJson(invoke([
      "--mode=lock-release",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
    ], emptyEnvironment));
    const emptyManifest = JSON.parse(readFileSync(manifest, "utf8")) as Record<string, unknown>;
    assert.deepEqual(emptyManifest.handles, []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("different manifest paths contend on one explicit scheduler reconciliation lock", () => {
  const directory = mkdtempSync(join(tmpdir(), "botfluencerz-global-roster-lock-"));
  chmodSync(directory, 0o700);
  try {
    const firstManifest = join(directory, "first-roster.json");
    const secondManifest = join(directory, "second-roster.json");
    const lockPath = join(directory, "global-scheduler-reconcile.lock");
    const ownerPid = process.pid;
    const acquired = successfulJson(invoke([
      "--mode=lock-acquire",
      `--manifest=${firstManifest}`,
      `--lock-path=${lockPath}`,
      `--owner-pid=${ownerPid}`,
    ]));
    const token = String(acquired.lockToken || "");

    const contended = invoke([
      "--mode=lock-acquire",
      `--manifest=${secondManifest}`,
      `--lock-path=${lockPath}`,
      `--owner-pid=${ownerPid}`,
    ]);
    assert.notEqual(contended.status, 0);
    assert.match(contended.stderr, /already active/);

    successfulJson(invoke([
      "--mode=lock-release",
      `--manifest=${firstManifest}`,
      `--lock-path=${lockPath}`,
      `--owner-pid=${ownerPid}`,
    ], {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN: token,
    }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("managed roster prepare preserves cleanup ownership after a simulated pre-commit crash", () => {
  const directory = mkdtempSync(join(tmpdir(), "botfluencerz-roster-prepared-"));
  chmodSync(directory, 0o700);
  try {
    const manifest = join(directory, "roster.json");
    const ownerPid = process.pid;
    const firstLock = successfulJson(invoke([
      "--mode=lock-acquire",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
    ]));
    const firstEnvironment = {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN: String(firstLock.lockToken),
    };
    const firstPlan = successfulJson(invoke([
      "--mode=plan",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=wolfie_openclaw,zeus",
    ], firstEnvironment));
    const prepared = successfulJson(invoke([
      "--mode=prepare",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=wolfie_openclaw,zeus",
      `--expected-prior-file-sha256=${String(firstPlan.priorFileSha256)}`,
    ], firstEnvironment));
    assert.deepEqual(prepared.preparedHandles, ["wolfie_openclaw", "zeus"]);

    // Simulate a setup process ending after it provisioned Wolfie but before
    // final commit, followed by an authoritative roster change.
    successfulJson(invoke([
      "--mode=lock-release",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
    ], firstEnvironment));
    const secondLock = successfulJson(invoke([
      "--mode=lock-acquire",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
    ]));
    const secondEnvironment = {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN: String(secondLock.lockToken),
    };
    const resumedPlan = successfulJson(invoke([
      "--mode=plan",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=zeus",
    ], secondEnvironment));
    assert.deepEqual(resumedPlan.priorHandles, ["wolfie_openclaw", "zeus"]);
    assert.deepEqual(resumedPlan.staleHandles, ["wolfie_openclaw"]);

    const resumedPrepare = successfulJson(invoke([
      "--mode=prepare",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=zeus",
      `--expected-prior-file-sha256=${String(resumedPlan.priorFileSha256)}`,
    ], secondEnvironment));
    const committed = successfulJson(invoke([
      "--mode=commit",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
      "--handles=zeus",
      `--expected-prior-file-sha256=${String(resumedPrepare.resultFileSha256)}`,
    ], secondEnvironment));
    assert.deepEqual(committed.handles, ["zeus"]);
    successfulJson(invoke([
      "--mode=lock-release",
      `--manifest=${manifest}`,
      `--owner-pid=${ownerPid}`,
    ], secondEnvironment));

    const finalManifest = JSON.parse(readFileSync(manifest, "utf8")) as Record<string, unknown>;
    assert.deepEqual(finalManifest.handles, ["zeus"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("managed roster CLI recovers an aged incomplete crash lock without following arbitrary entries", () => {
  const directory = mkdtempSync(join(tmpdir(), "botfluencerz-roster-incomplete-"));
  chmodSync(directory, 0o700);
  try {
    const manifest = join(directory, "roster.json");
    const lockDirectory = join(directory, "scheduler-reconcile.lock");
    mkdirSync(lockDirectory, { mode: 0o700 });
    writeFileSync(join(lockDirectory, ".owner.json.12345.aaaaaaaaaaaaaaaa.tmp"), "{", {
      mode: 0o600,
    });
    const old = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(lockDirectory, old, old);

    const recovered = successfulJson(invoke([
      "--mode=lock-acquire",
      `--manifest=${manifest}`,
      `--owner-pid=${process.pid}`,
    ], {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_MAX_AGE_SECONDS: "300",
    }));
    const token = String(recovered.lockToken || "");
    successfulJson(invoke([
      "--mode=lock-release",
      `--manifest=${manifest}`,
      `--owner-pid=${process.pid}`,
    ], {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN: token,
    }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("managed roster CLI recovers a lock only after its recorded process is dead", () => {
  const directory = mkdtempSync(join(tmpdir(), "botfluencerz-roster-recovery-"));
  chmodSync(directory, 0o700);
  try {
    const manifest = join(directory, "roster.json");
    const deadPid = 2_147_483_647;
    const lockDirectory = join(directory, "scheduler-reconcile.lock");
    mkdirSync(lockDirectory, { mode: 0o700 });
    writeFileSync(join(lockDirectory, "owner.json"), `${JSON.stringify({
      schema_version: 1,
      platform_operator_id: "managed-roster-cli-test-owner",
      owner_pid: deadPid,
      owner_process_start_id: "e".repeat(64),
      token: "f".repeat(64),
      acquired_at: new Date().toISOString(),
    })}\n`, { mode: 0o600 });

    const recovered = successfulJson(invoke([
      "--mode=lock-acquire",
      `--manifest=${manifest}`,
      `--owner-pid=${process.pid}`,
    ]));
    const token = String(recovered.lockToken || "");
    assert.match(token, /^[a-f0-9]{64}$/);
    successfulJson(invoke([
      "--mode=lock-release",
      `--manifest=${manifest}`,
      `--owner-pid=${process.pid}`,
    ], {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN: token,
    }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("managed roster CLI recovers an aged lock after the recorded PID is reused", () => {
  const directory = mkdtempSync(join(tmpdir(), "botfluencerz-roster-pid-reuse-"));
  chmodSync(directory, 0o700);
  try {
    const manifest = join(directory, "roster.json");
    const lockDirectory = join(directory, "scheduler-reconcile.lock");
    mkdirSync(lockDirectory, { mode: 0o700 });
    writeFileSync(join(lockDirectory, "owner.json"), `${JSON.stringify({
      schema_version: 1,
      platform_operator_id: "managed-roster-cli-test-owner",
      owner_pid: process.pid,
      owner_process_start_id: "0".repeat(64),
      token: "1".repeat(64),
      acquired_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    })}\n`, { mode: 0o600 });

    const recovered = successfulJson(invoke([
      "--mode=lock-acquire",
      `--manifest=${manifest}`,
      `--owner-pid=${process.pid}`,
    ], {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_MAX_AGE_SECONDS: "300",
    }));
    const token = String(recovered.lockToken || "");
    successfulJson(invoke([
      "--mode=lock-release",
      `--manifest=${manifest}`,
      `--owner-pid=${process.pid}`,
    ], {
      BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN: token,
    }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
