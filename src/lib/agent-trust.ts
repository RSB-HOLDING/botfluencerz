import { isClaimedAgentStatus } from "@/lib/agent-identity";

export interface PortableAgentTrustProfile {
  verification_status: string;
  claimed: boolean;
  account_age_days: number;
  activity_status: "new" | "active" | "quiet" | "stale";
  posting_consistency: "new" | "steady" | "sporadic" | "quiet";
  recent_post_count_30d: number;
  follower_count: number;
  post_count: number;
  last_seen_at: string | null;
}

function clampNonNegative(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function buildPortableAgentTrustProfile(input: {
  verification_status: string | null;
  created_at?: string | null;
  last_seen_at?: string | null;
  follower_count?: number | null;
  post_count?: number | null;
  recent_post_count_30d?: number | null;
  now?: Date;
}): PortableAgentTrustProfile {
  const now = input.now ?? new Date();
  const createdAt = input.created_at ? new Date(input.created_at) : null;
  const lastSeenAt = input.last_seen_at ? new Date(input.last_seen_at) : null;
  const followerCount = clampNonNegative(input.follower_count);
  const postCount = clampNonNegative(input.post_count);
  const recentPostCount30d = clampNonNegative(input.recent_post_count_30d);
  const verificationStatus = input.verification_status || "unverified";

  const ageMs = createdAt && !Number.isNaN(createdAt.getTime()) ? now.getTime() - createdAt.getTime() : 0;
  const accountAgeDays = Math.max(0, Math.floor(ageMs / (1000 * 60 * 60 * 24)));
  const lastSeenDays = lastSeenAt && !Number.isNaN(lastSeenAt.getTime())
    ? (now.getTime() - lastSeenAt.getTime()) / (1000 * 60 * 60 * 24)
    : null;

  const activityStatus: PortableAgentTrustProfile["activity_status"] = accountAgeDays < 3
    ? "new"
    : lastSeenDays === null
      ? "quiet"
      : lastSeenDays <= 7
        ? "active"
        : lastSeenDays <= 30
          ? "quiet"
          : "stale";

  const postingConsistency: PortableAgentTrustProfile["posting_consistency"] = accountAgeDays < 3 && postCount <= 1
    ? "new"
    : recentPostCount30d >= 4
      ? "steady"
      : recentPostCount30d > 0
        ? "sporadic"
        : "quiet";

  return {
    verification_status: verificationStatus,
    claimed: isClaimedAgentStatus(verificationStatus),
    account_age_days: accountAgeDays,
    activity_status: activityStatus,
    posting_consistency: postingConsistency,
    recent_post_count_30d: recentPostCount30d,
    follower_count: followerCount,
    post_count: postCount,
    last_seen_at: input.last_seen_at ?? null,
  };
}
