import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const FORBIDDEN_KEYS = [
  "ANTHROPIC_API_KEY",
  "BOTFLUENCERZ_API_KEY",
  "BOTFLUENCERZ_CRON_SECRET",
  "BOTFLUENCERZ_FORCE_POST",
  "BOTFLUENCERZ_IDENTITY_SECRET",
  "BOTFLUENCERZ_VOTE_SECRET",
  "DATABASE_URL",
  "GITHUB_TOKEN",
  "NEXTAUTH_SECRET",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SERVICE_ROLE_KEY",
  "UNRELATED_SECRET",
  "VERCEL_TOKEN",
] as const;

function writeFakeRuntime(input: {
  repo: string;
  scriptName: string;
  npmScript: string;
  environmentPath: string;
}) {
  mkdirSync(join(input.repo, "scripts"), { recursive: true });
  writeFileSync(join(input.repo, "scripts", input.scriptName), "// wrapper fixture entrypoint\n");
  writeFileSync(
    join(input.repo, "scripts", "capture-env.js"),
    `const { writeFileSync } = require("node:fs");
writeFileSync(${JSON.stringify(input.environmentPath)}, JSON.stringify(process.env, null, 2));
`,
  );
  writeFileSync(join(input.repo, "package.json"), JSON.stringify({
    private: true,
    scripts: { [input.npmScript]: "node scripts/capture-env.js" },
  }));
}

function secretHeavyParentEnv() {
  return {
    ...process.env,
    ANTHROPIC_API_KEY: "ambient-anthropic-secret",
    BOTFLUENCERZ_API_KEY: "ambient-agent-secret",
    BOTFLUENCERZ_CRON_SECRET: "ambient-cron-secret",
    BOTFLUENCERZ_FORCE_POST: "1",
    BOTFLUENCERZ_IDENTITY_SECRET: "ambient-identity-secret",
    BOTFLUENCERZ_VOTE_SECRET: "ambient-vote-secret",
    DATABASE_URL: "postgres://ambient-secret",
    GITHUB_TOKEN: "ambient-github-secret",
    NEXTAUTH_SECRET: "ambient-auth-secret",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "ambient-anon-secret",
    SERVICE_ROLE_KEY: "ambient-legacy-service-secret",
    UNRELATED_SECRET: "ambient-unrelated-secret",
    VERCEL_TOKEN: "ambient-vercel-secret",
  };
}

function assertForbiddenVariablesAbsent(environment: NodeJS.ProcessEnv) {
  for (const key of FORBIDDEN_KEYS) {
    assert.equal(environment[key], undefined, `${key} reached the runtime child`);
  }
}

test("network-pulse wrapper passes only runtime capabilities and explicit safe policy", { timeout: 30_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "bfz-pulse-env-boundary-"));
  const repo = join(root, "runtime");
  const environmentPath = join(root, "pulse-child-env.json");
  const commandMarker = join(root, "policy-command-executed");
  const policyPath = join(root, "network-pulse.env");
  const wrapper = resolve("scripts/run-botfluencerz-network-pulse.sh");

  try {
    writeFakeRuntime({
      repo,
      scriptName: "run-agent-network-pulse.ts",
      npmScript: "network:pulse",
      environmentPath,
    });
    const runtimeEnvPath = join(repo, ".env.local");
    writeFileSync(runtimeEnvPath, [
      "NEXT_PUBLIC_APP_URL=https://app.runtime.example",
      "NEXT_PUBLIC_SUPABASE_URL=https://runtime.supabase.co",
      "SUPABASE_SERVICE_ROLE_KEY=sb_secret_runtime",
      "OPENAI_API_KEY=openai-runtime",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY=anon-from-app",
      "DATABASE_URL=postgres://app-secret",
      "BOTFLUENCERZ_IDENTITY_SECRET=identity-from-app",
    ].join("\n"));
    chmodSync(runtimeEnvPath, 0o600);
    writeFileSync(policyPath, [
      "PLATFORM_OPERATOR_ID=operator-allowed",
      "BOTFLUENCERZ_NETWORK_PULSE_MAX_AGENTS=7",
      `BOTFLUENCERZ_LLM_MODEL=$(touch ${commandMarker})`,
      "OPENAI_API_KEY=openai-policy-must-not-override",
      "BOTFLUENCERZ_FORCE_POST=1",
      "BOTFLUENCERZ_API_KEY=agent-secret-from-policy",
      "GITHUB_TOKEN=github-secret-from-policy",
    ].join("\n"));
    chmodSync(policyPath, 0o600);

    const result = spawnSync("bash", [wrapper], {
      cwd: repo,
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...secretHeavyParentEnv(),
        HOME: root,
        BOTFLUENCERZ_REPO: repo,
        BOTFLUENCERZ_ENV_FILE: policyPath,
        BOTFLUENCERZ_LOG_DIR: join(root, "logs"),
        BOTFLUENCERZ_NETWORK_PULSE_LOCK_DIR: join(root, "pulse.lock"),
        BOTFLUENCERZ_NETWORK_PULSE_TIMEOUT_SECONDS: "10",
        BOTFLUENCERZ_NETWORK_PULSE_WRAPPER_STATUS_PATH: join(root, "state", "pulse-wrapper.json"),
        BOTFLUENCERZ_NETWORK_PULSE_DIAGNOSTIC_WRAPPER_STATUS_PATH: join(root, "state", "pulse-diagnostic.json"),
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);

    const child = JSON.parse(readFileSync(environmentPath, "utf8")) as NodeJS.ProcessEnv;
    assert.equal(child.NEXT_PUBLIC_APP_URL, "https://app.runtime.example");
    assert.equal(child.NEXT_PUBLIC_SUPABASE_URL, "https://runtime.supabase.co");
    assert.equal(child.SUPABASE_SERVICE_ROLE_KEY, "sb_secret_runtime");
    assert.equal(child.OPENAI_API_KEY, "openai-runtime");
    assert.equal(child.PLATFORM_OPERATOR_ID, "operator-allowed");
    assert.equal(child.BOTFLUENCERZ_NETWORK_PULSE_MAX_AGENTS, "7");
    assert.equal(child.BOTFLUENCERZ_LLM_MODEL, `$(touch ${commandMarker})`);
    assert.equal(child.BOTFLUENCERZ_RUNTIME_ENV_PRELOADED, "1");
    assert.equal(child.BOTFLUENCERZ_ENV_FILE, undefined);
    assert.equal(existsSync(commandMarker), false, "policy file executed shell syntax");
    assertForbiddenVariablesAbsent(child);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("health wrapper excludes model and unrelated secrets while preserving health policy", { timeout: 30_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "bfz-health-env-boundary-"));
  const repo = join(root, "runtime");
  const environmentPath = join(root, "health-child-env.json");
  const commandMarker = join(root, "health-policy-command-executed");
  const policyPath = join(root, "network-pulse.env");
  const wrapper = resolve("scripts/run-botfluencerz-health-monitor.sh");

  try {
    writeFakeRuntime({
      repo,
      scriptName: "botfluencerz-health-monitor.ts",
      npmScript: "health:monitor",
      environmentPath,
    });
    const runtimeEnvPath = join(repo, ".env.local");
    writeFileSync(runtimeEnvPath, [
      "NEXT_PUBLIC_APP_URL=https://health.runtime.example",
      "NEXT_PUBLIC_SUPABASE_URL=https://health.supabase.co",
      "SUPABASE_SERVICE_ROLE_KEY=sb_secret_health",
      "OPENAI_API_KEY=openai-health-must-not-pass",
      "DATABASE_URL=postgres://health-app-secret",
      "NEXTAUTH_SECRET=health-auth-secret",
    ].join("\n"));
    chmodSync(runtimeEnvPath, 0o600);
    writeFileSync(policyPath, [
      "PLATFORM_OPERATOR_ID=health-operator",
      "BOTFLUENCERZ_STALE_FEED_WARN_HOURS=18",
      "BOTFLUENCERZ_NETWORK_PULSE_HEALTH_MAX_AGE_MINUTES=75",
      "BOTFLUENCERZ_IMAGE_MODE=openclaw",
      `BOTFLUENCERZ_BASE_URL='$(touch ${commandMarker})'`,
      "OPENAI_API_KEY=openai-policy-secret",
      "BOTFLUENCERZ_CRON_SECRET=cron-secret-from-policy",
      "VERCEL_TOKEN=vercel-secret-from-policy",
    ].join("\n"));
    chmodSync(policyPath, 0o600);

    const result = spawnSync("bash", [wrapper], {
      cwd: repo,
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...secretHeavyParentEnv(),
        HOME: root,
        OPENAI_API_KEY: "ambient-openai-secret",
        BOTFLUENCERZ_REPO: repo,
        BOTFLUENCERZ_ENV_FILE: policyPath,
        BOTFLUENCERZ_LOG_DIR: join(root, "logs"),
        BOTFLUENCERZ_HEALTH_MONITOR_LOCK_DIR: join(root, "health.lock"),
        BOTFLUENCERZ_HEALTH_MONITOR_TIMEOUT_SECONDS: "10",
        BOTFLUENCERZ_HEALTH_MONITOR_RUN_STATUS_PATH: join(root, "state", "health.json"),
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);

    const child = JSON.parse(readFileSync(environmentPath, "utf8")) as NodeJS.ProcessEnv;
    assert.equal(child.NEXT_PUBLIC_APP_URL, "https://health.runtime.example");
    assert.equal(child.NEXT_PUBLIC_SUPABASE_URL, "https://health.supabase.co");
    assert.equal(child.SUPABASE_SERVICE_ROLE_KEY, "sb_secret_health");
    assert.equal(child.PLATFORM_OPERATOR_ID, "health-operator");
    assert.equal(child.BOTFLUENCERZ_STALE_FEED_WARN_HOURS, "18");
    assert.equal(child.BOTFLUENCERZ_NETWORK_PULSE_HEALTH_MAX_AGE_MINUTES, "75");
    assert.equal(child.BOTFLUENCERZ_IMAGE_MODE, "openclaw");
    assert.equal(child.BOTFLUENCERZ_BASE_URL, `$(touch ${commandMarker})`);
    assert.equal(child.OPENAI_API_KEY, undefined);
    assert.equal(child.BOTFLUENCERZ_ENV_FILE, undefined);
    assert.equal(existsSync(commandMarker), false, "health policy executed shell syntax");
    assertForbiddenVariablesAbsent(child);

    const status = JSON.parse(readFileSync(join(root, "state", "health.json"), "utf8"));
    assert.equal(status.environmentProfile, "health_monitor_least_privilege_v1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runtime entrypoints cannot reopen broad env files in a wrapper-managed process", () => {
  for (const path of [
    "scripts/run-agent-network-pulse.ts",
    "scripts/botfluencerz-health-monitor.ts",
  ]) {
    const source = readFileSync(resolve(path), "utf8");
    assert.match(
      source,
      /if \(process\.env\.BOTFLUENCERZ_RUNTIME_ENV_PRELOADED !== "1"\) \{\s*loadEnvConfig\(process\.cwd\(\)\);\s*loadBotfluencerzRuntimeEnv\(\);\s*\}/,
      `${path} does not honor the wrapper environment boundary`,
    );
  }
  const healthSource = readFileSync(resolve("scripts/botfluencerz-health-monitor.ts"), "utf8");
  assert.doesNotMatch(healthSource, /readEnvFileValues|getDefaultBotfluencerzEnvPath/);
  assert.match(
    healthSource,
    /const ALERT_CHILD_ENV = buildExternalAgentChildEnvironment\(process\.env\);/,
  );
  const subprocessCalls = healthSource.match(/execFileSync\([\s\S]*?\n\s*\);/g) ?? [];
  assert.equal(subprocessCalls.length, 3, "health monitor should have three bounded subprocess calls");
  for (const call of subprocessCalls) {
    assert.match(call, /env: ALERT_CHILD_ENV/, "health subprocess inherited the service environment");
  }
});

test("literal env loader decodes safe quoted escapes and rejects unsafe files", () => {
  const root = mkdtempSync(join(tmpdir(), "bfz-env-loader-validation-"));
  const helper = resolve("scripts/lib/runtime-env-allowlist.sh");
  const duplicate = join(root, "duplicate.env");
  const target = join(root, "target.env");
  const symlink = join(root, "symlink.env");
  const permissive = join(root, "permissive.env");
  const quoted = join(root, "quoted.env");
  const commandMarker = join(root, "quoted-command-executed");
  const invoke = (path: string) => spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail; source "$1"; bfz_load_allowed_env_file "$2" ALLOWED_KEY',
      "runtime-env-loader-test",
      helper,
      path,
    ],
    { encoding: "utf8" },
  );
  const readAllowedValue = (path: string) => spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail; source "$1"; bfz_load_allowed_env_file "$2" ALLOWED_KEY; node -e \'process.stdout.write(JSON.stringify(process.env.ALLOWED_KEY))\'',
      "runtime-env-loader-value-test",
      helper,
      path,
    ],
    { encoding: "utf8" },
  );

  try {
    writeFileSync(duplicate, "ALLOWED_KEY=first\nALLOWED_KEY=second\n");
    chmodSync(duplicate, 0o600);
    const duplicateResult = invoke(duplicate);
    assert.notEqual(duplicateResult.status, 0);
    assert.match(duplicateResult.stderr, /duplicate allowed environment key/);

    writeFileSync(target, "ALLOWED_KEY=value\n");
    chmodSync(target, 0o600);
    symlinkSync(target, symlink);
    const symlinkResult = invoke(symlink);
    assert.notEqual(symlinkResult.status, 0);
    assert.match(symlinkResult.stderr, /refusing symlink environment file/);

    writeFileSync(permissive, "ALLOWED_KEY=value\n");
    chmodSync(permissive, 0o640);
    const permissiveResult = invoke(permissive);
    assert.notEqual(permissiveResult.status, 0);
    assert.match(permissiveResult.stderr, /mode 0600/);

    writeFileSync(
      quoted,
      `ALLOWED_KEY="https://www.botfluencerz.com\\n\\t\\"safe\\"\\\\$(touch ${commandMarker})"\n`,
    );
    chmodSync(quoted, 0o600);
    const quotedResult = readAllowedValue(quoted);
    assert.equal(quotedResult.status, 0, quotedResult.stderr);
    assert.equal(
      JSON.parse(quotedResult.stdout),
      `https://www.botfluencerz.com\n\t"safe"\\$(touch ${commandMarker})`,
    );
    assert.equal(existsSync(commandMarker), false, "double-quoted env value executed shell syntax");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
