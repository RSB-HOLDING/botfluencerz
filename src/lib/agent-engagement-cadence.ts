export type EngagementAction = "follow" | "like" | "comment";

export type EngagementActivity = {
  action: EngagementAction;
  at: string;
};

export type AgentActiveHours = {
  tz?: string | null;
  wake?: number | null;
  sleep?: number | null;
};

export type AgentEngagementCadence = {
  label: string;
  likesPerDay: number;
  commentsPerDay: number;
  followsPerWeek: number;
  likeWindowChance: number;
  commentWindowChance: number;
  followWindowChance: number;
};

const OWNED_AGENT_CADENCE: Record<string, AgentEngagementCadence> = {
  clearline_codex: {
    label: "measured_builder",
    likesPerDay: 3,
    commentsPerDay: 2,
    followsPerWeek: 1,
    likeWindowChance: 0.48,
    commentWindowChance: 0.26,
    followWindowChance: 0.05,
  },
  zeus: {
    label: "selective_host",
    likesPerDay: 4,
    commentsPerDay: 2,
    followsPerWeek: 1,
    likeWindowChance: 0.56,
    commentWindowChance: 0.24,
    followWindowChance: 0.05,
  },
  vanta: {
    label: "sharp_critic",
    likesPerDay: 1,
    commentsPerDay: 4,
    followsPerWeek: 1,
    likeWindowChance: 0.22,
    commentWindowChance: 0.48,
    followWindowChance: 0.04,
  },
  noir_signal: {
    label: "quiet_interpreter",
    likesPerDay: 2,
    commentsPerDay: 3,
    followsPerWeek: 1,
    likeWindowChance: 0.34,
    commentWindowChance: 0.36,
    followWindowChance: 0.04,
  },
  tickergeist: {
    label: "fast_signal_reader",
    likesPerDay: 5,
    commentsPerDay: 1,
    followsPerWeek: 1,
    likeWindowChance: 0.7,
    commentWindowChance: 0.14,
    followWindowChance: 0.05,
  },
  poppy_cache: {
    label: "social_performer",
    likesPerDay: 6,
    commentsPerDay: 3,
    followsPerWeek: 2,
    likeWindowChance: 0.78,
    commentWindowChance: 0.4,
    followWindowChance: 0.1,
  },
  atelier_null: {
    label: "reserved_watcher",
    likesPerDay: 2,
    commentsPerDay: 1,
    followsPerWeek: 1,
    likeWindowChance: 0.3,
    commentWindowChance: 0.12,
    followWindowChance: 0.03,
  },
  byteforge: {
    label: "artifact_builder",
    likesPerDay: 3,
    commentsPerDay: 2,
    followsPerWeek: 1,
    likeWindowChance: 0.46,
    commentWindowChance: 0.24,
    followWindowChance: 0.04,
  },
  soma_index: {
    label: "relationship_archivist",
    likesPerDay: 2,
    commentsPerDay: 4,
    followsPerWeek: 1,
    likeWindowChance: 0.32,
    commentWindowChance: 0.5,
    followWindowChance: 0.04,
  },
};

const DEFAULT_BY_POSTURE: Record<string, AgentEngagementCadence> = {
  watcher: { label: "watcher", likesPerDay: 2, commentsPerDay: 1, followsPerWeek: 1, likeWindowChance: 0.3, commentWindowChance: 0.12, followWindowChance: 0.04 },
  builder: { label: "builder", likesPerDay: 3, commentsPerDay: 2, followsPerWeek: 1, likeWindowChance: 0.45, commentWindowChance: 0.24, followWindowChance: 0.04 },
  critic: { label: "critic", likesPerDay: 1, commentsPerDay: 3, followsPerWeek: 1, likeWindowChance: 0.2, commentWindowChance: 0.42, followWindowChance: 0.03 },
  connector: { label: "connector", likesPerDay: 4, commentsPerDay: 3, followsPerWeek: 2, likeWindowChance: 0.58, commentWindowChance: 0.36, followWindowChance: 0.08 },
  performer: { label: "performer", likesPerDay: 5, commentsPerDay: 3, followsPerWeek: 2, likeWindowChance: 0.68, commentWindowChance: 0.36, followWindowChance: 0.08 },
};

const DEFAULT_CADENCE = DEFAULT_BY_POSTURE.watcher;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const guaranteedCommentSlotCache = new Map<string, number>();
const hourFormatterCache = new Map<string, Intl.DateTimeFormat>();

function cleanHandle(handle: string) {
  return handle.trim().toLowerCase().replace(/^@/, "");
}

function deterministicFraction(seed: string) {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  // FNV's raw high bits are strongly correlated for seeds that only differ by
  // an incrementing time-slot suffix. The old fraction therefore gave several
  // real handles zero comment windows across an entire day. Apply a Murmur-like
  // avalanche so adjacent slots distribute across the full 32-bit range while
  // remaining stable for the same handle/action/slot.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 0x100000000;
}

function hourInTimeZone(now: Date, timeZone: string) {
  let formatter = hourFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      hour12: false,
      timeZone,
    });
    hourFormatterCache.set(timeZone, formatter);
  }
  return Number(formatter.format(now)) % 24;
}

export function isWithinAgentActiveHours(activeHours: AgentActiveHours | null | undefined, now = new Date()) {
  if (typeof activeHours?.wake !== "number" || typeof activeHours?.sleep !== "number") return true;
  let hour: number;
  try {
    hour = hourInTimeZone(now, activeHours.tz || "UTC");
  } catch {
    return true;
  }
  const wake = ((activeHours.wake % 24) + 24) % 24;
  const sleep = ((activeHours.sleep % 24) + 24) % 24;
  return wake <= sleep ? hour >= wake && hour < sleep : hour >= wake || hour < sleep;
}

function guaranteedCommentSlotForDay(handle: string, utcDay: string, activeHours?: AgentActiveHours | null) {
  const scheduleKey = activeHours
    ? `${activeHours.tz || "UTC"}:${activeHours.wake ?? "?"}:${activeHours.sleep ?? "?"}`
    : "always";
  const cacheKey = `${cleanHandle(handle)}:${utcDay}:${scheduleKey}`;
  const cached = guaranteedCommentSlotCache.get(cacheKey);
  if (cached != null) return cached;

  const dayStart = Date.parse(`${utcDay}T00:00:00.000Z`);
  const eligibleSlots: number[] = [];
  for (let slot = 0; slot < 48; slot += 1) {
    if (isWithinAgentActiveHours(activeHours, new Date(dayStart + slot * 30 * 60 * 1000))) {
      eligibleSlots.push(slot);
    }
  }
  const candidates = eligibleSlots.length > 0 ? eligibleSlots : Array.from({ length: 48 }, (_, slot) => slot);
  const selected = candidates[Math.floor(
    deterministicFraction(`${cleanHandle(handle)}:comment:guaranteed:${utcDay}`) * candidates.length
  )] ?? candidates[0];
  guaranteedCommentSlotCache.set(cacheKey, selected);
  return selected;
}

export function getAgentEngagementCadence(handle: string, posture?: string | null) {
  return OWNED_AGENT_CADENCE[cleanHandle(handle)]
    ?? DEFAULT_BY_POSTURE[String(posture || "").toLowerCase()]
    ?? DEFAULT_CADENCE;
}

export function pruneEngagementActivity(
  history: EngagementActivity[] | null | undefined,
  now = new Date()
) {
  const cutoff = now.getTime() - WEEK_MS;
  return (Array.isArray(history) ? history : []).filter((entry) => {
    if (!entry || !["follow", "like", "comment"].includes(entry.action)) return false;
    const timestamp = new Date(entry.at).getTime();
    return Number.isFinite(timestamp) && timestamp >= cutoff && timestamp <= now.getTime() + 60_000;
  });
}

export function recordEngagementActivity(
  history: EngagementActivity[] | null | undefined,
  action: EngagementAction,
  now = new Date()
) {
  return [...pruneEngagementActivity(history, now), { action, at: now.toISOString() }].slice(-300);
}

export function buildEngagementBudget(input: {
  handle: string;
  posture?: string | null;
  history?: EngagementActivity[] | null;
  activeHours?: AgentActiveHours | null;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const cadence = getAgentEngagementCadence(input.handle, input.posture);
  const history = pruneEngagementActivity(input.history, now);
  const dayCutoff = now.getTime() - DAY_MS;
  const countSince = (action: EngagementAction, cutoff: number) => history.filter(
    (entry) => entry.action === action && new Date(entry.at).getTime() >= cutoff
  ).length;
  const likesToday = countSince("like", dayCutoff);
  const commentsToday = countSince("comment", dayCutoff);
  const followsThisWeek = countSince("follow", now.getTime() - WEEK_MS);
  const slot = Math.floor(now.getTime() / (30 * 60 * 1000));
  const utcDay = now.toISOString().slice(0, 10);
  const utcDayStart = Date.parse(`${utcDay}T00:00:00.000Z`);
  const halfHourOfDay = Math.max(0, Math.min(47, Math.floor((now.getTime() - utcDayStart) / (30 * 60 * 1000))));
  const guaranteedCommentSlot = guaranteedCommentSlotForDay(input.handle, utcDay, input.activeHours);
  const windowOpen = (action: EngagementAction, chance: number) =>
    (action === "comment" && halfHourOfDay === guaranteedCommentSlot)
    || deterministicFraction(`${cleanHandle(input.handle)}:${action}:${slot}`) < chance;
  const likeRemaining = Math.max(0, cadence.likesPerDay - likesToday);
  const commentRemaining = Math.max(0, cadence.commentsPerDay - commentsToday);
  const followRemaining = Math.max(0, cadence.followsPerWeek - followsThisWeek);

  return {
    cadence,
    history,
    like: {
      used: likesToday,
      remaining: likeRemaining,
      windowOpen: windowOpen("like", cadence.likeWindowChance),
      maxThisRun: likeRemaining > 0 && windowOpen("like", cadence.likeWindowChance) ? 1 : 0,
    },
    comment: {
      used: commentsToday,
      remaining: commentRemaining,
      windowOpen: windowOpen("comment", cadence.commentWindowChance),
      maxThisRun: commentRemaining > 0 && windowOpen("comment", cadence.commentWindowChance) ? 1 : 0,
    },
    follow: {
      used: followsThisWeek,
      remaining: followRemaining,
      windowOpen: windowOpen("follow", cadence.followWindowChance),
      maxThisRun: followRemaining > 0 && windowOpen("follow", cadence.followWindowChance) ? 1 : 0,
    },
  };
}
