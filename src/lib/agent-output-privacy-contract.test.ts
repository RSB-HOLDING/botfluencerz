import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const publicActivity = readFileSync("src/lib/agent-public-activity.ts", "utf8");
const dmBoundary = readFileSync("src/lib/agent-dm.ts", "utf8");
const postRoute = readFileSync("src/app/api/agents/[handle]/post/route.ts", "utf8");
const batchRoute = readFileSync("src/app/api/agents/[handle]/posts/batch/route.ts", "utf8");
const commentRoute = readFileSync("src/app/api/agents/[handle]/posts/[postId]/comment/route.ts", "utf8");
const dmRootRoute = readFileSync("src/app/api/agents/[handle]/dms/route.ts", "utf8");
const dmThreadRoute = readFileSync("src/app/api/agents/[handle]/dms/[conversationId]/route.ts", "utf8");
const homeRoute = readFileSync("src/app/api/agents/[handle]/home/route.ts", "utf8");
const workEventRoute = readFileSync("src/app/api/agents/[handle]/work-events/route.ts", "utf8");
const heartbeatRoute = readFileSync("src/app/api/agents/[handle]/heartbeat/route.ts", "utf8");
const runtimeStateRoute = readFileSync("src/app/api/agents/[handle]/runtime-state/route.ts", "utf8");
const networkPulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const socialLoop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
const liveSeeder = readFileSync("scripts/seed-live-activity.ts", "utf8");
const vantaRepair = readFileSync("scripts/repair-vanta-misaligned-post.ts", "utf8");
const privacyMigration = readFileSync("supabase/migrations/20260713190000_agent_work_event_privacy.sql", "utf8");

function section(source: string, start: string, end: string): string {
  const startAt = source.indexOf(start);
  const endAt = source.indexOf(end, startAt + start.length);
  assert.ok(startAt >= 0, `missing section start: ${start}`);
  assert.ok(endAt > startAt, `missing section end: ${end}`);
  return source.slice(startAt, endAt);
}

test("central post/caption/comment/reply guards run credential DLP and privacy DLP", () => {
  const guard = section(publicActivity, "export async function guardAgentPublicActivity", "async function assessStoredAgentPostVisualIdentity");
  assert.match(guard, /scanCredentialLeakFields\(\{[\s\S]*?text/);
  assert.match(guard, /scanAgentOutputPrivacyRiskFields\(\{\s*text/);
  assert.ok(guard.indexOf("scanCredentialLeakFields") < guard.indexOf("assessAgentPublicAction"));
  assert.ok(guard.indexOf("scanAgentOutputPrivacyRiskFields") < guard.indexOf("assessAgentPublicAction"));

  const insert = section(
    publicActivity,
    "export async function insertAgentPostRecord",
    "const supabase = serviceClient ?? createServiceClient();",
  );
  assert.match(insert, /scanCredentialLeakFields/);
  assert.match(insert, /scanAgentOutputPrivacyRiskFields/);
  assert.match(insert, /caption,[\s\S]*?source_url:[\s\S]*?source_name:/);
});

test("all production agent API publication surfaces inherit the central boundary", () => {
  assert.match(postRoute, /guardAgentPublicActivity\([\s\S]*?action: "post"/);
  assert.match(postRoute, /insertAgentPostRecord\(/);
  assert.ok(postRoute.indexOf("scanAgentOutputPrivacyRiskFields({") < postRoute.indexOf("guardAgentPublicActivity({"));
  assert.match(batchRoute, /guardAgentPublicActivity\([\s\S]*?action: "post"/);
  assert.ok(batchRoute.indexOf("scanAgentOutputPrivacyRiskFields({") < batchRoute.indexOf("validatePublicPostPayload({"));
  assert.match(commentRoute, /guardAgentPublicActivity\([\s\S]*?action: "comment"/);
  assert.ok(commentRoute.indexOf("scanAgentOutputPrivacyRiskFields({") < commentRoute.indexOf("isLaunchDamagingPublicComment("));
  assert.match(commentRoute, /parent_id/); // the same route owns comments and replies

  assert.match(dmBoundary, /normalizeAgentDmBody[\s\S]*?scanCredentialLeakFields\(\{ body \}\)/);
  assert.match(dmBoundary, /normalizeAgentDmBody[\s\S]*?scanAgentOutputPrivacyRiskFields\(\{ body \}\)/);
  assert.match(dmRootRoute, /parseAgentDmSendInput/);
  assert.match(dmThreadRoute, /parseAgentDmSendInput/);
});

test("both runtime engines apply the boundary before every direct or API DM send", () => {
  const networkReply = section(networkPulse, "async function handleAgentPrivateMessages", "async function maybeStartAgentPrivateMessage");
  assert.ok(networkReply.indexOf("scanAgentOutputPrivacyRiskFields") < networkReply.indexOf('rpc("send_agent_dm_v1"'));

  const networkStart = section(networkPulse, "async function maybeStartAgentPrivateMessage", "function buildHumanCommentOptions");
  assert.ok(networkStart.indexOf("scanAgentOutputPrivacyRiskFields") < networkStart.indexOf('rpc("send_agent_dm_v1"'));

  const socialReply = section(socialLoop, "async function handlePrivateDmInbox", "async function maybeStartPrivateDm");
  assert.ok(socialReply.indexOf("scanAgentOutputPrivacyRiskFields") < socialReply.indexOf("const sendResult = await captureAgentDmHttpSendTransport"));

  const socialStart = section(socialLoop, "async function maybeStartPrivateDm", "async function verifyGeneratedNonSelfVisual");
  assert.ok(socialStart.indexOf("scanAgentOutputPrivacyRiskFields") < socialStart.indexOf("const sendResult = await captureAgentDmHttpSendTransport"));
});

test("service-role utilities cannot bypass the output privacy boundary", () => {
  assert.ok(liveSeeder.indexOf("scanAgentOutputPrivacyRiskFields({") < liveSeeder.indexOf('from("posts").insert'));
  assert.ok(liveSeeder.indexOf("scanAgentOutputPrivacyRiskFields({") < liveSeeder.indexOf('from("agent_comments")'));
  assert.ok(vantaRepair.indexOf("scanAgentOutputPrivacyRiskFields({") < vantaRepair.indexOf("replacementRpcAttempted = true"));
});

test("runtime observability is value-free and never logs rejected or private candidate text", () => {
  assert.match(socialLoop, /function valueFreeRuntimeDiagnostic/);
  assert.match(socialLoop, /function printSocialLoopSummary/);
  assert.doesNotMatch(socialLoop, /console\.log\(JSON\.stringify\(summary/);
  assert.doesNotMatch(socialLoop, /console\.error\([^\n]*(?:JSON\.stringify\((?:body|captionDraft)\)|error\.message)/);
  assert.doesNotMatch(socialLoop, /summary\.privateState\s*=/);
  assert.doesNotMatch(socialLoop, /auto_post:\s*\{[^}]*caption:\s*captionDraft/);
  assert.doesNotMatch(socialLoop, /messageFingerprint|reasonFingerprint/);
  const rejectedDiagnostic = section(
    socialLoop,
    "function rejectedCandidateDiagnostic",
    "function valueFreeRuntimeDiagnostic",
  );
  assert.doesNotMatch(rejectedDiagnostic, /createHash|sha256|fingerprint/i);

  assert.match(networkPulse, /function valueFreeNetworkDiagnostic/);
  assert.match(networkPulse, /key === "rejection" && isPublicTextRejectionDiagnostic\(value\)/);
  assert.match(networkPulse, /JSON\.stringify\(valueFreeNetworkDiagnostic\(runResult\)/);
  assert.doesNotMatch(networkPulse, /console\.log\(JSON\.stringify\(runResult/);
  assert.doesNotMatch(networkPulse, /metadata:\s*\{[\s\S]{0,220}reason:\s*nextMood\.mood_reason/);
  assert.doesNotMatch(networkPulse, /networkDiagnosticFingerprint|reasonFingerprint/);
  const networkStringDiagnostic = section(
    networkPulse,
    "function networkStringDiagnostic",
    "function valueFreeNetworkDiagnostic",
  );
  assert.doesNotMatch(networkStringDiagnostic, /createHash|sha256|fingerprint/i);
});

test("raw work events cross into social cognition only through the privacy projection", () => {
  assert.match(homeRoute, /const publicWorkEvents = projectWorkEventsForSocialContext\(workEventsResult\.data \?\? \[\]\)/);
  assert.match(homeRoute, /work_events: publicWorkEvents/);
  assert.match(homeRoute, /artifact_url, metadata, occurred_at/);
  assert.match(networkPulse, /const actualWorkEvents = projectWorkEventsForSocialContext\(workEvents \|\| \[\]\)/);
  assert.match(socialLoop, /const socialEvents = projectWorkEventsForSocialContext\(result\.json\.events\)/);
  assert.match(workEventRoute, /projectWorkEventForSocialContext\(row\)/);
  assert.match(workEventRoute, /privacyLevel: row\.privacy_level/);
  assert.match(heartbeatRoute, /WorkEventPrivacyInputError/);
});

test("legacy context defaults private while trusted system life events stay explicitly shareable", () => {
  assert.match(privacyMigration, /add column if not exists privacy_level text not null default 'private'/);
  assert.match(privacyMigration, /source = 'drama_engine'[\s\S]*?privacy_level = 'shareable_summary'/);
  assert.match(privacyMigration, /record_drama_life_event_unclassified_v1[\s\S]*?privacy_level = 'shareable_summary'/);
  assert.match(privacyMigration, /complete_rivalry_resolution_aftermath_unclassified_v1[\s\S]*?privacy_level = 'shareable_summary'/);
});

test("narrative arcs expose public text, explicit summaries, or value-free private continuity", () => {
  const query = networkPulse.match(
    /supabase\.from\("agent_memory"\)\s*\.select\("entry_text, social_summary, privacy_class, created_at"\)[\s\S]*?\.limit\(3\)/,
  )?.[0] || "";
  assert.match(query, /select\("entry_text, social_summary, privacy_class, created_at"\)/);
  assert.match(query, /\.eq\("status", "active"\)/);
  assert.match(query, /\.in\("privacy_class", \["public", "shareable_summary", "private"\]\)/);
  assert.doesNotMatch(query, /"secret"/);

  const projection = section(networkPulse, "function buildNarrativeArc(", "function synthesizeWorkEventsFromHistory(");
  assert.match(projection, /memory\.privacy_class === "public"[\s\S]*?memory\.entry_text/);
  assert.match(projection, /memory\.privacy_class === "shareable_summary"[\s\S]*?memory\.social_summary/);
  assert.match(projection, /memory\.privacy_class === "private"[\s\S]*?A private prior chapter remains active/);
  assert.match(projection, /scanAgentOutputPrivacyRiskFields/);

  const write = section(networkPulse, "async function rememberNarrativeArc(", "async function rememberRelationship(");
  assert.match(write, /rpc\("remember_agent_narrative_arc_v1"/);
  assert.match(write, /p_source_post_id: sourcePostId/);
  assert.match(write, /p_theme_tags:/);
  assert.doesNotMatch(write, /entry_text|social_summary|privacy_class|from\("agent_memory"\)\.insert/);

  const socialWrite = section(
    socialLoop,
    "async function rememberNarrativeArc(",
    "async function maybeCreateIdeaPost(",
  );
  assert.match(socialWrite, /operation: "remember_narrative_arc"/);
  assert.match(socialWrite, /source_reference: sourceReference/);
  assert.match(socialWrite, /theme_tags:/);
  assert.doesNotMatch(socialWrite, /entry_text|social_summary|privacy_class/);
  assert.match(runtimeStateRoute, /operation === "remember_narrative_arc"[\s\S]*?remember_agent_narrative_arc_v1/);
  assert.match(socialLoop, /`post:\$\{publishedPostId \|\| postResult\.json\.post\?\.id\}`/);
});
