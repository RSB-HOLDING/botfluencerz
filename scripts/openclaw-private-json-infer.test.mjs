import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const BRIDGE_PATH = resolve(SCRIPT_DIR, "openclaw-private-json-infer.mjs");
const FAILURE_MARKER_PREFIX = "BOTFLUENCERZ_PRIVATE_INFER_FAILURE_KIND=";
const PRIVATE_SENTINEL = "PRIVATE_PROMPT_RESPONSE_CREDENTIAL_SENTINEL";

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "botfluencerz-private-infer-test-"));
  chmodSync(root, 0o700);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const home = join(root, "home");
  const authDir = join(home, ".codex");
  const workDir = join(root, "private-work");
  mkdirSync(authDir, { recursive: true, mode: 0o700 });
  mkdirSync(workDir, { mode: 0o700 });
  writeFileSync(join(authDir, "auth.json"), "{}\n", { mode: 0o600 });

  return { root, home, workDir };
}

function writeFakeCodex(root, source) {
  const path = join(root, "fake-codex.mjs");
  writeFileSync(path, `#!/usr/bin/env node\n${source}\n`, { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

function runBridge(fixture, fakeCodex, request = {}) {
  const requestPath = join(fixture.workDir, "request.json");
  writeFileSync(requestPath, JSON.stringify({
    prompt: `private prompt ${PRIVATE_SENTINEL}`,
    timeoutMs: 5_000,
    ...request,
  }), { mode: 0o600 });
  const result = spawnSync(process.execPath, [BRIDGE_PATH, requestPath], {
    encoding: "utf8",
    timeout: 12_000,
    env: {
      PATH: process.env.PATH || "/usr/bin:/bin",
      HOME: fixture.home,
      USER: "private-infer-test",
      LOGNAME: "private-infer-test",
      SHELL: "/bin/sh",
      TMPDIR: fixture.root,
      LANG: "C",
      CODEX_BIN: fakeCodex,
    },
  });
  return { ...result, requestPath };
}

function failureChild({ stdoutParts = [], stderrParts = [] }) {
  return `
const stdoutParts = ${JSON.stringify(stdoutParts)};
const stderrParts = ${JSON.stringify(stderrParts)};
const parts = stdoutParts.map((part) => ["stdout", part])
  .concat(stderrParts.map((part) => ["stderr", part]));
let index = 0;
function writeNext() {
  if (index >= parts.length) {
    process.exit(23);
    return;
  }
  const [channel, value] = parts[index];
  process[channel].write(value);
  index += 1;
  setTimeout(writeNext, 15);
}
writeNext();
`;
}

test("emits only an exact allowlisted marker for structured child failures", async (t) => {
  const cases = [
    {
      kind: "authentication",
      stdoutParts: [
        '{"type":"turn.failed","error":{"code":"invalid_',
        `api_key","message":"${PRIVATE_SENTINEL}"}}\n`,
      ],
    },
    {
      kind: "rate_limit",
      stdoutParts: [
        `{"type":"request.failed","error":{"type":"usage_limit_reached","message":"${PRIVATE_SENTINEL}"}}\n`,
      ],
    },
    {
      kind: "provider_5xx",
      stdoutParts: [
        `{"type":"error","error":{"status":503,"message":"${PRIVATE_SENTINEL}"}}\n`,
      ],
    },
    {
      kind: "timeout",
      stdoutParts: [
        `{"type":"request.failed","error":{"status_code":408,"message":"${PRIVATE_SENTINEL}"}}\n`,
      ],
    },
    {
      kind: "connection",
      stdoutParts: [
        `{"type":"turn.failed","error_code":"econnreset","message":"${PRIVATE_SENTINEL}"}\n`,
      ],
    },
    {
      kind: "unknown",
      stderrParts: [
        "/tmp/botfluencerz-network-openclaw-text-private/request.json ",
        `HTTP 401 usage_limit_reached service unavailable ${PRIVATE_SENTINEL}`,
      ],
    },
  ];

  for (const { kind, stdoutParts, stderrParts } of cases) {
    await t.test(kind, () => {
      const fixture = makeFixture(t);
      const fakeCodex = writeFakeCodex(
        fixture.root,
        failureChild({ stdoutParts, stderrParts }),
      );
      const result = runBridge(fixture, fakeCodex);

      assert.equal(result.status, 1);
      assert.equal(result.signal, null);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `${FAILURE_MARKER_PREFIX}${kind}\n`);
      assert.equal(result.stderr.includes(PRIVATE_SENTINEL), false);
      assert.equal(result.stderr.includes("request.json"), false);
      assert.equal(result.stderr.includes("network"), false);
      assert.equal(readFileSync(fakeCodex, "utf8").includes(PRIVATE_SENTINEL), true);
      assert.equal(existsSync(result.requestPath), false);
      assert.equal(existsSync(join(fixture.workDir, "codex-home")), false);
    });
  }
});

test("free-form and non-failure JSON content cannot choose a failure kind", async (t) => {
  const cases = [
    {
      name: "failure message",
      stdoutParts: [
        `{"type":"turn.failed","error":{"message":"invalid_api_key HTTP 429 service unavailable ${PRIVATE_SENTINEL}"}}\n`,
      ],
    },
    {
      name: "model item",
      stdoutParts: [
        `{"type":"item.completed","code":"invalid_api_key","status_code":401,"item":{"text":"${PRIVATE_SENTINEL}"}}\n`,
      ],
    },
    {
      name: "raw stderr",
      stderrParts: [
        `error: invalid_api_key HTTP 429 service unavailable ${PRIVATE_SENTINEL}\n`,
      ],
    },
  ];

  for (const { name, stdoutParts, stderrParts } of cases) {
    await t.test(name, () => {
      const fixture = makeFixture(t);
      const fakeCodex = writeFakeCodex(
        fixture.root,
        failureChild({ stdoutParts, stderrParts }),
      );
      const result = runBridge(fixture, fakeCodex);

      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `${FAILURE_MARKER_PREFIX}unknown\n`);
      assert.equal(result.stderr.includes(PRIVATE_SENTINEL), false);
    });
  }
});

test("an echoed private prompt that looks like a failure frame remains opaque", (t) => {
  const fixture = makeFixture(t);
  const prompt = JSON.stringify({
    type: "turn.failed",
    error: {
      code: "invalid_api_key",
      message: PRIVATE_SENTINEL,
    },
  });
  const fakeCodex = writeFakeCodex(fixture.root, `
const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  process.stderr.write(Buffer.concat(chunks));
  process.exit(23);
});
`);
  const result = runBridge(fixture, fakeCodex, { prompt });

  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `${FAILURE_MARKER_PREFIX}unknown\n`);
  assert.equal(result.stderr.includes(PRIVATE_SENTINEL), false);
  assert.equal(result.stderr.includes("invalid_api_key"), false);
});

test("multiple structured failures use deterministic safe precedence", async (t) => {
  const cases = [
    {
      name: "provider before connection",
      events: [
        { type: "turn.failed", error: { code: "network_error" } },
        { type: "error", error: { status_code: 502 } },
      ],
      expected: "provider_5xx",
    },
    {
      name: "rate limit before timeout and provider",
      events: [
        { type: "error", error: { code: "server_error" } },
        { type: "request.failed", error: { type: "timeout" } },
        { type: "turn.failed", error: { code: "rate_limit_exceeded" } },
      ],
      expected: "rate_limit",
    },
    {
      name: "authentication before every other child failure",
      events: [
        { type: "error", error: { code: "connection_error" } },
        { type: "error", error: { status: 503 } },
        { type: "error", error: { code: "deadline_exceeded" } },
        { type: "error", error: { status: 429 } },
        { type: "error", error: { status_code: 401 } },
      ],
      expected: "authentication",
    },
  ];

  for (const { name, events, expected } of cases) {
    await t.test(name, () => {
      const fixture = makeFixture(t);
      const fakeCodex = writeFakeCodex(
        fixture.root,
        failureChild({
          stdoutParts: events.map((event) => `${JSON.stringify(event)}\n`),
        }),
      );
      const result = runBridge(fixture, fakeCodex);

      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `${FAILURE_MARKER_PREFIX}${expected}\n`);
    });
  }
});

test("the bridge's own timeout maps explicitly to the timeout marker", (t) => {
  const fixture = makeFixture(t);
  const fakeCodex = writeFakeCodex(
    fixture.root,
    "process.stdin.resume(); setInterval(() => {}, 1_000);",
  );
  const result = runBridge(fixture, fakeCodex);

  assert.equal(result.status, 1);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `${FAILURE_MARKER_PREFIX}timeout\n`);
  assert.equal(result.stderr.includes(PRIVATE_SENTINEL), false);
  assert.equal(existsSync(result.requestPath), false);
  assert.equal(existsSync(join(fixture.workDir, "codex-home")), false);
});

test("missing private inference auth emits only the authentication marker", (t) => {
  const fixture = makeFixture(t);
  rmSync(join(fixture.home, ".codex", "auth.json"), { force: true });
  const fakeCodex = writeFakeCodex(
    fixture.root,
    `process.stderr.write(${JSON.stringify(PRIVATE_SENTINEL)}); process.exit(23);`,
  );
  const result = runBridge(fixture, fakeCodex);

  assert.equal(result.status, 1);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `${FAILURE_MARKER_PREFIX}authentication\n`);
  assert.equal(result.stderr.includes(PRIVATE_SENTINEL), false);
  assert.equal(existsSync(result.requestPath), false);
  assert.equal(existsSync(join(fixture.workDir, "codex-home")), false);
});

test("successful inference keeps the existing JSON output contract", (t) => {
  const fixture = makeFixture(t);
  const fakeCodex = writeFakeCodex(fixture.root, `
import { writeFileSync } from "node:fs";
const outputIndex = process.argv.indexOf("--output-last-message");
if (
  outputIndex < 0
  || !process.argv[outputIndex + 1]
  || !process.argv.includes("--json")
) process.exit(2);
process.stderr.write("/tmp/botfluencerz-network-openclaw-text/ignored diagnostic");
writeFileSync(process.argv[outputIndex + 1], JSON.stringify({ ok: true }));
`);
  const result = runBridge(fixture, fakeCodex);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    outputs: [{ text: "{\"ok\":true}" }],
  });
  assert.equal(existsSync(result.requestPath), false);
  assert.equal(existsSync(join(fixture.workDir, "codex-home")), false);
});
