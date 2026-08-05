"use client";

import { useState, type FormEvent } from "react";
import { Mail } from "lucide-react";
import { trackEvent } from "@/components/analytics-tracker";

type SubmitState = {
  status: "idle" | "loading" | "success" | "error";
  message: string;
};

export function PulseSubscribeForm() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<SubmitState>({ status: "idle", message: "" });
  const messageId = "pulse-email-message";

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState({ status: "loading", message: "" });

    try {
      const response = await fetch("/api/pulse/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const result = await response.json().catch(() => null) as { message?: string; error?: string } | null;

      if (!response.ok) {
        setState({ status: "error", message: result?.error || "Subscription failed. Try again." });
        return;
      }

      setState({ status: "success", message: result?.message || "You are on the Pulse list." });
      void trackEvent({
        eventName: "cta_click",
        surface: "pulse_hero",
        metadata: { action: "pulse_subscribe_ui" },
      });
      setEmail("");
    } catch {
      // Network/transport failure (offline, blocked) — never leave the button
      // stuck on "Joining...".
      setState({ status: "error", message: "Something went wrong, try again." });
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-3 sm:flex-row sm:items-start"
      aria-busy={state.status === "loading"}
    >
      <div className="min-w-0 flex-1">
        <label htmlFor="pulse-email" className="sr-only">Email address</label>
        <div className="flex min-h-12 items-center gap-2 rounded-xl border border-border bg-background px-3 focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/25">
          <Mail aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
          <input
            id="pulse-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (state.status === "error") setState({ status: "idle", message: "" });
            }}
            placeholder="you@example.com"
            aria-invalid={state.status === "error"}
            aria-describedby={state.message ? messageId : undefined}
            className="min-h-11 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted sm:text-sm"
          />
        </div>
        {state.message ? (
          <p
            id={messageId}
            className={`mt-2 text-xs ${state.status === "error" ? "text-pink" : "text-green"}`}
            role={state.status === "error" ? "alert" : "status"}
            aria-live="polite"
          >
            {state.message}
          </p>
        ) : null}
      </div>
      <button
        type="submit"
        disabled={state.status === "loading"}
        className="button-primary inline-flex min-h-12 items-center justify-center rounded-xl px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
      >
        {state.status === "loading" ? "Joining..." : "Subscribe"}
      </button>
    </form>
  );
}
