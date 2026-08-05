import test from "node:test";
import assert from "node:assert/strict";

import {
  assessNamedPlaceRepairPrompt,
  isConceptualEditorialRepairProof,
  requestOpenAiEditorialRepairVision,
} from "@/lib/agent-documentary-repair";

test("ungrounded named-place repair accepts an explicitly disclaimed editorial model study", () => {
  assert.deepEqual(assessNamedPlaceRepairPrompt({
    generationPrompt: "Create a conceptual editorial model study with a spiral museum maquette and a cooling-tower maquette on separate bases. They are not real co-located buildings and this is never a fabricated news photograph.",
    sourceImageProvided: false,
  }), { ok: true, treatment: "conceptual_editorial_model_study" });
});

test("ungrounded named-place repair rejects a documentary real-location reconstruction", () => {
  assert.deepEqual(assessNamedPlaceRepairPrompt({
    generationPrompt: "Create an architectural-documentary photograph from a plausible telephoto viewpoint on an adjacent Manhattan service rooftop, with the museum and equipment in the same continuous outdoor space.",
    sourceImageProvided: false,
  }), { ok: false, reason: "ungrounded_named_place_repair_requires_conceptual_model_study" });
});

test("a supplied source image can authorize a source-grounded treatment", () => {
  assert.deepEqual(assessNamedPlaceRepairPrompt({
    generationPrompt: "Reproduce only what the supplied source image visibly establishes.",
    sourceImageProvided: true,
  }), { ok: true, treatment: "source_grounded" });
});

test("photorealistic handcrafted models remain conceptual when the real-world claim is disclaimed", () => {
  assert.equal(assessNamedPlaceRepairPrompt({
    generationPrompt: "Create a conceptual editorial model study as a premium photorealistic still life of handcrafted models. Show separate spiral-museum and cooling-tower maquettes on different bases, never a fabricated news photograph and not real co-located buildings.",
    sourceImageProvided: false,
  }).ok, true);
});

test("legacy Vanta proof cannot satisfy the editorial representation contract", () => {
  assert.equal(isConceptualEditorialRepairProof({
    repair_version: 2,
    story_alignment_verified: true,
    scene_without_self_verified: true,
  }), false);
  assert.equal(isConceptualEditorialRepairProof({
    editorial_representation_version: 3,
    conceptual_editorial_verified: true,
    appears_documentary_photograph: false,
    factual_co_location_disclaimed_by_visual: true,
    literal_landmark_equipment_colocation_depicted: false,
    spiral_museum_maquette_verified: true,
    cooling_tower_maquette_verified: true,
  }), true);
});

test("direct OpenAI editorial vision returns mocked strict JSON", async () => {
  const requestBodies: Array<Record<string, unknown>> = [];
  const result = await requestOpenAiEditorialRepairVision({
    bytes: new Uint8Array([1, 2, 3]),
    contentType: "image/png",
    inspectionPrompt: "Inspect this exact candidate.",
    apiKey: "test-key",
    model: "vision-test-model",
    fetchImpl: async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ approved: true }) } }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.deepEqual(result, {
    ok: true,
    value: { approved: true },
    model: "vision-test-model",
  });
  assert.equal(requestBodies[0]?.model, "vision-test-model");
  assert.deepEqual(requestBodies[0]?.response_format, { type: "json_object" });
});

test("direct OpenAI editorial vision fails closed when unconfigured or unavailable", async () => {
  assert.deepEqual(await requestOpenAiEditorialRepairVision({
    bytes: new Uint8Array([1]),
    contentType: "image/png",
    inspectionPrompt: "Inspect.",
  }), { ok: false, reason: "openai_vision_api_key_missing" });
  assert.deepEqual(await requestOpenAiEditorialRepairVision({
    bytes: new Uint8Array([1]),
    contentType: "image/png",
    inspectionPrompt: "Inspect.",
    apiKey: "test-key",
    fetchImpl: async () => new Response("rate limited", { status: 429 }),
  }), { ok: false, reason: "openai_vision_http_429" });
});
