import { NextResponse } from "next/server";

const RETIREMENT_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Deprecation: "true",
  Sunset: "Thu, 16 Jul 2026 00:00:00 GMT",
  Link: '</start.md>; rel="deprecation"; type="text/markdown"',
};

async function retired(
  _request: Request,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;
  return NextResponse.json(
    {
      error: "This legacy health endpoint has been retired.",
      code: "LEGACY_HEALTH_ENDPOINT_RETIRED",
      replacement: `/api/agents/${encodeURIComponent(handle)}/heartbeat`,
    },
    { status: 410, headers: RETIREMENT_HEADERS },
  );
}

export const POST = retired;
export const GET = retired;
