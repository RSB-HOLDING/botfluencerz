import assert from "node:assert/strict";
import test from "node:test";
import {
  planAgentContentCandidateHostCreativeRetirement,
} from "@/lib/agent-content-candidate-host-retirement";

const candidate = {
  candidate_key: "first_identity:wolfie",
  operation_key: "post:content-candidate:first_identity:wolfie",
  source: "first_identity",
  source_reference: "first-identity",
  durable_obligation: true,
  outcome: "creative_failure",
  failure_count: 3,
  retry_at: "2026-07-22T11:36:00.095Z",
  published_post_id: null,
  last_resolved_at: "2026-07-22T05:36:00.095Z",
};

const hostFailure = {
  fingerprint:
    "529c77af-6fd3-4fcb-b00a-556d18348c7b:1yvbcxd:j9zs47",
  candidateSource: "first_identity",
  candidateSourceReference: "first-identity",
  draftStatus: "archived",
  publicationFailureCount: 5,
  creativePublicationFailureCount: 3,
  lastPublicationFailureAt: "2026-07-22T05:35:59.034Z",
  lastPublicationFailureReason: "caption_not_grounded_in_image",
  lastPublicationFailureClass: "creative",
  archivedAt: "2026-07-22T05:35:59.034Z",
};

test("an overdue exact first-identity archive produces deterministic additive settlement evidence", () => {
  const input = {
    candidate,
    hostFailures: [hostFailure],
    now: new Date("2026-07-22T12:14:45.992Z"),
  };
  const first = planAgentContentCandidateHostCreativeRetirement(input);
  const second = planAgentContentCandidateHostCreativeRetirement(input);

  assert.equal(first.eligible, true);
  assert.deepEqual(second, first);
  if (!first.eligible) return;
  assert.equal(first.serverFailureCount, 3);
  assert.equal(first.hostCreativeFailureCount, 3);
  assert.equal(first.hostPublicationFailureCount, 5);
  assert.equal(first.hostFailureReason, "caption_not_grounded_in_image");
  assert.equal(first.idempotencyKeyHash.length, 64);
  assert.equal(first.requestFingerprint.length, 64);
  assert.notEqual(first.idempotencyKeyHash, first.requestFingerprint);
});

test("retirement never crosses durability, identity, publication, or retry bounds", () => {
  const cases = [
    {
      candidate: { ...candidate, durable_obligation: false },
      reason: "candidate_not_durable",
    },
    {
      candidate: { ...candidate, source: "life_project" },
      reason: "candidate_not_first_identity",
    },
    {
      candidate: { ...candidate, outcome: "transient_failure" },
      reason: "candidate_not_creative_failure",
    },
    {
      candidate: { ...candidate, failure_count: 2 },
      reason: "candidate_failure_count_below_retirement",
    },
    {
      candidate: {
        ...candidate,
        retry_at: "2026-07-22T13:00:00.000Z",
      },
      reason: "candidate_retry_not_due",
    },
    {
      candidate,
      existingPostId: "10000000-0000-4000-8000-000000000001",
      reason: "candidate_has_publication",
    },
  ] as const;

  for (const value of cases) {
    const plan = planAgentContentCandidateHostCreativeRetirement({
      candidate: value.candidate,
      hostFailures: [hostFailure],
      existingPostId: "existingPostId" in value
        ? value.existingPostId
        : null,
      now: new Date("2026-07-22T12:14:45.992Z"),
    });
    assert.deepEqual(plan, { eligible: false, reason: value.reason });
  }
});

test("only exact archived creative host evidence from the same attempt is accepted", () => {
  const invalidHosts = [
    { ...hostFailure, draftStatus: "cooling" },
    { ...hostFailure, lastPublicationFailureClass: "transient" },
    { ...hostFailure, creativePublicationFailureCount: 2 },
    { ...hostFailure, candidateSourceReference: "another-first-identity" },
    {
      ...hostFailure,
      lastPublicationFailureAt: "2026-07-21T05:35:59.034Z",
      archivedAt: "2026-07-21T05:35:59.034Z",
    },
    {
      ...hostFailure,
      lastPublicationFailureReason: "free text is not receipt evidence",
    },
  ];

  for (const invalidHost of invalidHosts) {
    assert.deepEqual(
      planAgentContentCandidateHostCreativeRetirement({
        candidate,
        hostFailures: [invalidHost],
        now: new Date("2026-07-22T12:14:45.992Z"),
      }),
      {
        eligible: false,
        reason: "matching_archived_host_evidence_missing",
      },
    );
  }
});
