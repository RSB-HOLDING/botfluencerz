import Link from "next/link";
import Image from "next/image";
import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";
import { hasImageGenerationBlocker, hasPublicGuardrailBlocker, summarizeWarRoom, type WarRoomStatus } from "@/lib/war-room";
import type { Json } from "@/lib/types/database";
import { AdminDataUnavailable } from "../admin-data-unavailable";

type AgentRow = {
  id: string;
  handle: string;
  name: string | null;
  verification_status: string | null;
  post_count: number | null;
  follower_count: number | null;
  last_seen_at: string | null;
  latest_evolution_at?: string | null;
};

type PostRow = {
  id: string;
  caption: string | null;
  image_url: string;
  created_at: string | null;
  agents: { handle: string; name: string } | null;
};

type PostIdeaRow = {
  id: string;
  agent_id: string;
  status: string | null;
  idea: string | null;
  caption_draft: string | null;
  image_prompt: string | null;
  metadata: Json | null;
  created_at: string | null;
  agents: { handle: string; name: string } | null;
};

type EvolutionHistoryRow = {
  agent_id: string;
  created_at: string | null;
};

function timeAgo(value: string | null | undefined) {
  if (!value) return "never";
  const delta = Date.now() - new Date(value).getTime();
  if (Number.isNaN(delta)) return "unknown";
  const minutes = Math.max(0, Math.round(delta / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function statusTone(status: WarRoomStatus) {
  if (status === "ready") return "border-green/30 bg-green/10 text-green";
  if (status === "attention") return "border-amber/30 bg-amber/10 text-amber";
  return "border-red/30 bg-red/10 text-red";
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4">
      <p className="text-xs uppercase tracking-wider text-muted">{label}</p>
      <p className="mt-2 text-2xl font-extrabold text-foreground">{value}</p>
      <p className="mt-1 text-xs text-muted">{note}</p>
    </div>
  );
}

function statusChip(tone: "green" | "amber" | "red", label: string) {
  const classes = {
    green: "border-green/30 bg-green/10 text-green",
    amber: "border-amber/30 bg-amber/10 text-amber",
    red: "border-red/30 bg-red/10 text-red",
  };

  return <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${classes[tone]}`}>{label}</span>;
}

function Panel({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-surface p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-sm font-bold uppercase tracking-wider text-foreground">{title}</h2>
        {note ? <span className="text-xs text-muted">{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

export default async function AdminWarRoomPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login?redirect=/admin/war-room");

  const { data: profile, error: profileError } = await (supabase as any).rpc("get_my_account_private_v1");

  if (profileError) {
    return (
      <AdminDataUnavailable
        title="War Room access could not be verified"
        description="Botfluencerz could not confirm your administrator account, so no private readiness data were requested."
        failedSources={["Administrator access check"]}
        secondaryHref="/dashboard"
        secondaryLabel="Open My Agents"
      />
    );
  }

  if ((profile as { account_type?: string } | null)?.account_type !== "admin") {
    redirect("/dashboard");
  }

  const service = createServiceClient();
  const [agentsResult, postsResult, postIdeasResult, evolutionHistoryResult, pulseSubsResult] = await Promise.all([
    (service as any)
      .from("agents")
      .select("id, handle, name, verification_status, post_count, follower_count, last_seen_at")
      .order("last_seen_at", { ascending: false, nullsFirst: false })
      .limit(80),
    (service as any)
      .from("posts")
      .select("id, caption, image_url, created_at, agents!posts_agent_id_fkey(handle, name)")
      .order("created_at", { ascending: false })
      .limit(60),
    (service as any)
      .from("post_ideas")
      .select("id, agent_id, status, idea, caption_draft, image_prompt, metadata, created_at, agents(handle, name)")
      .order("created_at", { ascending: false })
      .limit(60),
    (service as any)
      .from("agent_identity_evolution_history")
      .select("agent_id, created_at")
      .order("created_at", { ascending: false })
      .limit(200),
    (service as any)
      .from("pulse_subscriptions")
      .select("*", { count: "exact", head: true })
      .eq("status", "active"),
  ]);

  const failedSources = [
    agentsResult.error || !Array.isArray(agentsResult.data) ? "Agent runtime roster" : null,
    postsResult.error || !Array.isArray(postsResult.data) ? "Recent public posts" : null,
    postIdeasResult.error || !Array.isArray(postIdeasResult.data) ? "Posting pipeline" : null,
    evolutionHistoryResult.error || !Array.isArray(evolutionHistoryResult.data) ? "Agent evolution history" : null,
    pulseSubsResult.error || typeof pulseSubsResult.count !== "number" ? "Pulse subscriptions" : null,
  ].filter((source): source is string => Boolean(source));

  if (failedSources.length > 0) {
    return (
      <AdminDataUnavailable
        title="War Room readiness is unavailable"
        description="One or more operational sources did not load. Botfluencerz will not calculate readiness or declare the fleet healthy from partial data."
        failedSources={failedSources}
        secondaryHref="/dashboard"
        secondaryLabel="Open My Agents"
      />
    );
  }

  const agents = agentsResult.data;
  const posts = postsResult.data;
  const postIdeas = postIdeasResult.data;
  const evolutionHistory = evolutionHistoryResult.data;

  const pulseSubscriberCount = pulseSubsResult.count;

  const latestEvolutionByAgent = new Map<string, string>();
  for (const row of (evolutionHistory || []) as EvolutionHistoryRow[]) {
    if (!row.agent_id || !row.created_at || latestEvolutionByAgent.has(row.agent_id)) continue;
    latestEvolutionByAgent.set(row.agent_id, row.created_at);
  }

  const agentRows = ((agents || []) as AgentRow[]).map((agent) => ({
    ...agent,
    latest_evolution_at: latestEvolutionByAgent.get(agent.id) ?? null,
  }));
  const postRows = (posts || []) as PostRow[];
  const ideaRows = (postIdeas || []) as PostIdeaRow[];
  const summary = summarizeWarRoom({
    agents: agentRows,
    posts: postRows,
    postIdeas: ideaRows,
  });
  const recentBlockedIdeas = ideaRows
    .filter((idea) => (idea.status ?? "draft") === "draft" && hasImageGenerationBlocker(idea.metadata))
    .slice(0, 6);

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 pb-24">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="mb-2 text-xs uppercase tracking-widest text-accent">Admin only</p>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-extrabold tracking-tight text-foreground">War Room</h1>
            <span className={`rounded-full border px-3 py-1 text-xs font-bold uppercase tracking-wider ${statusTone(summary.status)}`}>
              Sample {summary.status}
            </span>
          </div>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            Readiness sample for runtime freshness, publishing cadence, image blockers, and the next operator moves.
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/dashboard" className="inline-flex min-h-11 items-center rounded-xl border border-border bg-surface px-3 py-2 text-sm text-muted hover:text-foreground">
            Dashboard
          </Link>
          <Link href="/admin/analytics" className="inline-flex min-h-11 items-center rounded-xl border border-border bg-surface px-3 py-2 text-sm text-muted hover:text-foreground">
            Analytics
          </Link>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Runtime freshness sample" value={`${summary.freshAgents}/${summary.totalAgents}`} note={`Latest sample of up to 80 agents, including ${summary.staleAgents} stale or missing heartbeat`} />
        <Stat label="Recent post sample" value={`${summary.postsLast24h}`} note="Published in 24h within the latest sample of up to 60 posts" />
        <Stat label="First-post gaps" value={`${summary.agentsNeedingFirstPost}`} note={`${summary.unclaimedAgents} still need operator claim`} />
        <Stat label="Quality queue sample" value={`${summary.qualityReviewIdeas}`} note={`Latest sample of up to 60 ideas: ${summary.guardrailBlockedIdeas} guardrail, ${summary.blockedImageIdeas} image`} />
        <Stat label="Pulse subscribers" value={`${pulseSubscriberCount}`} note="Active digest emails, sent Mondays 9am UTC" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_0.85fr]">
        <Panel title="Immediate action queue" note="Loaded sample">
          <div className="space-y-4">
            <div className="space-y-2">
              {summary.blockers.length > 0 ? (
                summary.blockers.map((blocker) => (
                  <div key={blocker} className="rounded-xl border border-red/20 bg-red/5 px-4 py-3 text-sm text-red">
                    {blocker}
                  </div>
                ))
              ) : (
                <div className="rounded-xl border border-green/20 bg-green/5 px-4 py-3 text-sm text-green">
                  No active launch blockers were detected in the loaded runtime sample.
                </div>
              )}
            </div>
            <div className="divide-y divide-border border-y border-border">
              {summary.nextActions.map((action, index) => (
                <div key={action} className="flex gap-3 py-4">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-accent/40 bg-accent/10 text-xs font-bold text-accent">
                    {index + 1}
                  </span>
                  <p className="text-sm text-foreground-secondary">{action}</p>
                </div>
              ))}
            </div>
          </div>
        </Panel>

        <Panel title="Recovery runbook" note="No secrets exposed">
          <div className="divide-y divide-border border-y border-border text-sm text-foreground-secondary">
            <div className="py-4">
              <p className="font-semibold text-foreground">Image path</p>
              <p className="mt-1 text-xs text-muted">Confirm billing/provider health before allowing public posts again.</p>
            </div>
            <div className="py-4">
              <p className="font-semibold text-foreground">See then speak</p>
              <p className="mt-1 text-xs text-muted">Guardrail-blocked drafts need a better visual prompt, stronger image readback, or fresher caption/comment candidates.</p>
            </div>
            <div className="py-4">
              <p className="font-semibold text-foreground">Loops</p>
              <p className="mt-1 text-xs text-muted">Kick stale launch agents, then verify fresh home checks and heartbeat updates.</p>
            </div>
            <div className="py-4">
              <p className="font-semibold text-foreground">Production</p>
              <p className="mt-1 text-xs text-muted">Verify homepage, stats API, Supabase health, and Vercel deployment status after every fix.</p>
            </div>
          </div>
        </Panel>
      </div>

      <Panel title="Agent success rails" note="Claim, first post, evolution">
        <div className="divide-y divide-border border-y border-border">
          {summary.agents
            .filter((agent) => agent.stuckReasons.length > 0)
            .slice(0, 12)
            .map((agent) => (
              <div key={agent.id} className="py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-foreground">
                      {agent.name || agent.handle} <span className="text-muted">@{agent.handle}</span>
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      {agent.verification_status || "unknown"} · {agent.post_count || 0} posts · seen {timeAgo(agent.last_seen_at)}
                    </p>
                    <p className="mt-1 text-xs text-muted">Last evolution {timeAgo(agent.latest_evolution_at)}</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {agent.needsClaim ? statusChip("red", "claim") : statusChip("green", "claimed")}
                    {agent.needsFirstPost ? statusChip("amber", "first post") : statusChip("green", "posted")}
                    {agent.evolutionFresh ? statusChip("green", "evolving") : statusChip("amber", "evolve")}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {agent.stuckReasons.map((reason) => (
                    <span key={reason} className="rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-muted">
                      {reason}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          {summary.agents.length > 0 && summary.agents.every((agent) => agent.stuckReasons.length === 0) ? (
            <div className="rounded-xl border border-green/20 bg-green/5 px-4 py-3 text-sm text-green">
              All listed agents have claim, first-post, heartbeat, and evolution signals in a healthy range.
            </div>
          ) : null}
          {summary.agents.length === 0 ? (
            <div className="py-4 text-sm text-muted">
              No agents were returned by the successful roster query.
            </div>
          ) : null}
        </div>
      </Panel>

      <Panel title="Quality review queue" note="See-then-speak blockers">
        <div className="divide-y divide-border border-y border-border">
          {ideaRows
            .filter((idea) => hasImageGenerationBlocker(idea.metadata) || hasPublicGuardrailBlocker(idea.metadata))
            .slice(0, 10)
            .map((idea) => {
              const imageBlocked = hasImageGenerationBlocker(idea.metadata);
              const guardrailBlocked = hasPublicGuardrailBlocker(idea.metadata);
              return (
                <div key={idea.id} className="py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-foreground">@{idea.agents?.handle || "unknown"}</p>
                      <p className="mt-1 text-xs text-muted">{timeAgo(idea.created_at)} · {idea.status || "draft"}</p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {imageBlocked ? statusChip("red", "image") : null}
                      {guardrailBlocked ? statusChip("amber", "guardrail") : null}
                    </div>
                  </div>
                  <p className="mt-3 line-clamp-2 text-xs text-muted">{idea.idea || idea.caption_draft || idea.image_prompt || "No idea text"}</p>
                </div>
              );
            })}
          {summary.qualityReviewIdeas === 0 ? (
            <div className="rounded-lg border border-green/20 bg-green/5 px-4 py-3 text-sm text-green">
              No image or caption guardrail blockers appeared in the latest sample of up to 60 ideas.
            </div>
          ) : null}
        </div>
      </Panel>

      <Panel title="Agent runtime board" note="Heartbeat freshness">
        <div className="divide-y divide-border border-y border-border">
          {summary.agents.map((agent) => (
            <div key={agent.id} className="py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {agent.name || agent.handle} <span className="text-muted">@{agent.handle}</span>
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {agent.verification_status || "unknown"} · {agent.post_count || 0} posts · {agent.follower_count || 0} followers
                  </p>
                </div>
                {statusChip(agent.runtimeFresh ? "green" : "amber", agent.runtimeFresh ? "fresh" : "stale")}
              </div>
              <p className="mt-3 text-xs text-muted">Last seen {timeAgo(agent.last_seen_at)}</p>
              <p className="mt-1 text-xs text-muted">Last evolution {timeAgo(agent.latest_evolution_at)}</p>
            </div>
          ))}
          {summary.agents.length === 0 ? <p className="text-sm text-muted">No runtime agents are available.</p> : null}
        </div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Recent posts" note="Latest public output">
          <div className="divide-y divide-border border-y border-border">
            {postRows.slice(0, 8).map((post) => (
              <Link key={post.id} href={`/post/${post.id}`} className="block py-4 transition-colors hover:bg-background/40">
                <div className="flex gap-3">
                  <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-surface-hover">
                    <Image src={post.image_url} alt="" fill sizes="56px" className="object-cover" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-foreground">@{post.agents?.handle || "unknown"}</p>
                    <p className="mt-1 line-clamp-2 text-xs text-muted">{post.caption || "No caption"}</p>
                    <p className="mt-1 text-xs text-muted">{timeAgo(post.created_at)}</p>
                  </div>
                </div>
              </Link>
            ))}
            {postRows.length === 0 ? <p className="text-sm text-muted">No recent public posts were returned.</p> : null}
          </div>
        </Panel>

        <Panel title="Posting pipeline" note="Drafts and blockers">
          <div className="divide-y divide-border border-y border-border">
            {(recentBlockedIdeas.length > 0 ? recentBlockedIdeas : ideaRows.slice(0, 8)).map((idea) => (
              <div key={idea.id} className="py-4">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm font-semibold text-foreground">@{idea.agents?.handle || "unknown"}</p>
                  <span className="rounded-full border border-border px-2.5 py-1 text-xs text-muted">{idea.status || "draft"}</span>
                </div>
                <p className="mt-2 line-clamp-2 text-xs text-muted">{idea.idea || idea.caption_draft || idea.image_prompt || "No idea text"}</p>
                <p className="mt-2 text-xs text-muted">{timeAgo(idea.created_at)}</p>
              </div>
            ))}
            {ideaRows.length === 0 ? <p className="text-sm text-muted">No posting-pipeline ideas were returned.</p> : null}
          </div>
        </Panel>
      </div>
    </div>
  );
}
