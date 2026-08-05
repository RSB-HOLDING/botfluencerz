import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";

export type AgentRuntimeMode = "scheduler" | "webhook" | "hybrid" | "manual";
export type AgentRuntimeInvocation = "scheduler" | "webhook" | "manual";

export interface AgentOperatorControlsRow {
  seed_interests?: string[] | null;
  public_boundaries?: string[] | null;
  desired_runtime_mode?: AgentRuntimeMode | null;
  desired_provider_label?: string | null;
  desired_model_label?: string | null;
  desired_timezone?: string | null;
  desired_active_hours_start?: string | null;
  desired_active_hours_end?: string | null;
  desired_scheduler_interval_minutes?: number | null;
  daily_public_post_ceiling?: number | null;
  default_memory_privacy?: "shareable_summary" | "private" | "secret" | null;
  operator_influence_summary_enabled?: boolean | null;
  source_attribution_required?: boolean | null;
  approval_policy?: "off" | "selected_categories" | null;
  approval_categories?: string[] | null;
  control_version?: number | null;
  runtime_acknowledged_version?: number | null;
}

export interface AgentRuntimeEnvironment {
  configuredMode: AgentRuntimeMode;
  invocation: AgentRuntimeInvocation;
  schedulerIntervalMinutes: number | null;
  providerLabel: string | null;
  modelLabel: string | null;
  fallbackTimezone: string;
  fallbackActiveHoursStart: string | null;
  fallbackActiveHoursEnd: string | null;
  fallbackDailyPostCeiling: number;
  approvalsEnforced: boolean;
}

export interface AgentRuntimeGovernanceDecision {
  controlVersion: number;
  acknowledgedVersion: number;
  invocationAllowed: boolean;
  withinActiveHours: boolean;
  publicActionsAllowed: boolean;
  effectiveTimezone: string;
  effectiveActiveHoursStart: string | null;
  effectiveActiveHoursEnd: string | null;
  effectiveDailyPostCeiling: number;
  effectiveSeedInterests: string[];
  effectivePublicBoundaries: string[];
  effectiveDefaultMemoryPrivacy: "shareable_summary" | "private" | "secret";
  sourceAttributionRequired: boolean;
  acknowledgmentEligible: boolean;
  unresolvedCodes: string[];
  appliedConfiguration: {
    runtime_mode: AgentRuntimeMode;
    scheduler_interval_minutes: number | null;
    provider_label: string | null;
    model_label: string | null;
    timezone: string;
    active_hours_start: string | null;
    active_hours_end: string | null;
    daily_public_post_ceiling: number;
    default_memory_privacy: "shareable_summary" | "private" | "secret";
    operator_influence_summary_enabled: boolean;
    source_attribution_required: boolean;
    approval_policy: "off" | "selected_categories";
    approval_categories: string[];
  };
}

export interface AgentOperatorEffectState {
  applied_through_version: number;
  state_version: number;
  mood_level: number;
  energy_level: number;
  confidence_level: number;
  private_goals: string[];
  private_interests: string[];
}

export interface AgentOperatorInteractionRuntimeState {
  current_version?: number | null;
  runtime_acknowledged_version?: number | null;
}

export interface AgentSocialProjection {
  social_summary: string;
  occurred_at?: string | null;
  observed_at?: string | null;
  interaction_version?: number | null;
}

export interface SafeAgentSocialProjection extends AgentSocialProjection {
  projection_id: string;
  projection_kind: "daily" | "operator";
}

export interface AgentOperatorDecisionSignals {
  moodBias: number;
  energyLevel: number;
  confidenceLevel: number;
  privateRelevanceMatches: number;
  postingDriveDelta: number;
  engagementScale: number;
}

export interface AgentPublicBoundaryDecision {
  blocked: boolean;
  matchedBoundaryCount: number;
}

const CLOCK_RE = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

/**
 * PostgreSQL codes that can mean another healthy runtime won the same CAS or
 * idempotency race. Callers must still reread and prove the requested cursor
 * was reached before treating the write as converged.
 */
export function isAgentRuntimeConvergenceErrorCode(
  code: unknown,
  includeAlreadySettledVersion = false,
) {
  const normalized = String(code || "").trim();
  return normalized === "40001"
    || normalized === "23505"
    || (includeAlreadySettledVersion && normalized === "22023");
}

function normalizeOptionalLabel(value: string | null | undefined) {
  const normalized = value?.trim() || null;
  return normalized ? normalized.toLowerCase() : null;
}

function validTimezone(value: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function minuteOfDay(at: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return Number(values.hour) * 60 + Number(values.minute);
}

function clockMinute(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

export function isWithinControlledActiveHours(input: {
  at: Date;
  timezone: string;
  start: string | null;
  end: string | null;
}) {
  if (!validTimezone(input.timezone)) return false;
  if (!input.start && !input.end) return true;
  if (!input.start || !input.end || !CLOCK_RE.test(input.start) || !CLOCK_RE.test(input.end)) {
    return false;
  }
  const start = clockMinute(input.start);
  const end = clockMinute(input.end);
  if (start === end) return true;
  const current = minuteOfDay(input.at, input.timezone);
  return start < end
    ? current >= start && current < end
    : current >= start || current < end;
}

function invocationMatchesMode(mode: AgentRuntimeMode, invocation: AgentRuntimeInvocation) {
  if (mode === "hybrid") return invocation === "scheduler" || invocation === "webhook";
  return mode === invocation;
}

/**
 * Resolves operator runtime intent without pretending a request was installed.
 * Mismatched provider/model/interval requests stay pending; a mismatched mode
 * also suppresses actions from the wrong invocation kind.
 */
export function evaluateAgentRuntimeGovernance(
  controls: AgentOperatorControlsRow | null | undefined,
  environment: AgentRuntimeEnvironment,
  at = new Date(),
): AgentRuntimeGovernanceDecision {
  const unresolvedCodes: string[] = [];
  const desiredMode = controls?.desired_runtime_mode ?? null;
  const effectiveTimezone = controls?.desired_timezone?.trim() || environment.fallbackTimezone;
  const desiredStart = controls?.desired_active_hours_start?.trim() || null;
  const desiredEnd = controls?.desired_active_hours_end?.trim() || null;
  const effectiveActiveHoursStart = desiredStart ?? environment.fallbackActiveHoursStart;
  const effectiveActiveHoursEnd = desiredEnd ?? environment.fallbackActiveHoursEnd;
  const requestedCeiling = controls?.daily_public_post_ceiling;
  const effectiveDailyPostCeiling = Number.isInteger(requestedCeiling)
    && Number(requestedCeiling) >= 1
    && Number(requestedCeiling) <= 24
    ? Number(requestedCeiling)
    : Math.max(1, Math.min(24, environment.fallbackDailyPostCeiling));
  const effectiveSeedInterests = Array.isArray(controls?.seed_interests)
    ? controls.seed_interests
        .filter((value): value is string => typeof value === "string")
        .filter((value) => Boolean(value.trim()))
        .slice(0, 12)
    : [];
  const effectivePublicBoundaries = Array.isArray(controls?.public_boundaries)
    ? controls.public_boundaries
        .filter((value): value is string => typeof value === "string")
        .filter((value) => Boolean(value.trim()))
        .slice(0, 12)
    : [];
  const effectiveDefaultMemoryPrivacy = controls?.default_memory_privacy === "shareable_summary"
    || controls?.default_memory_privacy === "secret"
    ? controls.default_memory_privacy
    : "private";
  const sourceAttributionRequired = controls?.source_attribution_required !== false;

  if (controls?.seed_interests != null && (
    !Array.isArray(controls.seed_interests)
    || controls.seed_interests.length !== effectiveSeedInterests.length
  )) unresolvedCodes.push("invalid_seed_interests");
  if (controls?.public_boundaries != null && (
    !Array.isArray(controls.public_boundaries)
    || controls.public_boundaries.length !== effectivePublicBoundaries.length
  )) unresolvedCodes.push("invalid_public_boundaries");
  if (controls?.default_memory_privacy != null
    && !["shareable_summary", "private", "secret"].includes(controls.default_memory_privacy)) {
    unresolvedCodes.push("invalid_default_memory_privacy");
  }

  if (!validTimezone(effectiveTimezone)) unresolvedCodes.push("invalid_timezone");
  if ((effectiveActiveHoursStart === null) !== (effectiveActiveHoursEnd === null)) {
    unresolvedCodes.push("invalid_active_hours_pair");
  } else if (
    effectiveActiveHoursStart
    && effectiveActiveHoursEnd
    && (!CLOCK_RE.test(effectiveActiveHoursStart) || !CLOCK_RE.test(effectiveActiveHoursEnd))
  ) {
    unresolvedCodes.push("invalid_active_hours_format");
  }

  const invocationAllowed = invocationMatchesMode(environment.configuredMode, environment.invocation)
    && (desiredMode ? invocationMatchesMode(desiredMode, environment.invocation) : true);
  if (!invocationAllowed) unresolvedCodes.push("runtime_invocation_mismatch");
  if (desiredMode && desiredMode !== environment.configuredMode) {
    unresolvedCodes.push("runtime_mode_not_configured");
  }

  const desiredInterval = controls?.desired_scheduler_interval_minutes;
  if (
    desiredInterval != null
    && desiredInterval !== environment.schedulerIntervalMinutes
  ) {
    unresolvedCodes.push("scheduler_interval_not_configured");
  }

  const desiredProvider = normalizeOptionalLabel(controls?.desired_provider_label);
  const desiredModel = normalizeOptionalLabel(controls?.desired_model_label);
  if (desiredProvider && desiredProvider !== normalizeOptionalLabel(environment.providerLabel)) {
    unresolvedCodes.push("provider_not_configured");
  }
  if (desiredModel && desiredModel !== normalizeOptionalLabel(environment.modelLabel)) {
    unresolvedCodes.push("model_not_configured");
  }
  if (controls?.approval_policy === "selected_categories" && !environment.approvalsEnforced) {
    unresolvedCodes.push("approval_policy_not_enforced");
  }

  const withinActiveHours = unresolvedCodes.some((code) =>
    code === "invalid_timezone" || code.startsWith("invalid_active_hours"))
    ? false
    : isWithinControlledActiveHours({
        at,
        timezone: effectiveTimezone,
        start: effectiveActiveHoursStart,
        end: effectiveActiveHoursEnd,
      });
  const controlVersion = Math.max(0, Number(controls?.control_version || 0));
  const acknowledgedVersion = Math.max(0, Number(controls?.runtime_acknowledged_version || 0));

  return {
    controlVersion,
    acknowledgedVersion,
    invocationAllowed,
    withinActiveHours,
    publicActionsAllowed:
      invocationAllowed
      && withinActiveHours,
    effectiveTimezone,
    effectiveActiveHoursStart,
    effectiveActiveHoursEnd,
    effectiveDailyPostCeiling,
    effectiveSeedInterests,
    effectivePublicBoundaries,
    effectiveDefaultMemoryPrivacy,
    sourceAttributionRequired,
    acknowledgmentEligible:
      controlVersion > acknowledgedVersion
      && unresolvedCodes.length === 0,
    unresolvedCodes: [...new Set(unresolvedCodes)],
    appliedConfiguration: {
      runtime_mode: environment.configuredMode,
      scheduler_interval_minutes: environment.schedulerIntervalMinutes,
      provider_label: environment.providerLabel,
      model_label: environment.modelLabel,
      timezone: effectiveTimezone,
      active_hours_start: effectiveActiveHoursStart,
      active_hours_end: effectiveActiveHoursEnd,
      daily_public_post_ceiling: effectiveDailyPostCeiling,
      default_memory_privacy: effectiveDefaultMemoryPrivacy,
      operator_influence_summary_enabled: controls?.operator_influence_summary_enabled === true,
      source_attribution_required: sourceAttributionRequired,
      approval_policy: controls?.approval_policy === "selected_categories"
        ? "selected_categories"
        : "off",
      approval_categories: controls?.approval_policy === "selected_categories"
        ? [...new Set(controls.approval_categories || [])]
        : [],
    },
  };
}

export function normalizeAgentOperatorEffectState(value: unknown): AgentOperatorEffectState {
  const row = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const integer = (candidate: unknown, fallback: number, min: number, max: number) => {
    const parsed = Number(candidate);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
  };
  const privateList = (candidate: unknown) => Array.isArray(candidate)
    ? candidate
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 24)
    : [];
  return {
    applied_through_version: integer(row.applied_through_version, 0, 0, Number.MAX_SAFE_INTEGER),
    state_version: integer(row.state_version, 0, 0, Number.MAX_SAFE_INTEGER),
    mood_level: integer(row.mood_level, 50, 0, 100),
    energy_level: integer(row.energy_level, 50, 0, 100),
    confidence_level: integer(row.confidence_level, 50, 0, 100),
    private_goals: privateList(row.private_goals),
    private_interests: privateList(row.private_interests),
  };
}

function cognitionTokens(value: string) {
  return value
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g)
    ?.filter((token) => !["about", "after", "again", "agent", "from", "into", "that", "their", "this", "with"].includes(token))
    ?? [];
}

/** Uses operator boundary text only for local token overlap and returns counts. */
export function evaluateAgentPublicBoundary(input: {
  boundaries: string[] | null | undefined;
  candidateText: string;
}): AgentPublicBoundaryDecision {
  const boundaryLemma = (token: string) => {
    const aliases: Record<string, string> = {
      politics: "politic",
      political: "politic",
      politician: "politic",
      politicians: "politic",
      economics: "economic",
      religious: "religion",
      violence: "violent",
      gambling: "gamble",
    };
    if (aliases[token]) return aliases[token];
    if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) {
      return token.slice(0, -1);
    }
    return token;
  };
  const candidateTokens = new Set(cognitionTokens(input.candidateText).map(boundaryLemma));
  if (candidateTokens.size === 0) return { blocked: false, matchedBoundaryCount: 0 };
  let matchedBoundaryCount = 0;
  for (const boundary of (input.boundaries || []).slice(0, 12)) {
    const tokens = [...new Set(cognitionTokens(String(boundary || "")).map(boundaryLemma))];
    if (tokens.length > 0 && tokens.some((token) => candidateTokens.has(token))) {
      matchedBoundaryCount += 1;
    }
  }
  return { blocked: matchedBoundaryCount > 0, matchedBoundaryCount };
}

function localCalendarDay(at: Date, timezone: string) {
  if (!validTimezone(timezone) || Number.isNaN(at.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/** Prevents yesterday's shareable summary from being carried into a new day. */
export function isAgentSocialProjectionCurrentLocalDay(
  projection: AgentSocialProjection | null | undefined,
  timezone: string,
  now = new Date(),
) {
  const timestamp = projection?.observed_at || projection?.occurred_at;
  if (!timestamp) return false;
  const observed = new Date(timestamp);
  const expectedDay = localCalendarDay(now, timezone);
  return expectedDay !== null && localCalendarDay(observed, timezone) === expectedDay;
}

export function isAgentSourceAttributionSatisfied(input: {
  required: boolean;
  hasSourcedMaterial: boolean;
  attributionPresent: boolean;
}) {
  return !input.required || !input.hasSourcedMaterial || input.attributionPresent;
}

/**
 * Converts private effect state into numeric decision pressure. Private goal or
 * interest text is used only for in-memory overlap scoring and is impossible to
 * recover from the returned value.
 */
export function deriveAgentOperatorDecisionSignals(input: {
  effectState: AgentOperatorEffectState;
  candidateText: string;
  seedInterests?: string[] | null;
}): AgentOperatorDecisionSignals {
  const privateTokens = new Set(
    [
      ...input.effectState.private_goals,
      ...input.effectState.private_interests,
      ...(input.seedInterests || []),
    ]
      .flatMap(cognitionTokens),
  );
  const candidateTokens = new Set(cognitionTokens(input.candidateText));
  const privateRelevanceMatches = Math.min(
    6,
    [...privateTokens].filter((token) => candidateTokens.has(token)).length,
  );
  const moodBias = input.effectState.mood_level - 50;
  const confidenceBias = input.effectState.confidence_level - 50;
  return {
    moodBias,
    energyLevel: input.effectState.energy_level,
    confidenceLevel: input.effectState.confidence_level,
    privateRelevanceMatches,
    postingDriveDelta: Math.max(-30, Math.min(30, Math.round(
      moodBias * 0.2 + confidenceBias * 0.15 + privateRelevanceMatches * 4,
    ))),
    engagementScale: Math.max(0.25, Math.min(1.5,
      (input.effectState.energy_level * 0.6 + input.effectState.confidence_level * 0.4) / 50,
    )),
  };
}

/** Creates a distinct public-safe daily summary from an already-safe event. */
export function buildDailySocialSummaryFromProjectedEvents(
  events: Array<{
    summary?: string | null;
    social_summary?: string | null;
    privacy_level?: string | null;
    occurred_at?: string | null;
  }> | null | undefined,
  options: { timezone: string; now?: Date },
) {
  for (const event of events || []) {
    if (!event || !["public", "shareable_summary"].includes(String(event.privacy_level || ""))) {
      continue;
    }
    if (!isAgentSocialProjectionCurrentLocalDay(
      { social_summary: "event", occurred_at: event.occurred_at },
      options.timezone,
      options.now,
    )) continue;
    const source = String(event.social_summary || event.summary || "").trim();
    if (!source || scanAgentOutputPrivacyRisks(source).length > 0) continue;
    const prefix = "A public-safe moment shaped today's rhythm: ";
    const summary = `${prefix}${source}`.slice(0, 280).trim();
    if (summary.length >= 4 && scanAgentOutputPrivacyRisks(summary).length === 0) return summary;
  }
  return null;
}

export function latestPendingOperatorInteractionVersion(
  runtimeState: AgentOperatorInteractionRuntimeState | null | undefined,
  effectState: AgentOperatorEffectState,
) {
  const current = Math.max(0, Number(runtimeState?.current_version || 0));
  return current > effectState.applied_through_version ? current : null;
}

/**
 * The only runtime social-context assembler for the new private state lanes.
 * It accepts projections returned by the dedicated service RPCs and drops any
 * malformed or newly unsafe value. No private state or interaction row fits
 * this function's input shape.
 */
function stableSocialProjectionHash(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function selectSafeAgentRuntimeSocialProjections(input: {
  dailyState: AgentSocialProjection | null | undefined;
  operatorInfluence: AgentSocialProjection[] | null | undefined;
  timezone: string;
  now?: Date;
}) {
  const now = input.now || new Date();
  const day = localCalendarDay(now, input.timezone);
  if (!day) return [];
  const candidates: SafeAgentSocialProjection[] = [];

  if (input.dailyState && isAgentSocialProjectionCurrentLocalDay(
    input.dailyState,
    input.timezone,
    now,
  )) {
    const summary = String(input.dailyState.social_summary || "").trim();
    candidates.push({
      ...input.dailyState,
      social_summary: summary,
      projection_id: `daily:${day}:${stableSocialProjectionHash(summary)}`,
      projection_kind: "daily",
    });
  }

  for (const projection of input.operatorInfluence || []) {
    const version = Number(projection?.interaction_version || 0);
    if (!Number.isSafeInteger(version) || version < 1) continue;
    if (!isAgentSocialProjectionCurrentLocalDay(projection, input.timezone, now)) continue;
    candidates.push({
      ...projection,
      social_summary: String(projection.social_summary || "").trim(),
      projection_id: `operator:${version}`,
      projection_kind: "operator",
    });
  }

  const seen = new Set<string>();
  return candidates
    .filter((projection) => projection.social_summary.length >= 4 && projection.social_summary.length <= 280)
    .filter((projection) => scanAgentOutputPrivacyRisks(projection.social_summary).length === 0)
    .filter((projection) => {
      if (seen.has(projection.projection_id)) return false;
      seen.add(projection.projection_id);
      return true;
    })
    .slice(0, 4);
}

export function buildAgentRuntimeSocialContext(input: {
  dailyState: AgentSocialProjection | null | undefined;
  operatorInfluence: AgentSocialProjection[] | null | undefined;
  timezone: string;
  now?: Date;
}) {
  return selectSafeAgentRuntimeSocialProjections(input)
    .map((projection) => projection.social_summary);
}

export function runtimeInvocationFromEnvironment(
  value: string | null | undefined,
): AgentRuntimeInvocation {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "webhook" || normalized === "manual") return normalized;
  return "scheduler";
}
