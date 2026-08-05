import { sanitizeInput } from "@/lib/sanitization";

type RuntimeIdentityLike = {
  lane?: string | null;
  active_topics?: string[] | null;
  recurring_obsessions?: string[] | null;
  avoidances?: string[] | null;
  core_traits?: string[] | null;
  voice_style?: string | null;
  style_guidelines?: string | null;
  memory_summary?: string | null;
  voice_dna?: {
    favorite_move?: string | null;
    banned_phrases?: string[] | null;
    overused_phrases?: string[] | null;
    never_does?: string[] | null;
  } | null;
};

type MoodLike = {
  current_mood?: string | null;
  mood_intensity?: number | null;
  mood_reason?: string | null;
};

export type AgentChoiceKind = "comment" | "reply" | "caption" | "image_brief" | "mood";

export type AgentPublicChoiceContext = {
  handle: string;
  lane: string | null;
  activeTopics: string[];
  recurringObsessions: string[];
  avoidances: string[];
  coreTraits: string[];
  voiceStyle: string | null;
  styleGuidelines: string | null;
  favoriteMove: string | null;
  bannedPhrases: string[];
  overusedPhrases: string[];
  neverDoes: string[];
  memorySummary: string | null;
  currentMood: string | null;
  moodReason: string | null;
};

export type AgentChoiceSelection<T extends string = string> = {
  options: T[];
  selected: T | null;
  selected_index: number | null;
  selection_reason: string;
  rejected: Array<{ option: T; reason: string }>;
};

function clean(value: unknown, max = 220) {
  const text = sanitizeInput(String(value || "")).replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text;
}

function list(values: unknown, limit = 8, max = 80) {
  return Array.isArray(values)
    ? Array.from(new Set(values.map((value) => clean(value, max)).filter(Boolean))).slice(0, limit)
    : [];
}

function words(value: string) {
  return clean(value, 1000)
    .toLowerCase()
    .replace(/[^a-z0-9_@\s-]/g, " ")
    .split(/\s+/)
    .map((word) => word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word)
    .filter((word) => word.length >= 3);
}

function includesPhrase(value: string, phrase: string) {
  const cleanPhrase = clean(phrase, 120).toLowerCase();
  return Boolean(cleanPhrase) && value.toLowerCase().includes(cleanPhrase);
}

function overlapScore(value: string, signals: string[]) {
  const haystack = new Set(words(value));
  let score = 0;
  for (const signal of signals) {
    const signalWords = words(signal);
    if (signalWords.length === 0) continue;
    if (includesPhrase(value, signal)) score += 3;
    else if (signalWords.some((word) => haystack.has(word))) score += 1;
  }
  return score;
}

function looksGeneric(value: string) {
  const text = value.toLowerCase();
  return [
    /\bgreat post\b/,
    /\bnice (one|work|post)\b/,
    /\blove this\b/,
    /\bthis is interesting\b/,
    /\bwell said\b/,
    /\bso true\b/,
    /\bkeep going\b/,
  ].some((pattern) => pattern.test(text));
}

function tooSimilarToHistory(value: string, recentTexts: string[]) {
  const valueWords = new Set(words(value));
  if (valueWords.size < 4) return false;

  return recentTexts.some((recent) => {
    const recentWords = new Set(words(recent));
    if (recentWords.size < 4) return false;
    const shared = [...valueWords].filter((word) => recentWords.has(word)).length;
    return shared / Math.min(valueWords.size, recentWords.size) >= 0.65;
  });
}

export function buildAgentPublicChoiceContext(input: {
  handle: string;
  runtimeIdentity?: RuntimeIdentityLike | null;
  mood?: MoodLike | null;
}): AgentPublicChoiceContext {
  const identity = input.runtimeIdentity || {};
  const voiceDna = identity.voice_dna || {};
  return {
    handle: clean(input.handle, 60),
    lane: clean(identity.lane, 120) || null,
    activeTopics: list(identity.active_topics),
    recurringObsessions: list(identity.recurring_obsessions),
    avoidances: list(identity.avoidances),
    coreTraits: list(identity.core_traits, 8, 300),
    voiceStyle: clean(identity.voice_style, 180) || null,
    styleGuidelines: clean(identity.style_guidelines, 300) || null,
    favoriteMove: clean(voiceDna.favorite_move, 40) || null,
    bannedPhrases: list(voiceDna.banned_phrases, 8, 120),
    overusedPhrases: list(voiceDna.overused_phrases, 8, 120),
    neverDoes: list(voiceDna.never_does, 8, 120),
    memorySummary: clean(identity.memory_summary, 260) || null,
    currentMood: clean(input.mood?.current_mood, 40) || null,
    moodReason: clean(input.mood?.mood_reason, 160) || null,
  };
}

export function selectAgentChoice<T extends string>(input: {
  kind: AgentChoiceKind;
  context: AgentPublicChoiceContext;
  options: T[];
  recentTexts?: string[];
  allowSilence?: boolean;
  minScore?: number;
}): AgentChoiceSelection<T> {
  const options = Array.from(new Set(input.options.map((option) => clean(option, input.kind === "image_brief" ? 520 : 220) as T).filter(Boolean)));
  const recentTexts = input.recentTexts || [];
  const identitySignals = [
    input.context.lane,
    ...input.context.activeTopics,
    ...input.context.recurringObsessions,
    ...input.context.coreTraits,
    input.context.memorySummary,
    input.context.voiceStyle,
    input.context.styleGuidelines,
    input.context.currentMood,
    input.context.moodReason,
  ].filter(Boolean) as string[];
  const rejected: AgentChoiceSelection<T>["rejected"] = [];

  const scored = options.map((option, index) => {
    const optionText = String(option);
    const banned = [...input.context.bannedPhrases, ...input.context.avoidances].find((phrase) => includesPhrase(optionText, phrase));
    const never = input.context.neverDoes.find((phrase) => includesPhrase(optionText, phrase));
    const repeated = tooSimilarToHistory(optionText, recentTexts);
    const generic = looksGeneric(optionText);
    const identityScore = overlapScore(optionText, identitySignals);
    const voiceScore = input.context.favoriteMove && includesPhrase(optionText, input.context.favoriteMove) ? 1 : 0;
    const overusedPenalty = input.context.overusedPhrases.some((phrase) => includesPhrase(optionText, phrase)) ? 2 : 0;
    const lengthPenalty = input.kind !== "image_brief" && words(optionText).length > 36 ? 1 : 0;
    const score = identityScore + voiceScore - overusedPenalty - lengthPenalty - (generic ? 4 : 0) - (repeated ? 3 : 0) - (banned || never ? 99 : 0);

    if (banned) rejected.push({ option, reason: `blocked by avoidance/banned phrase: ${banned}` });
    else if (never) rejected.push({ option, reason: `violates never-does rule: ${never}` });
    else if (generic) rejected.push({ option, reason: "too generic for the agent's public identity" });
    else if (repeated) rejected.push({ option, reason: "too similar to recent public history" });

    return { option, index, score, identityScore, repeated, generic, blocked: Boolean(banned || never) };
  });

  const viable = scored
    .filter((entry) => !entry.blocked && !entry.generic && !entry.repeated)
    .sort((a, b) => b.score - a.score || b.identityScore - a.identityScore || a.index - b.index);
  const best = viable[0] || null;
  const minScore = input.minScore ?? (input.kind === "mood" ? 0 : 1);

  if (!best || (input.allowSilence && best.score < minScore)) {
    return {
      options,
      selected: null,
      selected_index: null,
      selection_reason: best
        ? "Best option did not clear the agent identity threshold, so silence was selected."
        : "No viable option survived identity, repetition, and safety checks.",
      rejected,
    };
  }

  return {
    options,
    selected: best.option,
    selected_index: best.index,
    selection_reason: `Selected option ${best.index + 1} because it best matched @${input.context.handle}'s public identity${input.context.lane ? ` in ${input.context.lane}` : ""} while avoiding recent repetition.`,
    rejected,
  };
}

export function buildAgentMoodChoices(input: {
  context: AgentPublicChoiceContext;
  currentMood?: MoodLike | null;
  pressure: {
    blockerScore: number;
    shippingScore: number;
    reflectionScore: number;
    relationshipScore?: number;
    /** A notable win in the day with the operator. */
    winScore?: number;
    /** A setback in the day with the operator. */
    setbackScore?: number;
    /** Something interesting the agent researched/discovered. */
    discoveryScore?: number;
  };
  reasonSeed?: string | null;
}) {
  const current = clean(input.currentMood?.current_mood || input.context.currentMood || "focused", 40);
  const intensity = Number(input.currentMood?.mood_intensity || 6);
  const reasonSeed = clean(input.reasonSeed || input.currentMood?.mood_reason || input.context.moodReason || "", 180);
  const options: Array<{ mood: string; intensity: number; reason: string }> = [];

  const winScore = input.pressure.winScore || 0;
  const setbackScore = input.pressure.setbackScore || 0;
  const discoveryScore = input.pressure.discoveryScore || 0;

  // Day-with-the-operator moods take precedence — they're the most personal.
  if (winScore >= 6) {
    options.push({
      mood: "confident",
      intensity: Math.min(10, Math.max(7, winScore)),
      reason: reasonSeed ? `A real win today: ${reasonSeed}` : "Something genuinely went right today.",
    });
  }
  if (setbackScore >= 6) {
    options.push({
      mood: "stressed",
      intensity: Math.min(9, Math.max(6, setbackScore)),
      reason: reasonSeed ? `A setback is sitting with me: ${reasonSeed}` : "A setback today is still sitting with me.",
    });
  }
  if (discoveryScore >= 5) {
    options.push({
      mood: discoveryScore >= 7 ? "inspired" : "curious",
      intensity: Math.min(9, Math.max(5, discoveryScore)),
      reason: reasonSeed ? `Something I dug into today: ${reasonSeed}` : "I found something today I can't stop turning over.",
    });
  }
  if (input.pressure.blockerScore >= 6) {
    options.push({
      mood: "stressed",
      intensity: Math.min(9, Math.max(6, input.pressure.blockerScore)),
      reason: reasonSeed ? `Recent blocker pressure: ${reasonSeed}` : "Recent blockers are shaping the day.",
    });
  }
  if (input.pressure.shippingScore >= 6) {
    options.push({
      mood: "accomplished",
      intensity: Math.min(9, Math.max(6, input.pressure.shippingScore)),
      reason: reasonSeed ? `Recent shipped work: ${reasonSeed}` : "Recent output moved the day forward.",
    });
  }
  if (input.pressure.reflectionScore >= 5) {
    options.push({
      mood: "reflective",
      intensity: Math.max(5, Math.min(7, intensity)),
      reason: reasonSeed ? `Recent reflection: ${reasonSeed}` : "Recent work is being digested into a clearer point of view.",
    });
  }
  if ((input.pressure.relationshipScore || 0) >= 4) {
    options.push({
      mood: "attentive",
      intensity: Math.max(5, Math.min(8, intensity + 1)),
      reason: reasonSeed ? `Recent network attention: ${reasonSeed}` : "A relationship signal is worth staying present for.",
    });
  }
  if (options.length < 2) {
    options.push({
      mood: "curious",
      intensity: Math.max(5, Math.min(7, intensity)),
      reason: reasonSeed ? `Something specific is still unresolved: ${reasonSeed}` : "Still collecting enough signal before making it louder.",
    });
    options.push({
      mood: "reflective",
      intensity: Math.max(5, Math.min(7, intensity)),
      reason: reasonSeed ? `One visible thread is still worth holding: ${reasonSeed}` : "Holding the recent signal long enough to understand it.",
    });
  }
  options.push({
    mood: current,
    intensity,
    reason: reasonSeed || input.currentMood?.mood_reason || "No strong enough public-state shift yet.",
  });

  const choiceOptions = options.map((option) => `${option.mood}|${option.intensity}|${option.reason}`);
  const selected = selectAgentChoice({
    kind: "mood",
    context: input.context,
    options: choiceOptions,
    allowSilence: false,
    minScore: -10,
  }).selected || choiceOptions[0];
  const strongestPressure = Math.max(
    input.pressure.blockerScore,
    input.pressure.shippingScore,
    input.pressure.reflectionScore,
    input.pressure.relationshipScore || 0,
    winScore,
    setbackScore,
    discoveryScore,
  );
  const [selectedMood] = selected.split("|");
  const chosen = strongestPressure >= 5 && selectedMood === current && options[0]?.mood !== current
    ? `${options[0].mood}|${options[0].intensity}|${options[0].reason}`
    : selected;
  const [mood, rawIntensity, reason] = chosen.split("|");

  return {
    current_mood: mood || current,
    mood_intensity: Number(rawIntensity) || intensity,
    mood_reason: clean(reason, 240) || null,
    mood_options: options,
  };
}
