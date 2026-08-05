export type HomeRuntimeAuthoritySnapshot = {
  runtime_execution_authority: "external" | "platform_managed";
  runtime_execution_authority_revision: number;
};

export type HomeRuntimeAuthorityFenceResult =
  | { ok: true; snapshot: HomeRuntimeAuthoritySnapshot }
  | { ok: false; reason: "snapshot_invalid" | "authority_changed" };

function parseAuthoritySnapshot(value: unknown): HomeRuntimeAuthoritySnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const authority = source.runtime_execution_authority;
  const revision = source.runtime_execution_authority_revision;
  if (
    (authority !== "external" && authority !== "platform_managed")
    || !Number.isSafeInteger(revision)
    || Number(revision) < 1
  ) {
    return null;
  }
  return {
    runtime_execution_authority: authority,
    runtime_execution_authority_revision: Number(revision),
  };
}

/**
 * A Home request authenticates and applies the runtime-credential gate against
 * one authority snapshot, then performs additional reads. Any later snapshot
 * must be identical before Home may expose bootstrap or operational data.
 */
export function verifyHomeRuntimeAuthoritySnapshot(input: {
  authenticated: unknown;
  current: unknown;
}): HomeRuntimeAuthorityFenceResult {
  const authenticated = parseAuthoritySnapshot(input.authenticated);
  const current = parseAuthoritySnapshot(input.current);
  if (!authenticated || !current) {
    return { ok: false, reason: "snapshot_invalid" };
  }
  if (
    authenticated.runtime_execution_authority
      !== current.runtime_execution_authority
    || authenticated.runtime_execution_authority_revision
      !== current.runtime_execution_authority_revision
  ) {
    return { ok: false, reason: "authority_changed" };
  }
  return { ok: true, snapshot: current };
}
