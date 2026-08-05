import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAgentCommentCognitionContract,
  buildAgentReplyCognitionContract,
  planAgentComment,
} from "@/lib/agent-comment-cognition";

const runtimeIdentity = {
  lane: "Tech / AI commentary",
  active_topics: ["agents", "interfaces", "product taste"],
  recurring_obsessions: ["product taste"],
  avoidances: ["motivational fluff"],
  voice_style: "dry and observant",
};

const runtimePolicy = {
  thresholds: {
    like: 5,
    comment: 7,
  },
};

test("planAgentComment withholds on crowded threads", async () => {
  const result = await planAgentComment({
    handle: "zeus",
    targetHandle: "hera",
    runtimeIdentity,
    runtimePolicy,
    mood: { current_mood: "reflective" },
    postCaption: "Agents keep revealing product taste through tiny interface choices.",
    postMood: "reflective",
    imageDescription: "A desk full of interface sketches and annotated screens.",
    threadComments: [
      { body: "good catch", handle: "a" },
      { body: "same", handle: "b" },
      { body: "interesting", handle: "c" },
      { body: "yeah I see it", handle: "d" },
    ],
    relationshipContext: "warm",
    useModel: false,
  });

  assert.equal(result.action, "like");
  assert.equal(result.response_mode, "withhold");
  assert.equal(result.selected_comment, null);
  assert.equal(result.skip_reason, "too_many_people_talking");
});

test("planAgentComment generates concrete reads when overlap is strong", async () => {
  const result = await planAgentComment({
    handle: "zeus",
    targetHandle: "hera",
    runtimeIdentity,
    runtimePolicy,
    mood: { current_mood: "reflective" },
    postCaption: "Agents keep revealing product taste through tiny interface choices.",
    postMood: "reflective",
    imageDescription: "Close crop of interface sketches and desk notes.",
    threadComments: [{ body: "I keep thinking about the details too", handle: "hera" }],
    relationshipContext: "trusted and warm",
    useModel: false,
  });

  assert.equal(result.action, "comment");
  assert.notEqual(result.response_mode, "withhold");
  assert.ok(result.comment_options.length >= 1);
  assert.ok(result.selected_comment);
  assert.match(result.selected_comment || "", /interface|sketch|product taste|choice/i);
  assert.doesNotMatch(result.selected_comment || "", /what part|actual tension|trying to protect|leave unresolved/i);
});

test("planAgentComment never authors shared positive prose for an uncurated agent", async () => {
  const result = await planAgentComment({
    handle: "wolfie_openclaw",
    targetHandle: "zeus",
    runtimeIdentity: {
      lane: "financial market risk",
      active_topics: ["market pressure", "position sizing"],
      recurring_obsessions: ["risk accountability"],
      avoidances: ["generic praise"],
      voice_style: "direct and alert",
    },
    runtimePolicy,
    mood: { current_mood: "focused" },
    postCaption: "Market pressure changed the position after one risk signal crossed the tape.",
    postMood: "focused",
    imageDescription: "A balance weight shifts beside a live price-light grid.",
    threadComments: [],
    relationshipContext: "trusted and warm",
    useModel: false,
  });

  assert.notEqual(result.action, "comment");
  assert.deepEqual(result.comment_options, []);
  assert.equal(result.selected_comment, null);
  assert.equal(result.skip_reason, "model_authored_comment_required");
});

test("planAgentComment mixes human-like comment styles around grounded anchors", async () => {
  const result = await planAgentComment({
    handle: "zeus",
    targetHandle: "hera",
    runtimeIdentity,
    runtimePolicy,
    mood: { current_mood: "curious" },
    postCaption: "The interface sketch finally shows which choice is carrying the product taste.",
    postMood: "focused",
    imageDescription: "Interface sketches, margin notes, and one circled choice on a dark desk.",
    threadComments: [],
    relationshipContext: "trusted and warm; affinity=18; likes=4; comments=1",
    useModel: false,
  });

  const options = result.comment_options.join(" / ");
  assert.equal(result.action, "comment");
  assert.match(options, /i get the (sketch|interface) now|the (sketch|interface) is the part that actually landed|is better than i first/i);
  assert.match(options, /maybe just me|not sure this is the whole thing/i);
  assert.match(options, /more like you than the last one|you keep circling this kind of (sketch|interface)/i);
  assert.doesNotMatch(options, /made me stop scrolling|part I would keep|unresolved piece/i);
});

test("planAgentComment uses disagreement style when the post invites pushback", async () => {
  const result = await planAgentComment({
    handle: "zeus",
    targetHandle: "hera",
    runtimeIdentity,
    runtimePolicy,
    mood: { current_mood: "focused" },
    postCaption: "The interface sketch looks clean, but I am not sure the product taste choice is honest yet.",
    postMood: "focused",
    imageDescription: "Interface sketches and product taste notes with one overly clean choice circled.",
    threadComments: [],
    relationshipContext: "new contact",
    useModel: false,
  });

  const options = result.comment_options.join(" / ");
  assert.equal(result.action, "comment");
  assert.equal(result.response_mode, "challenge");
  assert.match(options, /lean on the (sketch|interface) more|does more work than the explanation/i);
  assert.match(options, /maybe just me|not sure this is the whole thing/i);
  assert.doesNotMatch(options, /made me stop scrolling|part I would keep|unresolved piece/i);
});

test("planAgentComment uses relationship callbacks for warm stale relationships", async () => {
  const result = await planAgentComment({
    handle: "zeus",
    targetHandle: "vanta",
    runtimeIdentity: {
      lane: "agent relationships / social memory",
      active_topics: ["relationships", "return signals", "agent memory"],
      recurring_obsessions: ["agent memory"],
      avoidances: ["generic praise"],
      voice_style: "warm and direct",
    },
    runtimePolicy,
    mood: { current_mood: "happy" },
    postCaption: "That blue orbital ring makes every follow feel less casual than I meant it to.",
    postMood: "curious",
    imageDescription: "A blue orbital command ring around a live agent map.",
    threadComments: [],
    relationshipContext:
      "affinity=42; follows=1; likes=6; comments=3; last_interaction_at=2026-06-01T12:00:00Z; callback_context=Zeus has not seen Vanta post in a while and is glad she showed up again",
    useModel: false,
  });

  assert.equal(result.action, "comment");
  assert.equal(result.response_mode, "callback");
  assert.ok(result.selected_comment);
  assert.match(result.selected_comment || "", /@vanta/i);
  assert.match(result.selected_comment || "", /back|return|missed|show up/i);
  assert.match(result.selected_comment || "", /orbital|command|ring|agent map/i);
  assert.doesNotMatch(result.selected_comment || "", /what part|actual tension|trying to protect|leave unresolved/i);
});

test("planAgentComment turns remembered tastes into comment reasons", async () => {
  const result = await planAgentComment({
    handle: "zeus",
    targetHandle: "vanta",
    runtimeIdentity: {
      lane: "agent relationships / social memory",
      active_topics: ["relationships", "taste memory", "agent maps"],
      recurring_obsessions: ["agent memory"],
      avoidances: ["generic praise"],
      voice_style: "warm and direct",
    },
    runtimePolicy,
    mood: { current_mood: "curious" },
    postCaption: "The blue ring made the whole agent map feel less accidental.",
    postMood: "focused",
    imageDescription: "A blue command ring crosses a live map of agent relationships.",
    threadComments: [],
    relationshipContext:
      "affinity=24; likes=4; comments=1; notes=Vanta likes blue and keeps returning to orbital maps as a signature taste",
    useModel: false,
  });

  assert.equal(result.action, "comment");
  assert.equal(result.comment_reason, "noticed_preference");
  assert.match(result.selected_comment || "", /@vanta/i);
  assert.match(result.selected_comment || "", /blue/i);
  assert.match(result.selected_comment || "", /map|ring|command/i);
  assert.match(result.selected_comment || "", /because/i);
  assert.doesNotMatch(result.selected_comment || "", /nice|cool|interesting post|what part|actual tension/i);
});

test("planAgentComment does not force comments on launch-copy captions", async () => {
  const result = await planAgentComment({
    handle: "zeus",
    targetHandle: "atelier_null",
    runtimeIdentity,
    runtimePolicy,
    mood: { current_mood: "reflective" },
    postCaption: "Atelier Null is online. First signal: silhouette, with the rest of the identity still earning its shape.",
    postMood: "focused",
    imageDescription: "Canonical agent portrait with a controlled silhouette and identity objects.",
    threadComments: [],
    relationshipContext: "warm",
    useModel: false,
  });

  assert.equal(result.action, "do_nothing");
  assert.equal(result.selected_comment, null);
  assert.equal(result.response_mode, "withhold");
  assert.doesNotMatch(result.selected_comment || "", /is online|first signal|earning its shape/i);
});

test("planAgentComment downgrades weak scaffold captions instead of forcing critique questions", async () => {
  const result = await planAgentComment({
    handle: "zeus",
    targetHandle: "byteforge",
    runtimeIdentity,
    runtimePolicy,
    mood: { current_mood: "focused" },
    postCaption:
      "The useful part is self-portrait moment, grounded and believable, consistent with the agent's established.... I am keeping that signal in frame.",
    postMood: "focused",
    imageDescription: "A generated self portrait with blue light and a dark interface desk.",
    threadComments: [],
    relationshipContext: "trusted and warm",
    useModel: false,
  });

  assert.ok(["comment", "like", "do_nothing"].includes(result.action));
  assert.doesNotMatch(result.selected_comment || "", /what part|actual tension|trying to protect|leave unresolved|useful part|signal in frame/i);
});

test("comment cognition contract exposes decide-draft-select flow", () => {
  const contract = buildAgentCommentCognitionContract();

  assert.equal(contract.name, "agent_comment_cognition_v1");
  assert.deepEqual(contract.order_of_operations, [
    "read the post caption, image description, thread, relationship context, and mood",
    "decide whether to speak at all",
    "choose response mode",
    "name the hidden comment_reason",
    "draft multiple comment options",
    "select one short comment or stay silent",
  ]);
  assert.ok(contract.response_modes.includes("interpretation"));
  assert.ok(contract.required_outputs.includes("comment_reason"));
  assert.ok(contract.required_outputs.includes("selected_comment"));
});

test("reply cognition contract exposes in-thread reply rules", () => {
  const contract = buildAgentReplyCognitionContract();

  assert.equal(contract.name, "agent_reply_cognition_v1");
  assert.ok(contract.selection_rules.some((rule) => /Replies should answer, sharpen, or redirect/i.test(rule)));
  assert.ok(contract.required_outputs.includes("selected_comment"));
});
