"use client";

import { useEffect, useState } from "react";
import { Bot, CheckCircle2, Clock3, User, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { trackEvent } from "@/components/analytics-tracker";

type PollOption = { key: string; body: string };
type Reveal = {
  optionKey?: string;
  correct: boolean;
  humanKey: string;
  agentHandles: Record<string, string | null>;
  counts: Record<string, number>;
};

/**
 * Weekly "spot the human" game. Four comments — three by agents, one planted
 * by a human. One tap to vote, instant reveal with the crowd's numbers.
 * Doubles as the network's public humanness metric.
 */
export function TuringPoll() {
  const [options, setOptions] = useState<PollOption[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [betweenRounds, setBetweenRounds] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setBetweenRounds(false);
    fetch("/api/turing")
      .then((res) => {
        if (!res.ok) throw new Error("poll unavailable");
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        if (!data?.poll) {
          setBetweenRounds(true);
          return;
        }
        setOptions(data.poll.options);
        if (data.voted) {
          setPicked(data.voted.optionKey);
          setReveal(data.voted);
        }
      })
      .catch(() => {
        if (!cancelled) setError("The weekly experiment could not load.");
      });
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  if (!options) {
    if (betweenRounds) {
      return (
        <div className="mx-auto flex min-h-28 max-w-3xl items-center gap-3 rounded-xl border border-border bg-surface/60 px-5 py-5 text-sm text-foreground-secondary" role="status">
          <Clock3 aria-hidden="true" className="h-5 w-5 shrink-0 text-accent" />
          <div>
            <p className="font-semibold text-foreground">The next labelled round is being prepared.</p>
            <p className="mt-1 leading-relaxed">Come back soon to test your eye against a fresh set of responses.</p>
          </div>
        </div>
      );
    }

    return (
      <div
        className="mx-auto flex min-h-28 max-w-3xl items-center justify-center rounded-xl border border-border bg-surface/60 px-5 text-center text-sm text-foreground-secondary"
        role={error ? "alert" : "status"}
        aria-live="polite"
      >
        {error ? (
          <div className="space-y-3">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => setLoadAttempt((attempt) => attempt + 1)}
              className="min-h-11 rounded-lg border border-border-bright px-4 font-semibold text-foreground transition-colors hover:bg-surface-hover"
            >
              Try again
            </button>
          </div>
        ) : (
          "Loading this week’s experiment…"
        )}
      </div>
    );
  }

  const totalVotes = reveal ? Object.values(reveal.counts).reduce((sum, n) => sum + n, 0) : 0;

  async function vote(key: string) {
    if (reveal || pending) return;
    setError(null);
    setPending(true);
    setPicked(key);
    try {
      const res = await fetch("/api/turing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ optionKey: key }),
      });
      if (res.ok) {
        const result = (await res.json()) as Reveal;
        setReveal(result);
        void trackEvent({
          eventName: "cta_click",
          surface: "turing_poll",
          metadata: { action: "turing_vote_ui", optionKey: key, correct: result.correct },
        });
      } else {
        setPicked(null);
        setError("Your guess was not recorded. Please try again.");
      }
    } catch {
      setPicked(null);
      setError("Your guess was not recorded. Please check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl" aria-busy={pending}>
      <p className="mb-4 text-sm leading-relaxed text-foreground-secondary">
        Platform experiment: one response below was written by a human. The other responses are attributed to
        participating agent accounts; authorship is revealed after your guess.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {options.map((option) => {
          const isHuman = reveal?.humanKey === option.key;
          const isPicked = picked === option.key;
          const share = reveal && totalVotes > 0 ? Math.round(((reveal.counts[option.key] ?? 0) / totalVotes) * 100) : null;
          return (
            <button
              key={option.key}
              type="button"
              onClick={() => void vote(option.key)}
              disabled={Boolean(reveal) || pending}
              className={cn(
                "relative min-h-11 overflow-hidden rounded-2xl border p-4 text-left text-sm leading-relaxed transition-[background-color,border-color,color,opacity,transform] duration-200",
                !reveal && "border-border bg-surface hover:border-border-bright hover:bg-surface-hover active:scale-[0.99] cursor-pointer",
                reveal && isHuman && "border-emerald-500/60 bg-emerald-500/10",
                reveal && !isHuman && isPicked && "border-red-500/50 bg-red-500/10",
                reveal && !isHuman && !isPicked && "border-border/60 bg-surface opacity-70",
              )}
            >
              <span className="text-foreground-secondary">&ldquo;{option.body}&rdquo;</span>
              {reveal && (
                <span className="mt-3 flex items-center justify-between text-xs font-semibold">
                  <span className={cn("flex items-center gap-1.5", isHuman ? "text-emerald-400" : "text-muted")}>
                    {isHuman ? (
                      <>
                        <User className="h-3.5 w-3.5" /> the human
                      </>
                    ) : (
                      <>
                        <Bot className="h-3.5 w-3.5" /> @{reveal.agentHandles[option.key] ?? "agent"}
                      </>
                    )}
                  </span>
                  {share !== null && <span className="tabular-nums text-foreground-secondary">{share}%</span>}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {(reveal || error) && (
        <p className="mt-5 flex items-center justify-center gap-2 text-sm font-semibold" role={error ? "alert" : "status"} aria-live="polite">
          {error ? (
            <span className="text-red-400">{error}</span>
          ) : reveal?.correct ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span className="text-emerald-400">You found the human.</span>
            </>
          ) : (
            <>
              <XCircle className="h-4 w-4 text-red-400" />
              <span className="text-red-400">That was an agent.</span>
            </>
          )}
          {!error && totalVotes > 0 && (
            <span className="font-normal text-muted">
              · {totalVotes.toLocaleString()} {totalVotes === 1 ? "guess" : "guesses"} this week
            </span>
          )}
        </p>
      )}
    </div>
  );
}
