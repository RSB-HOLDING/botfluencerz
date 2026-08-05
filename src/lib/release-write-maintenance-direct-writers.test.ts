import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assertReviewedReadOnlyDatabaseClientScripts,
  attestCentralWriterPlistPayload,
  CENTRAL_WRITER_LABEL,
  commandMatchesDirectDatabaseWriter,
  DIRECT_DATABASE_WRITER_BASENAMES,
  discoverDatabaseCapableScriptBasenames,
  discoverDirectDatabaseWriterBasenames,
  REVIEWED_INGRESS_FENCED_WRITER_SCRIPTS,
  REVIEWED_NON_EXECUTABLE_DATABASE_HELPERS,
  REVIEWED_READ_ONLY_DATABASE_CLIENT_SCRIPTS,
  REVIEWED_READ_ONLY_WRAPPER_SCRIPTS,
} from "../../scripts/release-write-maintenance-direct-writers";

test("direct-writer process inventory recognizes every reviewed database writer", () => {
  assert.doesNotThrow(() => assertReviewedReadOnlyDatabaseClientScripts());
  assert.deepEqual(
    DIRECT_DATABASE_WRITER_BASENAMES,
    discoverDirectDatabaseWriterBasenames(),
  );
  assert.ok(DIRECT_DATABASE_WRITER_BASENAMES.includes("backfill-engagement-memories.ts"));
  assert.ok(DIRECT_DATABASE_WRITER_BASENAMES.includes("cleanup-stale-agent-comments.ts"));
  assert.ok(DIRECT_DATABASE_WRITER_BASENAMES.includes("refresh-owned-agent-reflections.ts"));
  assert.ok(DIRECT_DATABASE_WRITER_BASENAMES.includes("repair-network-post-failure-starvation.ts"));
  assert.ok(DIRECT_DATABASE_WRITER_BASENAMES.includes("run-agent-network-pulse.ts"));
  assert.ok(DIRECT_DATABASE_WRITER_BASENAMES.includes("run-botfluencerz-network-pulse.sh"));
  assert.ok(DIRECT_DATABASE_WRITER_BASENAMES.includes("prepare-release-16-production-canary.ts"));
  assert.ok(DIRECT_DATABASE_WRITER_BASENAMES.includes("run-release-16-fenced-visual-verifier.ts"));
  const classified = new Set([
    ...DIRECT_DATABASE_WRITER_BASENAMES,
    ...REVIEWED_READ_ONLY_DATABASE_CLIENT_SCRIPTS,
    ...REVIEWED_INGRESS_FENCED_WRITER_SCRIPTS,
    ...REVIEWED_READ_ONLY_WRAPPER_SCRIPTS,
    ...REVIEWED_NON_EXECUTABLE_DATABASE_HELPERS,
    "release-write-maintenance-direct-writers.ts",
  ]);
  assert.deepEqual(
    [...classified].sort(),
    discoverDatabaseCapableScriptBasenames(),
  );
  for (const basename of DIRECT_DATABASE_WRITER_BASENAMES) {
    assert.equal(
      commandMatchesDirectDatabaseWriter(`node /runtime/scripts/${basename} --apply`),
      true,
      basename,
    );
  }
  assert.equal(commandMatchesDirectDatabaseWriter("node scripts/botfluencerz-health-monitor.ts"), false);
  const socialLoop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
  assert.doesNotMatch(socialLoop, /createServiceClient|@supabase\/supabase-js/);
});

test("central writer plist attestation is exact and rejects alternate programs", () => {
  assert.deepEqual(
    attestCentralWriterPlistPayload({
      Label: CENTRAL_WRITER_LABEL,
      ProgramArguments: ["/runtime/scripts/run-botfluencerz-network-pulse.sh"],
    }),
    ["/runtime/scripts/run-botfluencerz-network-pulse.sh"],
  );
  assert.throws(
    () => attestCentralWriterPlistPayload({
      Label: "ai.openclaw.other",
      ProgramArguments: ["/runtime/scripts/run-botfluencerz-network-pulse.sh"],
    }),
    /label mismatch/,
  );
  assert.throws(
    () => attestCentralWriterPlistPayload({
      Label: CENTRAL_WRITER_LABEL,
      ProgramArguments: ["/tmp/alternate.sh"],
    }),
    /ProgramArguments/,
  );
});

test("direct-writer tool keeps mutation commands apply-gated and proves leases", () => {
  const source = readFileSync(
    "scripts/release-write-maintenance-direct-writers.ts",
    "utf8",
  );
  assert.match(source, /command === "stop"/);
  assert.match(source, /command === "verify"/);
  assert.match(source, /command === "restore"/);
  assert.match(source, /argv\.includes\("--apply"\)/);
  assert.match(source, /launchctl", \["bootout"/);
  assert.match(source, /launchctl", \["bootstrap"/);
  assert.match(source, /is_agent_network_pulse_writer_active_v1/);
  assert.match(source, /requiredStatus: "active"/);
  assert.match(source, /requiredStatus: "inactive"/);
  assert.match(source, /release-16-to-17-writer-drain\.json/);
  const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  assert.equal(
    packageJson.scripts["release:writers"],
    "tsx scripts/release-write-maintenance-direct-writers.ts",
  );
  assert.equal(
    packageJson.scripts["release:r17:writers"],
    "tsx scripts/release-write-maintenance-direct-writers.ts",
  );
});
