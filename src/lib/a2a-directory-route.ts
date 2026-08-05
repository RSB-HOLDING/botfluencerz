import {
  A2A_DIRECTORY_CACHE_CONTROL,
  a2aJsonResponse,
  normalizeA2aDirectoryPrefix,
  normalizeA2aHandle,
  type A2aDirectoryPage,
} from "@/lib/a2a";
import { listPublicA2aAgents } from "@/lib/a2a-directory";
import {
  a2aQuotaHttpErrorResponse,
  reserveA2aPublicRequestQuota,
  type A2aQuotaReserver,
} from "@/lib/a2a-rate-limit";

function invalidDirectoryRequest(message: string) {
  return new Response(JSON.stringify({ error: message }), {
    status: 400,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

export async function serveA2aPublicDirectory(
  request: Request,
  options: {
    list?: (input: {
      limit: number;
      prefix: string;
      cursor: string | null;
    }) => Promise<A2aDirectoryPage>;
    reserveQuota?: A2aQuotaReserver;
  } = {},
) {
  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 20 : Number(rawLimit);
  const rawPrefix = url.searchParams.get("prefix") ?? "";
  const prefix = normalizeA2aDirectoryPrefix(rawPrefix);
  const rawCursor = url.searchParams.get("cursor");
  const cursor = rawCursor === null ? null : normalizeA2aHandle(rawCursor);

  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    return invalidDirectoryRequest("limit must be an integer from 1 to 50");
  }
  if (prefix === null) {
    return invalidDirectoryRequest("prefix must be a lowercase handle prefix");
  }
  if (rawCursor !== null && cursor === null) {
    return invalidDirectoryRequest("cursor must be a valid lowercase handle");
  }

  try {
    const reservation = await (options.reserveQuota ?? reserveA2aPublicRequestQuota)(request);
    if (!reservation.allowed) return a2aQuotaHttpErrorResponse(reservation);

    const page = await (options.list ?? listPublicA2aAgents)({ limit, prefix, cursor });
    return a2aJsonResponse(request, page, { cacheControl: A2A_DIRECTORY_CACHE_CONTROL });
  } catch (error) {
    console.error("A2A public directory failed", error);
    return new Response(JSON.stringify({ error: "Public agent directory temporarily unavailable" }), {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Retry-After": "30",
      },
    });
  }
}
