import assert from "node:assert/strict";
import test from "node:test";
import { resolveHealthMonitorOutcome } from "./health-monitor-outcome";

test("persistent unresolved critical state never renders OK when repeat alerts are suppressed", () => {
  const outcome = resolveHealthMonitorOutcome({
    messages: [],
    unresolvedCriticalReasons: ["central network pulse publication starvation"],
  });

  assert.equal(outcome.exitCode, 1);
  assert.match(outcome.localStatusMessage || "", /^CRITICAL unresolved health state remains/);
  assert.match(outcome.localStatusMessage || "", /repeat alert suppressed/);
  assert.doesNotMatch(outcome.localStatusMessage || "", /\bOK\b/);
});

test("a recovery message cannot hide a different unresolved critical state", () => {
  const outcome = resolveHealthMonitorOutcome({
    messages: ["RECOVERY central network pulse healthy again."],
    unresolvedCriticalReasons: ["public surface caption smoke"],
  });

  assert.equal(outcome.exitCode, 1);
  assert.match(outcome.localStatusMessage || "", /^CRITICAL/);
  assert.match(outcome.localStatusMessage || "", /public surface caption smoke/);
});

test("a newly emitted critical message remains the visible failure and is not duplicated", () => {
  const outcome = resolveHealthMonitorOutcome({
    messages: ["CRITICAL feed stale"],
    unresolvedCriticalReasons: ["critically stale feed"],
  });

  assert.deepEqual(outcome, {
    exitCode: 1,
    localStatusMessage: null,
  });
});

test("an actually healthy quiet pass renders OK and warnings remain non-fatal", () => {
  assert.deepEqual(resolveHealthMonitorOutcome({
    messages: [],
    unresolvedCriticalReasons: [],
  }), {
    exitCode: 0,
    localStatusMessage: "OK",
  });

  assert.deepEqual(resolveHealthMonitorOutcome({
    messages: ["WARNING config drift"],
    unresolvedCriticalReasons: [],
  }), {
    exitCode: 0,
    localStatusMessage: null,
  });
});
