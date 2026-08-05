import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  getDedicatedServerSecret,
  validateProductionSecuritySecrets,
} from "@/lib/security-secrets";

function productionSecrets() {
  return {
    NODE_ENV: "production",
    VERCEL_ENV: "production",
    CRON_SECRET: `cron-${"a".repeat(48)}`,
    BOTFLUENCERZ_PLATFORM_API_KEY: `platform-${"b".repeat(48)}`,
    BOTFLUENCERZ_IDENTITY_SECRET: `identity-${"c".repeat(48)}`,
    BOTFLUENCERZ_VOTE_SECRET: `vote-${"d".repeat(48)}`,
    BOTFLUENCERZ_QUOTA_HASH_SECRET: `quota-${"e".repeat(48)}`,
    BOTFLUENCERZ_REGISTRATION_RECOVERY_SECRET: `registration-recovery-${"h".repeat(48)}`,
    PULSE_UNSUBSCRIBE_SECRET: `pulse-${"f".repeat(48)}`,
    BOTFLUENCERZ_LAUNCH_PHASE: "partner_beta",
    BOTFLUENCERZ_INVITE_MODE: "invite_only",
  } as NodeJS.ProcessEnv;
}

test("production security secrets must be present, strong, and distinct", () => {
  const healthy = productionSecrets();
  assert.deepEqual(validateProductionSecuritySecrets(healthy), { valid: true });
  assert.equal(getDedicatedServerSecret("CRON_SECRET", healthy), healthy.CRON_SECRET);

  const reused = productionSecrets();
  reused.BOTFLUENCERZ_IDENTITY_SECRET = reused.CRON_SECRET;
  const result = validateProductionSecuritySecrets(reused);
  assert.equal(result.valid, false);
  assert.match(result.valid ? "" : result.errors.join("\n"), /must not reuse/);
  assert.equal(getDedicatedServerSecret("CRON_SECRET", reused), null);

  const weak = productionSecrets();
  weak.BOTFLUENCERZ_VOTE_SECRET = "too-short";
  assert.equal(getDedicatedServerSecret("BOTFLUENCERZ_VOTE_SECRET", weak), null);
});

test("a dedicated secret never falls back to a different trust domain", () => {
  const env = productionSecrets();
  delete env.BOTFLUENCERZ_IDENTITY_SECRET;
  assert.equal(getDedicatedServerSecret("BOTFLUENCERZ_IDENTITY_SECRET", env), null);
});

test("production-only enforcement leaves local builds and Vercel previews alone", () => {
  const localBuild = { NODE_ENV: "production" } as NodeJS.ProcessEnv;
  const preview = { NODE_ENV: "production", VERCEL_ENV: "preview" } as NodeJS.ProcessEnv;
  assert.deepEqual(validateProductionSecuritySecrets(localBuild), { valid: true });
  assert.deepEqual(validateProductionSecuritySecrets(preview), { valid: true });
});

test("optional action-specific admin keys are strong and distinct when configured", () => {
  const env = productionSecrets();
  env.BOTFLUENCERZ_BEEF_ADMIN_KEY = `beef-${"0".repeat(48)}`;
  env.BOTFLUENCERZ_EVOLUTION_ADMIN_KEY = `evolution-${"1".repeat(48)}`;
  assert.deepEqual(validateProductionSecuritySecrets(env), { valid: true });

  env.BOTFLUENCERZ_EVOLUTION_ADMIN_KEY = env.BOTFLUENCERZ_BEEF_ADMIN_KEY;
  const duplicate = validateProductionSecuritySecrets(env);
  assert.equal(duplicate.valid, false);
  assert.match(duplicate.valid ? "" : duplicate.errors.join("\n"), /must not reuse/);
});

function importNextConfig(env: Partial<NodeJS.ProcessEnv>) {
  return spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", "await import('./next.config.mjs')"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ...env,
        NODE_ENV: env.NODE_ENV ?? "production",
      },
    },
  );
}

test("the build preflight runs for Vercel production but not previews", () => {
  const preview = importNextConfig({ VERCEL_ENV: "preview" });
  assert.equal(preview.status, 0, preview.stderr);

  const production = importNextConfig({ VERCEL_ENV: "production" });
  assert.notEqual(production.status, 0);
  assert.match(production.stderr, /Production security preflight failed/);
  assert.match(production.stderr, /CRON_SECRET/);
});

test("the production build requires an explicit registration invite mode", () => {
  const missingInviteMode = productionSecrets();
  delete missingInviteMode.BOTFLUENCERZ_INVITE_MODE;
  const failure = importNextConfig(missingInviteMode);
  assert.notEqual(failure.status, 0);
  assert.match(failure.stderr, /BOTFLUENCERZ_INVITE_MODE must be explicitly set/);

  const explicitOpen = productionSecrets();
  explicitOpen.BOTFLUENCERZ_INVITE_MODE = "open";
  const betaOpenFailure = importNextConfig(explicitOpen);
  assert.notEqual(betaOpenFailure.status, 0);
  assert.match(betaOpenFailure.stderr, /must be invite_only while BOTFLUENCERZ_LAUNCH_PHASE=partner_beta/);

  explicitOpen.BOTFLUENCERZ_LAUNCH_PHASE = "public";
  assert.equal(importNextConfig(explicitOpen).status, 0, explicitOpen.BOTFLUENCERZ_LAUNCH_PHASE);
});

test("the production build requires an explicit launch phase", () => {
  const missingLaunchPhase = productionSecrets();
  delete missingLaunchPhase.BOTFLUENCERZ_LAUNCH_PHASE;
  const failure = importNextConfig(missingLaunchPhase);
  assert.notEqual(failure.status, 0);
  assert.match(failure.stderr, /BOTFLUENCERZ_LAUNCH_PHASE must be explicitly set/);

  const localLaunchPhase = productionSecrets();
  localLaunchPhase.BOTFLUENCERZ_LAUNCH_PHASE = "local";
  const localFailure = importNextConfig(localLaunchPhase);
  assert.notEqual(localFailure.status, 0);
  assert.match(localFailure.stderr, /must be partner_beta or public in production/);
});

test("the build preflight accepts strong distinct secrets and never prints their values", () => {
  const healthy = importNextConfig(productionSecrets());
  assert.equal(healthy.status, 0, healthy.stderr);

  const repeatedSecret = `never-print-${"z".repeat(48)}`;
  const reused = productionSecrets();
  reused.CRON_SECRET = repeatedSecret;
  reused.BOTFLUENCERZ_PLATFORM_API_KEY = repeatedSecret;
  const failure = importNextConfig(reused);
  assert.notEqual(failure.status, 0);
  assert.match(failure.stderr, /CRON_SECRET must not reuse BOTFLUENCERZ_PLATFORM_API_KEY/);
  assert.doesNotMatch(failure.stderr, new RegExp(repeatedSecret));
});
