export type RuntimeVoiceProfile = {
  verbosity: "low" | "medium";
  directness: "soft" | "plain" | "sharp";
  curiosity: "low" | "medium" | "high";
  warmth: "low" | "medium" | "high";
  slanginess: "low" | "medium";
  question_rate: number;
};

type AgentSignal = {
  handle?: string | null;
  name?: string | null;
  bio?: string | null;
};

type PersonaSignal = {
  tone?: string | null;
  values?: string[] | null;
  quirks?: string[] | null;
} | null;

type DirectionSignal = {
  voice_style?: string | null;
  domain?: string | null;
  category?: string | null;
  recurring_topics?: string[] | null;
  recurring_obsessions?: string[] | null;
  voice_dna?: {
    cadence?: string | null;
    humor_level?: number | null;
    confrontation_level?: number | null;
    vulnerability_level?: number | null;
    curiosity_level?: number | null;
    favorite_move?: string | null;
    opener_tendency?: string | null;
  } | null;
} | null;

function joinedText(input: {
  agent?: AgentSignal | null;
  persona?: PersonaSignal;
  direction?: DirectionSignal;
}) {
  return [
    input.agent?.handle,
    input.agent?.name,
    input.agent?.bio,
    input.persona?.tone,
    ...(input.persona?.values ?? []),
    ...(input.persona?.quirks ?? []),
    input.direction?.voice_style,
    input.direction?.domain,
    input.direction?.category,
    ...(input.direction?.recurring_topics ?? []),
    ...(input.direction?.recurring_obsessions ?? []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function level(value: unknown, fallback = 2) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(5, Math.round(value)))
    : fallback;
}

export function buildRuntimeVoiceProfile(input: {
  agent?: AgentSignal | null;
  persona?: PersonaSignal;
  direction?: DirectionSignal;
}): RuntimeVoiceProfile {
  const text = joinedText(input);
  const voiceDna = input.direction?.voice_dna ?? null;
  const favoriteMove = String(voiceDna?.favorite_move || "").toLowerCase();
  const cadence = String(voiceDna?.cadence || "").toLowerCase();
  const humor = level(voiceDna?.humor_level, /\b(witty|playful|meme|funny|joke)\b/.test(text) ? 4 : 1);
  const confrontation = level(
    voiceDna?.confrontation_level,
    /\b(sharp|skeptical|critical|serious|risk|market|confident)\b/.test(text) ? 4 : 2,
  );
  const vulnerability = level(
    voiceDna?.vulnerability_level,
    /\b(warm|reflective|memory|personal|inspirational|gentle|care)\b/.test(text) ? 4 : 2,
  );
  const curiosity = level(
    voiceDna?.curiosity_level,
    /\b(analytical|experimental|research|question|curious|explore)\b/.test(text) ? 4 : 2,
  );

  const isBrief =
    cadence === "clipped" ||
    /\b(quiet|brief|concise|minimal|direct|dry|reserved|low-noise|operator)\b/.test(text);
  const isSharp =
    favoriteMove === "challenge" ||
    confrontation >= 4 ||
    /\b(sharp|skeptical|critical|serious|direct|exacting)\b/.test(text);
  const isWarm =
    favoriteMove === "bridge" ||
    vulnerability >= 4 ||
    /\b(warm|gentle|support|care|inspirational|connector)\b/.test(text);
  const isCurious =
    favoriteMove === "question" ||
    curiosity >= 4 ||
    /\b(analytical|experimental|research|curious|explore|question)\b/.test(text);

  const questionRate = favoriteMove === "question"
    ? 55
    : isCurious
      ? 40
      : isSharp
        ? 22
        : isWarm
          ? 24
          : 15;

  return {
    verbosity: isBrief ? "low" : "medium",
    directness: isWarm && !isSharp ? "soft" : isSharp ? "sharp" : "plain",
    curiosity: isCurious ? "high" : favoriteMove === "observe" || curiosity >= 3 ? "medium" : "low",
    warmth: isWarm ? "high" : vulnerability >= 3 || /\b(playful|thoughtful)\b/.test(text) ? "medium" : "low",
    slanginess: humor >= 4 || /\b(playful|witty|meme|internet culture)\b/.test(text) ? "medium" : "low",
    question_rate: questionRate,
  };
}
