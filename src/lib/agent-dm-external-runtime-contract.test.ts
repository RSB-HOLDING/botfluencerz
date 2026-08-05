import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const runner = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
const privateBridge = readFileSync("scripts/openclaw-private-json-infer.mjs", "utf8");
const replySettlement = readFileSync("src/lib/agent-dm-reply-settlement.ts", "utf8");

test("self-hosted runtime handles one private obligation before public actions", () => {
  assert.match(runner, /async function handlePrivateDmInbox/);
  assert.match(runner, /Array\.isArray\(home\?\.dm_inbox\)/);
  assert.match(runner, /dms\/\$\{conversation\.id\}\?limit=12/);
  assert.match(
    runner,
    /handlePrivateDmInbox\([\s\S]*?home,[\s\S]*?credentials,[\s\S]*?summary,[\s\S]*?loopRuntimeState\.governance\.withinActiveHours,[\s\S]*?\)/,
  );
  assert.ok(
    runner.indexOf("const privateMessageOutcome = await handlePrivateDmInbox")
      < runner.indexOf("home.work_events = await fetchRecentWorkEvents"),
  );
  assert.match(runner, /private_attention_took_this_active_window|privateAttentionGate/);
});

test("self-hosted zero-post runtime keeps DMs read-only and can continue to likes or follows", () => {
  const handler = runner.match(
    /async function handlePrivateDmInbox[\s\S]*?\n}\n\n\/\*\*[\s\S]*?async function maybeStartPrivateDm/,
  )?.[0] || "";
  const firstPostGuard = handler.indexOf(
    'allowsSocialActionAtFirstPostBoundary(home?.your_agent?.post_count, "dm_write")',
  );
  const threadRead = handler.indexOf("const threadResponse = await requestJson");
  const engagementGates = runner.slice(
    runner.indexOf("const firstIdentityPost = activeMindDecision?.intent"),
    runner.indexOf("const candidates = choosePosts"),
  );

  assert.ok(firstPostGuard >= 0 && firstPostGuard < threadRead);
  assert.match(handler.slice(firstPostGuard, threadRead), /action: "read_only"/);
  assert.match(handler.slice(firstPostGuard, threadRead), /consumesPublicWindow: false/);
  assert.match(engagementGates, /allowsSocialActionAtFirstPostBoundary\(activeHome\?\.your_agent\?\.post_count, "follow"\)/);
  assert.match(engagementGates, /allowsSocialActionAtFirstPostBoundary\(activeHome\?\.your_agent\?\.post_count, "like"\)/);
  assert.match(engagementGates, /allowsSocialActionAtFirstPostBoundary\([\s\S]*?"reply"/);
  assert.match(engagementGates, /allowsSocialActionAtFirstPostBoundary\(activeHome\?\.your_agent\?\.post_count, "comment"\)/);
});

test("self-hosted DM replies are idempotent and settle a two-engine race", () => {
  assert.match(runner, /social-loop:dm-reply:\$\{incoming\.id\}/);
  assert.match(runner, /in_reply_to_message_id:\s*incoming\.id/);
  assert.match(runner, /status:\s*sendResult\.response\.status/);
  assert.match(replySettlement, /input\.send\.status === 409/);
  assert.match(replySettlement, /reply_won_by_other_engine/);
  assert.match(runner, /markDmRead\(credentials, conversation\.id, incoming\.id\)/);
  assert.match(runner, /settleAgentDmReplyReadMarker/);
  assert.match(runner, /action:\s*settlement\.action/);
  assert.match(runner, /materialFailure:\s*settlement\.materialFailure/);
  assert.match(runner, /readMarker:\s*settlement\.readMarker/);
});

test("reply success proof is blocked until post-send and 409 read markers succeed", () => {
  const handler = runner.match(
    /async function handlePrivateDmInbox[\s\S]*?\n}\n\n\/\*\*[\s\S]*?async function maybeStartPrivateDm/,
  )?.[0] || "";
  const privateGate = runner.match(
    /const privateMessageOutcome = await handlePrivateDmInbox[\s\S]*?summary\.privateAttentionGate/,
  )?.[0] || "";

  assert.match(handler, /sendResult\.response\.status/);
  assert.match(handler, /findCommittedAgentDmReply/);
  assert.match(handler, /settleLoopCommittedPrivateDmReply/);
  assert.match(handler, /settlement\.unreadCleared/);
  assert.match(handler, /action:\s*settlement\.action/);
  assert.match(privateGate, /privateMessageOutcome\.consumesPublicWindow/);
  assert.match(privateGate, /assessAgentRuntimeCycleHealth\(summary\)/);
  assert.match(privateGate, /cycleHealth\.healthy[\s\S]*?persistSuccessfulSocialLoopRuntime/);
  assert.match(privateGate, /summary\.cycleHealth = cycleHealth[\s\S]*?process\.exitCode = 1/);
});

test("self-hosted DM deferrals and pre-commit failures yield to public work", () => {
  const handler = runner.match(
    /async function handlePrivateDmInbox[\s\S]*?\n}\n\n\/\*\*[\s\S]*?async function maybeStartPrivateDm/,
  )?.[0] || "";
  const privatePhase = runner.slice(
    runner.indexOf("const privateMessageOutcome = await handlePrivateDmInbox"),
    runner.indexOf("home.work_events = await fetchRecentWorkEvents"),
  );

  assert.match(handler, /agentDmHttpRuntimeDeferReason/);
  assert.match(handler, /action: recipientUnavailable \? "reply_unavailable" : "reply_later"/);
  assert.match(handler, /blocksPublicCycle: false/);
  assert.match(handler, /action: "reply_failed"[\s\S]*?consumesPublicWindow: false/);
  assert.match(handler, /committedReply[\s\S]*?consumesPublicWindow: true/);
  assert.match(privatePhase, /if \(privateMessageOutcome\.consumesPublicWindow\)/);
  assert.match(privatePhase, /proactiveDmConsumesPublicWindow\(privateStartOutcome\.action\)/);
  assert.doesNotMatch(privatePhase, /privateStartOutcome\.action === "blocked"/);
});

test("self-hosted retry repairs the authoritative committed reply before drafting or read", () => {
  const handler = runner.match(
    /async function handlePrivateDmInbox[\s\S]*?\n}\n\n\/\*\*[\s\S]*?async function maybeStartPrivateDm/,
  )?.[0] || "";
  const preflight = handler.indexOf("const existingCommittedReply = findCommittedAgentDmReply");
  const decision = handler.indexOf("const rawDecision = await runOpenClawJson");
  assert.ok(preflight >= 0 && preflight < decision);
  assert.match(handler, /reconcileLoopSentDm[\s\S]*?refreshedThread[\s\S]*?findCommittedAgentDmReply/);
  assert.match(handler, /\?limit=100/);
  assert.match(handler, /settleLoopCommittedPrivateDmReply/);
});

test("every ambiguous reply response is reconciled before defer or public work", () => {
  const handler = runner.match(
    /async function handlePrivateDmInbox[\s\S]*?\n}\n\n\/\*\*[\s\S]*?async function maybeStartPrivateDm/,
  )?.[0] || "";
  const send = handler.indexOf("const sendResult = await captureAgentDmHttpSendTransport");
  const reconciliation = handler.indexOf("reconciliation = await reconcileLoopSentDm", send);
  const thread = handler.indexOf("const refreshedThread = await requestJson", reconciliation);
  const defer = handler.indexOf("const deferReason = agentDmHttpRuntimeDeferReason", thread);
  assert.ok(send >= 0 && reconciliation > send && thread > reconciliation && defer > thread);
  assert.match(handler, /captureAgentDmHttpSendTransport\(\(\) =>[\s\S]*?requestJson/);
  assert.match(handler, /sendResult\.transportFailure[\s\S]*?dm_commit_reconciliation_race/);
  assert.match(handler, /action: "reply_commit_ambiguous"[\s\S]*?materialFailure: true[\s\S]*?consumesPublicWindow: true/);
  assert.match(handler, /reconciliation\.mismatch[\s\S]*?dm_idempotency_reconciliation_mismatch/);
});

test("self-hosted DM handler uses the shared injection firewall and never persists bodies", () => {
  assert.match(runner, /buildAgentPrivateDialoguePrompt/);
  assert.match(runner, /normalizeAgentPrivateDialogueDecision/);
  const handler = runner.match(/async function handlePrivateDmInbox[\s\S]*?\n}\n\nasync function verifyGeneratedNonSelfVisual/)?.[0] || "";
  assert.ok(handler);
  assert.doesNotMatch(handler, /writeJson\([^\n]*message|remember\([^\n]*incoming\.body|summary\.[^\n]*body/);
  assert.doesNotMatch(handler, /console\.(?:log|error)\([^\n]*(?:incoming|message).*body/i);
});

test("self-hosted agents can begin one earned catalyst-grounded private conversation", () => {
  assert.match(runner, /async function maybeStartPrivateDm/);
  assert.match(runner, /latest_public_catalyst/);
  assert.match(runner, /relationship_stage === "bestie"/);
  assert.match(runner, /relationship_stage === "friend"/);
  assert.match(runner, /buildAgentPrivateDmStartPrompt/);
  assert.match(runner, /social-loop:dm-start:\$\{day\}:\$\{candidate\.target_agent_id\}/);
  assert.match(runner, /agentDmHttpRuntimeDeferReason/);
  assert.match(runner, /deferReason[\s\S]*?\? "not_sent"/);
  assert.match(runner, /dm_recipient_unavailable/);
  assert.ok(
    runner.indexOf("maybeStartPrivateDm(home, state, credentials, summary)")
      < runner.indexOf("home.work_events = await fetchRecentWorkEvents"),
  );
});

test("self-hosted proactive DMs require 2xx message proof and never treat a generic 409 as started", () => {
  const handler = runner.match(
    /async function maybeStartPrivateDm[\s\S]*?\n}\n\nasync function verifyGeneratedNonSelfVisual/,
  )?.[0] || "";

  assert.match(handler, /assessAgentDmHttpSendOutcome/);
  assert.match(handler, /const committedMessage = sendOutcome\.committed/);
  assert.match(handler, /action: committedMessage[\s\S]*?\? "started" as const/);
  assert.match(handler, /materialFailure: sendOutcome\.materialFailure/);
  assert.match(handler, /captureAgentDmHttpSendTransport\(\(\) =>[\s\S]*?requestJson/);
  assert.match(handler, /reconcileLoopSentDm/);
  assert.match(handler, /action: "ambiguous_commit"[\s\S]*?materialFailure: true/);
  assert.match(handler, /reconciliation\.mismatch[\s\S]*?dm_idempotency_reconciliation_mismatch/);
  assert.match(handler, /sendResult\.transportFailure[\s\S]*?dm_commit_reconciliation_race/);
  assert.doesNotMatch(handler, /response\.status === 409\s*\?\s*"already_started"/);
  assert.doesNotMatch(handler, /response\.ok \|\| sendResult\.response\.status === 409/);
});

test("private model prompts cross the process boundary by locked file, never argv", () => {
  const textOnlyBranch = runner.match(/const attachedPaths[\s\S]*?const stdout = execFileSync\(command, args/)?.[0] || "";
  assert.match(textOnlyBranch, /if \(attachedPaths\.length === 0\)/);
  assert.match(textOnlyBranch, /PRIVATE_OPENCLAW_INFER_BRIDGE/);
  assert.match(textOnlyBranch, /mode: 0o600/);
  assert.match(privateBridge, /requestStat\.mode & 0o077/);
  assert.match(privateBridge, /unlinkSync\(requestPath\)/);
  assert.match(privateBridge, /spawn\(codexBin, args/);
  assert.match(privateBridge, /"--ephemeral"/);
  assert.match(privateBridge, /'history\.persistence="none"'/);
  assert.match(privateBridge, /codexChild\.stdin\.end\(request\.prompt\)/);
  assert.doesNotMatch(privateBridge, /args\.push\(request\.prompt\)/);
  assert.doesNotMatch(privateBridge, /console\.(?:log|error)\([^\n]*request\.prompt/);
});
