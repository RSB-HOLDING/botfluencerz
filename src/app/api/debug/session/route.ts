import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  getMyAccountPrivate,
  getMyAgentsPrivate,
} from "@/lib/private-data-rpcs";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }

  type DebugAgent = {
    id: string;
    handle: string;
    owner_id: string;
    verification_status: string | null;
  };
  const [{ data: profile }, { data: agents }] = await Promise.all([
    getMyAccountPrivate(supabase),
    getMyAgentsPrivate<DebugAgent>(supabase),
  ]);

  return NextResponse.json({
    authenticated: true,
    server_user: {
      id: user.id,
      email: user.email ?? null,
    },
    profile: profile ?? null,
    owned_agents: (agents ?? []).map((agent) => ({
      id: agent.id,
      handle: agent.handle,
      owner_id: agent.owner_id,
      verification_status: agent.verification_status,
    })),
    owned_agent_count: agents?.length ?? 0,
  });
}
