import assert from "node:assert/strict";
import test from "node:test";
import { supportDeletionReadinessState } from "./support-deletion-readiness";

const base = {
  kind: "account_deletion" as const,
  status: "approved",
  blockerCount: 0,
  targetResolvable: true,
  publicTargetPresent: true,
  authPrincipalPresent: true,
  redactionEvidenceRecorded: false,
  redactionEvidenceVerified: false,
  metadataMatchesEvidence: false,
};

test("readiness distinguishes pre-delete, Auth-only remainder, ready-to-complete, and proven completion", () => {
  assert.equal(supportDeletionReadinessState(base).state, "pre_delete_ready");
  assert.equal(supportDeletionReadinessState({
    ...base,
    publicTargetPresent: false,
    redactionEvidenceRecorded: true,
    metadataMatchesEvidence: true,
  }).state, "auth_principal_deletion_required");
  assert.equal(supportDeletionReadinessState({
    ...base,
    publicTargetPresent: false,
    authPrincipalPresent: false,
    redactionEvidenceRecorded: true,
    metadataMatchesEvidence: true,
  }).state, "ready_to_complete");
  assert.equal(supportDeletionReadinessState({
    ...base,
    status: "completed",
    publicTargetPresent: false,
    authPrincipalPresent: null,
    redactionEvidenceRecorded: true,
    redactionEvidenceVerified: true,
    metadataMatchesEvidence: true,
  }).state, "completed_proven");
});

test("a missing target or retained FK blocker never reports pre-delete readiness", () => {
  assert.equal(supportDeletionReadinessState({ ...base, blockerCount: 1 }).databaseDeleteReady, false);
  assert.equal(supportDeletionReadinessState({
    ...base,
    targetResolvable: false,
    publicTargetPresent: false,
  }).databaseDeleteReady, false);
});

test("a partial deletion never authorizes Auth deletion before approval", () => {
  const result = supportDeletionReadinessState({
    ...base,
    status: "in_review",
    publicTargetPresent: false,
    redactionEvidenceRecorded: true,
    metadataMatchesEvidence: true,
  });
  assert.equal(result.authPrincipalDeletionRequired, false);
  assert.equal(result.state, "not_ready");
});
