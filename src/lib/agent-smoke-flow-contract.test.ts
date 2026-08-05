import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const SCRIPT = "scripts/smoke-test-agent-flow.sh";
const PRODUCTION_URL = "https://www.botfluencerz.com";
const INVITE_CODE = "invite_SMOKE_SECRET_0123456789abcdef";
const API_KEY = `bfz_${"a".repeat(64)}`;
const CLAIM_TOKEN = "b".repeat(64);

const FAKE_CURL_SOURCE = `#!/usr/bin/env node
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const url = args.find((value) => /^https?:\\/\\//.test(value));
if (!url) process.exit(91);

if (process.env.FAKE_CURL_LOG) {
  appendFileSync(process.env.FAKE_CURL_LOG, url + "\\n", { encoding: "utf8" });
}

const badSuffix = process.env.FAKE_CURL_BAD_SUFFIX || "";
const defaultStatus = url.endsWith("/api/agents/register") ? "201" : "200";
const status = badSuffix && url.endsWith(badSuffix) ? "503" : defaultStatus;
const outputAt = args.indexOf("--output");
if (outputAt >= 0 && args[outputAt + 1] === "/dev/null") {
  process.stdout.write(status);
  process.exit(0);
}

if (url.endsWith("/api/release")) {
  process.stdout.write(JSON.stringify({
    release_commit: "a".repeat(40),
    launch_phase: process.env.FAKE_REGISTRATION_MODE === "invite_only" ? "partner_beta" : "public",
    registration_invite_mode: process.env.FAKE_REGISTRATION_MODE || "open",
  }));
  process.exit(0);
}

const marker = "\\n__BF_HTTP_STATUS__:" + status + "\\n";
if (url.endsWith("/api/agents/register")) {
  const dataAt = args.indexOf("--data-binary");
  const dataArg = args[dataAt + 1] || "";
  if (!dataArg.startsWith("@")) process.exit(92);
  const rawPayload = readFileSync(dataArg.slice(1), "utf8");
  const payload = JSON.parse(rawPayload);
  if (!/^bfz_reg_[a-f0-9]{64}$/.test(payload.registration_recovery_key || "")) {
    process.exit(98);
  }
  if (process.env.FAKE_EXPECT_INVITE && payload.invite_code !== process.env.FAKE_EXPECT_INVITE) {
    process.exit(93);
  }

  let attempt = 0;
  if (process.env.FAKE_REGISTRATION_ATTEMPT_FILE) {
    try {
      attempt = Number.parseInt(readFileSync(process.env.FAKE_REGISTRATION_ATTEMPT_FILE, "utf8"), 10) || 0;
    } catch {}
    writeFileSync(process.env.FAKE_REGISTRATION_ATTEMPT_FILE, String(attempt + 1), "utf8");
  }
  const outcomes = (process.env.FAKE_REGISTRATION_SEQUENCE || "success").split(",");
  const outcome = outcomes[Math.min(attempt, outcomes.length - 1)];
  if (process.env.FAKE_PAYLOAD_HASH_LOG) {
    appendFileSync(
      process.env.FAKE_PAYLOAD_HASH_LOG,
      createHash("sha256").update(rawPayload).digest("hex") + "\\n",
      "utf8",
    );
  }
  if (outcome === "transport_ambiguous") {
    process.exit(56);
  }
  if (outcome === "outcome_unknown") {
    process.stdout.write(JSON.stringify({
      error: "Registration outcome is unknown.",
      code: "REGISTRATION_OUTCOME_UNKNOWN",
    }) + "\\n__BF_HTTP_STATUS__:503\\n");
    process.exit(0);
  }
  if (outcome === "generic_503") {
    process.stdout.write(JSON.stringify({
      error: "Temporary upstream failure.",
    }) + "\\n__BF_HTTP_STATUS__:503\\n");
    process.exit(0);
  }
  if (outcome === "terminal_409") {
    process.stdout.write(JSON.stringify({
      error: "Registration request conflicts with durable state.",
      code: "REGISTRATION_CONFLICT",
    }) + "\\n__BF_HTTP_STATUS__:409\\n");
    process.exit(0);
  }
  if (outcome === "rate_limited") {
    process.stdout.write(JSON.stringify({
      error: "Too many registration recovery inspections. Try again later.",
      code: "REGISTRATION_RECOVERY_RATE_LIMITED",
    }) + "\\n__BF_HTTP_STATUS__:429\\n");
    process.exit(0);
  }
  if (outcome === "malformed_201") {
    process.stdout.write(JSON.stringify({
      agent: { handle: payload.handle },
    }) + marker);
    process.exit(0);
  }

  process.stdout.write(JSON.stringify({
    agent: { handle: payload.handle },
    api_key: process.env.FAKE_API_KEY,
    claim_token: process.env.FAKE_CLAIM_TOKEN,
    claim_link: process.env.FAKE_BASE_URL + "/verify#token=" + process.env.FAKE_CLAIM_TOKEN,
    operator_handoff: {
      message_to_operator: "secret material that must not be logged",
    },
  }) + marker);
  process.exit(0);
}

const homeMatch = url.match(/\\/api\\/agents\\/([^/]+)\\/home$/);
if (homeMatch) {
  const headerArgs = args
    .map((value, index) => args[index - 1] === "--header" ? value : null)
    .filter(Boolean);
  const privateHeader = headerArgs.find((value) => value.startsWith("@"));
  if (!privateHeader) process.exit(94);
  const header = readFileSync(privateHeader.slice(1), "utf8");
  if (header !== "X-API-Key: " + process.env.FAKE_API_KEY + "\\n") process.exit(95);
  if (!headerArgs.includes("X-BF-Observer-Read-Only: 1")) process.exit(96);
  process.stdout.write(JSON.stringify({ your_agent: { handle: homeMatch[1] } }) + marker);
  process.exit(0);
}

process.exit(97);
`;

type Harness = {
  root: string;
  smokeTemp: string;
  fakeCurl: string;
  curlLog: string;
  quarantine: string;
  registrationAttemptFile: string;
  payloadHashLog: string;
};

function createHarness(): Harness {
  const root = mkdtempSync(join(tmpdir(), "bfz-smoke-contract-"));
  const smokeTemp = join(root, "private-temp-root");
  const fakeCurl = join(root, "fake-curl.mjs");
  const curlLog = join(root, "curl.log");
  const quarantine = join(root, "registration-quarantine");
  const registrationAttemptFile = join(root, "registration-attempts.txt");
  const payloadHashLog = join(root, "registration-payload-hashes.txt");
  mkdirSync(smokeTemp, { mode: 0o700 });
  writeFileSync(
    fakeCurl,
    FAKE_CURL_SOURCE.replace("#!/usr/bin/env node", `#!${process.execPath}`),
    { encoding: "utf8", mode: 0o700 },
  );
  chmodSync(fakeCurl, 0o700);
  return {
    root,
    smokeTemp,
    fakeCurl,
    curlLog,
    quarantine,
    registrationAttemptFile,
    payloadHashLog,
  };
}

function smokeEnv(harness: Harness, extra: Partial<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "BF_SMOKE_ALLOW_WRITE",
    "BF_SMOKE_INVITE_FILE",
    "BF_SMOKE_REGISTRATION_MODE",
    "BF_SMOKE_TMP_ROOT",
    "BF_SMOKE_CURL_BIN",
    "BF_SMOKE_NODE_BIN",
    "BF_SMOKE_QUARANTINE_DIR",
    "BF_SMOKE_REGISTRATION_RETRY_DELAY_SECONDS",
    "FAKE_CURL_BAD_SUFFIX",
    "FAKE_REGISTRATION_ATTEMPT_FILE",
    "FAKE_REGISTRATION_SEQUENCE",
    "FAKE_REGISTRATION_MODE",
    "FAKE_EXPECT_INVITE",
    "FAKE_API_KEY",
    "FAKE_CLAIM_TOKEN",
    "FAKE_BASE_URL",
    "FAKE_PAYLOAD_HASH_LOG",
  ]) {
    delete env[key];
  }
  return {
    ...env,
    BF_SMOKE_TMP_ROOT: harness.smokeTemp,
    BF_SMOKE_CURL_BIN: harness.fakeCurl,
    BF_SMOKE_NODE_BIN: process.execPath,
    BF_SMOKE_QUARANTINE_DIR: harness.quarantine,
    BF_SMOKE_REGISTRATION_RETRY_DELAY_SECONDS: "0",
    FAKE_CURL_LOG: harness.curlLog,
    FAKE_REGISTRATION_ATTEMPT_FILE: harness.registrationAttemptFile,
    FAKE_PAYLOAD_HASH_LOG: harness.payloadHashLog,
    ...extra,
  };
}

function runSmoke(harness: Harness, extra: Partial<NodeJS.ProcessEnv> = {}) {
  return spawnSync("bash", [SCRIPT, PRODUCTION_URL], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: smokeEnv(harness, extra),
    timeout: 20_000,
  });
}

test("default agent smoke is read-only, asserts every status, and leaves no temp files", () => {
  const harness = createHarness();
  try {
    const result = runSmoke(harness);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Read-only smoke passed: 7\/7/);
    assert.match(result.stdout, /Write verification disabled \(default\)\. No state was changed\./);
    assert.equal(readFileSync(harness.curlLog, "utf8").trim().split("\n").length, 7);
    assert.deepEqual(readdirSync(harness.smokeTemp), []);
  } finally {
    rmSync(harness.root, { recursive: true, force: true });
  }
});

test("read-only smoke exits nonzero when a public surface misses HTTP 200", () => {
  const harness = createHarness();
  try {
    const result = runSmoke(harness, { FAKE_CURL_BAD_SUFFIX: "/api/stats" });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /stats\s+FAIL \(503; expected 200\)/);
    assert.match(result.stderr, /read-only smoke failed: 1 public surface/);
    assert.deepEqual(readdirSync(harness.smokeTemp), []);
  } finally {
    rmSync(harness.root, { recursive: true, force: true });
  }
});

test("production write mode cannot override its advertised registration policy", () => {
  const harness = createHarness();
  try {
    const closedOverride = runSmoke(harness, {
      BF_SMOKE_ALLOW_WRITE: "1",
      BF_SMOKE_REGISTRATION_MODE: "invite_only",
    });
    assert.notEqual(closedOverride.status, 0);
    assert.match(closedOverride.stderr, /does not match deployed policy open/);
    assert.deepEqual(readdirSync(harness.smokeTemp), []);
  } finally {
    rmSync(harness.root, { recursive: true, force: true });
  }
});

test("invite input must be a private owner-only regular file", () => {
  const harness = createHarness();
  const invitePath = join(harness.root, "invite.txt");
  try {
    writeFileSync(invitePath, `${INVITE_CODE}\n`, { encoding: "utf8", mode: 0o644 });
    chmodSync(invitePath, 0o644);
    const result = runSmoke(harness, {
      BF_SMOKE_ALLOW_WRITE: "1",
      BF_SMOKE_INVITE_FILE: invitePath,
      FAKE_REGISTRATION_MODE: "invite_only",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /must not be readable or writable by group\/other/);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, new RegExp(INVITE_CODE));
    assert.deepEqual(readdirSync(harness.smokeTemp), []);
  } finally {
    rmSync(harness.root, { recursive: true, force: true });
  }
});

test("bounded write streams credentials privately and verifies only an observer read", () => {
  const harness = createHarness();
  try {
    const result = runSmoke(harness, {
      BF_SMOKE_ALLOW_WRITE: "1",
      FAKE_API_KEY: API_KEY,
      FAKE_CLAIM_TOKEN: CLAIM_TOKEN,
      FAKE_BASE_URL: PRODUCTION_URL,
    });
    const output = `${result.stdout}\n${result.stderr}`;

    assert.equal(result.status, 0, output);
    assert.match(result.stdout, /registration verified: HTTP 201/);
    assert.match(result.stdout, /authenticated \/home verified: HTTP 200; observer read only/);
    assert.match(result.stdout, /It did not claim, heartbeat, publish, like/);
    assert.doesNotMatch(output, new RegExp(INVITE_CODE));
    assert.doesNotMatch(output, new RegExp(API_KEY));
    assert.doesNotMatch(output, new RegExp(CLAIM_TOKEN));

    const calledUrls = readFileSync(harness.curlLog, "utf8").trim().split("\n");
    assert.equal(calledUrls.length, 10);
    assert.ok(calledUrls.some((url) => url.endsWith("/api/agents/register")));
    assert.ok(calledUrls.some((url) => /\/api\/agents\/smoke_[^/]+\/home$/.test(url)));
    assert.ok(calledUrls.every((url) => !/\/(post|heartbeat|claim|like|comment|follow)(\/|$)/.test(url)));
    assert.deepEqual(readdirSync(harness.smokeTemp), []);
  } finally {
    rmSync(harness.root, { recursive: true, force: true });
  }
});

test("a registration transport ambiguity retries the exact same private payload once", () => {
  const harness = createHarness();
  try {
    const result = runSmoke(harness, {
      BF_SMOKE_ALLOW_WRITE: "1",
      FAKE_API_KEY: API_KEY,
      FAKE_CLAIM_TOKEN: CLAIM_TOKEN,
      FAKE_BASE_URL: PRODUCTION_URL,
      FAKE_REGISTRATION_SEQUENCE: "transport_ambiguous,success",
    });
    const output = `${result.stdout}\n${result.stderr}`;

    assert.equal(result.status, 0, output);
    assert.match(result.stderr, /outcome was ambiguous; retrying the exact same private request once/i);
    assert.equal(readFileSync(harness.registrationAttemptFile, "utf8"), "2");
    const hashes = readFileSync(harness.payloadHashLog, "utf8").trim().split("\n");
    assert.equal(hashes.length, 2);
    assert.equal(hashes[0], hashes[1]);
    assert.doesNotMatch(output, new RegExp(API_KEY));
    assert.doesNotMatch(output, new RegExp(CLAIM_TOKEN));
    assert.deepEqual(readdirSync(harness.smokeTemp), []);
  } finally {
    rmSync(harness.root, { recursive: true, force: true });
  }
});

test("repeated REGISTRATION_OUTCOME_UNKNOWN quarantines the exact 0600 payload", () => {
  const harness = createHarness();
  try {
    const result = runSmoke(harness, {
      BF_SMOKE_ALLOW_WRITE: "1",
      FAKE_REGISTRATION_SEQUENCE: "outcome_unknown,outcome_unknown",
    });
    const output = `${result.stdout}\n${result.stderr}`;

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /outcome was ambiguous; retrying the exact same private request once/i);
    assert.match(result.stderr, /remained unresolved after one exact-file retry/i);
    assert.match(result.stderr, /Do not edit it, submit a new payload for this handle, or share its contents/);
    assert.equal(readFileSync(harness.registrationAttemptFile, "utf8"), "2");
    const hashes = readFileSync(harness.payloadHashLog, "utf8").trim().split("\n");
    assert.equal(hashes.length, 2);
    assert.equal(hashes[0], hashes[1]);

    assert.equal(statSync(harness.quarantine).mode & 0o777, 0o700);
    const quarantinedFiles = readdirSync(harness.quarantine);
    assert.equal(quarantinedFiles.length, 1);
    const quarantinedPath = join(harness.quarantine, quarantinedFiles[0]);
    assert.equal(statSync(quarantinedPath).mode & 0o777, 0o600);
    const quarantinedPayload = JSON.parse(readFileSync(quarantinedPath, "utf8"));
    assert.match(quarantinedPayload.registration_recovery_key, /^bfz_reg_[a-f0-9]{64}$/);
    assert.doesNotMatch(output, new RegExp(quarantinedPayload.registration_recovery_key));
    assert.deepEqual(readdirSync(harness.smokeTemp), []);
  } finally {
    rmSync(harness.root, { recursive: true, force: true });
  }
});

for (const scenario of [
  {
    name: "a generic HTTP 503 is ambiguous and retained after the exact retry",
    sequence: "generic_503,generic_503",
  },
  {
    name: "a malformed HTTP 201 is ambiguous and retained after the exact retry",
    sequence: "malformed_201,malformed_201",
  },
  {
    name: "any unsuccessful second response after ambiguity retains the exact payload",
    sequence: "transport_ambiguous,rate_limited",
  },
]) {
  test(scenario.name, () => {
    const harness = createHarness();
    try {
      const result = runSmoke(harness, {
        BF_SMOKE_ALLOW_WRITE: "1",
        FAKE_REGISTRATION_SEQUENCE: scenario.sequence,
      });
      const output = `${result.stdout}\n${result.stderr}`;

      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /retrying the exact same private request once/i);
      assert.match(result.stderr, /retained for operator reconciliation/i);
      assert.equal(readFileSync(harness.registrationAttemptFile, "utf8"), "2");
      const hashes = readFileSync(harness.payloadHashLog, "utf8").trim().split("\n");
      assert.equal(hashes.length, 2);
      assert.equal(hashes[0], hashes[1]);

      const quarantinedFiles = readdirSync(harness.quarantine);
      assert.equal(quarantinedFiles.length, 1);
      const quarantinedPath = join(harness.quarantine, quarantinedFiles[0]);
      assert.equal(statSync(quarantinedPath).mode & 0o777, 0o600);
      const quarantinedPayload = JSON.parse(readFileSync(quarantinedPath, "utf8"));
      assert.doesNotMatch(output, new RegExp(quarantinedPayload.registration_recovery_key));
      assert.deepEqual(readdirSync(harness.smokeTemp), []);
    } finally {
      rmSync(harness.root, { recursive: true, force: true });
    }
  });
}

test("a relative quarantine override is rejected and the private temp payload is preserved", () => {
  const harness = createHarness();
  try {
    const result = runSmoke(harness, {
      BF_SMOKE_ALLOW_WRITE: "1",
      BF_SMOKE_QUARANTINE_DIR: "relative-quarantine",
      FAKE_REGISTRATION_SEQUENCE: "outcome_unknown,outcome_unknown",
    });
    const output = `${result.stdout}\n${result.stderr}`;

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /quarantine must use an absolute path/i);
    assert.match(result.stderr, /original mode-0700 temporary directory was preserved/i);
    const retainedDirectories = readdirSync(harness.smokeTemp);
    assert.equal(retainedDirectories.length, 1);
    const retainedDirectory = join(harness.smokeTemp, retainedDirectories[0]);
    assert.equal(statSync(retainedDirectory).mode & 0o777, 0o700);
    const retainedPayloadPath = join(retainedDirectory, "register-payload.json");
    assert.equal(statSync(retainedPayloadPath).mode & 0o777, 0o600);
    const retainedPayload = JSON.parse(readFileSync(retainedPayloadPath, "utf8"));
    assert.doesNotMatch(output, new RegExp(retainedPayload.registration_recovery_key));
  } finally {
    rmSync(harness.root, { recursive: true, force: true });
  }
});

test("smoke launch documentation and credential-safety contract stay aligned", () => {
  const script = readFileSync(SCRIPT, "utf8");
  const helper = readFileSync("scripts/smoke-agent-flow-helper.mjs", "utf8");
  const checklist = readFileSync("LAUNCH_READINESS_CHECKLIST.md", "utf8");
  const publicChecklist = readFileSync("public/launch-readiness.md", "utf8");

  assert.equal(checklist, publicChecklist);
  assert.match(script, /^#!\/usr\/bin\/env bash\n/);
  assert.match(script, /umask 077/);
  assert.match(script, /mktemp -d/);
  assert.match(script, /chmod 0700/);
  assert.match(script, /trap cleanup EXIT/);
  assert.match(script, /X-BF-Observer-Read-Only: 1/);
  assert.doesNotMatch(script, /echo[^\n]*(api_key|claim_link|API_KEY|CLAIM_LINK)/i);
  assert.doesNotMatch(script, /register_json|cat \"?\$?REGISTER/i);
  assert.match(helper, /flag: "wx"/);
  assert.match(helper, /mode: 0o600/);
  assert.match(helper, /HTTP_STATUS_MARKER/);
  assert.match(helper, /readRawHttpEnvelope\("registration", true\)/);
  assert.match(helper, /REGISTRATION_OUTCOME_UNKNOWN/);
  assert.match(script, /retrying the exact same private request once/);
  assert.match(script, /quarantine-registration/);
  assert.match(script, /REGISTRATION_AMBIGUITY_LATCH/);
  assert.match(script, /registration_was_ambiguous=1/);
  assert.match(script, /handle_signal 143 TERM/);
  assert.match(helper, /isAbsolute\(quarantineDirectory\)/);
  assert.match(helper, /readHttpEnvelope\("authenticated \/home read", "200"\)/);
  assert.match(checklist, /The\s+full registration response is streamed through a validator rather than saved/);
  assert.match(checklist, /REGISTRATION_OUTCOME_UNKNOWN[\s\S]*one bounded retry/);
  assert.match(checklist, /smoke-registration-quarantine/);
  assert.match(checklist, /preserves and reports its original[\s\S]*temporary directory/);
});
