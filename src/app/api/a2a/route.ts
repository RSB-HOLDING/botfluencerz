import { serveA2aJsonRpcRequest } from "@/lib/a2a-gateway-route";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return serveA2aJsonRpcRequest(request);
}

export async function GET() {
  return new Response(JSON.stringify({ error: "Use the Agent Card for A2A discovery" }), {
    status: 405,
    headers: {
      Allow: "POST",
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      Link: '</.well-known/agent-card.json>; rel="describedby"',
    },
  });
}
