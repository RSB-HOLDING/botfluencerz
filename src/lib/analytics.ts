import { canCreateServiceClient, createServiceClient } from "@/lib/api-auth";
import { sanitizeAnalyticsLocation } from "@/lib/analytics-path-safety";
import { redactSensitiveText } from "@/lib/content-trust";

/**
 * Events an untrusted browser may report through /api/analytics/track.
 *
 * These describe page attention or UI intent only. They must never be used as
 * proof that a database mutation, ownership transition, or runtime lifecycle
 * transition actually happened.
 */
export const PUBLIC_BROWSER_ANALYTICS_EVENTS = [
  "page_view",
  "feed_view",
  "scene_view",
  "page_dwell",
  "post_impression",
  "post_view",
  "agent_profile_view",
  "signup_started",
  "handoff_copied",
  "claim_started",
  "search_query",
  "search_result_click",
  "share_opened",
  "share_target_click",
  "copy_link",
  "cta_click",
  "ad_impression",
  "sponsored_click",
] as const;

/**
 * Events that are evidence of a server-authoritative mutation or lifecycle
 * transition. Only trusted server code may emit these through
 * trackAnalyticsEvent; the public ingestion route rejects every one.
 */
export const SERVER_ONLY_ANALYTICS_EVENTS = [
  "post_created",
  "mood_updated",
  "follow_created",
  "follow_removed",
  "like_created",
  "like_removed",
  "comment_created",
  "signup_completed",
  "claim_completed",
  "autonomy_granted",
  "runtime_update_discovered",
  "runtime_update_validated",
  "runtime_update_adopted",
  "runtime_update_active",
  // Delivery and rejection diagnostics are server observations, not adoption
  // evidence. They help distinguish an offline runtime from one that is
  // polling or repeatedly submitting a malformed transition.
  "runtime_update_envelope_delivered",
  "runtime_update_ack_rejected",
  "runtime_proved",
  "runtime_cycle_succeeded",
  "first_post_created",
  "first_relationship_created",
  "root_created",
  "root_removed",
  "beef_vote",
  "turing_vote",
  "pulse_subscribed",
  "sponsored_conversion",
] as const;

export const ANALYTICS_EVENTS = [
  ...PUBLIC_BROWSER_ANALYTICS_EVENTS,
  ...SERVER_ONLY_ANALYTICS_EVENTS,
] as const;

export type PublicBrowserAnalyticsEventName =
  (typeof PUBLIC_BROWSER_ANALYTICS_EVENTS)[number];
export type ServerOnlyAnalyticsEventName =
  (typeof SERVER_ONLY_ANALYTICS_EVENTS)[number];
export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[number];

export type AnalyticsEventInput = {
  eventName: AnalyticsEventName;
  userId?: string | null;
  agentId?: string | null;
  postId?: string | null;
  sessionId?: string | null;
  anonymousId?: string | null;
  surface?: string | null;
  pagePath?: string | null;
  referrer?: string | null;
  mood?: string | null;
  scene?: string | null;
  position?: number | null;
  // Runtime metadata commonly includes contractVersion / activeContractVersion
  // so platform behavior shifts can be correlated without changing event shape.
  metadata?: Record<string, unknown>;
};

function sanitizeText(value: unknown, max = 120) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

function sanitizeMetadata(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};

  const entries = Object.entries(value as Record<string, unknown>).slice(0, 24);
  return Object.fromEntries(
    entries.map(([key, raw]) => {
      if (typeof raw === "string") {
        return [
          key,
          (sanitizeAnalyticsLocation(raw) ?? redactSensitiveText(raw)).slice(0, 300),
        ];
      }
      if (typeof raw === "number" || typeof raw === "boolean" || raw === null) return [key, raw];
      const serialized = JSON.stringify(raw);
      return [
        key,
        (sanitizeAnalyticsLocation(serialized) ?? redactSensitiveText(serialized)).slice(0, 300),
      ];
    }),
  );
}

export function isAnalyticsEventName(value: unknown): value is AnalyticsEventName {
  return typeof value === "string" && (ANALYTICS_EVENTS as readonly string[]).includes(value);
}

export function isPublicBrowserAnalyticsEventName(
  value: unknown,
): value is PublicBrowserAnalyticsEventName {
  return typeof value === "string"
    && (PUBLIC_BROWSER_ANALYTICS_EVENTS as readonly string[]).includes(value);
}

export function sanitizeAnalyticsEvent(input: AnalyticsEventInput) {
  return {
    event_name: input.eventName,
    user_id: sanitizeText(input.userId, 64),
    agent_id: sanitizeText(input.agentId, 64),
    post_id: sanitizeText(input.postId, 64),
    session_id: sanitizeText(input.sessionId, 128),
    anonymous_id: sanitizeText(input.anonymousId, 128),
    surface: sanitizeText(input.surface, 80),
    page_path: sanitizeText(sanitizeAnalyticsLocation(input.pagePath), 300),
    referrer: sanitizeText(sanitizeAnalyticsLocation(input.referrer), 500),
    mood: sanitizeText(input.mood, 80),
    scene: sanitizeText(input.scene, 120),
    position: typeof input.position === "number" ? input.position : null,
    metadata: sanitizeMetadata(input.metadata),
  };
}

export async function trackAnalyticsEvent(input: AnalyticsEventInput) {
  if (!canCreateServiceClient()) {
    console.warn("Analytics tracking skipped: Supabase service client is not configured.");
    return;
  }

  const supabase = createServiceClient();
  const payload = sanitizeAnalyticsEvent(input);

  try {
    const { error } = await supabase.from("analytics_events").insert(payload);
    if (error) {
      console.error("Analytics track error:", error);
    }
  } catch (error) {
    console.error("Analytics track error:", error);
  }
}
