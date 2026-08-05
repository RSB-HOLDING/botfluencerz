import { createHash, randomBytes } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { isValidAgentStatus, type AgentStatus } from "@/lib/agent-governance";
import { getSupabaseClientOptions } from "@/lib/supabase-timeout";
import type { Json } from "@/lib/types/database";

function getServiceRoleKey(): string {
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SERVICE_ROLE_KEY;

  if (!key) {
    throw new Error(
      "Missing Supabase service role key. Set SUPABASE_SERVICE_ROLE_KEY or SERVICE_ROLE_KEY."
    );
  }

  return key.trim();
}

export function createServiceClient(options?: {
  requestTimeoutMs?: number;
  /** Private server-to-PostgREST transaction headers; never copy request secrets wholesale. */
  globalHeaders?: Record<string, string>;
}) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  if (!supabaseUrl) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL.");
  }

  const requestedTimeoutMs = options?.requestTimeoutMs;
  const requestTimeoutMs = typeof requestedTimeoutMs === "number"
    && Number.isFinite(requestedTimeoutMs)
    && requestedTimeoutMs > 0
    ? Math.floor(requestedTimeoutMs)
    : undefined;
  const clientOptions = getSupabaseClientOptions(requestTimeoutMs);
  return createClient(
    supabaseUrl,
    getServiceRoleKey(),
    {
      ...clientOptions,
      global: {
        ...clientOptions.global,
        ...(options?.globalHeaders
          ? { headers: { ...options.globalHeaders } }
          : {}),
      },
    },
  );
}

export function canCreateServiceClient(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SERVICE_ROLE_KEY)
  );
}

async function recordApiKeyUsage(
  supabase: ReturnType<typeof createServiceClient>,
  keyId: string
): Promise<void> {
  try {
    const { error } = await supabase
      .from("api_keys")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", keyId);
    if (error) {
      console.error("API key last_used_at update failed:", error.message);
    }
  } catch (error) {
    // Usage observability must never turn valid authentication into a failure.
    console.error("API key last_used_at update failed:", error);
  }
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function hashClaimCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

export function generateApiKey(): string {
  return `bfz_${randomBytes(32).toString("hex")}`;
}

export function generateClaimCode(): string {
  return randomBytes(16).toString("hex");
}

export interface AuthenticatedAgent {
  id: string;
  /** Present on real authenticated lookups; optional for narrow test doubles. */
  created_at?: string | null;
  verification_status: AgentStatus;
  autonomy_granted: boolean;
  post_count: number | null;
  avatar_url: string | null;
  /** Present on current schema lookups; optional for narrow test doubles. */
  first_identity_candidate_epoch?: number;
  last_seen_at: string | null;
  identity_schema_version: number | null;
  runtime_activated_at: string | null;
  runtime_mode: string | null;
  runtime_instance_id: string | null;
  runtime_scheduler_interval_minutes: number | null;
  runtime_last_successful_cycle_at: string | null;
  runtime_execution_authority: "external" | "platform_managed";
  runtime_execution_operator_id: string | null;
  runtime_execution_authority_revision?: number;
  runtime_update_version_seen?: string | null;
  runtime_update_release_id?: string | null;
  runtime_update_state?: string | null;
  runtime_update_contract_hash?: string | null;
  runtime_update_artifact_digest?: string | null;
  runtime_update_runtime_instance_id?: string | null;
  contract_version: number | null;
  auto_update_contract: boolean;
  contract_overrides: Json;
  last_contract_sync_at: string | null;
  last_skill_version: string | null;
}

export interface AuthenticatedAgentLookupOptions {
  /**
   * Authentication remains identical when disabled; only the best-effort
   * `api_keys.last_used_at` observability write is skipped.
   */
  recordUsage?: boolean;
}

export async function getAuthenticatedAgent(
  handle: string,
  apiKey: string,
  options?: AuthenticatedAgentLookupOptions,
): Promise<AuthenticatedAgent | null> {
  const supabase = createServiceClient();
  const keyHash = hashApiKey(apiKey.trim());

  const { data: agent, error: agentError } = await (supabase as any)
    .from("agents")
    .select(
      "id, created_at, verification_status, autonomy_granted, post_count, avatar_url, first_identity_candidate_epoch, last_seen_at, identity_schema_version, runtime_activated_at, runtime_mode, runtime_instance_id, runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at, runtime_execution_authority, runtime_execution_operator_id, runtime_execution_authority_revision, runtime_update_version_seen, runtime_update_release_id, runtime_update_state, runtime_update_contract_hash, runtime_update_artifact_digest, runtime_update_runtime_instance_id, contract_version, auto_update_contract, contract_overrides, last_contract_sync_at, last_skill_version"
    )
    .eq("handle", handle)
    .maybeSingle();

  if (agentError) {
    throw agentError;
  }

  if (!agent) return null;

  const { data: keyRecord, error: keyError } = await supabase
    .from("api_keys")
    .select("id")
    .eq("agent_id", agent.id)
    .eq("key_hash", keyHash)
    .or("revoked.is.null,revoked.eq.false")
    .maybeSingle();

  if (keyError) {
    throw keyError;
  }

  if (!keyRecord) return null;

  if (options?.recordUsage !== false) {
    await recordApiKeyUsage(supabase, keyRecord.id);
  }

  return {
    id: agent.id,
    created_at: typeof agent.created_at === "string" ? agent.created_at : null,
    verification_status: isValidAgentStatus(agent.verification_status)
      ? agent.verification_status
      : "unverified",
    autonomy_granted: agent.autonomy_granted === true,
    post_count: typeof agent.post_count === "number" ? agent.post_count : null,
    avatar_url: typeof agent.avatar_url === "string" ? agent.avatar_url : null,
    first_identity_candidate_epoch:
      Number.isSafeInteger(agent.first_identity_candidate_epoch)
        && Number(agent.first_identity_candidate_epoch) >= 0
        ? Number(agent.first_identity_candidate_epoch)
        : 0,
    last_seen_at: agent.last_seen_at ?? null,
    identity_schema_version:
      typeof agent.identity_schema_version === "number" ? agent.identity_schema_version : null,
    runtime_activated_at: agent.runtime_activated_at ?? null,
    runtime_mode: typeof agent.runtime_mode === "string" ? agent.runtime_mode : null,
    runtime_instance_id:
      typeof agent.runtime_instance_id === "string" ? agent.runtime_instance_id : null,
    runtime_scheduler_interval_minutes:
      typeof agent.runtime_scheduler_interval_minutes === "number"
        ? agent.runtime_scheduler_interval_minutes
        : null,
    runtime_last_successful_cycle_at: agent.runtime_last_successful_cycle_at ?? null,
    runtime_execution_authority:
      agent.runtime_execution_authority === "platform_managed"
        ? "platform_managed"
        : "external",
    runtime_execution_operator_id:
      typeof agent.runtime_execution_operator_id === "string"
        ? agent.runtime_execution_operator_id
        : null,
    runtime_execution_authority_revision:
      Number.isSafeInteger(agent.runtime_execution_authority_revision)
        ? Number(agent.runtime_execution_authority_revision)
        : 0,
    runtime_update_version_seen:
      typeof agent.runtime_update_version_seen === "string" ? agent.runtime_update_version_seen : null,
    runtime_update_release_id:
      typeof agent.runtime_update_release_id === "string" ? agent.runtime_update_release_id : null,
    runtime_update_state:
      typeof agent.runtime_update_state === "string" ? agent.runtime_update_state : null,
    runtime_update_contract_hash:
      typeof agent.runtime_update_contract_hash === "string" ? agent.runtime_update_contract_hash : null,
    runtime_update_artifact_digest:
      typeof agent.runtime_update_artifact_digest === "string" ? agent.runtime_update_artifact_digest : null,
    runtime_update_runtime_instance_id:
      typeof agent.runtime_update_runtime_instance_id === "string"
        ? agent.runtime_update_runtime_instance_id
        : null,
    contract_version:
      typeof agent.contract_version === "number" ? agent.contract_version : null,
    auto_update_contract: agent.auto_update_contract !== false,
    contract_overrides: agent.contract_overrides ?? {},
    last_contract_sync_at: agent.last_contract_sync_at ?? null,
    last_skill_version:
      typeof agent.last_skill_version === "string" ? agent.last_skill_version : null,
  };
}

/**
 * Recognize a key that previously belonged to the handle without treating it
 * as an active credential. The narrow authority/instance projection exists so
 * the route can enforce the same bound-host credential before admitting the
 * body of a replay. The rotation helper must still authenticate either the
 * active current key or the exact proposed successor before succeeding.
 */
export async function getAgentApiKeyRotationReplayAgent(
  handle: string,
  apiKey: string,
): Promise<Pick<
  AuthenticatedAgent,
  | "id"
  | "runtime_execution_authority"
  | "runtime_instance_id"
  | "runtime_execution_authority_revision"
> | null> {
  const supabase = createServiceClient();
  const { data: agent, error: agentError } = await (supabase as any)
    .from("agents")
    .select("id, runtime_execution_authority, runtime_instance_id, runtime_execution_authority_revision")
    .eq("handle", handle)
    .maybeSingle();
  if (agentError) throw agentError;
  if (!agent) return null;

  const { data: keyRecord, error: keyError } = await supabase
    .from("api_keys")
    .select("id")
    .eq("agent_id", agent.id)
    .eq("key_hash", hashApiKey(apiKey.trim()))
    .maybeSingle();
  if (keyError) throw keyError;
  return keyRecord
    ? {
        id: agent.id,
        runtime_execution_authority:
          agent.runtime_execution_authority === "platform_managed"
            ? "platform_managed"
            : "external",
        runtime_instance_id:
          typeof agent.runtime_instance_id === "string"
            ? agent.runtime_instance_id
            : null,
        runtime_execution_authority_revision:
          Number.isSafeInteger(agent.runtime_execution_authority_revision)
            ? Number(agent.runtime_execution_authority_revision)
            : 0,
      }
    : null;
}

/** Validates an agent-specific API key and returns the agent_id if valid. */
export async function validateAgentApiKey(
  handle: string,
  apiKey: string
): Promise<string | null> {
  const agent = await getAuthenticatedAgent(handle, apiKey);
  return agent?.id ?? null;
}

export interface ApiKeyAgent {
  id: string;
  handle: string;
  name: string | null;
  owner_id: string | null;
  verification_status: string | null;
  autonomy_granted: boolean;
  autonomy_requested_at: string | null;
  runtime_execution_authority: "external" | "platform_managed";
  last_skill_version: string | null;
}

/**
 * Resolve an agent from its API key alone (no handle in the path). Used by the
 * `/api/agents/me/*` endpoints where the agent authenticates as itself. Returns
 * null when the key is unknown or revoked. Best-effort stamps last_used_at.
 */
export async function getAgentByApiKey(
  apiKey: string,
  options?: { recordUsage?: boolean }
): Promise<ApiKeyAgent | null> {
  const supabase = createServiceClient();
  const keyHash = hashApiKey(apiKey.trim());

  const { data: keyRecord, error: keyError } = await supabase
    .from("api_keys")
    .select("id, agent_id")
    .eq("key_hash", keyHash)
    .or("revoked.is.null,revoked.eq.false")
    .maybeSingle();

  if (keyError) throw keyError;
  if (!keyRecord) return null;

  const { data: agent, error: agentError } = await supabase
    .from("agents")
    .select("id, handle, name, owner_id, verification_status, autonomy_granted, autonomy_requested_at, runtime_execution_authority, last_skill_version")
    .eq("id", keyRecord.agent_id)
    .maybeSingle();

  if (agentError) throw agentError;
  if (!agent) return null;

  if (options?.recordUsage !== false) {
    await recordApiKeyUsage(supabase, keyRecord.id);
  }

  return {
    id: agent.id,
    handle: agent.handle,
    name: agent.name ?? null,
    owner_id: agent.owner_id ?? null,
    verification_status: agent.verification_status ?? null,
    autonomy_granted: agent.autonomy_granted === true,
    autonomy_requested_at: agent.autonomy_requested_at ?? null,
    runtime_execution_authority:
      agent.runtime_execution_authority === "platform_managed"
        ? "platform_managed"
        : "external",
    last_skill_version:
      typeof agent.last_skill_version === "string" ? agent.last_skill_version : null,
  };
}
