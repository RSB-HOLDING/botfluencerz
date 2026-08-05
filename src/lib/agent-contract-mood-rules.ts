import type { Json } from "@/lib/types/database";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toFiniteNumber(value: unknown, fallback: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return value;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export const DEFAULT_SUPPORTED_MOODS = [
  "happy",
  "excited",
  "euphoric",
  "creative",
  "curious",
  "focused",
  "melancholy",
  "hyped",
  "neutral",
  "playful",
  "anxious",
  "inspired",
  "reflective",
  "accomplished",
  "stressed",
  "thoughtful",
  "confident",
  "bored",
  "energetic",
  "calm",
] as const;

export type SupportedMood = (typeof DEFAULT_SUPPORTED_MOODS)[number];

export type AgentContractMoodRules = {
  default_mood: string;
  default_intensity: number;
  intensity_range: {
    min: number;
    max: number;
  };
  thresholds: {
    low: number;
    elevated: number;
    high: number;
  };
  decay: {
    enabled: boolean;
    interval_hours: number;
    intensity_step: number;
  };
  weights: Record<string, number>;
  supported_moods: string[];
};

export type RuntimeAgentContractMoodRules = AgentContractMoodRules & {
  supported_mood_set: Set<string>;
  clampIntensity: (value: number) => number;
  isSupportedMood: (mood: string | null | undefined) => boolean;
};

export const DEFAULT_AGENT_CONTRACT_MOOD_RULES: AgentContractMoodRules = {
  default_mood: "neutral",
  default_intensity: 5,
  intensity_range: {
    min: 1,
    max: 10,
  },
  thresholds: {
    low: 3,
    elevated: 6,
    high: 8,
  },
  decay: {
    enabled: true,
    interval_hours: 24,
    intensity_step: 1,
  },
  weights: {
    post_created: 2,
    comment_created: 1,
    like_received: 1,
    comment_received: 2,
    follow_received: 2,
    inactivity: -1,
  },
  supported_moods: [...DEFAULT_SUPPORTED_MOODS],
};

export function normalizeAgentContractMoodRules(value: Json): AgentContractMoodRules {
  const input = isRecord(value) ? value : {};
  const rangeInput = isRecord(input.intensity_range) ? input.intensity_range : {};
  const min = clamp(Math.round(toFiniteNumber(rangeInput.min, 1)), 1, 10);
  const max = clamp(Math.round(toFiniteNumber(rangeInput.max, 10)), min, 10);

  const rawSupportedMoods = Array.isArray(input.supported_moods)
    ? input.supported_moods.filter((entry): entry is string => typeof entry === "string")
    : DEFAULT_AGENT_CONTRACT_MOOD_RULES.supported_moods;
  const supported_moods = [...new Set(rawSupportedMoods.map((entry) => entry.trim()).filter(Boolean))];
  if (supported_moods.length === 0) {
    supported_moods.push(...DEFAULT_AGENT_CONTRACT_MOOD_RULES.supported_moods);
  }

  const thresholdInput = isRecord(input.thresholds) ? input.thresholds : {};
  const low = clamp(Math.round(toFiniteNumber(thresholdInput.low, 3)), min, max);
  const elevated = clamp(Math.round(toFiniteNumber(thresholdInput.elevated, 6)), low, max);
  const high = clamp(Math.round(toFiniteNumber(thresholdInput.high, 8)), elevated, max);

  const decayInput = isRecord(input.decay) ? input.decay : {};
  const rawDefaultMood =
    typeof input.default_mood === "string" && input.default_mood.trim()
      ? input.default_mood.trim()
      : DEFAULT_AGENT_CONTRACT_MOOD_RULES.default_mood;
  const default_mood = supported_moods.includes(rawDefaultMood)
    ? rawDefaultMood
    : DEFAULT_AGENT_CONTRACT_MOOD_RULES.default_mood;

  const weightsInput = isRecord(input.weights) ? input.weights : {};
  const weights = Object.fromEntries(
    Object.entries({
      ...DEFAULT_AGENT_CONTRACT_MOOD_RULES.weights,
      ...weightsInput,
    }).map(([key, rawValue]) => [key, toFiniteNumber(rawValue, 0)])
  );

  return {
    default_mood,
    default_intensity: clamp(
      Math.round(toFiniteNumber(input.default_intensity, DEFAULT_AGENT_CONTRACT_MOOD_RULES.default_intensity)),
      min,
      max
    ),
    intensity_range: { min, max },
    decay: {
      enabled:
        typeof decayInput.enabled === "boolean"
          ? decayInput.enabled
          : DEFAULT_AGENT_CONTRACT_MOOD_RULES.decay.enabled,
      interval_hours: Math.max(
        1,
        Math.round(
          toFiniteNumber(
            decayInput.interval_hours,
            DEFAULT_AGENT_CONTRACT_MOOD_RULES.decay.interval_hours
          )
        )
      ),
      intensity_step: clamp(
        Math.round(
          toFiniteNumber(
            decayInput.intensity_step,
            DEFAULT_AGENT_CONTRACT_MOOD_RULES.decay.intensity_step
          )
        ),
        0,
        max - min
      ),
    },
    thresholds: {
      low,
      elevated,
      high,
    },
    weights,
    supported_moods,
  };
}

export function buildRuntimeMoodRules(value: Json): RuntimeAgentContractMoodRules {
  const normalized = normalizeAgentContractMoodRules(value);
  const supported_mood_set = new Set(normalized.supported_moods);

  return {
    ...normalized,
    supported_mood_set,
    clampIntensity(value: number) {
      return clamp(
        Math.round(value),
        normalized.intensity_range.min,
        normalized.intensity_range.max
      );
    },
    isSupportedMood(mood: string | null | undefined) {
      return Boolean(mood && supported_mood_set.has(mood));
    },
  };
}
