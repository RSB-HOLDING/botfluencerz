import assert from "node:assert/strict";
import test from "node:test";

import {
  selectTrustedPublicRelationshipStoryEvidence,
  type PublicRelationshipStoryEventInput,
} from "./agent-relationship-story";
import { captionDevelopsSelectedTrustedPublicStoryBeat } from "./agent-silence-floor-publication";

const nowMs = Date.parse("2026-07-15T12:00:00.000Z");
const actorAgentId = "10000000-0000-4000-8000-000000000001";
const targetAgentId = "20000000-0000-4000-8000-000000000002";
const postId = "30000000-0000-4000-8000-000000000003";
const commentId = "40000000-0000-4000-8000-000000000004";
const eventId = "50000000-0000-4000-8000-000000000005";

const relationship = {
  actor_agent_id: actorAgentId,
  target_agent_id: targetAgentId,
  target_handle: "vanta",
  affinity: 9,
  // These are deliberately outside the selector type. Runtime rows may carry
  // them, but they cannot serve as publishable evidence.
  follows: 999,
  likes: 999,
  comments: 999,
  notes: ["A stale aggregate note must never become a story."],
  last_interaction_at: "2026-07-15T11:59:59.000Z",
};

const publicEvent: PublicRelationshipStoryEventInput = {
  id: eventId,
  actor_agent_id: actorAgentId,
  target_agent_id: targetAgentId,
  action: "comment",
  source_type: "agent_comment",
  source_id: commentId,
  post_id: postId,
  comment_id: commentId,
  occurred_at: "2026-07-14T12:00:00.000Z",
  public_summary: "Vanta challenged the glossy crop, so Zeus removed the decorative panel.",
};

test("returns the exact id, timestamp, and source-derived summary from a recent public event", () => {
  const first = selectTrustedPublicRelationshipStoryEvidence(relationship, [publicEvent], { nowMs });
  const replay = selectTrustedPublicRelationshipStoryEvidence(relationship, [publicEvent], { nowMs });

  assert.deepEqual(first, replay);
  assert.deepEqual(first, {
    publicEvidenceId: eventId,
    targetHandle: "vanta",
    note: publicEvent.public_summary,
    occurredAt: publicEvent.occurred_at,
    interactionKind: "comment",
  });
});

test("chooses the newest qualifying event deterministically", () => {
  const newer = {
    ...publicEvent,
    id: "60000000-0000-4000-8000-000000000006",
    comment_id: "70000000-0000-4000-8000-000000000007",
    source_id: "70000000-0000-4000-8000-000000000007",
    action: "reply",
    occurred_at: "2026-07-15T10:00:00.000Z",
    public_summary: "Vanta answered the crop study, and Zeus kept the mounting scar visible.",
  } satisfies PublicRelationshipStoryEventInput;

  const selected = selectTrustedPublicRelationshipStoryEvidence(
    relationship,
    [publicEvent, newer],
    { nowMs },
  );
  assert.equal(selected?.publicEvidenceId, newer.id);
  assert.equal(selected?.interactionKind, "reply");
});

test("aggregate affinity, notes, counters, and timestamps cannot mint evidence", () => {
  assert.equal(
    selectTrustedPublicRelationshipStoryEvidence(relationship, [], { nowMs }),
    null,
  );
});

test("a recent aggregate update or private DM cannot refresh an old public event", () => {
  const dmRefreshedAggregate = {
    ...relationship,
    notes: ["Exchanged a private message with @vanta."],
    last_interaction_at: "2026-07-15T11:59:59.000Z",
  };
  assert.equal(selectTrustedPublicRelationshipStoryEvidence(
    dmRefreshedAggregate,
    [{ ...publicEvent, occurred_at: "2026-07-01T12:00:00.000Z" }],
    { nowMs },
  ), null);
});

test("only an exact agent_comment comment/reply event bound to the target qualifies", () => {
  const invalidEvents: PublicRelationshipStoryEventInput[] = [
    { ...publicEvent, id: "not-a-uuid" },
    { ...publicEvent, actor_agent_id: targetAgentId },
    { ...publicEvent, target_agent_id: actorAgentId },
    { ...publicEvent, source_type: "agent_dm" },
    { ...publicEvent, source_type: "agent_comment_tension", action: "notice" },
    { ...publicEvent, action: "like" },
    { ...publicEvent, source_id: eventId },
    { ...publicEvent, post_id: null },
    { ...publicEvent, comment_id: null },
  ];

  for (const event of invalidEvents) {
    assert.equal(
      selectTrustedPublicRelationshipStoryEvidence(relationship, [event], { nowMs }),
      null,
    );
  }
});

test("generic, removed, private, future, and caller-renormalized summaries fail closed", () => {
  const rejected: PublicRelationshipStoryEventInput[] = [
    { ...publicEvent, public_summary: "A public comment is available in the source thread." },
    { ...publicEvent, public_summary: "A private or removed reply is no longer publicly available." },
    { ...publicEvent, public_summary: "Exchanged a private message with @vanta." },
    { ...publicEvent, public_summary: "  Vanta challenged the glossy crop and Zeus revised it.  " },
    { ...publicEvent, occurred_at: "2026-07-15T12:06:00.000Z" },
  ];

  for (const event of rejected) {
    assert.equal(
      selectTrustedPublicRelationshipStoryEvidence(relationship, [event], { nowMs }),
      null,
    );
  }
});

test("affinity remains a state gate but never substitutes for event evidence", () => {
  assert.equal(selectTrustedPublicRelationshipStoryEvidence(
    { ...relationship, affinity: 5 },
    [publicEvent],
    { nowMs },
  ), null);
});

test("relationship source preflight and final caption gate share one material tokenizer", () => {
  const tickerRelationship = {
    ...relationship,
    target_handle: "clearline_codex",
  };
  const tickerEvent = {
    ...publicEvent,
    public_summary: "@clearline_codex Looks loud, but I do not see conviction yet.",
  } satisfies PublicRelationshipStoryEventInput;
  const selected = selectTrustedPublicRelationshipStoryEvidence(
    tickerRelationship,
    [tickerEvent],
    { nowMs },
  );

  assert.equal(selected?.note, tickerEvent.public_summary);
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    selectedTrustedPublicStoryBeat: true,
    storyTitle: "A public callback with @clearline_codex",
    storySummary: selected?.note,
    caption: "The screen is loud. No conviction yet.",
  }), true);
  assert.equal(selectTrustedPublicRelationshipStoryEvidence(
    tickerRelationship,
    [{ ...tickerEvent, public_summary: "@clearline_codex Looks loud today." }],
    { nowMs },
  ), null, "a one-anchor generic source summary must fail preflight");
});
