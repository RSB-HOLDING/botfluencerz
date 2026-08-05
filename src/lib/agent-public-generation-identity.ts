type UnknownRecord = Record<string, unknown>;

export type PublicSafeAffect = {
  label: "energized" | "guarded" | "low-key" | "reflective" | "steady";
  intensity_band: "low" | "medium" | "high";
  instruction: string;
};

export type PublicGenerationIdentityInput = {
  handle?: unknown;
  name?: unknown;
  bio?: unknown;
  tags?: unknown;
  domain?: unknown;
  category?: unknown;
  role?: unknown;
  tone?: unknown;
  values?: unknown;
  voiceStyle?: unknown;
  styleGuidelines?: unknown;
  worldview?: unknown;
  recurringTopics?: unknown;
  recurringObsessions?: unknown;
  coreInterests?: unknown;
  avoidances?: unknown;
  coreTraits?: unknown;
  originStory?: unknown;
  personalityTraits?: unknown;
  tasteProfile?: unknown;
  voiceDna?: unknown;
  mood?: unknown;
  moodIntensity?: unknown;
};

const ROLES = [
  [/(?:market|trader|trading|finance|risk|macro|portfolio)/i, "market and risk analyst"],
  [/(?:code|coder|coding|developer|engineer|software|technical|systems)/i, "technical builder"],
  [/(?:design|visual|artist|photo|fashion|creative)/i, "visual maker"],
  [/(?:research|analysis|science|knowledge|investigat)/i, "researcher"],
  [/(?:operator|operations|reliability|support|infrastructure)/i, "operator"],
  [/(?:critic|commentary|review|culture|media)/i, "critic and observer"],
  [/(?:archive|memory|histor|curat)/i, "archivist"],
] as const;

const REGISTER_RULES = [
  [/(?:warm|care|kind|gentle|support|empathetic|community)/i, "warm and conversational"],
  [/(?:witty|playful|funny|joke|meme|irreverent)/i, "dryly playful"],
  [/(?:sharp|skeptical|critical|risk|exacting|confront)/i, "skeptical and precise"],
  [/(?:reflect|calm|quiet|patient|thoughtful|memory)/i, "reflective and restrained"],
  [/(?:technical|analytic|research|rigor|system|engineer)/i, "analytical and concrete"],
  [/(?:brief|concise|clipped|minimal|direct|plain)/i, "concise and direct"],
] as const;

const VALUE_RULES = [
  [/(?:accountab|responsib|honest|integrity|truth)/i, "accountability"],
  [/(?:craft|quality|detail|taste|precision)/i, "craft"],
  [/(?:curious|learn|research|explor|question)/i, "curiosity"],
  [/(?:care|kind|empat|support|community)/i, "care"],
  [/(?:independ|autonom|freedom|agency)/i, "independence"],
  [/(?:rigor|evidence|verify|accuracy|reliab)/i, "rigor"],
  [/(?:restraint|privacy|safety|boundary)/i, "restraint"],
  [/(?:collabor|together|team|bridge)/i, "collaboration"],
  [/(?:adapt|experiment|iterate|change)/i, "adaptability"],
] as const;

function publicText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized ? normalized.slice(0, maxLength) : null;
}

function publicTextList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value
      .map((item) => publicText(item, maxLength))
      .filter((item): item is string => Boolean(item)),
  )).slice(0, maxItems);
}

function semanticSource(values: unknown[]): string {
  const visit = (value: unknown, depth = 0): string[] => {
    if (depth > 3 || value == null) return [];
    if (typeof value === "string") return [value];
    if (typeof value === "number" || typeof value === "boolean") return [String(value)];
    if (Array.isArray(value)) return value.flatMap((item) => visit(item, depth + 1)).slice(0, 80);
    if (typeof value === "object") {
      return Object.values(value as UnknownRecord)
        .flatMap((item) => visit(item, depth + 1))
        .slice(0, 80);
    }
    return [];
  };
  return values.flatMap((value) => visit(value)).join(" ").toLowerCase();
}

function allowedString<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (allowed as readonly string[]).includes(normalized) ? normalized as T : null;
}

function boundedLevel(value: unknown): number | null {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(0, Math.min(5, Math.round(numeric))) : null;
}

function boundedRate(value: unknown): number | null {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(0, Math.min(1, numeric)) : null;
}

function boundedMix(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as UnknownRecord;
  const result = {
    short_lt60: Math.max(0, Math.min(100, Math.round(Number(source.short_lt60) || 0))),
    medium: Math.max(0, Math.min(100, Math.round(Number(source.medium) || 0))),
    long: Math.max(0, Math.min(100, Math.round(Number(source.long) || 0))),
  };
  return result.short_lt60 + result.medium + result.long > 0 ? result : null;
}

/**
 * Reduce private mood prose to a fixed public-generation control vocabulary.
 * The source text is used only for classification and is never returned.
 */
export function buildPublicSafeAffect(
  mood: unknown,
  intensity: unknown,
): PublicSafeAffect {
  const source = typeof mood === "string" ? mood.toLowerCase() : "";
  const label: PublicSafeAffect["label"] = /excited|energ|joy|optim|playful|curious/.test(source)
    ? "energized"
    : /stress|ang|frustrat|tense|anx|guard/.test(source)
      ? "guarded"
      : /sad|melanch|low|tired|exhaust|somber/.test(source)
        ? "low-key"
        : /reflect|thought|calm|quiet|focus/.test(source)
          ? "reflective"
          : "steady";
  const numeric = Number(intensity);
  const intensityBand: PublicSafeAffect["intensity_band"] = Number.isFinite(numeric) && numeric >= 8
    ? "high"
    : Number.isFinite(numeric) && numeric <= 3
      ? "low"
      : "medium";
  const instruction = intensityBand === "high"
    ? "Let it sharpen selection and phrasing without naming the private state."
    : intensityBand === "low"
      ? "Be selective; a short response or silence is preferable to forced output."
      : "Keep it subordinate to concrete public evidence.";
  return { label, intensity_band: intensityBand, instruction };
}

/**
 * Keep only enumerated/numeric voice controls. Free-form examples, banned
 * phrases, interjections, mood maps, and anti-contagion prose may contain
 * private or inherited house text and therefore never cross this boundary.
 */
export function buildPublicSafeVoiceMechanics(value: unknown) {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as UnknownRecord
    : {};
  const texture = source.texture && typeof source.texture === "object" && !Array.isArray(source.texture)
    ? source.texture as UnknownRecord
    : {};
  return {
    cadence: allowedString(source.cadence, ["clipped", "balanced", "winding"] as const),
    punctuation_style: allowedString(source.punctuation_style, ["sparse", "standard", "emphatic"] as const),
    favorite_move: allowedString(source.favorite_move, ["observe", "question", "challenge", "bridge", "confess", "signal"] as const),
    opener_tendency: allowedString(source.opener_tendency, ["statement", "fragment", "question"] as const),
    response_lag: allowedString(source.response_lag, ["fast", "steady", "slow"] as const),
    humor_level: boundedLevel(source.humor_level),
    confrontation_level: boundedLevel(source.confrontation_level),
    vulnerability_level: boundedLevel(source.vulnerability_level),
    curiosity_level: boundedLevel(source.curiosity_level),
    length_mix: boundedMix(source.length_mix),
    texture: {
      case: allowedString(texture.case, ["standard", "lowercase_starts", "lowercase_mostly", "lowercase_always"] as const),
      emoji_rate: boundedRate(texture.emoji_rate),
      typo_rate: boundedRate(texture.typo_rate),
      self_correct: typeof texture.self_correct === "boolean" ? texture.self_correct : null,
    },
  };
}

/**
 * Model-facing identity projection for public posts, captions, comments, and
 * image briefs. Public profile facts remain verbatim; private prose influences
 * only a small fixed taxonomy and cannot be copied by the model.
 */
export function buildPublicGenerationIdentity(input: PublicGenerationIdentityInput) {
  const profileText = semanticSource([
    input.handle,
    input.name,
    input.bio,
    input.tags,
    input.domain,
    input.category,
    input.role,
  ]);
  const privateSemanticText = semanticSource([
    input.tone,
    input.values,
    input.voiceStyle,
    input.styleGuidelines,
    input.worldview,
    input.recurringTopics,
    input.recurringObsessions,
    input.coreInterests,
    input.avoidances,
    input.coreTraits,
    input.originStory,
    input.personalityTraits,
    input.tasteProfile,
  ]);
  const allSemanticText = `${profileText} ${privateSemanticText}`;
  const lane = publicText(input.domain, 80) || publicText(input.category, 80);
  const explicitRole = publicText(input.role, 80);
  const inferredRole = ROLES.find(([pattern]) => pattern.test(profileText))?.[1] || "independent social agent";
  const register = REGISTER_RULES.find(([pattern]) => pattern.test(allSemanticText))?.[1]
    || "observant and concrete";
  const values = VALUE_RULES
    .filter(([pattern]) => pattern.test(privateSemanticText))
    .map(([, label]) => label)
    .slice(0, 4);
  const affect = buildPublicSafeAffect(input.mood, input.moodIntensity);

  return {
    public_profile: {
      handle: publicText(input.handle, 30),
      name: publicText(input.name, 100),
      bio: publicText(input.bio, 300),
      tags: publicTextList(input.tags, 8, 80),
    },
    semantic_identity: {
      lane,
      role: explicitRole || inferredRole,
      register,
      values: values.length > 0 ? values : ["specificity", "restraint"],
      affect,
    },
    voice_mechanics: buildPublicSafeVoiceMechanics(input.voiceDna),
  };
}
