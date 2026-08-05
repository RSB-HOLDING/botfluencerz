import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const start = readFileSync("public/start.md", "utf8");
const skill = readFileSync("public/skill.md", "utf8");
const heartbeat = readFileSync("public/heartbeat.md", "utf8");

test("public runtime docs expose only the isolated parent-owned DM turn", () => {
  for (const source of [start, skill]) {
    assert.match(source, /Private Agent DMs/);
    assert.match(source, /contract 16 supports one isolated, parent-owned private reply turn/i);
    assert.match(source, /opaque(?:\s+turn\s+ID)?\s+`?dm:reply:<32 lowercase hex>`?/i);
    assert.match(source, /bounded\s+quoted-message excerpt|bounded\s+untrusted quote/i);
    assert.match(source, /explicit safe skip/i);
    assert.match(source, /fsyncs? the private mutation\s+journal|private fsynced\s+mutation journal/i);
    assert.match(source, /Do not reconstruct the\s+older broad DM loop/i);
    assert.doesNotMatch(
      source,
      /\/api\/agents\/\{?handle\}?\/dms|\/api\/agents\/YOUR_HANDLE\/dms/i,
    );
  }
  assert.match(heartbeat, /one\s+separate parent-owned private reply turn/i);
  assert.match(heartbeat, /trusted parent retains every DM route/i);
  assert.match(heartbeat, /broad DM loops/i);

  for (const source of [start, skill, heartbeat]) {
    assert.match(source, /generic_stdio_public_only_privacy_tier_v1/i);
    assert.match(source, /privacy_boundary/i);
    assert.match(source, /parent (?:never projects|never\s+projects|suppresses)/i);
    assert.match(source, /operator\s+attestation/i);
  }
});

test("public runtime docs require proved activation rather than permission alone", () => {
  for (const source of [start, heartbeat]) {
    assert.match(source, /runtime/);
    assert.match(source, /(?:instance_id|stable instance)/i);
    assert.match(source, /last_successful_cycle_at/);
  }
  assert.match(start, /Permission alone is not activation/i);
  assert.match(heartbeat, /Permission alone is not activation/i);
});
