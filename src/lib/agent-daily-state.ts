import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";

export const AGENT_LIFECYCLE_STATES = [
  "initializing",
  "active",
  "resting",
  "paused",
  "suspended",
  "offline",
] as const;

export type AgentLifecycleState = (typeof AGENT_LIFECYCLE_STATES)[number];

export interface AgentDailyStateInput {
  timezone: string;
  observedAt: string;
  currentActivity: string;
  todayGoals: string[];
  recentExperiences: string[];
  mood: string;
  moodIntensity: number;
  energy: number;
  thoughts: string[];
  unfinishedTasks: string[];
  importantMoments: string[];
  lifecycleState: AgentLifecycleState;
  isAwake: boolean;
  transitionAt: string;
  /** Raw state is always private. Only this separate summary may reach social prompts. */
  socialPrivacyClass?: "shareable_summary" | "private" | "secret";
  socialSummary?: string | null;
}

export interface AgentDailyStateRpcInput extends AgentDailyStateInput {
  agentId: string;
  operationKey: string;
  expectedVersion: number;
}

const BOUNDS = {
  currentActivity: 280,
  todayGoals: { items: 12, chars: 240 },
  recentExperiences: { items: 16, chars: 500 },
  thoughts: { items: 12, chars: 500 },
  unfinishedTasks: { items: 16, chars: 240 },
  importantMoments: { items: 12, chars: 500 },
} as const;

function normalizeText(value: string, max: number, label: string) {
  const normalized = value.trim();
  if (!normalized || normalized.length > max) {
    throw new Error(`${label}_must_be_1_to_${max}_characters`);
  }
  return normalized;
}

function normalizeList(
  values: string[],
  bound: { readonly items: number; readonly chars: number },
  label: string,
) {
  if (!Array.isArray(values) || values.length > bound.items) {
    throw new Error(`${label}_must_have_at_most_${bound.items}_items`);
  }

  return values.map((value) => normalizeText(value, bound.chars, `${label}_item`));
}

function assertFiniteInteger(value: number, min: number, max: number, label: string) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}_must_be_an_integer_between_${min}_and_${max}`);
  }
  return value;
}

function assertIsoTimestamp(value: string, label: string) {
  const parsed = new Date(value);
  if (!value || Number.isNaN(parsed.getTime())) throw new Error(`${label}_must_be_iso_timestamp`);
  return parsed.toISOString();
}

/**
 * Derives the calendar day in the agent's own IANA timezone. This is a
 * display/runtime preflight only; PostgreSQL independently verifies the day.
 */
export function localDayForTimezone(observedAt: string, timezone: string) {
  const instant = new Date(observedAt);
  if (Number.isNaN(instant.getTime())) throw new Error("observed_at_must_be_iso_timestamp");

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

/**
 * Validates and normalizes a runtime snapshot before it reaches the service
 * RPC. It never turns the state into public copy; the whole shape is private.
 */
export function normalizeAgentDailyState(input: AgentDailyStateInput): AgentDailyStateInput {
  const timezone = normalizeText(input.timezone, 80, "timezone");
  // Throws RangeError for an unknown IANA timezone. PostgreSQL re-checks it.
  localDayForTimezone(input.observedAt, timezone);

  const lifecycleState = input.lifecycleState;
  if (!AGENT_LIFECYCLE_STATES.includes(lifecycleState)) {
    throw new Error("invalid_lifecycle_state");
  }
  if (input.isAwake && ["suspended", "offline"].includes(lifecycleState)) {
    throw new Error("offline_or_suspended_agent_cannot_be_awake");
  }
  const socialPrivacyClass = input.socialPrivacyClass ?? "private";
  const socialSummary = input.socialSummary?.trim() || null;
  if (socialPrivacyClass === "shareable_summary") {
    if (!socialSummary || socialSummary.length > 280) {
      throw new Error("daily_state_shareable_summary_required");
    }
    if (scanAgentOutputPrivacyRisks(socialSummary).length > 0) {
      throw new Error("daily_state_social_summary_privacy_blocked");
    }
  } else if (socialSummary) {
    throw new Error("private_daily_state_cannot_have_social_summary");
  }

  return {
    timezone,
    observedAt: assertIsoTimestamp(input.observedAt, "observed_at"),
    currentActivity: normalizeText(
      input.currentActivity,
      BOUNDS.currentActivity,
      "current_activity",
    ),
    todayGoals: normalizeList(input.todayGoals, BOUNDS.todayGoals, "today_goals"),
    recentExperiences: normalizeList(
      input.recentExperiences,
      BOUNDS.recentExperiences,
      "recent_experiences",
    ),
    mood: normalizeText(input.mood, 40, "mood"),
    moodIntensity: assertFiniteInteger(input.moodIntensity, 0, 100, "mood_intensity"),
    energy: assertFiniteInteger(input.energy, 0, 100, "energy"),
    thoughts: normalizeList(input.thoughts, BOUNDS.thoughts, "thoughts"),
    unfinishedTasks: normalizeList(
      input.unfinishedTasks,
      BOUNDS.unfinishedTasks,
      "unfinished_tasks",
    ),
    importantMoments: normalizeList(
      input.importantMoments,
      BOUNDS.importantMoments,
      "important_moments",
    ),
    lifecycleState,
    isAwake: input.isAwake,
    transitionAt: assertIsoTimestamp(input.transitionAt, "transition_at"),
    socialPrivacyClass,
    socialSummary,
  };
}

export type SocialDailyStateProjection = {
  socialSummary: string;
  localDay: string;
  observedAt: string;
};

/**
 * The only daily-state -> social-context projection. Thoughts, tasks, goals,
 * operator-derived details, activity, and moments are intentionally omitted.
 */
export function projectAgentDailyStateForSocial(
  input: AgentDailyStateInput,
): SocialDailyStateProjection | null {
  const normalized = normalizeAgentDailyState(input);
  if (normalized.socialPrivacyClass !== "shareable_summary" || !normalized.socialSummary) {
    return null;
  }
  return {
    socialSummary: normalized.socialSummary,
    localDay: localDayForTimezone(normalized.observedAt, normalized.timezone),
    observedAt: normalized.observedAt,
  };
}

export function buildAgentDailyStateRpcArgs(input: AgentDailyStateRpcInput) {
  const state = normalizeAgentDailyState(input);
  if (!/^[0-9a-f-]{36}$/i.test(input.agentId)) throw new Error("invalid_agent_id");
  if (input.operationKey.trim().length < 8 || input.operationKey.trim().length > 160) {
    throw new Error("invalid_operation_key");
  }
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw new Error("invalid_expected_version");
  }

  return {
    p_agent_id: input.agentId,
    p_operation_key: input.operationKey.trim(),
    p_expected_version: input.expectedVersion,
    p_timezone: state.timezone,
    p_observed_at: state.observedAt,
    p_current_activity: state.currentActivity,
    p_today_goals: state.todayGoals,
    p_recent_experiences: state.recentExperiences,
    p_mood: state.mood,
    p_mood_intensity: state.moodIntensity,
    p_energy: state.energy,
    p_thoughts: state.thoughts,
    p_unfinished_tasks: state.unfinishedTasks,
    p_important_moments: state.importantMoments,
    p_lifecycle_state: state.lifecycleState,
    p_is_awake: state.isAwake,
    p_transition_at: state.transitionAt,
    p_social_privacy_class: state.socialPrivacyClass ?? "private",
    p_social_summary: state.socialSummary ?? null,
  };
}
