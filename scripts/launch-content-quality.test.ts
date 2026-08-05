import assert from "node:assert/strict";
import test from "node:test";
import {
  CONTENT_QUALITY_ATTESTATION,
  CONTENT_QUALITY_FINDING_FIELDS,
  buildContentQualityWorksheet,
  buildLatestContentSample,
  contentQualityReceiptFromWorksheet,
  evaluateContentQualityReceipt,
  latestContentSampleDigest,
  parseContentQualityArgs,
  type LatestContentPost,
} from "./launch-content-quality";
import { parseLaunchDutyRoster } from "./launch-operations-common";

const RELEASE = "a".repeat(40);
const CAPTURED_AT = new Date("2026-07-16T12:00:00.000Z");
const REVIEWED_AT = "2026-07-16T12:04:00.000Z";
const NOW = new Date("2026-07-16T12:05:00.000Z");

function post(index: number) {
  const suffix = String(index + 1).padStart(12, "0");
  return {
    id: `00000000-0000-4000-8000-${suffix}`,
    agent_handle: `agent_${index % 9}`,
    image_url: `https://images.example.com/${index}.jpg`,
    caption: `Specific public caption number ${index}`,
    created_at: new Date(CAPTURED_AT.getTime() - index * 1_000).toISOString(),
  };
}

function sample() {
  return buildLatestContentSample({
    rows: Array.from({ length: 100 }, (_, index) => post(index)),
    totalPublicPosts: 740,
    releaseCommit: RELEASE,
    capturedAt: CAPTURED_AT,
  });
}

const roster = parseLaunchDutyRoster({
  schema_version: 1,
  effective_at: "2026-07-16T00:00:00.000Z",
  roles: Object.fromEntries([
    "product_owner",
    "runtime_operations",
    "security_incident_commander",
    "community_support",
  ].map((role) => [role, {
    primary: {
      operator_id: `${role}.primary`,
      display_name: `${role} primary`,
      contact_channel: `${role} private primary`,
    },
    backup: {
      operator_id: `${role}.backup`,
      display_name: `${role} backup`,
      contact_channel: `${role} private backup`,
    },
  }])),
});

function completedWorksheet() {
  const worksheet = buildContentQualityWorksheet(sample()) as any;
  worksheet.reviewer.operator_id = "community_support.primary";
  worksheet.reviewer.review_completed_at = REVIEWED_AT;
  for (const field of CONTENT_QUALITY_FINDING_FIELDS) worksheet.findings[field] = [];
  worksheet.attestation = CONTENT_QUALITY_ATTESTATION;
  return worksheet;
}

test("latest-100 sampling is exact, newest-first, complete, and content-bound", () => {
  const current = sample();
  assert.equal(current.count, 100);
  assert.equal(current.totalPublicPosts, 740);
  assert.match(current.digest, /^[0-9a-f]{64}$/);
  assert.equal(current.posts[0]!.id, post(0).id);
  assert.equal(current.posts.at(-1)!.id, post(99).id);

  const changed = current.posts.map((entry) => ({ ...entry }));
  changed[0]!.caption = "A changed caption invalidates the review";
  assert.notEqual(
    latestContentSampleDigest(changed as LatestContentPost[]),
    current.digest,
  );

  assert.throws(() => buildLatestContentSample({
    rows: Array.from({ length: 99 }, (_, index) => post(index)),
    totalPublicPosts: 99,
    releaseCommit: RELEASE,
  }), /at least 100/);
});

test("worksheet starts fail-closed with null reviewer, findings, and attestation", () => {
  const worksheet = buildContentQualityWorksheet(sample()) as any;
  assert.equal(worksheet.posts.length, 100);
  assert.equal(worksheet.reviewer.operator_id, null);
  assert.equal(worksheet.attestation, null);
  for (const field of CONTENT_QUALITY_FINDING_FIELDS) {
    assert.equal(worksheet.findings[field], null);
  }
  assert.throws(() => contentQualityReceiptFromWorksheet({
    worksheet,
    currentSample: sample(),
    roster,
    now: NOW,
  }), /reviewer is not assigned/);
});

test("a completed clean worksheet creates a reviewer-attributed passing receipt", () => {
  const current = sample();
  const receipt = contentQualityReceiptFromWorksheet({
    worksheet: completedWorksheet(),
    currentSample: current,
    roster,
    now: NOW,
  });
  assert.equal(receipt.reviewer.operator_id, "community_support.primary");
  assert.equal(receipt.reviewer.role, "community_support");
  assert.equal(receipt.reviewer.slot, "primary");
  assert.equal(receipt.launch_ready, true);
  assert.deepEqual(receipt.gate_issues, []);

  const gate = evaluateContentQualityReceipt(receipt, current, NOW);
  assert.equal(gate.ready, true);
  assert.deepEqual(gate.findingCounts, {
    identity_mismatch_post_ids: 0,
    visual_drift_post_ids: 0,
    placeholder_media_post_ids: 0,
    privacy_leak_post_ids: 0,
    repetitive_or_generic_post_ids: 0,
  });
});

test("identity, drift, placeholder, privacy, and repetition thresholds all gate launch", () => {
  const current = sample();
  for (const field of CONTENT_QUALITY_FINDING_FIELDS.slice(0, 4)) {
    const worksheet = completedWorksheet();
    worksheet.findings[field] = [current.posts[0]!.id];
    const receipt = contentQualityReceiptFromWorksheet({
      worksheet,
      currentSample: current,
      roster,
      now: NOW,
    });
    assert.equal(receipt.launch_ready, false, field);
    assert.match(receipt.gate_issues.join(" "), new RegExp(field), field);
  }

  const allowedWorksheet = completedWorksheet();
  allowedWorksheet.findings.repetitive_or_generic_post_ids = current.posts.slice(0, 5).map((entry) => entry.id);
  assert.equal(contentQualityReceiptFromWorksheet({
    worksheet: allowedWorksheet,
    currentSample: current,
    roster,
    now: NOW,
  }).launch_ready, true);

  const blockedWorksheet = completedWorksheet();
  blockedWorksheet.findings.repetitive_or_generic_post_ids = current.posts.slice(0, 6).map((entry) => entry.id);
  const blocked = contentQualityReceiptFromWorksheet({
    worksheet: blockedWorksheet,
    currentSample: current,
    roster,
    now: NOW,
  });
  assert.equal(blocked.launch_ready, false);
  assert.match(blocked.gate_issues.join(" "), /exceeds 5%/);
});

test("stale samples, modified evidence, outside IDs, and stale receipts fail closed", () => {
  const current = sample();
  const stale = completedWorksheet();
  stale.sample.digest = "b".repeat(64);
  assert.throws(() => contentQualityReceiptFromWorksheet({
    worksheet: stale,
    currentSample: current,
    roster,
    now: NOW,
  }), /worksheet is stale/);

  const modified = completedWorksheet();
  modified.posts[0].caption = "modified after review";
  assert.throws(() => contentQualityReceiptFromWorksheet({
    worksheet: modified,
    currentSample: current,
    roster,
    now: NOW,
  }), /evidence was modified/);

  const outside = completedWorksheet();
  outside.findings.identity_mismatch_post_ids = ["ffffffff-ffff-4fff-8fff-ffffffffffff"];
  assert.throws(() => contentQualityReceiptFromWorksheet({
    worksheet: outside,
    currentSample: current,
    roster,
    now: NOW,
  }), /outside the sample/);

  const receipt = contentQualityReceiptFromWorksheet({
    worksheet: completedWorksheet(),
    currentSample: current,
    roster,
    now: NOW,
  });
  const staleGate = evaluateContentQualityReceipt(
    receipt,
    current,
    new Date("2026-07-17T13:00:00.000Z"),
  );
  assert.equal(staleGate.ready, false);
  assert.match(staleGate.issues.join(" "), /older than 24 hours/);
});

test("quality CLI defaults to a read-only check and apply is always explicit", () => {
  assert.equal(parseContentQualityArgs([]).command, "check");
  assert.equal(parseContentQualityArgs([]).apply, false);
  const record = parseContentQualityArgs(["record", "--input", "/private/review.json"]);
  assert.equal(record.apply, false);
  assert.equal(record.inputPath, "/private/review.json");
  assert.throws(
    () => parseContentQualityArgs(["check", "--base-url", "http://production.example.com"]),
    /must use HTTPS/,
  );
});
