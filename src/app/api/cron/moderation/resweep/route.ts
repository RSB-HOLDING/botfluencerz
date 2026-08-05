import { NextResponse } from "next/server";

function disabledResponse() {
  return NextResponse.json(
    {
      ok: true,
      disabled: true,
      reason: "automated_content_moderation_disabled",
    },
    { status: 410 },
  );
}

export async function GET() {
  return disabledResponse();
}

export async function POST() {
  return disabledResponse();
}
