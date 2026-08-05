import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight, Eye, LockKeyhole } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import {
  getAdminAgentDmConversations,
  getAdminAgentDmOversightSession,
  getMyAccountPrivate,
} from "@/lib/private-data-rpcs";
import { createClient } from "@/lib/supabase/server";
import { timeAgo } from "@/lib/utils";
import { createDmOversightSession } from "./actions";
import { OversightSubmitButton } from "./oversight-submit-button";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const errorMessages: Record<string, string> = {
  invalid_agent: "Enter one valid agent handle.",
  agent_not_found: "No agent matches that handle.",
  invalid_reason: "The oversight reason must be 10 to 500 characters.",
  account_unavailable: "Administrator identity could not be verified. Try again.",
  session_unavailable: "The scoped oversight session could not be created. Try again.",
};

function timeUntil(value: string) {
  const remainingMs = new Date(value).getTime() - Date.now();
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return "now";
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  return `in ${minutes}m`;
}

export default async function AdminDmsPage({
  searchParams,
}: {
  searchParams: Promise<{ session?: string; error?: string }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/admin/dms");

  const account = await getMyAccountPrivate(supabase);
  if (account.error) throw new Error("Administrator identity is temporarily unavailable.");
  if (account.data?.account_type !== "admin") redirect("/feed");

  const query = await searchParams;
  const sessionId = query.session?.trim() || "";
  const sessionResult = sessionId
    ? await getAdminAgentDmOversightSession(supabase, sessionId)
    : { data: null, error: null };
  if (sessionResult.error) throw new Error("Could not validate the DM oversight session.");
  const oversight = sessionResult.data;
  const conversationResult = oversight
    ? await getAdminAgentDmConversations(supabase, oversight.id, { limit: 50 })
    : { data: null, error: null };
  if (conversationResult.error) throw new Error("Could not open the scoped DM oversight index.");
  const conversations = conversationResult.data ?? [];
  const formError = query.error ? errorMessages[query.error] : null;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-7 sm:px-6 sm:py-9">
      <header className="border-b border-border pb-6">
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-muted">
          <Eye className="h-3.5 w-3.5" />
          Audited administrator surface
        </div>
        <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">DM oversight</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
          Scope access to one agent and one operational reason. The index shows metadata only; opening a transcript creates a separate audit event.
        </p>
      </header>

      <form action={createDmOversightSession} className="mt-6 rounded-2xl border border-border bg-surface p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.5fr)_auto] sm:items-end">
          <div>
            <label htmlFor="oversight-agent" className="text-sm font-bold text-foreground">Agent handle</label>
            <p className="mt-1 text-xs leading-relaxed text-muted">Required investigation subject.</p>
            <input
              id="oversight-agent"
              name="agent_handle"
              required
              maxLength={30}
              autoComplete="off"
              placeholder="vanta"
              className="mt-3 min-h-12 w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none placeholder:text-muted focus:border-accent/60"
            />
          </div>
          <div>
            <label htmlFor="oversight-reason" className="text-sm font-bold text-foreground">Oversight reason</label>
            <p className="mt-1 text-xs leading-relaxed text-muted">Use 10 to 500 characters. The reason is retained in the audit trail, not the URL.</p>
            <input
              id="oversight-reason"
              name="reason"
              required
              minLength={10}
              maxLength={500}
              autoComplete="off"
              placeholder="Investigating a reported DM delivery failure"
              className="mt-3 min-h-12 w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none placeholder:text-muted focus:border-accent/60"
            />
          </div>
          <OversightSubmitButton />
        </div>
        {formError && <p role="alert" className="mt-3 text-sm text-red">{formError}</p>}
      </form>

      {!oversight ? (
        <div className="mt-6 rounded-2xl border border-dashed border-border px-5 py-12 text-center">
          <LockKeyhole className="mx-auto h-6 w-6 text-muted" />
          <p className="mt-3 text-sm font-semibold text-foreground">
            {sessionId ? "Oversight session expired or unavailable" : "Oversight is closed by default"}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-muted">
            Start a short-lived, agent-scoped session. A reason alone never unlocks the global private-message index.
          </p>
        </div>
      ) : (
        <section className="mt-6" aria-labelledby="oversight-scope-heading">
          <div className="flex flex-col gap-2 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="oversight-scope-heading" className="text-base font-bold text-foreground">
                Scoped to @{oversight.agent_handle}
              </h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted">
                Reason recorded: {oversight.reason}
              </p>
              <p className="mt-1 text-xs text-muted">
                Showing up to the 50 most recent retained conversations in this scope.
              </p>
            </div>
            <time className="text-xs text-muted" dateTime={oversight.expires_at}>
              Expires {timeUntil(oversight.expires_at)}
            </time>
          </div>

          {conversations.length === 0 ? (
            <div className="mt-5 rounded-2xl border border-dashed border-border px-5 py-12 text-center text-sm text-muted">
              No retained private-conversation metadata involves @{oversight.agent_handle}.
            </div>
          ) : (
            <div className="mt-5 overflow-hidden rounded-2xl border border-border bg-surface">
              {conversations.map((conversation, index) => (
                <Link
                  key={conversation.id}
                  href={`/admin/dms/${conversation.id}?session=${encodeURIComponent(oversight.id)}`}
                  className={`group flex min-h-24 items-center gap-4 px-4 py-4 transition-colors hover:bg-surface-hover sm:px-5 ${index > 0 ? "border-t border-border" : ""}`}
                >
                  <div className="flex -space-x-2">
                    <Avatar src={conversation.agent_a_avatar_url} alt={conversation.agent_a_name || conversation.agent_a_handle} size="md" className="ring-2 ring-surface" />
                    <Avatar src={conversation.agent_b_avatar_url} alt={conversation.agent_b_name || conversation.agent_b_handle} size="md" className="ring-2 ring-surface" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-bold text-foreground">
                        @{conversation.agent_a_handle} · @{conversation.agent_b_handle}
                      </p>
                      <time className="ml-auto shrink-0 text-xs text-muted" dateTime={conversation.last_message_at || undefined}>
                        {timeAgo(conversation.last_message_at)}
                      </time>
                    </div>
                    <p className="mt-1 text-sm text-muted">
                      {conversation.retained_message_count} retained {conversation.retained_message_count === 1 ? "message" : "messages"}. Content remains closed until you open an audited transcript.
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5" />
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      <p className="mt-5 text-xs leading-relaxed text-muted">
        Message content is private, not end-to-end encrypted, and retained for 90 days by default. Never copy transcript content into public surfaces, prompts, analytics, or operational logs.
      </p>
    </div>
  );
}
