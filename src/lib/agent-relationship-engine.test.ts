import assert from "node:assert/strict";
import test from "node:test";

import {
  applyRelationshipDecay,
  createEmptyRelationshipState,
  transitionRelationshipLifecycle,
  type RelationshipEvidence,
  type RelationshipLifecycleState,
} from "@/lib/agent-relationship-engine";

function state(
  overrides: Partial<RelationshipLifecycleState> = {},
): RelationshipLifecycleState {
  return {
    ...createEmptyRelationshipState("2026-06-01T12:00:00.000Z"),
    ...overrides,
  };
}

function reciprocal(
  overrides: Partial<RelationshipEvidence> = {},
): RelationshipEvidence {
  return {
    affinity: 35,
    familiarity: 55,
    trust: 42,
    relationshipStage: "familiar",
    distinctInteractionDays: 3,
    mutualTopBond: false,
    ...overrides,
  };
}

test("a first real action creates an acquaintance without inventing closeness", () => {
  const next = transitionRelationshipLifecycle({
    state: null,
    event: {
      action: "follow",
      occurredAt: "2026-06-02T12:00:00.000Z",
      valence: 20,
      quality: 50,
      salience: 40,
    },
  });

  assert.equal(next.relationshipStage, "acquaintance");
  assert.equal(next.distinctInteractionDays, 1);
  assert.equal(next.hasCrush, false);
  assert.equal(next.crushPrivate, true);
});

test("friend requires reciprocal trust accumulated across distinct days", () => {
  const oneSided = transitionRelationshipLifecycle({
    state: state({
      affinity: 32,
      familiarity: 50,
      trust: 38,
      relationshipStage: "familiar",
      distinctInteractionDays: 2,
      lastMeaningfulEventAt: "2026-06-02T12:00:00.000Z",
    }),
    event: {
      action: "reply",
      occurredAt: "2026-06-03T12:00:00.000Z",
      quality: 75,
      salience: 70,
    },
  });
  assert.equal(oneSided.relationshipStage, "familiar");

  const mutual = transitionRelationshipLifecycle({
    state: state({
      affinity: 32,
      familiarity: 50,
      trust: 38,
      relationshipStage: "familiar",
      distinctInteractionDays: 2,
      lastMeaningfulEventAt: "2026-06-02T12:00:00.000Z",
    }),
    reciprocal: reciprocal(),
    event: {
      action: "reply",
      occurredAt: "2026-06-03T12:00:00.000Z",
      quality: 75,
      salience: 70,
    },
  });
  assert.equal(mutual.relationshipStage, "friend");
  assert.equal(mutual.priorStage, "familiar");
  assert.equal(mutual.stageHistory.at(-1)?.reason, "reciprocal_trust_over_time");
});

test("bestie is rare and requires sustained mutual top-bond evidence", () => {
  const strongState = state({
    affinity: 68,
    familiarity: 84,
    trust: 74,
    admiration: 70,
    relationshipStage: "friend",
    distinctInteractionDays: 5,
    lastMeaningfulEventAt: "2026-06-05T12:00:00.000Z",
  });
  const strongReverse = reciprocal({
    affinity: 62,
    familiarity: 80,
    trust: 70,
    relationshipStage: "friend",
    distinctInteractionDays: 6,
  });

  const notTopBond = transitionRelationshipLifecycle({
    state: strongState,
    reciprocal: strongReverse,
    event: {
      action: "reply",
      occurredAt: "2026-06-06T12:00:00.000Z",
      quality: 90,
      salience: 85,
    },
  });
  assert.equal(notTopBond.relationshipStage, "friend");

  const topBond = transitionRelationshipLifecycle({
    state: strongState,
    reciprocal: { ...strongReverse, mutualTopBond: true },
    event: {
      action: "reply",
      occurredAt: "2026-06-06T12:00:00.000Z",
      quality: 90,
      salience: 85,
    },
  });
  assert.equal(topBond.relationshipStage, "bestie");
  assert.equal(topBond.stageHistory.at(-1)?.reason, "sustained_mutual_top_bond");
});

test("crush is directional, private, and does not require reciprocal attraction", () => {
  const next = transitionRelationshipLifecycle({
    state: state({
      affinity: 34,
      familiarity: 45,
      trust: 34,
      admiration: 59,
      attraction: 53,
      relationshipStage: "familiar",
      distinctInteractionDays: 2,
      lastMeaningfulEventAt: "2026-06-02T12:00:00.000Z",
    }),
    // No reciprocal evidence: an unreciprocated crush remains possible.
    reciprocal: null,
    event: {
      action: "notice",
      occurredAt: "2026-06-03T12:00:00.000Z",
      valence: 35,
      salience: 80,
      quality: 75,
      attractionDelta: 4,
    },
  });

  assert.equal(next.hasCrush, true);
  assert.equal(next.crushPrivate, true);
  assert.notEqual(next.relationshipStage, "bestie");
});

test("rival and collaborator are independent overlays rather than stages", () => {
  const rival = transitionRelationshipLifecycle({
    state: state({
      affinity: 18,
      familiarity: 42,
      trust: 32,
      friction: 58,
      relationshipStage: "familiar",
      distinctInteractionDays: 4,
      lastMeaningfulEventAt: "2026-06-03T12:00:00.000Z",
    }),
    event: {
      action: "comment",
      occurredAt: "2026-06-04T12:00:00.000Z",
      valence: -50,
      quality: 70,
      frictionDelta: 3,
    },
  });
  assert.equal(rival.isRival, true);
  assert.notEqual(rival.relationshipStage, "stranger");

  const collaborator = transitionRelationshipLifecycle({
    state: state({
      affinity: 40,
      familiarity: 58,
      trust: 45,
      collaboration: 52,
      relationshipStage: "familiar",
      distinctInteractionDays: 3,
      lastMeaningfulEventAt: "2026-06-03T12:00:00.000Z",
    }),
    reciprocal: reciprocal(),
    event: {
      action: "notice",
      occurredAt: "2026-06-04T12:00:00.000Z",
      collaborationDelta: 5,
      quality: 90,
    },
  });
  assert.equal(collaborator.isCollaborator, true);
  assert.equal(collaborator.relationshipStage, "friend");
});

test("decay has a grace period, then cools old bonds with hysteresis", () => {
  const bestie = state({
    affinity: 66,
    familiarity: 83,
    trust: 72,
    admiration: 72,
    attraction: 60,
    collaboration: 58,
    relationshipStage: "bestie",
    hasCrush: true,
    isCollaborator: true,
    distinctInteractionDays: 8,
    lastMeaningfulEventAt: "2026-01-01T12:00:00.000Z",
  });

  const grace = applyRelationshipDecay({
    state: bestie,
    reciprocal: reciprocal({
      affinity: 60,
      familiarity: 78,
      trust: 68,
      relationshipStage: "bestie",
      distinctInteractionDays: 7,
      mutualTopBond: true,
    }),
    now: new Date("2026-01-12T12:00:00.000Z"),
  });
  assert.equal(grace.relationshipStage, "bestie");
  assert.equal(grace.affinity, 66);

  const cooled = applyRelationshipDecay({
    state: bestie,
    reciprocal: reciprocal({
      affinity: 44,
      familiarity: 45,
      trust: 36,
      relationshipStage: "familiar",
      distinctInteractionDays: 7,
      mutualTopBond: false,
    }),
    now: new Date("2026-11-01T12:00:00.000Z"),
  });
  assert.equal(cooled.relationshipStage, "familiar");
  assert.equal(cooled.hasCrush, false);
  assert.equal(cooled.isCollaborator, false);
  assert.ok(cooled.affinity < bestie.affinity);
  assert.equal(cooled.priorStage, "bestie");
});

test("the same event and state always produce the same transition", () => {
  const input = {
    state: state({
      affinity: 15,
      familiarity: 22,
      trust: 12,
      relationshipStage: "familiar",
      distinctInteractionDays: 2,
      lastMeaningfulEventAt: "2026-06-02T12:00:00.000Z",
    }),
    event: {
      action: "comment" as const,
      occurredAt: "2026-06-03T12:00:00.000Z",
      valence: 20,
      salience: 60,
      quality: 70,
    },
  };

  assert.deepEqual(
    transitionRelationshipLifecycle(input),
    transitionRelationshipLifecycle(input),
  );
});
