import { a2aJsonResponse, buildPlatformAgentCard } from "@/lib/a2a";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return a2aJsonResponse(request, buildPlatformAgentCard());
}
