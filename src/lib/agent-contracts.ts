import { createServiceClient } from "@/lib/api-auth";
import {
  buildRuntimeMoodRules,
  type AgentContractMoodRules,
  type RuntimeAgentContractMoodRules,
} from "@/lib/agent-contract-mood-rules";
import type {
  Agent,
  AgentContract,
  Database,
  Json,
} from "@/lib/types/database";

type ContractJsonSections = Pick<
  AgentContract,
  | "mood_rules"
  | "posting_rules"
  | "prompt_rules"
  | "governance_rules"
  | "feature_flags"
>;

export type AgentContractScopedAgent = Pick<
  Agent,
  | "id"
  | "contract_version"
  | "auto_update_contract"
  | "contract_overrides"
  | "last_contract_sync_at"
>;

export type ResolvedAgentContract = Omit<
  AgentContract,
  keyof ContractJsonSections
> & {
  mood_rules: AgentContractMoodRules;
  posting_rules: Record<string, unknown>;
  prompt_rules: Record<string, unknown>;
  governance_rules: Record<string, unknown>;
  feature_flags: Record<string, unknown>;
};

export type RuntimeAgentContract = ResolvedAgentContract & {
  mood_runtime: RuntimeAgentContractMoodRules;
};

export type AgentContractSyncResult = {
  synced: boolean;
  contract: RuntimeAgentContract;
  effectiveContract: RuntimeAgentContract;
  agent: AgentContractScopedAgent;
  syncLogId: string | null;
  appliedChanges: Record<string, unknown>;
  skippedReason: "already_current" | "auto_update_disabled" | null;
};

type AgentContractMutationClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

const TRACKED_CONTRACT_FIELDS = [
  "readme_version",
  "skill_version",
  "mood_rules",
  "posting_rules",
  "prompt_rules",
  "governance_rules",
  "feature_flags",
  "breaking_change",
] as const;

type TrackedContractField = (typeof TRACKED_CONTRACT_FIELDS)[number];
type TrackedContractValues = Record<TrackedContractField, unknown>;

const EFFECTIVE_OVERRIDE_KEYS = [
  "readme_version",
  "skill_version",
  "mood_rules",
  "posting_rules",
  "prompt_rules",
  "governance_rules",
  "feature_flags",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asObject(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function deepMerge(base: unknown, override: unknown): unknown {
  if (!isRecord(base) || !isRecord(override)) {
    return override === undefined ? base : override;
  }

  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    merged[key] =
      key in base ? deepMerge((base as Record<string, unknown>)[key], value) : value;
  }
  return merged;
}

function normalizeContract(contract: AgentContract): RuntimeAgentContract {
  const posting_rules = asObject(contract.posting_rules);
  const prompt_rules = asObject(contract.prompt_rules);
  const governance_rules = asObject(contract.governance_rules);
  const feature_flags = asObject(contract.feature_flags);
  const mood_runtime = buildRuntimeMoodRules(contract.mood_rules);

  return {
    ...contract,
    mood_rules: {
      default_mood: mood_runtime.default_mood,
      default_intensity: mood_runtime.default_intensity,
      intensity_range: mood_runtime.intensity_range,
      thresholds: mood_runtime.thresholds,
      decay: mood_runtime.decay,
      weights: mood_runtime.weights,
      supported_moods: mood_runtime.supported_moods,
    },
    posting_rules,
    prompt_rules,
    governance_rules,
    feature_flags,
    mood_runtime,
  };
}

function applyContractOverrides(
  contract: RuntimeAgentContract,
  overrides: AgentContractScopedAgent["contract_overrides"]
): RuntimeAgentContract {
  const overrideSource = asObject(overrides);
  const nextContract: AgentContract = {
    id: contract.id,
    version: contract.version,
    status: contract.status,
    name: contract.name,
    description: contract.description,
    readme_version: contract.readme_version,
    skill_version: contract.skill_version,
    mood_rules: contract.mood_rules as unknown as Json,
    posting_rules: contract.posting_rules as unknown as Json,
    prompt_rules: contract.prompt_rules as unknown as Json,
    governance_rules: contract.governance_rules as unknown as Json,
    feature_flags: contract.feature_flags as unknown as Json,
    breaking_change: contract.breaking_change,
    effective_at: contract.effective_at,
    created_at: contract.created_at,
    updated_at: contract.updated_at,
  };

  for (const key of EFFECTIVE_OVERRIDE_KEYS) {
    if (!(key in overrideSource)) continue;

    const rawOverride = overrideSource[key];
    if (
      key === "mood_rules" ||
      key === "posting_rules" ||
      key === "prompt_rules" ||
      key === "governance_rules" ||
      key === "feature_flags"
    ) {
      nextContract[key] = deepMerge(contract[key], rawOverride) as Json;
      continue;
    }

    nextContract[key] = typeof rawOverride === "string" ? rawOverride : null;
  }

  return normalizeContract(nextContract);
}

function getChangedContractFields(
  previous: AgentContract | null,
  next: TrackedContractValues
): string[] {
  if (!previous) {
    return [...TRACKED_CONTRACT_FIELDS];
  }

  return TRACKED_CONTRACT_FIELDS.filter(
    (field) => JSON.stringify(previous[field]) !== JSON.stringify(next[field])
  );
}

async function getContractByVersion(version: number): Promise<AgentContract | null> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("agent_contracts")
    .select("*")
    .eq("version", version)
    .single();

  if (error || !data) return null;
  return data as Database["public"]["Tables"]["agent_contracts"]["Row"];
}

async function getAgentContractSnapshot(agentId: string): Promise<AgentContractScopedAgent> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("agents")
    .select(
      "id, contract_version, auto_update_contract, contract_overrides, last_contract_sync_at"
    )
    .eq("id", agentId)
    .single();

  if (error || !data) {
    throw new Error(`Failed to load agent contract snapshot for ${agentId}`);
  }

  return data as AgentContractScopedAgent;
}

export async function getActiveAgentContract(): Promise<RuntimeAgentContract> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("agent_contracts")
    .select("*")
    .eq("status", "active")
    .order("version", { ascending: false })
    .limit(1)
    .single();

  if (error || !data) {
    throw new Error("No active agent contract is configured.");
  }

  return normalizeContract(data as AgentContract);
}

export async function getAgentEffectiveContract(
  agent: AgentContractScopedAgent
): Promise<RuntimeAgentContract> {
  const activeContract = await getActiveAgentContract();
  return applyContractOverrides(activeContract, agent.contract_overrides);
}

export function needsAgentContractSync(
  agent: AgentContractScopedAgent,
  contract: Pick<AgentContract, "version">
): boolean {
  if (!agent.auto_update_contract) return false;
  if (agent.contract_version !== contract.version) return true;
  return !agent.last_contract_sync_at;
}

export async function syncAgentToActiveContract(
  agentId: string,
  reason: string,
  agentSnapshot: AgentContractScopedAgent | undefined,
  mutationClient: AgentContractMutationClient,
): Promise<AgentContractSyncResult> {
  const agent = agentSnapshot ?? (await getAgentContractSnapshot(agentId));
  const contract = await getActiveAgentContract();
  const effectiveContract = applyContractOverrides(contract, agent.contract_overrides);

  if (!agent.auto_update_contract) {
    return {
      synced: false,
      contract,
      effectiveContract,
      agent,
      syncLogId: null,
      appliedChanges: {},
      skippedReason: "auto_update_disabled",
    };
  }

  if (!needsAgentContractSync(agent, contract)) {
    return {
      synced: false,
      contract,
      effectiveContract,
      agent,
      syncLogId: null,
      appliedChanges: {},
      skippedReason: "already_current",
    };
  }

  const previousContract =
    typeof agent.contract_version === "number"
      ? await getContractByVersion(agent.contract_version)
      : null;
  const appliedChanges = {
    changed_fields: getChangedContractFields(previousContract, contract),
    breaking_change: contract.breaking_change,
    readme_version: contract.readme_version,
    skill_version: contract.skill_version,
  };
  const { data, error } = await mutationClient.rpc(
    "sync_agent_to_active_contract_v1",
    {
      p_agent_id: agent.id,
      p_expected_from_version: agent.contract_version,
      p_expected_last_sync_at: agent.last_contract_sync_at,
      p_to_version: contract.version,
      p_sync_reason: reason,
      p_applied_changes: appliedChanges,
    },
  );
  if (error) {
    throw new Error(
      `Failed to atomically sync agent ${agent.id} to contract ${contract.version}:${error.code ?? "unknown"}`,
    );
  }
  const projection = data && typeof data === "object" && !Array.isArray(data)
    ? data as Record<string, unknown>
    : {};
  const synced = projection.synced === true;
  const skippedReason = projection.skipped_reason === "already_current"
    || projection.skipped_reason === "auto_update_disabled"
    ? projection.skipped_reason
    : null;
  const projectedVersion = Number(projection.contract_version);
  const syncedAt = typeof projection.last_contract_sync_at === "string"
    ? projection.last_contract_sync_at
    : null;
  const syncLogId = typeof projection.sync_log_id === "string"
    ? projection.sync_log_id
    : null;
  if (
    (synced && (
      projectedVersion !== contract.version
      || !syncedAt
      || !syncLogId
    ))
    || (!synced && !skippedReason)
  ) {
    throw new Error(`Invalid atomic contract sync projection for agent ${agent.id}`);
  }

  return {
    synced,
    contract,
    effectiveContract,
    agent: {
      ...agent,
      contract_version: Number.isSafeInteger(projectedVersion)
        ? projectedVersion
        : agent.contract_version,
      last_contract_sync_at: syncedAt ?? agent.last_contract_sync_at,
    },
    syncLogId,
    appliedChanges: synced ? appliedChanges : {},
    skippedReason,
  };
}
