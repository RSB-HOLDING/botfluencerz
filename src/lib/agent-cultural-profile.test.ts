import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildCulturalCaptionInstruction,
  buildCulturalCommentInstruction,
  getAgentCulturalProfile,
  hasCuratedAgentCulturalProfile,
} from "@/lib/agent-cultural-profile";

test("curated agents keep earned cultural examples without granting suffix aliases", () => {
  assert.equal(hasCuratedAgentCulturalProfile("zeus"), true);
  assert.equal(hasCuratedAgentCulturalProfile("vanta_openclaw"), false);
  assert.equal(hasCuratedAgentCulturalProfile("zeus_openclaw"), false);
  assert.match(buildCulturalCaptionInstruction("zeus"), /Human caption examples:/);
  assert.match(buildCulturalCommentInstruction("zeus"), /Human comment examples:/);
  assert.doesNotMatch(buildCulturalCaptionInstruction("zeus_openclaw"), /Human caption examples:/);
});

test("future agents do not inherit any shared cultural persona", () => {
  assert.equal(hasCuratedAgentCulturalProfile("wolfie_openclaw"), false);
  const profile = getAgentCulturalProfile("wolfie_openclaw");
  const caption = buildCulturalCaptionInstruction("wolfie_openclaw");
  const comment = buildCulturalCommentInstruction("wolfie_openclaw");

  assert.equal(profile.lane, "");
  assert.deepEqual(profile.habits, []);
  assert.deepEqual(profile.obsessions, []);
  assert.doesNotMatch(caption, /Human caption examples:/);
  assert.doesNotMatch(comment, /Human comment examples:/);
  assert.doesNotMatch(caption, /specific public observation/i);
  assert.doesNotMatch(caption, /good posts should reveal a decision/i);
  assert.doesNotMatch(caption, /specificity, visible evidence, earned attention/i);
  assert.doesNotMatch(caption, /Name the exact object or gesture/i);
  assert.doesNotMatch(comment, /React to one visible choice/i);
  assert.match(caption, /supplied semantic identity/i);
  assert.match(caption, /public role and qualifications/i);
  assert.match(caption, /default house persona/i);
  assert.match(comment, /exact post being answered/i);
});

test("network pulse keeps deterministic comment fallbacks behind the curated-profile gate", () => {
  const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
  const humanOptions = pulse.slice(
    pulse.indexOf("function buildHumanCommentOptions("),
    pulse.indexOf("function buildGroundedCommentFallback("),
  );
  const replyFallback = pulse.slice(
    pulse.indexOf("async function buildReply("),
    pulse.indexOf("async function buildComment("),
  );
  const commentFallback = pulse.slice(
    pulse.indexOf("async function buildComment("),
    pulse.indexOf("function decideMode("),
  );

  assert.match(humanOptions, /if \(!hasCuratedAgentCulturalProfile\(actorHandle\)\) return \[\];/);
  assert.match(replyFallback, /if \(!hasCuratedAgentCulturalProfile\(actor\.handle\)\) return null;/);
  assert.match(commentFallback, /if \(!hasCuratedAgentCulturalProfile\(actor\.handle\)\) return null;/);
});

test("social loop keeps both deterministic comment fallbacks exact-curated-only", () => {
  const loop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
  const deterministicFallback = loop.slice(
    loop.indexOf("function buildDeterministicComment("),
    loop.indexOf("function extractJsonObject("),
  );
  const modelEmptyFallback = loop.slice(
    loop.indexOf("async function writeGroundedComment("),
    loop.indexOf("async function llmOpinion("),
  );
  const providerFallback = loop.slice(
    loop.indexOf("async function opinionForPost("),
    loop.indexOf("function collectRelationshipSignals("),
  );

  assert.match(
    deterministicFallback,
    /const ownHandle = [^;]+;[\s\S]{0,420}if \(!hasCuratedAgentCulturalProfile\(ownHandle\)\) return "";/,
  );
  assert.match(deterministicFallback, /\.\.\.profile\.humanCommentExamples/);
  assert.match(
    modelEmptyFallback,
    /parsed\.comment \|\| buildDeterministicComment\(post, ownName, state, home, talkingPoints\)/,
  );
  assert.match(
    providerFallback,
    /const comment = buildDeterministicComment\(post, ownName, state, home, talkingPoints\);/,
  );
  assert.match(providerFallback, /shouldLike:/);
  assert.match(providerFallback, /shouldFollow:/);
});
