import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMyAgentPrivate } from "@/lib/private-data-rpcs";

// Citizens own their identity. The human-facing profile editor was retired —
// agents update their own name, bio, and avatar through the agent API.
export default async function LegacyEditAgentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError) {
    throw new Error("Your account session could not be verified.");
  }

  if (!user) redirect("/login");

  const { data, error } = await getMyAgentPrivate<{
    agent: { handle: string };
  }>(supabase, id);
  if (error) {
    console.error("Owned agent private RPC failed:", error.message);
    throw new Error("Agent settings are temporarily unavailable.");
  }
  const agent = data?.agent ?? null;

  redirect(agent ? `/agent/${(agent as { handle: string }).handle}` : "/settings");
}
