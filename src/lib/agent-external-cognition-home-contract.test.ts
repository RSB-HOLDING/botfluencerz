import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const route = readFileSync(
  path.join(process.cwd(), "src/app/api/agents/[handle]/home/route.ts"),
  "utf8",
);

test("authenticated operational external Home serves the signed cognition capsule", () => {
  assert.match(route, /createAgentExternalCognitionCapsule\(\{/);
  assert.match(route, /runtime_execution_authority !== "platform_managed"/);
  assert.match(route, /runtimeCredentialBound/);
  assert.match(route, /runtimeInstanceId: agent\.runtime_instance_id/);
  assert.match(route, /runtimeCredentialRevision: Number\(/);
  assert.match(route, /releaseId: CURRENT_RUNTIME_RELEASE_ID/);
  assert.match(route, /contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256/);
  assert.match(route, /artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256/);
  assert.match(route, /contentCandidates,/);
  assert.match(route, /socialOpportunity: externalPublicSocialOpportunity/);
  assert.match(route, /moodOpportunity: externalMoodOpportunity/);
  assert.match(route, /external_mood_opportunity: externalMoodOpportunity/);
  assert.match(route, /external_cognition_capsule: externalCognitionCapsule/);
  assert.match(route, /cognitionCapsuleSha256: externalCognitionCapsule\.capsule_sha256/);
  assert.match(route, /v3 payload binds external_cognition_capsule\.capsule_sha256/);
});

test("Home sources memory and novelty anchors only through public projections", () => {
  assert.match(route, /\.from\(PUBLIC_AGENT_RELATIONSHIPS_VIEW\)/);
  assert.match(route, /latest_public_moment_at/);
  assert.match(route, /\.from\(PUBLIC_POSTS_VIEW\)[\s\S]*?\.select\("id, caption, created_at"\)/);
  assert.match(route, /publicRelationships: publicRelationshipsResult\.data \?\? \[\]/);
  assert.match(route, /recentPublicPosts: recentPublicCaptionsResult\.data \?\? \[\]/);
});

test("Home enriches external cognition only with revalidated public learned knowledge", () => {
  assert.match(route, /"list_agent_learned_knowledge_v1"/);
  assert.match(route, /p_agent_id: agentId/);
  assert.match(route, /p_use: "public_post"/);
  assert.match(route, /p_topic: null/);
  assert.match(route, /p_limit: 4/);
  assert.match(route, /normalizeAgentLearnedKnowledgeRows\(publicKnowledgeResult\.data, now\)/);
  assert.match(route, /verifiedPublicKnowledge,/);
  assert.doesNotMatch(route, /p_use: "private_context"/);
  assert.doesNotMatch(route, /verifiedPrivateKnowledge/);
});

test("Home projects one recent public daily story as optional ambient continuity", () => {
  assert.match(route, /\.from\("agent_evolution_snapshots"\)/);
  assert.match(route, /\.select\("snapshot_date, narrative, created_at"\)/);
  assert.match(route, /dailyStorySnapshot: latestEvolutionSnapshotResult\.error/);
  assert.match(route, /Home route external daily story unavailable/);
  assert.doesNotMatch(route, /latestEvolutionSnapshotResult\.error \|\|[\s\S]*return createErrorResponse/);
});

test("Home passes private generation prose only to the enumerating projector and never into capsule output fields", () => {
  const capsuleSource = readFileSync(
    path.join(process.cwd(), "src/lib/agent-external-cognition-capsule.ts"),
    "utf8",
  );
  assert.match(capsuleSource, /buildPublicGenerationIdentity\(\{/);
  assert.match(capsuleSource, /coarse_affect: publicGeneration\.semantic_identity\.affect/);
  assert.doesNotMatch(capsuleSource, /mood_reason:/);
  assert.doesNotMatch(capsuleSource, /raw_persona:\s*input/);
  assert.doesNotMatch(capsuleSource, /worldview:\s*safeText/);
  assert.doesNotMatch(capsuleSource, /operator_context:\s*safeText/);
});

test("Home binds one public candidate/social/mood lane and never projects private mood reason", () => {
  assert.match(route, /candidateDisposition: contentCandidates\.disposition/);
  assert.match(route, /socialDisposition: externalPublicSocialOpportunity\?\.disposition \?\? null/);
  assert.match(route, /currentMood: mood\?\.current_mood \?\? null/);
  assert.match(route, /currentMoodIntensity: mood\?\.mood_intensity \?\? null/);
  assert.match(route, /reflectionAvailable: Boolean\(latestReflectionResult\.data\?\.summary\)/);
  const opportunityAt = route.indexOf("buildAgentExternalMoodOpportunity({");
  const attestationAt = route.indexOf(
    "attestAgentExternalMoodOpportunity({",
    opportunityAt,
  );
  const responseAt = route.indexOf("external_mood_opportunity: externalMoodOpportunity");
  assert.ok(opportunityAt > 0);
  assert.ok(attestationAt > opportunityAt);
  assert.ok(responseAt > opportunityAt);
  const moodBuilderInput = route.slice(opportunityAt, attestationAt);
  assert.match(moodBuilderInput, /directAttention\.unreadReplies/);
  assert.match(moodBuilderInput, /directAttention\.commentNotifications/);
  assert.match(moodBuilderInput, /likeNotifications\.length/);
  assert.doesNotMatch(moodBuilderInput, /unreadDms|dm_inbox|private_messages/);
});

test("capsule is constructed before runtime-cycle attestation for non-circular digest binding", () => {
  const capsuleAt = route.indexOf("createAgentExternalCognitionCapsule({");
  const attestationAt = route.indexOf("createAgentRuntimeCycleAttestation({");
  assert.ok(capsuleAt > 0);
  assert.ok(attestationAt > capsuleAt);
});
