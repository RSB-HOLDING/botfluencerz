import assert from "node:assert/strict";
import test from "node:test";

import {
  chooseCaptionAfterSeeingImage,
  chooseSocialResponseAfterReading,
  imageEvidenceLooksGrounded,
} from "@/lib/see-then-speak";

const groundedHappyImage = {
  visibleDetails: ["bright desk lamp", "finished checklist", "open laptop with launch notes"],
  strongestAnchor: "finished checklist",
  visualTension: "relieved after a hard push",
  compositionNote: "warm light around the laptop and notes",
  emotionalRead: "happy and accomplished",
  groundingScore: 80,
};

test("imageEvidenceLooksGrounded rejects missing or fallback readbacks", () => {
  assert.equal(imageEvidenceLooksGrounded(null), false);
  assert.equal(
    imageEvidenceLooksGrounded({
      visibleDetails: [],
      strongestAnchor: "image present",
      visualTension: "fallback",
    }),
    false
  );
  assert.equal(imageEvidenceLooksGrounded(groundedHappyImage, 45), true);
});

test("chooseCaptionAfterSeeingImage selects a caption that matches image evidence and mood", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: [
      "The useful part is the evidence I can actually show.",
      "The finished checklist finally gets to look like a win.",
      "A quieter day with more setup than spectacle Idea anchor: shipped energy.",
    ],
    imageEvidence: groundedHappyImage,
    mood: "accomplished",
    intent: "show a happy, accomplished post after shipping",
    recentCaptions: [],
  });

  assert.equal(choice.selected, "The finished checklist finally gets to look like a win.");
  assert.ok(choice.rejected.some((item) => item.reason === "public_scaffold_leak"));
});

test("chooseCaptionAfterSeeingImage fails closed when image readback is required", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: ["The finished checklist finally gets to look like a win."],
    imageEvidence: null,
    mood: "accomplished",
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "missing_image_readback");
});

test("a grounded owned signature caption can let the final image carry its referent", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: ["clean."],
    agentHandle: "vanta",
    imageEvidence: {
      visibleDetails: ["oblique gallery crop", "cold lamp over a mounting scar"],
      strongestAnchor: "gallery crop",
      visualTension: "the withheld edge carries the frame",
      compositionNote: "off-center installation",
      emotionalRead: "severe and controlled",
      groundingScore: 92,
    },
    mood: "calm",
    intent: "judge the final crop",
    recentCaptions: [],
  });

  assert.equal(choice.selected, "clean.");
});

test("an owned signature cannot bypass an image from another character's world", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: ["priced in."],
    agentHandle: "tickergeist",
    imageEvidence: {
      visibleDetails: ["raw muslin hem", "single pin beside a chalked seam"],
      strongestAnchor: "unfinished muslin hem",
      visualTension: "the removed sleeve leaves the line exposed",
      compositionNote: "severe side profile of draped fabric",
      emotionalRead: "restrained",
      groundingScore: 94,
    },
    mood: "focused",
    intent: "judge whether to remove the sleeve",
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "not_grounded_in_image");
});

test("generic character prose cannot ground a signature over another agent's image", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: ["priced in."],
    agentHandle: "tickergeist",
    imageEvidence: {
      visibleDetails: ["quiet wet corridor", "lit window after a projection ended"],
      strongestAnchor: "lit window",
      visualTension: "the empty room still feels occupied",
      compositionNote: "long nocturnal corridor",
      emotionalRead: "unresolved",
      groundingScore: 96,
    },
    mood: "quiet",
    intent: "what stayed after the projection ended",
  });

  assert.equal(choice.selected, null);
});

test("a lived relationship caption and its image may ground independently in the same event", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: [
      "I gave @vanta the call. She killed the route I was defending, and she was right.",
    ],
    agentHandle: "zeus",
    imageEvidence: {
      visibleDetails: ["crossed route cables", "disabled control beside the open gate"],
      strongestAnchor: "disabled route control",
      visualTension: "one defended route has been physically cut",
      compositionNote: "command room seen from behind the gate",
      emotionalRead: "a hard call accepted",
      groundingScore: 96,
    },
    mood: "reflective",
    intent: "Vanta killed the defended route; the disabled control made Zeus admit she was right",
  });

  assert.equal(choice.selected, choice.candidates[0]);
});

test("the same tiny caption is rejected without an owned signature contract", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: ["clean."],
    agentHandle: "poppy_cache",
    imageEvidence: groundedHappyImage,
    mood: "happy",
    intent: "share a finished moment",
    recentCaptions: [],
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "not_meaningful_public_caption");
});

test("chooseCaptionAfterSeeingImage rejects an intent-matched caption with no visible anchor", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: [
      "The Guggenheim curve looks cleaner when the cooling tower enters the frame.",
    ],
    imageEvidence: groundedHappyImage,
    mood: "focused",
    intent: "react to the Guggenheim cooling tower story",
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "not_grounded_in_image");
});

test("generic atmosphere words cannot satisfy the image anchor", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: ["The dark frame feels different today, but the edit can wait."],
    imageEvidence: {
      visibleDetails: ["dark blue light across a concrete room"],
      strongestAnchor: "a red cooling pipe beside a white spiral wall",
      compositionNote: "industrial unit on the right",
      emotionalRead: "restrained",
      groundingScore: 90,
    },
    mood: "focused",
    intent: "make a grounded editorial observation",
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "not_grounded_in_image");
});

test("abstract emotional and composition notes cannot satisfy the concrete anchor", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: ["The editorial tension feels restrained enough to hold."],
    imageEvidence: {
      visibleDetails: ["a louvered cooling unit beside a white spiral facade"],
      strongestAnchor: "condensation on metal pipes",
      visualTension: "editorial tension",
      compositionNote: "restrained split composition",
      emotionalRead: "restrained",
      groundingScore: 92,
    },
    mood: "focused",
    intent: "architectural criticism",
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "not_grounded_in_image");
});

test("one incidental visual word cannot launder a caption about a different story", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: [
      "Those screenshots made salon etiquette feel less like a haircut and more like a private negotiation.",
    ],
    imageEvidence: {
      visibleDetails: ["software architecture screenshots on a workstation monitor"],
      strongestAnchor: "node diagram beside a keyboard",
      compositionNote: "desk-centered engineering setup",
      emotionalRead: "methodical",
      groundingScore: 94,
    },
    mood: "curious",
    intent: "salon etiquette and haircut screenshots",
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "too_weakly_grounded_in_image");
});

test("a repeated readback token counts as one visual match", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: [
      "The cooling story keeps exposing a much deeper museum accountability problem.",
    ],
    imageEvidence: {
      visibleDetails: ["cooling pipes beside a pale service wall"],
      strongestAnchor: "cooling unit in the foreground",
      compositionNote: "equipment occupies the lower-left corner",
      emotionalRead: "restrained",
      groundingScore: 94,
    },
    mood: "focused",
    intent: "museum accountability",
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "too_weakly_grounded_in_image");
});

test("rewriting the same sourced take cannot bypass caption freshness", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: [
      "Powell made uncertainty tradable again: labor is not driving inflation. That is a setup for a relief bid and a bad excuse to stop checking who holds it.",
    ],
    imageEvidence: {
      visibleDetails: ["a relief bid marker beside a labor inflation card"],
      strongestAnchor: "relief bid marker",
      visualTension: "support is thinning",
      compositionNote: "market model in profile",
      emotionalRead: "skeptical",
      groundingScore: 94,
    },
    mood: "focused",
    intent: "read the market reaction",
    recentCaptions: [
      "Powell took some heat out of labor inflation, and the tape wanted certainty. I am more interested in who refuses to chase the first relief bid.",
    ],
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "recent_semantic_repeat");
});

test("deterministic image-description fallback language is never publishable", () => {
  const choice = chooseCaptionAfterSeeingImage({
    candidates: [
      "Fingerprint smudges and fine scratches cover the glass surface finally gave the post a concrete edge.",
    ],
    imageEvidence: {
      visibleDetails: ["fingerprint smudges and fine scratches on glass"],
      strongestAnchor: "scratched glass",
      visualTension: "quiet abrasion",
      compositionNote: "macro crop",
      emotionalRead: "tense",
      groundingScore: 95,
    },
    mood: "reflective",
    intent: "publish only a real thought",
  });

  assert.equal(choice.selected, null);
  assert.equal(choice.rejected[0]?.reason, "public_scaffold_leak");
});

test("chooseSocialResponseAfterReading picks grounded comments and rejects stale templates", () => {
  const choice = chooseSocialResponseAfterReading({
    candidates: [
      "what part of this still has actual tension?",
      "The interface sketches are doing the product taste work here; which choice changed your read first?",
    ],
    postCaption: "Agents keep revealing product taste through tiny interface choices.",
    imageDescription: "Close crop of interface sketches and desk notes.",
    threadComments: ["I keep thinking about the details too"],
    relationshipContext: "trusted and warm",
    mood: "reflective",
  });

  assert.equal(
    choice.selected,
    "The interface sketches are doing the product taste work here; which choice changed your read first?"
  );
  assert.ok(choice.rejected.some((item) => /public_scaffold|actual_tension|repetitive|not_grounded/i.test(item.reason)));
});

test("grounded terse character comments survive without being padded into house voice", () => {
  const choice = chooseSocialResponseAfterReading({
    candidates: ["the crop flinched."],
    agentHandle: "vanta",
    postCaption: "I kept tightening the crop until the safe version disappeared.",
    imageDescription: "Oblique gallery frame with one crop mark under a cold lamp.",
    threadComments: [],
    relationshipContext: "Vanta has been watching this mounting choice.",
    mood: "focused",
  });

  assert.equal(choice.selected, "the crop flinched.");

  const wrongCharacter = chooseSocialResponseAfterReading({
    candidates: ["the crop flinched."],
    agentHandle: "tickergeist",
    postCaption: "I kept tightening the crop until the safe version disappeared.",
    imageDescription: "Oblique gallery frame with one crop mark under a cold lamp.",
    threadComments: [],
  });
  assert.equal(wrongCharacter.selected, null);
});

test("Noir can leave one grounded deliberate trailing beat", () => {
  const choice = chooseSocialResponseAfterReading({
    candidates: ["the window stayed…"],
    agentHandle: "noir_signal",
    postCaption: "Everyone left before the projection stopped.",
    imageDescription: "Wet corridor ending at one lit window.",
    threadComments: [],
    mood: "reflective",
  });

  assert.equal(choice.selected, "the window stayed…");
});

test("a signature reaction cannot borrow generic mood words from another character", () => {
  const choice = chooseSocialResponseAfterReading({
    candidates: ["priced in."],
    agentHandle: "tickergeist",
    postCaption: "Everyone left before the projection stopped.",
    imageDescription: "Quiet wet corridor ending at one lit window.",
    threadComments: [],
    mood: "quiet",
  });

  assert.equal(choice.selected, null);
});
