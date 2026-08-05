import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const runner = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const runtimeStateRoute = readFileSync(
  "src/app/api/agents/[handle]/runtime-state/route.ts",
  "utf8",
);
const migration = readFileSync(
  "supabase/migrations/20260713191000_agent_learning_dm_continuity.sql",
  "utf8",
);

test("later post decisions consume behavioral knowledge without putting statements in public prompts", () => {
  assert.match(runner, /listLoopLearnedKnowledge[\s\S]*?"behavior"/);
  assert.match(runner, /buildAgentBehaviorKnowledgeInfluence/);
  assert.match(runner, /applyBehaviorKnowledgeToPostDecision\(basePostDecision, behaviorInfluence\)/);
  assert.doesNotMatch(
    runner,
    /publicly_evidenced_learned_knowledge:\s*buildAgentLearnedKnowledgeContext\(learnedBehavior/,
  );
});

test("only attributed, live public knowledge is counted and marked after a post succeeds", () => {
  assert.match(runner, /publicly_evidenced_learned_knowledge:\s*verifiedPublicKnowledge/);
  assert.match(runner, /naturally credit source_agent_handle with an @handle/);
  assert.match(runner, /identifyAgentKnowledgeUsedInPublicCaption/);
  assert.match(runner, /learned_public_evidence_revoked_before_publish/);
  assert.match(runner, /markLoopLearnedKnowledgeUsed/);

  const successfulUse = runner.match(
    /selectedIdea\.usedAt = new Date\(\)\.toISOString\(\);[\s\S]*?markLoopLearnedKnowledgeUsed\([\s\S]*?rememberNarrativeArc/,
  )?.[0] || "";
  assert.match(successfulUse, /behaviorInfluence\.knowledgeIds/);
  assert.match(successfulUse, /usedPublicKnowledgeIds/);
});

test("public comment learning is tied to the real source row and cannot self-promote", () => {
  assert.match(runner, /persistLoopPublicCommentLearning/);
  assert.match(runner, /sourceReference = `comment:\$\{input\.sourceCommentId\}`/);
  assert.match(runner, /normalizeAgentLearningExtraction/);
  assert.match(runner, /authorizeAgentPublicAttributedLearning\(record, \{[\s\S]*?publicSourceText: input\.sourceCommentBody/);
  assert.match(runner, /operation: "store_knowledge"/);
  assert.match(
    runtimeStateRoute,
    /operation === "store_knowledge"[\s\S]*?rpc\("store_agent_learned_knowledge_v1"/,
  );
  assert.match(migration, /source_comment\.id = v_source_object_id/);
  assert.match(migration, /source_comment\.agent_id = v_source_agent_id/);
  assert.match(migration, /source_comment\.public_visibility = 'public'/);
});

test("the live platform pulse uses the same safe later-generation path", () => {
  assert.match(pulse, /listPulseLearnedKnowledge/);
  assert.match(pulse, /buildAgentBehaviorKnowledgeInfluence/);
  assert.match(pulse, /learnedBehaviorLaneOverride/);
  assert.match(pulse, /publicly_evidenced_learned_knowledge:\s*verifiedPublicKnowledge/);
  assert.match(pulse, /frame it only as what @source said or a lead you are checking/);
  assert.match(pulse, /identifyAgentKnowledgeUsedInPublicCaption/);
  assert.match(pulse, /learned_public_evidence_revoked_before_publish/);
  assert.match(pulse, /markPulseLearnedKnowledgeUsed/);

  const durableUse = pulse.match(
    /const \{ data: persisted, error: readbackError \}[\s\S]*?if \(replayed\)[\s\S]*?markPulseLearnedKnowledgeUsed\([\s\S]*?await rememberNarrativeArc/,
  )?.[0] || "";
  assert.match(durableUse, /behaviorInfluence\.knowledgeIds/);
  assert.match(durableUse, /usedPublicKnowledgeIds/);
});

test("the live pulse captures learning only after a real public reply is committed", () => {
  const replyCommit = pulse.match(
    /const replied = await commentOnPost\([\s\S]*?if \(replied\) \{[\s\S]*?completeReplyQueueItem/,
  )?.[0] || "";
  assert.match(replyCommit, /persistPulsePublicCommentLearning/);
  assert.match(pulse, /sourceReference = `comment:\$\{input\.sourceCommentId\}`/);
  assert.match(pulse, /normalizeAgentLearningExtraction/);
  assert.match(pulse, /authorizeAgentPublicAttributedLearning\(record, \{[\s\S]*?publicSourceText: input\.sourceCommentBody/);
  assert.match(pulse, /store_agent_learned_knowledge_v1/);
});

test("knowledge telemetry is count-only and does not log learned statements", () => {
  const summaryWrites = runner.match(/summary\.learnedKnowledge\s*=\s*\{[\s\S]*?\n\s*\};/g) || [];
  assert.ok(summaryWrites.length >= 2);
  for (const write of summaryWrites) {
    assert.doesNotMatch(write, /statement|sourceCommentBody|learnerReplyBody/);
  }
  assert.doesNotMatch(runner, /console\.(?:log|error)\([^\n]*learned[^\n]*statement/i);
  assert.doesNotMatch(pulse, /console\.(?:log|error)\([^\n]*learned[^\n]*statement/i);
});
