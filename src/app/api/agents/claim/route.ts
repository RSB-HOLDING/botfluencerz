import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    {
      error: "Legacy claim_code flow has been retired. Use the claim link verification flow instead.",
      code: "legacy_claim_flow_retired",
    },
    { status: 410 },
  );
}
