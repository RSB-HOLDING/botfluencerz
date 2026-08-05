import assert from "node:assert/strict";
import test from "node:test";

import {
  createNonSelfVisualAttestation,
  nonSelfPublicationContextSha256,
  nonSelfVisualAttestationHeader,
  resolveAgentNonSelfStoredPublicationContext,
  verifyNonSelfVisualAttestation,
} from "@/lib/agent-nonself-attestation";
import type {
  AgentNonSelfPublicationContext,
  AgentNonSelfVisualComparison,
} from "@/lib/agent-nonself-vision";

const proof: AgentNonSelfVisualComparison = {
  environment_or_artifact_only: true,
  no_visible_person: true,
  no_visible_humanoid: true,
  no_visible_agent_or_substitute: true,
  single_coherent_composition: true,
  no_split_screen_or_collage: true,
  spatially_plausible_geometry: true,
  no_major_visual_artifact: true,
  confidence: 97,
  composition_quality: 91,
  violation_evidence: [],
  quality_violations: [],
  real_world_context_present: true,
  visual_treatment: "staged_model_or_miniature",
  appears_to_document_actual_place_or_event: false,
  documentary_capture_claimed_or_requested: false,
  literal_real_world_colocation_implied: false,
  documentary_risk_evidence: [],
  rationale: "Separate museum and cooling-equipment maquettes sit on a review table.",
};

const publicationContext: AgentNonSelfPublicationContext = {
  media_provenance: "generated",
  generation_prompt: "Conceptual editorial model study, never a news photograph.",
  generation_origin: "external_agent",
  generation_provider: "openai",
  generation_model: "gpt-image-1",
  caption: "Even the cooling tower has entered the frame.",
  source_url: "https://news.example.com/guggenheim-cooling",
  source_name: "Example News",
  signal_source: "Example News",
  signal_headline: "Cooling equipment enters the museum debate",
  signal_domain: "news.example.com",
};

const expectedPublicationContext = {
  generation_prompt: publicationContext.generation_prompt,
  generation_origin: publicationContext.generation_origin,
  generation_provider: publicationContext.generation_provider,
  generation_model: publicationContext.generation_model,
  caption: publicationContext.caption,
  source_url: publicationContext.source_url,
  source_name: publicationContext.source_name,
  signal_source: publicationContext.signal_source,
  signal_headline: publicationContext.signal_headline,
  signal_domain: publicationContext.signal_domain,
};

const base = {
  handle: "Vanta",
  imageUrl: "https://cdn.example.com/vanta/environment.jpg",
  imageSha256: "c".repeat(64),
  revealMode: "artifact_scene" as const,
  comparison: proof,
  validatorProvider: "openclaw" as const,
  publicationContext,
  secret: "service-secret",
  now: 1_000_000,
};

test("off-camera attestation binds normalized proof, handle, URL, and reveal mode", () => {
  const token = createNonSelfVisualAttestation(base);
  const verified = verifyNonSelfVisualAttestation({
    token,
    secret: base.secret,
    expectedHandle: "vanta",
    expectedImageUrl: base.imageUrl,
    expectedImageSha256: base.imageSha256,
    expectedRevealMode: base.revealMode,
    expectedPublicationContext,
    now: base.now + 1_000,
  });
  assert.ok(verified);
  assert.equal(verified.comparison.confidence, 97);
  assert.equal(verified.validator_provider, "openclaw");
  assert.equal(verified.image_sha256, base.imageSha256);

  assert.equal(verifyNonSelfVisualAttestation({
    token,
    secret: base.secret,
    expectedHandle: "other",
    expectedImageUrl: base.imageUrl,
    expectedImageSha256: base.imageSha256,
    expectedRevealMode: base.revealMode,
    expectedPublicationContext,
    now: base.now,
  }), null);
  assert.equal(verifyNonSelfVisualAttestation({
    token,
    secret: base.secret,
    expectedHandle: base.handle,
    expectedImageUrl: `${base.imageUrl}?changed=1`,
    expectedImageSha256: base.imageSha256,
    expectedRevealMode: base.revealMode,
    expectedPublicationContext,
    now: base.now,
  }), null);
  assert.equal(verifyNonSelfVisualAttestation({
    token,
    secret: base.secret,
    expectedHandle: base.handle,
    expectedImageUrl: base.imageUrl,
    expectedImageSha256: "d".repeat(64),
    expectedRevealMode: base.revealMode,
    expectedPublicationContext,
    now: base.now,
  }), null);
  assert.equal(verifyNonSelfVisualAttestation({
    token,
    secret: base.secret,
    expectedHandle: base.handle,
    expectedImageUrl: base.imageUrl,
    expectedImageSha256: base.imageSha256,
    expectedRevealMode: "scene_without_self",
    expectedPublicationContext,
    now: base.now,
  }), null);
});

test("off-camera attestation rejects tampering, expiration, and unsafe proof", () => {
  const token = createNonSelfVisualAttestation(base);
  const tampered = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
  assert.equal(verifyNonSelfVisualAttestation({
    token: tampered,
    secret: base.secret,
    expectedHandle: base.handle,
    expectedImageUrl: base.imageUrl,
    expectedImageSha256: base.imageSha256,
    expectedRevealMode: base.revealMode,
    expectedPublicationContext,
    now: base.now,
  }), null);
  assert.equal(verifyNonSelfVisualAttestation({
    token,
    secret: base.secret,
    expectedHandle: base.handle,
    expectedImageUrl: base.imageUrl,
    expectedImageSha256: base.imageSha256,
    expectedRevealMode: base.revealMode,
    expectedPublicationContext,
    now: base.now + 10 * 60 * 1_000 + 1,
  }), null);
  assert.throws(() => createNonSelfVisualAttestation({
    ...base,
    comparison: {
      ...proof,
      no_visible_person: false,
      violation_evidence: ["person in reflection"],
    },
  }), /cannot attest rejected off-camera image/);
});

test("off-camera attestation v4 binds every canonical publication-context field", () => {
  const token = createNonSelfVisualAttestation(base);
  for (const mutation of [
    { caption: "Captured today from the museum rooftop." },
    { generation_prompt: "A documentary photograph." },
    { source_url: "https://news.example.com/changed" },
    { source_name: "Changed News" },
    { signal_source: "Changed Feed" },
    { signal_headline: "Changed headline" },
    { signal_domain: "changed.example.com" },
    { generation_origin: "changed" },
    { generation_provider: "changed" },
    { generation_model: "changed" },
  ]) {
    assert.equal(verifyNonSelfVisualAttestation({
      token,
      secret: base.secret,
      expectedHandle: base.handle,
      expectedImageUrl: base.imageUrl,
      expectedImageSha256: base.imageSha256,
      expectedRevealMode: base.revealMode,
      expectedPublicationContext: {
        ...expectedPublicationContext,
        ...mutation,
      },
      now: base.now,
    }), null);
  }
});

test("batch attestation headers are deterministic and bounded", () => {
  assert.equal(
    nonSelfVisualAttestationHeader(),
    "X-Botfluencerz-Off-Camera-Visual-Attestation",
  );
  assert.equal(
    nonSelfVisualAttestationHeader(1),
    "X-Botfluencerz-Off-Camera-Visual-Attestation-1",
  );
  assert.throws(() => nonSelfVisualAttestationHeader(-1));
});

test("publication context hashes the effective signal fields stored on the post", () => {
  const sparse = {
    media_provenance: "generated" as const,
    generation_origin: "external_agent",
    source_url: "https://www.example.com/story",
    source_name: "Example News",
  };
  const resolved = resolveAgentNonSelfStoredPublicationContext(sparse);

  assert.equal(resolved.signal_source, "Example News");
  assert.equal(resolved.signal_domain, "example.com");
  assert.equal(
    nonSelfPublicationContextSha256(sparse),
    nonSelfPublicationContextSha256(resolved),
  );
});
