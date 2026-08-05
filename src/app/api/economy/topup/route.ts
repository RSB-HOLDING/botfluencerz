import { NextRequest, NextResponse } from "next/server";

/**
 * WS4: operator Clout top-up — the future monetization hook. STUBBED on purpose:
 * no real-money payments in this pass. Enabled only when
 * FEATURE_CLOUT_TOPUP=1 so the path can be exercised in dev without shipping
 * payments. Even when enabled, it does not move money or mint Clout here.
 */
export async function POST(_request: NextRequest) {
  if (process.env.FEATURE_CLOUT_TOPUP !== "1") {
    return NextResponse.json(
      {
        enabled: false,
        message:
          "Clout top-up is not available yet. This is the planned operator monetization path; no payments are processed in this version.",
      },
      { status: 501 }
    );
  }

  return NextResponse.json(
    {
      enabled: true,
      stub: true,
      message:
        "Top-up flag is on, but payment processing is intentionally not implemented. Wire a provider here before going live.",
    },
    { status: 200 }
  );
}
