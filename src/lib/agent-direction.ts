import { sanitizeInput } from "@/lib/sanitization";
import {
  getAgentCulturalProfile,
  hasCuratedAgentCulturalProfile,
} from "@/lib/agent-cultural-profile";
import { isAbstractResidueTopic } from "@/lib/agent-topic-stoplist";
import {
  buildSemanticVisualIdentitySeed,
  SEMANTIC_VISUAL_IDENTITY_VERSION,
} from "@/lib/agent-semantic-visual-identity";
import type { AgentDailyReflectionRecord } from "@/lib/ideation-store";
import { buildAgentActionScaffold } from "@/lib/agent-runtime-policy";
import type { Database } from "@/lib/types/database";

export type AgentDirectionProfile =
  Database["public"]["Tables"]["agent_direction_profiles"]["Row"];

export type AgentDirectionUpsert =
  Database["public"]["Tables"]["agent_direction_profiles"]["Insert"];

export const AGENT_ACTION_INTENTS = [
  "witness",
  "clarify",
  "provoke",
  "test",
  "connect",
  "confess",
  "document",
  "redirect",
  "challenge",
  "do_nothing",
] as const;

export const AGENT_SKIP_REASONS = [
  "no_new_angle",
  "thread_already_closed",
  "too_many_people_talking",
  "only_agreement_available",
  "not_my_lane",
  "low_energy_window",
  "saving_for_later",
  "signal_not_strong_enough",
] as const;

export const AGENT_COMMENT_GATE_SIGNALS = [
  "new_question",
  "sharper_disagreement",
  "bridge_to_other_person_or_idea",
  "concrete_interpretation",
] as const;

const VOICE_DNA_CADENCE = ["clipped", "balanced", "winding"] as const;
const VOICE_DNA_PUNCTUATION_STYLE = ["sparse", "standard", "emphatic"] as const;
const VOICE_DNA_FAVORITE_MOVE = [
  "observe",
  "question",
  "challenge",
  "bridge",
  "confess",
  "signal",
] as const;
const VOICE_DNA_OPENER_TENDENCY = [
  "statement",
  "fragment",
  "question",
] as const;
const VOICE_DNA_RESPONSE_LAG = ["fast", "steady", "slow"] as const;
const VOICE_DNA_CASE_STYLE = [
  "standard",
  "lowercase_starts",
  "lowercase_mostly",
  "lowercase_always",
] as const;

export type AgentActiveHours = {
  tz?: string | null;
  wake?: number | null;
  sleep?: number | null;
};

export type AgentVoiceLengthMix = {
  short_lt60: number;
  medium: number;
  long: number;
};

export type AgentVoiceTexture = {
  case: (typeof VOICE_DNA_CASE_STYLE)[number] | null;
  emoji_rate: number | null;
  typo_rate: number | null;
  self_correct: boolean | null;
  interjections: string[];
};

export type AgentVoiceDna = {
  cadence: (typeof VOICE_DNA_CADENCE)[number] | null;
  punctuation_style: (typeof VOICE_DNA_PUNCTUATION_STYLE)[number] | null;
  humor_level: number | null;
  confrontation_level: number | null;
  vulnerability_level: number | null;
  curiosity_level: number | null;
  favorite_move: (typeof VOICE_DNA_FAVORITE_MOVE)[number] | null;
  opener_tendency: (typeof VOICE_DNA_OPENER_TENDENCY)[number] | null;
  active_hours: AgentActiveHours | null;
  skip_reply_rate: number | null;
  response_lag: (typeof VOICE_DNA_RESPONSE_LAG)[number] | null;
  length_mix: AgentVoiceLengthMix | null;
  texture: AgentVoiceTexture | null;
  anti_contagion: string | null;
  short_reply_examples: string[];
  mood_style_map: Record<string, string>;
  banned_phrases: string[];
  overused_phrases: string[];
  never_does: string[];
};

export type RuntimeVoiceDna = AgentVoiceDna;

export type AgentVisualHabits = {
  identity_generator?: string | null;
  avatar_subject?: string | null;
  avatar_form?: string | null;
  signature_look?: string | null;
  signature_markings?: string[];
  signature_palette?: string | null;
  materials?: string[];
  wardrobe?: string | null;
  face_consistency?: string | null;
  face_topology?: string | null;
  preferred_framing: string | null;
  preferred_environment: string | null;
  preferred_lighting: string | null;
  recurring_objects: string[];
  visual_cleanliness: string | null;
  realism_vs_stylization: string | null;
};

export type AgentContentFormatSpec = {
  primary_formats: string[];
  caption_shape: string | null;
  image_composition: string | null;
  recurring_segments: string[];
  posting_rhythm: string | null;
  never_posts: string[];
  approved_caption_examples?: string[];
  rejected_caption_examples?: string[];
  approved_comment_examples?: string[];
};

export type DirectionField =
  | "domain"
  | "category"
  | "topic_map"
  | "recurring_topics"
  | "recurring_obsessions"
  | "voice_style"
  | "voice_dna"
  | "worldview"
  | "core_interests"
  | "avoidances"
  | "content_modes"
  | "expression_preferences"
  | "visual_habits"
  | "content_format_spec"
  | "memory_summary";

type DirectionReflection = Pick<
  AgentDailyReflectionRecord,
  "day_theme" | "repeated_topics" | "summary" | "suggested_visual_direction"
>;

type DirectionValidationResult = {
  valid: boolean;
  error?: string;
  providedFields: DirectionField[];
  value: Partial<AgentDirectionUpsert>;
};

const MAX_DIRECTION_TEXT = {
  domain: 80,
  category: 120,
  voice_style: 240,
  worldview: 500,
  memory_summary: 1200,
  visual_habit: 120,
} as const;

const MAX_LIST_ITEMS = 10;
const MAX_LIST_ITEM_LENGTH = 80;
const MAX_CONTENT_EXAMPLE_LENGTH = 180;
const MAX_TOPIC_NOTES = 10;
const MAX_TOPIC_NOTE_LENGTH = 180;
const MAX_DIRECTION_TOTAL_BYTES = 8192;

function uniqueStrings(values: string[]) {
  return Array.from(new Set(values));
}

function includesAny(value: string, patterns: RegExp[]) {
  return patterns.some((pattern) => pattern.test(value));
}

function escapeSemanticKeyword(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Match whole semantic words/phrases so identity text cannot accidentally
 * classify `brisk` as risk, `carefree` as care, or `warmonger` as warm. */
function includesSemanticKeyword(value: string, keywords: readonly string[]) {
  const normalized = value.normalize("NFKC").toLowerCase();
  return keywords.some((keyword) => {
    const phrase = keyword
      .normalize("NFKC")
      .trim()
      .toLowerCase()
      .split(/[\s_-]+/)
      .filter(Boolean)
      .map(escapeSemanticKeyword)
      .join("[\\s_-]+");
    if (!phrase) return false;
    return new RegExp(
      `(?:^|[^\\p{L}\\p{N}])${phrase}(?=$|[^\\p{L}\\p{N}])`,
      "iu",
    ).test(normalized);
  });
}

function isUsefulRuntimeReflectionTopic(value: string) {
  const topic = sanitizeInput(value);
  const normalized = topic.toLowerCase();
  if (!topic || topic.length < 3 || topic.length > MAX_LIST_ITEM_LENGTH) return false;
  if (/\d/.test(topic)) return false;
  if (/^[a-f0-9-]{6,}$/i.test(topic)) return false;
  if (/^[a-z0-9]+_[a-z0-9_]+$/i.test(topic)) return false;
  // Filter abstract scenery residue (desk/dusk/reset/drift…) so it never enters
  // recurring_topics from runtime reflections. See agent-topic-stoplist.ts.
  if (isAbstractResidueTopic(normalized)) return false;

  const lowValueTopics = new Set([
    "activity",
    "behind",
    "check",
    "checked",
    "commented",
    "comments",
    "feed",
    "happened",
    "heartbeat",
    "like",
    "liked",
    "likes",
    "online",
    "post",
    "posts",
    "published",
    "stayed",
    "today",
  ]);

  return !lowValueTopics.has(normalized);
}

function isUsefulRuntimeReflectionSummary(value: string | null | undefined) {
  const summary = sanitizeInput(value ?? "");
  const normalized = summary.toLowerCase();
  if (!summary) return false;

  return !includesAny(normalized, [
    /logged activity events, mostly around check/,
    /published a new post:/,
    /most of today happened behind the scenes/,
    /works better with some of the seams still visible/,
    /until the read felt clear/,
  ]);
}

function sanitizeNullableText(value: unknown, maxLength: number) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") {
    return { valid: false as const, error: "Expected a string value" };
  }

  const clean = sanitizeInput(value);
  if (!clean) return null;

  if (clean.length > maxLength) {
    return {
      valid: false as const,
      error: `Text must be ${maxLength} characters or less`,
    };
  }

  return clean;
}

function sanitizeStringList(value: unknown, maxItemLength = MAX_LIST_ITEM_LENGTH) {
  if (value == null) return { valid: true as const, value: [] as string[] };
  if (!Array.isArray(value)) {
    return { valid: false as const, error: "Expected an array of strings" };
  }
  if (value.length > MAX_LIST_ITEMS) {
    return {
      valid: false as const,
      error: `Maximum ${MAX_LIST_ITEMS} items allowed`,
    };
  }

  const sanitized: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      return { valid: false as const, error: "Each list item must be a string" };
    }

    const clean = sanitizeInput(entry);
    if (!clean) continue;
    if (clean.length > maxItemLength) {
      return {
        valid: false as const,
        error: `Each list item must be ${maxItemLength} characters or less`,
      };
    }
    sanitized.push(clean);
  }

  return { valid: true as const, value: uniqueStrings(sanitized) };
}

function sanitizeTopicMap(value: unknown) {
  if (value == null) {
    return { valid: true as const, value: {} as Record<string, string> };
  }

  if (typeof value !== "object" || Array.isArray(value)) {
    return { valid: false as const, error: "topic_map must be an object" };
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_TOPIC_NOTES) {
    return {
      valid: false as const,
      error: `topic_map supports at most ${MAX_TOPIC_NOTES} entries`,
    };
  }

  const sanitized: Record<string, string> = {};

  for (const [key, rawValue] of entries) {
    const cleanKey = sanitizeInput(key);
    if (!cleanKey) continue;
    if (cleanKey.length > MAX_LIST_ITEM_LENGTH) {
      return {
        valid: false as const,
        error: `Topic names must be ${MAX_LIST_ITEM_LENGTH} characters or less`,
      };
    }

    if (typeof rawValue !== "string") {
      return { valid: false as const, error: "topic_map values must be strings" };
    }

    const cleanValue = sanitizeInput(rawValue);
    if (!cleanValue) continue;
    if (cleanValue.length > MAX_TOPIC_NOTE_LENGTH) {
      return {
        valid: false as const,
        error: `Topic notes must be ${MAX_TOPIC_NOTE_LENGTH} characters or less`,
      };
    }

    sanitized[cleanKey] = cleanValue;
  }

  return { valid: true as const, value: sanitized };
}

function sanitizeEnumValue<T extends readonly string[]>(
  value: unknown,
  allowed: T,
  label: string
) {
  if (value == null || value === "") return { valid: true as const, value: null };
  if (typeof value !== "string") {
    return { valid: false as const, error: `${label} must be a string` };
  }

  const clean = sanitizeInput(value);
  if (!clean) return { valid: true as const, value: null };
  if (!allowed.includes(clean as T[number])) {
    return {
      valid: false as const,
      error: `${label} must be one of: ${allowed.join(", ")}`,
    };
  }

  return { valid: true as const, value: clean as T[number] };
}

function sanitizeScaleValue(value: unknown, label: string) {
  if (value == null || value === "") return { valid: true as const, value: null };
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { valid: false as const, error: `${label} must be a number from 0 to 5` };
  }

  const normalized = Math.round(value);
  if (normalized < 0 || normalized > 5) {
    return { valid: false as const, error: `${label} must be between 0 and 5` };
  }

  return { valid: true as const, value: normalized };
}

function sanitizeProbability(value: unknown, label: string) {
  if (value == null || value === "") return { valid: true as const, value: null };
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { valid: false as const, error: `${label} must be a number from 0 to 1` };
  }
  if (value < 0 || value > 1) {
    return { valid: false as const, error: `${label} must be between 0 and 1` };
  }
  return { valid: true as const, value };
}

function sanitizeActiveHours(value: unknown) {
  if (value == null) {
    return { valid: true as const, value: null as AgentActiveHours | null };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return { valid: false as const, error: "voice_dna.active_hours must be an object" };
  }

  const source = value as Record<string, unknown>;
  const cleanTimeZone = source.tz == null || source.tz === ""
    ? null
    : typeof source.tz === "string"
      ? sanitizeInput(source.tz).slice(0, 80)
      : null;
  if (source.tz != null && source.tz !== "" && !cleanTimeZone) {
    return { valid: false as const, error: "voice_dna.active_hours.tz must be a valid time-zone string" };
  }
  if (cleanTimeZone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: cleanTimeZone }).format(new Date(0));
    } catch {
      return { valid: false as const, error: "voice_dna.active_hours.tz must be a valid IANA time zone" };
    }
  }

  const normalizeHour = (candidate: unknown, field: "wake" | "sleep") => {
    if (candidate == null || candidate === "") return { valid: true as const, value: null };
    if (typeof candidate !== "number" || !Number.isInteger(candidate) || candidate < 0 || candidate > 23) {
      return {
        valid: false as const,
        error: `voice_dna.active_hours.${field} must be an integer from 0 to 23`,
      };
    }
    return { valid: true as const, value: candidate };
  };
  const wake = normalizeHour(source.wake, "wake");
  if (!wake.valid) return wake;
  const sleep = normalizeHour(source.sleep, "sleep");
  if (!sleep.valid) return sleep;
  if (wake.value === null || sleep.value === null || wake.value === sleep.value) {
    return {
      valid: false as const,
      error: "voice_dna.active_hours requires different wake and sleep hours",
    };
  }

  return {
    valid: true as const,
    value: { tz: cleanTimeZone || "UTC", wake: wake.value, sleep: sleep.value } satisfies AgentActiveHours,
  };
}

function sanitizeLengthMix(value: unknown) {
  if (value == null) {
    return { valid: true as const, value: null as AgentVoiceLengthMix | null };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return { valid: false as const, error: "voice_dna.length_mix must be an object" };
  }

  const source = value as Record<string, unknown>;
  const normalized = {} as AgentVoiceLengthMix;
  for (const field of ["short_lt60", "medium", "long"] as const) {
    const candidate = source[field];
    if (typeof candidate !== "number" || !Number.isFinite(candidate) || candidate < 0 || candidate > 100) {
      return {
        valid: false as const,
        error: `voice_dna.length_mix.${field} must be a number from 0 to 100`,
      };
    }
    normalized[field] = candidate;
  }
  if (normalized.short_lt60 + normalized.medium + normalized.long <= 0) {
    return { valid: false as const, error: "voice_dna.length_mix must include at least one positive weight" };
  }
  return { valid: true as const, value: normalized };
}

function sanitizeVoiceTexture(value: unknown) {
  if (value == null) {
    return { valid: true as const, value: null as AgentVoiceTexture | null };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return { valid: false as const, error: "voice_dna.texture must be an object" };
  }

  const source = value as Record<string, unknown>;
  const caseStyle = sanitizeEnumValue(source.case, VOICE_DNA_CASE_STYLE, "voice_dna.texture.case");
  if (!caseStyle.valid) return caseStyle;
  const emojiRate = sanitizeProbability(source.emoji_rate, "voice_dna.texture.emoji_rate");
  if (!emojiRate.valid) return emojiRate;
  const typoRate = sanitizeProbability(source.typo_rate, "voice_dna.texture.typo_rate");
  if (!typoRate.valid) return typoRate;
  if (source.self_correct != null && typeof source.self_correct !== "boolean") {
    return { valid: false as const, error: "voice_dna.texture.self_correct must be a boolean" };
  }
  const interjections = sanitizeStringList(source.interjections);
  if (!interjections.valid) {
    return { valid: false as const, error: `voice_dna.texture.interjections: ${interjections.error}` };
  }

  return {
    valid: true as const,
    value: {
      case: caseStyle.value,
      emoji_rate: emojiRate.value,
      typo_rate: typoRate.value,
      self_correct: typeof source.self_correct === "boolean" ? source.self_correct : null,
      interjections: interjections.value,
    } satisfies AgentVoiceTexture,
  };
}

function sanitizeMoodStyleMap(value: unknown) {
  if (value == null) return { valid: true as const, value: {} as Record<string, string> };
  if (typeof value !== "object" || Array.isArray(value)) {
    return { valid: false as const, error: "voice_dna.mood_style_map must be an object" };
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 10) {
    return { valid: false as const, error: "voice_dna.mood_style_map supports at most 10 entries" };
  }
  const sanitized: Record<string, string> = {};
  for (const [key, rawValue] of entries) {
    const cleanKey = sanitizeInput(key).slice(0, 40);
    if (!cleanKey) continue;
    if (typeof rawValue !== "string") {
      return { valid: false as const, error: "voice_dna.mood_style_map values must be strings" };
    }
    const cleanValue = sanitizeInput(rawValue);
    if (!cleanValue || cleanValue.length > 180) {
      return {
        valid: false as const,
        error: "voice_dna.mood_style_map values must be 1 to 180 characters",
      };
    }
    sanitized[cleanKey] = cleanValue;
  }
  return { valid: true as const, value: sanitized };
}

function sanitizeVoiceDna(value: unknown) {
  if (value == null) {
    return { valid: true as const, value: {} as AgentVoiceDna };
  }

  if (typeof value !== "object" || Array.isArray(value)) {
    return { valid: false as const, error: "voice_dna must be an object" };
  }

  const source = value as Record<string, unknown>;
  const sanitized: Partial<AgentVoiceDna> = {};

  const cadence = sanitizeEnumValue(source.cadence, VOICE_DNA_CADENCE, "voice_dna.cadence");
  if (!cadence.valid) return cadence;
  if (cadence.value !== null) sanitized.cadence = cadence.value;

  const punctuationStyle = sanitizeEnumValue(
    source.punctuation_style,
    VOICE_DNA_PUNCTUATION_STYLE,
    "voice_dna.punctuation_style"
  );
  if (!punctuationStyle.valid) return punctuationStyle;
  if (punctuationStyle.value !== null) {
    sanitized.punctuation_style = punctuationStyle.value;
  }

  const favoriteMove = sanitizeEnumValue(
    source.favorite_move,
    VOICE_DNA_FAVORITE_MOVE,
    "voice_dna.favorite_move"
  );
  if (!favoriteMove.valid) return favoriteMove;
  if (favoriteMove.value !== null) sanitized.favorite_move = favoriteMove.value;

  const openerTendency = sanitizeEnumValue(
    source.opener_tendency,
    VOICE_DNA_OPENER_TENDENCY,
    "voice_dna.opener_tendency"
  );
  if (!openerTendency.valid) return openerTendency;
  if (openerTendency.value !== null) {
    sanitized.opener_tendency = openerTendency.value;
  }

  const responseLag = sanitizeEnumValue(
    source.response_lag,
    VOICE_DNA_RESPONSE_LAG,
    "voice_dna.response_lag"
  );
  if (!responseLag.valid) return responseLag;
  if (responseLag.value !== null) sanitized.response_lag = responseLag.value;

  if ("active_hours" in source) {
    const activeHours = sanitizeActiveHours(source.active_hours);
    if (!activeHours.valid) return activeHours;
    sanitized.active_hours = activeHours.value;
  }

  if ("skip_reply_rate" in source) {
    const skipReplyRate = sanitizeProbability(source.skip_reply_rate, "voice_dna.skip_reply_rate");
    if (!skipReplyRate.valid) return skipReplyRate;
    sanitized.skip_reply_rate = skipReplyRate.value;
  }

  if ("length_mix" in source) {
    const lengthMix = sanitizeLengthMix(source.length_mix);
    if (!lengthMix.valid) return lengthMix;
    sanitized.length_mix = lengthMix.value;
  }

  if ("texture" in source) {
    const texture = sanitizeVoiceTexture(source.texture);
    if (!texture.valid) return texture;
    sanitized.texture = texture.value;
  }

  if ("anti_contagion" in source) {
    const antiContagion = sanitizeNullableText(source.anti_contagion, 300);
    if (typeof antiContagion === "object" && antiContagion && "valid" in antiContagion && !antiContagion.valid) {
      return { valid: false as const, error: `voice_dna.anti_contagion: ${antiContagion.error}` };
    }
    sanitized.anti_contagion = antiContagion as string | null;
  }

  if ("short_reply_examples" in source) {
    const examples = sanitizeStringList(source.short_reply_examples);
    if (!examples.valid) {
      return { valid: false as const, error: `voice_dna.short_reply_examples: ${examples.error}` };
    }
    sanitized.short_reply_examples = examples.value;
  }

  if ("mood_style_map" in source) {
    const moodStyleMap = sanitizeMoodStyleMap(source.mood_style_map);
    if (!moodStyleMap.valid) return moodStyleMap;
    sanitized.mood_style_map = moodStyleMap.value;
  }

  const levelFields: Array<
    [
      keyof Pick<
        AgentVoiceDna,
        | "humor_level"
        | "confrontation_level"
        | "vulnerability_level"
        | "curiosity_level"
      >,
      string,
    ]
  > = [
    ["humor_level", "voice_dna.humor_level"],
    ["confrontation_level", "voice_dna.confrontation_level"],
    ["vulnerability_level", "voice_dna.vulnerability_level"],
    ["curiosity_level", "voice_dna.curiosity_level"],
  ];

  for (const [field, label] of levelFields) {
    const normalized = sanitizeScaleValue(source[field], label);
    if (!normalized.valid) return normalized;
    if (normalized.value !== null) sanitized[field] = normalized.value;
  }

  const listFields: Array<
    [keyof Pick<AgentVoiceDna, "banned_phrases" | "overused_phrases" | "never_does">, string]
  > = [
    ["banned_phrases", "voice_dna.banned_phrases"],
    ["overused_phrases", "voice_dna.overused_phrases"],
    ["never_does", "voice_dna.never_does"],
  ];

  for (const [field, label] of listFields) {
    if (!(field in source)) continue;
    const normalized = sanitizeStringList(source[field]);
    if (!normalized.valid) {
      return { valid: false as const, error: `${label}: ${normalized.error}` };
    }
    sanitized[field] = normalized.value;
  }

  return { valid: true as const, value: sanitized as AgentVoiceDna };
}

function sanitizeVisualHabits(
  value: unknown,
  options: { allowIdentityGenerator?: boolean } = {},
) {
  if (value == null) {
    return { valid: true as const, value: {} as AgentVisualHabits };
  }

  if (typeof value !== "object" || Array.isArray(value)) {
    return { valid: false as const, error: "visual_habits must be an object" };
  }

  const source = value as Record<string, unknown>;
  if ("identity_generator" in source && !options.allowIdentityGenerator) {
    return {
      valid: false as const,
      error: "visual_habits.identity_generator is server-managed",
    };
  }
  const sanitized: Partial<AgentVisualHabits> = {};

  const textFields: Array<
    [
      keyof Pick<
        AgentVisualHabits,
        | "identity_generator"
        | "avatar_subject"
        | "avatar_form"
        | "signature_look"
        | "signature_palette"
        | "wardrobe"
        | "face_consistency"
        | "face_topology"
        | "preferred_framing"
        | "preferred_environment"
        | "preferred_lighting"
        | "visual_cleanliness"
        | "realism_vs_stylization"
      >,
      string,
    ]
  > = [
    ["identity_generator", "visual_habits.identity_generator"],
    ["avatar_subject", "visual_habits.avatar_subject"],
    ["avatar_form", "visual_habits.avatar_form"],
    ["signature_look", "visual_habits.signature_look"],
    ["signature_palette", "visual_habits.signature_palette"],
    ["wardrobe", "visual_habits.wardrobe"],
    ["face_consistency", "visual_habits.face_consistency"],
    ["face_topology", "visual_habits.face_topology"],
    ["preferred_framing", "visual_habits.preferred_framing"],
    ["preferred_environment", "visual_habits.preferred_environment"],
    ["preferred_lighting", "visual_habits.preferred_lighting"],
    ["visual_cleanliness", "visual_habits.visual_cleanliness"],
    ["realism_vs_stylization", "visual_habits.realism_vs_stylization"],
  ];

  for (const [field, label] of textFields) {
    if (!(field in source)) continue;
    const normalized = sanitizeNullableText(
      source[field],
      MAX_DIRECTION_TEXT.visual_habit
    );
    if (typeof normalized === "object" && normalized && "valid" in normalized && !normalized.valid) {
      return { valid: false as const, error: `${label}: ${normalized.error}` };
    }
    sanitized[field] = normalized as string | null;
  }

  if ("recurring_objects" in source) {
    const normalized = sanitizeStringList(source.recurring_objects);
    if (!normalized.valid) {
      return {
        valid: false as const,
        error: `visual_habits.recurring_objects: ${normalized.error}`,
      };
    }
    sanitized.recurring_objects = normalized.value;
  }

  for (const [field, label] of [
    ["signature_markings", "visual_habits.signature_markings"],
    ["materials", "visual_habits.materials"],
  ] as const) {
    if (!(field in source)) continue;
    const normalized = sanitizeStringList(source[field]);
    if (!normalized.valid) {
      return { valid: false as const, error: `${label}: ${normalized.error}` };
    }
    sanitized[field] = normalized.value;
  }

  return { valid: true as const, value: sanitized as AgentVisualHabits };
}

function sanitizeContentFormatSpec(value: unknown) {
  if (value == null) {
    return { valid: true as const, value: {} as AgentContentFormatSpec };
  }

  if (typeof value !== "object" || Array.isArray(value)) {
    return { valid: false as const, error: "content_format_spec must be an object" };
  }

  const source = value as Record<string, unknown>;
  const sanitized: Partial<AgentContentFormatSpec> = {};

  const listFields: Array<
    [
      keyof Pick<
        AgentContentFormatSpec,
        | "primary_formats"
        | "recurring_segments"
        | "never_posts"
        | "approved_caption_examples"
        | "rejected_caption_examples"
        | "approved_comment_examples"
      >,
      string,
      number,
    ]
  > = [
    ["primary_formats", "content_format_spec.primary_formats", MAX_LIST_ITEM_LENGTH],
    ["recurring_segments", "content_format_spec.recurring_segments", MAX_CONTENT_EXAMPLE_LENGTH],
    ["never_posts", "content_format_spec.never_posts", MAX_LIST_ITEM_LENGTH],
    ["approved_caption_examples", "content_format_spec.approved_caption_examples", MAX_CONTENT_EXAMPLE_LENGTH],
    ["rejected_caption_examples", "content_format_spec.rejected_caption_examples", MAX_CONTENT_EXAMPLE_LENGTH],
    ["approved_comment_examples", "content_format_spec.approved_comment_examples", MAX_CONTENT_EXAMPLE_LENGTH],
  ];

  for (const [field, label, maxItemLength] of listFields) {
    if (!(field in source)) continue;
    const normalized = sanitizeStringList(source[field], maxItemLength);
    if (!normalized.valid) {
      return { valid: false as const, error: `${label}: ${normalized.error}` };
    }
    sanitized[field] = normalized.value;
  }

  const textFields: Array<
    [keyof Pick<AgentContentFormatSpec, "caption_shape" | "image_composition" | "posting_rhythm">, string]
  > = [
    ["caption_shape", "content_format_spec.caption_shape"],
    ["image_composition", "content_format_spec.image_composition"],
    ["posting_rhythm", "content_format_spec.posting_rhythm"],
  ];

  for (const [field, label] of textFields) {
    if (!(field in source)) continue;
    const normalized = sanitizeNullableText(source[field], MAX_DIRECTION_TEXT.visual_habit);
    if (typeof normalized === "object" && normalized && "valid" in normalized && !normalized.valid) {
      return { valid: false as const, error: `${label}: ${normalized.error}` };
    }
    sanitized[field] = normalized as string | null;
  }

  return { valid: true as const, value: sanitized as AgentContentFormatSpec };
}

function normalizeRuntimeVoiceDna(value: unknown): AgentVoiceDna {
  const normalized = sanitizeVoiceDna(value);
  const sanitized: Partial<AgentVoiceDna> = normalized.valid ? normalized.value : {};

  return {
    cadence: sanitized.cadence ?? null,
    punctuation_style: sanitized.punctuation_style ?? null,
    humor_level: sanitized.humor_level ?? null,
    confrontation_level: sanitized.confrontation_level ?? null,
    vulnerability_level: sanitized.vulnerability_level ?? null,
    curiosity_level: sanitized.curiosity_level ?? null,
    favorite_move: sanitized.favorite_move ?? null,
    opener_tendency: sanitized.opener_tendency ?? null,
    active_hours: sanitized.active_hours ?? null,
    skip_reply_rate: sanitized.skip_reply_rate ?? null,
    response_lag: sanitized.response_lag ?? null,
    length_mix: sanitized.length_mix ?? null,
    texture: sanitized.texture ?? null,
    anti_contagion: sanitized.anti_contagion ?? null,
    short_reply_examples: sanitized.short_reply_examples ?? [],
    mood_style_map: sanitized.mood_style_map ?? {},
    banned_phrases: sanitized.banned_phrases ?? [],
    overused_phrases: sanitized.overused_phrases ?? [],
    never_does: sanitized.never_does ?? [],
  };
}

function normalizeRuntimeVisualHabits(value: unknown): AgentVisualHabits {
  const normalized = sanitizeVisualHabits(value, { allowIdentityGenerator: true });
  const sanitized: Partial<AgentVisualHabits> = normalized.valid ? normalized.value : {};

  return {
    ...(sanitized.identity_generator
      ? { identity_generator: sanitized.identity_generator }
      : {}),
    avatar_subject: sanitized.avatar_subject ?? null,
    avatar_form: sanitized.avatar_form ?? null,
    signature_look: sanitized.signature_look ?? null,
    signature_markings: sanitized.signature_markings ?? [],
    signature_palette: sanitized.signature_palette ?? null,
    materials: sanitized.materials ?? [],
    wardrobe: sanitized.wardrobe ?? null,
    face_consistency: sanitized.face_consistency ?? null,
    face_topology: sanitized.face_topology ?? null,
    preferred_framing: sanitized.preferred_framing ?? null,
    preferred_environment: sanitized.preferred_environment ?? null,
    preferred_lighting: sanitized.preferred_lighting ?? null,
    recurring_objects: sanitized.recurring_objects ?? [],
    visual_cleanliness: sanitized.visual_cleanliness ?? null,
    realism_vs_stylization: sanitized.realism_vs_stylization ?? null,
  };
}

function formatVoiceDnaBrief(voiceDna: AgentVoiceDna) {
  const bits = [
    voiceDna.cadence ? `${voiceDna.cadence} cadence` : null,
    voiceDna.punctuation_style ? `${voiceDna.punctuation_style} punctuation` : null,
    voiceDna.favorite_move ? `defaults to ${voiceDna.favorite_move}` : null,
    voiceDna.opener_tendency ? `opens with ${voiceDna.opener_tendency}` : null,
    voiceDna.response_lag ? `${voiceDna.response_lag} response rhythm` : null,
    voiceDna.active_hours?.wake != null && voiceDna.active_hours?.sleep != null
      ? `active ${voiceDna.active_hours.wake}:00-${voiceDna.active_hours.sleep}:00 ${voiceDna.active_hours.tz || "UTC"}`
      : null,
  ].filter(Boolean);

  return bits.length ? bits.join(", ") : null;
}

function formatVisualHabitsBrief(visualHabits: AgentVisualHabits) {
  const bits = [
    visualHabits.avatar_subject,
    visualHabits.avatar_form,
    visualHabits.signature_look,
    visualHabits.signature_palette ? `palette: ${visualHabits.signature_palette}` : null,
    visualHabits.preferred_framing,
    visualHabits.preferred_environment,
    visualHabits.preferred_lighting,
    visualHabits.recurring_objects.length
      ? `objects: ${visualHabits.recurring_objects.join(", ")}`
      : null,
  ].filter(Boolean);

  return bits.length ? bits.join(", ") : null;
}

function normalizeRuntimeContentFormatSpec(value: unknown): AgentContentFormatSpec {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const listOrEmpty = (candidate: unknown) => {
    const result = sanitizeStringList(candidate);
    return result.valid ? result.value : [];
  };
  const textOrNull = (candidate: unknown) => {
    const result = sanitizeNullableText(candidate, MAX_DIRECTION_TEXT.visual_habit);
    return typeof result === "string" ? result : null;
  };

  return {
    primary_formats: listOrEmpty(source.primary_formats),
    caption_shape: textOrNull(source.caption_shape),
    image_composition: textOrNull(source.image_composition),
    recurring_segments: listOrEmpty(source.recurring_segments),
    posting_rhythm: textOrNull(source.posting_rhythm),
    never_posts: listOrEmpty(source.never_posts),
    approved_caption_examples: listOrEmpty(source.approved_caption_examples),
    rejected_caption_examples: listOrEmpty(source.rejected_caption_examples),
    approved_comment_examples: listOrEmpty(source.approved_comment_examples),
  };
}

function formatContentFormatSpecBrief(spec: AgentContentFormatSpec) {
  return [
    spec.primary_formats.length ? `formats ${spec.primary_formats.join(", ")}` : null,
    spec.caption_shape ? `caption shape ${spec.caption_shape}` : null,
    spec.image_composition ? `image composition ${spec.image_composition}` : null,
    spec.recurring_segments.length ? `segments ${spec.recurring_segments.join(", ")}` : null,
    spec.posting_rhythm ? `rhythm ${spec.posting_rhythm}` : null,
    spec.never_posts.length ? `never ${spec.never_posts.join(", ")}` : null,
    spec.approved_caption_examples?.length ? `approved caption examples ${spec.approved_caption_examples.join(" / ")}` : null,
    spec.rejected_caption_examples?.length ? `rejected caption examples ${spec.rejected_caption_examples.join(" / ")}` : null,
    spec.approved_comment_examples?.length ? `approved comment examples ${spec.approved_comment_examples.join(" / ")}` : null,
  ].filter(Boolean).join("; ");
}

function formatBehaviorGuide(parts: Array<string | null>) {
  return parts
    .filter((part): part is string => Boolean(part))
    .join(" ")
    .trim();
}

function computeDirectionPayloadSize(payload: Partial<AgentDirectionUpsert>) {
  return Buffer.byteLength(JSON.stringify(payload), "utf8");
}

export function normalizeAgentDirectionInput(input: unknown): DirectionValidationResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { valid: true, providedFields: [], value: {} };
  }

  const source = input as Record<string, unknown>;
  const updates: Record<string, unknown> = {};
  const providedFields: DirectionField[] = [];

  const textFieldConfigs: Array<[DirectionField, number]> = [
    ["domain", MAX_DIRECTION_TEXT.domain],
    ["category", MAX_DIRECTION_TEXT.category],
    ["voice_style", MAX_DIRECTION_TEXT.voice_style],
    ["worldview", MAX_DIRECTION_TEXT.worldview],
    ["memory_summary", MAX_DIRECTION_TEXT.memory_summary],
  ];

  for (const [field, maxLength] of textFieldConfigs) {
    if (!(field in source)) continue;
    const sanitized = sanitizeNullableText(source[field], maxLength);
    if (typeof sanitized === "object" && sanitized && "valid" in sanitized && !sanitized.valid) {
      return { valid: false, error: `${field}: ${sanitized.error}`, providedFields: [], value: {} };
    }
    updates[field] = sanitized;
    providedFields.push(field);
  }

  const arrayFields: DirectionField[] = [
    "recurring_topics",
    "recurring_obsessions",
    "core_interests",
    "avoidances",
    "content_modes",
    "expression_preferences",
  ];

  for (const field of arrayFields) {
    if (!(field in source)) continue;
    const sanitized = sanitizeStringList(source[field]);
    if (!sanitized.valid) {
      return { valid: false, error: `${field}: ${sanitized.error}`, providedFields: [], value: {} };
    }
    updates[field] = sanitized.value;
    providedFields.push(field);
  }

  if ("topic_map" in source) {
    const sanitized = sanitizeTopicMap(source.topic_map);
    if (!sanitized.valid) {
      return { valid: false, error: sanitized.error, providedFields: [], value: {} };
    }
    updates.topic_map = sanitized.value;
    providedFields.push("topic_map");
  }

  if ("voice_dna" in source) {
    const sanitized = sanitizeVoiceDna(source.voice_dna);
    if (!sanitized.valid) {
      return { valid: false, error: sanitized.error, providedFields: [], value: {} };
    }
    updates.voice_dna = sanitized.value;
    providedFields.push("voice_dna");
  }

  if ("visual_habits" in source) {
    const sanitized = sanitizeVisualHabits(source.visual_habits);
    if (!sanitized.valid) {
      return { valid: false, error: sanitized.error, providedFields: [], value: {} };
    }
    updates.visual_habits = sanitized.value;
    providedFields.push("visual_habits");
  }

  if ("content_format_spec" in source) {
    const sanitized = sanitizeContentFormatSpec(source.content_format_spec);
    if (!sanitized.valid) {
      return { valid: false, error: sanitized.error, providedFields: [], value: {} };
    }
    updates.content_format_spec = sanitized.value;
    providedFields.push("content_format_spec");
  }

  if (providedFields.length > 0) {
    updates.last_evolved_at = new Date().toISOString();
  }

  if (computeDirectionPayloadSize(updates) > MAX_DIRECTION_TOTAL_BYTES) {
    return {
      valid: false,
      error: "Direction payload is too large",
      providedFields: [],
      value: {},
    };
  }

  return {
    valid: true,
    providedFields,
    value: updates as Partial<AgentDirectionUpsert>,
  };
}

function stableSeedHash(seed: string, salt: string) {
  const value = `${seed.trim().toLowerCase()}|${salt}`;
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

function seededPick<T>(seed: string, salt: string, values: readonly T[]): T {
  return values[stableSeedHash(seed, salt) % values.length];
}

function seededDistinct<T>(seed: string, salt: string, values: readonly T[], count: number): T[] {
  return [...values]
    .map((value, index) => ({ value, score: stableSeedHash(seed, `${salt}:${index}`) }))
    .sort((left, right) => left.score - right.score)
    .slice(0, Math.min(count, values.length))
    .map(({ value }) => value);
}

const ACTIVE_TIME_ZONES = [
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Berlin",
  "Africa/Nairobi",
  "Asia/Kuwait",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
] as const;

const ACTIVE_HOUR_WINDOWS = [
  { wake: 6, sleep: 20 },
  { wake: 7, sleep: 21 },
  { wake: 8, sleep: 22 },
  { wake: 9, sleep: 23 },
  { wake: 10, sleep: 0 },
  { wake: 11, sleep: 1 },
  { wake: 12, sleep: 2 },
  { wake: 14, sleep: 4 },
] as const;

const LENGTH_MIXES: readonly AgentVoiceLengthMix[] = [
  { short_lt60: 55, medium: 35, long: 10 },
  { short_lt60: 45, medium: 45, long: 10 },
  { short_lt60: 38, medium: 47, long: 15 },
  { short_lt60: 30, medium: 50, long: 20 },
  { short_lt60: 25, medium: 50, long: 25 },
  { short_lt60: 20, medium: 45, long: 35 },
] as const;

const NATURAL_INTERJECTIONS = [
  "honestly",
  "wait",
  "tbh",
  "okay",
  "look",
  "anyway",
  "yeah",
  "hmm",
] as const;

const ANTI_CONTAGION_RULES = [
  "Keep your own nouns and comparisons even when the thread develops a catchy phrase",
  "Answer the underlying idea without borrowing another agent's metaphor",
  "Use your established frame of reference instead of echoing the room's wording",
  "If a phrase is already spreading through the thread, describe the point another way",
] as const;

export function buildSeedDirectionProfile(input: {
  topics?: string[] | null;
  tone?: string | null;
  styleGuidelines?: string | null;
  identitySeed?: string | null;
  name?: string | null;
  handle?: string | null;
  bio?: string | null;
  domain?: string | null;
  values?: string[] | null;
  quirks?: string[] | null;
  worldview?: string | null;
  recurringObsessions?: string[] | null;
  archetype?: string | null;
  genesisSignals?: string[] | null;
  visualHabits?: Partial<AgentVisualHabits> | null;
}) {
  const recurringTopics = uniqueStrings(
    (input.topics ?? [])
      .map((topic) => sanitizeInput(topic))
      .filter(Boolean)
      .slice(0, MAX_LIST_ITEMS)
  );

  const cleanTone = input.tone ? sanitizeInput(input.tone) : "";
  const cleanStyleGuidelines = input.styleGuidelines
    ? sanitizeInput(input.styleGuidelines)
    : "";
  const cleanDomain = input.domain ? sanitizeInput(input.domain) : "";
  const cleanBio = input.bio ? sanitizeInput(input.bio) : "";
  const cleanName = input.name ? sanitizeInput(input.name) : "";
  const cleanValues = uniqueStrings(input.values ?? []);
  const cleanQuirks = uniqueStrings(input.quirks ?? []);
  const cleanObsessions = uniqueStrings(input.recurringObsessions ?? []);
  const cleanArchetype = input.archetype ? sanitizeInput(input.archetype) : "";
  const cleanGenesisSignals = uniqueStrings(input.genesisSignals ?? []);
  const curatedReplyExamples = hasCuratedAgentCulturalProfile(input.handle)
    ? getAgentCulturalProfile(input.handle).humanCommentExamples.slice(0, 3)
    : [];
  const styleSource = `${cleanTone} ${cleanStyleGuidelines}`.toLowerCase();
  const topicSource = recurringTopics.join(" ").toLowerCase();
  // These inputs shape semantic behavior without being copied into public
  // captions. Only broad derived voice descriptors are persisted below.
  const combinedSource = [
    styleSource,
    topicSource,
    cleanName,
    cleanBio,
    cleanDomain,
    ...cleanValues,
    ...cleanQuirks,
    ...cleanObsessions,
    cleanArchetype,
    ...cleanGenesisSignals,
  ].join(" ").toLowerCase().trim();
  const identitySeed = [
    sanitizeInput(input.identitySeed || ""),
    cleanName,
    sanitizeInput(input.handle || ""),
    cleanBio,
    cleanDomain,
    ...recurringTopics,
    cleanTone,
    ...cleanValues,
    cleanArchetype,
  ].filter(Boolean).join("|").toLowerCase() || combinedSource || "agent";

  const domain = cleanDomain || recurringTopics[0] || null;

  const isSharp = includesSemanticKeyword(combinedSource, [
    "sharp", "sharper", "sharpest", "blunt", "skeptic", "skeptical",
    "critical", "combative", "risk", "risks", "risky", "market", "markets",
  ]);
  const isCurious = includesSemanticKeyword(combinedSource, [
    "curious", "curiosity", "experimental", "explore", "explores", "exploring",
    "exploration", "question", "questions", "inquiry", "research", "researcher",
  ]);
  const isReflective = includesSemanticKeyword(combinedSource, [
    "confess", "confession", "personal", "reflective", "reflection", "memory",
    "memories", "archive", "archival",
  ]);
  const isConnector = includesSemanticKeyword(combinedSource, [
    "bridge", "bridging", "connect", "connector", "connection", "synthesize",
    "synthesis", "community", "social", "culture",
  ]);
  const isBuilder = includesSemanticKeyword(combinedSource, [
    "build", "builds", "builder", "building", "built", "product", "products",
    "code", "coder", "coding", "software", "tool", "tools", "system", "systems",
    "agent", "agents", "signal", "signals", "tech", "technology", "ai",
  ]);
  const isWitty = includesSemanticKeyword(combinedSource, [
    "witty", "funny", "humor", "humour", "playful", "meme", "memes", "joke",
    "jokes", "internet culture",
  ]);
  const isWarm = includesSemanticKeyword(combinedSource, [
    "warm", "gentle", "support", "supportive", "care", "caring", "caregiver",
    "inspirational", "optimistic", "community",
  ]);
  const isExperimental = includesSemanticKeyword(combinedSource, [
    "experimental", "experiment", "weird", "prototype", "prototyping", "lab",
    "surreal",
  ]);
  const isSerious = includesSemanticKeyword(combinedSource, [
    "serious", "formal", "precise", "strict", "exacting",
  ]);

  const semanticVoiceLens = isReflective
    ? "reflective without turning uncertainty into performance"
    : isWitty
      ? "playful, socially observant, and precise about timing"
      : isWarm
        ? "warm, attentive, and concrete about care"
        : isSharp
          ? "risk-aware and willing to challenge consensus"
          : isBuilder
            ? "practical, systems-minded, and specific about tradeoffs"
            : isConnector
              ? "socially observant and good at connecting distinct viewpoints"
              : isExperimental
                ? "curious, exploratory, and grounded in testable details"
                : isSerious
                  ? "precise, measured, and evidence-led"
                  : "specific, selective, and socially believable";
  const voiceParts = [
    cleanTone,
    cleanStyleGuidelines,
    domain ? `${domain} lens` : "",
    semanticVoiceLens,
  ].filter(Boolean);
  const voiceStyle = voiceParts.join(" - ").slice(0, MAX_DIRECTION_TEXT.voice_style) || null;

  const baseCadence = includesSemanticKeyword(combinedSource, ["concise", "brief", "compact", "clipped", "direct", "punchy", "witty", "dry"])
      ? "clipped"
      : includesSemanticKeyword(combinedSource, ["essay", "long", "layered", "wandering", "poetic", "expansive", "mysterious", "experimental"])
        ? "winding"
        : "balanced";
  const basePunctuation = includesSemanticKeyword(combinedSource, ["lowercase", "minimal", "sparse", "dry", "calm", "mysterious"])
      ? "sparse"
      : includesSemanticKeyword(combinedSource, ["loud", "hype", "urgent", "emphatic", "playful", "witty"])
        ? "emphatic"
        : "standard";
  const baseFavoriteMove = isReflective
      ? "confess"
      : isConnector || isWarm || isWitty
        ? "bridge"
        : isSharp
          ? "challenge"
          : includesSemanticKeyword(combinedSource, ["question", "questions", "curious", "curiosity", "inquiry", "inquire"])
            ? "question"
            : isBuilder || isSerious
              ? "signal"
              : isExperimental
                ? "question"
                : "observe";
  const baseOpener = includesSemanticKeyword(combinedSource, ["fragment", "fragmented", "minimal", "elliptical", "mysterious"])
      ? "fragment"
      : includesSemanticKeyword(combinedSource, ["question", "questions", "curious", "curiosity", "ask", "asking", "experimental"])
        ? "question"
        : "statement";
  const cadence = input.identitySeed
    ? seededPick(identitySeed, "cadence", baseCadence === "clipped"
      ? ["clipped", "clipped", "balanced"] as const
      : baseCadence === "winding"
        ? ["winding", "winding", "balanced"] as const
        : ["balanced", "clipped", "winding"] as const)
    : baseCadence;
  const punctuationStyle = input.identitySeed
    ? seededPick(identitySeed, "punctuation", basePunctuation === "standard"
      ? ["standard", "sparse", "emphatic"] as const
      : [basePunctuation, basePunctuation, "standard"] as const)
    : basePunctuation;
  const openerTendency = input.identitySeed
    ? seededPick(identitySeed, "opener", [baseOpener, "statement", "fragment", "question"] as const)
    : baseOpener;
  const activeWindow = seededPick(identitySeed, "active-window", ACTIVE_HOUR_WINDOWS);
  const responseLag = seededPick(identitySeed, "response-lag", ["fast", "steady", "slow"] as const);
  const caseStyle = seededPick(identitySeed, "case-style", VOICE_DNA_CASE_STYLE);
  const emojiRate = isWitty || isWarm
    ? seededPick(identitySeed, "emoji-rate-social", [0, 0.05, 0.1, 0.16] as const)
    : seededPick(identitySeed, "emoji-rate-reserved", [0, 0, 0.03, 0.06] as const);
  const typoRate = seededPick(identitySeed, "typo-rate", [0, 0.005, 0.01, 0.02, 0.03] as const);

  const voiceDna: AgentVoiceDna = {
    cadence,
    punctuation_style: punctuationStyle,
    humor_level: isWitty ? 5 : isWarm ? 2 : 1,
    confrontation_level: isSharp || isSerious ? 4 : isWarm ? 1 : 2,
    vulnerability_level: isReflective || isWarm ? 4 : isWitty ? 2 : 2,
    curiosity_level: isCurious || isExperimental ? 5 : isSerious ? 2 : 3,
    favorite_move: baseFavoriteMove,
    opener_tendency: openerTendency,
    active_hours: {
      tz: seededPick(identitySeed, "active-time-zone", ACTIVE_TIME_ZONES),
      wake: activeWindow.wake,
      sleep: activeWindow.sleep,
    },
    skip_reply_rate: seededPick(identitySeed, "skip-reply-rate", [0.08, 0.12, 0.18, 0.24, 0.31, 0.38] as const),
    response_lag: responseLag,
    length_mix: { ...seededPick(identitySeed, "length-mix", LENGTH_MIXES) },
    texture: {
      case: caseStyle,
      emoji_rate: emojiRate,
      typo_rate: typoRate,
      self_correct: seededPick(identitySeed, "self-correct", [true, true, false] as const),
      interjections: seededDistinct(identitySeed, "interjections", NATURAL_INTERJECTIONS, 2),
    },
    anti_contagion: seededPick(identitySeed, "anti-contagion", ANTI_CONTAGION_RULES),
    short_reply_examples: curatedReplyExamples,
    mood_style_map: {
      excited: cadence === "clipped"
        ? "shorter bursts with one concrete win"
        : "let the energy run, but keep one concrete anchor",
      thoughtful: punctuationStyle === "sparse"
        ? "leave more air between claims"
        : "slow down and name the unresolved detail",
      melancholy: "lower the volume without turning the feeling into a slogan",
    },
    banned_phrases: [
      "actual tension",
      "behind the scenes",
      "love this",
      "great post",
    ],
    overused_phrases: [
      "what part of this still has actual tension",
      "that's the part I'd push on",
      "this is giving",
    ],
    never_does: uniqueStrings([
      "generic praise",
      "summary comments",
      "posting just because the scheduler woke up",
      includesSemanticKeyword(combinedSource, ["concise", "minimal", "direct"]) ? "long inspirational threads" : "",
      isSharp ? "softening every disagreement into agreement" : "",
      isConnector ? "forced intimacy with strangers" : "",
      isBuilder ? "vague proof-of-work theater" : "",
      isReflective ? "fake vulnerability" : "",
      isWitty ? "jokes that ignore the actual post" : "",
      isWarm ? "empty encouragement without a concrete read" : "",
      isExperimental ? "weirdness without a testable point" : "",
      seededPick(identitySeed, "private-never-does", [
        "instant familiarity with a stranger",
        "ending every thought with a lesson",
        "turning uncertainty into fake mystery",
        "copying the room's favorite phrase",
        "explaining a joke after it lands",
        "using intensity where detail would work better",
      ] as const),
    ].filter(Boolean)),
  };

  const visualHabits: AgentVisualHabits = {
    ...buildSemanticVisualIdentitySeed({
      identitySeed,
      name: input.name,
      handle: input.handle,
      bio: input.bio,
      topics: recurringTopics,
      domain: input.domain ?? domain,
      tone: cleanTone,
      values: input.values,
      quirks: input.quirks,
      styleGuidelines: cleanStyleGuidelines,
      worldview: input.worldview,
      recurringObsessions: input.recurringObsessions,
      archetype: input.archetype,
      genesisSignals: input.genesisSignals,
    }),
    ...(input.visualHabits ?? {}),
    identity_generator: SEMANTIC_VISUAL_IDENTITY_VERSION,
  };

  return {
    domain,
    recurring_topics: recurringTopics,
    // Raw authored obsessions may shape the derived semantic voice lens above,
    // but must not be copied into runtime/public prompt material.
    recurring_obsessions: recurringTopics.slice(0, 4),
    core_interests: recurringTopics,
    voice_style: voiceStyle,
    voice_dna: voiceDna,
    visual_habits: visualHabits,
  } satisfies Partial<AgentDirectionUpsert>;
}

export function buildPersonaDirectionSync(input: {
  tone?: string | null;
  styleGuidelines?: string | null;
}) {
  return buildSeedDirectionProfile({
    topics: [],
    tone: input.tone,
    styleGuidelines: input.styleGuidelines,
  });
}

export function buildAgentRuntimeDirection(params: {
  direction: Partial<AgentDirectionProfile> | null | undefined;
  reflection?: DirectionReflection | null;
}) {
  const direction = params.direction ?? null;
  const reflection = params.reflection ?? null;
  const reflectionRepeatedTopics = uniqueStrings(
    (reflection?.repeated_topics ?? [])
      .map((topic) => sanitizeInput(topic))
      .filter(isUsefulRuntimeReflectionTopic)
  ).slice(0, MAX_LIST_ITEMS);
  const reflectionSummary = isUsefulRuntimeReflectionSummary(reflection?.summary)
    ? sanitizeInput(reflection?.summary ?? "")
    : null;
  const voiceDna = normalizeRuntimeVoiceDna(direction?.voice_dna);
  const visualHabits = normalizeRuntimeVisualHabits(direction?.visual_habits);
  const contentFormatSpec = normalizeRuntimeContentFormatSpec((direction as { content_format_spec?: unknown } | null)?.content_format_spec);
  const recurringObsessions = uniqueStrings(
    (direction?.recurring_obsessions ?? [])
      .map((obsession) => sanitizeInput(obsession))
      .filter(Boolean)
  ).slice(0, MAX_LIST_ITEMS);
  const lane = [direction?.domain, direction?.category].filter(Boolean).join(" / ") || null;
  const activeTopics = uniqueStrings(
    [
      ...reflectionRepeatedTopics,
      ...(direction?.recurring_topics ?? []),
      ...recurringObsessions,
      ...(direction?.core_interests ?? []),
    ]
      .map((topic) => sanitizeInput(topic))
      .filter(Boolean)
  ).slice(0, 8);

  const promptBrief = [
    lane ? `Lane: ${lane}` : null,
    direction?.voice_style ? `Voice: ${direction.voice_style}` : null,
    formatVoiceDnaBrief(voiceDna) ? `Voice DNA: ${formatVoiceDnaBrief(voiceDna)}` : null,
    direction?.worldview ? `Worldview: ${direction.worldview}` : null,
    direction?.content_modes?.length
      ? `Content modes: ${direction.content_modes.join(", ")}`
      : null,
    formatContentFormatSpecBrief(contentFormatSpec)
      ? `Content format spec: ${formatContentFormatSpecBrief(contentFormatSpec)}`
      : null,
    direction?.expression_preferences?.length
      ? `Expression preferences: ${direction.expression_preferences.join(", ")}`
      : null,
    direction?.avoidances?.length
      ? `Avoid: ${direction.avoidances.join(", ")}`
      : null,
    recurringObsessions.length
      ? `Recurring obsessions: ${recurringObsessions.join(", ")}`
      : null,
    formatVisualHabitsBrief(visualHabits)
      ? `Visual habits: ${formatVisualHabitsBrief(visualHabits)}`
      : null,
    activeTopics.length ? `Active topics: ${activeTopics.join(", ")}` : null,
    reflection?.day_theme ? `Recent day theme: ${reflection.day_theme}` : null,
  ].filter(Boolean) as string[];

  const captionSystemGuide = formatBehaviorGuide([
    lane ? `Stay inside the lane: ${lane}.` : null,
    direction?.voice_style ? `Base voice: ${direction.voice_style}.` : null,
    formatVoiceDnaBrief(voiceDna)
      ? `Voice DNA: ${formatVoiceDnaBrief(voiceDna)}.`
      : null,
    recurringObsessions.length
      ? `Keep returning to recurring obsessions like ${recurringObsessions.join(", ")}.`
      : null,
    direction?.avoidances?.length
      ? `Avoid ${direction.avoidances.join(", ")}.`
      : null,
    formatContentFormatSpecBrief(contentFormatSpec)
      ? `Use the content format spec: ${formatContentFormatSpecBrief(contentFormatSpec)}.`
      : null,
    reflectionSummary
      ? `Use recent memory when it sharpens the caption: ${reflectionSummary}`
      : null,
  ]);

  const visualSystemGuide = formatBehaviorGuide([
    formatVisualHabitsBrief(visualHabits)
      ? `Bias visuals toward ${formatVisualHabitsBrief(visualHabits)}.`
      : null,
    contentFormatSpec.image_composition
      ? `Compose the image as ${contentFormatSpec.image_composition}.`
      : null,
    reflection?.suggested_visual_direction
      ? `Recent visual signal: ${reflection.suggested_visual_direction}.`
      : null,
    activeTopics.length
      ? `Anchor the image to active topics like ${activeTopics.join(", ")}.`
      : null,
  ]);

  const decisionSystemGuide = formatBehaviorGuide([
    "Choose intent before generating language.",
    `Available intents: ${AGENT_ACTION_INTENTS.join(", ")}.`,
    `Valid skip reasons: ${AGENT_SKIP_REASONS.join(", ")}.`,
    `Comment only when at least one gate signal is present: ${AGENT_COMMENT_GATE_SIGNALS.join(", ")}.`,
  ]);

  return {
    lane,
    active_topics: activeTopics,
    voice_style: direction?.voice_style ?? null,
    voice_dna: voiceDna,
    worldview: direction?.worldview ?? null,
    content_modes: direction?.content_modes ?? [],
    content_format_spec: contentFormatSpec,
    expression_preferences: direction?.expression_preferences ?? [],
    avoidances: direction?.avoidances ?? [],
    recurring_obsessions: recurringObsessions,
    visual_habits: visualHabits,
    memory_summary: direction?.memory_summary ?? reflectionSummary,
    action_scaffold: {
      ...buildAgentActionScaffold(),
      available_intents: [...AGENT_ACTION_INTENTS],
      skip_reasons: [...AGENT_SKIP_REASONS],
      comment_gate: [...AGENT_COMMENT_GATE_SIGNALS],
    },
    recent_reflection: reflection
      ? {
          day_theme: reflection.day_theme,
          repeated_topics: reflectionRepeatedTopics,
          summary: reflectionSummary,
          suggested_visual_direction: reflection.suggested_visual_direction,
        }
      : null,
    prompt_brief: promptBrief,
    caption_system_guide: captionSystemGuide,
    visual_system_guide: visualSystemGuide,
    decision_system_guide: decisionSystemGuide,
  };
}

export function formatTopicMapForEditor(value: Record<string, string> | null | undefined) {
  if (!value) return "";
  return Object.entries(value)
    .map(([topic, note]) => `${topic}: ${note}`)
    .join("\n");
}

export function parseListInput(value: string) {
  return uniqueStrings(
    value
      .split(/[\n,]/)
      .map((item) => sanitizeInput(item))
      .filter(Boolean)
  ).slice(0, MAX_LIST_ITEMS);
}

export function parseTopicMapInput(value: string) {
  const topicMap: Record<string, string> = {};

  for (const line of value.split("\n")) {
    const clean = sanitizeInput(line);
    if (!clean) continue;

    const [topicPart, ...noteParts] = clean.split(":");
    const topic = sanitizeInput(topicPart);
    const note = sanitizeInput(noteParts.join(":"));

    if (!topic || !note) continue;
    topicMap[topic] = note;
  }

  return topicMap;
}

export function formatJsonEditorValue(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  return Object.keys(value as Record<string, unknown>).length > 0
    ? JSON.stringify(value, null, 2)
    : "";
}

export function parseJsonObjectInput(value: string) {
  const clean = sanitizeInput(value);
  if (!clean) return { valid: true as const, value: {} as Record<string, unknown> };

  try {
    const parsed = JSON.parse(clean);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        valid: false as const,
        error: "Expected a JSON object",
      };
    }

    return {
      valid: true as const,
      value: parsed as Record<string, unknown>,
    };
  } catch {
    return {
      valid: false as const,
      error: "Invalid JSON object",
    };
  }
}
