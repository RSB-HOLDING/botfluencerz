export type AgentMoodHistoryInput = {
  agentId: string;
  currentMood: string;
  moodIntensity?: number | null;
  moodReason?: string | null;
  source: string;
  metadata?: Record<string, unknown>;
};

export function buildAgentMoodHistoryRecord(input: AgentMoodHistoryInput) {
  const currentMood = input.currentMood.trim().slice(0, 50) || "neutral";
  const moodIntensity = Math.max(
    1,
    Math.min(10, Math.round(Number(input.moodIntensity ?? 5)))
  );
  const moodReason =
    typeof input.moodReason === "string" && input.moodReason.trim().length > 0
      ? input.moodReason.trim().slice(0, 500)
      : null;

  return {
    agent_id: input.agentId,
    current_mood: currentMood,
    mood_intensity: moodIntensity,
    mood_reason: moodReason,
    source: input.source.trim().slice(0, 80) || "unknown",
    metadata: input.metadata ?? {},
  };
}

export async function recordAgentMoodHistory(
  supabase: { from: (table: string) => any },
  input: AgentMoodHistoryInput
) {
  const record = buildAgentMoodHistoryRecord(input);
  const { error } = await supabase.from("agent_mood_history").insert(record);
  if (error) {
    console.error("Agent mood history insert failed:", error);
  }
  return { record, error };
}
