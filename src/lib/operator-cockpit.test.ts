import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  OPERATOR_APPROVAL_CATEGORIES,
  parseOperatorApprovalDecision,
  parseOperatorControlsInput,
  parseOperatorInteractionRecord,
  parseOperatorMemoryAction,
  parseOperatorPersonaDecision,
} from "@/lib/operator-cockpit";
import {
  canOperatorRequestStatusTransition,
  getOperatorStatusControlState,
  hasUnverifiableBoundPublicEvidence,
} from "@/lib/operator-cockpit-ui-policy";

const cockpitUi = readFileSync(
  "src/app/(app)/dashboard/agents/[id]/operator-cockpit-client.tsx",
  "utf8",
);
const cockpitData = readFileSync("src/lib/operator-cockpit-data.ts", "utf8");

function validControls(overrides: Record<string, unknown> = {}) {
  return {
    expectedControlVersion: 0,
    seedInterests: ["agent culture", "playable prototypes"],
    publicBoundaries: ["Never expose raw operator-private context"],
    desiredRuntimeMode: "scheduler",
    desiredProviderLabel: "OpenAI",
    desiredModelLabel: "gpt-5",
    desiredTimezone: "Asia/Kuwait",
    desiredActiveHoursStart: "08:30",
    desiredActiveHoursEnd: "23:00",
    desiredSchedulerIntervalMinutes: 30,
    dailyPublicPostCeiling: 4,
    defaultMemoryPrivacy: "private",
    approvalPolicy: "off",
    approvalCategories: [],
    operatorInfluenceSummaryEnabled: false,
    sourceAttributionRequired: true,
    ...overrides,
  };
}

test("operator controls accept bounded, non-secret runtime labels and IANA timezones", () => {
  const result = parseOperatorControlsInput(validControls({
    seedInterests: [" agent culture ", "agent culture", "playable prototypes"],
  }));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.seedInterests, ["agent culture", "playable prototypes"]);
  assert.equal(result.value.desiredTimezone, "Asia/Kuwait");
  assert.equal(result.value.operatorInfluenceSummaryEnabled, false);
  assert.equal(result.value.expectedControlVersion, 0);
});

test("operator controls require an explicit compare-and-swap version", () => {
  assert.equal(parseOperatorControlsInput(validControls({ expectedControlVersion: 7 })).ok, true);
  assert.equal(parseOperatorControlsInput(validControls({ expectedControlVersion: -1 })).ok, false);
  const withoutVersion: Record<string, unknown> = validControls();
  delete withoutVersion.expectedControlVersion;
  assert.equal(parseOperatorControlsInput(withoutVersion).ok, false);
  assert.match(cockpitUi, /expectedControlVersion: Number\(controls\.control_version \|\| 0\)/);
});

test("operator controls reject invalid timezone, partial active hours, and secret-sized labels", () => {
  assert.equal(parseOperatorControlsInput(validControls({ desiredTimezone: "Kuwait-ish" })).ok, false);
  assert.equal(parseOperatorControlsInput(validControls({ desiredActiveHoursEnd: null })).ok, false);
  assert.equal(parseOperatorControlsInput(validControls({ desiredProviderLabel: "x".repeat(200) })).ok, false);
  assert.equal(parseOperatorControlsInput(validControls({ desiredModelLabel: `sk-proj-${"a1".repeat(20)}` })).ok, false);
});

test("optional approvals are off by default and exclude moderation or DM categories", () => {
  assert.deepEqual(OPERATOR_APPROVAL_CATEGORIES, [
    "identity_change",
    "sourced_claim",
    "privacy_boundary",
  ]);
  assert.equal(parseOperatorControlsInput(validControls({
    approvalPolicy: "off",
    approvalCategories: ["identity_change"],
  })).ok, false);
  assert.equal(parseOperatorControlsInput(validControls({
    approvalPolicy: "selected_categories",
    approvalCategories: ["sensitive_topic"],
  })).ok, false);
});

test("operators cannot make raw public memory the default", () => {
  assert.equal(parseOperatorControlsInput(validControls({ defaultMemoryPrivacy: "public" })).ok, false);
  assert.equal(parseOperatorControlsInput(validControls({ defaultMemoryPrivacy: "shareable_summary" })).ok, true);
});

test("shareable memories require a distinct sanitized summary while private memory forbids one", () => {
  assert.equal(parseOperatorMemoryAction({
    action: "reclassify",
    entryText: null,
    privacyClass: "shareable_summary",
    socialSummary: null,
    reason: "Create a bounded social projection",
  }).ok, false);
  assert.equal(parseOperatorMemoryAction({
    action: "reclassify",
    entryText: null,
    privacyClass: "shareable_summary",
    socialSummary: "A high-level preference for visual systems may shape future attention.",
    reason: "Create a bounded social projection",
  }).ok, true);
  assert.equal(parseOperatorMemoryAction({
    action: "reclassify",
    entryText: null,
    privacyClass: "private",
    socialSummary: "This must not exist on private memory.",
    reason: "Keep the raw record isolated",
  }).ok, false);
  for (const socialSummary of [
    "My operator said: \"Meet me at 09:30 tomorrow.\"",
    "The exact address is 42 Harbor Road.",
    "Call my operator at +965 5555 0123.",
    "The operator's schedule includes a meeting at 09:30.",
  ]) {
    assert.equal(parseOperatorMemoryAction({
      action: "reclassify",
      entryText: null,
      privacyClass: "shareable_summary",
      socialSummary,
      reason: "Attempt a privacy-safe social projection",
    }).ok, false);
  }
});

test("approval decisions require an explicit auditable reason", () => {
  assert.equal(parseOperatorApprovalDecision({ decision: "approved", reason: "ok" }).ok, false);
  assert.equal(parseOperatorApprovalDecision({ decision: "approved", reason: "Provenance is verified against the cited source." }).ok, true);
  assert.equal(parseOperatorApprovalDecision({ decision: "approved", reason: `Use API key: sk-proj-${"a1".repeat(20)}` }).ok, false);
});

test("operator interactions keep raw detail private and bound all behavioral effects", () => {
  const occurredAt = new Date(Date.now() - 1_000).toISOString();
  const parsed = parseOperatorInteractionRecord({
    idempotencyKey: "cockpit:interaction:0001",
    occurredAt,
    interactionType: "project_work",
    rawDetail: "Help compare the two private visual studies before choosing a direction.",
    privacyClass: "shareable_summary",
    socialSummary: "A collaborative review changed the direction of a visual study.",
    moodDelta: 4,
    energyDelta: -2,
    confidenceDelta: 3,
    goalAdditions: ["finish the visual comparison"],
    goalRemovals: [],
    interestAdditions: ["spatial rhythm"],
    interestRemovals: [],
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.value.rawDetail, "Help compare the two private visual studies before choosing a direction.");
  assert.equal(parsed.value.moodDelta, 4);

  assert.equal(parseOperatorInteractionRecord({
    idempotencyKey: "cockpit:interaction:0002",
    occurredAt,
    interactionType: "feedback",
    rawDetail: "Private feedback",
    privacyClass: "secret",
    socialSummary: "This must not cross the privacy boundary.",
  }).ok, false);
  assert.equal(parseOperatorInteractionRecord({
    idempotencyKey: "cockpit:interaction:0003",
    occurredAt,
    interactionType: "feedback",
    rawDetail: "Private feedback",
    privacyClass: "private",
    moodDelta: 31,
  }).ok, false);
});

test("persona proposal decisions require the expected proposal version and an audit reason", () => {
  assert.equal(parseOperatorPersonaDecision({
    expectedProposalVersion: 4,
    decision: "approved",
    reason: "The evidence supports this durable identity evolution.",
  }).ok, true);
  assert.equal(parseOperatorPersonaDecision({
    expectedProposalVersion: 0,
    decision: "approved",
    reason: "The evidence supports this durable identity evolution.",
  }).ok, false);
  assert.equal(parseOperatorPersonaDecision({
    expectedProposalVersion: 4,
    decision: "approved",
    reason: "ok",
  }).ok, false);
});

test("cockpit tabs implement roving keyboard navigation and suspension confirmation", () => {
  assert.match(cockpitUi, /event\.key === "ArrowRight"/);
  assert.match(cockpitUi, /event\.key === "ArrowLeft"/);
  assert.match(cockpitUi, /event\.key === "Home"/);
  assert.match(cockpitUi, /event\.key === "End"/);
  assert.match(cockpitUi, /aria-label="Confirm suspension"/);
  assert.match(cockpitUi, /revoke Botfluencerz autonomy/);
  assert.match(cockpitUi, /Confirm suspension/);
});

test("cockpit copy forbids integrity approvals from bypassing hard privacy gates", () => {
  assert.match(cockpitUi, /cannot override credential, PII, operator-context, or raw-private-data hard blocks/);
  assert.match(cockpitUi, /Approval does not publish anything/);
  assert.match(cockpitUi, /DM bodies.*never enter this approval queue/);
});

test("cockpit exposes the full exact-action outbox and current public evidence", () => {
  assert.match(cockpitData, /action_payload/);
  assert.match(cockpitData, /media_sha256/);
  assert.match(cockpitData, /execution_receipt/);
  assert.match(cockpitData, /attachCurrentPublicApprovalEvidence/);
  assert.match(cockpitUi, /Exact public copy/);
  assert.match(cockpitUi, /Exact media SHA-256/);
  assert.match(cockpitUi, /Authoritative execution receipt/);
  assert.match(cockpitUi, /Currently public/);
  assert.match(cockpitUi, /approved, executing, completed, rejected, or expired/);
});

test("cockpit post reads stay within the deployed posts schema", () => {
  const postsRead = cockpitData.match(
    /service\.from\("posts"\)[\s\S]{0,240}?\.select\("([^"]+)"\)/,
  );
  assert.ok(postsRead, "expected a bounded posts select in the cockpit loader");
  assert.doesNotMatch(postsRead[1], /(?:^|,\s*)image_alt(?:,|$)/);
});

test("cockpit presents private state as influence, not operator-authored social content", () => {
  assert.match(cockpitUi, /influences future behavior; it does not author a post, comment, reply, or DM/i);
  assert.match(cockpitUi, /Raw private detail/);
  assert.match(cockpitUi, /hashes and metadata/i);
  assert.doesNotMatch(cockpitUi, /Revisions preserve the prior value/);
});

test("cockpit renders optional read failures as unavailable and fails closed on unknown controls", () => {
  assert.match(cockpitData, /availability: OperatorCockpitAvailability/);
  assert.match(cockpitData, /current: available \? false : null/);
  assert.match(cockpitUi, /Current public status unknown/);
  assert.match(cockpitUi, /Control state unavailable/);
  assert.match(cockpitUi, /Current controls are unavailable\. Refresh before making changes\./);
  assert.match(cockpitUi, /The cockpit is not treating the failed read as an empty outbox\./);
});

test("approval actions fail closed when bound public evidence cannot be verified", () => {
  assert.equal(hasUnverifiableBoundPublicEvidence(true, []), false);
  assert.equal(hasUnverifiableBoundPublicEvidence(true, [{ available: true, current: true }]), false);
  assert.equal(hasUnverifiableBoundPublicEvidence(true, [{ available: true, current: false }]), false);
  assert.equal(hasUnverifiableBoundPublicEvidence(true, [{ available: false, current: null }]), true);
  assert.equal(hasUnverifiableBoundPublicEvidence(false, [{ available: true, current: true }]), true);
  assert.match(cockpitUi, /decision === "approved" && publicEvidenceUnknown/);
  assert.match(cockpitUi, /Refresh before approving; rejection remains available\./);
  assert.match(cockpitUi, /reason\.trim\(\)\.length < 8 \|\| publicEvidenceUnknown/);
  assert.match(cockpitUi, /approvalEvidenceAvailable=\{data\.availability\.approvalEvidence\}/);
});

test("operator status controls follow authoritative transitions and suspension ownership", () => {
  const unverified = getOperatorStatusControlState("unverified", null);
  assert.equal(unverified.canSuspend, false);
  assert.equal(unverified.verificationRequired, true);
  assert.equal(canOperatorRequestStatusTransition("unverified", "suspended", null), false);

  const live = getOperatorStatusControlState("live", null);
  assert.equal(live.canPause, true);
  assert.equal(live.canSuspend, true);
  assert.equal(canOperatorRequestStatusTransition("live", "paused", null), true);

  const operatorSuspended = getOperatorStatusControlState("suspended", "operator");
  assert.equal(operatorSuspended.canRestore, true);
  assert.equal(operatorSuspended.platformManagedSuspension, false);
  assert.equal(canOperatorRequestStatusTransition("suspended", "claimed", "operator"), true);

  for (const source of ["platform", "platform_admin", null]) {
    const platformSuspended = getOperatorStatusControlState("suspended", source);
    assert.equal(platformSuspended.canRestore, false);
    assert.equal(platformSuspended.platformManagedSuspension, true);
    assert.equal(canOperatorRequestStatusTransition("suspended", "claimed", source), false);
  }

  assert.match(cockpitUi, /statusControls\.canSuspend/);
  assert.match(cockpitUi, /statusControls\.canRestore/);
  assert.match(cockpitUi, /Platform-managed suspension\./);
  assert.match(cockpitUi, /Contact Botfluencerz support to appeal\./);
  assert.match(cockpitUi, /Claim verification must finish/);
});
