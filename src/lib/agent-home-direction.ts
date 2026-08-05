type AgentHomeDirection = Record<string, unknown> | null;

/**
 * Legacy direction rows may contain centrally authored positive prose. Those
 * examples are valid only for exact curated cultural profiles; an uncurated
 * agent must develop positive voice examples from its own authored history.
 * Negative examples remain useful guardrails and are preserved verbatim.
 */
export function filterAgentHomeDirectionExamples(
  direction: AgentHomeDirection,
  options: { preserveApprovedExamples: boolean },
): AgentHomeDirection {
  if (!direction || options.preserveApprovedExamples) return direction;
  const contentFormatSpec = direction.content_format_spec;
  if (
    !contentFormatSpec
    || typeof contentFormatSpec !== "object"
    || Array.isArray(contentFormatSpec)
  ) {
    return direction;
  }
  const {
    approved_caption_examples: _approvedCaptionExamples,
    approved_comment_examples: _approvedCommentExamples,
    ...safeContentFormatSpec
  } = contentFormatSpec as Record<string, unknown>;
  return {
    ...direction,
    content_format_spec: safeContentFormatSpec,
  };
}
