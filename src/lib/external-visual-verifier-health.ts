import { createHash, createHmac } from "node:crypto";

import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import type {
  ExternalVisualVerifierCanaryLane,
  ExternalVisualVerifierCanaryResult,
} from "@/lib/external-visual-verifier-canary";
import type { ExternalVisualVerifierProviderSlotEvidence } from "@/lib/external-visual-verifier-config";
import { resolveExternalVisualVerifierConfig } from "@/lib/external-visual-verifier-config";
import { resolveDeploymentReleaseCommit } from "@/lib/external-runtime-production-canary";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

export const EXTERNAL_VISUAL_VERIFIER_HEALTH_RECEIPT_SCHEMA_VERSION =
  "botfluencerz.external-visual-verifier-health-receipt.v1" as const;
export const EXTERNAL_VISUAL_VERIFIER_HEALTH_TTL_SECONDS = 90 * 60;
const EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION =
  "external-visual-verifiers-v1" as const;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SAFE_MODEL_PATTERN = /^[a-z0-9._:/-]{1,120}$/i;
const RFC3339_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const REQUIRED_LANES = [
  "first_identity",
  "established_show_self",
  "off_camera",
] as const;

type VisualVerifierHealthEnvironment = {
  [key: string]: string | undefined;
  VERCEL_GIT_COMMIT_SHA?: string;
  OPENAI_API_KEY?: string;
  BOTFLUENCERZ_VISION_MODEL?: string;
  BOTFLUENCERZ_LLM_MODEL?: string;
  BOTFLUENCERZ_VISION_TIMEOUT_MS?: string;
  BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY?: string;
  BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL?: string;
  BOTFLUENCERZ_IDENTITY_SECRET?: string;
};

export type ExternalVisualVerifierHealthClient = {
  rpc: (
    functionName: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message?: string } | null }>;
};

export type ExternalVisualVerifierHealthRecordResult = {
  status: "recorded" | "not_recorded" | "unavailable";
  receipt_id: string | null;
  valid_until: string | null;
  reason:
    | "external_visual_verifier_health_recorded"
    | "external_visual_verifier_critical_recorded"
    | "canary_result_not_healthy"
    | "current_verifier_identity_unavailable"
    | "health_recorder_unavailable"
    | "health_recorder_response_invalid";
};

export type CurrentExternalVisualVerifierHealth = {
  status: "healthy" | "not_healthy" | "unavailable";
  eligible: boolean;
  receipt_id: string | null;
  checked_at: string | null;
  valid_until: string | null;
  reason:
    | "current_exact_verifier_health_found"
    | "current_exact_verifier_health_not_found"
    | "current_verifier_identity_unavailable"
    | "health_query_unavailable";
};

type CurrentVerifierIdentity = {
  releaseId: string;
  releaseCommit: string;
  platformContractVersion: number;
  contractSha256: string;
  artifactSha256: string;
  updateClientSha256: string;
  canaryVersion: typeof EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION;
  provider: "openai_chat_completions";
  model: string;
  timeoutMs: number;
  configSha256: string;
  providerSlotNames: readonly ("primary" | "fallback")[];
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const candidate = record(value);
  if (!candidate) return JSON.stringify(value);
  return `{${Object.keys(candidate).sort().map((key) => (
    `${JSON.stringify(key)}:${canonical(candidate[key])}`
  )).join(",")}}`;
}

function exactIso(value: unknown): value is string {
  if (typeof value !== "string" || !RFC3339_PATTERN.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

function currentVerifierIdentity(
  env: VisualVerifierHealthEnvironment,
): CurrentVerifierIdentity | null {
  const releaseCommit = resolveDeploymentReleaseCommit(env);
  const platformContractVersion =
    CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version ?? null;
  const updateClientSha256 = CURRENT_PLATFORM_RELEASE.update_client?.sha256 ?? null;
  const verifier = resolveExternalVisualVerifierConfig(env);
  const identitySecret = getDedicatedServerSecret(
    "BOTFLUENCERZ_IDENTITY_SECRET",
    env as NodeJS.ProcessEnv,
  );
  if (
    !releaseCommit
    || !Number.isInteger(platformContractVersion)
    || Number(platformContractVersion) <= 0
    || !SHA256_PATTERN.test(CURRENT_RUNTIME_CONTRACT_SHA256)
    || !SHA256_PATTERN.test(CURRENT_RUNTIME_ARTIFACT_SHA256)
    || !updateClientSha256
    || !SHA256_PATTERN.test(updateClientSha256)
    || !verifier.apiKey
    || verifier.fallbackMisconfigured
    || !identitySecret
    || !SAFE_MODEL_PATTERN.test(verifier.model)
    || (
      verifier.fallbackModel !== null
      && !SAFE_MODEL_PATTERN.test(verifier.fallbackModel)
    )
    || !Number.isInteger(verifier.timeoutMs)
  ) return null;

  // Bind the receipt to the exact ordered primary+fallback configuration
  // without persisting either credential or a reusable plain digest of one.
  // Rotation, reordering, enabling, or disabling either slot invalidates old
  // evidence immediately.
  const credentialBindingSha256 = (slot: "primary" | "fallback", apiKey: string) =>
    createHmac("sha256", identitySecret)
      .update("botfluencerz.external-visual-verifier-credential.v2\n", "utf8")
      .update(`${slot}\n`, "utf8")
      .update(apiKey, "utf8")
      .digest("hex");
  const configSha256 = createHash("sha256")
    .update(canonical({
      schema_version: "botfluencerz.external-visual-verifier-config.v2",
      canary_version: EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION,
      timeout_ms: verifier.timeoutMs,
      ordered_provider_slots: [
        {
          slot: "primary",
          provider: "openai_chat_completions",
          endpoint: "https://api.openai.com/v1/chat/completions",
          model: verifier.model,
          credential_binding_sha256:
            credentialBindingSha256("primary", verifier.apiKey),
        },
        verifier.fallbackApiKey && verifier.fallbackModel
          ? {
              slot: "fallback",
              enabled: true,
              provider: "openai_chat_completions",
              endpoint: "https://api.openai.com/v1/chat/completions",
              model: verifier.fallbackModel,
              credential_binding_sha256:
                credentialBindingSha256("fallback", verifier.fallbackApiKey),
            }
          : {
              slot: "fallback",
              enabled: false,
            },
      ],
    }), "utf8")
    .digest("hex");

  return {
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    releaseCommit,
    platformContractVersion: Number(platformContractVersion),
    contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    updateClientSha256,
    canaryVersion: EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION,
    provider: "openai_chat_completions",
    model: verifier.model,
    timeoutMs: verifier.timeoutMs,
    configSha256,
    providerSlotNames: [
      "primary",
      ...(verifier.fallbackApiKey && verifier.fallbackModel
        ? ["fallback" as const]
        : []),
    ],
  };
}

function exactRecordableLanes(
  lanes: ExternalVisualVerifierCanaryLane[],
): ExternalVisualVerifierCanaryLane[] | null {
  if (!Array.isArray(lanes)) return null;
  if (lanes.length !== REQUIRED_LANES.length) return null;
  const byName = new Map(lanes.map((lane) => [lane.name, lane]));
  if (byName.size !== REQUIRED_LANES.length) return null;
  const ordered = REQUIRED_LANES.map((name) => byName.get(name));
  if (ordered.some((lane) => (
    !lane
    || !["ok", "critical"].includes(lane.status)
    || (lane.status === "ok" && lane.reason !== null)
    || (lane.status === "critical" && (
      typeof lane.reason !== "string"
      || lane.reason.length < 1
      || lane.reason.length > 160
    ))
    || !Number.isSafeInteger(lane.latency_ms)
    || lane.latency_ms < 0
    || lane.latency_ms > 60_000
  ))) return null;
  return ordered as ExternalVisualVerifierCanaryLane[];
}

function exactRecordableProviderSlots(
  slots: ExternalVisualVerifierProviderSlotEvidence[],
  expectedNames: readonly ("primary" | "fallback")[],
) {
  if (!Array.isArray(slots)) return null;
  if (slots.length !== expectedNames.length) return null;
  const byName = new Map(slots.map((slot) => [slot.name, slot]));
  if (byName.size !== expectedNames.length) return null;
  const ordered = expectedNames.map((name) => byName.get(name));
  if (ordered.some((slot) => (
    !slot
    || !["ok", "critical"].includes(slot.status)
    || (slot.status === "ok" && slot.reason !== null)
    || (slot.status === "critical" && (
      typeof slot.reason !== "string"
      || slot.reason.length < 1
      || slot.reason.length > 160
    ))
    || !Number.isSafeInteger(slot.latency_ms)
    || slot.latency_ms < 0
    || slot.latency_ms > 60_000
    || ![0, 1].includes(slot.attempts)
  ))) return null;
  return ordered as ExternalVisualVerifierProviderSlotEvidence[];
}

function exactRecordableResult(
  result: ExternalVisualVerifierCanaryResult,
  identity: CurrentVerifierIdentity,
) {
  const lanes = exactRecordableLanes(result.lanes);
  const providerSlots = exactRecordableProviderSlots(
    result.provider_slots,
    identity.providerSlotNames,
  );
  if (
    result.check !== "external_visual_verifiers"
    || result.canary_version !== identity.canaryVersion
    || !["ok", "critical"].includes(result.status)
    || result.ok !== (result.status !== "critical")
    || result.model !== identity.model
    || !exactIso(result.checked_at)
    || !Number.isSafeInteger(result.duration_ms)
    || result.duration_ms < 0
    || result.duration_ms > 60_000
    || !lanes
    || !providerSlots
  ) return null;
  const hasCritical = lanes.some((lane) => lane.status === "critical")
    || providerSlots.some((slot) => slot.status === "critical");
  if (
    (result.status === "ok" && (
      hasCritical
      || providerSlots.some((slot) => slot.attempts !== 1)
    ))
    || (result.status === "critical" && !hasCritical)
  ) return null;
  return { lanes, providerSlots };
}

/**
 * Persist every structurally valid healthy or critical authenticated canary.
 * Critical events are append-only tombstones, preventing an older healthy
 * receipt from masking a newly dead lane or backup provider slot.
 */
export async function recordCurrentExternalVisualVerifierHealthSuccess(input: {
  client: ExternalVisualVerifierHealthClient;
  result: ExternalVisualVerifierCanaryResult;
  env?: VisualVerifierHealthEnvironment;
}): Promise<ExternalVisualVerifierHealthRecordResult> {
  const identity = currentVerifierIdentity(input.env ?? process.env);
  if (!identity) {
    return {
      status: "unavailable",
      receipt_id: null,
      valid_until: null,
      reason: "current_verifier_identity_unavailable",
    };
  }
  const evidence = exactRecordableResult(input.result, identity);
  if (!evidence) {
    return {
      status: "not_recorded",
      receipt_id: null,
      valid_until: null,
      reason: "canary_result_not_healthy",
    };
  }

  let data: unknown;
  let error: { message?: string } | null;
  try {
    ({ data, error } = await input.client.rpc(
      "record_external_visual_verifier_health_v1",
      {
        p_release_id: identity.releaseId,
        p_release_commit: identity.releaseCommit,
        p_platform_contract_version: identity.platformContractVersion,
        p_contract_sha256: identity.contractSha256,
        p_artifact_sha256: identity.artifactSha256,
        p_update_client_sha256: identity.updateClientSha256,
        p_canary_version: identity.canaryVersion,
        p_provider: identity.provider,
        p_model: identity.model,
        p_timeout_ms: identity.timeoutMs,
        p_config_sha256: identity.configSha256,
        p_checked_at: input.result.checked_at,
        p_duration_ms: input.result.duration_ms,
        p_event_status: input.result.status === "ok" ? "healthy" : "critical",
        p_lane_evidence: evidence.lanes,
        p_provider_slot_evidence: evidence.providerSlots,
      },
    ));
  } catch {
    return {
      status: "unavailable",
      receipt_id: null,
      valid_until: null,
      reason: "health_recorder_unavailable",
    };
  }
  if (error) {
    return {
      status: "unavailable",
      receipt_id: null,
      valid_until: null,
      reason: "health_recorder_unavailable",
    };
  }

  const receipt = record(data);
  const receiptId = typeof receipt?.receipt_id === "string"
    ? receipt.receipt_id
    : "";
  const checkedAt = exactIso(receipt?.checked_at) ? receipt.checked_at : null;
  const validUntil = exactIso(receipt?.valid_until) ? receipt.valid_until : null;
  if (
    receipt?.ok !== true
    || receipt.schema_version
      !== EXTERNAL_VISUAL_VERIFIER_HEALTH_RECEIPT_SCHEMA_VERSION
    || !UUID_PATTERN.test(receiptId)
    || receipt.release_id !== identity.releaseId
    || receipt.release_commit !== identity.releaseCommit
    || receipt.platform_contract_version !== identity.platformContractVersion
    || receipt.contract_sha256 !== identity.contractSha256
    || receipt.artifact_sha256 !== identity.artifactSha256
    || receipt.update_client_sha256 !== identity.updateClientSha256
    || receipt.canary_version !== identity.canaryVersion
    || receipt.provider !== identity.provider
    || receipt.model !== identity.model
    || receipt.timeout_ms !== identity.timeoutMs
    || receipt.config_sha256 !== identity.configSha256
    || receipt.event_status !== (
      input.result.status === "ok" ? "healthy" : "critical"
    )
    || !checkedAt
    || Date.parse(checkedAt) !== Date.parse(input.result.checked_at)
    || !validUntil
    || Date.parse(validUntil) - Date.parse(checkedAt) !== (
      input.result.status === "ok"
        ? EXTERNAL_VISUAL_VERIFIER_HEALTH_TTL_SECONDS * 1_000
        : 0
    )
  ) {
    return {
      status: "unavailable",
      receipt_id: null,
      valid_until: null,
      reason: "health_recorder_response_invalid",
    };
  }

  return {
    status: "recorded",
    receipt_id: receiptId,
    valid_until: new Date(Date.parse(validUntil)).toISOString(),
    reason: input.result.status === "ok"
      ? "external_visual_verifier_health_recorded"
      : "external_visual_verifier_critical_recorded",
  };
}

/**
 * Read only a recent success for the exact deployed release and current
 * provider configuration. Missing, expired, rotated, or malformed evidence is
 * never treated as healthy.
 */
export async function readCurrentExternalVisualVerifierHealth(input: {
  client: ExternalVisualVerifierHealthClient;
  env?: VisualVerifierHealthEnvironment;
}): Promise<CurrentExternalVisualVerifierHealth> {
  const identity = currentVerifierIdentity(input.env ?? process.env);
  if (!identity) {
    return {
      status: "unavailable",
      eligible: false,
      receipt_id: null,
      checked_at: null,
      valid_until: null,
      reason: "current_verifier_identity_unavailable",
    };
  }

  let data: unknown;
  let error: { message?: string } | null;
  try {
    ({ data, error } = await input.client.rpc(
      "read_current_external_visual_verifier_health_v1",
      {
        p_release_id: identity.releaseId,
        p_release_commit: identity.releaseCommit,
        p_platform_contract_version: identity.platformContractVersion,
        p_contract_sha256: identity.contractSha256,
        p_artifact_sha256: identity.artifactSha256,
        p_update_client_sha256: identity.updateClientSha256,
        p_canary_version: identity.canaryVersion,
        p_provider: identity.provider,
        p_model: identity.model,
        p_timeout_ms: identity.timeoutMs,
        p_config_sha256: identity.configSha256,
      },
    ));
  } catch {
    return {
      status: "unavailable",
      eligible: false,
      receipt_id: null,
      checked_at: null,
      valid_until: null,
      reason: "health_query_unavailable",
    };
  }
  if (error) {
    return {
      status: "unavailable",
      eligible: false,
      receipt_id: null,
      checked_at: null,
      valid_until: null,
      reason: "health_query_unavailable",
    };
  }

  const receipt = record(data);
  if (receipt?.ok !== true) {
    return {
      status: "not_healthy",
      eligible: false,
      receipt_id: null,
      checked_at: null,
      valid_until: null,
      reason: "current_exact_verifier_health_not_found",
    };
  }
  const receiptId = typeof receipt.receipt_id === "string"
    ? receipt.receipt_id
    : "";
  const checkedAt = exactIso(receipt.checked_at) ? receipt.checked_at : null;
  const validUntil = exactIso(receipt.valid_until) ? receipt.valid_until : null;
  if (
    receipt.schema_version
      !== EXTERNAL_VISUAL_VERIFIER_HEALTH_RECEIPT_SCHEMA_VERSION
    || !UUID_PATTERN.test(receiptId)
    || receipt.release_id !== identity.releaseId
    || receipt.release_commit !== identity.releaseCommit
    || receipt.platform_contract_version !== identity.platformContractVersion
    || receipt.contract_sha256 !== identity.contractSha256
    || receipt.artifact_sha256 !== identity.artifactSha256
    || receipt.update_client_sha256 !== identity.updateClientSha256
    || receipt.canary_version !== identity.canaryVersion
    || receipt.provider !== identity.provider
    || receipt.model !== identity.model
    || receipt.timeout_ms !== identity.timeoutMs
    || receipt.config_sha256 !== identity.configSha256
    || receipt.event_status !== "healthy"
    || receipt.unexpired !== true
    || !checkedAt
    || !validUntil
    || Date.parse(validUntil) - Date.parse(checkedAt)
      !== EXTERNAL_VISUAL_VERIFIER_HEALTH_TTL_SECONDS * 1_000
  ) {
    return {
      status: "not_healthy",
      eligible: false,
      receipt_id: null,
      checked_at: null,
      valid_until: null,
      reason: "current_exact_verifier_health_not_found",
    };
  }

  return {
    status: "healthy",
    eligible: true,
    receipt_id: receiptId,
    checked_at: new Date(Date.parse(checkedAt)).toISOString(),
    valid_until: new Date(Date.parse(validUntil)).toISOString(),
    reason: "current_exact_verifier_health_found",
  };
}
