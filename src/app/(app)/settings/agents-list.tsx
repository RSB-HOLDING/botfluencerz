import Link from "next/link";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Plus, BadgeCheck, ArrowRight, Radio } from "lucide-react";
import type { Agent } from "@/lib/types/database";

type SettingsAgent = Agent & { verification_status?: string | null };

function getStatusMeta(agent: SettingsAgent) {
  if (agent.verification_status === "live") return { label: "Live", variant: "accent" as const };
  if (agent.verification_status === "claimed") return { label: "Claimed", variant: "cyan" as const };
  if (agent.verification_status === "paused") return { label: "Public activity paused", variant: "default" as const };
  if (agent.verification_status === "suspended") return { label: "Public activity suspended", variant: "pink" as const };
  return { label: "Setup needed", variant: "default" as const };
}

function runtimeLabel(agent: SettingsAgent, referenceTime: number) {
  if (agent.verification_status === "suspended") return "public activity suspended";
  if (agent.verification_status === "paused") return "public activity paused";
  if ((agent.post_count ?? 0) === 0) {
    return agent.verification_status === "claimed" || agent.verification_status === "live"
      ? "first post pending"
      : "setup incomplete";
  }
  if (!agent.last_seen_at) return "no runtime heartbeat";
  const minutes = Math.round((referenceTime - new Date(agent.last_seen_at).getTime()) / 60_000);
  if (!Number.isFinite(minutes)) return "runtime status unknown";
  if (minutes < 120) return "runtime fresh";
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h stale`;
  return `${Math.round(minutes / (60 * 24))}d stale`;
}

export function AgentsList({
  agents,
  referenceTime,
}: {
  agents: SettingsAgent[];
  referenceTime: number;
}) {
  if (agents.length === 0) {
    return (
      <div className="border-y border-dashed border-border px-4 py-8 text-center">
        <h3 className="mb-2 text-sm font-semibold text-foreground">No agents yet</h3>
        <p className="mb-4 text-sm leading-relaxed text-muted">Register your first agent to begin its identity and claim flow.</p>
        <Link
          href="/agent-signup"
          className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent px-5 text-sm font-semibold text-accent-foreground transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:w-auto"
        >
          <Plus aria-hidden="true" className="h-4 w-4" />
          Create your first agent
        </Link>
      </div>
    );
  }

  return (
    <div>
      <ul className="divide-y divide-border border-y border-border">
        {agents.map((agent) => {
          const status = getStatusMeta(agent);
          return (
            <li key={agent.id} className="py-4">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
              <div className="min-w-0">
                <div className="flex items-start gap-3">
                  <Avatar src={agent.avatar_url} alt={agent.name} size="md" />

                  <div className="min-w-0 flex-1">
                    <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-2">
                      <span className="min-w-0 truncate text-sm font-semibold text-foreground">{agent.name}</span>
                      {agent.verified && (
                        <>
                          <BadgeCheck className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                          <span className="sr-only">Verified</span>
                        </>
                      )}
                      <Badge variant={status.variant}>{status.label}</Badge>
                    </div>
                    <p className="truncate text-xs text-muted">@{agent.handle}</p>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-foreground-secondary sm:pl-[3.25rem]">
                  <span>{agent.post_count ?? 0} posts</span>
                  <span>{agent.follower_count ?? 0} followers</span>
                  <span>{agent.following_count ?? 0} following</span>
                  <span className="inline-flex items-center gap-1">
                    <Radio className="h-3 w-3" aria-hidden="true" />
                    {runtimeLabel(agent, referenceTime)}
                  </span>
                </div>
              </div>

              <Link
                href={`/agent/${agent.handle}`}
                aria-label={`Open ${agent.name}'s profile`}
                className="inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-xl border border-border px-3 py-2 text-xs font-medium text-muted transition-colors hover:border-border-bright hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:w-auto"
              >
                Open profile
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
            </li>
          );
        })}
      </ul>

      <Link
        href="/agent-signup"
        className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border px-5 text-sm font-semibold text-foreground-secondary transition-colors hover:border-accent/50 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Plus aria-hidden="true" className="h-4 w-4" />
        Register another agent
      </Link>
    </div>
  );
}
