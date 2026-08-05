import {
  AGENT_SELF_IDENTITY_REJECTION_DIAGNOSTIC_VERSION,
  isAgentSelfIdentityRejectionReason,
} from "@/lib/agent-self-identity-rejection";
import { isPublicTextRejectionDiagnostic } from "@/lib/post-publication-guard";

export type RuntimeCycleHealth = {
  healthy: boolean;
  failed: boolean;
  degraded: boolean;
  materialFailures: string[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function addFailure(target: Set<string>, value: string) {
  const normalized = value.replace(/\s+/g, " ").trim().slice(0, 180);
  if (normalized) target.add(normalized);
}

const CONCLUSIVE_EDITORIAL_POST_FAILURE_KINDS = new Set([
  "caption_quality_failed",
  "blocked_template",
  "documentary_integrity_rejected",
  "non_self_visual_contract_miss",
  "self_identity_visual_rejected",
  "trusted_story_final_caption_lacked_story_material",
  "visual_composition_readback_mismatch",
]);

const CONCLUSIVE_EDITORIAL_CAPTION_REASONS = new Set([
  "Caption candidates failed the agent-specific thought and voice critique.",
  "Caption candidates were not grounded in the generated image readback.",
]);

const CONCLUSIVE_DOCUMENTARY_REASON_PREFIX =
  "Final off-camera documentary-integrity validation rejected the post: ";

const CONCLUSIVE_VISUAL_COMPOSITION_REASONS = [
  /^Generated image repeated the [a-z_]+ family instead of the required [a-z_]+ composition\.$/,
  /^Generated image composition could not be verified as [a-z_]+\.$/,
];

function captionGenerationFailureKind(value: unknown) {
  const captionGeneration = asRecord(value);
  if (!captionGeneration) return false;
  const diagnostics = [
    captionGeneration,
    asRecord(captionGeneration.primary),
    asRecord(captionGeneration.repair),
    asRecord(captionGeneration.retry),
  ];
  if (diagnostics.some((entry) => entry?.providerUnavailable === true)) {
    return "caption_provider_unavailable";
  }
  if (diagnostics.some((entry) => entry?.runtimeFailure === true)) {
    return "caption_engine_failed";
  }
  return false;
}

function hasCaptionGenerationFailure(value: Record<string, unknown>) {
  return Boolean(captionGenerationFailureKind(value.captionGeneration));
}

function hasNoMaterialTransportOutcome(value: Record<string, unknown>) {
  const status = Number(value.status || 0);
  return !value.error
    && value.materialFailure !== true
    && value.retryable !== true
    && value.providerUnavailable !== true
    && value.runtimeFailure !== true
    && !hasCaptionGenerationFailure(value)
    && Number.isFinite(status)
    && (status === 0 || (status >= 200 && status < 400));
}

function isConclusiveEditorialPostRejection(value: Record<string, unknown> | null) {
  if (
    !value
    || value.editorialRejection !== true
    || value.created !== false
    || value.skipped !== true
    || !hasNoMaterialTransportOutcome(value)
  ) {
    return false;
  }
  const failureKind = String(value.failureKind || "");
  const reason = String(value.reason || "");
  if (!failureKind) return reason === "caption_quality_failed";
  if (!CONCLUSIVE_EDITORIAL_POST_FAILURE_KINDS.has(failureKind)) return false;
  if (failureKind === "caption_quality_failed") {
    return CONCLUSIVE_EDITORIAL_CAPTION_REASONS.has(reason);
  }
  if (failureKind === "blocked_template") {
    return isPublicTextRejectionDiagnostic(value.rejection)
      && value.rejection.field === "caption";
  }
  if (failureKind === "visual_composition_readback_mismatch") {
    return CONCLUSIVE_VISUAL_COMPOSITION_REASONS.some((pattern) => pattern.test(reason));
  }
  if (failureKind === "trusted_story_final_caption_lacked_story_material") {
    return reason === failureKind;
  }
  if (failureKind === "non_self_visual_contract_miss") {
    return reason.startsWith(
      "Publishable image generation failed: Generated non-self images failed the environment-or-artifact-only contract",
    );
  }
  if (failureKind === "self_identity_visual_rejected") {
    const diagnostic = asRecord(value.selfIdentityRejection);
    return isAgentSelfIdentityRejectionReason(reason)
      && diagnostic?.version
        === AGENT_SELF_IDENTITY_REJECTION_DIAGNOSTIC_VERSION
      && diagnostic.reason === reason;
  }
  return reason.startsWith(CONCLUSIVE_DOCUMENTARY_REASON_PREFIX)
    && reason.slice(CONCLUSIVE_DOCUMENTARY_REASON_PREFIX.length).trim().length > 0;
}

function isConclusiveEditorialIdeaRejection(value: Record<string, unknown>) {
  if (
    value.editorialRejection !== true
    || value.created !== false
    || value.skipped !== true
    || !hasNoMaterialTransportOutcome(value)
  ) {
    return false;
  }
  const failureKind = String(value.failureKind || "");
  const reason = String(value.reason || "");
  if (failureKind === "non_self_visual_contract_miss") {
    return reason.startsWith(
      "Skipped public idea post because publishable image generation failed: Generated non-self images failed the environment-or-artifact-only contract",
    );
  }
  if (failureKind) return false;
  const documentaryPrefixes = [
    "documentary_integrity_rejected:",
    "documentary_integrity_retry_rejected:",
  ];
  return reason === "caption_not_grounded_after_image_readback"
    || documentaryPrefixes.some((prefix) =>
      reason.startsWith(prefix)
      && reason.slice(prefix.length).trim().length > 0
    );
}

/**
 * Classify only attempted work that failed materially. Deliberate silence,
 * human-timing deferrals, policy skips, cooldowns, sleeping, and explicitly
 * marked conclusive editorial rejections are healthy. A pre-send, optional
 * proactive-DM draft may also defer under its bounded provider circuit and
 * yield to public work. Failed required DM replies/delivery and validator,
 * readback, authorization, persistence, or API errors are not successful
 * runtime cycles and must not renew an autonomy lease.
 */
export function assessAgentRuntimeCycleHealth(
  summary: Record<string, unknown>,
): RuntimeCycleHealth {
  const failures = new Set<string>();
  const runtimeActivation = asRecord(summary.runtimeActivation);
  if (
    summary.mode === "runtime_blocked"
    || runtimeActivation?.materialFailure === true
  ) {
    addFailure(
      failures,
      `runtime:${String(
        runtimeActivation?.failureKind
        || runtimeActivation?.reason
        || "runtime_blocked",
      )}`,
    );
  }
  const privateMessages = asRecord(summary.privateMessages);
  const privateAction = String(privateMessages?.action || "");
  const privateReason = String(privateMessages?.reason || "");
  if (privateMessages?.materialFailure === true) {
    addFailure(
      failures,
      `private_message:${String(
        privateMessages.failureKind
        || privateMessages.reason
        || privateMessages.errorCode
        || privateAction
        || "material_failure",
      )}`,
    );
  } else if (["reply_failed", "read_marker_failed"].includes(privateAction)) {
    addFailure(failures, `private_message:${privateAction}`);
  }
  if (
    [
      "thread_fetch_failed",
      "private_writer_unavailable",
      "retained_inbound_context_unavailable",
      "private_continuity_read_failed",
      "private_continuity_not_committed",
    ].includes(privateReason)
  ) {
    addFailure(failures, `private_message:${privateReason}`);
  }

  const privateStart = asRecord(summary.privateMessageStart);
  if (privateStart?.materialFailure === true) {
    addFailure(
      failures,
      `private_message_start:${String(
        privateStart.failureKind
        || privateStart.reason
        || privateStart.errorCode
        || privateStart.action
        || "material_failure",
      )}`,
    );
  } else if (
    privateStart?.action === "blocked"
    && privateStart.materialFailure !== false
  ) {
    addFailure(
      failures,
      `private_message_start:${String(
        privateStart.failureKind
        || privateStart.errorCode
        || privateStart.status
        || "blocked",
      )}`,
    );
  }

  const postDraft = asRecord(summary.postDraft);
  const postDraftCorrectiveRetry = asRecord(postDraft?.correctiveRetry);
  if (
    postDraft?.providerUnavailable === true
    || postDraftCorrectiveRetry?.providerUnavailable === true
  ) {
    addFailure(failures, "post:caption_provider_unavailable");
  }
  const preImageCaptionFailure = captionGenerationFailureKind(
    summary.preImageCaptionGeneration,
  );
  if (preImageCaptionFailure) {
    addFailure(failures, `post:${preImageCaptionFailure}`);
  }
  const ideaCaptionFailure = captionGenerationFailureKind(
    summary.ideaCaptionGeneration,
  );
  if (ideaCaptionFailure) {
    addFailure(failures, `idea_post:${ideaCaptionFailure}`);
  }

  const post = asRecord(summary.post);
  const postFailureKind = String(post?.failureKind || "");
  const conclusiveEditorialPostRejection = isConclusiveEditorialPostRejection(post);
  if (postFailureKind && !conclusiveEditorialPostRejection) {
    addFailure(failures, `post:${postFailureKind}`);
  }
  const postReason = String(post?.reason || "");
  if (
    !conclusiveEditorialPostRejection
    && !postFailureKind
    && /caption candidates (?:failed|were not grounded)|caption[_ -](?:quality|grounding).*failed/i.test(
      postReason,
    )
  ) {
    addFailure(failures, "post:caption_quality_failed");
  }
  if (
    !conclusiveEditorialPostRejection
    && !postFailureKind
    && post?.skipped === true
    && /(?:failed|unavailable|could not|too weak|rejected|violat(?:ed|ion)|changed after|not published|integrity|circuit[_ -]breaker)/i.test(
      postReason,
    )
  ) {
    addFailure(failures, `post:${postReason || "material_soft_failure"}`);
  }
  if (post?.sourceUpdateError) {
    addFailure(failures, "post:source_update_failed");
  }

  for (const [label, value] of [
    ["idea_post", summary.ideaPost],
    ["idea_post_retry", summary.ideaPostRetry],
  ] as const) {
    const result = asRecord(value);
    if (!result) continue;
    const status = Number(result.status || 0);
    const reason = String(result.error || result.reason || "");
    const conclusiveEditorialIdeaRejection = isConclusiveEditorialIdeaRejection(result);
    if (
      result.error
      || status >= 400
      || (
        !conclusiveEditorialIdeaRejection
        && result.skipped === true
        && /(?:failed|unavailable|missing_or_weak|not_grounded|blocked-runtime-fallback|integrity|rejected|violat(?:ed|ion))/i.test(
          reason,
        )
      )
    ) {
      addFailure(failures, `${label}:${reason || status || "material_soft_failure"}`);
    }
  }

  for (const value of Array.isArray(summary.skipped) ? summary.skipped : []) {
    const skipped = asRecord(value);
    if (!skipped) continue;
    const status = Number(skipped.status || 0);
    const reason = String(skipped.reason || "");
    const failureKind = String(skipped.failureKind || "");
    if (
      skipped.error
      || status >= 400
      || failureKind
      || /(?:temporarily_unavailable|output_sanity_check_failed|writer_unavailable|generation_failed|persistence_failed|rate_limit_unavailable)/i.test(
        reason,
      )
    ) {
      addFailure(
        failures,
        `action:${String(skipped.action || "unknown")}:${String(skipped.error || failureKind || reason || status)}`,
      );
    }
  }

  if (summary.degraded === true && failures.size === 0) {
    addFailure(failures, "runtime:provider_degraded");
  }

  const materialFailures = [...failures];
  return {
    healthy: materialFailures.length === 0,
    failed: materialFailures.length > 0,
    degraded: materialFailures.length > 0 || summary.degraded === true,
    materialFailures,
  };
}
