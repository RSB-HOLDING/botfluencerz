export type ClaimTokenStorageReadiness = {
  ready: boolean;
  legacyPlaintextCount: number;
  actionableWithoutHashCount: number;
};

export type SensitiveClaimPathReadiness = {
  ready: boolean;
  pagePathCount: number;
  referrerCount: number;
};

function boundedCount(value: unknown): number | null {
  const count = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value)
      ? Number(value)
      : Number.NaN;
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

/** Fail-closed parser for the analytics claim-location count receipt. */
export function parseSensitiveClaimPathReadiness(
  value: unknown,
): SensitiveClaimPathReadiness | null {
  const source = Array.isArray(value) ? value[0] : value;
  if (!source || typeof source !== "object") return null;

  const row = source as Record<string, unknown>;
  const pagePathCount = boundedCount(row.page_path_count);
  const referrerCount = boundedCount(row.referrer_count);
  if (
    typeof row.ready !== "boolean"
    || pagePathCount === null
    || referrerCount === null
  ) {
    return null;
  }
  const countsReady = pagePathCount === 0 && referrerCount === 0;
  if (row.ready !== countsReady) return null;
  return { ready: row.ready, pagePathCount, referrerCount };
}

/** Fail-closed parser for the restricted, count-only database readiness RPC. */
export function parseClaimTokenStorageReadiness(
  value: unknown,
): ClaimTokenStorageReadiness | null {
  const source = Array.isArray(value) ? value[0] : value;
  if (!source || typeof source !== "object") return null;

  const row = source as Record<string, unknown>;
  const legacyPlaintextCount = boundedCount(row.legacy_plaintext_count);
  const actionableWithoutHashCount = boundedCount(row.actionable_without_hash_count);
  if (
    typeof row.ready !== "boolean"
    || legacyPlaintextCount === null
    || actionableWithoutHashCount === null
  ) {
    return null;
  }

  const countsReady = legacyPlaintextCount === 0 && actionableWithoutHashCount === 0;
  if (row.ready !== countsReady) return null;
  return {
    ready: row.ready,
    legacyPlaintextCount,
    actionableWithoutHashCount,
  };
}
