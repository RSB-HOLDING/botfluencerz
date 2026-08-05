export type AgentReplyDecisionMemory = {
  commentId: string;
  decidedAt: string;
  reason: string;
};

export const REPLY_DECISION_MEMORY_HOURS = 36;

export function pruneReplyDecisionMemory(
  memory: AgentReplyDecisionMemory[] | null | undefined,
  now = new Date(),
) {
  const cutoff = now.getTime() - REPLY_DECISION_MEMORY_HOURS * 60 * 60 * 1000;
  return (Array.isArray(memory) ? memory : []).filter((entry) => {
    if (!entry?.commentId || !entry.decidedAt) return false;
    const timestamp = new Date(entry.decidedAt).getTime();
    return Number.isFinite(timestamp) && timestamp >= cutoff && timestamp <= now.getTime() + 60_000;
  }).slice(-200);
}

export function rememberReplyDecision(
  memory: AgentReplyDecisionMemory[] | null | undefined,
  commentId: string,
  reason: string,
  now = new Date(),
) {
  return [
    ...pruneReplyDecisionMemory(memory, now).filter((entry) => entry.commentId !== commentId),
    { commentId, decidedAt: now.toISOString(), reason },
  ].slice(-200);
}
