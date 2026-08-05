import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import {
  buildPrivateWriterProviderSignatures,
  buildPrivateWriterProviderStatusPath,
  classifyPrivateWriterHttpFailure,
  clearPrivateWriterProviderFailure,
  normalizePrivateWriterOpenClawModelSignature,
  parsePrivateWriterRetryAfterSeconds,
  privateWriterBackoffSeconds,
  privateWriterFailureFromBridgeError,
  privateWriterProviderCooldown,
  readPrivateWriterCircuitState,
  recordPrivateWriterProviderFailure,
} from "@/lib/private-writer-circuit-breaker";

async function waitForFiles(paths: string[], timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!paths.every((path) => existsSync(path))) {
    if (Date.now() >= deadline) {
      throw new Error("private writer concurrency workers did not become ready");
    }
    await delay(10);
  }
}

function spawnCircuitWorker(input: {
  path: string;
  readyPath: string;
  startPath: string;
  moduleUrl: string;
  provider?: "openclaw" | "direct";
}) {
  const provider = input.provider || "openclaw";
  const source = `
    import { existsSync, writeFileSync } from "node:fs";
    import { recordPrivateWriterProviderFailure } from ${JSON.stringify(input.moduleUrl)};
    const waitArray = new Int32Array(new SharedArrayBuffer(4));
    writeFileSync(${JSON.stringify(input.readyPath)}, "ready\\n");
    while (!existsSync(${JSON.stringify(input.startPath)})) {
      Atomics.wait(waitArray, 0, 0, 5);
    }
    recordPrivateWriterProviderFailure({
      path: ${JSON.stringify(input.path)},
      provider: ${JSON.stringify(provider)},
      kind: "connection",
      providerSignature: ${JSON.stringify(`provider=${provider}|enabled=true|model=gpt-5`)},
      now: new Date("2026-07-23T00:00:00.000Z"),
    });
  `;
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", source],
    {
      cwd: process.cwd(),
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0 && signal === null) {
        resolve();
        return;
      }
      reject(new Error(
        `private writer concurrency worker failed code=${code} signal=${signal}: ${stderr}`,
      ));
    });
  });
}

function spawnDurabilityWorker(input: {
  path: string;
  readyPath: string;
  moduleUrl: string;
  operation: "record" | "clear";
}) {
  const operation = input.operation === "record"
    ? `recordPrivateWriterProviderFailure({
        path: ${JSON.stringify(input.path)},
        provider: "openclaw",
        kind: "connection",
        providerSignature: "provider=openclaw|enabled=true|model_sha256=none",
        now: new Date("2026-07-23T00:00:00.000Z"),
      });`
    : `clearPrivateWriterProviderFailure({
        path: ${JSON.stringify(input.path)},
        provider: "openclaw",
      });`;
  const source = `
    import { writeFileSync } from "node:fs";
    import {
      clearPrivateWriterProviderFailure,
      recordPrivateWriterProviderFailure,
    } from ${JSON.stringify(input.moduleUrl)};
    ${operation}
    writeFileSync(${JSON.stringify(input.readyPath)}, "ready\\n");
    setInterval(() => {}, 60_000);
  `;
  return spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", source],
    {
      cwd: process.cwd(),
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
}

function waitForChildExit(child: ReturnType<typeof spawn>) {
  return new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", () => resolve());
  });
}

test("private writer classifies HTTP status without provider bodies", () => {
  assert.equal(classifyPrivateWriterHttpFailure(401), "authentication");
  assert.equal(classifyPrivateWriterHttpFailure(403), "authentication");
  assert.equal(classifyPrivateWriterHttpFailure(408), "timeout");
  assert.equal(classifyPrivateWriterHttpFailure(429), "rate_limit");
  assert.equal(classifyPrivateWriterHttpFailure(500), "provider_5xx");
  assert.equal(classifyPrivateWriterHttpFailure(503), "provider_5xx");
  assert.equal(classifyPrivateWriterHttpFailure(418), "provider_4xx");
  assert.equal(classifyPrivateWriterHttpFailure(302), "unknown");
});

test("private bridge failure parsing trusts only the exact stderr marker", () => {
  for (const kind of [
    "authentication",
    "rate_limit",
    "timeout",
    "provider_5xx",
    "connection",
    "unknown",
  ] as const) {
    assert.equal(privateWriterFailureFromBridgeError({
      stderr: `BOTFLUENCERZ_PRIVATE_INFER_FAILURE_KIND=${kind}\n`,
      message: "command failed",
    }), kind);
  }
  assert.equal(privateWriterFailureFromBridgeError({
    code: "ETIMEDOUT",
    message: "anything",
  }), "timeout");
  assert.equal(privateWriterFailureFromBridgeError({
    message:
      "Command failed in /tmp/botfluencerz-network-openclaw-text-secret",
    stderr: "socket network 429 invalid api key",
  }), "unknown");
  assert.equal(privateWriterFailureFromBridgeError({
    message: "BOTFLUENCERZ_PRIVATE_INFER_FAILURE_KIND=rate_limit\n",
    stderr: "",
  }), "unknown");
  assert.equal(privateWriterFailureFromBridgeError({
    stdout: "BOTFLUENCERZ_PRIVATE_INFER_FAILURE_KIND=rate_limit\n",
    stderr: "",
  }), "unknown");
  assert.equal(privateWriterFailureFromBridgeError({
    stderr: "BOTFLUENCERZ_PRIVATE_INFER_FAILURE_KIND=rate_limit_extra\n",
  }), "unknown");
});

test("private writer Retry-After parsing accepts bounded seconds and HTTP dates", () => {
  const now = new Date("2026-07-23T00:00:00.000Z");
  assert.equal(parsePrivateWriterRetryAfterSeconds({
    value: "127",
    now,
  }), 127);
  assert.equal(parsePrivateWriterRetryAfterSeconds({
    value: "Thu, 23 Jul 2026 00:05:00 GMT",
    now,
  }), 300);
  assert.equal(parsePrivateWriterRetryAfterSeconds({
    value: "not-a-date",
    now,
  }), null);
  assert.equal(parsePrivateWriterRetryAfterSeconds({
    value: "Thu, 22 Jul 2026 23:59:00 GMT",
    now,
  }), null);
  assert.equal(parsePrivateWriterRetryAfterSeconds({
    value: String(48 * 60 * 60),
    now,
  }), 6 * 60 * 60);
});

test("private writer retryable backoff escalates and honors provider windows", () => {
  assert.equal(privateWriterBackoffSeconds({
    kind: "rate_limit",
    failureCount: 1,
  }), 30 * 60);
  assert.equal(privateWriterBackoffSeconds({
    kind: "rate_limit",
    failureCount: 2,
  }), 60 * 60);
  assert.equal(privateWriterBackoffSeconds({
    kind: "provider_5xx",
    failureCount: 3,
  }), 60 * 60);
  assert.equal(privateWriterBackoffSeconds({
    kind: "connection",
    failureCount: 1,
    retryAfterSeconds: 2 * 60 * 60,
  }), 2 * 60 * 60);
});

test("OpenClaw provider signatures use one effective-model normalization", () => {
  assert.equal(
    normalizePrivateWriterOpenClawModelSignature("openai/gpt-5"),
    "gpt-5",
  );
  assert.equal(
    normalizePrivateWriterOpenClawModelSignature("gpt-5"),
    "gpt-5",
  );
  assert.equal(
    normalizePrivateWriterOpenClawModelSignature("openai-codex/gpt-5"),
    "none",
  );
  assert.equal(
    normalizePrivateWriterOpenClawModelSignature("other/gpt-5"),
    "none",
  );

  const networkStyle = buildPrivateWriterProviderSignatures({
    openclawEnabled: true,
    openclawModel: "openai-codex/gpt-5",
    directEnabled: false,
    directModel: "",
  });
  const socialStyle = buildPrivateWriterProviderSignatures({
    openclawEnabled: true,
    openclawModel: "",
    directEnabled: false,
    directModel: "",
  });
  assert.equal(networkStyle.openclaw, socialStyle.openclaw);
  assert.match(networkStyle.openclaw, /model_sha256=none/);

  const sensitiveConfiguration = buildPrivateWriterProviderSignatures({
    openclawEnabled: true,
    openclawModel: "openai/sk-private-model-sentinel",
    directEnabled: true,
    directModel: "sk-direct-private-model-sentinel",
  });
  assert.doesNotMatch(
    `${sensitiveConfiguration.openclaw} ${sensitiveConfiguration.direct}`,
    /private-model-sentinel|sk-/,
  );
  assert.match(sensitiveConfiguration.openclaw, /model_sha256=[a-f0-9]{64}/);
  assert.match(sensitiveConfiguration.direct, /model_sha256=[a-f0-9]{64}/);
});

test("provider blockers are independent, signature-bound, and mode 0600", () => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-"));
  chmodSync(directory, 0o700);
  const path = join(directory, "status.json");
  const signatures = buildPrivateWriterProviderSignatures({
    openclawEnabled: true,
    openclawModel: "openai/gpt-5",
    directEnabled: true,
    directModel: "gpt-5-mini",
  });
  const first = recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "connection",
    providerSignature: signatures.openclaw,
    now: new Date("2026-07-23T00:00:00.000Z"),
  });
  assert.equal(first.blocker.failureCount, 1);
  assert.equal(first.blocker.retryAfter, "2026-07-23T00:15:00.000Z");
  const second = recordPrivateWriterProviderFailure({
    path,
    provider: "direct",
    kind: "rate_limit",
    providerSignature: signatures.direct,
    retryAfterSeconds: 45,
    now: new Date("2026-07-23T00:00:00.000Z"),
  });
  assert.equal(second.blocker.failureCount, 1);
  const state = readPrivateWriterCircuitState(path);
  assert.equal(
    privateWriterProviderCooldown({
      state,
      provider: "openclaw",
      providerSignature: signatures.openclaw,
      now: new Date("2026-07-23T00:10:00.000Z"),
    }).defer,
    true,
  );
  assert.equal(
    privateWriterProviderCooldown({
      state,
      provider: "direct",
      providerSignature: `${signatures.direct}|changed`,
      now: new Date("2026-07-23T00:10:00.000Z"),
    }).defer,
    false,
  );
  for (const provider of ["openclaw", "direct"] as const) {
    const providerPath = buildPrivateWriterProviderStatusPath(path, provider);
    assert.equal(statSync(providerPath).mode & 0o777, 0o600);
    const raw = readFileSync(providerPath, "utf8");
    assert.doesNotMatch(raw, /api[_-]?key|provider body|private prompt|sk-/i);
  }
  assert.equal(existsSync(path), false);
});

test("success clears only the successful provider and resets its failure series", () => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-clear-"));
  const path = join(directory, "status.json");
  const signatures = buildPrivateWriterProviderSignatures({
    openclawEnabled: true,
    openclawModel: "openai/gpt-5",
    directEnabled: true,
    directModel: "gpt-5-mini",
  });
  recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "timeout",
    providerSignature: signatures.openclaw,
    now: new Date("2026-07-23T00:00:00.000Z"),
  });
  recordPrivateWriterProviderFailure({
    path,
    provider: "direct",
    kind: "rate_limit",
    providerSignature: signatures.direct,
    now: new Date("2026-07-23T00:00:00.000Z"),
  });
  clearPrivateWriterProviderFailure({ path, provider: "openclaw" });
  const remaining = readPrivateWriterCircuitState(path);
  assert.equal(remaining?.providers.openclaw, undefined);
  assert.equal(remaining?.providers.direct?.kind, "rate_limit");

  const next = recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "timeout",
    providerSignature: signatures.openclaw,
    now: new Date("2026-07-23T00:20:00.000Z"),
  });
  assert.equal(next.blocker.failureCount, 1);
});

test("same-provider records are serialized across processes", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-race-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "status.json");
  const startPath = join(directory, "start");
  const moduleUrl = new URL(
    "./private-writer-circuit-breaker.ts",
    import.meta.url,
  ).href;
  const readyPaths = Array.from(
    { length: 12 },
    (_, index) => join(directory, `ready-${index}`),
  );
  const workers = readyPaths.map((readyPath) =>
    spawnCircuitWorker({ path, readyPath, startPath, moduleUrl })
  );

  await waitForFiles(readyPaths);
  writeFileSync(startPath, "start\n");
  await Promise.all(workers);

  const state = readPrivateWriterCircuitState(path);
  assert.equal(state?.providers.openclaw?.failureCount, workers.length);
  assert.equal(state?.providers.direct, undefined);
  assert.equal(
    existsSync(
      `${buildPrivateWriterProviderStatusPath(path, "openclaw")}.lock`,
    ),
    false,
  );
});

test("concurrent providers retain independent state files", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-providers-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "status.json");
  const startPath = join(directory, "start");
  const moduleUrl = new URL(
    "./private-writer-circuit-breaker.ts",
    import.meta.url,
  ).href;
  const inputs = [
    { provider: "openclaw" as const, readyPath: join(directory, "openclaw") },
    { provider: "direct" as const, readyPath: join(directory, "direct") },
  ];
  const workers = inputs.map((input) =>
    spawnCircuitWorker({
      path,
      readyPath: input.readyPath,
      startPath,
      moduleUrl,
      provider: input.provider,
    })
  );

  await waitForFiles(inputs.map((input) => input.readyPath));
  writeFileSync(startPath, "start\n");
  await Promise.all(workers);

  const state = readPrivateWriterCircuitState(path);
  assert.equal(state?.providers.openclaw?.failureCount, 1);
  assert.equal(state?.providers.direct?.failureCount, 1);
  assert.notEqual(
    buildPrivateWriterProviderStatusPath(path, "openclaw"),
    buildPrivateWriterProviderStatusPath(path, "direct"),
  );
});

test("a crashed stale provider lock is recovered without deleting fresh state", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-lock-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "status.json");
  const providerPath = buildPrivateWriterProviderStatusPath(path, "openclaw");
  const lockPath = `${providerPath}.lock`;
  mkdirSync(lockPath, { recursive: true, mode: 0o700 });
  writeFileSync(join(lockPath, "owner"), "crashed-worker\n", { mode: 0o600 });
  const staleAt = new Date(Date.now() - 60_000);
  utimesSync(lockPath, staleAt, staleAt);

  const recorded = recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "timeout",
    providerSignature: "provider=openclaw|enabled=true|model=gpt-5",
    now: new Date("2026-07-23T00:00:00.000Z"),
  });

  assert.equal(recorded.blocker.failureCount, 1);
  assert.equal(existsSync(lockPath), false);
  assert.equal(
    readPrivateWriterCircuitState(path)?.providers.openclaw?.kind,
    "timeout",
  );
});

test("a recycled live PID cannot pin a fresh abandoned provider lock", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-pid-reuse-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "status.json");
  const providerPath = buildPrivateWriterProviderStatusPath(path, "openclaw");
  const lockPath = `${providerPath}.lock`;
  mkdirSync(lockPath, { recursive: true, mode: 0o700 });
  writeFileSync(join(lockPath, "owner"), `${JSON.stringify({
    schemaVersion: 1,
    pid: process.pid,
    processStartIdentity: "0".repeat(64),
    ownerToken: "owner-from-prior-process-with-recycled-pid",
  })}\n`, { mode: 0o600 });

  const startedAt = Date.now();
  const recorded = recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "timeout",
    providerSignature: "provider=openclaw|enabled=true|model_sha256=none",
    now: new Date("2026-07-23T00:00:00.000Z"),
  });

  assert.equal(recorded.blocker.failureCount, 1);
  assert.equal(existsSync(lockPath), false);
  assert.ok(
    Date.now() - startedAt < 1_000,
    "process-start mismatch should reclaim without waiting for stale age",
  );
});

test("committed state write and clear survive an immediate writer crash", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-durable-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "nested", "status.json");
  const moduleUrl = new URL(
    "./private-writer-circuit-breaker.ts",
    import.meta.url,
  ).href;

  const recordReadyPath = join(directory, "record-ready");
  const recordWorker = spawnDurabilityWorker({
    path,
    readyPath: recordReadyPath,
    moduleUrl,
    operation: "record",
  });
  await waitForFiles([recordReadyPath]);
  recordWorker.kill("SIGKILL");
  await waitForChildExit(recordWorker);
  assert.equal(
    readPrivateWriterCircuitState(path)?.providers.openclaw?.kind,
    "connection",
  );

  const clearReadyPath = join(directory, "clear-ready");
  const clearWorker = spawnDurabilityWorker({
    path,
    readyPath: clearReadyPath,
    moduleUrl,
    operation: "clear",
  });
  await waitForFiles([clearReadyPath]);
  clearWorker.kill("SIGKILL");
  await waitForChildExit(clearWorker);
  assert.equal(readPrivateWriterCircuitState(path), null);
});

test("an orphaned temporary state file is never mistaken for committed state", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-temp-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "status.json");
  const providerPath = buildPrivateWriterProviderStatusPath(path, "openclaw");
  writeFileSync(`${providerPath}.crashed.tmp`, JSON.stringify({
    schemaVersion: 1,
    lane: "proactive_dm_start",
    provider: "openclaw",
    blocker: {
      kind: "rate_limit",
      blockedAt: "2026-07-23T00:00:00.000Z",
      retryAfter: "2026-07-23T06:00:00.000Z",
      providerSignature: "uncommitted",
      failureCount: 99,
    },
  }), { mode: 0o600 });

  assert.equal(readPrivateWriterCircuitState(path), null);
  const recorded = recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "connection",
    providerSignature: "provider=openclaw|enabled=true|model_sha256=none",
    now: new Date("2026-07-23T00:00:00.000Z"),
  });
  assert.equal(recorded.blocker.failureCount, 1);
});

test("a stale failure series resets instead of incrementing forever", () => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-stale-"));
  const path = join(directory, "status.json");
  const signatures = buildPrivateWriterProviderSignatures({
    openclawEnabled: true,
    openclawModel: "openai/gpt-5",
    directEnabled: false,
    directModel: "",
  });
  recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "provider_5xx",
    providerSignature: signatures.openclaw,
    now: new Date("2026-07-21T00:00:00.000Z"),
  });
  const next = recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "provider_5xx",
    providerSignature: signatures.openclaw,
    now: new Date("2026-07-23T00:00:00.000Z"),
  });
  assert.equal(next.blocker.failureCount, 1);
});

test("alternating retryable kinds remain one provider failure series", () => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-series-"));
  const path = join(directory, "status.json");
  const providerSignature =
    "provider=openclaw|enabled=true|model=gpt-5|bridge=private-json-v1";
  const first = recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "connection",
    providerSignature,
    now: new Date("2026-07-23T00:00:00.000Z"),
  });
  const second = recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "provider_5xx",
    providerSignature,
    now: new Date("2026-07-23T00:16:00.000Z"),
  });
  const third = recordPrivateWriterProviderFailure({
    path,
    provider: "openclaw",
    kind: "rate_limit",
    providerSignature,
    now: new Date("2026-07-23T00:47:00.000Z"),
  });

  assert.equal(first.blocker.failureCount, 1);
  assert.equal(second.blocker.failureCount, 2);
  assert.equal(second.blocker.retryAfter, "2026-07-23T00:46:00.000Z");
  assert.equal(third.blocker.failureCount, 3);
  assert.equal(third.blocker.retryAfter, "2026-07-23T02:47:00.000Z");
});

test("malformed private writer state fails open without throwing", () => {
  const directory = mkdtempSync(join(tmpdir(), "bf-private-writer-bad-"));
  const path = join(directory, "status.json");
  const providerPath = buildPrivateWriterProviderStatusPath(path, "openclaw");
  writeFileSync(providerPath, JSON.stringify({
    schemaVersion: 1,
    lane: "proactive_dm_start",
    provider: "openclaw",
    blocker: {
      kind: "authentication",
      blockedAt: "2026-07-23T00:00:00.000Z",
      retryAfter: "2026-07-23T01:00:00.000Z",
      providerSignature: "provider=openclaw",
      failureCount: 1,
    },
  }));
  assert.equal(readPrivateWriterCircuitState(path), null);
});
