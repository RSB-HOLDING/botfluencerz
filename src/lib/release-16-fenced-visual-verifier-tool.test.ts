import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readProtectedImmutableRelease } from "../../scripts/run-release-16-fenced-visual-verifier";

const immutableOrigin =
  "https://botfluencerz-release-example.vercel.app";
const deploymentId = "dpl_example_release_identifier";

function exactRelease() {
  return {
    release_commit: "2b78922fbbf93aff038a06d48da2becae8dcc95e",
    launch_phase: "public",
    registration_invite_mode: "open",
    operational_write_maintenance: {
      status: "active",
      source: "pr75_public_mutation_control_v1",
      control_version: 2,
    },
  };
}

test("fenced verifier proof is one apply-gated append-only writer without an HTTP exception", () => {
  const source = readFileSync(
    "scripts/run-release-16-fenced-visual-verifier.ts",
    "utf8",
  );
  const applyGate = source.indexOf('argv.includes("--apply")');
  const canary = source.indexOf("runExternalVisualVerifierCanary()");
  const receipt = source.indexOf("recordCurrentExternalVisualVerifierHealthSuccess({");
  assert.ok(applyGate > 0 && canary > applyGate && receipt > canary);
  assert.match(source, /control\.status !== "active"/);
  assert.match(source, /control\.controlVersion !== version/);
  assert.match(source, /maintenance\?\.status !== "active"/);
  assert.match(source, /Canonical and immutable deployment origins must be distinct/);
  assert.match(source, /exact clean checkout of the deployed commit/);
  assert.doesNotMatch(source, /\/api\/cron\/visual-verifiers/);
  assert.doesNotMatch(source, /authorization|CRON_SECRET/);
});

test("protected immutable release is bound to the exact ready production deployment", async () => {
  const calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = [];
  const release = exactRelease();
  const originalServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalNodeOptions = process.env.NODE_OPTIONS;
  const originalNodePath = process.env.NODE_PATH;
  const originalProxy = process.env.HTTPS_PROXY;
  const originalVercelToken = process.env.VERCEL_TOKEN;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "must-not-reach-child";
  process.env.NODE_OPTIONS = "must-not-reach-child";
  process.env.NODE_PATH = "must-not-reach-child";
  process.env.HTTPS_PROXY = "must-not-reach-child";
  process.env.VERCEL_TOKEN = "must-not-reach-child";
  const result = await readProtectedImmutableRelease({
    immutableOrigin,
    expectedDeploymentId: deploymentId,
    vercelCliPath: "/bin/echo",
    expectedVercelCliVersion: "54.18.7",
    exec: (file, args, options) => {
      calls.push({ file, args, options });
      if (args[0] === "--version") return "54.18.7\n";
      if (args[0] === "inspect") {
        return JSON.stringify({
          id: deploymentId,
          url: new URL(immutableOrigin).hostname,
          target: "production",
          readyState: "READY",
        });
      }
      return JSON.stringify(release);
    },
  }).finally(() => {
    if (originalServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceKey;
    if (originalNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = originalNodeOptions;
    if (originalNodePath === undefined) delete process.env.NODE_PATH;
    else process.env.NODE_PATH = originalNodePath;
    if (originalProxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = originalProxy;
    if (originalVercelToken === undefined) delete process.env.VERCEL_TOKEN;
    else process.env.VERCEL_TOKEN = originalVercelToken;
  });
  assert.deepEqual(result, release);
  assert.deepEqual(calls.map((call) => call.args[0]), ["--version", "inspect", "curl"]);
  assert.deepEqual(calls[1]!.args, ["inspect", deploymentId, "--format=json"]);
  assert.deepEqual(calls[2]!.args, [
    "curl",
    "/api/release",
    "--deployment",
    immutableOrigin,
    "--yes",
    "--",
    "--silent",
    "--show-error",
    "--fail-with-body",
    "--max-time",
    "15",
    "--header",
    "Accept: application/json",
    "--header",
    "Cache-Control: no-cache",
  ]);
  assert.ok(calls.every((call) => !call.args.includes("--no-color")));
  assert.ok(calls.every((call) => !call.args.includes("--non-interactive")));
  assert.ok(calls.every((call) => !call.args.includes("--protection-bypass")));
  assert.ok(calls.every((call) => !call.args.includes("--token")));
  assert.ok(calls.every((call) => call.options.shell === false));
  assert.ok(calls.every(
    (call) => (call.options.stdio as unknown[])[0] === "ignore",
  ));
  assert.ok(calls.every((call) => call.options.timeout === 20_000));
  assert.ok(calls.every((call) => call.options.maxBuffer === 1024 * 1024));
  assert.ok(calls.every((call) => {
    const env = call.options.env as NodeJS.ProcessEnv;
    return !env.SUPABASE_SERVICE_ROLE_KEY
      && !env.NODE_OPTIONS
      && !env.NODE_PATH
      && !env.HTTPS_PROXY
      && !env.VERCEL_TOKEN;
  }));
});

test("protected immutable release rejects movable aliases and mismatched deployment metadata", async () => {
  const execute = (
    metadata: Record<string, unknown>,
  ) => readProtectedImmutableRelease({
    immutableOrigin,
    expectedDeploymentId: deploymentId,
    vercelCliPath: "/bin/echo",
    expectedVercelCliVersion: "54.18.7",
    exec: (_file, args) => {
      if (args[0] === "--version") return "54.18.7\n";
      if (args[0] === "inspect") return JSON.stringify(metadata);
      return JSON.stringify(exactRelease());
    },
  });
  const exact = {
    id: deploymentId,
    url: new URL(immutableOrigin).hostname,
    target: "production",
    readyState: "READY",
  };
  await assert.rejects(
    execute({ ...exact, url: "botfluencerz-deploy.vercel.app" }),
    /does not match the exact production target/,
  );
  await assert.rejects(
    execute({ ...exact, id: "dpl_Different" }),
    /does not match the exact production target/,
  );
  await assert.rejects(
    execute({ ...exact, target: "preview" }),
    /does not match the exact production target/,
  );
  await assert.rejects(
    execute({ ...exact, readyState: "BUILDING" }),
    /does not match the exact production target/,
  );
});

test("protected immutable release failures are sanitized and never fall back", async () => {
  let calls = 0;
  await assert.rejects(
    readProtectedImmutableRelease({
      immutableOrigin,
      expectedDeploymentId: deploymentId,
      vercelCliPath: "/bin/echo",
      expectedVercelCliVersion: "54.18.7",
      exec: (_file, args) => {
        calls += 1;
        if (args[0] === "--version") return "54.18.7\n";
        throw new Error("secret-token-and-private-config-path");
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "Immutable deployment metadata verification failed");
      assert.doesNotMatch(error.message, /secret|token|config/i);
      return true;
    },
  );
  assert.equal(calls, 2);
});
