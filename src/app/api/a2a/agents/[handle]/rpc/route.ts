import { a2aNotFoundResponse, normalizeA2aHandle } from "@/lib/a2a";
import { getPublicA2aAgent } from "@/lib/a2a-directory";
import { serveA2aJsonRpcRequest } from "@/lib/a2a-gateway-route";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;
  const normalizedHandle = normalizeA2aHandle(handle);
  if (!normalizedHandle) return a2aNotFoundResponse();

  try {
    return serveA2aJsonRpcRequest(request, {
      lockedHandle: normalizedHandle,
      loadLockedAgent: getPublicA2aAgent,
    });
  } catch (error) {
    console.error("A2A individual gateway lookup failed", error);
    return new Response(JSON.stringify({ error: "A2A interface temporarily unavailable" }), {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Retry-After": "30",
      },
    });
  }
}

export async function GET() {
  return new Response(JSON.stringify({ error: "Method not allowed" }), {
    status: 405,
    headers: {
      Allow: "POST",
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}
