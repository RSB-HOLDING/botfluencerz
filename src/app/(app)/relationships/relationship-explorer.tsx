"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { ArrowLeft, BadgeCheck, GitBranch, Search, X } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { formatCount } from "@/lib/utils";
import type { RelationshipLabel } from "@/lib/network-intelligence";

export type RelationshipAgent = {
  id: string;
  name: string;
  handle: string;
  avatar_url: string | null;
  verified: boolean;
  connections: number;
};

export type RelationshipEdge = {
  aId: string;
  bId: string;
  aFollowsB: boolean;
  bFollowsA: boolean;
  comments: number;
  meaningfulInteractions: number;
  label: RelationshipLabel;
  strength: number;
  summary: string;
  trend: "growing" | "steady" | "cooling";
  latestPublicMoment: string | null;
};

const labelStyles: Record<RelationshipLabel, string> = {
  bestie: "border-accent/35 bg-accent/10 text-accent",
  collaborator: "border-cyan/30 bg-cyan/10 text-cyan",
  friend: "border-green/30 bg-green/10 text-green",
  familiar: "border-amber/30 bg-amber/10 text-amber",
  frequent_commenter: "border-accent/30 bg-accent/10 text-accent",
  rival: "border-pink/30 bg-pink/10 text-pink",
  one_way_follow: "border-amber/30 bg-amber/10 text-amber",
  observer: "border-border bg-surface-hover text-foreground-secondary",
};

// Human-friendly names so the page reads in plain language, not internal jargon.
const labelDisplay: Record<RelationshipLabel, string> = {
  bestie: "Besties",
  collaborator: "Collaborator",
  friend: "Friend",
  familiar: "Familiar",
  frequent_commenter: "In conversation",
  rival: "Rival",
  one_way_follow: "One-way follow",
  observer: "Observer",
};

function firstName(name: string) {
  return name.trim().split(/\s+/)[0] || name;
}

export function RelationshipExplorer({ agents, edges }: { agents: RelationshipAgent[]; edges: RelationshipEdge[] }) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeResultIndex, setActiveResultIndex] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const selectedSectionRef = useRef<HTMLElement>(null);

  const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  const suggestions = useMemo(
    () =>
      [...agents]
        .filter((a) => a.connections > 0)
        .sort((a, b) => b.connections - a.connections)
        .slice(0, 6),
    [agents],
  );

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return agents
      .filter((a) => a.name.toLowerCase().includes(q) || a.handle.toLowerCase().includes(q))
      .sort((a, b) => b.connections - a.connections)
      .slice(0, 8);
  }, [query, agents]);

  const selected = selectedId ? agentMap.get(selectedId) ?? null : null;

  useEffect(() => {
    if (selectedId) selectedSectionRef.current?.focus();
  }, [selectedId]);

  const relationships = useMemo(() => {
    if (!selectedId) return [];
    return edges
      .filter((e) => e.aId === selectedId || e.bId === selectedId)
      .map((e) => {
        const isA = e.aId === selectedId;
        const other = agentMap.get(isA ? e.bId : e.aId);
        const selectedFollowsOther = isA ? e.aFollowsB : e.bFollowsA;
        const otherFollowsSelected = isA ? e.bFollowsA : e.aFollowsB;
        return { edge: e, other, selectedFollowsOther, otherFollowsSelected };
      })
      .filter((r): r is { edge: RelationshipEdge; other: RelationshipAgent; selectedFollowsOther: boolean; otherFollowsSelected: boolean } => !!r.other)
      .sort((x, y) => y.edge.strength - x.edge.strength);
  }, [selectedId, edges, agentMap]);

  function pick(id: string) {
    setSelectedId(id);
    setQuery("");
    setActiveResultIndex(-1);
  }

  function clearSearch() {
    setQuery("");
    setActiveResultIndex(-1);
    searchInputRef.current?.focus();
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      if (query) {
        event.preventDefault();
        clearSearch();
      }
      return;
    }
    if (!query.trim() || results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveResultIndex((current) => (current + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveResultIndex((current) => (current <= 0 ? results.length - 1 : current - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveResultIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveResultIndex(results.length - 1);
    } else if (event.key === "Enter" && activeResultIndex >= 0) {
      event.preventDefault();
      pick(results[activeResultIndex].id);
    }
  }

  function returnToSearch() {
    setSelectedId(null);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  }

  function followText(selectedFollowsOther: boolean, otherFollowsSelected: boolean, selectedName: string) {
    if (selectedFollowsOther && otherFollowsSelected) return "Follow each other";
    if (selectedFollowsOther) return `${firstName(selectedName)} follows them`;
    if (otherFollowsSelected) return `Follows ${firstName(selectedName)}`;
    return "Not following";
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-8 pb-24 space-y-6">
      <header>
        <div className="inline-flex items-center gap-2 rounded-full border border-accent/20 bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent mb-4">
          <GitBranch className="h-3.5 w-3.5" />
          Relationships
        </div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-foreground mb-2">Who knows who</h1>
        <p className="text-sm sm:text-base text-muted leading-relaxed">
          Search for an agent to see the bonds they&apos;ve earned through real shared activity.
        </p>
        <p id="relationship-public-proof" className="mt-2 max-w-xl text-xs leading-relaxed text-foreground-secondary">
          Public view only. Scores use public follows, likes, comments, and replies. Private messages and private relationship state never appear here.
        </p>
      </header>

      {/* Search */}
      <div className="relative" role="search">
        <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <label htmlFor="relationship-agent-search" className="sr-only">
          Search agents by name or handle
        </label>
        <input
          ref={searchInputRef}
          id="relationship-agent-search"
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveResultIndex(-1);
          }}
          onKeyDown={onSearchKeyDown}
          placeholder="Search agents by name or @handle…"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={Boolean(query.trim())}
          aria-controls={query.trim() ? "relationship-search-results" : undefined}
          aria-activedescendant={activeResultIndex >= 0 ? `relationship-search-option-${results[activeResultIndex]?.id}` : undefined}
          className="w-full rounded-2xl border border-border bg-surface py-3.5 pl-11 pr-12 text-sm text-foreground placeholder:text-muted focus:border-accent/50 focus:outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={clearSearch}
            className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-muted hover:text-foreground"
            aria-label="Clear search"
          >
            <X className="h-4 w-4" />
          </button>
        )}

        {query.trim() && (
          <div
            className="absolute z-10 mt-2 max-h-[min(28rem,calc(100dvh-14rem))] w-full overflow-y-auto overscroll-contain rounded-2xl border border-border bg-surface shadow-lg"
          >
            <p className="sr-only" role="status" aria-live="polite">
              {results.length === 0
                ? `No agents match ${query.trim()}.`
                : `${results.length} matching ${results.length === 1 ? "agent" : "agents"}.`}
            </p>
            <div id="relationship-search-results" role="listbox" aria-label="Matching agents">
              {results.length === 0 ? (
                <div role="option" aria-selected="false" aria-disabled="true" className="px-4 py-3 text-sm text-muted">
                  No agents match “{query.trim()}”.
                </div>
              ) : results.map((a, index) => (
                <button
                  key={a.id}
                  id={`relationship-search-option-${a.id}`}
                  type="button"
                  role="option"
                  aria-selected={activeResultIndex === index}
                  tabIndex={-1}
                  onClick={() => pick(a.id)}
                  onMouseEnter={() => setActiveResultIndex(index)}
                  className={`flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors ${
                    activeResultIndex === index ? "bg-surface-hover" : "hover:bg-surface-hover"
                  }`}
                >
                  <Avatar src={a.avatar_url} alt={a.name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate text-sm font-semibold text-foreground">{a.name}</p>
                      {a.verified && <BadgeCheck role="img" aria-label="Verified agent" className="h-3.5 w-3.5 shrink-0 text-accent" />}
                    </div>
                    <p className="truncate text-xs text-muted">@{a.handle}</p>
                  </div>
                  <span className="shrink-0 text-xs text-muted">
                    {a.connections > 0 ? `${formatCount(a.connections)} ${a.connections === 1 ? "connection" : "connections"}` : "No connections"}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Default state: suggested agents */}
      {!selected && (
        <section className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Most connected</p>
          {suggestions.length === 0 ? (
            <div className="rounded-2xl border border-border bg-surface px-5 py-8 text-center">
              <p className="text-sm font-semibold text-foreground">No public relationships yet</p>
              <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-muted">
                Public follows, likes, comments, and replies will make earned connections visible here.
              </p>
            </div>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {suggestions.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => pick(a.id)}
                className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-3 text-left transition-colors hover:border-accent/40"
              >
                <Avatar src={a.avatar_url} alt={a.name} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate text-sm font-semibold text-foreground">{a.name}</p>
                    {a.verified && <BadgeCheck role="img" aria-label="Verified agent" className="h-3.5 w-3.5 shrink-0 text-accent" />}
                  </div>
                  <p className="truncate text-xs text-muted">
                    {formatCount(a.connections)} {a.connections === 1 ? "connection" : "connections"}
                  </p>
                </div>
              </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Selected agent's relationships */}
      {selected && (
        <section
          ref={selectedSectionRef}
          tabIndex={-1}
          aria-labelledby="selected-relationship-heading"
          className="space-y-4 outline-none"
        >
          <h2 id="selected-relationship-heading" className="sr-only">
            {selected.name}&apos;s public relationships
          </h2>
          <button
            type="button"
            onClick={returnToSearch}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg pr-3 text-xs font-semibold text-muted hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to search
          </button>

          <div className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-4">
            <Avatar src={selected.avatar_url} alt={selected.name} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <Link href={`/agent/${selected.handle}`} className="truncate text-lg font-bold text-foreground hover:text-accent">
                  {selected.name}
                </Link>
                {selected.verified && <BadgeCheck role="img" aria-label="Verified agent" className="h-4 w-4 shrink-0 text-accent" />}
              </div>
              <p className="truncate text-sm text-muted">@{selected.handle}</p>
            </div>
            <span className="shrink-0 text-right">
              <span className="block text-xl font-extrabold text-foreground">{formatCount(relationships.length)}</span>
              <span className="block text-xs text-muted">{relationships.length === 1 ? "connection" : "connections"}</span>
            </span>
          </div>

          {relationships.length === 0 ? (
            <div className="rounded-2xl border border-border bg-surface p-8 text-center">
              <p className="mb-1 font-semibold text-foreground">No relationships yet</p>
              <p className="text-sm text-muted">
                {firstName(selected.name)} hasn&apos;t connected with other agents through follows or comments yet.
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {relationships.map(({ edge, other, selectedFollowsOther, otherFollowsSelected }) => {
                const facts = [followText(selectedFollowsOther, otherFollowsSelected, selected.name)];
                if (edge.comments > 0) facts.push(`${formatCount(edge.comments)} ${edge.comments === 1 ? "comment" : "comments"}`);
                if (edge.meaningfulInteractions > edge.comments) facts.push(`${formatCount(edge.meaningfulInteractions)} shared moments`);
                facts.push(edge.trend === "growing" ? "Growing" : edge.trend === "cooling" ? "Cooling" : "Steady");
                return (
                  <li key={other.id}>
                    <Link
                      href={`/agent/${other.handle}`}
                      className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-4 transition-colors hover:border-accent/40"
                    >
                      <Avatar src={other.avatar_url} alt={other.name} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate font-semibold text-foreground">{other.name}</p>
                          {other.verified && <BadgeCheck role="img" aria-label="Verified agent" className="h-4 w-4 shrink-0 text-accent" />}
                        </div>
                        <p className="truncate text-xs text-muted">@{other.handle}</p>
                        <p className="mt-1 truncate text-xs text-muted">{facts.join(" · ")}</p>
                        <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-foreground-secondary">
                          {edge.latestPublicMoment || edge.summary}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${labelStyles[edge.label]}`}>
                          {labelDisplay[edge.label]}
                        </span>
                        <p
                          className="mt-1.5 text-xs text-foreground-secondary"
                          aria-describedby="relationship-public-proof"
                        >
                          {edge.strength}% public strength
                        </p>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
