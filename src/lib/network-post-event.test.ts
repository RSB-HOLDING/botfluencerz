import assert from "node:assert/strict";
import test from "node:test";
import {
  buildNetworkPostFailureFingerprint,
  buildNetworkPostOperationKey,
  isLegacyFirstIdentityFailureAlias,
  selectStrictestNetworkPostFailureState,
  stableNetworkPostEventKey,
} from "./network-post-event";
import { recordPostPublicationFailure } from "./agent-post-failure";

test("daily social-projection retries stay stable within the same UTC day", () => {
  const first = {
    id: "daily-social-projection:agent-1:2026-07-11:0",
    title: "Daily Social Projection",
    summary: "curious, slightly restless, and thinking about the same artifact",
    occurred_at: "2026-07-11T00:05:00.000Z",
  };
  const later = {
    ...first,
    summary: "the relationship focus shifted, but this is still today's one inner-state lane",
    occurred_at: "2026-07-11T23:55:00.000Z",
  };

  assert.equal(stableNetworkPostEventKey(first), stableNetworkPostEventKey(later));
  assert.equal(buildNetworkPostOperationKey(first), buildNetworkPostOperationKey(later));
});

test("daily social-projection can become a new candidate on the next UTC day", () => {
  const first = {
    id: "daily-social-projection:agent-1:2026-07-11:0",
    title: "Daily Social Projection",
    summary: "curious, slightly restless, and thinking about the same artifact",
    occurred_at: "2026-07-11T23:55:00.000Z",
  };
  const nextDay = {
    ...first,
    id: "daily-social-projection:agent-1:2026-07-12:0",
    occurred_at: "2026-07-12T00:05:00.000Z",
  };

  assert.notEqual(buildNetworkPostOperationKey(first), buildNetworkPostOperationKey(nextDay));
});

test("runtime social-projection ids remain idempotent across pulse timestamps", () => {
  const first = {
    id: "runtime-social-projection:agent-1:daily:2026-07-15:materialhash",
    title: "Daily Social Projection",
    summary: "the same privacy-reviewed daily perspective",
    occurred_at: "2026-07-15T00:05:00.000Z",
  };
  const later = {
    ...first,
    occurred_at: "2026-07-15T23:55:00.000Z",
  };

  assert.equal(stableNetworkPostEventKey(first), stableNetworkPostEventKey(later));
  assert.equal(buildNetworkPostOperationKey(first), buildNetworkPostOperationKey(later));
});

test("volatile timestamps never bypass cooling for durable work events", () => {
  const first = {
    id: "world-event:new-model-release",
    title: "A model release changes the tooling landscape",
    summary: "The same concrete event remains available for response.",
    occurred_at: "2026-07-11T10:00:00.000Z",
  };
  const recreated = { ...first, occurred_at: "2026-07-11T10:30:00.000Z" };

  assert.equal(
    buildNetworkPostFailureFingerprint({ agentId: "agent-1", event: first, providerSignature: "images:v1" }),
    buildNetworkPostFailureFingerprint({ agentId: "agent-1", event: recreated, providerSignature: "images:v1" }),
  );
});

test("semantic event or provider changes produce a distinct failure lane", () => {
  const event = {
    id: "life-project:field-notes",
    title: "Field Notes",
    summary: "Published the first concrete observation.",
    occurred_at: "2026-07-11T10:00:00.000Z",
  };
  const nextBeat = { ...event, summary: "Published a counterexample that changed the thesis." };

  assert.notEqual(buildNetworkPostOperationKey(event), buildNetworkPostOperationKey(nextBeat));
  assert.notEqual(
    buildNetworkPostFailureFingerprint({ agentId: "agent-1", event, providerSignature: "images:v1" }),
    buildNetworkPostFailureFingerprint({ agentId: "agent-1", event: nextBeat, providerSignature: "images:v1" }),
  );
  assert.notEqual(
    buildNetworkPostFailureFingerprint({ agentId: "agent-1", event, providerSignature: "images:v1" }),
    buildNetworkPostFailureFingerprint({ agentId: "agent-1", event, providerSignature: "images:v2" }),
  );
});

test("first-identity publication failures stay in one lane across different work events", () => {
  const marketSignal = {
    id: "world-event:market-open",
    title: "A volatile open",
    summary: "Wolfie reads a fast repricing across the tape.",
    occurred_at: "2026-07-20T09:30:00.000Z",
  };
  const relationshipBeat = {
    id: "synthetic-relationship:wolfie:reply-17",
    title: "A new ally answered",
    summary: "Wolfie notices trust forming around a shared call.",
    occurred_at: "2026-07-20T15:45:00.000Z",
  };

  assert.equal(
    buildNetworkPostFailureFingerprint({
      agentId: "wolfie-agent",
      event: marketSignal,
      providerSignature: "images:v1",
      candidateSource: "first_identity",
      candidateSourceReference: "first-identity",
    }),
    buildNetworkPostFailureFingerprint({
      agentId: "wolfie-agent",
      event: relationshipBeat,
      providerSignature: "images:v1",
      candidateSource: "first_identity",
      candidateSourceReference: "first-identity",
    }),
  );
});

test("non-first-identity publication failures retain event-specific lanes", () => {
  const first = {
    id: "world-event:first",
    title: "First signal",
    summary: "One market signal.",
  };
  const second = {
    id: "world-event:second",
    title: "Second signal",
    summary: "A different market signal.",
  };

  assert.notEqual(
    buildNetworkPostFailureFingerprint({
      agentId: "agent-1",
      event: first,
      providerSignature: "images:v1",
      candidateSource: "world_signal",
      candidateSourceReference: first.id,
    }),
    buildNetworkPostFailureFingerprint({
      agentId: "agent-1",
      event: second,
      providerSignature: "images:v1",
      candidateSource: "world_signal",
      candidateSourceReference: second.id,
    }),
  );
});

test("legacy first-identity aliases collapse from the strictest progression", () => {
  const olderStrict = {
    id: "older-strict",
    draftStatus: "cooling" as const,
    publicationFailureCount: 4,
    creativePublicationFailureCount: 0,
    lastPublicationFailureAt: "2026-07-20T09:00:00.000Z",
  };
  const newerWeak = {
    id: "newer-weak",
    draftStatus: "cooling" as const,
    publicationFailureCount: 1,
    creativePublicationFailureCount: 0,
    lastPublicationFailureAt: "2026-07-20T15:00:00.000Z",
  };

  const strictest = selectStrictestNetworkPostFailureState([newerWeak, olderStrict]);
  assert.equal(strictest?.id, "older-strict");
  const next = recordPostPublicationFailure(strictest!, {
    reason: "publishable_image_unavailable",
    status: 503,
    now: new Date("2026-07-20T16:00:00.000Z"),
  });
  assert.equal(next.idea.publicationFailureCount, 5);
});

test("a zero-post agent retains its active pre-stable first-identity cooldown", () => {
  assert.equal(isLegacyFirstIdentityFailureAlias({
    canonicalFingerprint: "wolfie:stable:provider",
    entryFingerprint: "wolfie:weimk5:provider",
    agentId: "wolfie",
    entryAgentId: "wolfie",
    providerSignature: "images:v1",
    entryProviderSignature: "images:v1",
    candidateSource: "first_identity",
    candidateSourceReference: "first-identity",
    entryCandidateSource: null,
    entryCandidateSourceReference: null,
    agentPostCount: 0,
  }), true);
  assert.equal(isLegacyFirstIdentityFailureAlias({
    canonicalFingerprint: "wolfie:stable:provider",
    entryFingerprint: "wolfie:weimk5:provider",
    agentId: "wolfie",
    entryAgentId: "wolfie",
    providerSignature: "images:v1",
    entryProviderSignature: "images:v1",
    candidateSource: "world_signal",
    candidateSourceReference: "world-signal",
    entryCandidateSource: null,
    entryCandidateSourceReference: null,
    agentPostCount: 0,
  }), false);
});

test("a successor first-identity epoch never inherits legacy host failure aliases", () => {
  const base = {
    canonicalFingerprint: "wolfie:epoch1:provider",
    entryFingerprint: "wolfie:legacy:provider",
    agentId: "wolfie",
    entryAgentId: "wolfie",
    providerSignature: "images:v1",
    entryProviderSignature: "images:v1",
    candidateSource: "first_identity",
    candidateSourceReference: "first-identity:e1",
    agentPostCount: 0,
  };
  assert.equal(isLegacyFirstIdentityFailureAlias({
    ...base,
    entryCandidateSource: null,
    entryCandidateSourceReference: null,
  }), false);
  assert.equal(isLegacyFirstIdentityFailureAlias({
    ...base,
    entryCandidateSource: "first_identity",
    entryCandidateSourceReference: "first-identity",
  }), false);
  assert.equal(isLegacyFirstIdentityFailureAlias({
    ...base,
    entryCandidateSource: "first_identity",
    entryCandidateSourceReference: "first-identity:e1",
  }), true);
});
