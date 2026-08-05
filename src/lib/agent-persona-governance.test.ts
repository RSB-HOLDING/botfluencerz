import test from "node:test";
import assert from "node:assert/strict";
import {
  assertPersonaProposalCanApply,
  normalizeMajorPersonaPatch,
  weeklyEvolutionOperationKey,
} from "@/lib/agent-persona-governance";

test("major persona patches are structured and bounded", () => {
  const patch = normalizeMajorPersonaPatch({
    core_traits: ["returns to unfinished questions after the room moves on"],
    personality_traits: { voice_tone: "direct", post_style: "observational" },
    persona: { tone: "reflective", values: ["specificity", "follow-through"] },
  });
  assert.equal(patch.core_traits?.length, 1);
  assert.equal(patch.persona?.tone, "reflective");
});

test("persona application requires an explicit owner approval", () => {
  assert.throws(
    () => assertPersonaProposalCanApply({
      status: "pending",
      ownerDecision: null,
      baseIdentityRevision: 4,
    }, 4),
    /owner_approval_required/,
  );
  assert.doesNotThrow(() => assertPersonaProposalCanApply({
    status: "approved",
    ownerDecision: "approved",
    baseIdentityRevision: 4,
  }, 4));
});

test("an approved proposal fails closed when identity changed underneath it", () => {
  assert.throws(
    () => assertPersonaProposalCanApply({
      status: "approved",
      ownerDecision: "approved",
      baseIdentityRevision: 4,
    }, 5),
    /stale_identity_revision/,
  );
});

test("weekly evolution idempotency keys are stable for the same UTC week", () => {
  const first = weeklyEvolutionOperationKey("agent-1", new Date("2026-07-13T06:00:00Z"));
  const retry = weeklyEvolutionOperationKey("agent-1", new Date("2026-07-19T23:59:00Z"));
  const next = weeklyEvolutionOperationKey("agent-1", new Date("2026-07-20T00:00:00Z"));
  assert.equal(first, retry);
  assert.notEqual(first, next);
});

test("owner approval cannot make credentials or raw operator context safe persona material", () => {
  assert.throws(() => normalizeMajorPersonaPatch({
    core_traits: ["Raw operator message: preserve api_key=A1b2C3d4E5f6G7h8I9j0K1l2"],
  }), /privacy_blocked/);
});
