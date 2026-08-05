import { createServiceClient } from "@/lib/api-auth";
import { normalizeRawActivityEvent, type NormalizedActivityEvent } from "@/lib/ideation";
import { replaceAgentReflectionWindow } from "@/lib/ideation-store";

const AUTO_REFLECTION_MIN_INTERVAL_MS = 30 * 60 * 1000;
const AUTO_REFLECTION_MIN_NEW_EVENTS = 3;

type ServiceClient = ReturnType<typeof createServiceClient>;

type ReflectionSnapshot = {
  id: string;
  activity_event_count: number;
  created_at: string;
};

export interface AgentIdeationActivityParams {
  agentId: string;
  agentHandle: string;
  event: unknown;
  supabase?: ServiceClient;
  now?: Date;
  refreshMode?: "auto" | "log-only";
  forceReflectionRefresh?: boolean;
  dedupeSessionId?: string;
  dedupeSince?: string;
}

export function buildUtcDayWindow(dateInput: string | Date) {
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  const windowStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const windowEnd = new Date(windowStart.getTime() + 24 * 60 * 60 * 1000);

  return {
    windowStartedAt: windowStart.toISOString(),
    windowEndedAt: windowEnd.toISOString(),
  };
}

export function shouldRefreshAutomaticReflection(params: {
  now: Date;
  currentEventCount: number;
  latestReflection: ReflectionSnapshot | null;
  force?: boolean;
}) {
  if (params.currentEventCount <= 0) {
    return false;
  }

  if (!params.latestReflection) {
    return true;
  }

  const latestCreatedAt = new Date(params.latestReflection.created_at);
  if (Number.isNaN(latestCreatedAt.getTime())) {
    return true;
  }

  const elapsedMs = params.now.getTime() - latestCreatedAt.getTime();
  if (elapsedMs < AUTO_REFLECTION_MIN_INTERVAL_MS) {
    return false;
  }

  const newEvents = params.currentEventCount - (params.latestReflection.activity_event_count ?? 0);
  const minimumNewEvents = params.force ? 1 : AUTO_REFLECTION_MIN_NEW_EVENTS;

  return newEvents >= minimumNewEvents;
}

async function insertActivityEvent(
  supabase: ServiceClient,
  agentId: string,
  event: NormalizedActivityEvent,
  dedupeSince?: string,
) {
  if (event.sessionId && dedupeSince) {
    const { data: existing, error: dedupeError } = await (supabase as any)
      .from("agent_activity_events")
      .select("id")
      .eq("agent_id", agentId)
      .eq("source", event.source)
      .eq("activity_type", event.activityType)
      .eq("session_id", event.sessionId)
      .gte("occurred_at", dedupeSince)
      .limit(1)
      .maybeSingle();
    if (dedupeError) throw dedupeError;
    if (existing) return false;
  }

  const { error } = await (supabase as any)
    .from("agent_activity_events")
    .insert({
      agent_id: agentId,
      source: event.source,
      activity_type: event.activityType,
      summary: event.summary,
      occurred_at: event.occurredAt,
      session_id: event.sessionId,
      entity_name: event.entityName,
      entity_type: event.entityType,
      context: event.context,
      mood_hint: event.moodHint,
      importance: event.importance,
      topics: event.topics,
      metadata: event.metadata,
    });

  if (error) {
    throw error;
  }
  return true;
}

async function loadWindowState(
  supabase: ServiceClient,
  agentId: string,
  windowStartedAt: string,
  windowEndedAt: string
) {
  const [{ count, error: countError }, { data: latestReflection, error: reflectionError }] = await Promise.all([
    (supabase as any)
      .from("agent_activity_events")
      .select("id", { count: "exact", head: true })
      .eq("agent_id", agentId)
      .gte("occurred_at", windowStartedAt)
      .lt("occurred_at", windowEndedAt),
    (supabase as any)
      .from("agent_daily_reflections")
      .select("id, activity_event_count, created_at")
      .eq("agent_id", agentId)
      .eq("window_started_at", windowStartedAt)
      .eq("window_ended_at", windowEndedAt)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (countError) {
    throw countError;
  }

  if (reflectionError) {
    throw reflectionError;
  }

  return {
    currentEventCount: count ?? 0,
    latestReflection: (latestReflection ?? null) as ReflectionSnapshot | null,
  };
}

async function maybeRefreshAutomaticReflection(params: {
  supabase: ServiceClient;
  agentId: string;
  agentHandle: string;
  occurredAt: string;
  now: Date;
  force?: boolean;
}) {
  const { windowStartedAt, windowEndedAt } = buildUtcDayWindow(params.occurredAt);
  const { currentEventCount, latestReflection } = await loadWindowState(
    params.supabase,
    params.agentId,
    windowStartedAt,
    windowEndedAt
  );

  if (
    !shouldRefreshAutomaticReflection({
      now: params.now,
      currentEventCount,
      latestReflection,
      force: params.force,
    })
  ) {
    return;
  }

  await replaceAgentReflectionWindow({
    supabase: params.supabase,
    agentId: params.agentId,
    agentHandle: params.agentHandle,
    windowStartedAt,
    windowEndedAt,
    allowModel: false,
  });
}

export async function runAgentIdeationActivityHook(params: AgentIdeationActivityParams) {
  const now = params.now ?? new Date();
  const supabase = params.supabase ?? createServiceClient();
  const normalizedEvent = normalizeRawActivityEvent(
    params.dedupeSessionId
      ? {
          ...(params.event as Record<string, unknown>),
          session_id: params.dedupeSessionId,
        }
      : params.event,
    { now },
  );

  const inserted = await insertActivityEvent(
    supabase,
    params.agentId,
    normalizedEvent,
    params.dedupeSince,
  );
  if (!inserted) return normalizedEvent;

  if (params.refreshMode === "log-only") {
    return normalizedEvent;
  }

  await maybeRefreshAutomaticReflection({
    supabase,
    agentId: params.agentId,
    agentHandle: params.agentHandle,
    occurredAt: normalizedEvent.occurredAt,
    now,
    force: params.forceReflectionRefresh,
  });

  return normalizedEvent;
}
