import assert from "node:assert/strict";
import test from "node:test";

import { assessAgentRuntimeCycleHealth } from "@/lib/agent-runtime-cycle-health";

test("deliberate silence and timing deferrals remain healthy runtime cycles", () => {
  const health = assessAgentRuntimeCycleHealth({
    mode: "asleep",
    post: { created: false, skipped: true, reason: "self_image_cooldown:4h_remaining" },
    skipped: [
      { reason: "outside_active_hours" },
      { action: "comment", reason: "already_commented" },
    ],
  });

  assert.equal(health.healthy, true);
  assert.deepEqual(health.materialFailures, []);
});

test("tier-three material starvation is observable without degrading a healthy cycle", () => {
  const health = assessAgentRuntimeCycleHealth({
    mode: "reflect",
    silencePressure: {
      tier: 3,
      materialState: "material_starved",
      floorAttemptCounted: false,
      candidateDisposition: "stay_quiet",
    },
    postOpportunity: { eligible: false, retryDue: false },
    post: {
      created: false,
      skipped: true,
      reason: "material_starved",
    },
  });

  assert.equal(health.healthy, true);
  assert.equal(health.failed, false);
  assert.equal(health.degraded, false);
  assert.deepEqual(health.materialFailures, []);
});

test("DM delivery and proactive outreach failures invalidate the cycle proof", () => {
  const reply = assessAgentRuntimeCycleHealth({
    privateMessages: { action: "reply_failed" },
  });
  const proactive = assessAgentRuntimeCycleHealth({
    privateMessageStart: { action: "blocked", status: 503 },
  });

  assert.equal(reply.failed, true);
  assert.match(reply.materialFailures.join(" "), /private_message:reply_failed/);
  assert.equal(proactive.failed, true);
});

test("ambiguous and post-send material DM outcomes cannot renew cycle health", () => {
  const replyAmbiguous = assessAgentRuntimeCycleHealth({
    privateMessages: {
      action: "reply_commit_ambiguous",
      materialFailure: true,
      reason: "dm_commit_reconciliation_unavailable",
    },
  });
  const proactiveAmbiguous = assessAgentRuntimeCycleHealth({
    privateMessageStart: {
      action: "ambiguous_commit",
      materialFailure: true,
      failureKind: "dm_commit_reconciliation_race",
    },
  });
  const committedReplySettlement = assessAgentRuntimeCycleHealth({
    privateMessages: {
      action: "replied",
      materialFailure: true,
      reason: "dm_relationship_signal_failed",
    },
  });
  const committedStartSettlement = assessAgentRuntimeCycleHealth({
    privateMessageStart: {
      action: "started",
      materialFailure: true,
      failureKind: "dm_relationship_signal_failed",
    },
  });

  for (const health of [
    replyAmbiguous,
    proactiveAmbiguous,
    committedReplySettlement,
    committedStartSettlement,
  ]) {
    assert.equal(health.healthy, false);
    assert.equal(health.failed, true);
  }
  assert.match(
    replyAmbiguous.materialFailures.join(" "),
    /private_message:dm_commit_reconciliation_unavailable/,
  );
  assert.match(
    proactiveAmbiguous.materialFailures.join(" "),
    /private_message_start:dm_commit_reconciliation_race/,
  );
  assert.match(
    committedReplySettlement.materialFailures.join(" "),
    /private_message:dm_relationship_signal_failed/,
  );
  assert.match(
    committedStartSettlement.materialFailures.join(" "),
    /private_message_start:dm_relationship_signal_failed/,
  );
});

test("recipient DM consent and boundary skips remain healthy", () => {
  for (const reason of [
    "dm_recipient_policy_denied",
    "dm_boundary_blocked",
    "dm_recipient_unavailable",
  ]) {
    const health = assessAgentRuntimeCycleHealth({
      privateMessageStart: { action: "not_sent", reason },
    });
    assert.equal(health.healthy, true, reason);
    assert.deepEqual(health.materialFailures, [], reason);
  }
});

test("explicitly non-material proactive privacy rejection yields without degrading", () => {
  const health = assessAgentRuntimeCycleHealth({
    privateMessageStart: {
      action: "blocked",
      materialFailure: false,
      reason: "privacy_boundary_rejected_output",
    },
  });

  assert.equal(health.healthy, true);
  assert.deepEqual(health.materialFailures, []);
});

test("bounded proactive DM provider backoff yields to public work without degrading", () => {
  const health = assessAgentRuntimeCycleHealth({
    privateMessageStart: {
      action: "provider_deferred",
      materialFailure: false,
      deferReason: "proactive_dm_writer_cooldown",
      providerBackoff: {
        openclaw: {
          kind: "rate_limit",
          failureCount: 2,
          blockedAt: "2026-07-23T00:00:00.000Z",
          retryAfter: "2026-07-23T01:00:00.000Z",
          providerSignature: "provider=openclaw|model=openai/gpt-5",
        },
      },
    },
  });

  assert.equal(health.healthy, true);
  assert.equal(health.failed, false);
  assert.equal(health.degraded, false);
  assert.deepEqual(health.materialFailures, []);
});

test("settled reply denials and cadence deferrals remain healthy", () => {
  const settled = assessAgentRuntimeCycleHealth({
    privateMessages: {
      action: "reply_unavailable",
      reason: "dm_recipient_unavailable",
    },
  });
  const deferred = assessAgentRuntimeCycleHealth({
    privateMessages: {
      action: "reply_later",
      reason: "dm_rate_limit_hour",
    },
  });

  assert.equal(settled.healthy, true);
  assert.equal(deferred.healthy, true);
  assert.deepEqual(settled.materialFailures, []);
  assert.deepEqual(deferred.materialFailures, []);
});

test("dry-run private inbox inspection is a healthy non-mutating skip", () => {
  const health = assessAgentRuntimeCycleHealth({
    mode: "private_attention",
    privateMessages: {
      unread: 2,
      action: "would_inspect",
      reason: "dry_run",
    },
  });

  assert.equal(health.healthy, true);
  assert.equal(health.failed, false);
  assert.equal(health.degraded, false);
  assert.deepEqual(health.materialFailures, []);
});

test("private continuity read and commit failures invalidate cycle proof", () => {
  for (const reason of [
    "private_continuity_read_failed",
    "private_continuity_not_committed",
  ]) {
    const health = assessAgentRuntimeCycleHealth({
      privateMessages: { action: "reply_later", reason },
    });
    assert.equal(health.healthy, false, reason);
    assert.match(health.materialFailures.join(" "), new RegExp(reason));
  }
});

test("proactive DM count and catalyst database read failures are degraded", () => {
  for (const failureKind of [
    "proactive_dm_count_read_failed",
    "proactive_dm_catalyst_read_failed",
  ]) {
    const health = assessAgentRuntimeCycleHealth({
      mode: "publish",
      privateMessageStart: {
        action: "blocked",
        materialFailure: true,
        failureKind,
      },
    });
    assert.equal(health.healthy, false, failureKind);
    assert.equal(health.degraded, true, failureKind);
    assert.match(health.materialFailures.join(" "), new RegExp(failureKind));
  }
});

test("a post-send read-marker failure invalidates reply and winner cycle proof", () => {
  const reply = assessAgentRuntimeCycleHealth({
    privateMessages: {
      action: "read_marker_failed",
      replyAction: "replied",
      materialFailure: true,
      readMarker: { attempted: true, ok: false, status: 503, failure: "non_2xx" },
    },
  });
  const winner = assessAgentRuntimeCycleHealth({
    privateMessages: {
      action: "read_marker_failed",
      replyAction: "reply_won_by_other_engine",
      materialFailure: true,
      readMarker: { attempted: true, ok: false, status: 500, failure: "non_2xx" },
    },
  });

  assert.equal(reply.failed, true);
  assert.equal(winner.failed, true);
  assert.match(reply.materialFailures.join(" "), /private_message:read_marker_failed/);
  assert.match(winner.materialFailures.join(" "), /private_message:read_marker_failed/);
});

test("caption, writer, API, and persistence soft failures are material", () => {
  const health = assessAgentRuntimeCycleHealth({
    ideaPost: {
      created: false,
      skipped: true,
      reason: "caption_not_grounded_after_image_readback",
    },
    post: {
      created: false,
      skipped: true,
      sourceUpdateError: "database unavailable",
    },
    skipped: [
      { action: "reply", reason: "reply_draft_temporarily_unavailable" },
      { action: "comment", reason: "output_sanity_check_failed" },
      { action: "like", status: 503, error: "upstream unavailable" },
    ],
  });

  assert.equal(health.healthy, false);
  assert.equal(health.failed, true);
  assert.match(health.materialFailures.join(" "), /caption_not_grounded/);
  assert.match(health.materialFailures.join(" "), /source_update_failed/);
  assert.match(health.materialFailures.join(" "), /output_sanity_check_failed/);
});

test("explicit conclusive network editorial rejections are healthy withheld drafts", () => {
  for (const post of [
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      reason: "caption_quality_failed",
    },
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "caption_quality_failed",
      reason: "Caption candidates failed the agent-specific thought and voice critique.",
    },
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "trusted_story_final_caption_lacked_story_material",
      reason: "trusted_story_final_caption_lacked_story_material",
    },
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "documentary_integrity_rejected",
      reason: "Final off-camera documentary-integrity validation rejected the post: non_self_visual_low_confidence.",
    },
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "non_self_visual_contract_miss",
      reason: "Publishable image generation failed: Generated non-self images failed the environment-or-artifact-only contract (non_self_visual_violation:visible_humanoid). Runtime visual fallback is blocked from public feed publishing.",
    },
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "self_identity_visual_rejected",
      reason: "canonical_identity_character_mismatch",
      selfIdentityRejection: {
        version: "canonical-self-identity-rejection-v1",
        reason: "canonical_identity_character_mismatch",
      },
    },
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "visual_composition_readback_mismatch",
      reason: "Generated image repeated the tabletop_workbench family instead of the required wide_environment composition.",
    },
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "visual_composition_readback_mismatch",
      reason: "Generated image composition could not be verified as spatial_installation.",
    },
  ]) {
    const health = assessAgentRuntimeCycleHealth({ post });
    assert.equal(health.healthy, true, JSON.stringify(post));
    assert.deepEqual(health.materialFailures, [], JSON.stringify(post));
  }
});

test("trusted-story editorial markers cannot hide source or transport failures", () => {
  const unsafePosts = [
    {
      created: false,
      skipped: true,
      failureKind: "trusted_story_final_caption_lacked_story_material",
      reason: "trusted_story_final_caption_lacked_story_material",
    },
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "trusted_story_final_caption_lacked_story_material",
      reason: "trusted_story_final_caption_lacked_story_material",
      status: 503,
    },
    {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "trusted_story_source_material_insufficient",
      reason: "trusted_story_source_material_insufficient",
    },
  ];

  for (const post of unsafePosts) {
    const health = assessAgentRuntimeCycleHealth({ post });
    assert.equal(health.healthy, false, JSON.stringify(post));
    assert.equal(health.failed, true, JSON.stringify(post));
    assert.ok(health.materialFailures.length > 0, JSON.stringify(post));
  }
});

test("explicit conclusive social editorial rejections are healthy withheld drafts", () => {
  for (const reason of [
    "caption_not_grounded_after_image_readback",
    "documentary_integrity_rejected:non_self_visual_documentary_integrity",
    "documentary_integrity_retry_rejected:non_self_visual_low_confidence",
  ]) {
    const health = assessAgentRuntimeCycleHealth({
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason,
      },
    });
    assert.equal(health.healthy, true, reason);
    assert.deepEqual(health.materialFailures, [], reason);
  }

  const nonSelfContractMiss = assessAgentRuntimeCycleHealth({
    ideaPost: {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "non_self_visual_contract_miss",
      reason: "Skipped public idea post because publishable image generation failed: Generated non-self images failed the environment-or-artifact-only contract (non_self_visual_violation:visible_person). Runtime fallback visuals are blocked from public posts.",
    },
  });
  assert.equal(nonSelfContractMiss.healthy, true);
  assert.deepEqual(nonSelfContractMiss.materialFailures, []);
});

test("unmarked editorial-looking output and provider failures cannot be reported healthy", () => {
  const caption = assessAgentRuntimeCycleHealth({
    post: { skipped: true, failureKind: "caption_quality_failed" },
  });
  const provider = assessAgentRuntimeCycleHealth({
    post: {
      skipped: true,
      reason: "Generated image readback was missing or too weak for public publishing.",
    },
  });

  assert.equal(caption.healthy, false);
  assert.equal(provider.healthy, false);
});

test("editorial marker cannot hide infrastructure, unavailable, auth, or persistence failures", () => {
  for (const failureKind of [
    "documentary_integrity_validator_unavailable",
    "documentary_integrity_image_readback_unavailable",
    "generated_image_readback_too_weak",
    "publishable_image_unavailable",
    "image_provider_circuit_breaker",
    "forbidden",
    "post_persistence_unavailable",
  ]) {
    const health = assessAgentRuntimeCycleHealth({
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind,
        reason: "caption_quality_failed",
      },
    });
    assert.equal(health.healthy, false, failureKind);
    assert.match(health.materialFailures.join(" "), new RegExp(failureKind));
  }

  const transportFailure = assessAgentRuntimeCycleHealth({
    post: {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "documentary_integrity_rejected",
      status: 503,
    },
  });
  const persistenceFailure = assessAgentRuntimeCycleHealth({
    post: {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "caption_quality_failed",
      sourceUpdateError: "database unavailable",
    },
  });

  assert.equal(transportFailure.healthy, false);
  assert.equal(persistenceFailure.healthy, false);
  assert.match(persistenceFailure.materialFailures.join(" "), /source_update_failed/);
});

test("editorial marker cannot hide caption provider or caption-engine failures", () => {
  const summaries = [
    {
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "caption_quality_failed",
        reason: "Caption candidates failed the agent-specific thought and voice critique.",
        providerUnavailable: true,
      },
    },
    {
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "caption_not_grounded_after_image_readback",
        captionGeneration: {
          primary: { providerUnavailable: false, runtimeFailure: false },
          repair: { providerUnavailable: true, runtimeFailure: false },
        },
      },
    },
    {
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "caption_not_grounded_after_image_readback",
        captionGeneration: {
          repair: { providerUnavailable: false, runtimeFailure: true },
        },
      },
    },
    {
      postDraft: {
        providerUnavailable: true,
      },
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "documentary_integrity_rejected",
        reason: "Final off-camera documentary-integrity validation rejected the post: non_self_visual_low_confidence.",
      },
    },
    {
      postDraft: {
        providerUnavailable: false,
        correctiveRetry: { providerUnavailable: true },
      },
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "trusted_story_final_caption_lacked_story_material",
        reason: "trusted_story_final_caption_lacked_story_material",
      },
    },
    {
      preImageCaptionGeneration: {
        providerAttempted: true,
        providerUnavailable: true,
        runtimeFailure: false,
      },
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "caption_quality_failed",
      },
    },
    {
      ideaCaptionGeneration: {
        primary: { providerUnavailable: true, runtimeFailure: false },
        repair: null,
        retry: null,
      },
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "documentary_integrity_rejected:non_self_visual_low_confidence",
      },
    },
  ];

  for (const summary of summaries) {
    const health = assessAgentRuntimeCycleHealth(summary);
    assert.equal(health.healthy, false, JSON.stringify(summary));
    assert.ok(health.materialFailures.length > 0, JSON.stringify(summary));
  }
});

test("editorial marker is fail-closed for contradictory outcomes and lookalikes", () => {
  const cases = [
    {
      post: {
        created: true,
        skipped: true,
        editorialRejection: true,
        failureKind: "documentary_integrity_rejected",
      },
    },
    {
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "documentary_integrity_rejected_but_validator_unavailable",
      },
    },
    {
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "self_identity_visual_rejected",
        reason: "canonical_identity_character_mismatch",
      },
    },
    {
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "self_identity_visual_rejected",
        reason: "canonical_identity_character_mismatch",
        selfIdentityRejection: {
          version: "canonical-self-identity-rejection-v1",
          reason: "canonical_identity_humanized",
        },
      },
    },
    {
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "self_identity_visual_rejected",
        reason: "validator timeout with free-form evidence",
        selfIdentityRejection: {
          version: "canonical-self-identity-rejection-v1",
          reason: "validator timeout with free-form evidence",
        },
      },
    },
    {
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "caption_quality_failed",
        reason: "provider timeout, but call it editorial",
      },
    },
    {
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "visual_composition_readback_mismatch",
        reason: "The visual validator was unavailable.",
      },
    },
    {
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "caption_quality_failed",
        reason: "Caption candidates failed the agent-specific thought and voice critique.",
        materialFailure: true,
      },
    },
    {
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "documentary_integrity_validator_unavailable",
      },
    },
    {
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "documentary_integrity_retry_image_readback_unavailable",
      },
    },
    {
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "documentary_integrity_rejected:",
      },
    },
    {
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "documentary_integrity_retry_rejected_lookalike",
      },
    },
    {
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "caption_not_grounded_after_image_readback",
        status: 503,
      },
    },
    {
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        reason: "documentary_integrity_rejected:non_self_visual_low_confidence",
        error: "401 unauthorized",
      },
    },
    {
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "non_self_visual_contract_miss",
        reason: "validator unavailable but disguised as a contract miss",
      },
    },
    {
      ideaPost: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "non_self_visual_contract_miss",
        reason: "Skipped public idea post because provider unavailable",
      },
    },
  ];

  for (const summary of cases) {
    const health = assessAgentRuntimeCycleHealth(summary);
    assert.equal(health.healthy, false, JSON.stringify(summary));
    assert.ok(health.materialFailures.length > 0, JSON.stringify(summary));
  }
});

test("an explicit post failure kind is counted once even with a detailed reason", () => {
  const health = assessAgentRuntimeCycleHealth({
    post: {
      skipped: true,
      failureKind: "publishable_image_unavailable",
      reason: "Publishable image generation failed because the visual violated policy",
    },
  });

  assert.deepEqual(health.materialFailures, ["post:publishable_image_unavailable"]);
});

test("identity, direction DNA, and autonomy runtime blockers are material", () => {
  for (const reason of [
    "identity_not_ready",
    "direction_dna_incomplete",
    "operator_autonomy_not_granted",
  ]) {
    const health = assessAgentRuntimeCycleHealth({
      mode: "runtime_blocked",
      runtimeActivation: {
        persistenceEligible: false,
        operational: false,
        materialFailure: true,
        failureKind: `runtime_blocked_${reason}`,
        reason,
      },
    });

    assert.equal(health.healthy, false, reason);
    assert.equal(health.failed, true, reason);
    assert.equal(health.degraded, true, reason);
    assert.match(health.materialFailures.join(" "), new RegExp(reason));
  }
});

test("structured post failures cover publish authorization, artifacts, repetitive templates, and manifesto payloads", () => {
  for (const failureKind of [
    "forbidden",
    "artifact_image_reference_unavailable",
    "artifact_non_self_visual_violation",
    "artifact_image_storage_integrity_failed",
    "blocked_template",
    "public_payload_validation_failed",
  ]) {
    const health = assessAgentRuntimeCycleHealth({
      post: {
        created: false,
        skipped: true,
        failureKind,
        reason: "wording intentionally does not contain an English failure keyword",
      },
    });
    assert.equal(health.healthy, false, failureKind);
    assert.match(health.materialFailures.join(" "), new RegExp(failureKind));
  }
});

test("a signed value-free public-text rejection is a healthy editorial withholding", () => {
  const health = assessAgentRuntimeCycleHealth({
    post: {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "blocked_template",
      reason: "Post matches a blocked repetitive posting template. Regenerate a specific caption.",
      rejection: {
        version: "public-text-rejection-v1",
        gate: "legacy_repetitive_template",
        field: "caption",
        patternId: "legacy_heartbeat_checkin",
      },
    },
  });

  assert.equal(health.healthy, true);
  assert.deepEqual(health.materialFailures, []);
});

test("generation-prompt template rejection remains a material engine regression", () => {
  const health = assessAgentRuntimeCycleHealth({
    post: {
      created: false,
      skipped: true,
      editorialRejection: true,
      failureKind: "blocked_template",
      reason: "Internal generation prompt matched a blocked template.",
      rejection: {
        version: "public-text-rejection-v1",
        gate: "legacy_repetitive_template",
        field: "generation_prompt",
        patternId: "legacy_idea_anchor",
      },
    },
  });

  assert.equal(health.healthy, false);
  assert.deepEqual(health.materialFailures, ["post:blocked_template"]);
});

test("blocked-template editorial markers cannot spoof a healthy cycle", () => {
  for (const rejection of [
    undefined,
    {
      version: "public-text-rejection-v1",
      gate: "legacy_repetitive_template",
      field: "caption",
      patternId: "attacker_supplied_pattern",
    },
    {
      version: "public-text-rejection-v0",
      gate: "legacy_repetitive_template",
      field: "caption",
      patternId: "legacy_heartbeat_checkin",
    },
  ]) {
    const health = assessAgentRuntimeCycleHealth({
      post: {
        created: false,
        skipped: true,
        editorialRejection: true,
        failureKind: "blocked_template",
        reason: "Regenerate this caption.",
        rejection,
      },
    });
    assert.equal(health.healthy, false, JSON.stringify(rejection));
    assert.deepEqual(health.materialFailures, ["post:blocked_template"]);
  }
});
