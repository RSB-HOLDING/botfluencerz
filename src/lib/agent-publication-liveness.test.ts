import assert from "node:assert/strict";
import test from "node:test";

import {
  assessSilenceFloorMaterial,
} from "@/lib/agent-publication-liveness";

test("non-fresh floor candidates do not consume the budget before a due project", () => {
  let attempts = 0;
  for (const hasFreshMaterial of [false, false, true]) {
    const assessment = assessSilenceFloorMaterial({
      tier: 3,
      floorAttemptRequested: true,
      hasSelectedCandidate: true,
      candidateDisposition: "consider_candidate",
      hasFreshMaterial,
    });
    if (assessment.consumeFloorAttemptBudget) attempts += 1;
  }

  assert.equal(attempts, 1);
  assert.deepEqual(assessSilenceFloorMaterial({
    tier: 3,
    floorAttemptRequested: true,
    hasSelectedCandidate: true,
    candidateDisposition: "consider_candidate",
    hasFreshMaterial: false,
  }), {
    materialState: "material_starved",
    consumeFloorAttemptBudget: false,
  });
});

test("tier-three no-candidate pressure distinguishes honest silence from waiting", () => {
  assert.deepEqual(assessSilenceFloorMaterial({
    tier: 3,
    floorAttemptRequested: false,
    hasSelectedCandidate: false,
    candidateDisposition: "stay_quiet",
    hasFreshMaterial: null,
  }), {
    materialState: "material_starved",
    consumeFloorAttemptBudget: false,
  });
  for (const candidateDisposition of ["wait", "blocked"] as const) {
    assert.deepEqual(assessSilenceFloorMaterial({
      tier: 3,
      floorAttemptRequested: false,
      hasSelectedCandidate: false,
      candidateDisposition,
      hasFreshMaterial: null,
    }), {
      materialState: "candidate_deferred",
      consumeFloorAttemptBudget: false,
    });
  }
});

test("floor-attempt accounting reaches its budget only through earned fresh attempts", () => {
  const floorPostBudget = 2;
  let floorAttemptsThisRun = 0;
  const evaluations = [false, true, false, true, true];
  const consumed: boolean[] = [];

  for (const hasFreshMaterial of evaluations) {
    if (floorAttemptsThisRun >= floorPostBudget) break;
    const assessment = assessSilenceFloorMaterial({
      tier: 3,
      floorAttemptRequested: true,
      hasSelectedCandidate: true,
      candidateDisposition: "consider_candidate",
      hasFreshMaterial,
    });
    consumed.push(assessment.consumeFloorAttemptBudget);
    if (assessment.consumeFloorAttemptBudget) floorAttemptsThisRun += 1;
  }

  assert.deepEqual(consumed, [false, true, false, true]);
  assert.equal(floorAttemptsThisRun, floorPostBudget);
});
