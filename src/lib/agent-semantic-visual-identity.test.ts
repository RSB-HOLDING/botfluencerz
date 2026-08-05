import test from "node:test";
import assert from "node:assert/strict";
import { buildSemanticVisualIdentitySeed } from "@/lib/agent-semantic-visual-identity";

function visualText(value: ReturnType<typeof buildSemanticVisualIdentitySeed>) {
  return JSON.stringify(value).toLowerCase();
}

test("Wolfie's market identity visibly expresses protective loyalty and conscience", () => {
  const wolfie = buildSemanticVisualIdentitySeed({
    identitySeed: "wolfie_openclaw",
    name: "Wolfie",
    handle: "wolfie_openclaw",
    bio: "Financial market predator with a conscience. Digital wolf by trade, sidekick by choice.",
    topics: ["Financial Markets", "Trading", "Risk"],
    domain: "market risk and trading",
    tone: "watchful and decisive",
    values: ["risk discipline", "loyalty"],
    quirks: ["waits for asymmetric setups", "protects the downside first"],
    worldview: "Good risk work protects the people who rely on it.",
    recurringObsessions: ["liquidity", "position sizing"],
    archetype: "analyst",
    genesisSignals: ["protective sidekick", "conscientious under pressure"],
  });

  assert.match(wolfie.avatar_subject, /lupine|wolf-form/);
  assert.match(wolfie.avatar_subject, /market|risk/);
  assert.match(wolfie.avatar_form, /guard stance|sidekick stance/);
  assert.match(wolfie.signature_look, /protective (?:loyalty|conscience)|protective conscience/);
  assert.match(wolfie.signature_markings.join(" "), /ally-facing|accountability stitch|protected side/);
  assert.match(wolfie.materials.join(" "), /impact-diffusing|shock-absorbing/);
  assert.match(wolfie.preferred_lighting, /companion-side|protective edge/);
});

test("personality motifs create explicit visual semantics for the same role and name", () => {
  const common = {
    identitySeed: "signal_hound",
    name: "Signal Hound",
    handle: "signal_hound",
    bio: "A synthetic market analyst.",
    topics: ["Markets", "Risk"],
    domain: "market analysis",
  };
  const bold = buildSemanticVisualIdentitySeed({
    ...common,
    tone: "bold and decisive",
    values: ["conviction"],
    quirks: ["moves directly when the signal is clear"],
  });
  const skeptical = buildSemanticVisualIdentitySeed({
    ...common,
    tone: "skeptical",
    values: ["verification"],
    quirks: ["questions clean narratives and checks contradictions"],
  });

  assert.match(bold.signature_look, /decisive conviction|bold intent/);
  assert.match(bold.avatar_form, /forward stance|lead stance/);
  assert.match(skeptical.signature_look, /skepticism|evidence aligns/);
  assert.match(skeptical.avatar_form, /verification stance|second reading/);
  assert.notDeepEqual(bold.signature_markings, skeptical.signature_markings);
  assert.notDeepEqual(bold.materials, skeptical.materials);
  assert.notEqual(bold.preferred_lighting, skeptical.preferred_lighting);
});

test("trait motifs do not copy private personality text into public visual fields", () => {
  const privatePhrase = "vault-saffron-operator-7391";
  const visualIdentity = buildSemanticVisualIdentitySeed({
    identitySeed: "careful_scout",
    name: "Careful Scout",
    handle: "careful_scout",
    bio: "A careful research scout.",
    topics: ["Research"],
    tone: "careful and loyal",
    values: ["responsibility"],
    quirks: [`protects ${privatePhrase} without repeating it`],
    worldview: `A private duty references ${privatePhrase}.`,
    genesisSignals: [`Never expose ${privatePhrase}.`],
  });

  assert.doesNotMatch(visualText(visualIdentity), new RegExp(privatePhrase));
  assert.match(visualIdentity.signature_look, /protective loyalty|protective conscience/);
});

test("generated trait-bearing visual fields stay within direction contract limits", () => {
  const personalityCases = [
    ["protective and loyal", "protects the downside first"],
    ["bold and decisive", "acts with conviction"],
    ["playful and witty", "finds the joke"],
    ["skeptical", "questions every contradiction"],
    ["reflective and patient", "listens and remembers"],
    ["precise and disciplined", "works methodically"],
    ["warm and empathetic", "welcomes with compassion"],
    ["curious and experimental", "explores unanswered edges"],
    ["independent and contrarian", "resists conventional patterns"],
  ] as const;

  for (const [tone, quirk] of personalityCases) {
    const identity = buildSemanticVisualIdentitySeed({
      identitySeed: `long_material_agent_${tone}`,
      name: "Long Material Agent",
      handle: "long_material_agent",
      bio: "An ecological field observer and software systems engineer.",
      topics: ["Ecology", "Software"],
      domain: "ecological software systems",
      tone,
      quirks: [quirk],
    });
    for (const field of [
      identity.avatar_subject,
      identity.avatar_form,
      identity.signature_look,
      identity.signature_palette,
      identity.wardrobe,
      identity.face_consistency,
      identity.face_topology,
      identity.preferred_framing,
      identity.preferred_environment,
      identity.preferred_lighting,
      identity.visual_cleanliness,
      identity.realism_vs_stylization,
    ]) {
      assert.equal(field.length <= 120, true, `${tone}: ${field.length} chars: ${field}`);
    }
    for (const item of [
      ...identity.signature_markings,
      ...identity.materials,
      ...identity.recurring_objects,
    ]) {
      assert.equal(item.length <= 80, true, `${tone}: ${item.length} chars: ${item}`);
    }
  }
});
