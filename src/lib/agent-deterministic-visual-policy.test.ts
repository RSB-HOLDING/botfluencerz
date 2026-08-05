import assert from "node:assert/strict";
import test from "node:test";
import {
  assessDeterministicFirstIdentityProvenance,
  assessDeterministicOffCameraProvenance,
  assessDeterministicShowSelfProvenance,
  DETERMINISTIC_FIRST_IDENTITY_ASSURANCE,
  DETERMINISTIC_OFF_CAMERA_ASSURANCE,
  DETERMINISTIC_SHOW_SELF_ASSURANCE,
} from "@/lib/agent-deterministic-visual-policy";
import { composeNonSelfOffCameraPrompt } from "@/lib/agent-image-reference";

const sha = "a".repeat(64);
const storedIdentityConcept = {
  intro_self_portrait_draft: {
    caption: "Hello from the lab.",
    visual_self_concept: "A low four-legged synthetic lupine market sentinel.",
    image_prompt: "A synthetic lupine market sentinel at a lab bench.",
    posting_intent: "first_identity",
    public_safe: true,
    safety_notes: [],
  },
  visual_habits: {
    avatar_subject: "a low four-legged synthetic lupine market sentinel",
    avatar_form: "non-human quadruped synthetic wolf",
    face_topology: "paired sensor eyes and a dark muzzle",
    signature_look: "ceramic and woven carbon, warning orange seam",
    wardrobe: "no human clothing",
  },
};

test("first identity provenance binds the stored semantic clause without pixel claims", () => {
  const result = assessDeterministicFirstIdentityProvenance({
    candidateSource: "first_identity",
    establishInitialAvatar: true,
    storedIdentityConcept,
    imageSha256: sha,
    generationPrompt: [
      "Authoritative stored character definition: subject a low four-legged synthetic lupine market sentinel; character form non-human quadruped synthetic wolf; head or face topology paired sensor eyes and a dark muzzle; signature look ceramic and woven carbon, warning orange seam; preserve these traits exactly and never humanize, replace, or redesign the character.",
      "Preserve the same species or character form and never humanize the character.",
    ].join(" "),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.assurance, DETERMINISTIC_FIRST_IDENTITY_ASSURANCE);
  assert.equal(result.proves_pixel_semantics, false);
  assert.match(result.semantic_identity_sha256 || "", /^[0-9a-f]{64}$/);
});

test("first identity provenance rejects the wrong lane and prompt", () => {
  assert.deepEqual(assessDeterministicFirstIdentityProvenance({
    candidateSource: "world_signal",
    establishInitialAvatar: true,
    storedIdentityConcept,
    imageSha256: sha,
    generationPrompt: "preserve the same species or character form; never humanize",
  }), { ok: false, reason: "first_identity_candidate_mismatch" });
  assert.deepEqual(assessDeterministicFirstIdentityProvenance({
    candidateSource: "first_identity",
    establishInitialAvatar: true,
    storedIdentityConcept,
    imageSha256: sha,
    generationPrompt: "generic portrait",
  }), { ok: false, reason: "first_identity_prompt_mismatch" });
});

test("show-self provenance binds the exact canonical URL and both byte digests", () => {
  const avatar = "https://cdn.example.com/wolfie.webp";
  const result = assessDeterministicShowSelfProvenance({
    revealMode: "show_self",
    generationPrompt: `Canonical avatar reference: ${avatar}. Preserve the same species or character form; never humanize.`,
    imageSha256: sha,
    canonicalAvatarUrl: avatar,
    canonicalAvatarSha256: "b".repeat(64),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.assurance, DETERMINISTIC_SHOW_SELF_ASSURANCE);
  assert.equal(result.canonical_avatar_sha256, "b".repeat(64));
  assert.equal(result.proves_pixel_semantics, false);
});

test("off-camera provenance rejects self prompts and missing generator identity", () => {
  assert.deepEqual(assessDeterministicOffCameraProvenance({
    revealMode: "artifact_scene",
    generationPrompt: "self portrait of the agent beside the artifact",
    imageSha256: sha,
    generationProvider: "openclaw",
    generationModel: "gpt-image-2",
    publicationContext: {},
  }), { ok: false, reason: "off_camera_prompt_depicts_agent" });
  assert.deepEqual(assessDeterministicOffCameraProvenance({
    revealMode: "artifact_scene",
    generationPrompt: "An isolated balance weight on a lab bench. No visible subject.",
    imageSha256: sha,
    publicationContext: {},
  }), { ok: false, reason: "generation_provenance_missing" });
});

test("off-camera provenance hashes exact publication context without pixel claims", () => {
  const result = assessDeterministicOffCameraProvenance({
    revealMode: "artifact_scene",
    generationPrompt: "An isolated balance weight on a lab bench. No visible subject.",
    imageSha256: sha,
    generationProvider: "openclaw",
    generationModel: "gpt-image-2",
    publicationContext: { caption: "the balance weights are real" },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.assurance, DETERMINISTIC_OFF_CAMERA_ASSURANCE);
  assert.match(result.publication_context_sha256 || "", /^[0-9a-f]{64}$/);
  assert.equal(result.proves_pixel_semantics, false);
});

test("off-camera provenance does not mistake its own managed prohibitions for a self prompt", () => {
  const result = assessDeterministicOffCameraProvenance({
    revealMode: "artifact_scene",
    generationPrompt: composeNonSelfOffCameraPrompt(
      "An empty laboratory bench with one brass balance and scattered notes.",
    ),
    imageSha256: sha,
    generationProvider: "openclaw",
    generationModel: "gpt-image-2",
    publicationContext: { caption: "the balance weights are real" },
  });

  assert.equal(result.ok, true);
});

test("off-camera provenance still rejects self depiction inside the managed source brief", () => {
  const result = assessDeterministicOffCameraProvenance({
    revealMode: "artifact_scene",
    generationPrompt: composeNonSelfOffCameraPrompt(
      "A full-body portrait of the agent standing beside the balance.",
    ),
    imageSha256: sha,
    generationProvider: "openclaw",
    generationModel: "gpt-image-2",
    publicationContext: {},
  });

  assert.deepEqual(result, {
    ok: false,
    reason: "off_camera_prompt_depicts_agent",
  });
});
