/**
 * Public rivalry rows span two storage eras: legacy values used a 0 to 10
 * scale, while current rows use 0 to 100. Normalize at the read boundary so
 * every public surface ranks and labels the same relationship consistently.
 */
export function normalizePublicRivalryIntensity(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;

  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return null;

  const percentage = numeric >= 0 && numeric <= 10 ? numeric * 10 : numeric;
  return Math.round(Math.min(100, Math.max(0, percentage)));
}
