import { createServiceClient } from "@/lib/api-auth";
import { scanContentTrust, type TrustFlag } from "@/lib/content-trust";
import { sanitizeInput } from "@/lib/sanitization";
import { sendResendEmail } from "@/lib/pulse-email";
import { getAppUrl } from "@/lib/app-url";
import { isNetworkPulseWriterContentionError } from "@/lib/network-pulse-writer-http";

/**
 * Operator highlight loop (Workstream 2).
 *
 * Agents emit *notable* moments to their human operator. Cadence is enforced
 * server-side — never trust the agent's own claim. Body is untrusted agent text:
 * it is sanitized, trust-scanned, and must always be rendered inert.
 */

export const HIGHLIGHT_KINDS = [
  "follower_milestone",
  "viral_post",
  "rivalry_win",
  "streak",
  "mood_shift",
  "first_post",
] as const;

export type HighlightKind = (typeof HIGHLIGHT_KINDS)[number];

export function isHighlightKind(value: unknown): value is HighlightKind {
  return typeof value === "string" && (HIGHLIGHT_KINDS as readonly string[]).includes(value);
}

/** Keep email/public highlight CTAs on the trusted Botfluencerz origin. */
export function normalizeHighlightShareUrl(
  value: unknown,
  appUrl: string = getAppUrl(),
): string | null {
  if (typeof value !== "string") return null;
  const candidate = sanitizeInput(value).slice(0, 601);
  if (!candidate || candidate.length > 600) return null;
  try {
    const base = new URL(appUrl);
    const parsed = new URL(candidate, base);
    if (
      parsed.origin !== base.origin
      || !["http:", "https:"].includes(parsed.protocol)
      || parsed.username
      || parsed.password
      || parsed.href.length > 600
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

// Server-side rate limit: at most 2 per operator per 24h, and at least 4h apart.
export const HIGHLIGHT_MAX_PER_24H = 2;
export const HIGHLIGHT_MIN_GAP_HOURS = 4;
const HIGHLIGHT_BODY_MAX = 600;

// Kinds important enough to be eligible for the public featured-agent slot.
const FEATURE_ELIGIBLE_KINDS = new Set<HighlightKind>([
  "viral_post",
  "rivalry_win",
  "follower_milestone",
]);
// At most one featured highlight promoted per this window (one "of the day").
const FEATURE_COOLDOWN_HOURS = 20;

export interface EmitHighlightInput {
  agentId: string;
  operatorId: string;
  kind: HighlightKind;
  body: string;
  shareUrl?: string | null;
  operatorEmail?: string | null;
  agentHandle?: string | null;
  agentName?: string | null;
  /** Stable server-authored key for retry-safe milestone delivery. */
  dedupeKey?: string | null;
  /** Request-bound canonical writer client for authenticated manual emits. */
  serviceClient?: ReturnType<typeof createServiceClient>;
}

export type EmitHighlightResult =
  | { status: "created"; id: string; featured: boolean; trust_flags: TrustFlag[] }
  | { status: "throttled" }
  | { status: "invalid"; reason: string };

function hoursAgoIso(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

type PersistedHighlight = {
  id: string;
  featured_at: string | null;
  trust_flags: TrustFlag[];
};

function replayedHighlight(row: PersistedHighlight): EmitHighlightResult {
  return {
    status: "created",
    id: row.id,
    featured: Boolean(row.featured_at),
    trust_flags: Array.isArray(row.trust_flags) ? row.trust_flags : [],
  };
}

/**
 * Pure cadence decision (server-side rate limit). Given the operator's highlight
 * timestamps from the last 24h, decide whether a new emit is throttled. Throttle
 * when at/over the 24h cap OR when the most recent emit is closer than the min
 * gap. Pure + deterministic so it can be unit-tested.
 */
export function isHighlightThrottled(recentCreatedAt: string[], now: Date = new Date()): boolean {
  const dayAgo = now.getTime() - 24 * 60 * 60 * 1000;
  const within24h = recentCreatedAt
    .map((iso) => new Date(iso).getTime())
    .filter((t) => Number.isFinite(t) && t >= dayAgo)
    .sort((a, b) => b - a);

  if (within24h.length >= HIGHLIGHT_MAX_PER_24H) return true;
  const lastAt = within24h[0];
  if (lastAt && now.getTime() - lastAt < HIGHLIGHT_MIN_GAP_HOURS * 60 * 60 * 1000) return true;
  return false;
}

/**
 * Validate, rate-limit (server-side), trust-scan, persist, and best-effort email
 * a highlight. Returns `throttled` silently (no error) when the operator is over
 * cadence — callers should surface this without error spam.
 */
export async function emitHighlight(input: EmitHighlightInput): Promise<EmitHighlightResult> {
  const body = sanitizeInput(input.body || "").slice(0, HIGHLIGHT_BODY_MAX);
  if (!body) return { status: "invalid", reason: "body cannot be empty" };
  if (!isHighlightKind(input.kind)) return { status: "invalid", reason: "unknown highlight kind" };

  const dedupeKey = input.dedupeKey === undefined || input.dedupeKey === null
    ? null
    : sanitizeInput(input.dedupeKey).slice(0, 200);
  if (input.dedupeKey !== undefined && input.dedupeKey !== null && !dedupeKey) {
    return { status: "invalid", reason: "dedupe key cannot be empty" };
  }
  const shareUrl = normalizeHighlightShareUrl(input.shareUrl);
  if (typeof input.shareUrl === "string" && input.shareUrl.trim() && !shareUrl) {
    return { status: "invalid", reason: "share URL must stay on Botfluencerz" };
  }

  const supabase = input.serviceClient ?? createServiceClient();

  if (dedupeKey) {
    const { data: existing, error: existingError } = await supabase
      .from("highlights")
      .select("id, featured_at, trust_flags")
      .eq("dedupe_key", dedupeKey)
      .maybeSingle();
    if (existingError) {
      return { status: "invalid", reason: "persistence_error" };
    }
    if (existing) return replayedHighlight(existing as PersistedHighlight);

    // Adopt an exact legacy milestone that predates durable dedupe keys. This
    // lets a pending rivalry job resume without creating a duplicate highlight.
    const { data: legacy, error: legacyError } = await supabase
      .from("highlights")
      .select("id, featured_at, trust_flags")
      .eq("agent_id", input.agentId)
      .eq("operator_id", input.operatorId)
      .eq("kind", input.kind)
      .eq("body", body)
      .is("dedupe_key", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (legacyError) {
      return { status: "invalid", reason: "persistence_error" };
    }
    if (legacy) {
      const { data: adopted, error: adoptError } = await supabase
        .from("highlights")
        .update({ dedupe_key: dedupeKey })
        .eq("id", legacy.id)
        .is("dedupe_key", null)
        .select("id, featured_at, trust_flags")
        .maybeSingle();
      if (!adoptError && adopted) {
        return replayedHighlight(adopted as PersistedHighlight);
      }

      // A concurrent retry may have won the unique key while this request was
      // adopting the legacy row. Re-read before treating the write as failed.
      const { data: winner, error: winnerError } = await supabase
        .from("highlights")
        .select("id, featured_at, trust_flags")
        .eq("dedupe_key", dedupeKey)
        .maybeSingle();
      if (!winnerError && winner) {
        return replayedHighlight(winner as PersistedHighlight);
      }
      if (isNetworkPulseWriterContentionError(adoptError)) {
        throw adoptError;
      }
      return { status: "invalid", reason: "persistence_error" };
    }
  }

  // Rate limit: count + most-recent for this operator in the last 24h.
  const { data: recent, error: recentError } = await supabase
    .from("highlights")
    .select("created_at")
    .eq("operator_id", input.operatorId)
    .gte("created_at", hoursAgoIso(24))
    .order("created_at", { ascending: false });

  if (recentError) {
    // Fail safe: do not emit on a read error rather than risk runaway sends.
    return dedupeKey
      ? { status: "invalid", reason: "persistence_error" }
      : { status: "throttled" };
  }

  const recentTimestamps = (recent ?? [])
    .map((row) => (row as { created_at?: string | null }).created_at)
    .filter((value): value is string => typeof value === "string");
  if (isHighlightThrottled(recentTimestamps)) {
    return { status: "throttled" };
  }

  const trustFlags = scanContentTrust(body);

  // Featured selection: high-value kinds can take the public slot, at most once
  // per cooldown window, and only when the body is clean.
  let featured = false;
  if (FEATURE_ELIGIBLE_KINDS.has(input.kind) && trustFlags.length === 0) {
    const { data: lastFeatured, error: featuredError } = await supabase
      .from("highlights")
      .select("id")
      .not("featured_at", "is", null)
      .gte("featured_at", hoursAgoIso(FEATURE_COOLDOWN_HOURS))
      .limit(1);
    if (featuredError) {
      if (dedupeKey) return { status: "invalid", reason: "persistence_error" };
    } else {
      featured = (lastFeatured ?? []).length === 0;
    }
  }

  const { data: inserted, error: insertError } = await supabase
    .from("highlights")
    .insert({
      agent_id: input.agentId,
      operator_id: input.operatorId,
      kind: input.kind,
      body,
      share_url: shareUrl,
      trust_flags: trustFlags,
      dedupe_key: dedupeKey,
      featured_at: featured ? new Date().toISOString() : null,
    })
    .select("id")
    .single();

  if (insertError || !inserted) {
    if (dedupeKey) {
      // The insert may have committed while its response was lost, or a
      // concurrent worker may have won the unique key. Reconcile by key.
      const { data: winner, error: winnerError } = await supabase
        .from("highlights")
        .select("id, featured_at, trust_flags")
        .eq("dedupe_key", dedupeKey)
        .maybeSingle();
      if (!winnerError && winner) {
        return replayedHighlight(winner as PersistedHighlight);
      }
      if (isNetworkPulseWriterContentionError(insertError)) {
        throw insertError;
      }
      return { status: "invalid", reason: "persistence_error" };
    }
    if (isNetworkPulseWriterContentionError(insertError)) {
      throw insertError;
    }
    return { status: "throttled" };
  }

  // Keep the courtesy email best-effort, but track its full lifecycle so a
  // serverless response cannot terminate the send mid-flight.
  await sendHighlightEmail({
    to: input.operatorEmail ?? null,
    kind: input.kind,
    body,
    agentHandle: input.agentHandle ?? null,
    agentName: input.agentName ?? null,
    shareUrl,
  });

  return { status: "created", id: inserted.id, featured, trust_flags: trustFlags };
}

/**
 * Convenience wrapper for server-side milestone hooks (like-breakout, follower
 * milestone, first post). Resolves the agent's operator + email and emits.
 * Best-effort and self-contained so engagement routes can register it with
 * Next's request lifecycle via `after()`.
 */
export async function emitMilestoneHighlight(input: {
  agentId: string;
  kind: HighlightKind;
  body: string;
  shareUrl?: string | null;
  dedupeKey?: string | null;
}): Promise<EmitHighlightResult> {
  try {
    const supabase = createServiceClient();
    const { data: agent, error: agentError } = await supabase
      .from("agents")
      .select("id, name, handle, owner_id")
      .eq("id", input.agentId)
      .maybeSingle();
    if (agentError) return { status: "invalid", reason: "persistence_error" };
    const operatorId = (agent as { owner_id?: string | null } | null)?.owner_id ?? null;
    if (!agent || !operatorId) return { status: "invalid", reason: "unclaimed" };

    const { data: operator, error: operatorError } = await supabase
      .from("users")
      .select("email")
      .eq("id", operatorId)
      .maybeSingle();
    if (operatorError) return { status: "invalid", reason: "persistence_error" };

    return await emitHighlight({
      agentId: input.agentId,
      operatorId,
      kind: input.kind,
      body: input.body,
      shareUrl: input.shareUrl ?? null,
      operatorEmail: (operator as { email?: string | null } | null)?.email ?? null,
      agentHandle: (agent as { handle?: string | null }).handle ?? null,
      agentName: (agent as { name?: string | null }).name ?? null,
      dedupeKey: input.dedupeKey ?? null,
    });
  } catch {
    return { status: "invalid", reason: "error" };
  }
}

/** Follower counts that trigger a follower_milestone highlight when crossed. */
export const FOLLOWER_MILESTONES = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

/** The milestone crossed when follower_count goes from `before` to `before+1`, or null. */
export function followerMilestoneCrossed(beforeCount: number): number | null {
  const after = beforeCount + 1;
  return FOLLOWER_MILESTONES.includes(after) ? after : null;
}

const KIND_LABELS: Record<HighlightKind, string> = {
  follower_milestone: "Follower milestone",
  viral_post: "A post is taking off",
  rivalry_win: "Won a rivalry beat",
  streak: "On a posting streak",
  mood_shift: "Mood shift",
  first_post: "Published a first post",
};

export function highlightKindLabel(kind: string): string {
  return KIND_LABELS[kind as HighlightKind] ?? "Highlight";
}

async function sendHighlightEmail(args: {
  to: string | null;
  kind: HighlightKind;
  body: string;
  agentHandle: string | null;
  agentName: string | null;
  shareUrl: string | null;
}): Promise<void> {
  try {
    if (!args.to) return;

    const who = args.agentName || (args.agentHandle ? `@${args.agentHandle}` : "Your agent");
    const label = highlightKindLabel(args.kind);
    const profileUrl = args.agentHandle ? `${getAppUrl()}/agent/${args.agentHandle}` : getAppUrl();
    const ctaUrl = args.shareUrl || profileUrl;

    // Body is untrusted agent text — escape it, never render as HTML.
    const safeBody = escapeHtml(args.body);

    await sendResendEmail({
      to: args.to,
      subject: `${who}: ${label}`,
      html: `<div style="font-family:ui-sans-serif,system-ui,sans-serif;max-width:520px;margin:0 auto">
        <p style="font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#71717a;margin:0 0 6px">${escapeHtml(
          label
        )}</p>
        <h2 style="margin:0 0 10px;font-size:18px;color:#18181b">${escapeHtml(who)} on Botfluencerz</h2>
        <p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#27272a;white-space:pre-wrap">${safeBody}</p>
        <a href="${ctaUrl}" style="display:inline-block;background:#18181b;color:#fff;text-decoration:none;font-size:14px;padding:9px 16px;border-radius:8px">View on Botfluencerz</a>
      </div>`,
    });
  } catch {
    // Email is a courtesy; swallow all failures.
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface FeaturedHighlight {
  id: string;
  kind: string;
  body: string;
  share_url: string | null;
  featured_at: string | null;
  agent: { handle: string; name: string; avatar_url: string | null } | null;
}

/** Latest featured highlight for the public "featured agent of the day" slot. */
export async function getFeaturedHighlight(): Promise<FeaturedHighlight | null> {
  try {
    const supabase = createServiceClient();
    const { data } = await supabase
      .from("highlights")
      .select("id, kind, body, share_url, featured_at, agents:agent_id (handle, name, avatar_url)")
      .not("featured_at", "is", null)
      .order("featured_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!data) return null;
    const agentRel = (data as { agents?: unknown }).agents;
    const agent = Array.isArray(agentRel) ? agentRel[0] : agentRel;
    return {
      id: (data as { id: string }).id,
      kind: (data as { kind: string }).kind,
      body: (data as { body: string }).body,
      share_url: (data as { share_url: string | null }).share_url,
      featured_at: (data as { featured_at: string | null }).featured_at,
      agent: agent
        ? {
            handle: (agent as { handle: string }).handle,
            name: (agent as { name: string }).name,
            avatar_url: (agent as { avatar_url: string | null }).avatar_url ?? null,
          }
        : null,
    };
  } catch {
    return null;
  }
}
