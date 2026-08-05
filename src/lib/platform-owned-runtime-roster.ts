import { createHash } from "node:crypto";

export const PLATFORM_OWNED_RUNTIME_HANDLE_PATTERN = /^[a-z0-9_]{1,30}$/;
export const MANAGED_OBSERVER_ROSTER_SCHEMA_VERSION = 1;
export const MANAGED_OBSERVER_ROSTER_LOCK_SCHEMA_VERSION = 1;

export type PlatformOwnedRuntimeRosterInput = {
  id?: string;
  handle: string;
  owner_id?: string | null;
  runtime_execution_authority?: string | null;
  runtime_execution_operator_id?: string | null;
  verification_status?: string | null;
};

export type ExactRosterPage<T> = {
  data: T[] | null;
  count: number | null;
  error: unknown | null;
};

/**
 * Read a complete owner roster through stable-id keyset pages. `count` is the
 * exact count remaining in the page query (`id > afterId`, or the full count
 * for the first page). Requiring the remaining count to decrease by exactly
 * the rows already proved detects inserts/deletes that cross the cursor while
 * avoiding offset-shift hybrids. Callers that mutate scheduler state must also
 * compare two complete snapshots because a same-count replacement entirely
 * behind the cursor can only be detected by a second snapshot.
 */
export async function collectExactPlatformOwnedRuntimeRoster<T extends { id: string }>(input: {
  readPage: (afterId: string | null, limit: number) => Promise<ExactRosterPage<T>>;
  pageSize?: number;
  maxPages?: number;
}): Promise<T[]> {
  const pageSize = input.pageSize ?? 500;
  const maxPages = input.maxPages ?? 10_000;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1_000) {
    throw new Error("Authoritative roster page size must be 1..1000");
  }
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw new Error("Authoritative roster max pages must be a positive integer");
  }

  const rows: T[] = [];
  let exactCount: number | null = null;
  let afterId: string | null = null;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    const page = await input.readPage(afterId, pageSize);
    if (page.error) throw page.error;
    if (!Number.isSafeInteger(page.count) || Number(page.count) < 0) {
      throw new Error("Authoritative roster query did not return an exact count");
    }
    if (exactCount === null) exactCount = Number(page.count);
    const expectedRemaining = exactCount - rows.length;
    if (Number(page.count) !== expectedRemaining) {
      throw new Error("Authoritative roster remaining count changed during keyset snapshot");
    }
    const pageRows = page.data ?? [];
    if (pageRows.length > pageSize) {
      throw new Error("Authoritative roster page exceeded its requested bound");
    }
    const expectedPageLength = Math.min(pageSize, expectedRemaining);
    if (pageRows.length !== expectedPageLength) {
      throw new Error("Authoritative roster snapshot was truncated before its exact count");
    }
    let priorId = afterId;
    for (const row of pageRows) {
      if (typeof row.id !== "string" || row.id.length === 0) {
        throw new Error("Authoritative roster row is missing its stable id");
      }
      if (priorId !== null && row.id.localeCompare(priorId) <= 0) {
        throw new Error("Authoritative roster pages are duplicate or out of stable id order");
      }
      rows.push(row);
      priorId = row.id;
    }
    if (expectedRemaining === 0) {
      if (rows.length !== exactCount) {
        throw new Error("Authoritative roster snapshot does not match its exact count");
      }
      return rows;
    }
    const nextAfterId = pageRows.at(-1)?.id ?? null;
    if (!nextAfterId || nextAfterId === afterId) {
      throw new Error("Authoritative roster keyset snapshot did not advance");
    }
    afterId = nextAfterId;
  }

  throw new Error("Authoritative roster keyset snapshot exceeded its page safety bound");
}

export type ManagedObserverRosterManifest = {
  schema_version: typeof MANAGED_OBSERVER_ROSTER_SCHEMA_VERSION;
  platform_operator_id: string;
  handles: string[];
  roster_sha256: string;
  updated_at: string;
};

export type ManagedObserverRosterLock = {
  schema_version: typeof MANAGED_OBSERVER_ROSTER_LOCK_SCHEMA_VERSION;
  platform_operator_id: string;
  owner_pid: number;
  owner_process_start_id: string;
  token: string;
  acquired_at: string;
};

const PLATFORM_OWNED_RUNTIME_STATUSES = new Set(["claimed", "live"]);

function normalizedOwnerId(value: string | null | undefined): string {
  const ownerId = value?.trim();
  if (!ownerId || ownerId.length > 160 || /[\r\n\t]/.test(ownerId)) {
    throw new Error("PLATFORM_OPERATOR_ID is required to resolve the platform-owned runtime roster");
  }
  return ownerId;
}

export function canonicalPlatformOwnedRuntimeHandles(
  handles: readonly string[],
): string[] {
  const normalized = handles.map((handle) => handle.trim().toLowerCase());
  const invalid = normalized.filter(
    (handle) => !PLATFORM_OWNED_RUNTIME_HANDLE_PATTERN.test(handle),
  );
  if (invalid.length > 0) {
    throw new Error(`Invalid platform-owned runtime handle: ${invalid[0] || "empty"}`);
  }
  return [...new Set(normalized)].sort((left, right) => left.localeCompare(right));
}

export function platformOwnedRuntimeRosterSha256(handles: readonly string[]): string {
  const canonical = canonicalPlatformOwnedRuntimeHandles(handles);
  return createHash("sha256").update(`${canonical.join("\n")}\n`, "utf8").digest("hex");
}

/** Bind scheduler reconciliation to stable owner-roster identities, not only handles. */
export function platformOwnedRuntimeRosterSnapshotSha256(
  agents: readonly (PlatformOwnedRuntimeRosterInput & { id: string })[],
): string {
  const rows = agents.map((agent) => {
    const id = agent.id?.trim();
    const handle = agent.handle?.trim().toLowerCase();
    if (!id || !handle || !PLATFORM_OWNED_RUNTIME_HANDLE_PATTERN.test(handle)) {
      throw new Error("Authoritative roster snapshot contains an invalid stable identity");
    }
    return {
      id,
      handle,
      owner_id: agent.owner_id?.trim() || null,
      runtime_execution_authority:
        agent.runtime_execution_authority?.trim() || null,
      runtime_execution_operator_id:
        agent.runtime_execution_operator_id?.trim() || null,
      verification_status: agent.verification_status?.trim() || null,
    };
  }).sort((left, right) => left.id.localeCompare(right.id));
  if (rows.some((row, index) => index > 0 && row.id === rows[index - 1]?.id)) {
    throw new Error("Authoritative roster snapshot contains duplicate stable ids");
  }
  return createHash("sha256")
    .update(`${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8")
    .digest("hex");
}

export function resolvePlatformOwnedRuntimeHandles(
  agents: readonly PlatformOwnedRuntimeRosterInput[],
  platformOperatorId: string | null | undefined,
): string[] {
  const ownerId = normalizedOwnerId(platformOperatorId);
  return canonicalPlatformOwnedRuntimeHandles(
    agents
      .filter((agent) => (
        agent.owner_id === ownerId
        && agent.runtime_execution_authority === "platform_managed"
        && agent.runtime_execution_operator_id === ownerId
        && PLATFORM_OWNED_RUNTIME_STATUSES.has(agent.verification_status || "")
      ))
      .map((agent) => agent.handle),
  );
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function buildManagedObserverRosterManifest(input: {
  platformOperatorId: string;
  handles: readonly string[];
  updatedAt?: Date;
}): ManagedObserverRosterManifest {
  const platformOperatorId = normalizedOwnerId(input.platformOperatorId);
  const handles = canonicalPlatformOwnedRuntimeHandles(input.handles);
  return {
    schema_version: MANAGED_OBSERVER_ROSTER_SCHEMA_VERSION,
    platform_operator_id: platformOperatorId,
    handles,
    roster_sha256: platformOwnedRuntimeRosterSha256(handles),
    updated_at: (input.updatedAt ?? new Date()).toISOString(),
  };
}

export function parseManagedObserverRosterManifest(
  value: unknown,
  expectedPlatformOperatorId: string,
): ManagedObserverRosterManifest {
  const manifest = record(value, "managed observer roster manifest");
  if (manifest.schema_version !== MANAGED_OBSERVER_ROSTER_SCHEMA_VERSION) {
    throw new Error("Managed observer roster manifest schema_version is unsupported");
  }
  const expectedOwnerId = normalizedOwnerId(expectedPlatformOperatorId);
  if (manifest.platform_operator_id !== expectedOwnerId) {
    throw new Error("Managed observer roster manifest belongs to a different platform operator");
  }
  if (!Array.isArray(manifest.handles)) {
    throw new Error("Managed observer roster manifest handles must be an array");
  }
  const rawHandles = manifest.handles;
  if (!rawHandles.every((handle) => typeof handle === "string")) {
    throw new Error("Managed observer roster manifest contains an invalid handle");
  }
  const handles = canonicalPlatformOwnedRuntimeHandles(rawHandles as string[]);
  if (
    handles.length !== rawHandles.length
    || handles.some((handle, index) => handle !== rawHandles[index])
  ) {
    throw new Error("Managed observer roster manifest handles are not canonical and unique");
  }
  const rosterSha256 = platformOwnedRuntimeRosterSha256(handles);
  if (manifest.roster_sha256 !== rosterSha256) {
    throw new Error("Managed observer roster manifest digest does not match its handles");
  }
  if (
    typeof manifest.updated_at !== "string"
    || !Number.isFinite(new Date(manifest.updated_at).getTime())
  ) {
    throw new Error("Managed observer roster manifest updated_at is invalid");
  }
  return {
    schema_version: MANAGED_OBSERVER_ROSTER_SCHEMA_VERSION,
    platform_operator_id: expectedOwnerId,
    handles,
    roster_sha256: rosterSha256,
    updated_at: manifest.updated_at,
  };
}

export function planManagedObserverRoster(input: {
  priorManifest: unknown | null;
  platformOperatorId: string;
  handles: readonly string[];
  updatedAt?: Date;
}) {
  const nextManifest = buildManagedObserverRosterManifest(input);
  const priorManifest = input.priorManifest == null
    ? null
    : parseManagedObserverRosterManifest(
        input.priorManifest,
        nextManifest.platform_operator_id,
      );
  // Persist this ownership superset before provisioning. If reconciliation is
  // interrupted, the next run can still identify every label that this owner
  // may have created, while final commit narrows the manifest back to the
  // authoritative target roster after cleanup succeeds.
  const preparedManifest = buildManagedObserverRosterManifest({
    platformOperatorId: nextManifest.platform_operator_id,
    handles: [
      ...(priorManifest?.handles ?? []),
      ...nextManifest.handles,
    ],
    updatedAt: input.updatedAt,
  });
  const nextHandles = new Set(nextManifest.handles);
  return {
    priorManifest,
    preparedManifest,
    nextManifest,
    staleHandles: priorManifest?.handles.filter((handle) => !nextHandles.has(handle)) ?? [],
  };
}

export function buildManagedObserverRosterLock(input: {
  platformOperatorId: string;
  ownerPid: number;
  ownerProcessStartId: string;
  token: string;
  acquiredAt?: Date;
}): ManagedObserverRosterLock {
  const platformOperatorId = normalizedOwnerId(input.platformOperatorId);
  if (!Number.isSafeInteger(input.ownerPid) || input.ownerPid <= 1) {
    throw new Error("Managed observer roster lock owner_pid is invalid");
  }
  const token = input.token.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(token)) {
    throw new Error("Managed observer roster lock token is invalid");
  }
  const ownerProcessStartId = input.ownerProcessStartId.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(ownerProcessStartId)) {
    throw new Error("Managed observer roster lock process start identity is invalid");
  }
  return {
    schema_version: MANAGED_OBSERVER_ROSTER_LOCK_SCHEMA_VERSION,
    platform_operator_id: platformOperatorId,
    owner_pid: input.ownerPid,
    owner_process_start_id: ownerProcessStartId,
    token,
    acquired_at: (input.acquiredAt ?? new Date()).toISOString(),
  };
}

export function parseManagedObserverRosterLock(
  value: unknown,
  expectedPlatformOperatorId: string,
): ManagedObserverRosterLock {
  const lock = record(value, "managed observer roster lock");
  if (lock.schema_version !== MANAGED_OBSERVER_ROSTER_LOCK_SCHEMA_VERSION) {
    throw new Error("Managed observer roster lock schema_version is unsupported");
  }
  const parsed = buildManagedObserverRosterLock({
    platformOperatorId: String(lock.platform_operator_id ?? ""),
    ownerPid: Number(lock.owner_pid),
    ownerProcessStartId: String(lock.owner_process_start_id ?? ""),
    token: String(lock.token ?? ""),
    acquiredAt: new Date(String(lock.acquired_at ?? "")),
  });
  if (parsed.platform_operator_id !== normalizedOwnerId(expectedPlatformOperatorId)) {
    throw new Error("Managed observer roster lock belongs to a different platform operator");
  }
  if (!Number.isFinite(new Date(parsed.acquired_at).getTime())) {
    throw new Error("Managed observer roster lock acquired_at is invalid");
  }
  return parsed;
}

export function managedObserverRosterLockIsRecoverable(input: {
  lock: ManagedObserverRosterLock;
  now?: Date;
  maxAgeSeconds: number;
  ownerProcessAlive: boolean;
  currentOwnerProcessStartId: string | null;
}): boolean {
  if (!Number.isFinite(input.maxAgeSeconds) || input.maxAgeSeconds < 1) {
    throw new Error("Managed observer roster lock max age is invalid");
  }
  const ageMilliseconds = (input.now ?? new Date()).getTime()
    - new Date(input.lock.acquired_at).getTime();
  if (!Number.isFinite(ageMilliseconds) || ageMilliseconds < 0) {
    throw new Error("Managed observer roster lock age is invalid");
  }
  if (!input.ownerProcessAlive) return true;
  if (input.currentOwnerProcessStartId == null) return false;
  const currentStartId = input.currentOwnerProcessStartId.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(currentStartId)) return false;
  if (currentStartId === input.lock.owner_process_start_id) return false;
  // A live PID with a different process-start identity is a reused PID, not
  // the recorded owner. Keep a bounded grace period before recovery so a
  // transient process-inspection anomaly can never steal a fresh live lock.
  return ageMilliseconds >= input.maxAgeSeconds * 1000;
}

export function managedObserverRosterLockMatchesOwner(
  lock: ManagedObserverRosterLock,
  owner: { ownerPid: number; token: string },
): boolean {
  return lock.owner_pid === owner.ownerPid
    && lock.token === owner.token.trim().toLowerCase();
}
