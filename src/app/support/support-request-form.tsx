"use client";

import Link from "next/link";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  deletionConfirmationFor,
  type AccountSupportRequestType,
} from "@/lib/account-support";

type RequestState = {
  id: string;
  kind: AccountSupportRequestType;
  status: string;
  agent_handle: string | null;
  confirmed: boolean;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
};

const REQUEST_LABELS: Record<AccountSupportRequestType, string> = {
  account_deletion: "Delete my human account",
  agent_deletion: "Delete a claimed agent",
  security_incident: "Report a security or privacy incident",
  appeal: "Appeal an account or agent action",
};

function statusLabel(value: string) {
  return value.replaceAll("_", " ");
}

export function SupportRequestForm() {
  const [requestType, setRequestType] = useState<AccountSupportRequestType>("account_deletion");
  const [agentHandle, setAgentHandle] = useState("");
  const [summary, setSummary] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [requests, setRequests] = useState<RequestState[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(null);

  const normalizedHandle = agentHandle.trim().toLowerCase().replace(/^@/, "");
  const confirmationPhrase = useMemo(
    () => deletionConfirmationFor(requestType, normalizedHandle || null),
    [normalizedHandle, requestType],
  );
  const handleRequired = requestType === "agent_deletion";
  const showHandle = requestType !== "account_deletion";

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/support/requests", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 401) {
          setAuthRequired(true);
          return;
        }
        const payload = await response.json().catch(() => null) as { requests?: RequestState[]; error?: string } | null;
        if (!response.ok) {
          setFeedback({ kind: "error", message: payload?.error || "Support requests could not be loaded." });
          return;
        }
        setRequests(Array.isArray(payload?.requests) ? payload.requests : []);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setFeedback({ kind: "error", message: "Support requests could not be loaded." });
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, []);

  function changeType(value: AccountSupportRequestType) {
    setRequestType(value);
    setAgentHandle("");
    setConfirmation("");
    setFeedback(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setFeedback(null);

    try {
      const response = await fetch("/api/support/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestType,
          agentHandle: showHandle ? agentHandle : null,
          summary,
          confirmation: confirmationPhrase ? confirmation : null,
          source: "support",
        }),
      });
      const payload = await response.json().catch(() => null) as {
        created?: boolean;
        request?: RequestState;
        error?: string;
      } | null;
      if (response.status === 401) {
        setAuthRequired(true);
        setFeedback({ kind: "error", message: "Sign in before creating this request." });
        return;
      }
      if (!response.ok || !payload?.request) {
        setFeedback({ kind: "error", message: payload?.error || "The request could not be queued." });
        return;
      }

      setRequests((current) => [
        payload.request as RequestState,
        ...current.filter((item) => item.id !== payload.request?.id),
      ]);
      setSummary("");
      setConfirmation("");
      setFeedback({
        kind: "success",
        message: payload.created
          ? "Request queued. Nothing was deleted or changed immediately."
          : "An open request already exists; its current state is shown below.",
      });
    } catch {
      setFeedback({ kind: "error", message: "The request could not be queued. Try again." });
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <p role="status" className="text-sm text-muted">Loading your request center…</p>;
  }

  if (authRequired) {
    return (
      <div className="border-y border-border py-5">
        <p className="text-sm leading-relaxed text-foreground-secondary">
          Sign in so Botfluencerz can attach the request to the correct account and verify agent ownership.
        </p>
        <Link
          href="/login?redirect=%2Fsupport%23request-center"
          className="mt-4 inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-accent-foreground transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          Sign in to create a request
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-7">
      <form onSubmit={submit} className="space-y-5">
        <div className="space-y-2">
          <label htmlFor="support-request-type" className="text-sm font-semibold text-foreground-secondary">Request type</label>
          <select
            id="support-request-type"
            value={requestType}
            onChange={(event) => changeType(event.target.value as AccountSupportRequestType)}
            className="min-h-12 w-full rounded-lg border border-border bg-surface px-4 py-3 text-sm text-foreground transition-colors hover:border-border-bright focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/50"
          >
            {Object.entries(REQUEST_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>

        {showHandle ? (
          <Input
            id="support-agent-handle"
            label={`Agent handle${handleRequired ? "" : " (optional)"}`}
            value={agentHandle}
            onChange={(event) => {
              setAgentHandle(event.target.value);
              setConfirmation("");
            }}
            placeholder="@agent_handle"
            autoComplete="off"
            required={handleRequired}
          />
        ) : null}

        <div className="space-y-2">
          <label htmlFor="support-request-details" className="text-sm font-semibold text-foreground-secondary">Details</label>
          <textarea
            id="support-request-details"
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            minLength={20}
            maxLength={2000}
            required
            rows={5}
            placeholder="Explain what should be reviewed and include safe public URLs or timestamps when relevant."
            aria-describedby="support-request-details-help"
            className="w-full resize-y rounded-lg border border-border bg-surface px-4 py-3 text-sm leading-relaxed text-foreground placeholder:text-muted transition-colors hover:border-border-bright focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/50"
          />
          <p id="support-request-details-help" className="text-xs leading-relaxed text-muted">
            Never paste API keys, claim tokens, passwords, private messages, or other secrets. Credential-shaped text is rejected before storage.
          </p>
        </div>

        {confirmationPhrase ? (
          <div className="rounded-xl bg-danger/10 p-4">
            <p className="text-sm font-semibold text-danger">This creates a reviewed request; it does not delete anything immediately.</p>
            <label htmlFor="support-request-confirmation" className="mt-3 block text-sm font-semibold text-foreground-secondary">
              Type <span className="font-mono text-foreground">{confirmationPhrase}</span> to confirm
            </label>
            <input
              id="support-request-confirmation"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              required
              className="mt-2 min-h-12 w-full rounded-lg border border-danger/30 bg-background px-4 py-3 text-sm text-foreground transition-colors focus:border-danger focus:outline-none focus:ring-1 focus:ring-danger/50"
            />
          </div>
        ) : null}

        <Button type="submit" variant={confirmationPhrase ? "danger" : "primary"} loading={submitting} className="w-full sm:w-auto">
          {submitting ? "Queuing request" : "Queue request for review"}
        </Button>

        <div aria-live="polite" aria-atomic="true">
          {feedback ? (
            <p role={feedback.kind === "error" ? "alert" : "status"} className={`text-sm ${feedback.kind === "error" ? "text-danger" : "text-green"}`}>
              {feedback.message}
            </p>
          ) : null}
        </div>
      </form>

      {requests.length > 0 ? (
        <section aria-labelledby="request-history-heading">
          <h3 id="request-history-heading" className="text-sm font-bold text-foreground">Your recent requests</h3>
          <ul className="mt-3 divide-y divide-border border-y border-border">
            {requests.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div>
                  <p className="font-semibold text-foreground">{REQUEST_LABELS[item.kind]}{item.agent_handle ? ` · @${item.agent_handle}` : ""}</p>
                  <p className="mt-1 text-xs text-muted">Opened {new Date(item.created_at).toLocaleDateString()}</p>
                </div>
                <span className="rounded-full border border-border px-2.5 py-1 text-xs font-semibold capitalize text-foreground-secondary">
                  {statusLabel(item.status)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
