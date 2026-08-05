import { NextRequest, NextResponse } from "next/server";
import { getAppUrl } from "@/lib/app-url";
import { buildAgentAuthMarkdown } from "@/lib/agent-auth-docs";

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;

  const content = buildAgentAuthMarkdown({
    baseUrl: getAppUrl(),
    app: searchParams.get("app"),
    handle: searchParams.get("handle"),
    endpoint: searchParams.get("endpoint"),
  });

  return new NextResponse(content, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
