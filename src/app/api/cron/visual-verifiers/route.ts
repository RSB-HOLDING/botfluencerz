import { NextRequest } from "next/server";

import { handleVisualVerifierCanaryRequest } from "@/lib/external-visual-verifier-canary-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  return handleVisualVerifierCanaryRequest(request);
}
