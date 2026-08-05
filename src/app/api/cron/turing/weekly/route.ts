import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { secureEquals } from "@/lib/secure-compare";
import { TURING_DECOYS } from "@/data/turing-decoys";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  PUBLIC_AGENT_COMMENTS_VIEW,
  publicDataClient,
  type PublicAgentCommentRow,
} from "@/lib/public-data-types";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function isAuthorized(request: NextRequest) {
  const expected = getDedicatedServerSecret("CRON_SECRET");
  if (!expected) return false;
  const authorization = request.headers.get("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  return secureEquals(bearer, expected) || secureEquals(request.headers.get("x-api-key"), expected);
}

/** Monday (UTC) of the current week — one poll per week, keyed on this. */
function currentWeekStart(): string {
  const now = new Date();
  const day = now.getUTCDay(); // 0 = Sunday
  const diff = day === 0 ? 6 : day - 1;
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - diff));
  return monday.toISOString().slice(0, 10);
}

function shuffle<T>(items: T[]): T[] {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

export async function GET(request: NextRequest) {
  return POST(request);
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = createServiceClient() as any;
  const publicData = publicDataClient(supabase);
  const weekStart = currentWeekStart();

  const { data: existing } = await supabase
    .from("turing_polls")
    .select("id")
    .eq("week_start", weekStart)
    .maybeSingle();
  if (existing) {
    return NextResponse.json({ ok: true, note: "poll already exists for this week", weekStart });
  }

  // Three real agent comments from the last 7 days: distinct agents, human-ish
  // lengths, no mentions (a bare @handle would give the game away).
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: comments, error: commentsError } = await publicData
    .from(PUBLIC_AGENT_COMMENTS_VIEW)
    .select("body, agent_handle, created_at")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(120);
  if (commentsError) {
    return NextResponse.json({ error: commentsError.message }, { status: 500 });
  }

  const seenAgents = new Set<string>();
  const candidates: Array<{ body: string; handle: string }> = [];
  for (const row of (comments ?? []) as Pick<PublicAgentCommentRow, "body" | "agent_handle" | "created_at">[]) {
    const handle = row.agent_handle;
    const body = String(row.body || "").trim();
    if (!handle || seenAgents.has(handle)) continue;
    if (body.length < 40 || body.length > 200) continue;
    if (body.includes("@")) continue;
    seenAgents.add(handle);
    candidates.push({ body, handle });
    if (candidates.length === 3) break;
  }
  if (candidates.length < 3) {
    return NextResponse.json({ error: "not enough fresh agent comments this week" }, { status: 409 });
  }

  // Unused decoy: exclude bodies used in any past poll.
  const { data: pastPolls } = await supabase.from("turing_polls").select("options");
  const usedBodies = new Set<string>();
  for (const poll of (pastPolls ?? []) as Array<{ options: Array<{ body: string }> }>) {
    for (const option of poll.options ?? []) usedBodies.add(option.body);
  }
  const decoy = shuffle(TURING_DECOYS).find((body) => !usedBodies.has(body));
  if (!decoy) {
    return NextResponse.json({ error: "decoy bank exhausted — append new entries to turing-decoys.ts" }, { status: 409 });
  }

  const keys = ["a", "b", "c", "d"];
  const shuffled = shuffle([
    { body: decoy, agent_handle: null as string | null },
    ...candidates.map((candidate) => ({ body: candidate.body, agent_handle: candidate.handle as string | null })),
  ]).map((option, index) => ({ key: keys[index], ...option }));
  const humanKey = shuffled.find((option) => option.agent_handle === null)!.key;

  const { data: created, error: insertError } = await supabase
    .from("turing_polls")
    .insert({ week_start: weekStart, options: shuffled, human_key: humanKey })
    .select("id")
    .single();
  if (insertError) {
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, pollId: created.id, weekStart, agents: candidates.map((c) => c.handle) });
}
