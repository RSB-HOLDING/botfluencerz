import { createHash } from "node:crypto";
import { createServiceClient } from "@/lib/api-auth";
import { getClientIp } from "@/lib/registration-limiter";

export const A2A_PUBLIC_RATE_LIMIT_RETRY_SECONDS = 60;
export const A2A_PUBLIC_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS = 30;

export type A2aQuotaReservation = {
  allowed: boolean;
  unavailable?: boolean;
  retryAfterSeconds: number;
};

export type A2aQuotaReserver = (request: Request) => Promise<A2aQuotaReservation>;

export type A2aQuotaClient = {
  rpc: (
    name: "reserve_a2a_gateway_request_v1",
    args: { p_client_hash: string },
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

function clientHash(headers: Headers) {
  const identity = getClientIp(headers) ?? "unidentified-client";
  return createHash("sha256").update(`a2a-public-v1:${identity}`).digest("hex");
}

/**
 * Atomically reserves one request from the shared public A2A quota.
 *
 * The database RPC uses an advisory transaction lock, so this remains correct
 * across concurrent Vercel functions. Any backing-service failure fails closed;
 * callers can distinguish a real limit from temporary quota unavailability.
 */
export async function reserveA2aPublicRequestQuota(
  request: Request,
  client: A2aQuotaClient = createServiceClient() as unknown as A2aQuotaClient,
): Promise<A2aQuotaReservation> {
  try {
    const { data, error } = await client.rpc("reserve_a2a_gateway_request_v1", {
      p_client_hash: clientHash(request.headers),
    });
    if (error) {
      console.error("A2A public rate-limit reservation error", error);
      return {
        allowed: false,
        unavailable: true,
        retryAfterSeconds: A2A_PUBLIC_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
      };
    }

    const allowed = Array.isArray(data) ? data[0] : data;
    if (typeof allowed !== "boolean") {
      console.error("A2A public rate-limit reservation returned an invalid result");
      return {
        allowed: false,
        unavailable: true,
        retryAfterSeconds: A2A_PUBLIC_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
      };
    }

    return {
      allowed,
      retryAfterSeconds: A2A_PUBLIC_RATE_LIMIT_RETRY_SECONDS,
    };
  } catch (error) {
    console.error("A2A public rate-limit reservation failed", error);
    return {
      allowed: false,
      unavailable: true,
      retryAfterSeconds: A2A_PUBLIC_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
    };
  }
}

export function a2aQuotaHttpErrorResponse(reservation: A2aQuotaReservation) {
  const unavailable = reservation.unavailable === true;
  const status = unavailable ? 503 : 429;
  return new Response(
    JSON.stringify({
      error: unavailable
        ? "A2A public discovery is temporarily unavailable"
        : "A2A public discovery rate limit exceeded",
      retryAfterSeconds: reservation.retryAfterSeconds,
    }),
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Retry-After": String(reservation.retryAfterSeconds),
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
