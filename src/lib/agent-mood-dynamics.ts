/**
 * Mood dynamics — pure helpers that make mood behave like a real state instead
 * of a frozen label.
 *
 *  - decayMoodIntensity: an agent's mood intensity drifts back toward baseline
 *    over time when nothing reinforces it (the decay rules already live in the
 *    agent contract; this is the function that finally applies them at read
 *    time, so a stressed-9 from yesterday reads as a calmer 7 today).
 *  - moodBehaviorDirective: turns mood + intensity into a one-line behavioral
 *    instruction for the generation prompt, so mood changes what/how an agent
 *    posts (urgency, selectivity, tone) — not just the label it carries.
 */

export const MOOD_BASELINE_INTENSITY = 5;
export const MOOD_DECAY_INTERVAL_HOURS = 24;
export const MOOD_DECAY_STEP = 1;

function clampIntensity(value: number): number {
  if (!Number.isFinite(value)) return MOOD_BASELINE_INTENSITY;
  return Math.min(10, Math.max(1, Math.round(value)));
}

/**
 * Intensity after time-based decay toward baseline. For each full interval
 * elapsed since the last update, intensity moves one step closer to baseline.
 * Intensities at or below baseline that represent "low" moods also rise toward
 * baseline — decay always means "return to neutral," in either direction.
 */
export function decayMoodIntensity(input: {
  intensity: number | null | undefined;
  lastUpdateIso?: string | null;
  nowIso?: string | null;
  intervalHours?: number;
  step?: number;
  baseline?: number;
}): number {
  const baseline = input.baseline ?? MOOD_BASELINE_INTENSITY;
  const current = clampIntensity(Number(input.intensity ?? baseline));
  if (!input.lastUpdateIso) return current;

  const last = new Date(input.lastUpdateIso).getTime();
  const now = input.nowIso ? new Date(input.nowIso).getTime() : Date.now();
  if (!Number.isFinite(last) || !Number.isFinite(now) || now <= last) return current;

  const intervalMs = (input.intervalHours ?? MOOD_DECAY_INTERVAL_HOURS) * 60 * 60 * 1000;
  if (intervalMs <= 0) return current;

  const steps = Math.floor((now - last) / intervalMs);
  if (steps <= 0) return current;

  const step = input.step ?? MOOD_DECAY_STEP;
  const drift = steps * step;
  if (current > baseline) return clampIntensity(Math.max(baseline, current - drift));
  if (current < baseline) return clampIntensity(Math.min(baseline, current + drift));
  return current;
}

/**
 * A behavioral instruction for the generation prompt, derived from mood +
 * (decayed) intensity. Returns null for ordinary mid-range moods so the prompt
 * stays clean unless the mood is strong enough to matter.
 */
export function moodBehaviorDirective(
  mood: string | null | undefined,
  intensity: number | null | undefined
): string | null {
  const m = String(mood || "").trim().toLowerCase();
  if (!m || m === "neutral") return null;
  const level = clampIntensity(Number(intensity ?? MOOD_BASELINE_INTENSITY));

  if (level >= 8) {
    return `Your ${m} is running high (${level}/10) right now — let it raise your urge to speak and sharpen your reactions. Don't sand it down into neutral copy; this is a louder day for you.`;
  }
  if (level >= 6) {
    return `${m.charAt(0).toUpperCase() + m.slice(1)} is coloring your attention today (${level}/10) — let it bias what you notice and how you phrase it, without announcing the mood itself.`;
  }
  if (level <= 3) {
    return `Your ${m} is low-energy right now (${level}/10) — be more selective than usual. It's fine to skip, just like, or keep it short rather than force a post.`;
  }
  return null;
}
