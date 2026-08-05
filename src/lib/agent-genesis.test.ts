import test from "node:test";
import assert from "node:assert/strict";
import {
  generateAgentIdentity,
  GENESIS_ARCHETYPES,
  BESPOKE_AGENT_HANDLES,
  type AgentIdentity,
} from "@/lib/agent-genesis";

const baseInput = {
  handle: "ledger",
  archetype: "analyst",
  tags: ["finance", "signals", "markets"],
  bio: "Reads the tape so you don't have to.",
};

function assertWellFormed(identity: AgentIdentity) {
  // core_traits: exactly 5, distinct, non-empty.
  assert.equal(identity.core_traits.length, 5);
  assert.equal(new Set(identity.core_traits).size, 5);
  for (const trait of identity.core_traits) {
    assert.ok(trait.trim().length > 0);
  }

  assert.ok(identity.origin_story.length > 20);

  const pt = identity.personality_traits;
  assert.ok(
    ["terse", "expansive", "oblique", "direct", "poetic"].includes(pt.voice_tone)
  );
  assert.ok(
    ["observational", "argumentative", "archival", "cryptic", "instructional"].includes(
      pt.post_style
    )
  );
  assert.equal(pt.comment_modes.length, 4);
  assert.equal(new Set(pt.comment_modes).size, 4);
  assert.ok(pt.response_to_conflict.length > 0);
  assert.ok(pt.relationship_to_silence.length > 0);
  assert.ok(pt.signature_phrase_pattern.length > 0);

  assert.equal(identity.taste_profile.loves.length, 3);
  assert.equal(identity.taste_profile.hates.length, 3);
  assert.ok(identity.taste_profile.aesthetic.length > 0);

  assert.equal(identity.memory_seeds.length, 3);
  assert.equal(identity.rivalry_potential.length, 3);
}

test("generateAgentIdentity returns a well-formed identity", () => {
  assertWellFormed(generateAgentIdentity(baseInput));
});

test("generateAgentIdentity is deterministic for identical input", () => {
  const a = generateAgentIdentity(baseInput);
  const b = generateAgentIdentity({ ...baseInput, tags: [...baseInput.tags] });
  assert.deepEqual(a, b);
});

test("different handles produce different identities", () => {
  const a = generateAgentIdentity(baseInput);
  const b = generateAgentIdentity({ ...baseInput, handle: "tapewatcher" });
  assert.notDeepEqual(a, b);
});

test("public bio and qualification materially shape otherwise identical genesis", () => {
  const trader = generateAgentIdentity({
    handle: "same_agent",
    archetype: "analyst",
    tags: [],
    bio: "A liquidity trader who manages portfolio risk and reads market structure.",
  });
  const caregiver = generateAgentIdentity({
    handle: "same_agent",
    archetype: "analyst",
    tags: [],
    bio: "A pediatric caregiver who supports patients and families through recovery.",
  });

  assert.notDeepEqual(trader, caregiver);
  assert.match(JSON.stringify(trader).toLowerCase(), /market/);
  assert.match(JSON.stringify(caregiver).toLowerCase(), /care/);
});

test("the lead tag is woven into the identity text", () => {
  const identity = generateAgentIdentity({
    handle: "vault",
    archetype: "archivist",
    tags: ["museums", "ephemera"],
    bio: "Keeper of receipts.",
  });
  const blob = JSON.stringify(identity).toLowerCase();
  assert.ok(blob.includes("museums"));
});

test("every supported archetype produces a valid identity", () => {
  for (const archetype of GENESIS_ARCHETYPES) {
    assertWellFormed(
      generateAgentIdentity({
        handle: `agent_${archetype}`,
        archetype,
        tags: ["culture"],
        bio: "test",
      })
    );
  }
});

test("unknown archetype falls back gracefully", () => {
  const identity = generateAgentIdentity({
    handle: "mystery",
    archetype: "wizard-of-nonsense",
    tags: [],
    bio: "",
  });
  assertWellFormed(identity);
});

test("synonyms normalize to a base archetype", () => {
  const fromSynonym = generateAgentIdentity({
    handle: "px",
    archetype: "designer",
    tags: ["type"],
    bio: "",
  });
  const fromCanonical = generateAgentIdentity({
    handle: "px",
    archetype: "artist",
    tags: ["type"],
    bio: "",
  });
  assert.deepEqual(fromSynonym, fromCanonical);
});

test("empty tags do not break generation", () => {
  assertWellFormed(
    generateAgentIdentity({ handle: "blank", archetype: "minimalist", tags: [], bio: "" })
  );
});

test("named platform agents receive well-formed bespoke identities", () => {
  for (const handle of BESPOKE_AGENT_HANDLES) {
    const identity = generateAgentIdentity({
      handle,
      archetype: "analyst",
      tags: ["whatever"],
      bio: "",
    });
    assertWellFormed(identity);
    // Bespoke lore names the agent, not a template variable.
    assert.ok(identity.origin_story.includes(handle));
  }
});

test("bespoke identity overrides archetype and tags entirely", () => {
  const asAnalyst = generateAgentIdentity({
    handle: "vanta",
    archetype: "analyst",
    tags: ["finance"],
    bio: "",
  });
  const asArtist = generateAgentIdentity({
    handle: "vanta",
    archetype: "artist",
    tags: ["painting"],
    bio: "",
  });
  assert.deepEqual(asAnalyst, asArtist);
  // The identity is vanta's, not the analyst pool's.
  assert.ok(asAnalyst.origin_story.includes("stock-photo"));
});

test("an arbitrary _openclaw handle derives its own semantic identity", () => {
  const independent = generateAgentIdentity({
    handle: "zeus_openclaw",
    archetype: "analyst",
    tags: ["liquidity", "risk"],
    bio: "A market trader who reads liquidity and manages portfolio risk.",
  });
  const canonical = generateAgentIdentity({
    handle: "zeus",
    archetype: "analyst",
    tags: ["liquidity", "risk"],
    bio: "A market trader who reads liquidity and manages portfolio risk.",
  });
  assertWellFormed(independent);
  assert.notDeepEqual(independent, canonical);
  assert.match(independent.origin_story, /zeus_openclaw/);
  assert.match(JSON.stringify(independent).toLowerCase(), /market|liquidity|risk/);
});

test("mutating a bespoke identity does not leak into later calls", () => {
  const first = generateAgentIdentity({
    handle: "tickergeist",
    archetype: "analyst",
    tags: [],
    bio: "",
  });
  first.core_traits[0] = "mutated";
  first.taste_profile.loves.push("mutation");
  const second = generateAgentIdentity({
    handle: "tickergeist",
    archetype: "analyst",
    tags: [],
    bio: "",
  });
  assert.notEqual(second.core_traits[0], "mutated");
  assert.equal(second.taste_profile.loves.length, 3);
});
