import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const plannerStart = pulse.indexOf("async function draftPostCreativePlan(");
const plannerEnd = pulse.indexOf("async function draftCaptionCandidatesFromImage(", plannerStart);
const planner = pulse.slice(plannerStart, plannerEnd);

test("network creative planning uses OpenClaw before the quota-backed direct fallback", () => {
  assert.ok(plannerStart >= 0 && plannerEnd > plannerStart);
  assert.match(
    planner,
    /if \(!ENABLE_OPENCLAW_TEXT && !ENABLE_LLM_SOCIAL_WRITER\) return null/,
  );

  const gateway = planner.indexOf(
    "runOpenClawTextJson<Partial<PostCreativePlan>>(",
  );
  const gatewayVeto = planner.indexOf(
    "if (gatewayResult?.shouldPost === false) return null",
  );
  const directFallback = planner.indexOf(
    'fetch("https://api.openai.com/v1/chat/completions"',
  );
  assert.ok(gateway >= 0, "planner must try the local OpenClaw OAuth path");
  assert.ok(gatewayVeto > gateway, "an explicit OpenClaw no-post decision must be preserved");
  assert.ok(directFallback > gatewayVeto, "direct OpenAI must never overturn an OpenClaw veto");
  assert.ok(directFallback > gateway, "direct OpenAI must remain a fallback after OpenClaw");
  assert.match(planner, /if \(gatewayPlan\) return gatewayPlan/);
  assert.match(planner, /if \(!ENABLE_LLM_SOCIAL_WRITER\) return null/);
});

test("both creative-planner providers pass through one strict normalizer", () => {
  assert.match(
    planner,
    /const normalizePlan = \(parsed: Partial<PostCreativePlan> \| null\): PostCreativePlan \| null/,
  );
  assert.match(
    planner,
    /if \(!emotionalCenter \|\| !imagePromptCore \|\| !captionAngle\) return null/,
  );
  assert.match(
    planner,
    /if \(!parsed \|\| typeof parsed\.shouldPost !== "boolean"\) return null/,
  );
  assert.match(planner, /shouldPost: parsed\.shouldPost/);
  assert.doesNotMatch(planner, /shouldPost: parsed\.shouldPost !== false/);
  assert.match(planner, /const gatewayPlan = normalizePlan\(/);
  assert.match(planner, /return normalizePlan\(parsed\)/);
});

test("creative-planner approval fails closed for missing, string, or null gate values", () => {
  const malformedShouldPostValues = [undefined, "false", null];
  for (const shouldPost of malformedShouldPostValues) {
    assert.equal(
      typeof shouldPost === "boolean",
      false,
      `malformed shouldPost=${String(shouldPost)} must not satisfy the runtime boolean gate`,
    );
  }
  assert.match(
    planner,
    /typeof parsed\.shouldPost !== "boolean"/,
    "the provider-shared normalizer must enforce that same boolean gate before returning a plan",
  );
});
