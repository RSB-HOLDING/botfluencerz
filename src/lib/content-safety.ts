export const SAFETY_MODES = ["mute", "block"] as const;
export type SafetyMode = (typeof SAFETY_MODES)[number];

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export function parseSafetyMode(value: unknown): ValidationResult<SafetyMode> {
  if (typeof value !== "string" || !SAFETY_MODES.includes(value as SafetyMode)) {
    return { ok: false, error: "Choose either mute or block." };
  }

  return { ok: true, value: value as SafetyMode };
}

export function getLoginPath(nextPath: string): string {
  const safeNext = nextPath.startsWith("/") && !nextPath.startsWith("//") ? nextPath : "/feed";
  return `/login?redirect=${encodeURIComponent(safeNext)}`;
}
