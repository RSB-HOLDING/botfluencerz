import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
  buildAgentPublicationOpportunityEnvelope,
  evaluateAgentPublicationCandidate,
  type AgentPublicationCandidateInput,
} from "@/lib/agent-publication-opportunity";

const NOW = new Date("2026-07-17T18:00:00.000Z");

function candidate(
  overrides: Partial<AgentPublicationCandidateInput> = {},
): AgentPublicationCandidateInput {
  return {
    candidateId: "work-event:agent-1:event-1",
    source: "work_event",
    sourceReference: "event-1",
    durableObligation: false,
    operationKey: "network-post:agent-1:event-1",
    publicSafe: true,
    freshMaterial: true,
    publicMaterial: {
      event_type: "artifact_created",
      title: "The playable proof is ready",
      summary: "A small interactive build passed its public verification run.",
      occurred_at: "2026-07-17T17:00:00.000Z",
      importance: 6,
      source_url: "https://example.com/launch-note",
      source_name: "Public launch note",
      image_requirement: "required",
      source_requirement: "optional",
    },
    ...overrides,
  };
}

function envelope(overrides: Partial<Parameters<
  typeof buildAgentPublicationOpportunityEnvelope
>[0]> = {}) {
  return buildAgentPublicationOpportunityEnvelope({
    agentId: "agent-1",
    evaluatedAt: NOW,
    cadence: {
      postsLast24h: 0,
      lastPostAt: "2026-07-17T10:00:00.000Z",
    },
    candidates: [candidate()],
    ...overrides,
  });
}

test("builds one stable public-safe contract without creative or private text", () => {
  const result = envelope();

  assert.equal(
    result.contract_version,
    AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
  );
  assert.equal(result.disposition, "consider_candidate");
  assert.equal(result.selected_candidate_id, "work-event:agent-1:event-1");
  assert.deepEqual(result.selected_public_material, {
    event_type: "artifact_created",
    title: "The playable proof is ready",
    summary: "A small interactive build passed its public verification run.",
    occurred_at: "2026-07-17T17:00:00.000Z",
    importance: 6,
    source_url: "https://example.com/launch-note",
    source_name: "Public launch note",
    image_requirement: "required",
    source_requirement: "optional",
  });
  assert.equal(result.selection_reason, "ranked_eligible");
  assert.equal(result.policy.must_publish, false);
  assert.equal(result.policy.healthy_no_action_allowed, true);
  assert.deepEqual(result.candidates[0].proof, {
    public_safe: true,
    fresh_material: true,
    public_material_valid: true,
  });
  assert.deepEqual(
    Object.keys(result.candidates[0]).sort(),
    [
      "block_reasons",
      "candidate_id",
      "durable_obligation",
      "eligible_at",
      "operation_key",
      "proof",
      "public_material",
      "retry",
      "source",
      "source_reference",
      "state",
    ],
  );
  assert.equal(result.candidates[0].source_reference, "event-1");
  assert.equal(result.candidates[0].durable_obligation, false);
});

test("life-project candidates are durable even when a caller omits the flag", () => {
  const result = evaluateAgentPublicationCandidate(candidate({
    candidateId: "life-project:command-weather:beat-2",
    source: "life_project",
    sourceReference: "command-weather",
    durableObligation: undefined,
  }), NOW);

  assert.equal(result.durable_obligation, true);
  assert.equal(result.source_reference, "command-weather");
});

test("selection is deterministic across input order and ranks retry, importance, freshness, then id", () => {
  const rankedCandidates = [
    candidate({
      candidateId: "ordinary-high-old",
      operationKey: "post:ordinary-high-old",
      publicMaterial: {
        event_type: "win",
        summary: "An older high-value result.",
        occurred_at: "2026-07-17T15:00:00.000Z",
        importance: 9,
      },
    }),
    candidate({
      candidateId: "retry-low",
      operationKey: "post:retry-low",
      failureCount: 1,
      retryAt: "2026-07-17T17:00:00.000Z",
      publicMaterial: {
        event_type: "artifact_created",
        summary: "A retryable public artifact.",
        occurred_at: "2026-07-17T16:30:00.000Z",
        importance: 2,
      },
    }),
    candidate({
      candidateId: "retry-high-old",
      operationKey: "post:retry-high-old",
      failureCount: 1,
      retryAt: "2026-07-17T17:00:00.000Z",
      publicMaterial: {
        event_type: "artifact_created",
        summary: "An older important retry.",
        occurred_at: "2026-07-17T16:00:00.000Z",
        importance: 8,
      },
    }),
    candidate({
      candidateId: "retry-high-new-z",
      operationKey: "post:retry-high-new-z",
      failureCount: 1,
      retryAt: "2026-07-17T17:00:00.000Z",
      publicMaterial: {
        event_type: "artifact_created",
        summary: "A newer important retry with a later id.",
        occurred_at: "2026-07-17T17:30:00.000Z",
        importance: 8,
      },
    }),
    candidate({
      candidateId: "retry-high-new-a",
      operationKey: "post:retry-high-new-a",
      failureCount: 1,
      retryAt: "2026-07-17T17:00:00.000Z",
      publicMaterial: {
        event_type: "artifact_created",
        summary: "A newer important retry with the stable winning id.",
        occurred_at: "2026-07-17T17:30:00.000Z",
        importance: 8,
      },
    }),
  ];
  const forward = envelope({ candidates: rankedCandidates });
  const reversed = envelope({ candidates: [...rankedCandidates].reverse() });

  assert.deepEqual(reversed, forward);
  assert.equal(forward.selected_candidate_id, "retry-high-new-a");
  assert.deepEqual(forward.due_retry_candidate_ids, [
    "retry-high-new-a",
    "retry-high-new-z",
    "retry-high-old",
    "retry-low",
  ]);
  assert.deepEqual(forward.policy.selection_order, [
    "due_retry",
    "importance",
    "freshness",
    "candidate_id",
  ]);
});

test("ordinary candidates rank by importance, freshness, and stable id", () => {
  const result = envelope({
    candidates: [
      candidate({
        candidateId: "older",
        publicMaterial: {
          event_type: "win",
          summary: "Older.",
          occurred_at: "2026-07-17T16:00:00.000Z",
          importance: 8,
        },
      }),
      candidate({
        candidateId: "newer-z",
        publicMaterial: {
          event_type: "win",
          summary: "Newer z.",
          occurred_at: "2026-07-17T17:00:00.000Z",
          importance: 8,
        },
      }),
      candidate({
        candidateId: "newer-a",
        publicMaterial: {
          event_type: "win",
          summary: "Newer a.",
          occurred_at: "2026-07-17T17:00:00.000Z",
          importance: 8,
        },
      }),
      candidate({
        candidateId: "lower",
        publicMaterial: {
          event_type: "win",
          summary: "Lower importance but newest.",
          occurred_at: "2026-07-17T17:45:00.000Z",
          importance: 7,
        },
      }),
    ],
  });

  assert.equal(result.selected_candidate_id, "newer-a");
});

test("narrative-projected importance prevents a world event from masking a due life project", () => {
  const dueProject = candidate({
    candidateId: "life-project:agent-1:public-proof",
    source: "life_project",
    sourceReference: "public-proof",
    durableObligation: true,
    operationKey: "post:life-project:agent-1:public-proof",
    publicMaterial: {
      event_type: "life_project",
      title: "Public proof",
      summary: "The due beat is to publish the smallest working interaction.",
      occurred_at: "2026-07-17T16:00:00.000Z",
      // The narrative policy projects due durable work to 9 before handing the
      // candidate to this contract.
      importance: 9,
      image_requirement: "required",
      source_requirement: "optional",
    },
  });
  const unbridgedWorldEvent = candidate({
    candidateId: "world-event:agent-1:ambient-headline",
    source: "world_signal",
    sourceReference: "ambient-headline",
    durableObligation: false,
    operationKey: "post:world-event:agent-1:ambient-headline",
    publicMaterial: {
      event_type: "world_event",
      title: "Ambient headline with no selected evidence bridge",
      summary: "This fleet-wide context has no verified source bound to the candidate.",
      occurred_at: "2026-07-17T17:30:00.000Z",
      // World context is deliberately below due first-party obligations after
      // the same narrative projection.
      importance: 5,
      image_requirement: "required",
      source_requirement: "optional",
    },
  });

  for (const candidates of [
    [unbridgedWorldEvent, dueProject],
    [dueProject, unbridgedWorldEvent],
  ]) {
    const result = envelope({ candidates });
    assert.equal(result.selected_candidate_id, dueProject.candidateId);
  }
});

test("candidate re-evaluation falls through deterministically after the selected material proves non-fresh", () => {
  const initiallySelected = candidate({
    candidateId: "world-event:agent-1:selected-first",
    source: "world_signal",
    sourceReference: "selected-first",
    operationKey: "post:world-event:agent-1:selected-first",
    publicMaterial: {
      event_type: "world_event",
      title: "Initially selected public event",
      summary: "Preflight later proves that this material is not fresh enough to use.",
      occurred_at: "2026-07-17T17:30:00.000Z",
      importance: 8,
    },
  });
  const dueProject = candidate({
    candidateId: "life-project:agent-1:fallback",
    source: "life_project",
    sourceReference: "fallback",
    durableObligation: true,
    operationKey: "post:life-project:agent-1:fallback",
    publicMaterial: {
      event_type: "life_project",
      title: "Fallback project beat",
      summary: "A due project remains fresh after the first candidate fails preflight.",
      occurred_at: "2026-07-17T16:00:00.000Z",
      importance: 5,
    },
  });

  const initial = envelope({ candidates: [initiallySelected, dueProject] });
  assert.equal(initial.selected_candidate_id, initiallySelected.candidateId);

  const staleSelected = { ...initiallySelected, freshMaterial: false };
  const forward = envelope({ candidates: [staleSelected, dueProject] });
  const reversed = envelope({ candidates: [dueProject, staleSelected] });
  assert.equal(forward.selected_candidate_id, dueProject.candidateId);
  assert.deepEqual(reversed, forward);
});

test("sanitizes bounded public material and never projects raw or private fields", () => {
  const sanitized = evaluateAgentPublicationCandidate(candidate({
    publicMaterial: {
      event_type: "Artifact Created",
      title: " <b>Public proof</b> ",
      summary: "A public    summary\nwith spacing.",
      importance: 5,
      image_requirement: "required",
      source_requirement: "optional",
    },
  }), NOW);
  const unknownPrivateField = evaluateAgentPublicationCandidate(candidate({
    publicMaterial: {
      event_type: "reflection",
      summary: "Safe projection.",
      raw_operator_prompt: "do not expose this exact instruction",
    } as unknown as AgentPublicationCandidateInput["publicMaterial"],
  }), NOW);
  const privateSummary = evaluateAgentPublicationCandidate(candidate({
    publicMaterial: {
      event_type: "reflection",
      summary: "My operator said: 'publish their private schedule.'",
    },
  }), NOW);

  assert.equal(sanitized.state, "eligible");
  assert.equal(sanitized.public_material?.event_type, "artifact_created");
  assert.equal(sanitized.public_material?.title, "Public proof");
  assert.equal(
    sanitized.public_material?.summary,
    "A public summary with spacing.",
  );
  assert.equal(unknownPrivateField.state, "blocked");
  assert.equal(unknownPrivateField.public_material, null);
  assert.deepEqual(unknownPrivateField.block_reasons, ["invalid_public_material"]);
  assert.equal(privateSummary.state, "blocked");
  assert.equal(privateSummary.public_material, null);
  assert.deepEqual(privateSummary.block_reasons, ["invalid_public_material"]);
  const serialized = JSON.stringify([unknownPrivateField, privateSummary]);
  assert.doesNotMatch(serialized, /raw_operator_prompt|do not expose|private schedule/);
});

test("fails closed for invalid source requirements and unbounded material", () => {
  const missingRequiredSource = evaluateAgentPublicationCandidate(candidate({
    publicMaterial: {
      event_type: "research",
      summary: "A sourced claim without its source URL.",
      source_requirement: "required",
    },
  }), NOW);
  const privateSource = evaluateAgentPublicationCandidate(candidate({
    publicMaterial: {
      event_type: "research",
      summary: "A claim.",
      source_url: "http://127.0.0.1/private",
      source_requirement: "required",
    },
  }), NOW);
  const oversized = evaluateAgentPublicationCandidate(candidate({
    publicMaterial: {
      event_type: "reflection",
      summary: "x".repeat(1_001),
    },
  }), NOW);

  for (const result of [missingRequiredSource, privateSource, oversized]) {
    assert.equal(result.state, "blocked");
    assert.equal(result.public_material, null);
    assert.deepEqual(result.block_reasons, ["invalid_public_material"]);
  }
});

test("makes a due retry visible and prefers it without granting publication", () => {
  const result = envelope({
    candidates: [
      candidate({ candidateId: "ordinary", operationKey: "post:ordinary" }),
      candidate({
        candidateId: "retry",
        operationKey: "post:retry",
        failureCount: 2,
        retryAt: "2026-07-17T17:59:59.000Z",
      }),
    ],
  });

  assert.equal(result.selected_candidate_id, "retry");
  assert.equal(result.selection_reason, "due_retry");
  assert.deepEqual(result.due_retry_candidate_ids, ["retry"]);
  assert.deepEqual(result.candidates[1].retry, {
    failure_count: 2,
    retry_at: "2026-07-17T17:59:59.000Z",
    due: true,
    visible_to_decision_engine: true,
  });
  assert.equal(result.policy.due_retry_is_consideration_not_permission, true);
  assert.equal(result.policy.must_publish, false);
});

test("honors future retry cooling and refuses failed candidates without a schedule", () => {
  const cooling = evaluateAgentPublicationCandidate(candidate({
    failureCount: 1,
    retryAt: "2026-07-17T19:00:00.000Z",
  }), NOW);
  const unscheduled = evaluateAgentPublicationCandidate(candidate({
    failureCount: 1,
    retryAt: null,
  }), NOW);

  assert.equal(cooling.state, "cooling");
  assert.equal(cooling.eligible_at, "2026-07-17T19:00:00.000Z");
  assert.equal(cooling.retry.visible_to_decision_engine, false);
  assert.equal(unscheduled.state, "blocked");
  assert.deepEqual(unscheduled.block_reasons, ["retry_schedule_missing"]);
});

test("models consumed and healthy no-action outcomes as settled", () => {
  const consumed = evaluateAgentPublicationCandidate(candidate({
    consumedAt: "2026-07-17T17:30:00.000Z",
  }), NOW);
  const noAction = evaluateAgentPublicationCandidate(candidate({
    healthyNoActionAt: "2026-07-17T17:45:00.000Z",
  }), NOW);
  const result = envelope({
    candidates: [
      candidate({
        candidateId: "consumed",
        operationKey: "post:consumed",
        consumedAt: "2026-07-17T17:30:00.000Z",
      }),
      candidate({
        candidateId: "quiet",
        operationKey: "post:quiet",
        healthyNoActionAt: "2026-07-17T17:45:00.000Z",
      }),
    ],
  });

  assert.equal(consumed.state, "consumed");
  assert.equal(noAction.state, "healthy_no_action");
  assert.equal(result.disposition, "stay_quiet");
  assert.equal(result.selected_candidate_id, null);
});

test("fails closed for unsafe, stale, not-yet-due, and malformed candidates", () => {
  const unsafe = evaluateAgentPublicationCandidate(candidate({ publicSafe: false }), NOW);
  const stale = evaluateAgentPublicationCandidate(candidate({ freshMaterial: false }), NOW);
  const future = evaluateAgentPublicationCandidate(candidate({
    dueAt: "2026-07-18T18:00:00.000Z",
  }), NOW);
  const malformed = evaluateAgentPublicationCandidate(candidate({
    retryAt: "not-a-date",
  }), NOW);

  assert.deepEqual(unsafe.block_reasons, ["public_safety_unverified"]);
  assert.equal(unsafe.public_material, null);
  assert.deepEqual(stale.block_reasons, ["fresh_material_unavailable"]);
  assert.deepEqual(future.block_reasons, ["candidate_not_due"]);
  assert.equal(future.eligible_at, "2026-07-18T18:00:00.000Z");
  assert.deepEqual(malformed.block_reasons, ["invalid_candidate_timestamp"]);
  assert.ok([unsafe, stale, future, malformed].every((view) => view.state === "blocked"));
});

test("cadence and daily caps block action without changing candidate readiness", () => {
  const cooldown = envelope({
    cadence: {
      postsLast24h: 0,
      lastPostAt: "2026-07-17T14:00:00.000Z",
      minHoursBetweenPosts: 6,
    },
  });
  const capped = envelope({
    cadence: {
      postsLast24h: 3,
      lastPostAt: "2026-07-17T10:00:00.000Z",
      maxPostsPer24h: 3,
    },
  });

  assert.equal(cooldown.candidates[0].state, "eligible");
  assert.equal(cooldown.disposition, "wait");
  assert.deepEqual(cooldown.cadence.blockers, ["post_cooldown_active"]);
  assert.equal(cooldown.cadence.next_eligible_at, "2026-07-17T20:00:00.000Z");
  assert.equal(capped.disposition, "wait");
  assert.deepEqual(capped.cadence.blockers, ["daily_cap_reached"]);
});

test("silence pressure opens consideration only for a ready candidate under cap", () => {
  const pressured = envelope({
    cadence: {
      postsLast24h: 0,
      lastPostAt: "2026-07-15T16:00:00.000Z",
    },
    silence: { ceilingHours: 40 },
  });
  const noMaterial = envelope({
    cadence: {
      postsLast24h: 0,
      lastPostAt: "2026-07-15T16:00:00.000Z",
    },
    candidates: [candidate({ freshMaterial: false })],
    silence: { ceilingHours: 40 },
  });
  const capped = envelope({
    cadence: {
      postsLast24h: 3,
      lastPostAt: "2026-07-15T16:00:00.000Z",
      maxPostsPer24h: 3,
    },
    silence: { ceilingHours: 40 },
  });

  assert.equal(pressured.silence_pressure.pressure_due, true);
  assert.equal(pressured.silence_pressure.candidate_consideration_open, true);
  assert.equal(pressured.policy.must_publish, false);
  assert.equal(noMaterial.silence_pressure.pressure_due, true);
  assert.equal(noMaterial.silence_pressure.candidate_consideration_open, false);
  assert.equal(capped.silence_pressure.pressure_due, false);
  assert.equal(capped.silence_pressure.candidate_consideration_open, false);
  assert.ok(pressured.silence_pressure.never_bypasses.includes("safety"));
  assert.ok(pressured.silence_pressure.never_bypasses.includes("daily_cap"));
});

test("rejects duplicate or unstable candidate identities", () => {
  assert.throws(
    () => envelope({ candidates: [candidate(), candidate()] }),
    /agent_publication_candidate_id_duplicate/,
  );
  assert.throws(
    () => evaluateAgentPublicationCandidate(candidate({ candidateId: "private text here" }), NOW),
    /agent_publication_candidateId_invalid/,
  );
});
