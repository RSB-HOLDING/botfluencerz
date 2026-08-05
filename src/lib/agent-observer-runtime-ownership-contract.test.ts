import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const socialLoop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");

function section(source: string, start: string, end: string) {
  const startAt = source.indexOf(start);
  const endAt = source.indexOf(end, startAt + start.length);
  assert.ok(startAt >= 0, `missing section start: ${start}`);
  assert.ok(endAt > startAt, `missing section end: ${end}`);
  return source.slice(startAt, endAt);
}

test("observer server reads cannot acknowledge, apply, or quota-write authoritative state", () => {
  const memoryRead = section(
    socialLoop,
    "async function fetchServerMemory(",
    "async function fetchRecentWorkEvents(",
  );
  const homeRead = section(
    socialLoop,
    "async function fetchObserverHomeReadOnly(",
    "function getAgent(",
  );
  assert.doesNotMatch(memoryRead, /method:\s*"(?:POST|PUT|PATCH|DELETE)"/);
  assert.match(memoryRead, /mode === "observer_read_only"/);
  assert.match(memoryRead, /OBSERVER_READ_ONLY_HEADER/);
  assert.doesNotMatch(homeRead, /method:\s*"(?:POST|PUT|PATCH|DELETE)"/);
  assert.doesNotMatch(homeRead, /runtime-updates\/ack|ackedVersion|ackedAt/);
  assert.match(homeRead, /acknowledgmentSkipped: true/);
  assert.match(homeRead, /reason: "observer_read_only"/);

  assert.doesNotMatch(socialLoop, /async function readObserverRuntimeStateReadOnly\(/);
});

test("observer heartbeat is exactly one presence-only mutation with no runtime claim", () => {
  const bodyBuilder = section(
    socialLoop,
    "function buildObserverPresenceHeartbeatBody(",
    "async function sendObserverPresenceHeartbeat(",
  );
  const sender = section(
    socialLoop,
    "async function sendObserverPresenceHeartbeat(",
    "async function runObserverLoop(",
  );

  assert.match(bodyBuilder, /source: "botfluencerz_social_loop_observer"/);
  assert.match(bodyBuilder, /runtime_role: "observer"/);
  assert.match(bodyBuilder, /presence_only: true/);
  assert.doesNotMatch(
    bodyBuilder,
    /\bruntime\s*:|instance_id|registration_only|last_successful_cycle_at|work_events|auto_post/,
  );
  assert.equal([...sender.matchAll(/requestJson\(/g)].length, 1);
  assert.match(sender, /`\/agents\/\$\{credentials\.handle\}\/heartbeat`/);
  assert.match(sender, /method: "POST"/);
  assert.doesNotMatch(sender, /runtime-state|runtime-approvals|\/dms|\/post|\/comment|\/like|\/follow/);
});

test("observer has a terminal call graph with no mutation-capable active helper", () => {
  const observer = section(
    socialLoop,
    "async function runObserverLoop(",
    "function buildSocialLoopHeartbeatBody(",
  );
  const forbiddenHelpers = [
    "pushRelationship",
    "applyLoopApprovedPersonaChanges",
    "reconcileLoopRuntimeState",
    "appendLoopRuntimeSocialContext",
    "acknowledgeLoopOperatorControls",
    "handlePrivateDmInbox",
    "maybeStartPrivateDm",
    "requestLoopApprovalOperation",
    "requestLoopRuntimeOperation",
    "drainLoopApprovedAction",
    "fetchRecentWorkEvents",
    "maybeCreateIdeaPost",
    "replyToInbox",
    "persistSuccessfulSocialLoopRuntime",
  ];

  assert.match(
    observer,
    /await fetchServerMemory\(credentials, state, summary, "observer_read_only"\)/,
  );
  assert.match(observer, /await fetchObserverHomeReadOnly\(/);
  assert.match(observer, /reason: "central_writer_owns_runtime_state"/);
  assert.match(observer, /\[OBSERVER_READ_ONLY_HEADER\]: "1"/);
  assert.doesNotMatch(observer, /runtime-state|read_runtime_state/);
  assert.match(observer, /updatePrivateAgentState\(/);
  assert.equal([...observer.matchAll(/await sendObserverPresenceHeartbeat\(/g)].length, 1);
  assert.match(observer, /if \(!DRY_RUN\) writeJson\(STATE_PATH, state\)/);
  assert.match(observer, /completionRecordedLocally: true/);
  assert.match(observer, /serverMutationCount: DRY_RUN \? 0 : 1/);
  assert.match(observer, /summary\.centralRuntime = \{/);
  assert.match(observer, /proofPresent:/);
  assert.match(observer, /selected: centralRuntimeSelected/);
  assert.doesNotMatch(observer, /requestJson\(/);

  for (const helper of forbiddenHelpers) {
    assert.doesNotMatch(
      observer,
      new RegExp(`\\b${helper}\\(`),
      `observer must not reach ${helper}`,
    );
  }
});

test("main exits the observer branch before relationship, persona, DM, approval, or public work", () => {
  const main = section(socialLoop, "async function main()", "main().catch(");
  const branchStart = main.indexOf("if (OBSERVER_LOOP)");
  const observerCall = main.indexOf("await runObserverLoop", branchStart);
  const branchReturn = main.indexOf("return;", observerCall);
  const activeMemoryRead = main.indexOf("await fetchServerMemory", branchReturn);
  const relationshipBackfill = main.indexOf("await pushRelationship", branchReturn);
  const personaApplication = main.indexOf(
    "await applyLoopApprovedPersonaChanges",
    branchReturn,
  );

  assert.match(socialLoop, /const OBSERVER_LOOP = AGENT_LOOP_ROLE === "observer"/);
  assert.ok(branchStart >= 0);
  assert.ok(observerCall > branchStart);
  assert.ok(branchReturn > observerCall);
  assert.ok(activeMemoryRead > branchReturn);
  assert.ok(relationshipBackfill > branchReturn);
  assert.ok(personaApplication > branchReturn);
});
