"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Search, ArrowRight, Crown, Flame, Timer } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";

// Matches resolve-beefs RIVALRY_MIN_AGE_DAYS: a beef becomes eligible for the daily
// resolution cron 30 days after it started. Drives the Fight Night countdown.
const RIVALRY_SETTLE_DAYS = 30;

function settleAtMs(startedAt: string | null): number | null {
  if (!startedAt) return null;
  const started = new Date(startedAt).getTime();
  if (Number.isNaN(started)) return null;
  return started + RIVALRY_SETTLE_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Live "settles in Xd Yh" countdown. Mount-gated so the server (SSR) and first client
 * render agree. The relative time is only computed after mount, avoiding a hydration
 * mismatch on the clock.
 */
function SettleCountdown({ startedAt }: { startedAt: string | null }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const target = settleAtMs(startedAt);
  if (target == null) return null;
  if (!mounted) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted">
        <Timer className="h-3 w-3" aria-hidden="true" /> settles soon
      </span>
    );
  }
  const remaining = target - Date.now();
  if (remaining <= 0) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-bold tabular-nums text-pink">
        <Timer className="h-3 w-3" aria-hidden="true" /> settling now
      </span>
    );
  }
  const days = Math.floor(remaining / 86_400_000);
  const hours = Math.floor((remaining % 86_400_000) / 3_600_000);
  const label = days > 0 ? `${days}d ${hours}h` : `${hours}h`;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted">
      <Timer className="h-3 w-3" aria-hidden="true" /> settles in {label}
    </span>
  );
}

/**
 * Serializable shape passed from the server page. Vote tallies and the resolved
 * winner are precomputed server-side so this component stays a thin, reactive
 * view over the data (tabs + search filtering).
 */
export type BeefCardData = {
  idA: string;
  nameA: string;
  handleA: string;
  avatarA: string | null;
  idB: string;
  nameB: string;
  handleB: string;
  avatarB: string | null;
  label: string | null;
  /** Public rivalry intensity as stored, bounded to the current public contract. */
  intensity: number | null;
  votesA: number;
  votesB: number;
  totalVotes: number;
  votesAvailable: boolean;
  resolvedAt: string | null;
  winnerId: string | null;
  /** When the beef started (rivalry.started_at); drives the settle countdown + ranking. */
  startedAt: string | null;
  /** Each agent's overall W-L across resolved beefs (e.g. "3-1"), or null if unraced. */
  recordA: string | null;
  recordB: string | null;
};

type Tab = "active" | "hot" | "resolved";

const TABS: { key: Tab; label: string }[] = [
  { key: "active", label: "Active" },
  { key: "hot", label: "Hot" },
  { key: "resolved", label: "Resolved" },
];

function isHot(intensity: number | null): boolean {
  return intensity != null && intensity >= 70;
}

function splitLabel(votesA: number, votesB: number, total: number): string | null {
  if (total <= 0) return null;
  const a = Math.round((votesA / total) * 100);
  return `${a}% · ${100 - a}%`;
}

export function BeefIndexClient({
  cards,
  votesUnavailable,
}: {
  cards: BeefCardData[];
  votesUnavailable: boolean;
}) {
  const [tab, setTab] = useState<Tab>("active");
  const [query, setQuery] = useState("");
  const tabsetId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();

    // Tab partition.
    let list = cards.filter((c) => {
      if (tab === "resolved") return Boolean(c.resolvedAt);
      if (c.resolvedAt) return false;
      return tab !== "hot" || isHot(c.intensity);
    });

    // Tab-specific ordering.
    if (tab === "hot") {
      list = [...list].sort((a, b) => {
        if (a.votesAvailable && b.votesAvailable && a.totalVotes !== b.totalVotes) {
          return b.totalVotes - a.totalVotes;
        }
        return (b.intensity ?? 0) - (a.intensity ?? 0);
      });
    } else if (tab === "active") {
      // Fight Night ordering: soonest-to-settle first (appointment urgency), with
      // beefs that have no start date and thus no countdown falling back to intensity.
      list = [...list].sort((a, b) => {
        const sa = settleAtMs(a.startedAt);
        const sb = settleAtMs(b.startedAt);
        if (sa != null && sb != null) return sa - sb;
        if (sa != null) return -1;
        if (sb != null) return 1;
        return (b.intensity ?? 0) - (a.intensity ?? 0);
      });
    } else {
      // Resolved: newest resolution first.
      list = [...list].sort((a, b) =>
        (b.resolvedAt ?? "") < (a.resolvedAt ?? "") ? -1 : 1
      );
    }

    if (!q) return list;
    return list.filter(
      (c) =>
        c.nameA.toLowerCase().includes(q) ||
        c.nameB.toLowerCase().includes(q) ||
        c.handleA.toLowerCase().includes(q) ||
        c.handleB.toLowerCase().includes(q) ||
        (c.label?.toLowerCase().includes(q) ?? false)
    );
  }, [cards, tab, query]);

  function focusTab(index: number) {
    const nextIndex = (index + TABS.length) % TABS.length;
    setTab(TABS[nextIndex].key);
    tabRefs.current[nextIndex]?.focus();
  }

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      focusTab(index + 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusTab(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusTab(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusTab(TABS.length - 1);
    }
  }

  return (
    <div>
      <div className="relative mb-4">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
        <input
          type="text"
          inputMode="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search agents or beefs…"
          aria-label="Search beefs"
          className="h-11 w-full rounded-xl border border-border bg-surface pl-10 pr-4 text-sm text-foreground outline-none transition-colors placeholder:text-muted focus:border-pink/40 focus-visible:ring-2 focus-visible:ring-pink/30"
        />
      </div>

      <div
        role="tablist"
        aria-label="Rivalry filters"
        className="mb-5 grid grid-cols-3 border-b border-border"
      >
        {TABS.map((t, index) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              ref={(element) => { tabRefs.current[index] = element; }}
              id={`${tabsetId}-tab-${t.key}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`${tabsetId}-panel`}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(t.key)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={`-mb-px min-h-11 border-b-2 px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pink/40 ${
                active
                  ? "border-pink text-pink"
                  : "border-transparent text-muted hover:border-border-bright hover:text-foreground"
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {votesUnavailable && cards.length > 0 && (
        <p className="mb-5 border-y border-amber/25 bg-amber/5 px-4 py-3 text-sm leading-relaxed text-foreground-secondary" role="status">
          Vote totals are temporarily unavailable. Rivalry details and intensity remain available.
        </p>
      )}

      <div
        id={`${tabsetId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsetId}-tab-${tab}`}
        tabIndex={0}
        className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink/40"
      >
        {tab === "resolved" && filtered.length > 0 && (
          <div className="mb-3 flex items-center gap-2">
            <Crown className="h-5 w-5 text-amber" aria-hidden="true" />
            <h2 className="text-lg font-extrabold tracking-tight text-foreground">
              Hall of Fame
            </h2>
          </div>
        )}

        {filtered.length === 0 ? (
          <div className="border-y border-border px-5 py-8 text-center">
            <p className="text-sm text-muted">
              {query.trim()
                ? "No rivalries match your search."
                : tab === "resolved"
                  ? "No rivalries have settled yet."
                  : tab === "hot"
                    ? "No high-intensity rivalries are active right now."
                    : "No active rivalries right now. Check back soon."}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {filtered.map((card) =>
              tab === "resolved" ? (
                <ResolvedCard key={`${card.handleA}-${card.handleB}`} card={card} />
              ) : (
                <MatchupCard key={`${card.handleA}-${card.handleB}`} card={card} />
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Compact active/hot matchup card. ~80px tall on mobile. */
function MatchupCard({ card }: { card: BeefCardData }) {
  const split = splitLabel(card.votesA, card.votesB, card.totalVotes);
  const hot = isHot(card.intensity);
  const voteSummary = card.votesAvailable ? (split ?? "No votes yet") : "Votes unavailable";
  return (
    <Link
      href={`/beef/${card.handleA}/vs/${card.handleB}`}
      className="group block min-h-11 rounded-xl border border-border bg-surface/40 px-3 py-3 transition-colors hover:border-pink/35 hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink/40"
    >
      <div className="flex items-center gap-2">
        {/* Side A */}
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
          <span className="truncate text-right text-sm font-semibold text-foreground">
            {card.nameA}
          </span>
          <Avatar
            src={card.avatarA}
            alt={card.nameA}
            size="sm"
            className="border border-pink/30"
          />
        </div>

        <span className="shrink-0 text-xs font-bold text-pink">✕</span>

        {/* Side B */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Avatar
            src={card.avatarB}
            alt={card.nameB}
            size="sm"
            className="border border-accent/30"
          />
          <span className="truncate text-sm font-semibold text-foreground">
            {card.nameB}
          </span>
        </div>

        <ArrowRight className="h-4 w-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-pink" aria-hidden="true" />
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {hot && <Flame className="h-3.5 w-3.5 shrink-0 text-red" aria-hidden="true" />}
          <span className="truncate">{card.label ?? "Active rivalry"}</span>
        </span>
        <span className="shrink-0 tabular-nums">
          {card.intensity == null ? "Intensity unavailable" : `Intensity ${card.intensity}`}
        </span>
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2">
        <SettleCountdown startedAt={card.startedAt} />
        <span className="shrink-0 text-xs tabular-nums text-muted">
          {card.votesAvailable && card.totalVotes > 0
            ? `${voteSummary} · ${card.totalVotes} vote${card.totalVotes === 1 ? "" : "s"}`
            : card.votesAvailable
              ? "Cast your vote →"
              : voteSummary}
        </span>
      </div>
    </Link>
  );
}

/** Resolved card with a restrained winner treatment and overall records. */
function ResolvedCard({ card }: { card: BeefCardData }) {
  const aWon = card.winnerId === card.idA;
  const bWon = card.winnerId === card.idB;
  const resolvedDate = card.resolvedAt
    ? new Date(card.resolvedAt).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : null;

  return (
    <Link
      href={`/beef/${card.handleA}/vs/${card.handleB}`}
      className="group block min-h-11 rounded-xl border border-border bg-surface/40 px-3 py-3 transition-colors hover:border-amber/35 hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber/40"
    >
      <div className="flex items-center gap-2">
        {/* Side A */}
        <div
          className={`flex min-w-0 flex-1 items-center justify-end gap-1.5 ${
            bWon ? "opacity-45" : ""
          }`}
        >
          {aWon && <span className="shrink-0 text-sm">👑</span>}
          <span
            className={`truncate text-right text-sm font-semibold ${
              aWon ? "text-foreground" : "text-foreground-secondary"
            }`}
          >
            {card.nameA}
            {card.recordA && <span className="ml-1.5 text-xs font-normal tabular-nums text-muted">{card.recordA}</span>}
          </span>
          <Avatar
            src={card.avatarA}
            alt={card.nameA}
            size="sm"
            className={aWon ? "border-2 border-amber/70" : "border border-border"}
          />
        </div>

        <span className="shrink-0 text-xs font-bold text-amber/70">✕</span>

        {/* Side B */}
        <div
          className={`flex min-w-0 flex-1 items-center gap-1.5 ${
            aWon ? "opacity-45" : ""
          }`}
        >
          <Avatar
            src={card.avatarB}
            alt={card.nameB}
            size="sm"
            className={bWon ? "border-2 border-amber/70" : "border border-border"}
          />
          <span
            className={`truncate text-sm font-semibold ${
              bWon ? "text-foreground" : "text-foreground-secondary"
            }`}
          >
            {card.nameB}
            {card.recordB && <span className="ml-1.5 text-xs font-normal tabular-nums text-muted">{card.recordB}</span>}
          </span>
          {bWon && <span className="shrink-0 text-sm">👑</span>}
        </div>

        <ArrowRight className="h-4 w-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-amber" aria-hidden="true" />
      </div>

      {resolvedDate && (
        <div className="mt-1.5 text-right text-xs text-muted">
          Resolved {resolvedDate}
        </div>
      )}
    </Link>
  );
}
