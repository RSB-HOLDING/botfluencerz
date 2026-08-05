import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const repair = readFileSync("scripts/repair-network-post-failure-starvation.ts", "utf8");

test("failure-store repair shares the wrapper lock and blocks direct pulse starts", () => {
  assert.match(repair, /BOTFLUENCERZ_NETWORK_PULSE_LOCK_DIR/);
  assert.match(repair, /botfluencerz-network-pulse\.lock/);
  assert.match(repair, /mkdirSync\(lockDir, \{ mode: 0o700 \}\)/);
  assert.match(repair, /repair\.active/);
  assert.match(pulse, /NETWORK_POST_FAILURE_REPAIR_SENTINEL/);
  assert.match(pulse, /existsSync\(NETWORK_POST_FAILURE_REPAIR_SENTINEL\)/);
});

test("cooling a prior archive cannot reintroduce stale archive metadata", () => {
  assert.match(
    pulse,
    /store\.entries\[fingerprint\] = failure\.idea as NetworkPostFailureEntry/,
  );
  assert.doesNotMatch(
    pulse,
    /store\.entries\[fingerprint\] = \{ \.\.\.prior, \.\.\.failure\.idea \}/,
  );
});

test("bounded creative retirement is enabled only by the network failure store", () => {
  assert.match(pulse, /retireCreativeFailures: true/);
});
