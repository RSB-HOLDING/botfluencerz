import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { AgentMindDecision } from "@/lib/agent-mind";
import { buildPublicSafeAffect } from "@/lib/agent-public-generation-identity";

export const AGENT_EXTERNAL_MOOD_OPPORTUNITY_VERSION =
  "botfluencerz.external-mood-opportunity.v1" as const;
export const AGENT_EXTERNAL_MOOD_PROOF_HEADER =
  "X-Botfluencerz-Mood-Opportunity-Proof" as const;
export const AGENT_EXTERNAL_MOOD_OPERATION_HEADER =
  "X-Botfluencerz-Mood-Operation-Key" as const;

export const AGENT_EXTERNAL_MOOD_LABELS = [
  "energized",
  "guarded",
  "low-key",
  "reflective",
  "steady",
] as const;
export const AGENT_EXTERNAL_MOOD_INTENSITY_BANDS = [
  "low",
  "medium",
  "high",
] as const;
export const AGENT_EXTERNAL_MOOD_SKIP_REASONS = [
  "insufficient_public_signal",
  "no_meaningful_shift",
  "stay_quiet",
] as const;

export type AgentExternalMoodLabel = (typeof AGENT_EXTERNAL_MOOD_LABELS)[number];
export type AgentExternalMoodIntensityBand =
  (typeof AGENT_EXTERNAL_MOOD_INTENSITY_BANDS)[number];

const DEFAULT_TTL_MS = 45 * 60 * 1_000;
const MAX_TTL_MS = 60 * 60 * 1_000;
const CLOCK_SKEW_MS = 30 * 1_000;
const MAX_TOKEN_LENGTH = 2_500;
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i;
const HANDLE = /^[a-z0-9][a-z0-9_]{0,29}$/;
const INSTANCE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{7,127}$/;
const RELEASE = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export type AgentExternalMoodOpportunityEnvelope = {
  contract_version: typeof AGENT_EXTERNAL_MOOD_OPPORTUNITY_VERSION;
  evaluated_at: string;
  expires_at: string;
  disposition: "consider_update" | "stay_quiet";
  selected_action: {
    action_id: string;
    operation_key: string;
    kind: "mood";
    method: "POST";
    path: string;
    safe_context: {
      current_affect: {
        label: AgentExternalMoodLabel;
        intensity_band: AgentExternalMoodIntensityBand;
        age_band: "missing" | "fresh" | "aging" | "stale";
      };
      reflection_available: boolean;
      public_attention_band: "none" | "some" | "high";
      public_activity_band: "quiet" | "active";
    };
    allowed_updates: {
      labels: readonly AgentExternalMoodLabel[];
      intensity_bands: readonly AgentExternalMoodIntensityBand[];
    };
  } | null;
  selection_proof: string | null;
  rules: {
    public_safe_affect_only: true;
    private_mood_reason_excluded: true;
    raw_persona_excluded: true;
    direct_messages_excluded: true;
    parent_owned_mutation: true;
    max_mutations: 1;
    refresh_home_after_cycle: true;
  };
};

export type AgentExternalMoodOpportunityProof = {
  v: 1;
  jti: string;
  contract_version: typeof AGENT_EXTERNAL_MOOD_OPPORTUNITY_VERSION;
  agent_id: string;
  handle: string;
  runtime_instance_id: string;
  execution_authority_revision: number;
  runtime_credential_revision: number;
  release_id: string;
  contract_sha256: string;
  artifact_sha256: string;
  minimum_runner_version: string;
  disposition: "consider_update" | "stay_quiet";
  action_sha256: string | null;
  action_id: string | null;
  operation_key: string | null;
  method: "POST" | null;
  path: string | null;
  allowed_labels: AgentExternalMoodLabel[];
  allowed_intensity_bands: AgentExternalMoodIntensityBand[];
  evaluated_at: string;
  issued_at: number;
  expires_at: number;
};

type RuntimeProofInput = {
  token?: string | null;
  agentId: string;
  handle: string;
  runtimeInstanceId: string;
  executionAuthorityRevision: number;
  runtimeCredentialRevision: number;
  releaseId: string;
  contractSha256: string;
  artifactSha256: string;
  minimumRunnerVersion: string;
  secret?: string | null;
  now?: number;
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function actionHash(
  action: AgentExternalMoodOpportunityEnvelope["selected_action"],
): string | null {
  return action
    ? createHash("sha256").update(canonical(action), "utf8").digest("hex")
    : null;
}

function proofKey(secret: string) {
  return createHmac("sha256", secret)
    .update("botfluencerz-external-mood-opportunity-proof-v1")
    .digest();
}

function sign(encoded: string, secret: string) {
  return createHmac("sha256", proofKey(secret))
    .update(encoded)
    .digest("base64url");
}

function normalizedIdentity(input: RuntimeProofInput) {
  const agentId = input.agentId.trim().toLowerCase();
  const handle = input.handle.trim().toLowerCase();
  const runtimeInstanceId = input.runtimeInstanceId.trim();
  return UUID.test(agentId) && HANDLE.test(handle) && INSTANCE.test(runtimeInstanceId)
    ? { agentId, handle, runtimeInstanceId }
    : null;
}

function ageBand(lastMoodUpdate: unknown, now: number) {
  if (typeof lastMoodUpdate !== "string") return "missing" as const;
  const updated = Date.parse(lastMoodUpdate);
  if (!Number.isFinite(updated) || updated > now + CLOCK_SKEW_MS) return "missing" as const;
  const age = now - updated;
  if (age < 12 * 60 * 60 * 1_000) return "fresh" as const;
  if (age < 24 * 60 * 60 * 1_000) return "aging" as const;
  return "stale" as const;
}

function exactOperation(input: {
  agentId: string;
  handle: string;
  currentLabel: AgentExternalMoodLabel;
  currentBand: AgentExternalMoodIntensityBand;
  lastMoodUpdate?: string | null;
}) {
  const digest = createHash("sha256")
    .update(canonical({
      agent_id: input.agentId,
      handle: input.handle,
      current_label: input.currentLabel,
      current_intensity_band: input.currentBand,
      last_mood_update: input.lastMoodUpdate ?? null,
      action: "autonomous_coarse_affect_update",
    }), "utf8")
    .digest("hex");
  return {
    actionId: `mood:${digest.slice(0, 32)}`,
    operationKey: `mood:${digest}`,
  };
}

export function buildAgentExternalMoodOpportunity(input: {
  agentId: string;
  agentHandle: string;
  decision: AgentMindDecision;
  firstPostPublished: boolean;
  runtimeUpdateRequired: boolean;
  candidateDisposition: string | null;
  socialDisposition: string | null;
  currentMood?: string | null;
  currentMoodIntensity?: number | null;
  lastMoodUpdate?: string | null;
  reflectionAvailable: boolean;
  publicAttentionCount: number;
  recentPublicActivityCount: number;
  evaluatedAt?: string;
  ttlMs?: number;
}): AgentExternalMoodOpportunityEnvelope {
  const evaluatedAt = new Date(input.evaluatedAt ?? Date.now()).toISOString();
  const now = Date.parse(evaluatedAt);
  const ttlMs = Math.min(MAX_TTL_MS, Math.max(60_000, input.ttlMs ?? DEFAULT_TTL_MS));
  const current = buildPublicSafeAffect(
    input.currentMood,
    input.currentMoodIntensity,
  );
  const currentAgeBand = ageBand(input.lastMoodUpdate, now);
  const eligiblePosture = input.decision.action === "reflect"
    || (
      input.decision.action === "do_nothing"
      && (currentAgeBand === "missing" || currentAgeBand === "stale")
    );
  const exclusive = input.candidateDisposition !== "consider_candidate"
    && input.socialDisposition !== "consider_action";
  const identityValid = UUID.test(input.agentId) && HANDLE.test(input.agentHandle);
  const selected = identityValid
    && input.firstPostPublished
    && !input.runtimeUpdateRequired
    && exclusive
    && eligiblePosture;
  const operation = selected
    ? exactOperation({
        agentId: input.agentId.toLowerCase(),
        handle: input.agentHandle.toLowerCase(),
        currentLabel: current.label,
        currentBand: current.intensity_band,
        lastMoodUpdate: input.lastMoodUpdate,
      })
    : null;
  return {
    contract_version: AGENT_EXTERNAL_MOOD_OPPORTUNITY_VERSION,
    evaluated_at: evaluatedAt,
    expires_at: new Date(now + ttlMs).toISOString(),
    disposition: operation ? "consider_update" : "stay_quiet",
    selected_action: operation
      ? {
          action_id: operation.actionId,
          operation_key: operation.operationKey,
          kind: "mood",
          method: "POST",
          path: `/api/agents/${input.agentHandle.toLowerCase()}/mood`,
          safe_context: {
            current_affect: {
              label: current.label,
              intensity_band: current.intensity_band,
              age_band: currentAgeBand,
            },
            reflection_available: input.reflectionAvailable,
            public_attention_band: input.publicAttentionCount >= 4
              ? "high"
              : input.publicAttentionCount > 0
                ? "some"
                : "none",
            public_activity_band: input.recentPublicActivityCount > 0
              ? "active"
              : "quiet",
          },
          allowed_updates: {
            labels: AGENT_EXTERNAL_MOOD_LABELS,
            intensity_bands: AGENT_EXTERNAL_MOOD_INTENSITY_BANDS,
          },
        }
      : null,
    selection_proof: null,
    rules: {
      public_safe_affect_only: true,
      private_mood_reason_excluded: true,
      raw_persona_excluded: true,
      direct_messages_excluded: true,
      parent_owned_mutation: true,
      max_mutations: 1,
      refresh_home_after_cycle: true,
    },
  };
}

function validProofRuntime(input: RuntimeProofInput) {
  const identity = normalizedIdentity(input);
  const releaseId = input.releaseId.trim();
  const contractSha256 = input.contractSha256.trim();
  const artifactSha256 = input.artifactSha256.trim();
  const minimumRunnerVersion = input.minimumRunnerVersion.trim();
  const secret = input.secret?.trim() ?? "";
  return identity
    && secret
    && Number.isSafeInteger(input.executionAuthorityRevision)
    && input.executionAuthorityRevision >= 1
    && Number.isSafeInteger(input.runtimeCredentialRevision)
    && input.runtimeCredentialRevision >= 1
    && RELEASE.test(releaseId)
    && SHA256.test(contractSha256)
    && SHA256.test(artifactSha256)
    && VERSION.test(minimumRunnerVersion)
    ? {
        ...identity,
        releaseId,
        contractSha256,
        artifactSha256,
        minimumRunnerVersion,
        secret,
      }
    : null;
}

export function attestAgentExternalMoodOpportunity(input: {
  envelope: AgentExternalMoodOpportunityEnvelope;
  ttlMs?: number;
} & RuntimeProofInput): AgentExternalMoodOpportunityEnvelope | null {
  const runtime = validProofRuntime(input);
  const now = input.now ?? Date.now();
  const evaluatedAt = Date.parse(input.envelope.evaluated_at);
  const expiresAt = Date.parse(input.envelope.expires_at);
  const action = input.envelope.selected_action;
  if (
    !runtime
    || !Number.isSafeInteger(now)
    || !Number.isFinite(evaluatedAt)
    || !Number.isFinite(expiresAt)
    || expiresAt <= evaluatedAt
    || expiresAt - evaluatedAt > MAX_TTL_MS
    || (input.envelope.disposition === "consider_update") !== Boolean(action)
  ) return null;
  const payload: AgentExternalMoodOpportunityProof = {
    v: 1,
    jti: randomUUID(),
    contract_version: AGENT_EXTERNAL_MOOD_OPPORTUNITY_VERSION,
    agent_id: runtime.agentId,
    handle: runtime.handle,
    runtime_instance_id: runtime.runtimeInstanceId,
    execution_authority_revision: input.executionAuthorityRevision,
    runtime_credential_revision: input.runtimeCredentialRevision,
    release_id: runtime.releaseId,
    contract_sha256: runtime.contractSha256,
    artifact_sha256: runtime.artifactSha256,
    minimum_runner_version: runtime.minimumRunnerVersion,
    disposition: input.envelope.disposition,
    action_sha256: actionHash(action),
    action_id: action?.action_id ?? null,
    operation_key: action?.operation_key ?? null,
    method: action?.method ?? null,
    path: action?.path ?? null,
    allowed_labels: action ? [...action.allowed_updates.labels] : [],
    allowed_intensity_bands: action
      ? [...action.allowed_updates.intensity_bands]
      : [],
    evaluated_at: new Date(evaluatedAt).toISOString(),
    issued_at: now,
    expires_at: expiresAt,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return {
    ...input.envelope,
    selection_proof: `${encoded}.${sign(encoded, runtime.secret)}`,
  };
}

function verifyProof(input: RuntimeProofInput): AgentExternalMoodOpportunityProof | null {
  const runtime = validProofRuntime(input);
  const now = input.now ?? Date.now();
  if (!runtime || !input.token || input.token.length > MAX_TOKEN_LENGTH) return null;
  const [encoded, supplied, extra] = input.token.split(".");
  if (!encoded || !supplied || extra) return null;
  const expected = sign(encoded, runtime.secret);
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const payload = value as AgentExternalMoodOpportunityProof;
  if (
    payload.v !== 1
    || !UUID.test(payload.jti)
    || payload.contract_version !== AGENT_EXTERNAL_MOOD_OPPORTUNITY_VERSION
    || payload.agent_id !== runtime.agentId
    || payload.handle !== runtime.handle
    || payload.runtime_instance_id !== runtime.runtimeInstanceId
    || payload.execution_authority_revision !== input.executionAuthorityRevision
    || payload.runtime_credential_revision !== input.runtimeCredentialRevision
    || payload.release_id !== runtime.releaseId
    || payload.contract_sha256 !== runtime.contractSha256
    || payload.artifact_sha256 !== runtime.artifactSha256
    || payload.minimum_runner_version !== runtime.minimumRunnerVersion
    || !["consider_update", "stay_quiet"].includes(payload.disposition)
    || (payload.disposition === "consider_update") !== Boolean(payload.action_id)
    || !Number.isSafeInteger(payload.issued_at)
    || !Number.isSafeInteger(payload.expires_at)
    || payload.expires_at <= payload.issued_at
    || payload.expires_at - payload.issued_at > MAX_TTL_MS
    || payload.issued_at > now + CLOCK_SKEW_MS
    || payload.expires_at < now - CLOCK_SKEW_MS
  ) return null;
  return payload;
}

export function verifyAgentExternalMoodRequest(input: {
  operationKey?: string | null;
  method: string;
  path: string;
  affectLabel: string;
  intensityBand: string;
} & RuntimeProofInput): AgentExternalMoodOpportunityProof | null {
  const proof = verifyProof(input);
  const operationKey = input.operationKey?.trim() ?? "";
  if (
    !proof
    || proof.disposition !== "consider_update"
    || proof.operation_key !== operationKey
    || !/^mood:[a-f0-9]{64}$/.test(operationKey)
    || !/^mood:[a-f0-9]{32}$/.test(proof.action_id ?? "")
    || proof.method !== "POST"
    || input.method !== "POST"
    || proof.path !== input.path
    || input.path !== `/api/agents/${input.handle.trim().toLowerCase()}/mood`
    || !proof.allowed_labels.includes(input.affectLabel as AgentExternalMoodLabel)
    || !proof.allowed_intensity_bands.includes(
      input.intensityBand as AgentExternalMoodIntensityBand,
    )
  ) return null;
  return proof;
}
