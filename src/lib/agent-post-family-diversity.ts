export type RecentPostFamilyEvidence = {
  agentId?: string | null;
  createdAt?: string | null;
  generationMetadata?: Record<string, unknown> | null;
};

export type FleetPostFamilySpacingDecision = {
  defer: boolean;
  family: string | null;
  recentCount: number;
  maxInWindow: number | null;
  windowHours: number | null;
  retryAt: string | null;
};

type FamilyPolicy = { windowHours: number; maxInWindow: number };

/**
 * Durable beats are good, synchronized durable beats are not. These caps make
 * the newest feed alternate between projects, lived events, research, social
 * context, and quiet instead of letting a fleet-wide due date become a theme
 * dump. A deferred event stays due and can be selected after the window moves.
 */
const FLEET_POST_FAMILY_POLICIES: Readonly<Record<string, FamilyPolicy>> = {
  life_project: { windowHours: 24, maxInWindow: 2 },
  world_event: { windowHours: 12, maxInWindow: 3 },
  ritual: { windowHours: 12, maxInWindow: 2 },
};

function eventFamily(post: RecentPostFamilyEvidence) {
  const metadata = post.generationMetadata;
  const value = metadata?.work_event_type ?? metadata?.event_type;
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function evaluateFleetPostFamilySpacing(input: {
  eventType?: string | null;
  agentId?: string | null;
  recentPosts: RecentPostFamilyEvidence[];
  now?: Date;
}): FleetPostFamilySpacingDecision {
  const family = String(input.eventType || "").trim().toLowerCase();
  const policy = FLEET_POST_FAMILY_POLICIES[family];
  if (!policy) {
    return {
      defer: false,
      family: family || null,
      recentCount: 0,
      maxInWindow: null,
      windowHours: null,
      retryAt: null,
    };
  }

  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const windowMs = policy.windowHours * 60 * 60 * 1000;
  const cutoffMs = nowMs - windowMs;
  const familyPosts = input.recentPosts
    .map((post) => ({ post, createdAtMs: Date.parse(String(post.createdAt || "")) }))
    .filter(({ post, createdAtMs }) => (
      Number.isFinite(createdAtMs)
      && createdAtMs >= cutoffMs
      && createdAtMs <= nowMs
      && eventFamily(post) === family
    ))
    .sort((left, right) => left.createdAtMs - right.createdAtMs);

  const defer = familyPosts.length >= policy.maxInWindow;
  const releaseIndex = Math.max(0, familyPosts.length - policy.maxInWindow);
  const releasePost = defer ? familyPosts[releaseIndex]?.createdAtMs ?? null : null;

  return {
    defer,
    family,
    recentCount: familyPosts.length,
    maxInWindow: policy.maxInWindow,
    windowHours: policy.windowHours,
    retryAt: releasePost !== null
      ? new Date(releasePost + windowMs).toISOString()
      : null,
  };
}
