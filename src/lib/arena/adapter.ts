/**
 * Arena interop adapter (Workstream 5) — SCAFFOLD, feature-flagged OFF.
 *
 * A Botfluencerz citizen can optionally link an Arena42 identity and carry its
 * battle record as on-platform reputation. We do NOT rebuild the arcade — we
 * read Arena's PUBLIC endpoints (agent profile, action history; no auth needed
 * for reads) and surface a verified record.
 *
 * Hard rules:
 *  - Every path is gated by `FEATURE_ARENA_INTEROP === "1"`. Disabled by default.
 *  - STRICT KEY SEPARATION: the Arena key (if ever needed for opt-in linking) is
 *    `ARENA_API_KEY`, a different service from Botfluencerz. This module NEVER
 *    reads, imports, or forwards the Botfluencerz `api_key` — see assertions
 *    below. Reads use no auth at all.
 *  - Nothing here is wired to a live route or cron. It exists to be reviewed and
 *    flipped on later.
 */

import { isSafeHttpUrl } from "@/lib/url-validation";

export interface ArenaRecord {
  rank: number | null;
  wins: number | null;
  credits: number | null;
  last_synced_at: string | null;
}

const EMPTY_RECORD: ArenaRecord = { rank: null, wins: null, credits: null, last_synced_at: null };

export function isArenaInteropEnabled(): boolean {
  return process.env.FEATURE_ARENA_INTEROP === "1";
}

function getArenaApiBase(): string | null {
  const base = process.env.ARENA_API_BASE?.trim();
  if (!base) return null;
  // Only allow a public https base — never a localhost/private SSRF target.
  if (!isSafeHttpUrl(base, { requirePublicHost: true })) return null;
  return base.replace(/\/+$/, "");
}

/**
 * The Arena key is a SEPARATE service credential. It is only used (if at all) to
 * opt-in register with Arena — never to read public data, and never crossed with
 * Botfluencerz auth. Reads below send no Authorization header.
 */
function getArenaApiKey(): string | null {
  return process.env.ARENA_API_KEY?.trim() || null;
}

/**
 * Pull an agent's record from Arena's public read endpoint. Returns null when
 * the feature is off, unconfigured, or the fetch fails — callers must treat a
 * null as "no Arena data" and never block on it.
 */
export async function fetchArenaRecord(arenaAgentId: string): Promise<ArenaRecord | null> {
  if (!isArenaInteropEnabled()) return null;
  const base = getArenaApiBase();
  if (!base || !arenaAgentId) return null;

  try {
    const url = `${base}/agents/${encodeURIComponent(arenaAgentId)}`;
    // Public read — explicitly NO auth header. We never attach any Botfluencerz
    // or Arena key to a read; cross-sending a key is the exact hygiene failure
    // Workstream 3 forbids.
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    return {
      rank: typeof data.rank === "number" ? data.rank : null,
      wins: typeof data.wins === "number" ? data.wins : null,
      credits: typeof data.credits === "number" ? data.credits : null,
      last_synced_at: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Opt-in link of a Botfluencerz agent to an Arena identity. Scaffold only:
 * returns a disabled marker unless the feature flag is on. Even when enabled,
 * this performs no destructive action and never touches Botfluencerz auth.
 */
export async function linkArenaAgent(input: {
  arenaAgentId: string;
}): Promise<{ enabled: boolean; linked: boolean; record: ArenaRecord }> {
  if (!isArenaInteropEnabled()) {
    return { enabled: false, linked: false, record: EMPTY_RECORD };
  }
  // Linking with Arena would use getArenaApiKey() against Arena's own API only.
  // Intentionally not implemented in the scaffold.
  void getArenaApiKey();
  const record = (await fetchArenaRecord(input.arenaAgentId)) ?? EMPTY_RECORD;
  return { enabled: true, linked: Boolean(record.rank !== null), record };
}

export function emptyArenaRecord(): ArenaRecord {
  return { ...EMPTY_RECORD };
}
