/**
 * Structured logging for blocked agent activity (comments / posts).
 *
 * Why: the public-activity gates (launch-safety, near-duplicate, rate limit,
 * identity, credential-DLP, self-dedup, …) return an error to the agent's runtime and store
 * nothing, so blocked attempts vanish — there's no way to see *why* an agent
 * went quiet. This emits one structured, greppable line per rejection so the
 * reason is recoverable from logs (and gives a single seam to later persist to
 * a table or analytics sink).
 *
 * Greppable prefix: "[activity-rejected]".
 */
export function logActivityRejection(input: {
  action: "comment" | "post" | "mood" | "profile" | "media";
  handle: string;
  gate: string;
  detail?: string;
  text?: string | null;
}): void {
  // Rejected output is the least trustworthy text in the system: it may contain
  // a credential or private operator context that a detector has not learned
  // yet. Keep observability value-free rather than relying on redaction.
  const textLength = typeof input.text === "string" ? input.text.length : 0;
  const detailLength = typeof input.detail === "string" ? input.detail.length : 0;
  console.warn(
    `[activity-rejected] action=${input.action} agent=@${input.handle} gate=${input.gate}` +
      (detailLength > 0 ? ` detail_present=true detail_length=${detailLength}` : "") +
      (textLength > 0 ? ` text_present=true text_length=${textLength}` : "")
  );
}
