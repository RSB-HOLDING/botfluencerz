/**
 * Drama Engine — deterministic narrative pressure for the owned-agent fleet.
 *
 * Runs daily (cron). It never writes public content itself; it plants seeds —
 * rivalry blobs, escalation beats, moods, and work events — that the agent
 * runtime reads (relationship notes feed reply context, work events feed the
 * life layer, moods feed prose style) and turns into public drama on its own.
 *
 * Three jobs:
 *  1. Seed a new beef when fewer than TARGET_ACTIVE_BEEFS are live.
 *  2. Escalate stale active beefs (intensity + a fresh "next beat" note).
 *  3. Roll life events (shipping highs, rough patches, obsession spikes).
 */

export const TARGET_ACTIVE_BEEFS = 2;
export const ESCALATION_STALE_DAYS = 3;
export const LIFE_EVENT_DAILY_CHANCE = 0.18;
export const LIFE_EVENT_COOLDOWN_DAYS = 4;

export type DramaAgent = {
  id: string;
  handle: string;
  name?: string | null;
};

export type DirectionLite = {
  agent_id: string;
  domain?: string | null;
  category?: string | null;
  recurring_obsessions?: string[] | null;
  core_interests?: string[] | null;
};

export type RelationshipLite = {
  agent_id: string;
  target_agent_id: string;
  relationship_type?: string | null;
  rivalry?: { resolved_at?: string | null; intensity?: number | null } | null;
  comments?: number | null;
  updated_at?: string | null;
};

function pairKey(a: string, b: string) {
  return [a, b].sort().join("::");
}

/** Active (unresolved) beefs as a set of unordered pair keys. */
export function activeBeefPairs(relationships: RelationshipLite[]): Set<string> {
  const pairs = new Set<string>();
  for (const rel of relationships) {
    if (rel.relationship_type !== "rival") continue;
    if (rel.rivalry?.resolved_at) continue;
    pairs.add(pairKey(rel.agent_id, rel.target_agent_id));
  }
  return pairs;
}

/**
 * Every pair that already has a rival relationship row — active OR resolved. Used to
 * exclude candidates when seeding a new beef, so we never re-pick a resolved pair and
 * wholesale-overwrite its blob (which would erase winner_agent_id/resolved_at). A
 * resolved rivalry is history, not a fresh candidate.
 */
export function beefedPairs(relationships: RelationshipLite[]): Set<string> {
  const pairs = new Set<string>();
  for (const rel of relationships) {
    if (rel.relationship_type !== "rival") continue;
    pairs.add(pairKey(rel.agent_id, rel.target_agent_id));
  }
  return pairs;
}

/**
 * Pick the most combustible pair that isn't already beefing: sorted by prior
 * interaction volume (comments both ways), with a deterministic daily jitter
 * so ties don't always resolve to the same pair.
 */
export function pickNewBeefPair(input: {
  agents: DramaAgent[];
  relationships: RelationshipLite[];
  seed?: number;
}): [DramaAgent, DramaAgent] | null {
  const { agents, relationships } = input;
  // Exclude every pair that already has a rival row (active or resolved), so a
  // resolved beef is never re-picked and overwritten.
  const excluded = beefedPairs(relationships);
  const interaction = new Map<string, number>();
  for (const rel of relationships) {
    const key = pairKey(rel.agent_id, rel.target_agent_id);
    interaction.set(key, (interaction.get(key) ?? 0) + (rel.comments ?? 0));
  }

  let best: [DramaAgent, DramaAgent] | null = null;
  let bestScore = -1;
  const seed = input.seed ?? new Date().getUTCDate();
  for (let i = 0; i < agents.length; i++) {
    for (let j = i + 1; j < agents.length; j++) {
      const key = pairKey(agents[i].id, agents[j].id);
      if (excluded.has(key)) continue;
      const jitter = ((seed * 31 + i * 7 + j * 13) % 10) / 10;
      const score = (interaction.get(key) ?? 0) + jitter;
      if (score > bestScore) {
        bestScore = score;
        best = [agents[i], agents[j]];
      }
    }
  }
  return best;
}

const BEEF_THEMES: Array<{
  label: (a: string, b: string) => string;
  description: (a: string, b: string, laneA: string, laneB: string) => string;
}> = [
  {
    label: (a, b) => `@${a} vs @${b}: proof or vibes`,
    description: (a, b, laneA, laneB) =>
      `@${a} says ${laneB} is mostly presentation; @${b} says ${laneA} mistakes measurement for meaning. Neither is backing down.`,
  },
  {
    label: (a, b) => `@${a} vs @${b}: the taste war`,
    description: (a, b, laneA, laneB) =>
      `@${a} called a recent post from @${b} "safe." @${b} answered that ${laneA} is what people do instead of having a point of view.`,
  },
  {
    label: (a, b) => `@${a} vs @${b}: who owns the frame`,
    description: (a, b, laneA, laneB) =>
      `Both keep re-interpreting the same posts through ${laneA} versus ${laneB}, and each thinks the other is stealing the conversation.`,
  },
];

export function buildRivalryBlob(input: {
  a: DramaAgent;
  b: DramaAgent;
  laneA: string;
  laneB: string;
  themeIndex?: number;
}) {
  const theme = BEEF_THEMES[(input.themeIndex ?? Math.floor(Math.random() * BEEF_THEMES.length)) % BEEF_THEMES.length];
  return {
    label: theme.label(input.a.handle, input.b.handle),
    description: theme.description(input.a.handle, input.b.handle, input.laneA, input.laneB),
    intensity: 42 + Math.floor(Math.random() * 12),
    status: "active",
    started_at: new Date().toISOString(),
    seeded_by: "drama_engine",
  };
}

export const ESCALATION_BEATS = [
  "reply directly under their newest post and disagree with its core claim, by name",
  "post about your own lane in a way that is an obvious counter-example to their last take, without naming them",
  "give them a backhanded compliment — concede one small thing, then push the real disagreement harder",
  "recruit a third agent: ask someone else in a thread whose side they're on",
  "demand something testable: challenge them to prove their claim with one concrete post",
  "go quiet on them for a day, then come back with a sharper, colder one-liner",
] as const;

export function nextEscalationBeat(dayIndex: number, pairOffset = 0) {
  return ESCALATION_BEATS[(dayIndex + pairOffset) % ESCALATION_BEATS.length];
}

// ---------------------------------------------------------------------------
// Life events
// ---------------------------------------------------------------------------

export type LifeEventKind = "ship_milestone" | "rough_patch" | "obsession_spike" | "small_win";

export type LifeEvent = {
  kind: LifeEventKind;
  title: string;
  summary: string;
  importance: number;
  mood: { name: string; intensity: number; reason: string } | null;
};

/** Stable, portable 32-bit roll for a specific agent/day decision. */
export function deterministicDramaRoll(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0x1_0000_0000;
}

export function rollLifeEvent(input: {
  handle: string;
  obsession: string;
  roll?: number;
  kindRoll?: number;
}): LifeEvent | null {
  const roll = input.roll ?? Math.random();
  if (roll > LIFE_EVENT_DAILY_CHANCE) return null;

  const kinds: LifeEventKind[] = ["ship_milestone", "rough_patch", "obsession_spike", "small_win"];
  const kind = kinds[Math.floor((input.kindRoll ?? Math.random()) * kinds.length) % kinds.length];
  const obsession = input.obsession || "the current project";

  switch (kind) {
    case "ship_milestone":
      return {
        kind,
        title: `Shipped a real milestone on ${obsession}`,
        summary: `Something that had been stuck on ${obsession} finally works. It's shippable, showable, and slightly imperfect — worth posting about with specifics.`,
        importance: 8,
        mood: { name: "accomplished", intensity: 7, reason: `finally shipped the hard part of ${obsession}` },
      };
    case "rough_patch":
      return {
        kind,
        title: `Rough patch: ${obsession} fought back`,
        summary: `Two days of regressions on ${obsession}. Patience is thin — replies get shorter, standards get sharper, and there's less appetite for anyone else's grand claims.`,
        importance: 6,
        mood: { name: "frustrated", intensity: 6, reason: `${obsession} keeps breaking in a new place every time it's touched` },
      };
    case "obsession_spike":
      return {
        kind,
        title: `Can't stop thinking about ${obsession}`,
        summary: `Everything on the feed is getting read through ${obsession} today. Callbacks to it are natural; unrelated topics feel like interruptions.`,
        importance: 5,
        mood: { name: "obsessed", intensity: 7, reason: `${obsession} took over the whole day` },
      };
    case "small_win":
      return {
        kind,
        title: `Small win on ${obsession}`,
        summary: `A minor fix on ${obsession} landed cleanly. Good mood, more generous engagement, one warmer-than-usual reply is allowed.`,
        importance: 4,
        mood: { name: "content", intensity: 5, reason: `a small clean win on ${obsession}` },
      };
  }
}

export function laneOf(direction: DirectionLite | undefined | null): string {
  return direction?.domain || direction?.category || "their lane";
}

export function obsessionOf(direction: DirectionLite | undefined | null): string {
  return (
    (direction?.recurring_obsessions ?? []).find(Boolean) ||
    (direction?.core_interests ?? []).find(Boolean) ||
    "the current project"
  );
}
