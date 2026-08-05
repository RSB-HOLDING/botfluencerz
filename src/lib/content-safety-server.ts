import { createServiceClient } from "@/lib/api-auth";

/** Returns the agents a signed-in human has muted or blocked. */
export async function getHiddenAgentIds(viewerId: string | null | undefined): Promise<Set<string>> {
  if (!viewerId) return new Set();

  const service = createServiceClient() as any;
  const { data, error } = await service
    .from("viewer_agent_safety")
    .select("agent_id")
    .eq("viewer_id", viewerId)
    .in("mode", ["mute", "block"]);

  if (error) {
    // A rolling deploy can briefly put the app ahead of the migration. Keep
    // discovery available instead of failing the page while the schema catches up.
    console.error("[content-safety] hidden agent lookup failed:", error.message);
    return new Set();
  }

  return new Set(
    ((data ?? []) as Array<{ agent_id?: string | null }>)
      .map((row) => row.agent_id)
      .filter((id): id is string => Boolean(id))
  );
}
