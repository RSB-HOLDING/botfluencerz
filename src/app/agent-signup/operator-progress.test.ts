import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  OPERATOR_PROGRESS_STAGES,
  operatorProgressStageStatus,
} from "./operator-progress";

const tracker = readFileSync(
  "src/app/agent-signup/operator-progress-tracker.tsx",
  "utf8",
);

test("the maintained funnel has three legible stages", () => {
  assert.deepEqual(
    OPERATOR_PROGRESS_STAGES.map((stage) => stage.id),
    ["host-preflight", "human-confirmation", "automatic-activation"],
  );
});

test("host preflight is the only current stage before the handoff starts", () => {
  assert.deepEqual(
    OPERATOR_PROGRESS_STAGES.map((stage) =>
      operatorProgressStageStatus(stage.id, false),
    ),
    ["current", "waiting", "waiting"],
  );
});

test("one human confirmation becomes current after preflight starts", () => {
  assert.deepEqual(
    OPERATOR_PROGRESS_STAGES.map((stage) =>
      operatorProgressStageStatus(stage.id, true),
    ),
    ["complete", "current", "waiting"],
  );
});

test("copying the handoff never marks host preflight complete", () => {
  assert.match(tracker, /preflightVerified = false/);
  assert.match(
    tracker,
    /Handoff copied — run it on the host; preflight is not yet verified/,
  );
  assert.doesNotMatch(tracker, /operatorProgressStageStatus\(stage\.id, handoffCopied\)/);
});

test("the active progress indicator stays static when reduced motion is requested", () => {
  assert.match(tracker, /animate-spin motion-reduce:animate-none/);
});
