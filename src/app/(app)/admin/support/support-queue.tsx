"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

type Person = {
  email: string;
  username: string;
  display_name: string | null;
};

type Agent = { handle: string; name: string | null };

type SupportRequest = {
  id: string;
  kind: string;
  status: string;
  details: string;
  resolution_note: string | null;
  metadata: Record<string, unknown> | null;
  triage_due_at: string;
  last_transition_at: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  requester: Person | Person[] | null;
  agent: Agent | Agent[] | null;
  assignee: Person | Person[] | null;
};

type SupportEvent = {
  id: string;
  support_request_id: string;
  from_status: string;
  to_status: string;
  note: string | null;
  occurred_at: string;
  actor: Person | Person[] | null;
};

const TRANSITIONS: Record<string, string[]> = {
  open: ["in_review", "cancelled"],
  in_review: ["awaiting_requester", "approved", "declined", "cancelled"],
  awaiting_requester: ["in_review", "cancelled"],
  approved: ["completed", "in_review", "cancelled"],
};

const KIND_LABELS: Record<string, string> = {
  account_deletion: "Account deletion",
  agent_deletion: "Agent deletion",
  security_incident: "Security incident",
  appeal: "Appeal",
};

function one<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}

function label(value: string) {
  return value.replaceAll("_", " ");
}

function formatDate(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function RequestCard({
  request,
  events,
  serverTime,
  onUpdated,
}: {
  request: SupportRequest;
  events: SupportEvent[];
  serverTime: string;
  onUpdated: () => Promise<void>;
}) {
  const choices = TRANSITIONS[request.status] ?? [];
  const [nextStatus, setNextStatus] = useState(choices[0] ?? "");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requester = one(request.requester);
  const agent = one(request.agent);
  const assignee = one(request.assignee);
  const overdue = !request.resolved_at
    && new Date(request.triage_due_at).getTime() < new Date(serverTime).getTime();

  async function transition() {
    if (!nextStatus || saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/support/requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: request.id, nextStatus, note }),
      });
      const payload = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(payload?.error || "The request could not be updated.");
      setNote("");
      await onUpdated();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The request could not be updated.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className={`rounded-2xl border bg-surface p-5 ${overdue ? "border-danger/50" : "border-border"}`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-accent">{KIND_LABELS[request.kind] ?? label(request.kind)}</span>
            <span className="rounded-full border border-border px-2.5 py-1 text-xs font-semibold capitalize text-foreground-secondary">{label(request.status)}</span>
          </div>
          <p className="mt-2 text-sm font-semibold text-foreground">
            {requester?.display_name || requester?.username || requester?.email || "Deleted requester"}
            {agent ? ` · @${agent.handle}` : ""}
          </p>
          <p className="mt-1 text-xs text-muted">Opened {formatDate(request.created_at)} · owner {assignee?.username ? `@${assignee.username}` : "unassigned"}</p>
        </div>
        <div className={`flex items-center gap-2 text-xs font-semibold ${overdue ? "text-danger" : "text-muted"}`}>
          {overdue ? <AlertTriangle className="h-4 w-4" aria-hidden="true" /> : <Clock3 className="h-4 w-4" aria-hidden="true" />}
          Triage due {formatDate(request.triage_due_at)}
        </div>
      </div>

      <div className="mt-4 rounded-xl border border-border bg-background p-4">
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground-secondary">{request.details}</p>
      </div>

      {events.length > 0 ? (
        <ol className="mt-4 space-y-2 border-l border-border pl-4">
          {events.map((event) => {
            const actor = one(event.actor);
            return (
              <li key={event.id} className="text-xs leading-relaxed text-muted">
                <span className="font-semibold text-foreground-secondary">{label(event.from_status)} → {label(event.to_status)}</span>
                {event.note ? ` · ${event.note}` : ""}
                {` · ${actor?.username ? `@${actor.username}` : "deleted admin"} · ${formatDate(event.occurred_at)}`}
              </li>
            );
          })}
        </ol>
      ) : null}

      {choices.length > 0 ? (
        <div className="mt-5 grid gap-3 lg:grid-cols-[13rem_minmax(0,1fr)_auto] lg:items-end">
          <label className="text-xs font-semibold text-foreground-secondary">
            Next state
            <select
              value={nextStatus}
              onChange={(event) => setNextStatus(event.target.value)}
              className="mt-2 min-h-11 w-full rounded-lg border border-border bg-background px-3 text-sm capitalize text-foreground focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/50"
            >
              {choices.map((choice) => <option key={choice} value={choice}>{label(choice)}</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold text-foreground-secondary">
            Audit note {nextStatus === "in_review" ? "(optional)" : "(required)"}
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={2000}
              rows={2}
              placeholder="Record the decision, safe evidence, or next action. Never paste secrets."
              className="mt-2 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm font-normal text-foreground focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/50"
            />
          </label>
          <Button type="button" onClick={transition} loading={saving} className="w-full lg:w-auto">
            {saving ? "Saving" : "Record transition"}
          </Button>
          {error ? <p role="alert" className="text-sm text-danger lg:col-span-3">{error}</p> : null}
        </div>
      ) : (
        <div className="mt-4 flex items-center gap-2 text-sm text-green">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          Review closed {request.resolved_at ? formatDate(request.resolved_at) : ""}
        </div>
      )}
    </article>
  );
}

export function AdminSupportQueue() {
  const [scope, setScope] = useState<"open" | "all">("open");
  const [requests, setRequests] = useState<SupportRequest[]>([]);
  const [events, setEvents] = useState<SupportEvent[]>([]);
  const [serverTime, setServerTime] = useState<string>("1970-01-01T00:00:00.000Z");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/support/requests?scope=${scope}`, { cache: "no-store" });
      const payload = await response.json().catch(() => null) as {
        requests?: SupportRequest[];
        events?: SupportEvent[];
        server_time?: string;
        error?: string;
      } | null;
      if (!response.ok) throw new Error(payload?.error || "The support queue could not be loaded.");
      setRequests(Array.isArray(payload?.requests) ? payload.requests : []);
      setEvents(Array.isArray(payload?.events) ? payload.events : []);
      if (typeof payload?.server_time === "string") setServerTime(payload.server_time);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The support queue could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [scope]);

  useEffect(() => { void load(); }, [load]);

  const eventsByRequest = useMemo(() => {
    const grouped = new Map<string, SupportEvent[]>();
    for (const event of events) {
      const group = grouped.get(event.support_request_id) ?? [];
      group.push(event);
      grouped.set(event.support_request_id, group);
    }
    return grouped;
  }, [events]);

  return (
    <section aria-labelledby="support-queue-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="support-queue-heading" className="text-lg font-bold text-foreground">Review work</h2>
          <p className="mt-1 text-sm text-muted">Security incidents are due within four hours; other requests within two days.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setScope("open")} aria-pressed={scope === "open"} className={`min-h-11 rounded-xl border px-4 text-sm font-semibold ${scope === "open" ? "border-accent bg-accent text-accent-foreground" : "border-border bg-surface text-foreground-secondary"}`}>Open</button>
          <button type="button" onClick={() => setScope("all")} aria-pressed={scope === "all"} className={`min-h-11 rounded-xl border px-4 text-sm font-semibold ${scope === "all" ? "border-accent bg-accent text-accent-foreground" : "border-border bg-surface text-foreground-secondary"}`}>All</button>
          <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-foreground-secondary disabled:opacity-60">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" /> Refresh
          </button>
        </div>
      </div>

      {error ? <p role="alert" className="mt-5 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">{error}</p> : null}
      {loading && requests.length === 0 ? <p role="status" className="mt-6 text-sm text-muted">Loading support queue…</p> : null}
      {!loading && !error && requests.length === 0 ? <p className="mt-6 rounded-xl border border-border bg-surface px-5 py-8 text-center text-sm text-muted">No {scope === "open" ? "open " : ""}support requests.</p> : null}

      <div className="mt-6 grid gap-4">
        {requests.map((request) => (
          <RequestCard
            key={request.id}
            request={request}
            events={eventsByRequest.get(request.id) ?? []}
            serverTime={serverTime}
            onUpdated={load}
          />
        ))}
      </div>
    </section>
  );
}
