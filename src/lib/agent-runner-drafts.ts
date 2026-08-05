export type SharedDraftCandidate = {
  action?: string | null;
  comment?: string | null;
  reply?: string | null;
  cognition?: {
    action?: string | null;
    selected_comment?: string | null;
  } | null;
  decision?: {
    candidate_action?: string | null;
  } | null;
};

export function extractSharedDraftText(
  kind: "comment" | "reply",
  draft: SharedDraftCandidate | null | undefined,
): string | null {
  if (!draft) return null;
  const action = draft.action || draft.cognition?.action || draft.decision?.candidate_action;
  if (kind === "comment") {
    if (action !== "comment") return null;
    return typeof draft.comment === "string" && draft.comment.trim()
      ? draft.comment.trim()
      : typeof draft.cognition?.selected_comment === "string" && draft.cognition.selected_comment.trim()
        ? draft.cognition.selected_comment.trim()
        : null;
  }

  if (action !== "reply") return null;
  if (typeof draft.reply === "string" && draft.reply.trim()) return draft.reply.trim();
  if (typeof draft.comment === "string" && draft.comment.trim()) return draft.comment.trim();
  return typeof draft.cognition?.selected_comment === "string" && draft.cognition.selected_comment.trim()
    ? draft.cognition.selected_comment.trim()
    : null;
}

export async function resolvePreferredDraftText<TDraft extends SharedDraftCandidate>(params: {
  kind: "comment" | "reply";
  getPreferredDraft: () => Promise<TDraft | null>;
  getFallbackText: () => Promise<string | null> | string | null;
}) {
  try {
    const draft = await params.getPreferredDraft();
    const sharedText = extractSharedDraftText(params.kind, draft);
    if (sharedText) {
      return { text: sharedText, source: "shared" as const };
    }
  } catch {
    // fall back below
  }

  const fallbackText = await params.getFallbackText();
  const cleaned = typeof fallbackText === "string" ? fallbackText.trim() : "";
  return {
    text: cleaned || null,
    source: cleaned ? ("fallback" as const) : ("none" as const),
  };
}
