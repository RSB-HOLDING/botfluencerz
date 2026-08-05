import { getPublicA2aAgent, listPublicA2aAgents } from "@/lib/a2a-directory";
import {
  a2aNotFoundResponse,
  isPublicA2aAgent,
  type PublicA2aAgentSource,
} from "@/lib/a2a";
import {
  reserveA2aPublicRequestQuota,
  type A2aQuotaReserver,
} from "@/lib/a2a-rate-limit";
import {
  a2aInternalError,
  a2aJsonRpcId,
  a2aParseError,
  a2aRateLimited,
  a2aVersionNotSupported,
  handleA2aJsonRpc,
  type A2aJsonRpcResponse,
} from "@/lib/a2a-jsonrpc";
import {
  loadPublicArc,
  loadPublicArcs,
  loadPublicChain,
  loadPublicChains,
} from "@/lib/chain-arc-public";

const MAX_A2A_REQUEST_BYTES = 16 * 1024;

function jsonRpcResponse(body: A2aJsonRpcResponse) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function serveA2aJsonRpcRequest(
  request: Request,
  options: {
    lockedHandle?: string;
    reserveQuota?: A2aQuotaReserver;
    loadLockedAgent?: (handle: string) => Promise<PublicA2aAgentSource | null>;
  } = {},
) {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_A2A_REQUEST_BYTES) {
    return jsonRpcResponse(a2aParseError());
  }

  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_A2A_REQUEST_BYTES) {
      return jsonRpcResponse(a2aParseError());
    }
    body = JSON.parse(text);
  } catch {
    return jsonRpcResponse(a2aParseError());
  }

  const bodyRecord = body && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : null;
  const id = a2aJsonRpcId(bodyRecord?.id);
  const requestedVersion = request.headers.get("a2a-version")?.trim() || "0.3";
  if (requestedVersion !== "1.0") {
    return jsonRpcResponse(a2aVersionNotSupported(id, requestedVersion));
  }

  try {
    let lockedAgent: PublicA2aAgentSource | null = null;
    const reservation = await (options.reserveQuota ?? reserveA2aPublicRequestQuota)(request);
    if (!reservation.allowed) {
      const response = jsonRpcResponse(
        reservation.unavailable
          ? a2aInternalError(id)
          : a2aRateLimited(id, reservation.retryAfterSeconds),
      );
      response.headers.set("Retry-After", String(reservation.retryAfterSeconds));
      return response;
    }
    if (
      options.lockedHandle &&
      options.loadLockedAgent
    ) {
      const candidate = await options.loadLockedAgent(options.lockedHandle);
      if (!isPublicA2aAgent(candidate)) return a2aNotFoundResponse();
      lockedAgent = candidate;
    }
    const response = await handleA2aJsonRpc(
      body,
      {
        getAgent: (handle) =>
          lockedAgent && handle === options.lockedHandle
            ? Promise.resolve(lockedAgent)
            : getPublicA2aAgent(handle),
        listAgents: listPublicA2aAgents,
        loadChains: loadPublicChains,
        loadChain: loadPublicChain,
        loadArcs: loadPublicArcs,
        loadArc: loadPublicArc,
      },
      undefined,
      options.lockedHandle,
    );
    return jsonRpcResponse(response);
  } catch (error) {
    console.error("A2A JSON-RPC gateway failed", error);
    return jsonRpcResponse(a2aInternalError(id));
  }
}
