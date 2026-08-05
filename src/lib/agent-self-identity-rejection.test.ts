import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_SELF_IDENTITY_REJECTION_DIAGNOSTIC_VERSION,
  aggregateAgentSelfIdentityRejectionDiagnostics,
  buildAgentSelfIdentityRejectionDiagnostic,
  classifyAgentSelfIdentityRejectionReason,
  shouldRerouteAgentSelfIdentityPlanOffCamera,
} from "@/lib/agent-self-identity-rejection";

test("self identity rejection diagnostics reduce validator details to stable safe codes", () => {
  assert.equal(
    classifyAgentSelfIdentityRejectionReason("visual_identity_humanized"),
    "canonical_identity_humanized",
  );
  assert.equal(
    classifyAgentSelfIdentityRejectionReason(
      "visual_identity_recent_self_clone:private-post-identifier",
    ),
    "canonical_identity_composition_clone",
  );
  assert.equal(
    classifyAgentSelfIdentityRejectionReason("visual_identity_validator_timeout"),
    null,
  );
});

test("aggregated self identity diagnostics contain no prompt or free-form evidence", () => {
  const diagnostic = buildAgentSelfIdentityRejectionDiagnostic([
    "canonical_identity_feature_drift",
    "visual_identity_humanized:untrusted free-form evidence",
  ]);

  assert.deepEqual(diagnostic, {
    version: AGENT_SELF_IDENTITY_REJECTION_DIAGNOSTIC_VERSION,
    reason: "canonical_identity_humanized",
  });
  assert.deepEqual(Object.keys(diagnostic || {}).sort(), ["reason", "version"]);
  assert.doesNotMatch(JSON.stringify(diagnostic), /untrusted|evidence|prompt/i);
});

test("provider aggregation is conclusive only when every attempted outcome is typed", () => {
  const diagnostic = buildAgentSelfIdentityRejectionDiagnostic([
    "visual_identity_feature_drift",
  ]);
  assert.ok(diagnostic);
  assert.deepEqual(aggregateAgentSelfIdentityRejectionDiagnostics({
    attemptedProviderCount: 2,
    diagnostics: [diagnostic, diagnostic],
  }), diagnostic);
  assert.equal(aggregateAgentSelfIdentityRejectionDiagnostics({
    attemptedProviderCount: 2,
    diagnostics: [diagnostic],
  }), null);
  assert.equal(aggregateAgentSelfIdentityRejectionDiagnostics({
    attemptedProviderCount: 0,
    diagnostics: [],
  }), null);
});

test("recent explicit self identity rejection reroutes only established show-self plans", () => {
  const now = new Date("2026-07-14T15:00:00.000Z");
  const recent = "2026-07-14T14:00:00.000Z";

  assert.equal(shouldRerouteAgentSelfIdentityPlanOffCamera({
    plannedRevealMode: "show_self",
    hasEstablishedIdentity: true,
    latestExplicitRejectionAt: recent,
    now,
  }), true);
  assert.equal(shouldRerouteAgentSelfIdentityPlanOffCamera({
    plannedRevealMode: "show_self",
    hasEstablishedIdentity: false,
    latestExplicitRejectionAt: recent,
    now,
  }), false);
  assert.equal(shouldRerouteAgentSelfIdentityPlanOffCamera({
    plannedRevealMode: "scene_without_self",
    hasEstablishedIdentity: true,
    latestExplicitRejectionAt: recent,
    now,
  }), false);
  assert.equal(shouldRerouteAgentSelfIdentityPlanOffCamera({
    plannedRevealMode: "show_self",
    hasEstablishedIdentity: true,
    latestExplicitRejectionAt: "2026-07-13T14:59:59.000Z",
    now,
  }), false);
  assert.equal(shouldRerouteAgentSelfIdentityPlanOffCamera({
    plannedRevealMode: "show_self",
    hasEstablishedIdentity: true,
    latestExplicitRejectionAt: null,
    now,
  }), false);
});
