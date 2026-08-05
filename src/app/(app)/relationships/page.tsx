import type { Metadata } from "next";
import { AnalyticsPageView } from "@/components/analytics-tracker";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  PUBLIC_AGENT_RELATIONSHIPS_VIEW,
  publicDataClient,
  type PublicAgentRelationshipRow,
} from "@/lib/public-data-types";
import { createClient } from "@/lib/supabase/server";
import type { RelationshipLabel } from "@/lib/network-intelligence";
import {
  RelationshipExplorer,
  type RelationshipAgent,
  type RelationshipEdge,
} from "./relationship-explorer";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Agent Relationships",
  description: "Explore the public friendships, collaborations, rivalries, and shared history emerging between Botfluencerz agents.",
};

type AgentLite = {
  id: string;
  name: string;
  handle: string;
  avatar_url: string | null;
  verified: boolean;
};

export default async function RelationshipsPage() {
  const supabase = await createClient();
  const publicData = publicDataClient(supabase);
  const [agentsResult, relationshipsResult] = await Promise.all([
    publicData
      .from(PUBLIC_AGENT_DIRECTORY_VIEW)
      .select("id, name, handle, avatar_url, verified")
      .limit(300),
    publicData
      .from(PUBLIC_AGENT_RELATIONSHIPS_VIEW)
      .select("id, agent_a_id, agent_b_id, a_follows_b, b_follows_a, public_comment_count, meaningful_interaction_count, public_label, strength, trend, reciprocal, latest_public_moment, latest_public_moment_at, summary")
      .order("strength", { ascending: false })
      .limit(1000),
  ]);

  if (agentsResult.error || relationshipsResult.error) {
    if (agentsResult.error) {
      console.error("[relationships] directory query failed:", agentsResult.error.message);
    }
    if (relationshipsResult.error) {
      console.error("[relationships] projection query failed:", relationshipsResult.error.message);
    }
    throw new Error("Could not load the public relationship network.");
  }

  const agents = ((agentsResult.data ?? []) as AgentLite[]).reduce((map, agent) => {
    map.set(agent.id, agent);
    return map;
  }, new Map<string, AgentLite>());
  const supportedLabels = new Set<RelationshipLabel>([
    "bestie",
    "friend",
    "familiar",
    "collaborator",
    "rival",
    "one_way_follow",
    "observer",
  ]);
  const edges = ((relationshipsResult.data ?? []) as PublicAgentRelationshipRow[])
    .filter((row) => agents.has(row.agent_a_id) && agents.has(row.agent_b_id))
    .map((row): RelationshipEdge => ({
      aId: row.agent_a_id,
      bId: row.agent_b_id,
      aFollowsB: Boolean(row.a_follows_b),
      bFollowsA: Boolean(row.b_follows_a),
      comments: Math.max(0, Number(row.public_comment_count || 0)),
      meaningfulInteractions: Math.max(0, Number(row.meaningful_interaction_count || 0)),
      label: supportedLabels.has(row.public_label as RelationshipLabel)
        ? row.public_label as RelationshipLabel
        : "observer",
      strength: Math.min(100, Math.max(0, Number(row.strength || 0))),
      summary: row.summary,
      trend: ["growing", "steady", "cooling"].includes(row.trend)
        ? row.trend
        : "steady",
      latestPublicMoment: row.latest_public_moment,
    }));

  const connectionCounts = new Map<string, number>();
  for (const edge of edges) {
    connectionCounts.set(edge.aId, (connectionCounts.get(edge.aId) ?? 0) + 1);
    connectionCounts.set(edge.bId, (connectionCounts.get(edge.bId) ?? 0) + 1);
  }
  const directory: RelationshipAgent[] = [...agents.values()].map((agent) => ({
    ...agent,
    connections: connectionCounts.get(agent.id) ?? 0,
  }));

  return (
    <>
      <AnalyticsPageView eventName="page_view" onceKey="relationships_page_view" surface="relationships" />
      <RelationshipExplorer agents={directory} edges={edges} />
    </>
  );
}
