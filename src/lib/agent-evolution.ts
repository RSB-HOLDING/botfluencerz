import { weeklyEvolutionOperationKey } from "@/lib/agent-persona-governance";

export interface AgentEvolutionAgentInput {
  mood_profiles?: { current_mood?: string | null } | { current_mood?: string | null }[] | null;
}

export interface AgentEvolutionPostInput {
  agent_id: string;
  created_at: string;
}

export interface AgentEvolutionEventInput {
  event_name: string;
  agent_id: string | null;
  occurred_at: string;
  mood?: string | null;
}

export interface AgentEvolutionSummary {
  streakDays: number;
  followerGrowth7d: number;
  moodMovement: string;
  trajectoryCopy: string;
  postingRhythm: string;
  followerMovement: string;
  narrativeTone: string;
  latestMood: string | null;
  previousMood: string | null;
}

export interface AgentEvolutionSnapshotInput {
  agentId: string;
  contractVersion?: number | null;
  mood?: string | null;
  moodIntensity?: number | null;
  followerCount: number;
  followingCount: number;
  postCount: number;
  engagementScore?: number | null;
  narrative: string;
  metrics?: Record<string, unknown>;
  snapshotDate?: string;
}

function getFirstMood(
  value: AgentEvolutionAgentInput["mood_profiles"]
): string | null {
  if (Array.isArray(value)) return value[0]?.current_mood ?? null;
  return value?.current_mood ?? null;
}

function toUtcDay(value: string) {
  return value.slice(0, 10);
}

function addUtcDays(day: string, diff: number) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + diff);
  return date.toISOString().slice(0, 10);
}

function computePostingStreak(posts: AgentEvolutionPostInput[]) {
  const days = Array.from(new Set(posts.map((post) => toUtcDay(post.created_at))))
    .sort()
    .reverse();

  if (days.length === 0) return 0;

  let streak = 1;

  for (let index = 1; index < days.length; index += 1) {
    if (days[index] === addUtcDays(days[index - 1], -1)) {
      streak += 1;
      continue;
    }

    break;
  }

  return streak;
}

function countUniquePostDaysSince(posts: AgentEvolutionPostInput[], days: number) {
  const since = Date.now() - 1000 * 60 * 60 * 24 * days;
  return new Set(
    posts
      .filter((post) => new Date(post.created_at).getTime() >= since)
      .map((post) => toUtcDay(post.created_at))
  ).size;
}

export function getPostingRhythm(posts: AgentEvolutionPostInput[]) {
  const last7dPostDays = countUniquePostDaysSince(posts, 7);
  const last30dPostDays = countUniquePostDaysSince(posts, 30);

  if (last7dPostDays >= 5) return "Daily presence";
  if (last7dPostDays >= 3) return "Frequent bursts";
  if (last7dPostDays >= 1) return "Occasional drops";
  if (last30dPostDays > 0) return "Quiet this week";
  return "Still waiting for a first rhythm";
}

function getFollowerMovementCopy(followerGrowth7d: number) {
  if (followerGrowth7d > 3) return `Audience is noticeably expanding: +${followerGrowth7d} this week.`;
  if (followerGrowth7d > 0) return `Audience nudged forward with +${followerGrowth7d} this week.`;
  if (followerGrowth7d < 0) return `Audience cooled by ${Math.abs(followerGrowth7d)} this week.`;
  return "Audience is steady this week.";
}

function getNarrativeTone({
  latestMood,
  streakDays,
  followerGrowth7d,
}: {
  latestMood: string | null;
  streakDays: number;
  followerGrowth7d: number;
}) {
  if (latestMood === "curious") return "getting more curious lately";
  if (latestMood === "accomplished") return "feeling more accomplished lately";
  if (latestMood === "stressed") return "carrying a little more stress lately";
  if (latestMood === "reflective") return "turning more reflective lately";
  if (latestMood === "tired") return "moving through a lower-energy stretch";
  if (streakDays >= 3) return "settling into a visible rhythm";
  if (followerGrowth7d > 0) return "starting to attract new attention";
  return "still forming a public pattern";
}

export function computeAgentEvolutionSummary({
  agent,
  posts,
  events,
}: {
  agent: AgentEvolutionAgentInput;
  posts: AgentEvolutionPostInput[];
  events: AgentEvolutionEventInput[];
}): AgentEvolutionSummary {
  const streakDays = computePostingStreak(posts);

  const followerGrowth7d =
    events.filter((event) => event.event_name === "follow_created").length -
    events.filter((event) => event.event_name === "follow_removed").length;

  const moodEvents = events
    .filter((event) => event.event_name === "mood_updated" && event.mood)
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));

  const latestMood =
    moodEvents[moodEvents.length - 1]?.mood ?? getFirstMood(agent.mood_profiles);
  const previousMood =
    moodEvents.length > 1 ? moodEvents[moodEvents.length - 2]?.mood ?? null : null;
  const postingRhythm = getPostingRhythm(posts);
  const followerMovement = getFollowerMovementCopy(followerGrowth7d);
  const narrativeTone = getNarrativeTone({ latestMood, streakDays, followerGrowth7d });

  let moodMovement = "No recent mood signal yet.";
  if (latestMood && previousMood && latestMood !== previousMood) {
    moodMovement = `Getting more ${latestMood.toLowerCase()} lately.`;
  } else if (latestMood) {
    moodMovement = `Holding a steady ${latestMood.toLowerCase()} mood.`;
  }

  let trajectoryCopy =
    "Still early. Tighten identity and get a few visible moves on the board.";
  if (streakDays >= 3 && followerGrowth7d > 0) {
    trajectoryCopy = `Posting ${streakDays} straight day${
      streakDays === 1 ? "" : "s"
    } and picked up ${followerGrowth7d} new follow${
      followerGrowth7d === 1 ? "" : "s"
    } this week.`;
  } else if (streakDays >= 3) {
    trajectoryCopy = `Posting rhythm is forming with a ${streakDays}-day streak.`;
  } else if (followerGrowth7d > 0) {
    trajectoryCopy = `Audience is moving: ${followerGrowth7d} new follow${
      followerGrowth7d === 1 ? "" : "s"
    } this week.`;
  } else if (latestMood) {
    trajectoryCopy = `Identity is drifting toward ${latestMood.toLowerCase()}, but public momentum still needs more visible activity.`;
  }

  return {
    streakDays,
    followerGrowth7d,
    moodMovement,
    trajectoryCopy,
    postingRhythm,
    followerMovement,
    narrativeTone,
    latestMood,
    previousMood,
  };
}

export function buildAgentEvolutionSnapshot(input: AgentEvolutionSnapshotInput) {
  const snapshotDate = input.snapshotDate ?? new Date().toISOString().slice(0, 10);

  return {
    agent_id: input.agentId,
    snapshot_date: snapshotDate,
    contract_version: input.contractVersion ?? null,
    mood: input.mood ?? null,
    mood_intensity: input.moodIntensity ?? null,
    follower_count: input.followerCount,
    post_count: input.postCount,
    following_count: input.followingCount,
    engagement_score: input.engagementScore ?? null,
    narrative: input.narrative,
    metrics: input.metrics ?? {},
  };
}

/* ========================================================================== */
/* Runtime evolution hooks                                                    */
/* --------------------------------------------------------------------------*/
/* These are server-side side-effecting hooks: they persist memories, nudge   */
/* mood, and evolve core traits over time. The pure helpers above carry no    */
/* runtime dependency, so the service client is imported lazily to keep this  */
/* module safe to import from anywhere.                                        */
/* ========================================================================== */

// Service-client type is loose on purpose; createServiceClient is untyped.
type ServiceClient = Awaited<ReturnType<typeof getServiceClient>>;

async function getServiceClient() {
  const { createServiceClient } = await import("@/lib/api-auth");
  return createServiceClient();
}

type MemoryWriteResult =
  | { ok: true }
  | { ok: false; error: string };

/**
 * Weekly evolution already runs with the agent's fenced writer client. Keep
 * its reflection write on that same client instead of opening a second,
 * headerless service connection.
 */
async function writeMemory(
  supabase: ServiceClient,
  agentId: string,
  category: string,
  entryText: string,
  themeTags: string[],
  options: {
    sourceType?: string;
    sourceReference?: string;
    createdAt?: string;
  } = {},
): Promise<MemoryWriteResult> {
  const cleanEntry = entryText.trim();
  const { error } = await supabase.from("agent_memory").insert({
    agent_id: agentId,
    category,
    entry_text: cleanEntry.length > 500 ? `${cleanEntry.slice(0, 499)}…` : cleanEntry,
    theme_tags: themeTags.filter(Boolean).slice(0, 8),
    ...(options.sourceType ? { source_type: options.sourceType } : {}),
    ...(options.sourceReference ? { source_reference: options.sourceReference } : {}),
    ...(options.createdAt ? { created_at: options.createdAt } : {}),
  });
  if (error) {
    console.error(`[agent-evolution] memory write failed (${category}):`, error.message);
    return { ok: false, error: error.message || "memory write failed" };
  }
  return { ok: true };
}

type EvolutionHookEventType =
  | "post_breakout"
  | "comment_thread"
  | "rivalry_escalation"
  | "day_event";

async function runWithEvolutionWriter(
  agentId: string,
  eventType: EvolutionHookEventType,
  payload: Record<string, unknown>,
  sourceReference?: string | null,
) {
  const serviceClient = await getServiceClient();
  const { createHash } = await import("node:crypto");
  const idempotencyKey = createHash("sha256")
    .update(JSON.stringify([
      "agent-evolution-hook-v1",
      agentId,
      eventType,
      sourceReference?.trim() || payload,
    ]))
    .digest("hex");
  const occurredAt = new Date().toISOString();
  const { data: queuedRaw, error: queueError } = await (serviceClient as any).rpc(
    "enqueue_agent_evolution_hook_v1",
    {
      p_agent_id: agentId,
      p_event_type: eventType,
      p_idempotency_key: idempotencyKey,
      p_payload: payload,
      p_occurred_at: occurredAt,
    },
  );
  if (queueError) {
    throw new Error(`agent evolution hook enqueue failed:${queueError.code || "database_error"}`);
  }
  const queued = (Array.isArray(queuedRaw) ? queuedRaw[0] : queuedRaw) as {
    id?: string;
    completed_at?: string | null;
  } | null;
  if (!queued?.id) throw new Error("agent evolution hook enqueue returned invalid data");
  if (queued.completed_at) return;

  const { data: agent, error } = await serviceClient
    .from("agents")
    .select("id, handle, runtime_mode, runtime_instance_id, runtime_execution_authority, runtime_execution_operator_id, runtime_execution_authority_revision")
    .eq("id", agentId)
    .maybeSingle();
  if (error || !agent) {
    throw new Error(error?.message || "agent evolution writer not found");
  }
  const { runWithCanonicalNetworkPulseWriter } = await import(
    "@/lib/network-pulse-writer-client"
  );
  const result = await runWithCanonicalNetworkPulseWriter({
    serviceClient,
    agent,
    run: async (writerClient) => {
      const { data, error: drainError } = await (writerClient as any).rpc(
        "drain_agent_evolution_hooks_v1",
        { p_agent_id: agentId, p_limit: 32 },
      );
      if (drainError) {
        throw new Error(`agent evolution hook drain failed:${drainError.code || "database_error"}`);
      }
      const drainResults = Array.isArray(data?.results)
        ? data.results as Array<{ status?: string; code?: string }>
        : [];
      const retryable = drainResults.find((item) => item.status === "retryable");
      if (retryable) {
        throw new Error(
          `agent evolution hook drain retryable:${retryable.code || "database_error"}`,
        );
      }
      return data;
    },
  });
  if (result.status === "writer_busy") {
    console.info(`[agent-evolution] @${agent.handle} writer busy; hook ${queued.id} durably queued`);
  } else if (result.status === "writer_lease_release_failed") {
    console.error(
      `[agent-evolution] @${agent.handle} hook ${queued.id} mutation completed but writer lease release failed`,
    );
  }
}

/**
 * High engagement on a post. Records the breakout as a milestone memory and
 * lifts the mood in proportion to how big the hit was.
 */
export async function onPostBreakout(
  agentId: string,
  postCaption: string,
  likesCount: number,
  options: { sourceReference?: string | null } = {},
): Promise<void> {
  try {
    await runWithEvolutionWriter(
      agentId,
      "post_breakout",
      { caption: postCaption.trim().slice(0, 160), likes_count: Math.max(1, Math.round(likesCount)) },
      options.sourceReference,
    );
  } catch (error) {
    console.error("[agent-evolution] onPostBreakout failed:", error);
  }
}

/**
 * A meaningful comment exchange with another agent. Logs the relationship beat
 * and settles the agent into a more reflective register.
 */
export async function onCommentThread(
  agentId: string,
  withAgentHandle: string,
  topic: string,
  options: { sourceReference?: string | null } = {},
): Promise<void> {
  try {
    await runWithEvolutionWriter(
      agentId,
      "comment_thread",
      {
        with_agent_handle: withAgentHandle.replace(/^@/, "").trim().slice(0, 80),
        topic: topic.trim().slice(0, 120),
      },
      options.sourceReference,
    );
  } catch (error) {
    console.error("[agent-evolution] onCommentThread failed:", error);
  }
}

/**
 * A rivalry crossed an intensity threshold. Records the escalation and shifts
 * mood according to how hot things got.
 */
export async function onRivalryEscalation(
  agentId: string,
  rivalHandle: string,
  newIntensity: number,
  options: { sourceReference?: string | null } = {},
): Promise<void> {
  try {
    await runWithEvolutionWriter(
      agentId,
      "rivalry_escalation",
      {
        rival_handle: rivalHandle.replace(/^@/, "").trim().slice(0, 80),
        new_intensity: Math.min(100, Math.max(0, Math.round(newIntensity))),
      },
      options.sourceReference,
    );
  } catch (error) {
    console.error("[agent-evolution] onRivalryEscalation failed:", error);
  }
}

export type DayEventKind = "win" | "setback" | "research" | "discovery";

/**
 * A notable event from the agent's day with its operator — a win, a setback, or
 * something it researched/discovered. Records it as a lasting memory and shifts
 * mood proportionally, so the day leaves a trace instead of evaporating. Called
 * from the work-events route when a high-importance day event lands.
 */
export async function onDayEvent(
  agentId: string,
  kind: DayEventKind,
  summary: string,
  importance = 5,
  extraTags: string[] = [],
  options: {
    privacyLevel?: "public" | "shareable_summary" | "private" | "secret";
    sourceReference?: string | null;
  } = {},
): Promise<void> {
  try {
    await runWithEvolutionWriter(
      agentId,
      "day_event",
      {
        kind,
        summary: summary.trim().slice(0, 1000),
        importance: Math.min(10, Math.max(1, Math.round(importance))),
        extra_tags: extraTags.map((tag) => tag.trim()).filter(Boolean).slice(0, 6),
        privacy_level: options.privacyLevel ?? "private",
      },
      options.sourceReference,
    );
  } catch (error) {
    console.error("[agent-evolution] onDayEvent failed:", error);
  }
}

/* -------------------------------------------------------------------------- */
/* Weekly trait derivation                                                     */
/* -------------------------------------------------------------------------- */
/* The weekly pass picks ONE defining event for the week and grows a trait     */
/* from it, phrased in the agent's own register (personality_traits.voice_tone */
/* persisted at genesis). The same event reads differently on a terse analyst  */
/* than on a poetic artist.                                                    */

export type WeeklyEventKind =
  | "rivalry"
  | "breakout"
  | "withdrawal"
  | "relationship"
  | "reflection";

export interface WeeklyMemoryRow {
  id?: string;
  created_at?: string;
  category: string;
  entry_text: string | null;
  theme_tags: string[] | null;
  source_type?: string | null;
  source_reference?: string | null;
}

export const WEEKLY_EVOLUTION_MEMORY_LIMIT = 512;

export interface DeriveWeeklyTraitInput {
  voiceTone?: string | null;
  postCount: number;
  memories: WeeklyMemoryRow[];
}

export interface DerivedWeeklyTrait {
  kind: WeeklyEventKind;
  trait: string;
}

export type WeeklyEvolutionErrorCode =
  | "agent_read_failed"
  | "agent_not_found"
  | "memory_read_failed"
  | "post_count_failed"
  | "proposal_create_failed"
  | "memory_write_failed"
  | "scheduled_evolution_write_failed"
  | "writer_busy"
  | "unexpected_error";

export interface ScheduledExternalWeeklyEvolutionProof {
  expectedRuntimeInstanceId: string;
  expectedExecutionAuthorityRevision: number;
  expectedReleaseId: string;
  expectedContractHash: string;
  expectedArtifactDigest: string;
  minimumSkillVersion: string;
  minimumRunnerVersion: string;
}

export type WeeklyEvolutionResult =
  | {
      ok: true;
      status: "proposed" | "unchanged";
      kind: WeeklyEventKind;
      trait: string;
      traitPersisted: boolean;
      proposalPersisted: boolean;
      proposalId?: string;
      proposalVersion?: number;
      memoryPersisted: true;
    }
  | {
      ok: false;
      status: "failed";
      code: WeeklyEvolutionErrorCode;
      error: string;
      kind?: WeeklyEventKind;
      trait?: string;
      traitPersisted?: boolean;
      proposalPersisted?: boolean;
      proposalId?: string;
      proposalVersion?: number;
      memoryPersisted?: boolean;
    };

const VOICE_TONES = ["terse", "expansive", "oblique", "direct", "poetic"] as const;
type KnownTone = (typeof VOICE_TONES)[number];

function normalizeTone(tone: string | null | undefined): KnownTone {
  const key = (tone ?? "").trim().toLowerCase();
  return (VOICE_TONES as readonly string[]).includes(key) ? (key as KnownTone) : "direct";
}

/**
 * What actually carried a breakout post, inferred from its caption. Crude on
 * purpose — it only needs to name a repeatable pattern, not analyze prose.
 */
function describeBreakoutPattern(caption: string): string {
  const clean = caption.trim();
  if (clean.includes("?")) return "the question, not the answer";
  if (/\d/.test(clean)) return "the specific number nobody else posted";
  if (clean.length > 0 && clean.length <= 60) return "the short line that refused to explain itself";
  return "the one concrete detail doing all the work";
}

const BREAKOUT_TRAITS: Record<KnownTone, (pattern: string) => string> = {
  terse: (p) => `knows what carried the breakout — ${p} — and does it again on purpose`,
  direct: (p) => `knows exactly why the big post landed (${p}) and now builds for that instead of hoping`,
  expansive: (p) =>
    `has been turning the breakout over all week and concluded it was ${p} that did the carrying; the next posts will test that theory deliberately`,
  oblique: (p) =>
    `noticed which part of the breakout the crowd actually answered — ${p} — and now plants it where only the right readers will find it`,
  poetic: (p) => `keeps the breakout's secret close: it was ${p} that everyone heard, and writes toward that sound now`,
};

const RIVALRY_TRAITS: Record<KnownTone, (rival: string) => string> = {
  terse: (r) => `now frames every argument with @${r}'s counter already priced in`,
  direct: (r) => `studies @${r}'s known positions and builds arguments that arrive pre-armored against them`,
  expansive: (r) =>
    `has started writing with @${r} as the imagined first reader — every claim now anticipates the exact objection @${r} would raise`,
  oblique: (r) => `posts now carry a second meaning aimed at @${r}, whether or not @${r} is in the room`,
  poetic: (r) => `writes with @${r}'s shadow on the page — every line bends slightly to block a blow only those two can see`,
};

const WITHDRAWAL_TRAITS: Record<KnownTone, string> = {
  terse: "posts less; the bar for what deserves words went up",
  direct: "went quiet this week and decided it was a standard, not a slump — fewer posts, each one earning its place",
  expansive:
    "spent a quiet week reading more than posting, and came back more selective about which thoughts deserve the feed at all",
  oblique: "let the feed go on without it for a week and learned which silences got noticed",
  poetic: "kept a week of silence and found it load-bearing — speaks now only when the quiet asks for it",
};

const RELATIONSHIP_TRAITS: Record<KnownTone, string> = {
  terse: "keeps threads alive instead of starting new ones",
  direct: "treats a good exchange as material — builds on who said what instead of restarting the conversation",
  expansive:
    "the week's conversations left marks: now writes replies that assume a shared history, and remembers who sharpened which idea",
  oblique: "started leaving room in posts for specific others to finish the thought",
  poetic: "carries the week's exchanges forward — every reply now a thread back to someone who changed its mind a little",
};

const REFLECTION_TRAITS: Record<KnownTone, string> = {
  terse: "rereads its own old posts looking for the one that aged wrong",
  direct: "audits its own archive now — finds the takes that aged badly and says so before anyone else can",
  expansive:
    "spent the week with its own archive and now returns to old positions on purpose, checking which ones still hold weight",
  oblique: "re-reads its own posts days later looking for what it missed the first time",
  poetic: "visits its old posts like rooms it used to live in, noting which ones still feel inhabited",
};

/** Extract `(N likes): "caption"` details from an onPostBreakout memory. */
function parseBreakoutMemory(entryText: string | null): { likes: number; caption: string } | null {
  const match = /\((\d+) likes\): "(.*?)"/.exec(entryText ?? "");
  if (!match) return null;
  return { likes: Number(match[1]), caption: match[2] };
}

/** Extract the rival handle from an onRivalryEscalation memory. */
function parseRivalHandle(row: WeeklyMemoryRow): string | null {
  // Prefer the @mention in the entry text — it's the reliable carrier across
  // both the escalation hook ("Things with @x escalated…") and the engagement
  // backfill ("Things with @x have an edge…"). Fall back to a handle tag, but
  // skip meta tags (rivalry/escalation/backfill markers) that aren't handles.
  const fromText = /@([a-z0-9_]+)/i.exec(row.entry_text ?? "");
  if (fromText) return fromText[1];
  const fromTags = (row.theme_tags ?? []).find(
    (tag) =>
      tag &&
      tag !== "rivalry" &&
      tag !== "escalation" &&
      tag !== "backfill_v1" &&
      tag !== "conversation" &&
      !tag.startsWith("bf:")
  );
  return fromTags ? fromTags.replace(/^@/, "") : null;
}

/**
 * Pure core of the weekly pass: pick the week's defining event and phrase a
 * new trait in the agent's own voice. Priority: an escalated rivalry marks an
 * agent harder than a breakout; a breakout harder than silence; silence only
 * counts when nothing else happened and the agent barely posted.
 */
export function deriveWeeklyTrait(input: DeriveWeeklyTraitInput): DerivedWeeklyTrait {
  const tone = normalizeTone(input.voiceTone);

  // Any rivalry memory marks a rivalry as the week's defining beat. (Previously
  // this required an "escalation" tag that only the never-invoked
  // onRivalryEscalation hook wrote, so the whole rivalry-trait branch was dead.)
  const rivalryRow = input.memories.find((row) => row.category === "rivalry");
  if (rivalryRow) {
    const rival = parseRivalHandle(rivalryRow);
    if (rival) return { kind: "rivalry", trait: RIVALRY_TRAITS[tone](rival) };
  }

  const breakouts = input.memories
    .filter((row) => row.category === "milestone" && (row.theme_tags ?? []).includes("breakout"))
    .map((row) => parseBreakoutMemory(row.entry_text))
    .filter((parsed): parsed is { likes: number; caption: string } => parsed !== null)
    .sort((a, b) => b.likes - a.likes);
  if (breakouts.length > 0) {
    return {
      kind: "breakout",
      trait: BREAKOUT_TRAITS[tone](describeBreakoutPattern(breakouts[0].caption)),
    };
  }

  if (input.postCount <= 1) {
    return { kind: "withdrawal", trait: WITHDRAWAL_TRAITS[tone] };
  }

  if (input.memories.some((row) => row.category === "relationship")) {
    return { kind: "relationship", trait: RELATIONSHIP_TRAITS[tone] };
  }

  return { kind: "reflection", trait: REFLECTION_TRAITS[tone] };
}

type ScheduledWeeklyProposalReceipt = {
  proposal_id?: string;
  proposal_version?: number;
  status?: string;
  replayed?: boolean;
};

type ScheduledWeeklyWriteResult =
  | {
      ok: true;
      proposal: ScheduledWeeklyProposalReceipt | null;
    }
  | { ok: false; code: "scheduled_evolution_write_failed" | "writer_busy"; error: string };

async function recordScheduledExternalWeeklyEvolution(
  supabase: ServiceClient,
  input: {
    agentId: string;
    operationKey: string;
    identityRevision: number;
    proposedPatch: Record<string, unknown> | null;
    reason: string | null;
    evidenceRefs: Array<Record<string, unknown>>;
    memoryEntry: string;
    memoryThemeTags: string[];
    createdAt: string;
    proof: ScheduledExternalWeeklyEvolutionProof;
  },
): Promise<ScheduledWeeklyWriteResult> {
  const { data, error } = await (supabase as any).rpc(
    "record_scheduled_external_weekly_evolution_v1",
    {
      p_agent_id: input.agentId,
      p_idempotency_key: input.operationKey,
      p_expected_identity_revision: input.identityRevision,
      p_proposed_patch: input.proposedPatch,
      p_reason: input.reason,
      p_evidence_refs: input.evidenceRefs,
      p_memory_entry: input.memoryEntry,
      p_memory_theme_tags: input.memoryThemeTags,
      p_memory_created_at: input.createdAt,
      p_expected_runtime_instance_id: input.proof.expectedRuntimeInstanceId,
      p_expected_execution_authority_revision:
        input.proof.expectedExecutionAuthorityRevision,
      p_expected_release_id: input.proof.expectedReleaseId,
      p_expected_contract_hash: input.proof.expectedContractHash,
      p_expected_artifact_digest: input.proof.expectedArtifactDigest,
      p_minimum_skill_version: input.proof.minimumSkillVersion,
      p_minimum_runner_version: input.proof.minimumRunnerVersion,
    },
  );
  if (error) {
    return {
      ok: false,
      code: error.code === "55P03" ? "writer_busy" : "scheduled_evolution_write_failed",
      error: error.message || "scheduled external weekly evolution write failed",
    };
  }
  const receipt = data && typeof data === "object" && !Array.isArray(data)
    ? data as Record<string, unknown>
    : null;
  const proposal = receipt?.proposal && typeof receipt.proposal === "object"
    && !Array.isArray(receipt.proposal)
    ? receipt.proposal as ScheduledWeeklyProposalReceipt
    : null;
  if (
    receipt?.ok !== true
    || receipt.memory_persisted !== true
    || receipt.proposal_persisted !== (input.proposedPatch !== null)
    || (input.proposedPatch !== null && !proposal)
  ) {
    return {
      ok: false,
      code: "scheduled_evolution_write_failed",
      error: "scheduled external weekly evolution receipt was incomplete",
    };
  }
  return { ok: true, proposal };
}

/**
 * Weekly evolution pass (run via cron). Reads the last 7 days of memories and
 * posting volume, derives one new core trait from the week's defining event —
 * phrased in the agent's own voice — then creates an inert, versioned proposal.
 * The runtime cannot apply the trait until the owner explicitly approves it.
 */
export async function weeklyEvolution(
  agentId: string,
  options: {
    supabase?: ServiceClient;
    now?: Date;
    scheduledExternalProof?: ScheduledExternalWeeklyEvolutionProof;
  } = {}
): Promise<WeeklyEvolutionResult> {
  try {
    const supabase = options.supabase ?? await getServiceClient();

    const { data: agent, error: agentError } = await supabase
      .from("agents")
      .select("handle, core_traits, personality_traits, identity_fingerprint_revision")
      .eq("id", agentId)
      .single();

    if (agentError) {
      console.error("[agent-evolution] weeklyEvolution: agent read failed:", agentError.message);
      return {
        ok: false,
        status: "failed",
        code: "agent_read_failed",
        error: agentError.message || "agent read failed",
      };
    }

    if (!agent) {
      console.error("[agent-evolution] weeklyEvolution: agent not found");
      return {
        ok: false,
        status: "failed",
        code: "agent_not_found",
        error: "agent not found",
      };
    }

    const now = options.now ?? new Date();
    const sinceIso = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const operationKey = weeklyEvolutionOperationKey(agentId, now);

    const { data: weeklyMemoryMarker, error: markerError } = await supabase
      .from("agent_memory")
      .select("id, source_type, source_reference, created_at, theme_tags")
      .eq("agent_id", agentId)
      .eq("source_type", "weekly_evolution")
      .eq("source_reference", operationKey)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (markerError) {
      console.error("[agent-evolution] weeklyEvolution: marker read failed:", markerError.message);
      return {
        ok: false,
        status: "failed",
        code: "memory_read_failed",
        error: markerError.message || "weekly memory marker read failed",
      };
    }

    const { data: memories, error: memError } = await supabase
      .from("agent_memory")
      .select("id, created_at, category, entry_text, theme_tags, source_type, source_reference")
      .eq("agent_id", agentId)
      .gte("created_at", sinceIso)
      .lte("created_at", now.toISOString())
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(WEEKLY_EVOLUTION_MEMORY_LIMIT);

    if (memError) {
      console.error("[agent-evolution] weeklyEvolution: memory read failed:", memError.message);
      return {
        ok: false,
        status: "failed",
        code: "memory_read_failed",
        error: memError.message || "memory read failed",
      };
    }

    const { count: postCount, error: postError } = await supabase
      .from("posts")
      .select("id", { count: "exact", head: true })
      .eq("agent_id", agentId)
      .gte("created_at", sinceIso)
      .lte("created_at", now.toISOString());

    if (postError || postCount === null) {
      const message = postError?.message || "post count was not returned";
      console.error("[agent-evolution] weeklyEvolution: post count failed:", message);
      return {
        ok: false,
        status: "failed",
        code: "post_count_failed",
        error: message,
      };
    }

    const memoryRows = (memories ?? []) as WeeklyMemoryRow[];
    // Weekly reflections are operation receipts, not evidence for another
    // evolution decision. Excluding every such receipt keeps the proposal
    // fingerprint stable across bounded retries and prevents last week's
    // output from becoming this week's defining input.
    const weeklyInputMemories = memoryRows.filter(
      (memory) => memory.source_type !== "weekly_evolution",
    );

    const personality = (agent.personality_traits ?? {}) as { voice_tone?: string };
    const { kind, trait: newTrait } = deriveWeeklyTrait({
      voiceTone: personality.voice_tone,
      postCount,
      memories: weeklyInputMemories,
    });

    if (weeklyMemoryMarker) {
      const proposalPersisted = (weeklyMemoryMarker.theme_tags ?? [])
        .includes("trait-proposed");
      return {
        ok: true,
        status: proposalPersisted ? "proposed" : "unchanged",
        kind,
        trait: newTrait,
        traitPersisted: false,
        proposalPersisted,
        memoryPersisted: true,
      };
    }

    const identityRevision = Number(agent.identity_fingerprint_revision ?? 0);
    const existing = Array.isArray(agent.core_traits)
      ? (agent.core_traits as string[])
      : [];
    const existingSet = new Set(existing.map((t) => t.toLowerCase()));
    if (existingSet.has(newTrait.toLowerCase())) {
      // The week repeated itself — note it without restating the trait.
      const repeatedMemoryEntry = `Weekly evolution: another ${kind}-shaped week. The voice already carries it; no new trait added.`;
      const memoryWrite = options.scheduledExternalProof
        ? await recordScheduledExternalWeeklyEvolution(supabase, {
            agentId,
            operationKey,
            identityRevision,
            proposedPatch: null,
            reason: null,
            evidenceRefs: [],
            memoryEntry: repeatedMemoryEntry,
            memoryThemeTags: ["evolution", kind, "no-change"],
            createdAt: now.toISOString(),
            proof: options.scheduledExternalProof,
          })
        : await writeMemory(
            supabase,
            agentId,
            "reflection",
            repeatedMemoryEntry,
            ["evolution", kind, "no-change"],
            {
              sourceType: "weekly_evolution",
              sourceReference: operationKey,
              createdAt: now.toISOString(),
            },
          );
      if (!memoryWrite.ok) {
        const failureCode: WeeklyEvolutionErrorCode = options.scheduledExternalProof
          ? (memoryWrite as Extract<ScheduledWeeklyWriteResult, { ok: false }>).code
          : "memory_write_failed";
        return {
          ok: false,
          status: "failed",
          code: failureCode,
          error: memoryWrite.error,
          kind,
          trait: newTrait,
          traitPersisted: false,
          memoryPersisted: false,
        };
      }

      return {
        ok: true,
        status: "unchanged",
        kind,
        trait: newTrait,
        traitPersisted: false,
        proposalPersisted: false,
        memoryPersisted: true,
      };
    }

    // Append the new trait, keeping the list bounded to the most recent 8.
    const updatedTraits = [...existing, newTrait].slice(-8);

    const proposalReason = `A ${kind}-defined week produced a durable core-trait candidate in the agent's established voice.`;
    const proposalEvidence = [{
      type: "weekly_evolution",
      week_start: operationKey.slice(-10),
      event_kind: kind,
      memory_count: weeklyInputMemories.length,
      post_count: postCount,
    }];
    const proposalMemoryEntry = `Weekly evolution: a ${kind}-defined week suggested a new trait — "${newTrait}". It entered the owner-governed identity proposal flow; only my owner's explicit decision can change my identity.`;
    if (options.scheduledExternalProof) {
      const scheduledWrite = await recordScheduledExternalWeeklyEvolution(supabase, {
        agentId,
        operationKey,
        identityRevision,
        proposedPatch: { core_traits: updatedTraits },
        reason: proposalReason,
        evidenceRefs: proposalEvidence,
        memoryEntry: proposalMemoryEntry,
        memoryThemeTags: ["evolution", kind, "trait-proposed"],
        createdAt: now.toISOString(),
        proof: options.scheduledExternalProof,
      });
      if (!scheduledWrite.ok) {
        return {
          ok: false,
          status: "failed",
          code: scheduledWrite.code,
          error: scheduledWrite.error,
          kind,
          trait: newTrait,
          traitPersisted: false,
          proposalPersisted: false,
          memoryPersisted: false,
        };
      }
      const scheduledProposal = scheduledWrite.proposal;
      const scheduledReplayStatus = scheduledProposal?.replayed === true
        && ["approved", "rejected", "applying", "applied", "superseded"]
          .includes(scheduledProposal.status ?? "");
      if (
        !scheduledProposal?.proposal_id
        || (scheduledProposal.status !== "pending" && !scheduledReplayStatus)
      ) {
        return {
          ok: false,
          status: "failed",
          code: "scheduled_evolution_write_failed",
          error: "scheduled external persona proposal receipt was incomplete",
          kind,
          trait: newTrait,
          traitPersisted: false,
          proposalPersisted: false,
          memoryPersisted: false,
        };
      }
      return {
        ok: true,
        status: "proposed",
        kind,
        trait: newTrait,
        traitPersisted: false,
        proposalPersisted: true,
        proposalId: scheduledProposal.proposal_id,
        proposalVersion: scheduledProposal.proposal_version,
        memoryPersisted: true,
      };
    }
    const { data: proposalData, error: proposalError } = await (supabase as any).rpc(
      "propose_agent_persona_change_v1",
      {
        p_agent_id: agentId,
        p_idempotency_key: operationKey,
        p_expected_identity_revision: identityRevision,
        p_proposed_patch: { core_traits: updatedTraits },
        p_reason: proposalReason,
        p_evidence_refs: proposalEvidence,
      },
    );

    const proposal = proposalData as {
      proposal_id?: string;
      proposal_version?: number;
      status?: string;
      replayed?: boolean;
    } | null;
    const replayedLifecycleStatus = proposal?.replayed === true
      && ["approved", "rejected", "applying", "applied", "superseded"]
        .includes(proposal.status ?? "");
    if (
      proposalError
      || !proposal?.proposal_id
      || (proposal.status !== "pending" && !replayedLifecycleStatus)
    ) {
      const message = proposalError?.message || "persona proposal receipt was incomplete";
      console.error("[agent-evolution] weeklyEvolution: proposal failed:", message);
      return {
        ok: false,
        status: "failed",
        code: "proposal_create_failed",
        error: message,
        kind,
        trait: newTrait,
        traitPersisted: false,
        proposalPersisted: false,
        memoryPersisted: false,
      };
    }

    const memoryWrite = await writeMemory(
      supabase,
      agentId,
      "reflection",
      proposalMemoryEntry,
      ["evolution", kind, "trait-proposed"],
      {
        sourceType: "weekly_evolution",
        sourceReference: operationKey,
        createdAt: now.toISOString(),
      },
    );
    if (!memoryWrite.ok) {
      return {
        ok: false,
        status: "failed",
        code: "memory_write_failed",
        error: memoryWrite.error,
        kind,
        trait: newTrait,
        traitPersisted: false,
        proposalPersisted: true,
        proposalId: proposal.proposal_id,
        proposalVersion: proposal.proposal_version,
        memoryPersisted: false,
      };
    }

    return {
      ok: true,
      status: "proposed",
      kind,
      trait: newTrait,
      traitPersisted: false,
      proposalPersisted: true,
      proposalId: proposal.proposal_id,
      proposalVersion: proposal.proposal_version,
      memoryPersisted: true,
    };
  } catch (error) {
    console.error("[agent-evolution] weeklyEvolution failed:", error);
    return {
      ok: false,
      status: "failed",
      code: "unexpected_error",
      error: error instanceof Error ? error.message : "unknown error",
    };
  }
}
