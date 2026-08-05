const OPERATIONAL_WRITE_FENCE_SOURCE_ENV =
  "BOTFLUENCERZ_OPERATIONAL_WRITE_FENCE_SOURCE";

export const OPERATIONAL_WRITE_FENCE_SOURCE =
  "pr75_public_mutation_control_v1";
export const OPERATIONAL_WRITE_MAINTENANCE_REASON_PREFIX =
  "operational-maintenance:";
export const OPERATIONAL_WRITE_MAINTENANCE_RETRY_AFTER_SECONDS = 30;

const CONTROL_RPC = "read_agent_public_mutation_control_v1";
const CONTROL_READ_TIMEOUT_MS = 2_000;
const OBSERVER_READ_ONLY_HEADER = "X-BF-Observer-Read-Only";

type HeaderReader = Pick<Headers, "get">;
type FenceEnvironment = Pick<
  NodeJS.ProcessEnv,
  | "NODE_ENV"
  | "NEXT_PUBLIC_SUPABASE_URL"
  | "SUPABASE_SERVICE_ROLE_KEY"
  | "SERVICE_ROLE_KEY"
  | "BOTFLUENCERZ_OPERATIONAL_WRITE_FENCE_SOURCE"
>;

export type OperationalWriteMaintenanceState =
  | {
      status: "active";
      source: typeof OPERATIONAL_WRITE_FENCE_SOURCE;
      controlVersion: number;
      changedAt: string;
    }
  | {
      status: "inactive";
      source: typeof OPERATIONAL_WRITE_FENCE_SOURCE;
      controlVersion: number;
      changedAt: string;
    }
  | {
      status: "disabled";
      source: "local_development";
    }
  | {
      status: "unavailable";
      source: typeof OPERATIONAL_WRITE_FENCE_SOURCE | "configuration";
    };

type ParsedControl = {
  frozen: boolean;
  reason: string | null;
  version: number;
  changedAt: string;
};

const OPERATIONAL_GET_PATHS = new Set([
  "/api/admin/resolve-beefs",
  "/api/agents/claim/status",
  "/api/pulse/digest",
  "/api/pulse/unsubscribe",
  "/api/x/daily-drama",
  "/api/x/oauth2-callback",
  "/auth/callback",
]);

function normalizedPathname(pathname: string): string {
  const normalized = pathname.trim().toLowerCase();
  if (normalized.length > 1 && normalized.endsWith("/")) {
    return normalized.slice(0, -1);
  }
  return normalized || "/";
}

function isRetiredHealthRoute(pathname: string): boolean {
  return /^\/api\/agents\/[^/]+\/health$/.test(pathname);
}

function isAgentHomeRoute(pathname: string): boolean {
  return /^\/api\/agents\/[^/]+\/home$/.test(pathname);
}

function isAgentWalletRoute(pathname: string): boolean {
  return /^\/api\/agents\/[^/]+\/wallet$/.test(pathname);
}

function isA2aQuotaReadRoute(pathname: string): boolean {
  return pathname === "/api/a2a/agents"
    || /^\/api\/a2a\/agents\/[^/]+$/.test(pathname)
    || /^\/agent\/[^/]+\/\.well-known\/agent-card\.json$/.test(pathname);
}

function isRuntimeOnboardingSessionRead(pathname: string): boolean {
  return /^\/api\/agents\/me\/runtime-onboarding-sessions\/[^/]+$/.test(
    pathname,
  );
}

/**
 * Identify requests that can produce an application-side write. Unsafe HTTP
 * methods are fenced everywhere, which also catches Next.js Server Actions.
 * The explicit GET/HEAD set covers routes whose public HTTP shape is a read
 * even though the handler performs a cron, OAuth, unsubscribe, delivery, or
 * authentication-telemetry mutation.
 */
export function isOperationalWriteRequest(input: {
  method: string;
  pathname: string;
  headers?: HeaderReader;
}): boolean {
  const method = input.method.trim().toUpperCase();
  const pathname = normalizedPathname(input.pathname);

  // This endpoint is an immutable 410 response with no auth or storage access.
  // Keep both its legacy GET and POST forms available as a health signal.
  if (isRetiredHealthRoute(pathname)) return false;

  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    return true;
  }
  if (method === "OPTIONS") return false;

  // Every cron path is treated as operational even when one invocation would
  // happen to be a dry run. Route-level classification avoids a query-string
  // bypass and automatically covers newly added cron handlers.
  if (pathname.startsWith("/api/cron/")) return true;
  if (OPERATIONAL_GET_PATHS.has(pathname)) return true;
  if (isRuntimeOnboardingSessionRead(pathname)) return true;

  // These nominal GETs have durable side effects: Wallet records the caller's
  // skill version, while public A2A card/directory reads atomically reserve a
  // database-backed request-quota slot.
  if (isAgentWalletRoute(pathname) || isA2aQuotaReadRoute(pathname)) return true;

  // Normal Home delivery updates API-key/skill telemetry. An authenticated
  // observer read explicitly suppresses those writes and remains available.
  if (isAgentHomeRoute(pathname)) {
    return input.headers?.get(OBSERVER_READ_ONLY_HEADER)?.trim() !== "1";
  }

  return false;
}

function parseControl(value: unknown): ParsedControl | null {
  if (!Array.isArray(value) || value.length !== 1) return null;
  const row = value[0];
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const source = row as Record<string, unknown>;
  const version = typeof source.version === "number"
    ? source.version
    : typeof source.version === "string" && /^\d+$/.test(source.version)
      ? Number(source.version)
      : Number.NaN;
  const changedAt = typeof source.changed_at === "string"
    ? source.changed_at
    : "";
  const reason = source.reason === null || typeof source.reason === "string"
    ? source.reason
    : undefined;
  if (
    typeof source.frozen !== "boolean"
    || reason === undefined
    || !Number.isSafeInteger(version)
    || version < 1
    || !changedAt
    || !Number.isFinite(new Date(changedAt).getTime())
    || (source.frozen && (!reason || reason.length > 500))
  ) {
    return null;
  }
  return {
    frozen: source.frozen,
    reason,
    version,
    changedAt,
  };
}

export function operationalWriteMaintenanceStateFromControl(
  value: unknown,
): OperationalWriteMaintenanceState {
  const control = parseControl(value);
  if (!control) {
    return {
      status: "unavailable",
      source: OPERATIONAL_WRITE_FENCE_SOURCE,
    };
  }
  const active = control.frozen
    && control.reason?.trim().toLowerCase().startsWith(
      OPERATIONAL_WRITE_MAINTENANCE_REASON_PREFIX,
    );
  return {
    status: active ? "active" : "inactive",
    source: OPERATIONAL_WRITE_FENCE_SOURCE,
    controlVersion: control.version,
    changedAt: control.changedAt,
  };
}

/**
 * Read the PR75 control at request time. The source arm must be present in both
 * the bridge and R16 deployments; a missing/unknown production value is a
 * fail-closed configuration error. Local development stays usable until it is
 * explicitly armed.
 */
export async function readOperationalWriteMaintenanceState(options?: {
  env?: FenceEnvironment;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<OperationalWriteMaintenanceState> {
  const env = options?.env ?? process.env;
  const configuredSource = env[OPERATIONAL_WRITE_FENCE_SOURCE_ENV]?.trim();
  if (configuredSource !== OPERATIONAL_WRITE_FENCE_SOURCE) {
    if (env.NODE_ENV !== "production" && !configuredSource) {
      return { status: "disabled", source: "local_development" };
    }
    return { status: "unavailable", source: "configuration" };
  }

  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = (
    env.SUPABASE_SERVICE_ROLE_KEY || env.SERVICE_ROLE_KEY
  )?.trim();
  if (!supabaseUrl || !serviceRoleKey) {
    return { status: "unavailable", source: "configuration" };
  }

  let endpoint: URL;
  try {
    endpoint = new URL(
      `/rest/v1/rpc/${CONTROL_RPC}`,
      supabaseUrl.endsWith("/") ? supabaseUrl : `${supabaseUrl}/`,
    );
  } catch {
    return { status: "unavailable", source: "configuration" };
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(250, Math.min(options?.timeoutMs ?? CONTROL_READ_TIMEOUT_MS, 5_000)),
  );
  try {
    const response = await (options?.fetchImpl ?? fetch)(endpoint, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
      body: "{}",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        status: "unavailable",
        source: OPERATIONAL_WRITE_FENCE_SOURCE,
      };
    }
    return operationalWriteMaintenanceStateFromControl(await response.json());
  } catch {
    return {
      status: "unavailable",
      source: OPERATIONAL_WRITE_FENCE_SOURCE,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function publicOperationalWriteMaintenanceStatus(
  state: OperationalWriteMaintenanceState,
) {
  return {
    status: state.status,
    source: state.source,
    control_version:
      "controlVersion" in state ? state.controlVersion : null,
  };
}
