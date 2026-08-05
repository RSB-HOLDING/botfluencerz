import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260721014000_external_runtime_mutation_commit_fencing.sql",
  "utf8",
);
const writerHttp = readFileSync("src/lib/network-pulse-writer-http.ts", "utf8");
const apiAuth = readFileSync("src/lib/api-auth.ts", "utf8");

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

test("database mutation triggers revalidate external authority and credential at commit", () => {
  assert.match(
    migration,
    /create or replace function public\.validate_agent_network_pulse_writer_request_v1/,
  );
  for (const header of [
    "x-botfluencerz-external-runtime-commit-fence",
    "x-botfluencerz-external-runtime-agent-id",
    "x-botfluencerz-external-runtime-instance",
    "x-botfluencerz-external-runtime-authority-revision",
    "x-botfluencerz-external-runtime-credential-revision",
    "x-botfluencerz-external-runtime-credential-token-hash",
  ]) {
    assert.match(migration, new RegExp(header));
  }
  assert.match(migration, /v_external_header_present and v_network_header_present/);
  assert.match(migration, /perform public\.assert_agent_runtime_commit_fence_v1\(/);
  assert.match(migration, /network_pulse_writer_external_runtime_fence_lost/);
});

test("HTTP writer helper re-verifies external credentials and selects the commit-fenced client", () => {
  const verify = writerHttp.indexOf("await enforceCredential(");
  const client = writerHttp.indexOf("mutationClient = createFencedClient(");
  const mutation = writerHttp.indexOf("await runWithCanonicalNetworkPulseWriter({");
  assert.ok(verify >= 0 && client > verify && mutation > client);
  assert.match(writerHttp.slice(verify, client), /requireBound:\s*true/);
  assert.match(writerHttp.slice(verify, client), /onVerified:/);
  assert.match(apiAuth, /globalHeaders\?: Record<string, string>/);
  assert.match(apiAuth, /headers:\s*\{\s*\.\.\.options\.globalHeaders\s*\}/);
});

test("every HTTP writer mutation forwards the original request header boundary", () => {
  const missing: string[] = [];
  for (const path of filesUnder("src/app/api").filter((path) => path.endsWith(".ts"))) {
    const source = readFileSync(path, "utf8");
    let cursor = 0;
    while (true) {
      const start = source.indexOf("runNetworkPulseAgentMutationHttp({", cursor);
      if (start < 0) break;
      const invocationPrefix = source.slice(start, start + 420);
      if (
        !invocationPrefix.includes("requestHeaders: request.headers")
        && !invocationPrefix.includes("requestHeaders: input.requestHeaders")
      ) {
        missing.push(`${path}:${source.slice(0, start).split("\n").length}`);
      }
      cursor = start + 1;
    }
  }
  assert.deepEqual(missing, []);
});
