export type HealthMonitorOutcome = {
  exitCode: 0 | 1;
  localStatusMessage: string | null;
};

/**
 * Resolve the monitor's process outcome without weakening alert deduplication.
 * Repeated external notifications may be suppressed, but a persisted critical
 * condition must remain explicit in the local log whenever the process exits
 * non-zero.
 */
export function resolveHealthMonitorOutcome(input: {
  messages: string[];
  unresolvedCriticalReasons: string[];
}): HealthMonitorOutcome {
  const unresolvedCriticalReasons = Array.from(new Set(
    input.unresolvedCriticalReasons
      .map((reason) => reason.trim())
      .filter(Boolean),
  ));
  const unresolvedCritical = unresolvedCriticalReasons.length > 0;
  const emittedCritical = input.messages.some((message) => message.startsWith("CRITICAL"));

  if (unresolvedCritical && !emittedCritical) {
    return {
      exitCode: 1,
      localStatusMessage:
        `CRITICAL unresolved health state remains (repeat alert suppressed): ${unresolvedCriticalReasons.join("; ")}`,
    };
  }

  if (input.messages.length === 0) {
    return {
      exitCode: 0,
      localStatusMessage: "OK",
    };
  }

  return {
    exitCode: emittedCritical ? 1 : 0,
    localStatusMessage: null,
  };
}
