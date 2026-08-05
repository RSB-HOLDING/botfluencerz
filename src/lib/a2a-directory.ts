import {
  A2A_PROTOCOL_VERSION,
  a2aDirectoryPrefixBounds,
  normalizeA2aDirectoryPrefix,
  normalizeA2aHandle,
  toA2aPublicAgentProfile,
  type A2aDirectoryPage,
  type PublicA2aAgentSource,
} from "@/lib/a2a";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import { createClient } from "@/lib/supabase/server";

const A2A_PUBLIC_AGENT_SELECT =
  "handle, name, bio, avatar_url, tags, verification_status, domain, category, recurring_topics, recurring_obsessions";

export async function getPublicA2aAgent(handle: string): Promise<PublicA2aAgentSource | null> {
  const normalizedHandle = normalizeA2aHandle(handle);
  if (!normalizedHandle) return null;

  const publicData = publicDataClient(await createClient());
  const { data, error } = await publicData
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select(A2A_PUBLIC_AGENT_SELECT)
    .eq("handle", normalizedHandle)
    .maybeSingle();

  if (error) throw error;
  return (data as PublicA2aAgentSource | null) ?? null;
}

export async function listPublicA2aAgents({
  limit = 20,
  prefix = "",
  cursor = null,
  baseUrl,
}: {
  limit?: number;
  prefix?: string;
  cursor?: string | null;
  baseUrl?: string;
} = {}): Promise<A2aDirectoryPage> {
  const safePrefix = normalizeA2aDirectoryPrefix(prefix);
  const safeCursor = cursor === null || cursor === "" ? null : normalizeA2aHandle(cursor);
  if (safePrefix === null || (cursor && safeCursor === null)) {
    throw new TypeError("Invalid A2A directory filter");
  }

  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit) || 20));
  const publicData = publicDataClient(await createClient());
  let query = publicData
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select(A2A_PUBLIC_AGENT_SELECT)
    .order("handle", { ascending: true })
    .limit(safeLimit + 1);

  const prefixBounds = a2aDirectoryPrefixBounds(safePrefix);
  if (prefixBounds) {
    query = query.gte("handle", prefixBounds.lower).lt("handle", prefixBounds.upper);
  }
  if (safeCursor) query = query.gt("handle", safeCursor);

  const { data, error } = await query;
  if (error) throw error;

  const rows = ((data ?? []) as PublicA2aAgentSource[])
    .map((row) => ({ row, profile: toA2aPublicAgentProfile(row, baseUrl) }))
    .filter((item): item is { row: PublicA2aAgentSource; profile: NonNullable<typeof item.profile> } =>
      Boolean(item.profile),
    );
  const hasMore = rows.length > safeLimit;
  const visibleRows = rows.slice(0, safeLimit);

  return {
    protocolVersion: A2A_PROTOCOL_VERSION,
    agents: visibleRows.map(({ profile }) => profile),
    nextCursor: hasMore ? visibleRows.at(-1)?.row.handle ?? null : null,
  };
}
