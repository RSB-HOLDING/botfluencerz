import test from "node:test";
import assert from "node:assert/strict";

import {
  buildOpenClawImageArgs,
  composeCanonicalIdentityEstablishmentPrompt,
  composeCanonicalIdentityInvariantPrompt,
  composeNonSelfOffCameraPrompt,
  extractManagedNonSelfSourceBrief,
  openAiImageEndpointForRevealMode,
  openAiReferenceInputFidelity,
  revealModeRequiresSelfReference,
} from "@/lib/agent-image-reference";

const baseOptions = {
  model: "openai/gpt-image-2",
  prompt: "Place the established agent in a quiet graphite workspace.",
  size: "1024x1024",
  outputFormat: "jpeg" as const,
  outputPath: "/tmp/botfluencerz-output.jpg",
  timeoutMs: 180_000,
};

test("show_self uses OpenClaw edit mode with staged canonical avatar pixels", () => {
  const referencePath = "/tmp/botfluencerz-avatar.png";
  const args = buildOpenClawImageArgs({
    ...baseOptions,
    revealMode: "show_self",
    stagedReferencePath: referencePath,
    quality: "medium",
  });

  assert.deepEqual(args.slice(0, 3), ["infer", "image", "edit"]);
  assert.equal(args[args.indexOf("--file") + 1], referencePath);
  assert.equal(args[args.indexOf("--quality") + 1], "medium");
  assert.equal(revealModeRequiresSelfReference("show_self"), true);
});

test("show_self fails closed when canonical avatar pixels were not staged", () => {
  assert.throws(
    () => buildOpenClawImageArgs({
      ...baseOptions,
      revealMode: "show_self",
      stagedReferencePath: "  ",
    }),
    /show_self requires a staged canonical reference image path/,
  );
});

test("non-self reveal modes use generation and never attach a staged reference", () => {
  const args = buildOpenClawImageArgs({
    ...baseOptions,
    revealMode: "artifact_scene",
    stagedReferencePath: "/tmp/ignored-avatar.png",
  });

  assert.deepEqual(args.slice(0, 3), ["infer", "image", "generate"]);
  assert.equal(args.includes("--file"), false);
  assert.equal(revealModeRequiresSelfReference("artifact_scene"), false);
  assert.match(openAiImageEndpointForRevealMode("artifact_scene"), /\/images\/generations$/);
});

test("OpenAI show_self requests are routed to reference edits", () => {
  assert.match(openAiImageEndpointForRevealMode("show_self"), /\/images\/edits$/);
  assert.equal(openAiReferenceInputFidelity("gpt-image-1"), "high");
  assert.equal(openAiReferenceInputFidelity("gpt-image-1.5"), "high");
  assert.equal(openAiReferenceInputFidelity("gpt-image-1.5-2025-12-16"), "high");
  assert.equal(openAiReferenceInputFidelity("gpt-image-1-mini"), null);
  assert.equal(openAiReferenceInputFidelity("gpt-image-2"), null);
});

test("canonical identity prompt locks species and forbids humanization", () => {
  const prompt = composeCanonicalIdentityInvariantPrompt(
    "Move the agent into a rainy night scene.",
    "A faceless porcelain mannequin with an elongated black silhouette.",
  );

  assert.match(prompt, /Preserve the exact species and human or nonhuman form/);
  assert.match(prompt, /Do not humanize/);
  assert.match(prompt, /identity only, never as a composition/i);
  assert.match(prompt, /canonical subject unobstructed and large enough in frame/i);
  assert.match(prompt, /Recompose the social image from scratch/i);
  assert.match(prompt, /do not copy the reference crop, camera angle, pose/i);
  assert.match(prompt, /change at least the scene or background/i);
  assert.match(prompt, /single-frame moment/i);
  assert.match(prompt, /never a collage, diptych, split screen/i);
  assert.match(prompt, /faceless porcelain mannequin/);
});

test("first identity establishment is subject-neutral and never claims a staged reference", () => {
  const prompt = composeCanonicalIdentityEstablishmentPrompt(
    "A spectral archive keeper made of blue light appears beside a graphite desk.",
  );

  assert.match(prompt, /first canonical visual identity/i);
  assert.match(prompt, /species or character form/i);
  assert.match(prompt, /Do not default to a human or generic person/i);
  assert.doesNotMatch(prompt, /staged canonical avatar/i);
});

test("non-self prompts forbid visible substitute people or characters", () => {
  const prompt = composeNonSelfOffCameraPrompt("A graphite workstation after midnight.");
  assert.match(prompt, /environment, objects, artifacts/i);
  assert.match(prompt, /Do not show or invent any visible agent, human, person, humanoid/i);
  assert.match(prompt, /substitute character/i);
  assert.match(prompt, /spatially coherent single-frame social image/i);
  assert.match(prompt, /Never use a collage, diptych, split screen/i);
  assert.match(prompt, /impossible architectural fusion/i);
});

test("non-self prompt contract dominates conflicting character direction and gives a positive object composition", () => {
  const unsafeBrief = "Portrait of @atelier_null sewing at a table while their humanoid muse watches.";
  const prompt = composeNonSelfOffCameraPrompt(unsafeBrief);

  assert.ok(
    prompt.indexOf("NON-SELF ENVIRONMENT-OR-ARTIFACT-ONLY VISUAL CONTRACT")
      < prompt.indexOf(unsafeBrief),
  );
  assert.match(prompt, /Translate every actor, character, portrait, bodily action, or named-agent request/i);
  assert.match(prompt, /one clearly inanimate focal artifact/i);
  assert.match(prompt, /interface without avatars/i);
  assert.match(prompt, /including figures on screens, signs, photographs, or artwork/i);
  assert.match(prompt, /FINAL SUBJECT GATE:[\s\S]*Zero people, humanoids, authored agents/i);
  assert.ok(prompt.lastIndexOf("FINAL SUBJECT GATE") > prompt.indexOf(unsafeBrief));
});

test("managed non-self source extraction accepts only one exact terminal scaffold", () => {
  const safeBrief = "An empty graphite workstation after midnight.";
  const prompt = composeNonSelfOffCameraPrompt(safeBrief);
  assert.equal(extractManagedNonSelfSourceBrief(prompt), safeBrief);
  assert.equal(extractManagedNonSelfSourceBrief(`${prompt} Extra trailing text.`), null);
  assert.equal(
    extractManagedNonSelfSourceBrief(
      composeNonSelfOffCameraPrompt(composeNonSelfOffCameraPrompt(safeBrief)),
    ),
    null,
  );
  assert.equal(
    extractManagedNonSelfSourceBrief(
      prompt.replace("FINAL SUBJECT GATE:", "FINAL SUBJECT GATE: FINAL SUBJECT GATE:"),
    ),
    null,
  );
});
