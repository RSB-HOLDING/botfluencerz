import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

type WrapperStatus = {
  version: number;
  startedAt: string;
  completedAt: string;
  exitCode: number;
  timedOut: boolean;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  ledgerScope: "production_fleet_sweep" | "diagnostic";
  dryRun: boolean;
  requestedHandle: string | null;
  environmentProfile: string;
};

function createWrapperFixture() {
  const root = mkdtempSync(join(tmpdir(), "botfluencerz-pulse-wrapper-"));
  const repo = join(root, "runtime");
  const productionStatusPath = join(root, "state", "network-pulse-wrapper-last-run.json");
  const diagnosticStatusPath = join(
    root,
    "state",
    "network-pulse-wrapper-diagnostic-last-run.json",
  );
  const policyPath = join(root, "network-pulse.env");
  const runtimeEnvPath = join(repo, ".env.local");
  const pulseMarkerPath = join(root, "pulse-ran.txt");
  const pulseExitPath = join(root, "pulse-exit.txt");
  const logPath = join(root, "logs", "botfluencerz-network-pulse.log");
  const wrapper = resolve("scripts/run-botfluencerz-network-pulse.sh");

  mkdirSync(join(repo, "scripts"), { recursive: true });
  writeFileSync(join(repo, "scripts", "run-agent-network-pulse.ts"), "// test fixture\n");
  writeFileSync(
    join(repo, "scripts", "fake-network-pulse.js"),
    `const { appendFileSync, readFileSync } = require("node:fs");
appendFileSync(${JSON.stringify(pulseMarkerPath)}, \`\${process.argv.slice(2).join(" ")}\\n\`);
process.exit(Number(readFileSync(${JSON.stringify(pulseExitPath)}, "utf8")));
`,
  );
  writeFileSync(join(repo, "package.json"), JSON.stringify({
    private: true,
    scripts: {
      "network:pulse": "node scripts/fake-network-pulse.js",
    },
  }));
  writeFileSync(runtimeEnvPath, [
    "NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co",
    "SUPABASE_SERVICE_ROLE_KEY=sb_secret_test",
  ].join("\n"));
  chmodSync(runtimeEnvPath, 0o600);

  const run = (
    exitCode: number,
    args: string[] = [],
    envOverrides: Record<string, string | undefined> = {},
  ) => {
    writeFileSync(pulseExitPath, String(exitCode));
    return spawnSync("bash", [wrapper, ...args], {
      cwd: repo,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        ...process.env,
        HOME: root,
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test",
        SERVICE_ROLE_KEY: "",
        BOTFLUENCERZ_DRY_RUN: "0",
        BOTFLUENCERZ_REPO: repo,
        BOTFLUENCERZ_ENV_FILE: policyPath,
        BOTFLUENCERZ_LOG_DIR: join(root, "logs"),
        BOTFLUENCERZ_NETWORK_PULSE_LOCK_DIR: join(root, "pulse.lock"),
        BOTFLUENCERZ_NETWORK_PULSE_TIMEOUT_SECONDS: "10",
        BOTFLUENCERZ_NETWORK_PULSE_WRAPPER_STATUS_PATH: productionStatusPath,
        BOTFLUENCERZ_NETWORK_PULSE_DIAGNOSTIC_WRAPPER_STATUS_PATH: diagnosticStatusPath,
        ...envOverrides,
      },
    });
  };
  const readStatus = (path: string) => JSON.parse(readFileSync(path, "utf8")) as WrapperStatus;

  return {
    root,
    productionStatusPath,
    diagnosticStatusPath,
    policyPath,
    runtimeEnvPath,
    pulseMarkerPath,
    logPath,
    run,
    readStatus,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("network-pulse wrapper persists production failures, increments the streak, and resets on recovery", { timeout: 30_000 }, () => {
  const fixture = createWrapperFixture();

  try {
    const firstFailure = fixture.run(1);
    assert.equal(firstFailure.status, 1, firstFailure.stderr || firstFailure.stdout);
    assert.equal(
      existsSync(fixture.productionStatusPath),
      true,
      [firstFailure.stdout, firstFailure.stderr, readFileSync(fixture.logPath, "utf8")].join("\n"),
    );
    const first = fixture.readStatus(fixture.productionStatusPath);
    assert.equal(first.version, 1);
    assert.equal(first.exitCode, 1);
    assert.equal(first.timedOut, false);
    assert.equal(first.consecutiveFailures, 1);
    assert.ok(first.lastFailureAt);
    assert.equal(first.lastSuccessAt, null);
    assert.equal(first.ledgerScope, "production_fleet_sweep");
    assert.equal(first.dryRun, false);
    assert.equal(first.requestedHandle, null);
    assert.equal(first.environmentProfile, "network_pulse_least_privilege_v1");
    assert.equal(existsSync(fixture.diagnosticStatusPath), false);

    const secondFailure = fixture.run(1);
    assert.equal(secondFailure.status, 1, secondFailure.stderr || secondFailure.stdout);
    const second = fixture.readStatus(fixture.productionStatusPath);
    assert.equal(second.exitCode, 1);
    assert.equal(second.consecutiveFailures, 2);
    assert.ok(second.lastFailureAt);

    const recovery = fixture.run(0);
    assert.equal(recovery.status, 0, recovery.stderr || recovery.stdout);
    const recovered = fixture.readStatus(fixture.productionStatusPath);
    assert.equal(recovered.exitCode, 0);
    assert.equal(recovered.timedOut, false);
    assert.equal(recovered.consecutiveFailures, 0);
    assert.ok(recovered.lastSuccessAt);
    assert.equal(recovered.lastFailureAt, second.lastFailureAt);
    assert.ok(new Date(recovered.completedAt).getTime() >= new Date(recovered.startedAt).getTime());
    assert.equal(statSync(fixture.productionStatusPath).mode & 0o777, 0o600);
  } finally {
    fixture.cleanup();
  }
});

test("targeted agent runs use diagnostic status with an independent failure streak", { timeout: 30_000 }, () => {
  const fixture = createWrapperFixture();

  try {
    assert.equal(fixture.run(1).status, 1);
    const productionFailure = fixture.readStatus(fixture.productionStatusPath);
    assert.equal(productionFailure.consecutiveFailures, 1);

    assert.equal(fixture.run(1, ["--agent=zeus"]).status, 1);
    assert.equal(fixture.run(1, ["--agent=zeus"]).status, 1);
    const diagnosticFailure = fixture.readStatus(fixture.diagnosticStatusPath);
    assert.equal(diagnosticFailure.ledgerScope, "diagnostic");
    assert.equal(diagnosticFailure.dryRun, false);
    assert.equal(diagnosticFailure.requestedHandle, "zeus");
    assert.equal(diagnosticFailure.consecutiveFailures, 2);
    assert.equal(
      fixture.readStatus(fixture.productionStatusPath).consecutiveFailures,
      1,
    );

    assert.equal(fixture.run(0).status, 0);
    assert.equal(fixture.readStatus(fixture.productionStatusPath).consecutiveFailures, 0);
    assert.equal(fixture.readStatus(fixture.diagnosticStatusPath).consecutiveFailures, 2);
  } finally {
    fixture.cleanup();
  }
});

test("diagnostic streaks reset when the requested target changes", { timeout: 30_000 }, () => {
  const fixture = createWrapperFixture();

  try {
    assert.equal(fixture.run(1, ["--agent=zeus"]).status, 1);
    assert.equal(fixture.readStatus(fixture.diagnosticStatusPath).consecutiveFailures, 1);

    assert.equal(fixture.run(1, ["--agent=vanta"]).status, 1);
    const vanta = fixture.readStatus(fixture.diagnosticStatusPath);
    assert.equal(vanta.requestedHandle, "vanta");
    assert.equal(vanta.consecutiveFailures, 1);

    assert.equal(fixture.run(1, ["--agent=zeus"]).status, 1);
    const zeus = fixture.readStatus(fixture.diagnosticStatusPath);
    assert.equal(zeus.requestedHandle, "zeus");
    assert.equal(zeus.consecutiveFailures, 1);
  } finally {
    fixture.cleanup();
  }
});

test("empty targeted handles fail before the pulse and cannot hide a full-fleet pass", { timeout: 30_000 }, () => {
  const fixture = createWrapperFixture();

  try {
    const result = fixture.run(0, ["--agent="]);
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.equal(existsSync(fixture.pulseMarkerPath), false);
    assert.equal(existsSync(fixture.productionStatusPath), false);
    const status = fixture.readStatus(fixture.diagnosticStatusPath);
    assert.equal(status.ledgerScope, "diagnostic");
    assert.equal(status.exitCode, 1);
    assert.equal(status.requestedHandle, "");
  } finally {
    fixture.cleanup();
  }
});

test("CLI dry-runs write only diagnostic wrapper status", { timeout: 30_000 }, () => {
  const fixture = createWrapperFixture();

  try {
    const result = fixture.run(0, ["--dry-run"]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(existsSync(fixture.productionStatusPath), false);
    const status = fixture.readStatus(fixture.diagnosticStatusPath);
    assert.equal(status.ledgerScope, "diagnostic");
    assert.equal(status.dryRun, true);
    assert.equal(status.requestedHandle, null);
    assert.equal(status.consecutiveFailures, 0);
  } finally {
    fixture.cleanup();
  }
});

test("environment dry-run scope routes preflight failures to diagnostic status", { timeout: 30_000 }, () => {
  const fixture = createWrapperFixture();

  try {
    writeFileSync(fixture.policyPath, "BOTFLUENCERZ_DRY_RUN=1\n");
    chmodSync(fixture.policyPath, 0o600);
    writeFileSync(fixture.runtimeEnvPath, "");
    chmodSync(fixture.runtimeEnvPath, 0o600);
    const result = fixture.run(0, [], {
      NEXT_PUBLIC_SUPABASE_URL: "",
      SUPABASE_SERVICE_ROLE_KEY: "",
      SERVICE_ROLE_KEY: "",
    });
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.equal(existsSync(fixture.productionStatusPath), false);
    assert.equal(existsSync(fixture.pulseMarkerPath), false);
    const status = fixture.readStatus(fixture.diagnosticStatusPath);
    assert.equal(status.exitCode, 1);
    assert.equal(status.ledgerScope, "diagnostic");
    assert.equal(status.dryRun, true);
    assert.equal(status.requestedHandle, null);
    assert.equal(status.consecutiveFailures, 1);
  } finally {
    fixture.cleanup();
  }
});

test("policy dry-run protects production status even when the runtime repo is invalid", { timeout: 30_000 }, () => {
  const fixture = createWrapperFixture();
  const sentinel = "production-status-must-survive\n";

  try {
    mkdirSync(join(fixture.root, "state"), { recursive: true });
    writeFileSync(fixture.productionStatusPath, sentinel);
    writeFileSync(fixture.policyPath, "BOTFLUENCERZ_DRY_RUN=1\n");
    chmodSync(fixture.policyPath, 0o600);
    const result = fixture.run(0, [], {
      BOTFLUENCERZ_REPO: join(fixture.root, "missing-runtime"),
    });
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.equal(readFileSync(fixture.productionStatusPath, "utf8"), sentinel);
    assert.equal(existsSync(fixture.pulseMarkerPath), false);
    const status = fixture.readStatus(fixture.diagnosticStatusPath);
    assert.equal(status.ledgerScope, "diagnostic");
    assert.equal(status.dryRun, true);
    assert.equal(status.exitCode, 1);
  } finally {
    fixture.cleanup();
  }
});

test("colliding production and diagnostic wrapper paths fail closed", { timeout: 30_000 }, () => {
  const fixture = createWrapperFixture();
  const sentinel = "production-status-must-survive\n";

  try {
    mkdirSync(join(fixture.root, "state"), { recursive: true });
    writeFileSync(fixture.productionStatusPath, sentinel);
    const result = fixture.run(0, ["--agent=zeus"], {
      BOTFLUENCERZ_NETWORK_PULSE_DIAGNOSTIC_WRAPPER_STATUS_PATH:
        fixture.productionStatusPath,
    });
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.equal(readFileSync(fixture.productionStatusPath, "utf8"), sentinel);
    assert.equal(existsSync(fixture.pulseMarkerPath), false);
  } finally {
    fixture.cleanup();
  }
});

test("symlink aliases cannot bypass wrapper status collision protection", { timeout: 30_000 }, () => {
  const fixture = createWrapperFixture();
  const sentinel = "production-status-must-survive\n";

  try {
    const state = join(fixture.root, "state");
    const alias = join(fixture.root, "state-alias");
    mkdirSync(state, { recursive: true });
    symlinkSync(state, alias, "dir");
    writeFileSync(fixture.productionStatusPath, sentinel);
    const result = fixture.run(0, ["--agent=zeus"], {
      BOTFLUENCERZ_NETWORK_PULSE_DIAGNOSTIC_WRAPPER_STATUS_PATH:
        join(alias, "network-pulse-wrapper-last-run.json"),
    });
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.equal(readFileSync(fixture.productionStatusPath, "utf8"), sentinel);
    assert.equal(existsSync(fixture.pulseMarkerPath), false);
  } finally {
    fixture.cleanup();
  }
});
