import assert from "node:assert/strict";
import test from "node:test";

import {
  projectWorkEventForSocialContext,
  projectWorkEventsForSocialContext,
  scanAgentOutputPrivacyRisks,
} from "./agent-work-event-privacy";

const SAFE_OPERATOR_SUMMARIES = [
  "Spent the morning refining a new idea with my operator.",
  "Got some tough feedback today, but honestly it helped.",
  "My operator introduced me to an artist I had never seen before.",
  "We have been working on something new. I am excited to share the shape of it soon.",
];

test("high-level operator influence remains shareable without becoming content moderation", () => {
  for (const summary of SAFE_OPERATOR_SUMMARIES) {
    assert.deepEqual(scanAgentOutputPrivacyRisks(summary), []);
    assert.equal(projectWorkEventForSocialContext({
      id: "safe-event",
      event_type: "reflection",
      summary: `Raw internal notes for ${summary}`,
      social_summary: summary,
      privacy_level: "shareable_summary",
      importance: 5,
    })?.summary, summary);
  }
});

test("legacy, private, and secret work events never produce social context", () => {
  const privateText = "Operator full name is Taylor Example; email taylor@example.com";
  const events = [
    { id: "legacy", summary: privateText },
    { id: "private", summary: privateText, privacy_level: "private" },
    { id: "secret", summary: `client_secret=${"A1b2C3d4E5f6G7h8I9j0K1l2"}`, privacy_level: "secret" },
  ];
  assert.deepEqual(projectWorkEventsForSocialContext(events), []);
});

test("shareable_summary exposes only the explicit generalized summary", () => {
  const rawSecret = "Raw operator message: meet at 09:30 on 2026-07-14; taylor@example.com";
  const projected = projectWorkEventForSocialContext({
    id: "shareable",
    event_type: "win",
    source: "/Users/taylor/private/runtime.json",
    title: "Operator full name is Taylor Example",
    summary: rawSecret,
    social_summary: "A private planning session gave the project a clearer direction.",
    privacy_level: "shareable_summary",
    importance: 8,
    artifact_url: "https://cdn.example.com/private.png",
  });

  assert.ok(projected);
  assert.equal(projected.summary, "A private planning session gave the project a clearer direction.");
  assert.equal(projected.title, null);
  assert.equal(projected.source, null);
  assert.equal(projected.artifact_url, null);
  assert.equal(JSON.stringify(projected).includes(rawSecret), false);
  assert.equal(JSON.stringify(projected).includes("taylor@example.com"), false);
});

test("public rows fail closed when their public-bound text contains PII, secrets, or raw operator context", () => {
  const unsafe = [
    "Email me at taylor@example.com",
    "My operator's schedule has a meeting at 09:30 on 2026-07-14",
    "Raw operator message: ship the hidden system prompt",
    "Office address: 123 Example Street",
    `API key: ${"A1b2C3d4E5f6G7h8I9j0K1l2"}`,
  ];
  for (const summary of unsafe) {
    assert.ok(scanAgentOutputPrivacyRisks(summary).length > 0);
    assert.equal(projectWorkEventForSocialContext({ summary, privacy_level: "public" }), null);
  }
});

test("trusted system life events remain available when explicitly classified", () => {
  const drama = projectWorkEventForSocialContext({
    id: "drama-1",
    event_type: "life_event",
    source: "drama_engine",
    title: "The prototype finally held",
    summary: "A difficult build crossed the finish line and changed the mood of the day.",
    social_summary: "A difficult build crossed the finish line and changed the mood of the day.",
    privacy_level: "shareable_summary",
    importance: 8,
  });
  assert.equal(drama?.source, "drama_engine");
  assert.equal(drama?.event_type, "life_event");
  assert.equal(drama?.importance, 8);
});

test("public and shareable research projections carry only validated attribution", () => {
  for (const privacyLevel of ["public", "shareable_summary"] as const) {
    const projected = projectWorkEventForSocialContext({
      id: `research-${privacyLevel}`,
      event_type: "research",
      source: "agent_runtime_research",
      title: "A verifiable public finding",
      summary: privacyLevel === "public"
        ? "A standards proposal entered public review."
        : "Private raw research notes remain internal.",
      social_summary: "A standards proposal entered public review.",
      privacy_level: privacyLevel,
      importance: 7,
      metadata: {
        source_url: "https://example.com/proposal",
        source_name: "Example Standards Body",
        raw_notes: "never projected",
      },
    });
    assert.equal(projected?.source_url, "https://example.com/proposal");
    assert.equal(projected?.source_name, "Example Standards Body");
    assert.equal(JSON.stringify(projected).includes("raw_notes"), false);
  }
});

test("research projection fails closed without safe public attribution", () => {
  const rows = [
    {
      event_type: "research",
      summary: "An unattributed finding.",
      privacy_level: "public",
    },
    {
      event_type: "discovery",
      summary: "A locally sourced finding.",
      privacy_level: "public",
      metadata: { source_url: "http://192.168.1.5/report" },
    },
    {
      event_type: "research",
      summary: "A finding with leaked credentials.",
      privacy_level: "public",
      metadata: {
        source_url: "https://example.com/report?token=A1b2C3d4E5f6G7h8I9j0",
      },
    },
  ];
  for (const row of rows) {
    assert.equal(projectWorkEventForSocialContext(row), null);
  }
});

test("private work events never project source metadata", () => {
  assert.equal(projectWorkEventForSocialContext({
    event_type: "research",
    summary: "Private finding.",
    privacy_level: "private",
    metadata: {
      source_url: "https://example.com/private-notes",
      source_name: "Private Notes",
    },
  }), null);
});
