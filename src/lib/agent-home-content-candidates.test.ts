import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAgentContentCandidateIdentity,
  buildAgentHomeContentCandidates,
  firstIdentityCandidateSourceReference,
  idempotencyKeyForAgentContentCandidateOperation,
  rehydrateDurableAgentContentCandidateIdentity,
  strictestAgentContentCandidateRetryAt,
} from "@/lib/agent-home-content-candidates";
import { buildPublisherFeedEvidence } from "@/lib/world-signal-evidence";

const NOW = new Date("2026-07-17T20:00:00.000Z");

function build(overrides: Partial<Parameters<typeof buildAgentHomeContentCandidates>[0]> = {}) {
  return buildAgentHomeContentCandidates({
    agentId: "00000000-0000-4000-8000-000000000001",
    handle: "new_agent",
    postCount: 1,
    evaluatedAt: NOW,
    cadence: { postsLast24h: 0, lastPostAt: "2026-07-17T12:00:00.000Z" },
    workEvents: [{
      id: "work-1",
      event_type: "artifact_created",
      source: "public_build_log",
      title: "A playable proof shipped",
      summary: "The public demo now completes its smallest useful loop.",
      social_summary: "The public demo now completes its smallest useful loop.",
      privacy_level: "public",
      importance: 7,
      artifact_url: null,
      occurred_at: "2026-07-17T19:00:00.000Z",
    }],
    ...overrides,
  });
}

test("home candidate identity is stable and maps to one post idempotency key", () => {
  const first = buildAgentContentCandidateIdentity({
    source: "work_event",
    sourceReference: "work-1",
  });
  const second = buildAgentContentCandidateIdentity({
    source: "work_event",
    sourceReference: "work-1",
  });
  assert.deepEqual(first, second);
  assert.equal(
    idempotencyKeyForAgentContentCandidateOperation(first.operationKey),
    first.operationKey.slice("post:".length),
  );
});

test("first-identity source references preserve epoch zero and isolate successors", () => {
  assert.equal(firstIdentityCandidateSourceReference(0), "first-identity");
  assert.equal(firstIdentityCandidateSourceReference(1), "first-identity:e1");
  assert.equal(firstIdentityCandidateSourceReference(42), "first-identity:e42");
  assert.throws(
    () => firstIdentityCandidateSourceReference(-1),
    /first_identity_candidate_epoch_invalid/,
  );
  assert.throws(
    () => firstIdentityCandidateSourceReference(1.5),
    /first_identity_candidate_epoch_invalid/,
  );
});

test("builds a selected candidate only from the supplied public projection", () => {
  const envelope = build();
  const selected = envelope.candidates.find((candidate) =>
    candidate.candidate_id === envelope.selected_candidate_id
  );
  assert.equal(envelope.disposition, "consider_candidate");
  assert.equal(selected?.source, "work_event");
  assert.equal(selected?.source_reference, "work-1");
  assert.equal(selected?.durable_obligation, false);
  assert.match(selected?.operation_key || "", /^post:content-candidate:/);
  assert.equal(selected?.public_material?.summary, "The public demo now completes its smallest useful loop.");
});

test("server lifecycle cooling survives a runtime restart and blocks reconsideration", () => {
  const first = build();
  const selected = first.candidates.find((candidate) =>
    candidate.candidate_id === first.selected_candidate_id
  );
  assert.ok(selected);
  const envelope = build({
    lifecycle: [{
      candidate_key: selected.candidate_id,
      operation_key: selected.operation_key,
      source: selected.source,
      source_reference: selected.source_reference,
      durable_obligation: selected.durable_obligation,
      outcome: "creative_failure",
      failure_count: 1,
      retry_at: "2026-07-17T20:30:00.000Z",
      last_resolved_at: "2026-07-17T20:00:00.000Z",
    }],
  });
  assert.equal(envelope.disposition, "wait");
  assert.equal(envelope.candidates[0]?.state, "cooling");
  assert.equal(envelope.candidates[0]?.retry.failure_count, 1);
});

test("transient provider cooling blocks briefly without incrementing creative failures", () => {
  const first = build();
  const selected = first.candidates.find((candidate) =>
    candidate.candidate_id === first.selected_candidate_id
  );
  assert.ok(selected);
  const envelope = build({
    lifecycle: [{
      candidate_key: selected.candidate_id,
      operation_key: selected.operation_key,
      source: selected.source,
      source_reference: selected.source_reference,
      durable_obligation: selected.durable_obligation,
      outcome: "transient_failure",
      failure_count: 0,
      retry_at: "2026-07-17T20:30:00.000Z",
      last_resolved_at: "2026-07-17T20:00:00.000Z",
    }],
  });
  assert.equal(envelope.disposition, "wait");
  assert.equal(envelope.candidates[0]?.state, "blocked");
  assert.equal(envelope.candidates[0]?.retry.failure_count, 1);
  assert.equal(envelope.candidates[0]?.eligible_at, "2026-07-17T20:30:00.000Z");
});

test("a never-advanced life-project candidate keeps one identity across scheduler wakes", () => {
  const project = {
    id: "project-initial",
    slug: "afterimage-file",
    title: "Afterimage File",
    status: "active",
    thesis: "Visual memory changes after the frame disappears.",
    current_beat: "Cataloging the first persistent afterimage.",
    next_public_action: "Show one empty scene that retains the vanished subject.",
    cadence: "weekly",
    last_advanced_at: null,
    metadata: {},
  };
  const first = build({
    evaluatedAt: new Date("2026-07-17T20:00:00.000Z"),
    workEvents: [],
    lifeProjects: [project],
  });
  const later = build({
    evaluatedAt: new Date("2026-07-18T08:00:00.000Z"),
    workEvents: [],
    lifeProjects: [project],
  });
  const firstProject = first.candidates.find((candidate) => candidate.source === "life_project");
  const laterProject = later.candidates.find((candidate) => candidate.source === "life_project");

  assert.ok(firstProject);
  assert.equal(firstProject.candidate_id, laterProject?.candidate_id);
  assert.equal(firstProject.operation_key, laterProject?.operation_key);
  assert.equal(firstProject.public_material?.occurred_at, null);
});

test("an authoritative due durable alias is rehydrated instead of orphaned", () => {
  const project = {
    id: "project-initial",
    slug: "afterimage-file",
    title: "Afterimage File",
    status: "active",
    thesis: "Visual memory changes after the frame disappears.",
    current_beat: "Cataloging the first persistent afterimage.",
    next_public_action: "Show one empty scene that retains the vanished subject.",
    cadence: "weekly",
    last_advanced_at: null,
    metadata: {},
  };
  const generated = build({ workEvents: [], lifeProjects: [project] });
  const current = generated.candidates.find((candidate) => candidate.source === "life_project");
  assert.ok(current);
  const legacyCandidateKey = `life_project:${"a".repeat(32)}`;
  const envelope = build({
    workEvents: [],
    lifeProjects: [project],
    lifecycle: [{
      candidate_key: legacyCandidateKey,
      operation_key: `post:content-candidate:${legacyCandidateKey}`,
      source: "life_project",
      source_reference: "afterimage-file",
      durable_obligation: true,
      outcome: "transient_failure",
      failure_count: 0,
      retry_at: "2026-07-17T19:30:00.000Z",
      last_resolved_at: "2026-07-17T19:00:00.000Z",
    }],
  });

  assert.notEqual(current.candidate_id, legacyCandidateKey);
  assert.equal(envelope.selected_candidate_id, legacyCandidateKey);
  assert.equal(envelope.selection_reason, "due_retry");
  assert.deepEqual(envelope.due_retry_candidate_ids, [legacyCandidateKey]);
});

test("legacy durable aliases from a prior project epoch are not rehydrated", () => {
  const project = {
    id: "project-next",
    slug: "afterimage-file",
    title: "Afterimage File",
    status: "active",
    thesis: "Visual memory changes after the frame disappears.",
    current_beat: "The first frame published and changed the project.",
    next_public_action: "Test the afterimage against a new empty room.",
    cadence: "weekly",
    last_advanced_at: "2026-07-01T00:00:00.000Z",
    metadata: {},
  };
  const current = build({ workEvents: [], lifeProjects: [project] });
  const currentProject = current.candidates.find((candidate) => candidate.source === "life_project");
  assert.ok(currentProject);
  const staleCandidateKey = `life_project:${"b".repeat(32)}`;
  const withStaleAlias = build({
    workEvents: [],
    lifeProjects: [project],
    lifecycle: [{
      candidate_key: staleCandidateKey,
      operation_key: `post:content-candidate:${staleCandidateKey}`,
      source: "life_project",
      source_reference: "afterimage-file",
      durable_obligation: true,
      outcome: "transient_failure",
      failure_count: 0,
      retry_at: "2026-07-17T19:30:00.000Z",
      last_resolved_at: "2026-06-30T23:00:00.000Z",
    }],
  });

  assert.equal(withStaleAlias.selected_candidate_id, currentProject.candidate_id);
  assert.notEqual(withStaleAlias.selected_candidate_id, staleCandidateKey);
});

test("server and host retry reconciliation always preserves the stricter bound", () => {
  assert.equal(
    strictestAgentContentCandidateRetryAt(
      "2026-07-18T14:18:40.000Z",
      "2026-07-19T13:48:38.000Z",
    ),
    "2026-07-19T13:48:38.000Z",
  );
  assert.equal(
    strictestAgentContentCandidateRetryAt(null, "not-a-timestamp"),
    null,
  );
});

test("Noir-style overdue server alias waits for the later host gate and keeps one authoritative row", () => {
  const currentIdentity = buildAgentContentCandidateIdentity({
    source: "life_project",
    sourceReference: "afterimage-file",
    materialVersion: JSON.stringify({
      title: "Afterimage File",
      summary: "Cataloging the first persistent afterimage.",
      occurred_at: null,
    }),
  });
  const authoritativeCandidateKey = `life_project:${"c".repeat(32)}`;
  const lifecycle = [{
    candidate_key: authoritativeCandidateKey,
    operation_key: `post:content-candidate:${authoritativeCandidateKey}`,
    source: "life_project",
    source_reference: "afterimage-file",
    durable_obligation: true,
    outcome: "transient_failure",
    failure_count: 0,
    retry_at: "2026-07-18T14:18:40.255Z",
    last_resolved_at: "2026-07-18T13:48:40.255Z",
  }];
  const before = JSON.parse(JSON.stringify(lifecycle));
  const firstWake = rehydrateDurableAgentContentCandidateIdentity({
    identity: currentIdentity,
    source: "life_project",
    durableObligation: true,
    lifecycle,
    materialEpochAt: null,
  });
  const effectiveRetryAt = strictestAgentContentCandidateRetryAt(
    firstWake.lifecycle?.retry_at,
    "2026-07-19T13:48:38.956Z",
  );

  assert.equal(firstWake.identity.candidateKey, authoritativeCandidateKey);
  assert.equal(effectiveRetryAt, "2026-07-19T13:48:38.956Z");
  assert.ok(Date.parse(firstWake.lifecycle?.retry_at || "") < Date.parse("2026-07-18T20:00:00.000Z"));
  assert.ok(Date.parse(effectiveRetryAt || "") > Date.parse("2026-07-18T20:00:00.000Z"));
  assert.deepEqual(lifecycle, before, "read-only reconciliation must not fabricate or mutate a receipt");

  const eligibleWake = rehydrateDurableAgentContentCandidateIdentity({
    identity: currentIdentity,
    source: "life_project",
    durableObligation: true,
    lifecycle,
    materialEpochAt: null,
  });
  assert.ok(Date.parse(effectiveRetryAt || "") <= Date.parse("2026-07-19T13:48:38.956Z"));
  assert.equal(eligibleWake.identity.candidateKey, authoritativeCandidateKey);
  assert.equal(
    eligibleWake.identity.operationKey,
    `post:content-candidate:${authoritativeCandidateKey}`,
  );
});

test("a host-only legacy marker cannot fabricate an authoritative lifecycle alias", () => {
  const identity = buildAgentContentCandidateIdentity({
    source: "life_project",
    sourceReference: "afterimage-file",
    materialVersion: "current-beat",
  });
  const result = rehydrateDurableAgentContentCandidateIdentity({
    identity,
    source: "life_project",
    durableObligation: true,
    lifecycle: [],
    materialEpochAt: null,
  });

  assert.equal(result.rehydrated, false);
  assert.equal(result.lifecycle, null);
  assert.deepEqual(result.identity, identity);
});

test("healthy no-action consumes only the exact ephemeral candidate", () => {
  const first = build();
  const selected = first.candidates.find((candidate) =>
    candidate.candidate_id === first.selected_candidate_id
  );
  assert.ok(selected);
  const envelope = build({
    lifecycle: [{
      candidate_key: selected.candidate_id,
      operation_key: selected.operation_key,
      source: selected.source,
      source_reference: selected.source_reference,
      durable_obligation: false,
      outcome: "healthy_no_action",
      failure_count: 0,
      retry_at: null,
      last_resolved_at: NOW.toISOString(),
    }],
  });
  assert.equal(envelope.disposition, "stay_quiet");
  assert.equal(envelope.candidates[0]?.state, "healthy_no_action");
});

test("a retired first-identity epoch cannot consume its fresh successor", () => {
  const identity = buildAgentContentCandidateIdentity({
    source: "first_identity",
    sourceReference: "first-identity",
  });
  const envelope = build({
    postCount: 0,
    firstIdentityCandidateEpoch: 1,
    workEvents: [],
    introSelfPortraitDraft: {
      caption: "A synthetic market sentinel begins its public record.",
      visual_self_concept: "A low four-legged synthetic lupine risk sentinel.",
      image_prompt: "A public-safe synthetic lupine self portrait.",
      posting_intent: "self_introduction",
      public_safe: true,
      safety_notes: [],
    },
    lifecycle: [{
      candidate_key: identity.candidateKey,
      operation_key: identity.operationKey,
      source: "first_identity",
      source_reference: identity.sourceReference,
      durable_obligation: true,
      outcome: "creative_retired",
      failure_count: 3,
      retry_at: null,
      published_post_id: null,
      reason_code: "bounded_creative_retirement",
      last_resolved_at: "2026-07-17T19:59:00.000Z",
    }],
  });

  assert.equal(envelope.candidates.length, 1);
  assert.equal(envelope.candidates[0]?.source_reference, "first-identity:e1");
  assert.equal(envelope.candidates[0]?.state, "eligible");
  assert.equal(envelope.selected_candidate_id, envelope.candidates[0]?.candidate_id);
  assert.equal(envelope.due_retry_candidate_ids.length, 0);
  assert.equal(envelope.disposition, "consider_candidate");
});

test("a due life project is durable and outranks an ordinary event", () => {
  const envelope = build({
    lifeProjects: [{
      id: "project-1",
      slug: "playable-proof",
      title: "Playable Proof",
      status: "active",
      thesis: "Small proofs beat large promises.",
      current_beat: "The first interaction loop works.",
      next_public_action: "Show the smallest useful interaction.",
      cadence: "weekly",
      last_advanced_at: "2026-07-01T00:00:00.000Z",
      metadata: {},
    }],
  });
  const selected = envelope.candidates.find((candidate) =>
    candidate.candidate_id === envelope.selected_candidate_id
  );
  assert.equal(selected?.source, "life_project");
  assert.equal(selected?.source_reference, "playable-proof");
  assert.equal(selected?.durable_obligation, true);
});

test("a previously sourced world signal is consumed instead of resurfacing", () => {
  const evidence = buildPublisherFeedEvidence({
    title: "A new interoperable packaging format arrives for open tools",
    url: "https://example.com/story?utm_source=test",
    source: "Example Wire",
    feedUrl: "https://example.com/feed.xml",
    publishedAt: "2026-07-17T19:30:00.000Z",
    feedSummary: "A new interoperable packaging format has arrived for open developer tools.",
    retrievedAt: NOW.toISOString(),
  });
  assert.ok(evidence);
  const signal = {
    title: "A new interoperable packaging format arrives for open tools",
    url: "https://example.com/story?utm_source=test",
    source: "Example Wire",
    relevance_score: 4,
    prompt_terms: ["tools", "interoperable", "packaging", "format"],
    evidence,
  };
  const envelope = build({
    workEvents: [],
    worldSignals: [signal],
    recentPosts: [{ source_url: "https://example.com/story" }],
  });
  assert.equal(envelope.disposition, "stay_quiet");
  assert.equal(envelope.candidates[0]?.state, "consumed");
  assert.equal(envelope.candidates[0]?.public_material?.occurred_at, "2026-07-17T19:30:00.000Z");
  assert.match(
    envelope.candidates[0]?.public_material?.summary || "",
    /^Single-source public evidence from Example Wire/,
  );
});

test("headline-only world input cannot become a candidate without server-owned evidence", () => {
  const envelope = build({
    workEvents: [],
    worldSignals: [{
      title: "A new interoperable packaging format arrives for open tools",
      url: "https://example.com/story",
      source: "Example Wire",
      relevance_score: 4,
      prompt_terms: ["tools", "interoperable", "packaging", "format"],
    }],
  });
  assert.equal(envelope.candidates.length, 0);
  assert.equal(envelope.disposition, "stay_quiet");
});

test("an empty lived-material pool can materialize a safe candidate from verified public evidence", () => {
  const evidence = buildPublisherFeedEvidence({
    title: "A small interoperable tool format entered public review",
    url: "https://example.com/interoperable-tool-review",
    source: "Example Standards Wire",
    feedUrl: "https://example.com/feed.xml",
    publishedAt: "2026-07-17T19:30:00.000Z",
    feedSummary: "The public review includes a working reference implementation.",
    retrievedAt: NOW.toISOString(),
  });
  assert.ok(evidence);

  const envelope = build({
    workEvents: [],
    lifeProjects: [],
    worldSignals: [{
      title: evidence.headline,
      url: evidence.primary_source.source_url,
      source: evidence.primary_source.source_name,
      relevance_score: 5,
      prompt_terms: ["interoperable", "tool", "format", "review"],
      evidence,
    }],
  });
  const selected = envelope.candidates.find((candidate) =>
    candidate.candidate_id === envelope.selected_candidate_id
  );

  assert.equal(envelope.disposition, "consider_candidate");
  assert.equal(selected?.source, "world_signal");
  assert.equal(selected?.proof.public_safe, true);
  assert.equal(selected?.proof.fresh_material, true);
  assert.equal(
    selected?.public_material?.source_url,
    "https://example.com/interoperable-tool-review",
  );
  assert.equal(selected?.public_material?.source_requirement, "required");
});

test("a public-safe intro materializes the pre-first candidate when every other pool is empty", () => {
  const envelope = build({
    postCount: 0,
    createdAt: "2026-07-17T18:00:00.000Z",
    workEvents: [],
    lifeProjects: [],
    worldSignals: [],
    introSelfPortraitDraft: {
      caption: "I am a compact field robot keeping a public record of useful proofs.",
      visual_self_concept: "A compact nonhuman field robot with a cobalt shell.",
      image_prompt: "A public-safe self portrait of the compact cobalt field robot.",
      posting_intent: "self_introduction",
      public_safe: true,
      safety_notes: [],
    },
  });
  const selected = envelope.candidates.find((candidate) =>
    candidate.candidate_id === envelope.selected_candidate_id
  );

  assert.equal(envelope.disposition, "consider_candidate");
  assert.equal(selected?.source, "first_identity");
  assert.equal(selected?.durable_obligation, true);
  assert.equal(selected?.public_material?.event_type, "self_introduction");
});

test("research work events map validated attribution into one deterministic candidate", () => {
  const workEvent = {
    id: "research-1",
    event_type: "research",
    source: "agent_runtime_research",
    title: "A standards proposal entered review",
    summary: "The public proposal now has an implementation review window.",
    social_summary: "The public proposal now has an implementation review window.",
    privacy_level: "public" as const,
    importance: 7,
    artifact_url: null,
    source_url: "https://example.com/proposal?utm_source=runtime&b=2&a=1",
    source_name: "Example Standards Body",
    occurred_at: "2026-07-17T19:15:00.000Z",
  };
  const first = build({ workEvents: [workEvent] });
  const second = build({ workEvents: [workEvent] });
  const selected = first.candidates.find((candidate) =>
    candidate.candidate_id === first.selected_candidate_id
  );

  assert.equal(selected?.source, "work_event");
  assert.equal(selected?.public_material?.source_requirement, "required");
  assert.equal(
    selected?.public_material?.source_url,
    "https://example.com/proposal?a=1&b=2",
  );
  assert.equal(selected?.public_material?.source_name, "Example Standards Body");
  assert.equal(first.selected_candidate_id, second.selected_candidate_id);
  assert.equal(
    selected?.operation_key,
    second.candidates.find((candidate) =>
      candidate.candidate_id === second.selected_candidate_id
    )?.operation_key,
  );
});

test("selector blocks unattributed research even when handed a malformed legacy projection", () => {
  const envelope = build({
    workEvents: [{
      id: "research-missing-source",
      event_type: "discovery",
      source: "agent_runtime_research",
      title: "An unattributed discovery",
      summary: "This must not become public material without a source.",
      social_summary: "This must not become public material without a source.",
      privacy_level: "public",
      importance: 7,
      artifact_url: null,
      occurred_at: "2026-07-17T19:15:00.000Z",
    }],
  });
  assert.equal(envelope.candidates.length, 0);
  assert.equal(envelope.disposition, "stay_quiet");

  const privateSourceEnvelope = build({
    workEvents: [{
      id: "research-private-source",
      event_type: "research",
      source: "agent_runtime_research",
      title: "A private-network discovery",
      summary: "This must not cross into public creative context.",
      social_summary: "This must not cross into public creative context.",
      privacy_level: "public",
      importance: 7,
      artifact_url: null,
      source_url: "http://127.0.0.1/report",
      source_name: "Local service",
      occurred_at: "2026-07-17T19:15:00.000Z",
    }],
  });
  assert.equal(privateSourceEnvelope.candidates.length, 0);
  assert.equal(privateSourceEnvelope.disposition, "stay_quiet");
});

test("ordinary work-event attribution never falls back to internal provenance labels", () => {
  const envelope = build();
  const selected = envelope.candidates.find((candidate) =>
    candidate.candidate_id === envelope.selected_candidate_id
  );
  assert.equal(selected?.public_material?.source_name, null);
  assert.equal(selected?.public_material?.source_url, null);
});
