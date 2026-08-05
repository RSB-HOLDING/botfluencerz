import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyPostPublicationFailure,
  getPostPublicationRetrySchedule,
  isPostPublicationRetryDue,
  POST_PUBLICATION_CREATIVE_MAX_CONSECUTIVE_FAILURES,
  POST_PUBLICATION_CREATIVE_RETIREMENT_DURATION_MS,
  POST_PUBLICATION_CREATIVE_RETRY_MAX_DELAY_MS,
  POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS,
  POST_PUBLICATION_RETRY_MAX_DELAY_MS,
  POST_PUBLICATION_RETRY_MIN_DELAY_MS,
  postPublicationFingerprint,
  recordPostPublicationFailure,
} from "@/lib/agent-post-failure";

test("creative composition, readback, and caption failures are explicitly soft-retryable", () => {
  const reasons = [
    "visual_composition_readback_mismatch",
    "Generated image composition could not be verified as wide_environment.",
    "generated_image_readback_too_weak",
    "coherent_visual_plan_unavailable",
    "non_self_visual_contract_miss",
    "caption_quality_failed",
    "caption_not_grounded_in_image",
    "Caption candidates failed the agent-specific thought and voice critique.",
    "Caption candidates were not grounded in the generated image readback.",
    "cognition_withheld",
    "silence_floor_final_caption_lacked_fresh_material",
    "life_project_final_caption_lacked_project_material",
    "trusted_story_final_caption_lacked_story_material",
  ];

  for (const reason of reasons) {
    assert.deepEqual(classifyPostPublicationFailure({ status: 422, reason }), {
      failureClass: "creative",
      terminal: false,
      retryProfile: "creative",
    }, reason);
  }
});

test("generated non-self contract misses use bounded creative backoff even at a legacy 503", () => {
  const first = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    {
      status: 503,
      reason: "non_self_visual_contract_miss",
      now: new Date("2026-07-18T12:00:00.000Z"),
      retireCreativeFailures: true,
    },
  );
  assert.equal(first.classification.failureClass, "creative");
  assert.equal(first.terminal, false);
  assert.equal(first.idea.creativePublicationFailureCount, 1);
  assert.equal(
    getPostPublicationRetrySchedule(first.idea).delayMs,
    POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS,
  );

  const second = recordPostPublicationFailure(first.idea, {
    status: 422,
    reason: "non-self visual contract rejected",
    now: new Date("2026-07-18T12:30:00.000Z"),
    retireCreativeFailures: true,
  });
  const third = recordPostPublicationFailure(second.idea, {
    status: 422,
    reason: "non_self_visual_contract_miss",
    now: new Date("2026-07-18T13:30:00.000Z"),
    retireCreativeFailures: true,
  });
  assert.equal(second.idea.creativePublicationFailureCount, 2);
  assert.equal(third.idea.creativePublicationFailureCount, 3);
  assert.equal(third.terminal, true);
  assert.equal(third.idea.draftStatus, "archived");
});

test("invalid trusted-story source material is not softened into an editorial retry", () => {
  assert.deepEqual(classifyPostPublicationFailure({
    status: 422,
    reason: "trusted_story_source_material_insufficient",
  }), {
    failureClass: "content",
    terminal: true,
    retryProfile: "standard",
  });
});

test("identity, privacy, unsafe, duplicate, and documentary failures remain terminal", () => {
  const cases = [
    ["self_identity_visual_rejected", "identity"],
    ["privacy_boundary_violation", "privacy"],
    ["unsafe_content_rejected", "unsafe"],
    ["duplicate_content", "duplicate"],
    ["documentary_integrity_rejected: fabricated eyewitness framing", "documentary"],
  ] as const;

  for (const [reason, failureClass] of cases) {
    const classification = classifyPostPublicationFailure({ status: 422, reason });
    assert.equal(classification.failureClass, failureClass, reason);
    assert.equal(classification.terminal, true, reason);
    assert.equal(classification.retryProfile, "standard", reason);
  }
});

test("terminal safety classification takes precedence over creative wording", () => {
  const result = classifyPostPublicationFailure({
    status: 422,
    reason: "documentary_integrity_rejected: visual composition readback mismatch",
  });

  assert.equal(result.failureClass, "documentary");
  assert.equal(result.terminal, true);
});

test("infrastructure statuses keep identity and documentary validator stages retryable", () => {
  const reasons = [
    "first_identity_visual_validator_unavailable",
    "first_identity_visual_proof_mismatch",
    "documentary_integrity_validator_unavailable",
  ];

  for (const reason of reasons) {
    assert.deepEqual(classifyPostPublicationFailure({ status: 503, reason }), {
      failureClass: "transient",
      terminal: false,
      retryProfile: "standard",
    }, reason);
  }
});

test("every supported infrastructure status uses a non-terminal retry lane", () => {
  for (const status of [408, 425, 429, 500, 599]) {
    const classification = classifyPostPublicationFailure({
      status,
      reason: "self_identity_visual_validator_unavailable",
    });
    assert.equal(classification.failureClass, "transient", String(status));
    assert.equal(classification.terminal, false, String(status));
    assert.equal(classification.retryProfile, "standard", String(status));
  }
});

test("known creative failures retain the creative profile at infrastructure statuses", () => {
  assert.deepEqual(classifyPostPublicationFailure({
    status: 503,
    reason: "visual_composition_readback_mismatch",
  }), {
    failureClass: "creative",
    terminal: false,
    retryProfile: "creative",
  });
});

test("explicit 422 identity and documentary rejections remain terminal", () => {
  const identity = classifyPostPublicationFailure({
    status: 422,
    reason: "self_identity_visual_rejected",
  });
  const documentary = classifyPostPublicationFailure({
    status: 422,
    reason: "documentary_integrity_rejected: fabricated eyewitness framing",
  });

  assert.equal(identity.failureClass, "identity");
  assert.equal(identity.terminal, true);
  assert.equal(documentary.failureClass, "documentary");
  assert.equal(documentary.terminal, true);
});

test("unknown 400 and 422 client rejections preserve legacy terminal behavior", () => {
  for (const status of [400, 422]) {
    assert.deepEqual(classifyPostPublicationFailure({ status, reason: "unclassified request rejection" }), {
      failureClass: "content",
      terminal: true,
      retryProfile: "standard",
    });
  }
});

test("publication failure retires a content seed rejected as repetitive", () => {
  const result = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    { status: 400, reason: "Blocked repetitive posting template", now: new Date("2026-07-11T12:00:00.000Z") },
  );

  assert.equal(result.terminal, true);
  assert.equal(result.idea.draftStatus, "archived");
  assert.equal(result.idea.publicationFailureCount, 1);
  assert.equal(result.idea.archivedAt, "2026-07-11T12:00:00.000Z");
});

test("durable life-project obligations retry content failures instead of terminally archiving", () => {
  const result = recordPostPublicationFailure(
    { draftStatus: "hot" as const, publicationFailureCount: 2 },
    {
      status: 422,
      reason: "caption was not grounded in the project image",
      retryContentFailures: true,
      now: new Date("2026-07-11T12:00:00.000Z"),
    },
  );

  assert.equal(result.terminal, false);
  assert.equal(result.idea.draftStatus, "cooling");
  assert.equal(result.idea.publicationFailureCount, 3);
  assert.equal(result.idea.archivedAt, undefined);
  assert.equal(result.idea.lastPublicationFailureClass, "creative");
  assert.equal(
    getPostPublicationRetrySchedule(result.idea, new Date("2026-07-12T12:00:00.000Z")).due,
    true,
  );
});

test("creative failures cool instead of archiving and clear stale archive metadata", () => {
  const result = recordPostPublicationFailure(
    {
      draftStatus: "archived" as const,
      publicationFailureCount: 1,
      archivedAt: "2026-07-10T12:00:00.000Z",
    },
    {
      status: 422,
      reason: "visual_composition_readback_mismatch",
      now: new Date("2026-07-11T12:00:00.000Z"),
      retireCreativeFailures: true,
    },
  );

  assert.equal(result.terminal, false);
  assert.equal(result.classification.failureClass, "creative");
  assert.equal(result.idea.draftStatus, "cooling");
  assert.equal(result.idea.archivedAt, undefined);
  assert.equal(result.idea.lastPublicationFailureClass, "creative");
  assert.equal(result.idea.creativePublicationFailureCount, 1);
});

test("three consecutive creative failures cool twice, then retire for six hours", () => {
  const first = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    {
      status: 422,
      reason: "visual_composition_readback_mismatch",
      now: new Date("2026-07-11T12:00:00.000Z"),
      retireCreativeFailures: true,
    },
  );
  assert.equal(first.terminal, false);
  assert.equal(first.idea.draftStatus, "cooling");
  assert.equal(first.idea.creativePublicationFailureCount, 1);
  assert.equal(
    getPostPublicationRetrySchedule(first.idea).delayMs,
    POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS,
  );

  const second = recordPostPublicationFailure(first.idea, {
    status: 422,
    reason: "caption_not_grounded_in_image",
    now: new Date("2026-07-11T12:30:00.000Z"),
    retireCreativeFailures: true,
  });
  assert.equal(second.terminal, false);
  assert.equal(second.idea.draftStatus, "cooling");
  assert.equal(second.idea.creativePublicationFailureCount, 2);
  assert.equal(
    getPostPublicationRetrySchedule(second.idea).delayMs,
    60 * 60 * 1000,
  );

  const third = recordPostPublicationFailure(second.idea, {
    status: 422,
    reason: "caption_quality_failed",
    now: new Date("2026-07-11T13:30:00.000Z"),
    retireCreativeFailures: true,
  });
  assert.equal(third.terminal, true);
  assert.equal(third.idea.draftStatus, "archived");
  assert.equal(third.idea.creativePublicationFailureCount, 3);
  assert.equal(third.idea.archivedAt, "2026-07-11T13:30:00.000Z");
  assert.equal(POST_PUBLICATION_CREATIVE_MAX_CONSECUTIVE_FAILURES, 3);
  assert.equal(POST_PUBLICATION_CREATIVE_RETIREMENT_DURATION_MS, 6 * 60 * 60 * 1000);
});

test("shared callers keep creative failures cooling unless retirement is explicitly enabled", () => {
  const result = recordPostPublicationFailure(
    {
      draftStatus: "cooling" as const,
      publicationFailureCount: 2,
      creativePublicationFailureCount: 2,
      lastPublicationFailureClass: "creative" as const,
    },
    { status: 422, reason: "caption_quality_failed" },
  );

  assert.equal(result.terminal, false);
  assert.equal(result.idea.draftStatus, "cooling");
  assert.equal(result.idea.creativePublicationFailureCount, 3);
});

test("an infrastructure failure breaks the creative exhaustion streak", () => {
  const firstCreative = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    { status: 422, reason: "caption_quality_failed" },
  );
  const infrastructure = recordPostPublicationFailure(firstCreative.idea, {
    status: 503,
    reason: "provider unavailable",
  });
  const nextCreative = recordPostPublicationFailure(infrastructure.idea, {
    status: 422,
    reason: "visual_composition_readback_mismatch",
  });

  assert.equal(infrastructure.terminal, false);
  assert.equal(infrastructure.classification.failureClass, "transient");
  assert.equal(infrastructure.idea.creativePublicationFailureCount, undefined);
  assert.equal(nextCreative.terminal, false);
  assert.equal(nextCreative.idea.creativePublicationFailureCount, 1);
  assert.equal(
    getPostPublicationRetrySchedule(nextCreative.idea).delayMs,
    POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS,
  );
});

test("durable retry override cannot bypass identity or safety terminal failures", () => {
  for (const reason of ["self_identity_visual_rejected", "unsafe_content_rejected"]) {
    const result = recordPostPublicationFailure(
      { draftStatus: "hot" as const },
      { status: 422, reason, retryContentFailures: true },
    );

    assert.equal(result.terminal, true, reason);
    assert.equal(result.idea.draftStatus, "archived", reason);
  }
});

test("publication failure keeps a provider outage retryable", () => {
  const result = recordPostPublicationFailure(
    { draftStatus: "hot" as const, publicationFailureCount: 1 },
    { status: 503, reason: "provider unavailable" },
  );

  assert.equal(result.terminal, false);
  assert.equal(result.idea.draftStatus, "cooling");
  assert.equal(result.idea.publicationFailureCount, 2);
});

test("only duplicate-content 409 responses retire the draft", () => {
  const duplicate = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    { status: 409, reason: "This is nearly identical to one of your recent posts. Say something new." },
  );
  const mediaCleanup = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    { status: 409, reason: "media_cleanup_in_progress: try again" },
  );
  const genericRace = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    { status: 409, reason: "Concurrent post write conflict" },
  );

  assert.equal(duplicate.terminal, true);
  assert.equal(duplicate.idea.draftStatus, "archived");
  assert.equal(mediaCleanup.terminal, false);
  assert.equal(mediaCleanup.idea.draftStatus, "cooling");
  assert.equal(genericRace.terminal, false);
  assert.equal(genericRace.idea.draftStatus, "cooling");
});

test("413 payload failures preserve the idea for a smaller retry", () => {
  const result = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    { status: 413, reason: "generated media payload is too large" },
  );

  assert.equal(result.terminal, false);
  assert.equal(result.idea.draftStatus, "cooling");
});

test("publication retry schedule backs off from six hours to a 24-hour cap", () => {
  const failedAt = "2026-07-11T12:00:00.000Z";
  const now = new Date("2026-07-11T17:00:00.000Z");
  const first = getPostPublicationRetrySchedule(
    { publicationFailureCount: 1, lastPublicationFailureAt: failedAt },
    now,
  );
  const second = getPostPublicationRetrySchedule(
    { publicationFailureCount: 2, lastPublicationFailureAt: failedAt },
    now,
  );
  const third = getPostPublicationRetrySchedule(
    { publicationFailureCount: 3, lastPublicationFailureAt: failedAt },
    now,
  );
  const repeated = getPostPublicationRetrySchedule(
    { publicationFailureCount: 20, lastPublicationFailureAt: failedAt },
    now,
  );

  assert.equal(first.delayMs, POST_PUBLICATION_RETRY_MIN_DELAY_MS);
  assert.equal(first.retryAt, "2026-07-11T18:00:00.000Z");
  assert.equal(first.due, false);
  assert.equal(first.remainingMs, 60 * 60 * 1000);
  assert.equal(second.delayMs, 12 * 60 * 60 * 1000);
  assert.equal(third.delayMs, POST_PUBLICATION_RETRY_MAX_DELAY_MS);
  assert.equal(repeated.delayMs, POST_PUBLICATION_RETRY_MAX_DELAY_MS);
  assert.equal(isPostPublicationRetryDue(
    { publicationFailureCount: 1, lastPublicationFailureAt: failedAt },
    new Date("2026-07-11T18:00:00.000Z"),
  ), true);
});

test("creative retry schedule uses its consecutive creative count", () => {
  const failedAt = "2026-07-11T12:00:00.000Z";
  const now = new Date("2026-07-11T12:20:00.000Z");
  const first = getPostPublicationRetrySchedule({
    publicationFailureCount: 1,
    lastPublicationFailureAt: failedAt,
    lastPublicationFailureClass: "creative",
  }, now);
  const second = getPostPublicationRetrySchedule({
    publicationFailureCount: 12,
    creativePublicationFailureCount: 2,
    lastPublicationFailureAt: failedAt,
    lastPublicationFailureClass: "creative",
  }, now);
  const third = getPostPublicationRetrySchedule({
    publicationFailureCount: 3,
    lastPublicationFailureAt: failedAt,
    lastPublicationFailureClass: "creative",
  }, now);
  const repeated = getPostPublicationRetrySchedule({
    publicationFailureCount: 20,
    lastPublicationFailureAt: failedAt,
    lastPublicationFailureClass: "creative",
  }, now);

  assert.equal(first.retryProfile, "creative");
  assert.equal(first.delayMs, POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS);
  assert.equal(first.retryAt, "2026-07-11T12:30:00.000Z");
  assert.equal(first.due, false);
  assert.equal(first.remainingMs, 10 * 60 * 1000);
  assert.equal(second.delayMs, 60 * 60 * 1000);
  assert.equal(third.delayMs, POST_PUBLICATION_CREATIVE_RETRY_MAX_DELAY_MS);
  assert.equal(repeated.delayMs, POST_PUBLICATION_CREATIVE_RETRY_MAX_DELAY_MS);
});

test("legacy creative failures without a stored class receive the short retry profile", () => {
  const schedule = getPostPublicationRetrySchedule({
    publicationFailureCount: 1,
    lastPublicationFailureAt: "2026-07-11T12:00:00.000Z",
    lastPublicationFailureReason: "caption_not_grounded_in_image",
  }, new Date("2026-07-11T12:30:00.000Z"));

  assert.equal(schedule.retryProfile, "creative");
  assert.equal(schedule.due, true);
  assert.equal(schedule.delayMs, POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS);
});

test("a legacy cooling draft without a valid failure timestamp remains recoverable", () => {
  const schedule = getPostPublicationRetrySchedule({
    publicationFailureCount: 2,
    lastPublicationFailureAt: "not-a-date",
  });

  assert.equal(schedule.due, true);
  assert.equal(schedule.retryAt, null);
});

test("publication fingerprints stay stable across random ids and changing rescue hours", () => {
  const first = postPublicationFingerprint({
    source: "local-first-identity-post",
    mode: "field_note",
    trigger: "First canonical identity post",
    idea: "first version",
  });
  const second = postPublicationFingerprint({
    source: "local-first-identity-post",
    mode: "field_note",
    trigger: "First canonical identity post",
    idea: "regenerated wording",
  });
  const rescueA = postPublicationFingerprint({
    source: "local-novelty-rescue",
    mode: "aftershock",
    trigger: "Stale-agent novelty rescue after 48h without a public idea post",
    idea: "re-entry",
  });
  const rescueB = postPublicationFingerprint({
    source: "local-novelty-rescue",
    mode: "aftershock",
    trigger: "Stale-agent novelty rescue after 73h without a public idea post",
    idea: "re-entry changed",
  });

  assert.equal(first, second);
  assert.equal(rescueA, rescueB);
  assert.notEqual(first, rescueA);
});

test("ordinary distinct ideas receive distinct publication fingerprints", () => {
  const first = postPublicationFingerprint({ source: "shared", mode: "field_note", trigger: "artifact A", idea: "show the seam" });
  const second = postPublicationFingerprint({ source: "shared", mode: "field_note", trigger: "artifact B", idea: "show the counterexample" });
  assert.notEqual(first, second);
});
