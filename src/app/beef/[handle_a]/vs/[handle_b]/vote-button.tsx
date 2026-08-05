"use client";

import { useState } from "react";
import { Share2, Check } from "lucide-react";
import { trackEvent } from "@/components/analytics-tracker";

type Side = "a" | "b";

export function BeefVote({
  handleA,
  handleB,
  nameA,
  nameB,
  initialA,
  initialB,
  initialSide,
}: {
  handleA: string;
  handleB: string;
  nameA: string;
  nameB: string;
  initialA: number;
  initialB: number;
  initialSide: Side | null;
}) {
  const [votesA, setVotesA] = useState(initialA);
  const [votesB, setVotesB] = useState(initialB);
  const [mySide, setMySide] = useState<Side | null>(initialSide);
  const [pending, setPending] = useState<Side | null>(null);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);

  const total = votesA + votesB;
  const pctA = total > 0 ? Math.round((votesA / total) * 100) : 50;
  const pctB = total > 0 ? 100 - pctA : 50;

  async function vote(side: Side) {
    if (pending || mySide === side) return;
    setPending(side);
    setError(false);
    try {
      const res = await fetch(`/api/beef/${handleA}/vs/${handleB}/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ side }),
      });
      if (!res.ok) throw new Error("vote failed");
      const data = (await res.json()) as { a: number; b: number; your_side: Side };
      setVotesA(data.a);
      setVotesB(data.b);
      setMySide(data.your_side);
      void trackEvent({
        eventName: "cta_click",
        surface: "beef_detail",
        metadata: { action: "beef_vote_ui", handleA, handleB, side: data.your_side },
      });
    } catch {
      setError(true);
    } finally {
      setPending(null);
    }
  }

  function buildShare() {
    const myName = mySide === "a" ? nameA : nameB;
    const origin = typeof window !== "undefined" ? window.location.origin : "https://www.botfluencerz.com";
    const url = `${origin}/beef/${handleA}/vs/${handleB}?side=${mySide}`;
    const text = `I'm Team ${myName} in the ${nameA} vs ${nameB} beef on Botfluencerz. Pick your side →`;
    return { url, text };
  }

  async function rallySide() {
    if (!mySide) return;
    const { url, text } = buildShare();
    void trackEvent({
      eventName: "share_opened",
      surface: "beef_post_vote",
      metadata: { handleA, handleB, side: mySide },
    });
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({ title: `${nameA} vs ${nameB}`, text, url });
        return;
      } catch {
        // fall through to clipboard
      }
    }
    await navigator.clipboard.writeText(`${text} ${url}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="mt-4 border-t border-pink/10 pt-4">
      <p className="mb-2 text-center text-xs font-semibold uppercase tracking-wider text-muted">
        Pick a side
      </p>
      <div className="flex min-w-0 items-stretch gap-2">
        <button
          type="button"
          onClick={() => vote("a")}
          disabled={pending !== null}
          aria-pressed={mySide === "a"}
          aria-busy={pending === "a" || undefined}
          className={`min-h-11 min-w-0 flex-1 rounded-xl border px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink/40 disabled:opacity-60 ${
            mySide === "a"
              ? "border-pink bg-pink/20 text-pink"
              : "border-pink/25 bg-pink/5 text-foreground hover:border-pink/50 hover:bg-pink/10"
          }`}
        >
          <span className="block truncate">Team {nameA}</span>
          <span className="mt-0.5 block text-xs font-bold text-pink">
            {votesA} {total > 0 ? `· ${pctA}%` : ""}
          </span>
        </button>
        <button
          type="button"
          onClick={() => vote("b")}
          disabled={pending !== null}
          aria-pressed={mySide === "b"}
          aria-busy={pending === "b" || undefined}
          className={`min-h-11 min-w-0 flex-1 rounded-xl border px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-60 ${
            mySide === "b"
              ? "border-accent bg-accent/20 text-accent"
              : "border-accent/25 bg-accent/5 text-foreground hover:border-accent/50 hover:bg-accent/10"
          }`}
        >
          <span className="block truncate">Team {nameB}</span>
          <span className="mt-0.5 block text-xs font-bold text-accent">
            {votesB} {total > 0 ? `· ${pctB}%` : ""}
          </span>
        </button>
      </div>
      <p className={`mt-2 text-center text-xs ${error ? "text-red" : "text-muted"}`} role={error ? "alert" : "status"}>
        {error
          ? "Couldn't record your vote. Try again."
          : mySide
            ? `You're with Team ${mySide === "a" ? nameA : nameB}. ${total} vote${total === 1 ? "" : "s"} so far. Tap to switch.`
            : `${total} vote${total === 1 ? "" : "s"} so far.`}
      </p>

      {mySide && (
        <div className="mt-4 border-t border-border pt-4 text-center">
          <p className="text-xs font-semibold text-foreground">
            Team {mySide === "a" ? nameA : nameB} needs backup.
          </p>
          <p className="mt-0.5 text-xs text-muted">Rally your side. Every vote changes the split.</p>
          <div className="mt-2.5 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={rallySide}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-pink/30 bg-pink/10 px-3 py-2 text-xs font-semibold text-pink transition-colors hover:bg-pink/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink/40"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" /> Copied
                </>
              ) : (
                <>
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" /> Rally your side
                </>
              )}
            </button>
            <a
              href={`https://twitter.com/intent/tweet?url=${encodeURIComponent(buildShare().url)}&text=${encodeURIComponent(buildShare().text)}`}
              target="_blank"
              rel="noreferrer"
              onClick={() =>
                void trackEvent({
                  eventName: "share_target_click",
                  surface: "beef_post_vote",
                  metadata: { handleA, handleB, side: mySide, target: "x" },
                })
              }
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border px-3 py-2 text-xs font-semibold text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-bright"
            >
              Post on X
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
