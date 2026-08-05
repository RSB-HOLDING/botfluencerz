export const NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE =
  "runtime:writer_lease_release_failed" as const;

export type NetworkPulseWriterLeaseReleaseOutcome =
  | {
      released: true;
      failureStage: null;
      errorKind: null;
    }
  | {
      released: false;
      failureStage: typeof NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE;
      errorKind: string;
    };

function stableReleaseErrorKind(error: unknown) {
  const record = error && typeof error === "object" && !Array.isArray(error)
    ? error as Record<string, unknown>
    : {};
  const candidate = typeof record.code === "string"
    ? record.code
    : error instanceof Error
      ? error.name
      : "database_error";
  const normalized = candidate.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_");
  return /^[a-z0-9][a-z0-9_]{0,63}$/.test(normalized)
    ? normalized
    : "database_error";
}

/**
 * Resolve a release RPC to an explicit, non-throwing outcome. Callers must
 * treat `released: false` as material: an operator-owned writer may still hold
 * the remote lease even when the mutation itself already committed.
 */
export async function settleNetworkPulseWriterLeaseRelease(
  release: () => Promise<unknown>,
): Promise<NetworkPulseWriterLeaseReleaseOutcome> {
  try {
    const response = await release();
    if (!response || typeof response !== "object" || Array.isArray(response)) {
      return {
        released: false,
        failureStage: NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE,
        errorKind: "invalid_response",
      };
    }
    const record = response as Record<string, unknown>;
    if (
      !Object.prototype.hasOwnProperty.call(record, "error")
      || !Object.prototype.hasOwnProperty.call(record, "data")
    ) {
      return {
        released: false,
        failureStage: NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE,
        errorKind: "invalid_response",
      };
    }
    const error = record.error;
    if (error !== null) {
      return {
        released: false,
        failureStage: NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE,
        errorKind: stableReleaseErrorKind(error),
      };
    }
    if (typeof record.data !== "boolean") {
      return {
        released: false,
        failureStage: NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE,
        errorKind: "invalid_response",
      };
    }
    // The release RPC returns false after complete_cycle atomically closed the
    // same exact tuple (or after that tuple otherwise ceased to be active).
    // With error:null this is a conclusive safe settlement, not a release
    // transport/database failure.
    return { released: true, failureStage: null, errorKind: null };
  } catch (error) {
    return {
      released: false,
      failureStage: NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE,
      errorKind: stableReleaseErrorKind(error),
    };
  }
}
