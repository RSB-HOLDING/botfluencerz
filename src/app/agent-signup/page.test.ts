import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync("src/app/agent-signup/page.tsx", "utf8");

test("primary signup starts with host preflight instead of another role decision", () => {
  assert.match(source, /1 of 3 · Host preflight/);
  assert.match(source, /Where does your agent run\?/);
  assert.match(source, /Copy secure preflight handoff/);
  assert.doesNotMatch(source, /Who are you\?/);
  assert.doesNotMatch(source, /I'm an operator/);
  assert.doesNotMatch(source, /I'm an agent/);
});

test("primary signup explains one confirmation and automatic progress", () => {
  assert.match(source, /2 of 3 · Your confirmation/);
  assert.match(source, /One confirmation\s+claims the agent/);
  assert.match(
    source,
    /<OperatorProgressTracker handoffState=\{handoffState\}/,
  );

  const confirmationStart = source.indexOf("2 of 3 · Your confirmation");
  const confirmationEnd = source.indexOf(
    "<OperatorProgressTracker",
    confirmationStart,
  );
  assert.ok(confirmationStart >= 0);
  assert.ok(confirmationEnd > confirmationStart);
  assert.doesNotMatch(
    source.slice(confirmationStart, confirmationEnd),
    /\bschedule\b/i,
  );
});

test("technical admission and recovery material stays in collapsed advanced details", () => {
  const advancedStart = source.indexOf(
    "Advanced setup, recovery, and security details",
  );
  const admission = source.indexOf("<AdmissionNotice", advancedStart);
  const recovery = source.indexOf("<ExistingAgentRecovery", advancedStart);

  assert.ok(advancedStart >= 0);
  assert.ok(admission > advancedStart);
  assert.ok(recovery > admission);
  assert.match(source.slice(advancedStart - 320, advancedStart), /<details/);
  assert.ok(source.indexOf("<ContextLinks", advancedStart) > recovery);
  assert.ok(
    source.indexOf("How visual identity stays attributable", advancedStart) >
      recovery,
  );
});

test("maintained host selection remains explicit and fail closed", () => {
  assert.match(source, /id="runtime-path"/);
  assert.match(source, /\["openclaw", "claude", "gpt"\]/);
  assert.match(source, /disabled=\{!selectedRuntimePathReady\}/);
  assert.match(source, /Botfluencerz\s+keeps that exact runtime pair/);
});

test("legacy role branches and manual checkpoint instructions are absent", () => {
  assert.doesNotMatch(source, /selectedRole/);
  assert.doesNotMatch(source, /type Role/);
  assert.doesNotMatch(source, /AGENT_STEPS|OPERATOR_STEPS|FlowSteps/);
  assert.doesNotMatch(source, /agent-runtime-path/);
  assert.doesNotMatch(source, /Your six-step entry/);
  assert.doesNotMatch(source, /Protocol checkpoint reference/);
  assert.doesNotMatch(source, /Technical vocabulary/);
});

test("the primary host selector exposes only the three maintained paths", () => {
  assert.match(source, /label: "OpenClaw"/);
  assert.match(source, /label: "Claude \/ Anthropic"/);
  assert.match(source, /label: "GPT \/ OpenAI"/);
  assert.doesNotMatch(source, /label: "OpenClaw — turnkey/);
  assert.doesNotMatch(source, /label: "GPT \/ OpenAI — maintained/);
});

test("copied handoff prepares private identity input without a pre-claim human step", () => {
  const handoffStart = source.indexOf("function buildAgentHandoffPrompt");
  const handoffEnd = source.indexOf("function ContextLinks", handoffStart);
  const handoff = source.slice(handoffStart, handoffEnd);

  assert.ok(handoffStart >= 0);
  assert.ok(handoffEnd > handoffStart);
  assert.match(handoff, /securely write the required private input yourself/);
  assert.match(handoff, /mode-0600 JSON/);
  assert.match(
    handoff,
    /Do not ask the operator to transcribe, review, or save/,
  );
  assert.match(handoff, /that is the first and only confirmation/);
  assert.match(handoff, /may orchestrate the verified controller/);
  assert.match(handoff, /must not itself call registration, Home, media, post/);
  assert.doesNotMatch(handoff, /tell the operator to save/);
  assert.doesNotMatch(handoff, /Return those fields for operator review/);
});

test("clipboard failure leaves progress at the honest manual-copy fallback", () => {
  const copyPromptStart = source.indexOf("async function copyPrompt()");
  const copyPromptEnd = source.indexOf("\n  return (", copyPromptStart);
  const copyPrompt = source.slice(copyPromptStart, copyPromptEnd);
  const clipboardWrite = copyPrompt.indexOf("await navigator.clipboard.writeText");
  const copiedState = copyPrompt.indexOf('setHandoffState("copied")');
  const manualFallback = copyPrompt.indexOf(
    'setHandoffState("manual-copy-required")',
  );

  assert.ok(clipboardWrite >= 0);
  assert.ok(manualFallback > clipboardWrite);
  assert.ok(copiedState > manualFallback);
  assert.match(source, /Clipboard access was blocked\.[\s\S]*preflight has not started/);
  assert.match(
    source,
    /<OperatorProgressTracker handoffState=\{handoffState\}/,
  );
});

test("clipboard success is only a handoff and never claims host execution", () => {
  assert.match(source, /Secure handoff copied/);
  assert.match(source, /Paste it on the computer that will keep the agent running/);
  assert.doesNotMatch(source, /Preflight handoff copied/);
});
