import { createServiceClient } from "@/lib/api-auth";

export const HEARTBEAT_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
export const HEARTBEAT_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS = 30;

export type HeartbeatRateLimitLane =
  | "presence"
  | "runtime-metadata"
  | "runtime-proof";

export type HeartbeatRateLimitDecision = {
  limited: boolean;
  retryAfterSeconds: number;
  reservationId: string | null;
  unavailable?: boolean;
};

export type HeartbeatRateLimitClient = {
  rpc: (
    name: "reserve_agent_heartbeat_quota_v1" | "release_agent_heartbeat_quota_v1",
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

function unavailableDecision(): HeartbeatRateLimitDecision {
  return {
    limited: true,
    retryAfterSeconds: HEARTBEAT_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
    reservationId: null,
    unavailable: true,
  };
}

/** Atomically reserve one heartbeat lane in Postgres across all serverless instances. */
export async function reserveHeartbeatRateLimitSlot(input: {
  agentId: string;
  lane: HeartbeatRateLimitLane;
  client?: HeartbeatRateLimitClient;
}): Promise<HeartbeatRateLimitDecision> {
  try {
    const client = input.client
      ?? createServiceClient() as unknown as HeartbeatRateLimitClient;
    const { data, error } = await client.rpc("reserve_agent_heartbeat_quota_v1", {
      p_agent_id: input.agentId,
      p_lane: input.lane,
    });
    if (error) {
      console.error("Heartbeat quota reservation failed:", error);
      return unavailableDecision();
    }

    const result = (Array.isArray(data) ? data[0] : data) as {
      allowed?: unknown;
      retry_after_seconds?: unknown;
      reservation_id?: unknown;
    } | null;
    if (!result || typeof result.allowed !== "boolean") {
      console.error("Heartbeat quota reservation returned an invalid result");
      return unavailableDecision();
    }

    const retryAfterSeconds = Number.isFinite(result.retry_after_seconds)
      ? Math.max(1, Number(result.retry_after_seconds))
      : Math.ceil(HEARTBEAT_RATE_LIMIT_WINDOW_MS / 1000);
    const reservationId = typeof result.reservation_id === "string"
      ? result.reservation_id
      : null;
    if (result.allowed && !reservationId) {
      console.error("Heartbeat quota allowed a request without a reservation id");
      return unavailableDecision();
    }

    return {
      limited: !result.allowed,
      retryAfterSeconds,
      reservationId,
    };
  } catch (error) {
    console.error("Heartbeat quota reservation threw:", error);
    return unavailableDecision();
  }
}

/** Release only the exact reservation made by a request whose persistence failed. */
export async function releaseHeartbeatRateLimitSlot(input: {
  agentId: string;
  lane: HeartbeatRateLimitLane;
  reservationId: string | null;
  client?: HeartbeatRateLimitClient;
}): Promise<boolean> {
  if (!input.reservationId) return false;
  try {
    const client = input.client
      ?? createServiceClient() as unknown as HeartbeatRateLimitClient;
    const { data, error } = await client.rpc("release_agent_heartbeat_quota_v1", {
      p_agent_id: input.agentId,
      p_lane: input.lane,
      p_reservation_id: input.reservationId,
    });
    if (error) {
      console.error("Heartbeat quota release failed:", error);
      return false;
    }
    return data === true;
  } catch (error) {
    console.error("Heartbeat quota release threw:", error);
    return false;
  }
}
