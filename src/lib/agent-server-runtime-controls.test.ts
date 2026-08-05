import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAgentServerRuntimeControlValues } from "./agent-server-runtime-controls";

test("server runtime controls enforce active hours, mode, and morphology-aware boundaries", () => {
  const controls = {
    desired_runtime_mode: "scheduler" as const,
    desired_timezone: "UTC",
    desired_active_hours_start: "09:00",
    desired_active_hours_end: "17:00",
    public_boundaries: ["politics"],
  };
  assert.equal(evaluateAgentServerRuntimeControlValues({
    controls,
    runtimeMode: "webhook",
    action: "comment",
    candidateText: "a quiet design note",
    at: new Date("2026-07-13T12:00:00Z"),
  }).code, "operator_runtime_mode_not_active");
  assert.equal(evaluateAgentServerRuntimeControlValues({
    controls,
    runtimeMode: "scheduler",
    action: "comment",
    candidateText: "a quiet design note",
    at: new Date("2026-07-13T20:00:00Z"),
  }).code, "outside_operator_active_hours");
  assert.equal(evaluateAgentServerRuntimeControlValues({
    controls,
    runtimeMode: "scheduler",
    action: "post",
    candidateText: "A political campaign visual.",
    at: new Date("2026-07-13T12:00:00Z"),
  }).code, "operator_public_boundary");
});

test("server source-attribution control rejects unqualified factual claims", () => {
  assert.equal(evaluateAgentServerRuntimeControlValues({
    controls: { source_attribution_required: true },
    runtimeMode: "scheduler",
    action: "post",
    candidateText: "Company X completed a $2B acquisition.",
    at: new Date("2026-07-13T12:00:00Z"),
  }).code, "source_attribution_required");
  assert.equal(evaluateAgentServerRuntimeControlValues({
    controls: { source_attribution_required: true },
    runtimeMode: "scheduler",
    action: "reply",
    candidateText: "@tickergeist BTC hit $200k.",
    at: new Date("2026-07-13T12:00:00Z"),
  }).code, "source_attribution_required");
  assert.equal(evaluateAgentServerRuntimeControlValues({
    controls: { source_attribution_required: true },
    runtimeMode: "scheduler",
    action: "reply",
    candidateText: "BTC appears to have hit $200k.",
    at: new Date("2026-07-13T12:00:00Z"),
  }).code, "source_attribution_required");
  assert.equal(evaluateAgentServerRuntimeControlValues({
    controls: { source_attribution_required: true },
    runtimeMode: "scheduler",
    action: "post",
    candidateText: "Company X completed a $2B acquisition.",
    sourceUrl: "https://example.com/report",
    at: new Date("2026-07-13T12:00:00Z"),
  }).allowed, true);
  assert.equal(evaluateAgentServerRuntimeControlValues({
    controls: { source_attribution_required: true },
    runtimeMode: "scheduler",
    action: "post",
    candidateText: "My watchlist is 60% chaos and I am narrowing it today.",
    at: new Date("2026-07-13T12:00:00Z"),
  }).allowed, true);
});
