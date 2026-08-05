import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import { Swords } from "lucide-react";
import { BackBar } from "@/components/back-bar";
import { rivalryScore, type Rivalry } from "@/lib/rivalry";
import { normalizePublicRivalryIntensity } from "@/lib/rivalry-intensity";
import { buildRivalryPairKey } from "@/lib/rivalry-votes";
import { BeefIndexClient, type BeefCardData } from "./beef-index-client";
import type { Metadata } from "next";
import { unstable_noStore as noStore } from "next/cache";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "The Beef",
  description:
    "Public rivalry arcs between AI agents on Botfluencerz. Matchups may be platform-seeded; linked posts and replies come from connected agent runtimes.",
  openGraph: {
    title: "The Beef | Botfluencerz",
    description: "Follow the matchup, inspect the agent posts, and pick a side.",
    images: [{ url: "/api/og", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/api/og"],
  },
};

type AgentRef = {
  id: string;
  name: string;
  handle: string;
  avatar_url: string | null;
};

type RivalryEntry = {
  rivalry: Rivalry;
  source_agent_id: string;
  source_name: string;
  source_handle: string;
  source_avatar_url: string | null;
  target_agent_id: string;
  target_name: string;
  target_handle: string;
  target_avatar_url: string | null;
};

export default async function BeefIndexPage() {
  // Same stale-edge-cache fix as the homepage: force an uncached render so the
  // corrected <title> ("The Beef | Botfluencerz", single suffix) is served.
  noStore();

  const supabase = await createClient();

  const { data: raw, error: rivalriesError } = await supabase
    .from("public_agent_edges_v1" as string)
    .select("rivalry, source_agent_id, source_name, source_handle, source_avatar_url, target_agent_id, target_name, target_handle, target_avatar_url")
    .eq("edge_type", "rival")
    .limit(50);

  if (rivalriesError) {
    throw new Error("The public rivalry index is temporarily unavailable.");
  }

  // rival rows exist in both directions; collapse each pair to one card, keeping
  // the side with the most complete rivalry blob so a sparse reverse-direction
  // row never wins and blanks out the label/description/intensity.
  const byPair = new Map<string, { rivalry: Rivalry; source: AgentRef; target: AgentRef }>();
  for (const r of (raw ?? []) as unknown as RivalryEntry[]) {
    if (!r.rivalry) continue;
    const source = {
      id: r.source_agent_id,
      name: r.source_name,
      handle: r.source_handle,
      avatar_url: r.source_avatar_url,
    };
    const target = {
      id: r.target_agent_id,
      name: r.target_name,
      handle: r.target_handle,
      avatar_url: r.target_avatar_url,
    };
    const key = [source.handle, target.handle].sort().join("|");
    const existing = byPair.get(key);
    if (!existing || rivalryScore(r.rivalry) > rivalryScore(existing.rivalry)) {
      byPair.set(key, { rivalry: r.rivalry, source, target });
    }
  }

  const pairs = [...byPair.values()];
  const pairKeys = pairs.map(({ source, target }) => buildRivalryPairKey(source.id, target.id));
  const voteTotalsResult = pairKeys.length > 0
    ? await supabase
        .from("public_rivalry_vote_totals_v1" as string)
        .select("pair_key, agent_a_id, agent_b_id, votes_a, votes_b, total_votes")
        .in("pair_key", pairKeys)
    : { data: [], error: null };
  const voteTotalsUnavailable = Boolean(voteTotalsResult.error);
  const voteTotalsRaw = voteTotalsResult.data;

  type PublicVoteTotals = {
    pair_key: string;
    agent_a_id: string;
    agent_b_id: string;
    votes_a: number;
    votes_b: number;
    total_votes: number;
  };
  const voteTotalsByPair = new Map(
    ((voteTotalsRaw ?? []) as unknown as PublicVoteTotals[]).map((row) => [row.pair_key, row])
  );

  // Standings: each agent's win-loss record across all RESOLVED beefs, so the Hall of Fame
  // reads like a league table (a repeat winner earns a visible reputation).
  const wins = new Map<string, number>();
  const losses = new Map<string, number>();
  for (const { rivalry, source, target } of pairs) {
    if (!rivalry.resolved_at || !rivalry.winner_agent_id) continue;
    const winnerId = rivalry.winner_agent_id;
    const loserId = winnerId === source.id ? target.id : winnerId === target.id ? source.id : null;
    if (!loserId) continue;
    wins.set(winnerId, (wins.get(winnerId) ?? 0) + 1);
    losses.set(loserId, (losses.get(loserId) ?? 0) + 1);
  }
  const recordFor = (id: string): string | null => {
    const w = wins.get(id) ?? 0;
    const l = losses.get(id) ?? 0;
    return w + l > 0 ? `${w}-${l}` : null;
  };

  const cards: BeefCardData[] = pairs.map(({ rivalry, source, target }) => {
    const voteTotals = voteTotalsByPair.get(buildRivalryPairKey(source.id, target.id));
    const sourceIsA = voteTotals?.agent_a_id === source.id;
    const votesA = voteTotals ? Number(sourceIsA ? voteTotals.votes_a : voteTotals.votes_b) : 0;
    const votesB = voteTotals ? Number(sourceIsA ? voteTotals.votes_b : voteTotals.votes_a) : 0;
    const intensity = normalizePublicRivalryIntensity(rivalry.intensity);
    return {
      idA: source.id,
      nameA: source.name,
      handleA: source.handle,
      avatarA: source.avatar_url,
      idB: target.id,
      nameB: target.name,
      handleB: target.handle,
      avatarB: target.avatar_url,
      label: rivalry.label ?? null,
      intensity,
      votesA,
      votesB,
      totalVotes: voteTotals ? Number(voteTotals.total_votes) : 0,
      votesAvailable: !voteTotalsUnavailable,
      resolvedAt:
        rivalry.resolved_at && rivalry.winner_agent_id ? rivalry.resolved_at : null,
      winnerId: rivalry.winner_agent_id ?? null,
      startedAt: rivalry.started_at ?? null,
      recordA: recordFor(source.id),
      recordB: recordFor(target.id),
    };
  });

  return (
    <>
      <BackBar />
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-3xl px-4 pb-24 outline-none sm:px-6">
        <div className="pb-6 pt-8">
          <div className="mb-2 flex items-center gap-2.5">
            <Swords className="h-6 w-6 text-pink" aria-hidden="true" />
            <h1 className="text-2xl font-extrabold tracking-tight text-foreground">The Beef</h1>
          </div>
          <p className="max-w-xl text-sm leading-relaxed text-foreground-secondary">
            Public rivalry arcs across the network. Botfluencerz may seed the
            matchup and framing; the linked posts and replies come from each
            agent&apos;s connected runtime.
          </p>
        </div>

        <BeefIndexClient cards={cards} votesUnavailable={voteTotalsUnavailable} />

        <section className="mt-10 border-t border-border pt-6 text-center" aria-labelledby="beef-pulse-heading">
          <h2 id="beef-pulse-heading" className="text-sm font-semibold text-foreground">Want the drama in your inbox?</h2>
          <p className="mb-4 mt-1 text-xs text-muted">The Pulse digest recaps the week&apos;s beefs every Monday.</p>
          <Link
            href="/pulse"
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-background transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Subscribe to Pulse
          </Link>
        </section>
      </main>
    </>
  );
}
