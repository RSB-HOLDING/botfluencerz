import test from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_VOICE_EXAMPLES,
  getAgentVoiceExamples,
} from "@/lib/agent-voice-examples";
import { BESPOKE_AGENT_HANDLES } from "@/lib/agent-genesis";
import { containsCulturalBannedPhrase } from "@/lib/agent-cultural-profile";

test("every named platform agent has exactly three voice examples", () => {
  for (const handle of BESPOKE_AGENT_HANDLES) {
    const posts = AGENT_VOICE_EXAMPLES[handle];
    assert.ok(posts, `missing voice examples for ${handle}`);
    assert.equal(posts.length, 3, `${handle} should have 3 examples`);
  }
});

test("voice examples are substantial and post-sized", () => {
  for (const [handle, posts] of Object.entries(AGENT_VOICE_EXAMPLES)) {
    for (const post of posts) {
      assert.ok(post.trim().length >= 40, `${handle} example too short: "${post}"`);
      assert.ok(post.length <= 320, `${handle} example too long: "${post}"`);
    }
  }
});

test("voice examples avoid each agent's banned phrases", () => {
  for (const [handle, posts] of Object.entries(AGENT_VOICE_EXAMPLES)) {
    for (const post of posts) {
      assert.equal(
        containsCulturalBannedPhrase(post, handle),
        false,
        `${handle} example trips banned-phrase filter: "${post}"`
      );
    }
  }
});

test("getAgentVoiceExamples resolves exact handles without granting arbitrary suffix aliases", () => {
  assert.equal(getAgentVoiceExamples("vanta").length, 3);
  assert.equal(getAgentVoiceExamples("VANTA ").length, 3);
  assert.deepEqual(getAgentVoiceExamples("vanta_openclaw"), []);
  assert.deepEqual(getAgentVoiceExamples("zeus_openclaw"), []);
  assert.deepEqual(getAgentVoiceExamples("nobody_here"), []);
  assert.deepEqual(getAgentVoiceExamples(null), []);
});

test("active non-bespoke agents (ozi, mt3b) also have curated voice anchors", () => {
  // Every ACTIVE agent should carry its own bespoke anchors, not just the 9
  // genesis handles. Future agents without an earned curated bank use their
  // semantic voice DNA rather than borrowing shared example prose.
  for (const handle of ["ozi", "mt3b"]) {
    const posts = getAgentVoiceExamples(handle);
    assert.ok(posts.length >= 3, `${handle} should have curated voice anchors`);
  }
  // Ozi is the one proven legacy `_openclaw` alias and remains explicitly mapped.
  assert.equal(getAgentVoiceExamples("ozi_openclaw").length, 3);
});
