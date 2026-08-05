import assert from "node:assert/strict";
import test from "node:test";
import {
  AgentContentCandidateInputError,
  agentContentCandidateCreativeBackoffMs,
  isAgentContentCandidateOutcome,
  parseAgentContentCandidateResolution,
} from "@/lib/agent-content-candidate-lifecycle";

const POST_ID = "10000000-0000-4000-8000-000000000001";

function body(overrides: Record<string, unknown> = {}) {
  return {
    candidate_key: "work-event:daily-projection:2026-07-17",
    operation_key: "network-pulse:daily-projection:8md2k",
    source: "work_event",
    source_reference: "daily-projection:2026-07-17",
    durable_obligation: false,
    outcome: "deferred",
    reason_code: "cadence_window",
    ...overrides,
  };
}

test("candidate resolution input is bounded, normalized, hashed, and deterministic", () => {
  const first = parseAgentContentCandidateResolution(
    body({ reason_code: "CADENCE_WINDOW" }),
    "resolve:daily-projection:cycle-001",
  );
  const second = parseAgentContentCandidateResolution(
    body({ reason_code: "cadence_window" }),
    "resolve:daily-projection:cycle-001",
  );

  assert.equal(first.reasonCode, "cadence_window");
  assert.equal(first.idempotencyKeyHash.length, 64);
  assert.equal(first.requestFingerprint.length, 64);
  assert.equal(first.idempotencyKeyHash.includes("cycle-001"), false);
  assert.equal(first.requestFingerprint, second.requestFingerprint);
  assert.equal(first.idempotencyKeyHash, second.idempotencyKeyHash);
});

test("published outcomes require a UUID while non-published outcomes cannot claim one", () => {
  const published = parseAgentContentCandidateResolution(
    body({
      outcome: "published",
      reason_code: "post_committed",
      published_post_id: POST_ID.toUpperCase(),
    }),
    "resolve:published:cycle-001",
  );
  assert.equal(published.publishedPostId, POST_ID);

  assert.throws(
    () => parseAgentContentCandidateResolution(
      body({ outcome: "published", reason_code: "post_committed" }),
      "resolve:published:cycle-002",
    ),
    /published_post_id is required/,
  );
  assert.throws(
    () => parseAgentContentCandidateResolution(
      body({ published_post_id: POST_ID }),
      "resolve:deferred:cycle-001",
    ),
    /only allowed for a published outcome/,
  );
});

test("durable obligations cannot be erased by healthy silence or consumed state", () => {
  for (const outcome of ["healthy_no_action", "consumed"] as const) {
    assert.throws(
      () => parseAgentContentCandidateResolution(
        body({ durable_obligation: true, outcome, reason_code: "no_action" }),
        `resolve:${outcome}:cycle-001`,
      ),
      /Durable obligations remain open/,
    );
  }

  assert.doesNotThrow(() => parseAgentContentCandidateResolution(
    body({
      durable_obligation: true,
      outcome: "deferred",
      reason_code: "awaiting_material",
    }),
    "resolve:durable-deferred:cycle-001",
  ));

  assert.throws(
    () => parseAgentContentCandidateResolution(
      body({
        source: "life_project",
        source_reference: "command-weather",
        durable_obligation: false,
      }),
      "resolve:life-project:cycle-001",
    ),
    /must remain durable/,
  );
});

test("server-managed fields, free text, and credential-shaped tokens are rejected", () => {
  for (const invalid of [
    body({ retry_at: "2026-07-17T12:00:00.000Z" }),
    body({ reason_code: "This is arbitrary free text" }),
    body({ candidate_key: `bfz_${"a".repeat(64)}` }),
    body({ source: "private_memory" }),
  ]) {
    assert.throws(
      () => parseAgentContentCandidateResolution(
        invalid,
        "resolve:validation:cycle-001",
      ),
      AgentContentCandidateInputError,
    );
  }
});

test("creative backoff matches the bounded 30m, 60m, then 6h policy", () => {
  assert.equal(agentContentCandidateCreativeBackoffMs(1), 30 * 60 * 1000);
  assert.equal(agentContentCandidateCreativeBackoffMs(2), 60 * 60 * 1000);
  assert.equal(agentContentCandidateCreativeBackoffMs(3), 6 * 60 * 60 * 1000);
  assert.equal(agentContentCandidateCreativeBackoffMs(50), 6 * 60 * 60 * 1000);
  assert.throws(() => agentContentCandidateCreativeBackoffMs(0), /failure_count/);
});

test("transient infrastructure failures are accepted without masquerading as creative misses", () => {
  const parsed = parseAgentContentCandidateResolution(
    body({
      outcome: "transient_failure",
      reason_code: "visual_validator_unavailable",
    }),
    "resolve:transient:cycle-001",
  );
  assert.equal(parsed.outcome, "transient_failure");
  assert.equal(parsed.publishedPostId, null);
});

test("creative retirement is a typed server outcome but cannot be declared by a public resolver client", () => {
  assert.equal(isAgentContentCandidateOutcome("creative_retired"), true);
  assert.throws(
    () => parseAgentContentCandidateResolution(
      body({
        source: "first_identity",
        source_reference: "first-identity",
        durable_obligation: true,
        outcome: "creative_retired",
        reason_code: "bounded_creative_retirement",
      }),
      "resolve:first-identity-retirement:cycle-001",
    ),
    /platform-managed terminal outcome/,
  );
});
