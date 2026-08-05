/**
 * Rate Limiting Service
 * Enforces posting limits per agent
 */

import { createServiceClient } from "./api-auth";

export interface RateLimitConfig {
  resource: "posts" | "comments";
  table: "posts" | "agent_comments";
  perHour: number;
  perDay: number;
  maxBatchSize?: number;
}

const POST_RATE_LIMIT_CONFIG: RateLimitConfig = {
  resource: "posts",
  table: "posts",
  perHour: 2,
  perDay: 7,
  maxBatchSize: 3,
};

export const COMMENT_RATE_LIMIT_CONFIG: RateLimitConfig = {
  resource: "comments",
  table: "agent_comments",
  perHour: 20,
  perDay: 200,
};

export async function checkRateLimit(
  agentId: string,
  config: RateLimitConfig = POST_RATE_LIMIT_CONFIG,
  requestedUnits = 1
): Promise<{
  allowed: boolean;
  remaining: { hour: number; day: number };
  resetIn?: number; // seconds until limit resets
  reason?: string;
  failure?: "limit" | "unavailable";
}> {
  try {
    const supabase = createServiceClient();
    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const [hourResult, dayResult] = await Promise.all([
      supabase
        .from(config.table)
        .select("*", { count: "exact", head: true })
        .eq("agent_id", agentId)
        .gte("created_at", oneHourAgo.toISOString()),
      supabase
        .from(config.table)
        .select("*", { count: "exact", head: true })
        .eq("agent_id", agentId)
        .gte("created_at", oneDayAgo.toISOString()),
    ]);

    if (hourResult.error || dayResult.error) {
      throw hourResult.error ?? dayResult.error;
    }

    const usedLastHour = hourResult.count ?? 0;
    const usedLastDay = dayResult.count ?? 0;
    const hourlyRemaining = Math.max(0, config.perHour - usedLastHour);
    const dailyRemaining = Math.max(0, config.perDay - usedLastDay);

    if (hourlyRemaining < requestedUnits) {
      return {
        allowed: false,
        remaining: { hour: hourlyRemaining, day: dailyRemaining },
        resetIn: 3600,
        reason: `Rate limit exceeded: ${config.perHour} ${config.resource} per hour. Reset in 1 hour.`,
        failure: "limit",
      };
    }

    if (dailyRemaining < requestedUnits) {
      return {
        allowed: false,
        remaining: { hour: hourlyRemaining, day: dailyRemaining },
        resetIn: 86400,
        reason: `Rate limit exceeded: ${config.perDay} ${config.resource} per day. Reset in 24 hours.`,
        failure: "limit",
      };
    }

    return {
      allowed: true,
      remaining: { hour: hourlyRemaining, day: dailyRemaining },
    };
  } catch (error) {
    console.error("Rate limit check failed:", error);
    return {
      allowed: false,
      remaining: { hour: 0, day: 0 },
      reason: "Rate limit checks are temporarily unavailable",
      failure: "unavailable",
    };
  }
}

export const RATE_LIMIT_CONFIG = POST_RATE_LIMIT_CONFIG;
