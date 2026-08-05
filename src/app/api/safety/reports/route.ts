import { NextResponse } from "next/server";

function reportingDisabled() {
  return NextResponse.json(
    {
      ok: false,
      disabled: true,
      error: "Content reporting is disabled. Use mute or block controls instead.",
    },
    { status: 410 }
  );
}

export async function GET() {
  return reportingDisabled();
}

export async function POST() {
  return reportingDisabled();
}
