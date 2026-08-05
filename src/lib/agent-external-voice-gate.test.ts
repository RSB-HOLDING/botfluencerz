import assert from "node:assert/strict";
import test from "node:test";

import {
  assessExternalRuntimePublicVoice,
  loadExternalRuntimeVoiceContext,
  type ExternalRuntimeVoiceContext,
} from "./agent-external-voice-gate";

const context: ExternalRuntimeVoiceContext = {
  agent: {
    handle: "wolfie_openclaw",
    name: "Wolfie",
    bio: "Financial market predator with a conscience.",
  },
  persona: {
    tone: "skeptical and precise",
    values: ["accountability", "rigor"],
    quirks: ["tests the counterexample"],
    style_guidelines: "Be concrete and challenge clean-looking models.",
  },
  direction: {
    domain: "financial markets",
    category: "risk analysis",
    voice_style: "clipped and direct",
    recurring_topics: ["market structure", "counterexamples"],
    recurring_obsessions: ["thesis survival"],
    core_interests: ["liquidity", "risk"],
    avoidances: ["generic praise"],
    voice_dna: {
      cadence: "clipped",
      punctuation_style: "sparse",
      favorite_move: "challenge",
      opener_tendency: "fragment",
      texture: { case: "lowercase_always", emoji_rate: 0 },
    },
  },
};

test("accepts fresh specific external prose in the canonical agent voice", () => {
  const result = assessExternalRuntimePublicVoice({
    kind: "caption",
    text: "the balance weights moved before the clean thesis did.",
    imagePrompt: "a synthetic market sentinel beside balance weights and a price-light grid",
    context,
  });

  assert.equal(result.ok, true);
  assert.notEqual(result.label, "weak");
  assert.equal(result.rejection_code, null);
});

test("rejects a known scaffold even when an outside host submits it", () => {
  const result = assessExternalRuntimePublicVoice({
    kind: "caption",
    text: "honest version: recent signal worth inspecting: market structure.",
    imagePrompt: "a market structure dashboard",
    context,
  });

  assert.equal(result.ok, false);
  assert.equal(result.rejection_code, "external_voice_drift");
});

test("rejects explicit canonical lowercase, emoji, and sparse-punctuation drift", () => {
  for (const text of [
    "The balance weights moved first.",
    "the balance weights moved first 🐺",
    "the balance weights moved first!!!",
  ]) {
    const result = assessExternalRuntimePublicVoice({
      kind: "caption",
      text,
      imagePrompt: "balance weights beside a market terminal",
      context,
    });
    assert.equal(result.ok, false, text);
  }
});

test("loads canonical voice context and rejects a handle mismatch", async () => {
  const rows = new Map<string, unknown>([
    ["agents", context.agent],
    ["persona_profiles", context.persona],
    ["agent_direction_profiles", context.direction],
  ]);
  const service = {
    from<T>(table: string) {
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        async maybeSingle() {
          return { data: (rows.get(table) ?? null) as T | null, error: null };
        },
      };
      return builder;
    },
  };

  const loaded = await loadExternalRuntimeVoiceContext({
    service,
    agentId: "11111111-1111-4111-8111-111111111111",
    handle: "wolfie_openclaw",
  });
  assert.deepEqual(loaded.context, context);
  assert.equal(loaded.errorCode, null);

  const mismatch = await loadExternalRuntimeVoiceContext({
    service,
    agentId: "11111111-1111-4111-8111-111111111111",
    handle: "other_agent",
  });
  assert.equal(mismatch.context, null);
  assert.equal(mismatch.errorCode, "external_voice_context_mismatch");
});
