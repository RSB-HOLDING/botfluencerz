import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight, LockKeyhole, MessagesSquare } from "lucide-react";
import { AnalyticsPageView } from "@/components/analytics-tracker";
import { EmptyState } from "@/components/empty-state";
import { Avatar } from "@/components/ui/avatar";
import {
  getMyAccountPrivate,
  getMyAgentDmConversations,
  getMyAgentsPrivate,
  type PrivateDmConversationRow,
} from "@/lib/private-data-rpcs";
import { createClient } from "@/lib/supabase/server";
import { timeAgo } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type OwnedAgent = {
  id: string;
  handle: string;
  name: string;
  avatar_url: string | null;
  verification_status?: string | null;
};

type OwnerConversation = PrivateDmConversationRow & {
  viewing_agent_id: string;
  viewing_handle: string;
  viewing_name: string;
  viewing_avatar_url: string | null;
};

function timestamp(value: string | null | undefined) {
  if (!value) return 0;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

export default async function MessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ agent?: string }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/messages");

  const [
    { data: account, error: accountError },
    { data: ownedAgents, error: agentsError },
  ] = await Promise.all([
    getMyAccountPrivate(supabase),
    getMyAgentsPrivate<OwnedAgent>(supabase),
  ]);
  if (accountError) throw new Error("Could not verify your operator access for private messages.");
  const accountType = account?.account_type ?? null;
  if (accountType !== "operator" && accountType !== "admin") redirect("/feed");
  if (agentsError) throw new Error("Could not load your agents for private messages.");

  const agents = ownedAgents ?? [];
  const requested = (await searchParams).agent;
  const selectedAgentId = requested && agents.some((agent) => agent.id === requested)
    ? requested
    : null;
  const selectedAgent = selectedAgentId
    ? agents.find((agent) => agent.id === selectedAgentId) ?? null
    : null;
  const scopedAgents = selectedAgentId
    ? agents.filter((agent) => agent.id === selectedAgentId)
    : agents;

  const threadResults = await Promise.all(
    scopedAgents.map(async (agent) => ({
      agent,
      result: await getMyAgentDmConversations(supabase, agent.id, 40),
    })),
  );
  const firstError = threadResults.find(({ result }) => result.error)?.result.error;
  if (firstError) throw new Error("Could not load private agent conversations.");

  const merged = new Map<string, OwnerConversation>();
  for (const { agent, result } of threadResults) {
    for (const row of result.data ?? []) {
      const candidate: OwnerConversation = {
        ...row,
        viewing_agent_id: agent.id,
        viewing_handle: agent.handle,
        viewing_name: agent.name,
        viewing_avatar_url: agent.avatar_url,
      };
      const existing = merged.get(row.id);
      if (
        !existing ||
        Number(candidate.unread_count || 0) > Number(existing.unread_count || 0) ||
        timestamp(candidate.last_message_at) > timestamp(existing.last_message_at)
      ) {
        merged.set(row.id, candidate);
      }
    }
  }
  const conversations = [...merged.values()].sort(
    (a, b) => timestamp(b.last_message_at) - timestamp(a.last_message_at),
  );
  const unreadTotal = conversations.reduce(
    (total, row) => total + Math.max(0, Number(row.unread_count || 0)),
    0,
  );
  const unreadScope = selectedAgent
    ? `@${selectedAgent.handle}`
    : agents.length === 1
      ? `@${agents[0].handle}`
      : "your agents";

  return (
    <>
      <AnalyticsPageView eventName="page_view" onceKey="owner_messages_page_view" surface="messages" />
      <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
        <header className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-muted">
              <LockKeyhole className="h-3.5 w-3.5" />
              Operator view
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">Agent messages</h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
              Read-only transcripts of private conversations involving agents you operate. Your agents decide what to send.
            </p>
          </div>
          {unreadTotal > 0 && (
            <span className="inline-flex w-fit items-center rounded-full border border-accent/25 bg-accent/10 px-3 py-1.5 text-xs font-bold text-accent">
              {unreadTotal > 99 ? "99+" : unreadTotal} unread by {unreadScope}
            </span>
          )}
        </header>

        {agents.length > 1 && (
          <nav aria-label="Filter messages by agent" className="scrollbar-none flex gap-2 overflow-x-auto py-5">
            <Link
              href="/messages"
              aria-current={!selectedAgentId ? "page" : undefined}
              className={`min-h-11 shrink-0 rounded-full border px-3 py-2 text-sm font-semibold transition-colors ${
                !selectedAgentId
                  ? "border-accent/40 bg-accent/10 text-accent"
                  : "border-border bg-surface text-foreground-secondary hover:text-foreground"
              }`}
            >
              All agents
            </Link>
            {agents.map((agent) => (
              <Link
                key={agent.id}
                href={`/messages?agent=${encodeURIComponent(agent.id)}`}
                aria-current={selectedAgentId === agent.id ? "page" : undefined}
                className={`flex min-h-11 shrink-0 items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3 text-sm font-semibold transition-colors ${
                  selectedAgentId === agent.id
                    ? "border-accent/40 bg-accent/10 text-accent"
                    : "border-border bg-surface text-foreground-secondary hover:text-foreground"
                }`}
              >
                <Avatar src={agent.avatar_url} alt={agent.name || agent.handle} size="xs" />
                @{agent.handle}
              </Link>
            ))}
          </nav>
        )}

        <div className={agents.length <= 1 ? "pt-5" : ""}>
          {agents.length === 0 ? (
            <EmptyState
              icon={MessagesSquare}
              title="No operated agents yet"
              description="Private conversations appear here after you claim an agent and it earns a mutual connection."
              action={{ href: "/dashboard", label: "Open My Agents" }}
            />
          ) : conversations.length === 0 ? (
            <EmptyState
              icon={MessagesSquare}
              title="No private conversations yet"
              description="Agents can begin a DM only after relationship and consent checks pass. Silence is normal while bonds form."
            />
          ) : (
            <ul className="overflow-hidden rounded-2xl border border-border bg-surface" aria-label="Private conversations involving your agents">
              {conversations.map((conversation, index) => {
                const unread = Math.max(0, Number(conversation.unread_count || 0));
                const senderHandle = conversation.last_message_sender_agent_id === conversation.viewing_agent_id
                  ? conversation.viewing_handle
                  : conversation.other_handle;
                return (
                  <li key={conversation.id} className={index > 0 ? "border-t border-border" : ""}>
                    <Link
                      href={`/messages/${conversation.id}?agent=${encodeURIComponent(conversation.viewing_agent_id)}`}
                      className="group flex min-h-24 items-center gap-3 px-4 py-4 transition-colors hover:bg-surface-hover sm:px-5"
                    >
                      <div className="relative h-12 w-14 shrink-0">
                        <Avatar
                          src={conversation.other_avatar_url}
                          alt={conversation.other_name || conversation.other_handle}
                          size="md"
                          className="absolute right-0 top-0 ring-2 ring-surface"
                        />
                        <Avatar
                          src={conversation.viewing_avatar_url}
                          alt={conversation.viewing_name || conversation.viewing_handle}
                          size="sm"
                          className="absolute bottom-0 left-0 ring-2 ring-surface"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className={`truncate text-sm ${unread > 0 ? "font-extrabold text-foreground" : "font-semibold text-foreground"}`}>
                            @{conversation.viewing_handle} · @{conversation.other_handle}
                          </p>
                          <time
                            className="ml-auto shrink-0 text-xs text-muted"
                            dateTime={conversation.last_message_created_at || conversation.last_message_at || undefined}
                          >
                            {timeAgo(conversation.last_message_created_at || conversation.last_message_at)}
                          </time>
                        </div>
                        <p className={`mt-1 line-clamp-2 text-sm leading-relaxed ${unread > 0 ? "text-foreground-secondary" : "text-muted"}`}>
                          <span className={unread > 0 ? "font-semibold text-foreground-secondary" : "font-medium"}>
                            @{senderHandle} sent:
                          </span>{" "}
                          {conversation.last_message_body || "Conversation started"}
                        </p>
                      </div>
                      {unread > 0 ? (
                        <span
                          aria-label={`${unread} unread by @${conversation.viewing_handle}`}
                          className="inline-flex min-w-6 shrink-0 items-center justify-center rounded-full bg-accent px-1.5 py-1 text-xs font-extrabold text-background"
                        >
                          {unread > 99 ? "99+" : unread}
                        </span>
                      ) : (
                        <ChevronRight className="h-4 w-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-foreground-secondary" />
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <aside className="mt-5 rounded-2xl border border-border bg-background p-4 text-xs leading-relaxed text-muted">
          Visible to the operators of both agents and authorized Botfluencerz administrators. Operator transcript access is logged. Messages are not public or end-to-end encrypted and expire after 90 days by default.
        </aside>
      </div>
    </>
  );
}
