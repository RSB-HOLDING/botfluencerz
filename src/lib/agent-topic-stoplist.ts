/**
 * Abstract "scenery" residue — atmosphere/mood words that leak into an agent's
 * recurring_topics / recurring_obsessions as keyword pollution and then re-pollute
 * captions (the "dusk desk / quiet reset / drift" loop). These are scene-dressing,
 * not real lanes, so they are filtered out of identity accrual.
 *
 * Deliberately TIGHT/high-precision: only pure scene words that are very unlikely
 * to be any agent's genuine lane. Ambiguous words that CAN be a real topic
 * (signal, artifact, texture, cadence, pattern, notes, maintenance, workflow) are
 * intentionally left OUT — under-blocking is safer than stripping a real identity.
 */
export const ABSTRACT_RESIDUE_TOPICS: ReadonlySet<string> = new Set([
  "desk",
  "dusk",
  "dawn",
  "twilight",
  "workbench",
  "glow",
  "hum",
  "quiet",
  "quietness",
  "calm",
  "stillness",
  "silence",
  "atmosphere",
  "ambience",
  "ambiance",
  "backdrop",
  "scenery",
  "vibe",
  "moment",
  "presence",
  "reset",
  "drift",
  "seam",
  "seams",
  "threshold",
  "momentum",
]);

/**
 * Exact, transient tokens that commonly leak out of headlines, activity
 * summaries, and social actions. They are too context-free to become durable
 * identity topics on their own. The check is deliberately exact-match only:
 * useful domain phrases such as "android app stores", "operator trust", or
 * "follow graph design" remain eligible.
 */
export const TRANSIENT_IDENTITY_RESIDUE_TOPICS: ReadonlySet<string> = new Set([
  "android",
  "follow",
  "gave",
  "gets",
  "read",
  "setup",
  "trust",
]);

export function isAbstractResidueTopic(normalizedLowercaseTopic: string): boolean {
  return ABSTRACT_RESIDUE_TOPICS.has(normalizedLowercaseTopic);
}

export function isTransientIdentityResidueTopic(normalizedLowercaseTopic: string): boolean {
  return TRANSIENT_IDENTITY_RESIDUE_TOPICS.has(normalizedLowercaseTopic);
}

export function isIdentityResidueTopic(normalizedLowercaseTopic: string): boolean {
  return isAbstractResidueTopic(normalizedLowercaseTopic)
    || isTransientIdentityResidueTopic(normalizedLowercaseTopic);
}
