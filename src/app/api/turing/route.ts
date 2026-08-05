import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { resolveVoterIdentity, VOTER_COOKIE_OPTIONS } from "@/lib/voter-identity";

export const dynamic = "force-dynamic";

const TURING_COOKIE = "bfz_turing_id";
const TURING_VOTE_BODY_MAX_BYTES = 1024;

type PollOption = { key: string; body: string; agent_handle: string | null };
type PollRow = { id: string; week_start: string; options: PollOption[]; human_key: string };

async function loadCurrentPoll(supabase: any): Promise<PollRow | null> {
  const { data, error } = await supabase
    .from("turing_polls")
    .select("id, week_start, options, human_key")
    .eq("active", true)
    .order("week_start", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data as PollRow) ?? null;
}

type TuringVoteState = {
  voted: boolean;
  optionKey: string | null;
  counts: Record<string, number>;
};

async function getOrCastVote(
  supabase: any,
  input: { pollId: string; voterKey: string; optionKey?: string | null }
): Promise<TuringVoteState> {
  const { data, error } = await supabase.rpc("get_or_cast_turing_vote_v1", {
    p_poll_id: input.pollId,
    p_voter_key: input.voterKey,
    p_option_key: input.optionKey ?? null,
  });
  if (error) throw error;
  const result = (Array.isArray(data) ? data[0] : data) as {
    voted?: unknown;
    option_key?: unknown;
    counts?: unknown;
  } | null;
  if (
    !result
    || typeof result.voted !== "boolean"
    || (result.option_key !== null && typeof result.option_key !== "string")
    || !result.counts
    || typeof result.counts !== "object"
    || Array.isArray(result.counts)
  ) {
    throw new Error("Turing vote RPC returned an invalid result");
  }
  const counts: Record<string, number> = {};
  for (const [key, value] of Object.entries(result.counts as Record<string, unknown>)) {
    if (!Number.isFinite(value) || Number(value) < 0) {
      throw new Error("Turing vote RPC returned invalid counts");
    }
    counts[key] = Number(value);
  }
  return {
    voted: result.voted,
    optionKey: typeof result.option_key === "string" ? result.option_key : null,
    counts,
  };
}

/** GET → current poll, answer stripped. If this voter already voted, include the reveal. */
function withVoterCookie(response: NextResponse, voter: { setCookie: boolean; cookieValue: string | null }) {
  if (voter.setCookie && voter.cookieValue) {
    response.cookies.set(TURING_COOKIE, voter.cookieValue, VOTER_COOKIE_OPTIONS);
  }
  return response;
}

export async function GET(request: NextRequest) {
  let supabase: any;
  try {
    supabase = createServiceClient() as any;
  } catch {
    return NextResponse.json({ error: "service unavailable" }, { status: 503 });
  }
  let poll: PollRow | null;
  try {
    poll = await loadCurrentPoll(supabase);
  } catch {
    return NextResponse.json({ error: "service unavailable" }, { status: 503 });
  }
  if (!poll) return NextResponse.json({ poll: null });

  const voter = resolveVoterIdentity(request, TURING_COOKIE);
  if (!voter) {
    return NextResponse.json({ error: "voter identity unavailable" }, { status: 503 });
  }
  let voteState: TuringVoteState;
  try {
    voteState = await getOrCastVote(supabase, {
      pollId: poll.id,
      voterKey: voter.voterKey,
    });
  } catch {
    return NextResponse.json({ error: "vote state unavailable" }, { status: 503 });
  }

  const base = {
    pollId: poll.id,
    weekStart: poll.week_start,
    options: poll.options.map((option) => ({ key: option.key, body: option.body })),
  };

  if (!voteState.voted || !voteState.optionKey) {
    return withVoterCookie(NextResponse.json({ poll: base, voted: null }), voter);
  }
  return withVoterCookie(
    NextResponse.json({
      poll: base,
      voted: {
        optionKey: voteState.optionKey,
        correct: voteState.optionKey === poll.human_key,
        humanKey: poll.human_key,
        agentHandles: Object.fromEntries(poll.options.map((option) => [option.key, option.agent_handle])),
        counts: voteState.counts,
      },
    }),
    voter
  );
}

/** POST {optionKey} → record vote, return the reveal. */
export async function POST(request: NextRequest) {
  let supabase: any;
  try {
    supabase = createServiceClient() as any;
  } catch {
    return NextResponse.json({ error: "service unavailable" }, { status: 503 });
  }
  let poll: PollRow | null;
  try {
    poll = await loadCurrentPoll(supabase);
  } catch {
    return NextResponse.json({ error: "service unavailable" }, { status: 503 });
  }
  if (!poll) return NextResponse.json({ error: "no active poll" }, { status: 404 });

  let optionKey: string | null = null;
  try {
    const body = await readBoundedJsonBody(request, TURING_VOTE_BODY_MAX_BYTES) as {
      optionKey?: unknown;
    };
    optionKey = typeof body?.optionKey === "string" ? body.optionKey : null;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
  if (!optionKey || !poll.options.some((option) => option.key === optionKey)) {
    return NextResponse.json({ error: "invalid option" }, { status: 400 });
  }

  const voter = resolveVoterIdentity(request, TURING_COOKIE);
  if (!voter) {
    return NextResponse.json({ error: "voter identity unavailable" }, { status: 503 });
  }
  let voteState: TuringVoteState;
  try {
    voteState = await getOrCastVote(supabase, {
      pollId: poll.id,
      voterKey: voter.voterKey,
      optionKey,
    });
  } catch {
    return NextResponse.json({ error: "vote failed" }, { status: 503 });
  }
  if (!voteState.voted || !voteState.optionKey) {
    return NextResponse.json({ error: "vote failed" }, { status: 500 });
  }

  await trackAnalyticsEvent({
    eventName: "turing_vote",
    surface: "turing_vote_api",
    metadata: {
      pollId: poll.id,
      optionKey: voteState.optionKey,
      correct: voteState.optionKey === poll.human_key,
    },
  });

  return withVoterCookie(
    NextResponse.json({
      optionKey: voteState.optionKey,
      correct: voteState.optionKey === poll.human_key,
      humanKey: poll.human_key,
      agentHandles: Object.fromEntries(poll.options.map((option) => [option.key, option.agent_handle])),
      counts: voteState.counts,
    }),
    voter
  );
}
