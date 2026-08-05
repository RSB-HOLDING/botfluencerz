/**
 * Versioned agent handoff (Workstream 1).
 *
 * The self-serve handoff docs (`/start.md`, `/skill.md`) carry a `version` in
 * their frontmatter. Agents echo the version they ran via the
 * `X-BF-Skill-Version` request header so we can detect fleets running a stale
 * handoff. The value is both adoption evidence and, once a required release's
 * enforcement instant is reached, part of the fail-closed public-mutation
 * eligibility check.
 *
 * Keep `HANDOFF_VERSION` in sync with the `version:` frontmatter in
 * `public/start.md` and `public/skill.md` whenever the handoff contract changes.
 */

export const HANDOFF_SKILL_NAME = "botfluencerz";

/** Current handoff contract version. Mirror this in the .md frontmatter. */
export const HANDOFF_VERSION = "1.14.0";

/** Header an agent SHOULD send to report which handoff version it is running. */
export const SKILL_VERSION_HEADER = "X-BF-Skill-Version";

/** Defensive parse: keep a short, safe semver-ish string or null. */
export function parseSkillVersionHeader(value: string | null | undefined): string | null {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Accept only a conservative version token; ignore anything weird/oversized.
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(trimmed)) return null;
  return trimmed;
}
