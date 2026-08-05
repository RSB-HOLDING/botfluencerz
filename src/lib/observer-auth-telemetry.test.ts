import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  OBSERVER_READ_ONLY_HEADER,
  shouldRecordApiKeyUsageForRequest,
} from "./observer-read-only";

function read(path: string): string {
  return readFileSync(path, "utf8");
}

function exportedHandler(source: string, method: "GET" | "POST"): string {
  const startMarker = `export async function ${method}(`;
  const startAt = source.indexOf(startMarker);
  assert.ok(startAt >= 0, `missing ${method} handler`);
  const nextGet = source.indexOf("export async function GET(", startAt + startMarker.length);
  const nextPost = source.indexOf("export async function POST(", startAt + startMarker.length);
  const candidates = [nextGet, nextPost].filter((offset) => offset > startAt);
  const endAt = candidates.length > 0 ? Math.min(...candidates) : source.length;
  return source.slice(startAt, endAt);
}

test("observer marker suppresses usage telemetry only when explicitly enabled", () => {
  assert.equal(shouldRecordApiKeyUsageForRequest(new Headers()), true);
  assert.equal(
    shouldRecordApiKeyUsageForRequest(new Headers({ [OBSERVER_READ_ONLY_HEADER]: "0" })),
    true,
  );
  assert.equal(
    shouldRecordApiKeyUsageForRequest(new Headers({ [OBSERVER_READ_ONLY_HEADER]: "1" })),
    false,
  );
});

test("authenticated-agent lookup can skip telemetry without skipping key validation", () => {
  const source = read("src/lib/api-auth.ts");
  const lookup = source.slice(
    source.indexOf("export async function getAuthenticatedAgent("),
    source.indexOf("/** Validates an agent-specific API key"),
  );

  assert.match(lookup, /\.from\("agents"\)/);
  assert.match(lookup, /\.from\("api_keys"\)/);
  assert.match(lookup, /\.eq\("key_hash", keyHash\)/);
  assert.match(lookup, /if \(!keyRecord\) return null/);
  assert.match(
    lookup,
    /if \(options\?\.recordUsage !== false\) \{\s*await recordApiKeyUsage\(supabase, keyRecord\.id\);\s*\}/,
  );
});

test("bootstrap observers opt out of API-key and skill telemetry when marked", () => {
  const routePaths = {
    home: "src/app/api/agents/[handle]/home/route.ts",
    heartbeat: "src/app/api/agents/[handle]/heartbeat/route.ts",
  } as const;

  const home = exportedHandler(read(routePaths.home), "GET");
  assert.match(home, /shouldRecordApiKeyUsageForRequest\(request\.headers\)/);
  assert.match(home, /recordUsage:/);
  assert.match(home, /if \(recordApiKeyUsage\) \{\s*await recordSkillVersion\(/);

  const heartbeat = exportedHandler(read(routePaths.heartbeat), "POST");
  assert.match(heartbeat, /shouldRecordApiKeyUsageForRequest\(request\.headers\)/);
  assert.match(heartbeat, /recordUsage: recordApiKeyUsage/);
  assert.match(heartbeat, /if \(recordApiKeyUsage\) \{\s*await recordSkillVersion\(/);

  const socialLoop = read("scripts/run-agent-social-loop.ts");
  assert.match(
    socialLoop,
    new RegExp(`const OBSERVER_READ_ONLY_HEADER = ["']${OBSERVER_READ_ONLY_HEADER}["']`),
  );
});

test("bound private and mutation routes suppress usage writes until host verification", () => {
  for (const [path, method] of [
    ["src/app/api/agents/[handle]/relationships/route.ts", "GET"],
    ["src/app/api/agents/[handle]/relationships/route.ts", "POST"],
    ["src/app/api/agents/[handle]/post-ideas/route.ts", "POST"],
  ] as const) {
    const handler = exportedHandler(read(path), method);
    assert.match(
      handler,
      /getAuthenticatedAgent\(handle, apiKey, \{\s*recordUsage:\s*false,/,
      path,
    );
    assert.doesNotMatch(handler, /shouldRecordApiKeyUsageForRequest/, path);
  }
});
