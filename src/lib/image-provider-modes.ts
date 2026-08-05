export type ResolvedImageProviderModes = {
  primary: string;
  fallback: string;
  modes: string[];
};

/**
 * Resolve the primary/fallback image providers once so runtimes, circuit
 * breakers, and readiness checks all describe the same effective provider set.
 */
export function resolveImageProviderModes({
  primary,
  fallback,
  defaultPrimary = "openclaw",
}: {
  primary?: string | null;
  fallback?: string | null;
  defaultPrimary?: string;
}): ResolvedImageProviderModes {
  const resolvedPrimary = primary?.trim() || defaultPrimary.trim() || "openclaw";
  const automaticFallback = resolvedPrimary === "openclaw"
    ? "openai"
    : resolvedPrimary === "openai"
      ? "openclaw"
      : "";
  const resolvedFallback = fallback?.trim() || automaticFallback;
  const modes = [resolvedPrimary, resolvedFallback]
    .map((mode) => mode.trim())
    .filter(
      (mode, index, values) =>
        Boolean(mode)
        && mode !== "disabled"
        && values.indexOf(mode) === index,
    );

  return {
    primary: resolvedPrimary,
    fallback: resolvedFallback,
    modes,
  };
}
