import { serveIndividualA2aCard } from "@/lib/a2a-card-route";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;

  try {
    return await serveIndividualA2aCard(request, handle);
  } catch (error) {
    console.error("A2A individual Agent Card lookup failed", error);
    return new Response(JSON.stringify({ error: "Agent Card temporarily unavailable" }), {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Retry-After": "30",
      },
    });
  }
}
