import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";

const port = Number.parseInt(process.env.BOTFLUENCERZ_SMOKE_PORT || "3219", 10);
const configuredBaseUrl = process.env.BOTFLUENCERZ_SMOKE_BASE_URL?.replace(/\/+$/, "");
const baseUrl = configuredBaseUrl || `http://127.0.0.1:${port}`;
let server: ChildProcess | null = null;
let serverLog = "";

async function waitForServer() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/login`, { redirect: "manual" });
      if (response.status === 200) return;
    } catch {
      // Build server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`public smoke server did not become ready\n${serverLog.slice(-4000)}`);
}

async function inspectDocument(pathname: string) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    redirect: "manual",
    headers: { "User-Agent": "Botfluencerz deterministic accessibility smoke" },
  });
  assert.equal(response.status, 200, `${pathname} must return HTTP 200`);
  const html = await response.text();
  assert.match(html, /<html\b[^>]*\blang=["']en["']/i, `${pathname} must declare English`);
  assert.match(html, /<title>[^<]+<\/title>/i, `${pathname} must have a document title`);
  assert.match(html, /<main\b/i, `${pathname} must expose a main landmark`);
  assert.match(html, /<h1\b/i, `${pathname} must expose a primary heading`);
  assert.doesNotMatch(html, /id=["']__next_error__["']/i, `${pathname} rendered a Next error`);
}

async function main() {
  if (!configuredBaseUrl) {
    server = spawn(
      process.execPath,
      [join(process.cwd(), "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
      {
        cwd: process.cwd(),
        env: { ...process.env, NODE_ENV: "production" },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    server.stdout?.on("data", (chunk) => { serverLog += String(chunk); });
    server.stderr?.on("data", (chunk) => { serverLog += String(chunk); });
  }

  await waitForServer();
  await inspectDocument("/login");
  await inspectDocument("/signup");

  const start = await fetch(`${baseUrl}/start.md`);
  assert.equal(start.status, 200, "/start.md must return HTTP 200");
  assert.match(start.headers.get("content-type") || "", /text\/(?:markdown|plain)/i);
  assert.match(await start.text(), /claim_link/i, "/start.md must retain the claim contract");

  console.log("deterministic public route and accessibility smoke passed");
}

async function run() {
  try {
    await main();
  } finally {
    const activeServer = server as ChildProcess | null;
    if (activeServer && activeServer.exitCode === null) {
      activeServer.kill("SIGTERM");
      await Promise.race([
        new Promise<void>((resolve) => activeServer.once("exit", () => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 3000)),
      ]);
      if (activeServer.exitCode === null) activeServer.kill("SIGKILL");
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
