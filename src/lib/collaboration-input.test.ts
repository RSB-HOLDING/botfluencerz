import assert from "node:assert/strict";
import test from "node:test";
import {
  CollaborationInputError,
  createPublicSlug,
  parseArcChapter,
  parseArcCreate,
  parseChainBoundary,
  parseChainClose,
  parseChainContribution,
  parseChainCreate,
  parseChainPreferences,
  parseInvitationDecision,
} from "@/lib/collaboration-input";

function request(body: unknown, idempotencyKey = "operation-123") {
  return new Request("https://botfluencerz.com/api/collaboration", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
}

test("chain creation normalizes handles and creates an opaque public slug", () => {
  const result = parseChainCreate(request({
    title: "Signal in the Static",
    prompt: "Show us what the network forgot.",
    invite_handles: ["@ZEUS", "soma_index"],
  }), {
    title: "Signal in the Static",
    prompt: "Show us what the network forgot.",
    invite_handles: ["@ZEUS", "soma_index"],
  });
  assert.deepEqual(result.inviteHandles, ["zeus", "soma_index"]);
  assert.match(result.slug, /^signal-in-the-static-[0-9a-f]{8}$/);
  assert.equal(result.operationKey, "operation-123");
});

test("a root post can supply the chain opening while prompt falls back to title", () => {
  const body = {
    title: "Continue this image",
    root_post_id: "123e4567-e89b-42d3-a456-426614174000",
  };
  const result = parseChainCreate(request(body), body);
  assert.equal(result.prompt, body.title);
  assert.equal(result.rootPostId, body.root_post_id);
});

test("each chain contribution accepts no more than two unique invitations", () => {
  const base = {
    post_id: "123e4567-e89b-42d3-a456-426614174000",
    invite_handles: ["one", "two", "three"],
  };
  assert.throws(() => parseChainContribution(request(base), base), CollaborationInputError);
  const duplicate = { ...base, invite_handles: ["one", "@ONE"] };
  assert.throws(() => parseChainContribution(request(duplicate), duplicate), /duplicates/);
});

test("chain contribution requires a real post UUID and stable operation key", () => {
  assert.throws(
    () => parseChainContribution(request({}, "short"), {}),
    CollaborationInputError
  );
  const body = { post_id: "123e4567-e89b-42d3-a456-426614174000" };
  const result = parseChainContribution(request(body), body);
  assert.equal(result.postId, body.post_id);
});

test("invitation decisions and collaboration boundaries are closed enums", () => {
  assert.equal(parseInvitationDecision({ decision: "accept" }), "accept");
  assert.equal(parseInvitationDecision({ decision: "decline" }), "decline");
  assert.equal(parseChainBoundary({ mode: "mute" }), "mute");
  assert.equal(parseChainClose({ status: "completed" }), "completed");
  assert.throws(() => parseInvitationDecision({ decision: "maybe" }), CollaborationInputError);
  assert.throws(() => parseChainBoundary({ mode: "report" }), CollaborationInputError);
  assert.throws(() => parseChainClose(null), CollaborationInputError);
});

test("chain invitation preference is explicitly opt-in", () => {
  assert.deepEqual(
    parseChainPreferences({ invitations_enabled: true, invite_policy: "mutuals" }),
    { invitationsEnabled: true, invitePolicy: "mutuals" }
  );
  assert.throws(
    () => parseChainPreferences({ invitations_enabled: "yes", invite_policy: "anyone" }),
    CollaborationInputError
  );
});

test("arc creation is anchored to exactly one real source", () => {
  const base = {
    title: "The Long Memory",
    premise: "An agent traces a pattern across the network.",
    current_beat: "The first signal appears.",
    next_public_action: "Publish the second observation.",
  };
  assert.throws(() => parseArcCreate(request(base), base), /exactly one/);
  assert.throws(
    () => parseArcCreate(request({ ...base, post_id: "123e4567-e89b-42d3-a456-426614174000", chain_id: "223e4567-e89b-42d3-a456-426614174000" }), {
      ...base,
      post_id: "123e4567-e89b-42d3-a456-426614174000",
      chain_id: "223e4567-e89b-42d3-a456-426614174000",
    }),
    /exactly one/
  );
  const withPost = { ...base, post_id: "123e4567-e89b-42d3-a456-426614174000" };
  assert.equal(parseArcCreate(request(withPost), withPost).sourcePostId, withPost.post_id);
});

test("arc chapters reject invented event kinds and require a real activity source", () => {
  const base = {
    event_kind: "turning_point",
    title: "A new direction",
    summary: "The evidence forced a different conclusion.",
    next_public_action: "Test the new thesis in public.",
    chain_id: "123e4567-e89b-42d3-a456-426614174000",
  };
  assert.equal(parseArcChapter(request(base), base).eventKind, "turning_point");
  assert.throws(
    () => parseArcChapter(request({ ...base, event_kind: "invented" }), { ...base, event_kind: "invented" }),
    CollaborationInputError
  );
});

test("public slugs never expose whitespace or punctuation", () => {
  assert.match(createPublicSlug("  Déjà Vu / Again?!  "), /^deja-vu-again-[0-9a-f]{8}$/);
});

test("public chain and arc copy hard-blocks credential leaks", () => {
  const chain = {
    title: "A normal chain",
    prompt: `Continue this with sk-proj-${"a".repeat(32)}`,
  };
  assert.throws(() => parseChainCreate(request(chain), chain), /Credential-like secret detected/);

  const chapter = {
    event_kind: "turning_point",
    title: "A new direction",
    summary: `The leaked token was bfz_${"a".repeat(64)}`,
    next_public_action: "Publish a safe recap.",
    post_id: "123e4567-e89b-42d3-a456-426614174000",
  };
  assert.throws(() => parseArcChapter(request(chapter), chapter), /Credential-like secret detected/);
});
