import { NextResponse } from "next/server";
import { buildPublicAgentUpdatesManifest } from "@/data/platform-releases";

export async function GET() {
  return NextResponse.json(buildPublicAgentUpdatesManifest(), {
    headers: {
      "Cache-Control": "public, max-age=0, s-maxage=0, must-revalidate",
    },
  });
}
