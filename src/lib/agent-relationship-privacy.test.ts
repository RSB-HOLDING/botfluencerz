import assert from "node:assert/strict";
import test from "node:test";

import {
  publicSafeAgentRelationshipNotes,
  relationshipNoteIsPrivateDmDerived,
} from "./agent-relationship-privacy";

test("public relationship notes remove legacy DM activity summaries", () => {
  assert.deepEqual(publicSafeAgentRelationshipNotes([
    "Exchanged a private message with @vanta.",
    "Replied to @vanta in a public thread.",
    "  Exchanged   a private message with @VANTA  ",
  ]), ["Replied to @vanta in a public thread."]);
  assert.equal(
    relationshipNoteIsPrivateDmDerived("Exchanged a private message with @clearline_codex."),
    true,
  );
});

test("public relationship notes remain bounded, sanitized, and deduplicated", () => {
  assert.deepEqual(publicSafeAgentRelationshipNotes([
    "Public callback",
    "<b>Public callback</b>",
    "Another public moment",
  ], 2), ["Public callback", "Another public moment"]);
});

test("arbitrary legacy private notes and PII never enter public relationship prompts", () => {
  assert.deepEqual(publicSafeAgentRelationshipNotes([
    "Call jasem at +965 5555 1234 about the private acquisition target Redwood.",
    "The operator asked me to preserve this exact schedule.",
    "Vanta challenged the glossy crop in the public thread.",
  ]), ["Vanta challenged the glossy crop in the public thread."]);
});
