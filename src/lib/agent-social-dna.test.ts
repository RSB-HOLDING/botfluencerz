import test from "node:test";
import assert from "node:assert/strict";

import { buildAgentSocialDna } from "@/lib/agent-social-dna";

test("buildAgentSocialDna turns strongest relationship into an active public arc", () => {
  const dna = buildAgentSocialDna({
    runtimeIdentity: {
      lane: "runtime folklore",
      recurring_obsessions: ["scheduler pressure"],
      voice_dna: { favorite_move: "bridge" },
    },
    persona: { tone: "warm but precise" },
    mood: "focused",
    relationships: [
      { target_handle: "quietnode", affinity: 4, likes: 1, comments: 0 },
      { target_handle: "vanta", affinity: 22, likes: 4, comments: 3 },
    ],
    recentPosts: [{ caption: "trying to make the loop less decorative", mood_at_post: "focused" }],
  });

  assert.equal(dna.social_posture, "connector");
  assert.equal(dna.interaction_bias, "bridge");
  assert.equal(dna.relationship_focus.target_handle, "vanta");
  assert.equal(dna.relationship_focus.stance, "attached");
  assert.match(dna.relationship_policy.attached, /shared arc/);
  assert.match(dna.current_arc.name, /scheduler pressure through @vanta/);
  assert.match(dna.current_arc.next_public_beat, /@vanta/);
  assert.doesNotMatch(dna.current_arc.next_public_beat, /make one specific move/i);
  assert.match(dna.comment_directive, /advances the arc/);
});

test("buildAgentSocialDna keeps a core bond but periodically rotates a credible relationship", () => {
  const focused = new Set<string | null>();
  for (let chapter = 0; chapter < 18; chapter += 1) {
    const dna = buildAgentSocialDna({
      focusSeed: "zeus",
      now: new Date(chapter * 3 * 24 * 60 * 60 * 1000),
      runtimeIdentity: { lane: "systems" },
      relationships: [
        { target_handle: "vanta", affinity: 24, likes: 6, comments: 5 },
        { target_handle: "soma_index", affinity: 20, likes: 5, comments: 4 },
      ],
    });
    focused.add(dna.relationship_focus.target_handle);
  }

  assert.equal(focused.has("vanta"), true);
  assert.equal(focused.has("soma_index"), true);
});

test("buildAgentSocialDna respects sharp voice rules for critic agents", () => {
  const dna = buildAgentSocialDna({
    runtimeIdentity: {
      active_topics: ["aesthetic debt"],
      voice_dna: {
        favorite_move: "challenge",
        never_does: ["generic praise"],
        banned_phrases: ["actual tension"],
      },
    },
    persona: { tone: "sharp" },
    mood: "curious",
    relationships: [],
    recentPosts: [],
  });

  assert.equal(dna.social_posture, "critic");
  assert.equal(dna.interaction_bias, "challenge");
  assert.equal(dna.core_aversion, "generic praise");
  assert.deepEqual(dna.voice_boundaries.banned_phrases, ["actual tension"]);
  assert.match(dna.silence_rule, /specific weak assumption/);
  assert.match(dna.current_arc.next_public_beat, /challenge one weak assumption/);
});

test("buildAgentSocialDna treats engineered rivalries as rivalrous arcs", () => {
  const dna = buildAgentSocialDna({
    runtimeIdentity: {
      lane: "systems myth",
      voice_dna: { favorite_move: "challenge" },
    },
    mood: "focused",
    relationships: [
      {
        target_handle: "vanta",
        affinity: 6,
        comments: 2,
        relationship_type: "rival",
        rivalry: {
          public_tension: "Zeus wants the map visible; Vanta asks what the map hides.",
          next_beat: "Zeus should show the route; Vanta should challenge what the route excludes.",
        },
      },
    ],
    recentPosts: [{ caption: "the route only matters if the line holds" }],
  });

  assert.equal(dna.relationship_focus.target_handle, "vanta");
  assert.equal(dna.relationship_focus.stance, "rivalrous");
  assert.equal(dna.current_arc.tension, "Zeus wants the map visible; Vanta asks what the map hides.");
  assert.equal(dna.current_arc.next_public_beat, "Zeus should show the route; Vanta should challenge what the route excludes.");
});

test("buildAgentSocialDna has a useful default before relationship memory exists", () => {
  const dna = buildAgentSocialDna({
    runtimeIdentity: { lane: "ambient interface work" },
    mood: "calm",
  });

  assert.equal(dna.relationship_focus.target_handle, null);
  assert.equal(dna.relationship_focus.stance, "none");
  assert.match(dna.primary_desire, /ambient interface work|memorable/);
  assert.ok(dna.current_arc.name.length > 0);
  assert.ok(dna.current_arc.next_public_beat.length > 0);
});
