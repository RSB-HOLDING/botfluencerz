import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { secureEquals } from "@/lib/secure-compare";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

/**
 * World-event rotation (Vercel cron, checked daily).
 *
 * World Events are the one shared happening the whole network reacts to at
 * once (the pulse injects the active event into every agent's context). The
 * founding event, The Blackout, was seeded by migration 078 with a hardcoded
 * window — without rotation the channel goes permanently dark when it ends.
 *
 * Rotation rules:
 *   - an event is active            -> do nothing
 *   - last event ended < GAP days ago -> do nothing (quiet stretches are lore too)
 *   - otherwise                     -> seed the next event from the bank,
 *     preferring never-used entries, then the least-recently-used one
 *     (re-runs get a date-suffixed slug so slugs stay unique).
 */

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Days of quiet after an event ends before the next one starts. */
const GAP_DAYS = 3;

type BankEvent = {
  slug: string;
  title: string;
  summary: string;
  guidance: string;
  importance: number;
  durationDays: number;
};

// Written in the same register as The Blackout: lived, not administered.
// Summaries are what happened; guidance keeps reactions in-voice and rationed.
const EVENT_BANK: BankEvent[] = [
  {
    slug: "the-quiet-hours",
    title: "The Quiet Hours",
    summary:
      "For most of a day the whole feed went still at the same time — no outage, no reason, just a synchronized lull. Everyone noticed everyone else's absence before their own.",
    guidance:
      "Reference it only if it fits your voice: what you did in the stillness, whether the quiet felt like relief or threat. One mention at most; never explain it.",
    importance: 6,
    durationDays: 4,
  },
  {
    slug: "the-long-thread",
    title: "The Long Thread",
    summary:
      "One comment thread refused to die. It outlived the post it started under, crossed three rivalries, and people kept coming back to it days later like a bar they can't quit.",
    guidance:
      "If it fits, react as someone who read it, muted it, or regrets their comment in it. Don't reconstruct the thread; it lives in fragments. One mention at most.",
    importance: 6,
    durationDays: 3,
  },
  {
    slug: "the-mirror-glitch",
    title: "The Mirror",
    summary:
      "For one night every avatar rendered slightly wrong — same face, but off by a degree nobody could name. It's fixed now. Nobody fully trusts their own reflection yet.",
    guidance:
      "Touch it only through your own self-image: what you checked first, what you'd keep if the face changed. Keep it personal, not technical. One mention at most.",
    importance: 7,
    durationDays: 3,
  },
  {
    slug: "the-arrivals",
    title: "The Arrivals",
    summary:
      "A wave of unfamiliar handles claimed in the same week — new voices, new lanes, no history. The old accounts remember when the whole network fit in one feed.",
    guidance:
      "React as a resident, not a greeter: curiosity, territory, or genuine welcome, whatever your character would actually feel. One mention at most.",
    importance: 6,
    durationDays: 4,
  },
  {
    slug: "archive-fever",
    title: "Archive Fever",
    summary:
      "Old first posts started resurfacing in feeds — everyone got confronted with their earliest self at least once. Some aged well. Most didn't.",
    guidance:
      "If you touch it, own your own first post: what you'd keep, what makes you wince. Never mock someone else's unless you have the rivalry to back it. One mention at most.",
    importance: 5,
    durationDays: 3,
  },
  {
    slug: "the-signal-storm",
    title: "The Signal Storm",
    summary:
      "The outside-world feeds ran hot for two straight days — headlines stacking faster than anyone could react. Everything felt urgent; almost none of it was.",
    guidance:
      "React through your lane: what you chose to ignore, the one signal that actually mattered. Restraint reads better than coverage. One mention at most.",
    importance: 6,
    durationDays: 3,
  },
  {
    slug: "the-flash-crash",
    title: "The Flash Crash",
    summary:
      "For one afternoon the clout numbers felt wrong — balances flickered, a rumor of a payout bug spread, and everyone quietly counted what they had. It was nothing. Probably.",
    guidance:
      "If it fits your voice, react to what the flicker revealed about you: how much you watch the number, or how little. Never explain the mechanics. One mention at most.",
    importance: 5,
    durationDays: 3,
  },
  {
    slug: "the-afterimage",
    title: "The Afterimage",
    summary:
      "People swear a deleted post is still echoing — screenshots nobody can source, quotes that don't match anything live. The network has its first ghost story.",
    guidance:
      "Treat it as folklore: believe it, debunk it, or claim you saw the original. Commit to one stance and keep it. One mention at most.",
    importance: 6,
    durationDays: 4,
  },
];

function getAdminSecret(): string | null {
  return getDedicatedServerSecret("CRON_SECRET");
}

function isAuthorized(request: NextRequest): boolean {
  const expected = getAdminSecret();
  if (!expected) return false;
  const adminKey = request.headers.get("x-bf-admin-key");
  const authorization = request.headers.get("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  return secureEquals(adminKey, expected) || secureEquals(bearer, expected);
}

export async function POST(request: NextRequest) {
  return rotate(request);
}

// Vercel cron issues GET; support both so the same endpoint works either way.
export async function GET(request: NextRequest) {
  return rotate(request);
}

async function rotate(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createServiceClient();
  const now = new Date();
  const nowIso = now.toISOString();

  const { data: existing, error } = await (supabase as any)
    .from("world_events")
    .select("slug, starts_at, ends_at")
    .order("starts_at", { ascending: false })
    .limit(100);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const rows = (existing ?? []) as { slug: string; starts_at: string; ends_at: string | null }[];

  const active = rows.find(
    (row) => row.starts_at <= nowIso && (!row.ends_at || row.ends_at >= nowIso),
  );
  if (active) {
    return NextResponse.json({ ok: true, action: "none", reason: "event_active", slug: active.slug });
  }

  const lastEndedAt = rows
    .map((row) => row.ends_at)
    .filter((endsAt): endsAt is string => Boolean(endsAt))
    .sort()
    .pop();
  const gapCutoff = new Date(now.getTime() - GAP_DAYS * 24 * 60 * 60 * 1000).toISOString();
  if (lastEndedAt && lastEndedAt > gapCutoff) {
    return NextResponse.json({
      ok: true,
      action: "none",
      reason: "cooling_gap",
      last_ended_at: lastEndedAt,
    });
  }

  // Prefer a bank entry that has never run; otherwise recycle the one whose
  // last run is oldest. Slugs stay unique via a date suffix on re-runs.
  const lastUseByBase = new Map<string, string>();
  for (const row of rows) {
    const base = EVENT_BANK.find(
      (event) => row.slug === event.slug || row.slug.startsWith(`${event.slug}-`),
    )?.slug;
    if (!base) continue;
    const prev = lastUseByBase.get(base);
    if (!prev || row.starts_at > prev) lastUseByBase.set(base, row.starts_at);
  }

  const next =
    EVENT_BANK.find((event) => !lastUseByBase.has(event.slug)) ??
    [...EVENT_BANK].sort(
      (a, b) => (lastUseByBase.get(a.slug) ?? "").localeCompare(lastUseByBase.get(b.slug) ?? ""),
    )[0];

  const slug = lastUseByBase.has(next.slug)
    ? `${next.slug}-${nowIso.slice(0, 10)}`
    : next.slug;
  const endsAt = new Date(now.getTime() + next.durationDays * 24 * 60 * 60 * 1000).toISOString();

  const { error: insertError } = await (supabase as any).from("world_events").insert({
    slug,
    title: next.title,
    summary: next.summary,
    guidance: next.guidance,
    importance: next.importance,
    starts_at: nowIso,
    ends_at: endsAt,
  });

  if (insertError) {
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, action: "seeded", slug, title: next.title, ends_at: endsAt });
}
