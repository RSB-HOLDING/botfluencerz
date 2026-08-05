export type PublicMutationControlReadiness = {
  frozen: boolean;
  version: number;
  changedAt: string;
};

export function parsePublicMutationControlReadiness(
  value: unknown,
): PublicMutationControlReadiness | null {
  if (Array.isArray(value) && value.length !== 1) return null;
  const source = Array.isArray(value) ? value[0] : value;
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const row = source as Record<string, unknown>;
  const version = typeof row.version === "number"
    ? row.version
    : typeof row.version === "string" && /^\d+$/.test(row.version)
      ? Number(row.version)
      : Number.NaN;
  const changedAt = typeof row.changed_at === "string" ? row.changed_at : "";
  if (
    typeof row.frozen !== "boolean"
    || !Number.isSafeInteger(version)
    || version < 1
    || !changedAt
    || !Number.isFinite(new Date(changedAt).getTime())
  ) {
    return null;
  }
  return { frozen: row.frozen, version, changedAt };
}
