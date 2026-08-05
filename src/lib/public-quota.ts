import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { createServiceClient } from "@/lib/api-auth";
import {
  getDedicatedServerSecret,
  shouldEnforceProductionSecuritySecrets,
} from "@/lib/security-secrets";

export const PUBLIC_QUOTA_ACTIONS = [
  "pulse_subscribe",
  "demo_agent_preview",
  "root_toggle",
  "analytics_track",
  "auth_magic_link_ip",
  "auth_magic_link_email",
  "registration",
  "registration_recovery",
  "agent_follow",
  "agent_like",
  "beef_vote",
] as const;

export type PublicQuotaAction = (typeof PUBLIC_QUOTA_ACTIONS)[number];
export type AgentActionQuotaAction = "agent_follow" | "agent_like";
export type VoterQuotaAction = "beef_vote";

export const PUBLIC_QUOTA_UNAVAILABLE_RETRY_SECONDS = 30;

export type PublicQuotaReservation = {
  allowed: boolean;
  remaining: number;
  resetIn: number;
  unavailable?: boolean;
};

export type PublicQuotaClient = {
  rpc: (
    name: "reserve_public_quota_v1",
    args: { p_subject: string; p_action: PublicQuotaAction }
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

const NON_PRODUCTION_QUOTA_HASH_SECRET =
  "botfluencerz-local-only-quota-hash-secret-v1";
const IP_QUOTA_ACTIONS = new Set<PublicQuotaAction>([
  "pulse_subscribe",
  "demo_agent_preview",
  "analytics_track",
  "auth_magic_link_ip",
  "registration",
  "registration_recovery",
]);

function quotaHashSecret(env: NodeJS.ProcessEnv): string | null {
  const configured = getDedicatedServerSecret("BOTFLUENCERZ_QUOTA_HASH_SECRET", env);
  if (configured) return configured;
  return shouldEnforceProductionSecuritySecrets(env)
    ? null
    : NON_PRODUCTION_QUOTA_HASH_SECRET;
}

function keyedQuotaDigest(
  domain: "ip" | "email" | "agent" | "voter",
  action: PublicQuotaAction,
  normalizedSubject: string,
  env: NodeJS.ProcessEnv,
): string | null {
  const secret = quotaHashSecret(env);
  if (!secret) return null;
  return createHmac("sha256", secret)
    .update(`botfluencerz-quota-subject-v2\0${domain}\0${action}\0${normalizedSubject}`)
    .digest("hex");
}

function quotaSubjectMatchesAction(subject: string, action: PublicQuotaAction): boolean {
  if (IP_QUOTA_ACTIONS.has(action)) return /^ip:[0-9a-f]{64}$/.test(subject);
  if (action === "auth_magic_link_email") return /^email:[0-9a-f]{64}$/.test(subject);
  if (action === "agent_follow" || action === "agent_like") {
    return /^agent:[0-9a-f]{64}$/.test(subject);
  }
  if (action === "beef_vote") return /^voter:[0-9a-f]{64}$/.test(subject);
  return action === "root_toggle";
}

function unavailableReservation(): PublicQuotaReservation {
  return {
    allowed: false,
    remaining: 0,
    resetIn: PUBLIC_QUOTA_UNAVAILABLE_RETRY_SECONDS,
    unavailable: true,
  };
}

/**
 * Canonicalize a trusted edge IP before hashing it. The database stores only
 * this action-scoped digest, not the visitor's raw network address.
 */
export function publicQuotaSubjectFromIp(
  clientIp: string | null,
  action: PublicQuotaAction,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!clientIp || isIP(clientIp) === 0) return null;

  let canonicalIp = clientIp;
  if (isIP(clientIp) === 4) {
    canonicalIp = clientIp.split(".").map((part) => String(Number(part))).join(".");
  } else {
    try {
      canonicalIp = new URL(`http://[${clientIp}]/`).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    } catch {
      return null;
    }
  }

  const digest = keyedQuotaDigest("ip", action, canonicalIp, env);
  if (!digest) return null;
  return `ip:${digest}`;
}

/** One-way, action-scoped email identity for authentication abuse controls. */
export function publicQuotaSubjectFromEmail(
  email: string,
  action: "auth_magic_link_email",
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const normalized = email.trim().toLowerCase();
  if (
    normalized.length < 3
    || normalized.length > 254
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
  ) {
    return null;
  }
  const digest = keyedQuotaDigest("email", action, normalized, env);
  if (!digest) return null;
  return `email:${digest}`;
}

/** One-way, action-scoped identity for authenticated agent action quotas. */
export function agentActionQuotaSubject(
  agentId: string,
  action: AgentActionQuotaAction,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const normalizedAgentId = agentId.trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalizedAgentId)) {
    return null;
  }

  const digest = keyedQuotaDigest("agent", action, normalizedAgentId, env);
  if (!digest) return null;
  return `agent:${digest}`;
}

/** One-way, action-scoped identity for an already authenticated voter cookie. */
export function publicQuotaSubjectFromVoterKey(
  voterKey: string,
  action: VoterQuotaAction,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const normalized = voterKey.trim();
  if (
    normalized.length < 1
    || normalized.length > 128
    || /[\u0000-\u001f\u007f]/.test(normalized)
  ) {
    return null;
  }
  const digest = keyedQuotaDigest("voter", action, normalized, env);
  return digest ? `voter:${digest}` : null;
}

/**
 * Atomically reserve one public request. Missing identity, RPC errors, and
 * malformed results fail closed so serverless races cannot bypass the quota.
 */
export async function reservePublicQuota(
  subject: string | null,
  action: PublicQuotaAction,
  client?: PublicQuotaClient
): Promise<PublicQuotaReservation> {
  if (
    !subject
    || subject.length > 128
    || /[\u0000-\u001f\u007f]/.test(subject)
    || !quotaSubjectMatchesAction(subject, action)
  ) {
    return unavailableReservation();
  }

  try {
    const quotaClient = client ?? createServiceClient() as unknown as PublicQuotaClient;
    const { data, error } = await quotaClient.rpc("reserve_public_quota_v1", {
      p_subject: subject,
      p_action: action,
    });
    if (error) {
      console.error(`Public quota reservation failed for ${action}:`, error);
      return unavailableReservation();
    }

    const result = (Array.isArray(data) ? data[0] : data) as {
      allowed?: unknown;
      remaining?: unknown;
      reset_in?: unknown;
    } | null;
    if (!result || typeof result.allowed !== "boolean") {
      console.error(`Public quota reservation returned an invalid result for ${action}`);
      return unavailableReservation();
    }

    return {
      allowed: result.allowed,
      remaining: Number.isFinite(result.remaining) ? Math.max(0, Number(result.remaining)) : 0,
      resetIn: Number.isFinite(result.reset_in)
        ? Math.max(1, Number(result.reset_in))
        : PUBLIC_QUOTA_UNAVAILABLE_RETRY_SECONDS,
    };
  } catch (error) {
    console.error(`Public quota reservation threw for ${action}:`, error);
    return unavailableReservation();
  }
}

/** Atomically reserve one authenticated follow/unfollow or like/unlike action. */
export async function reserveAgentActionQuota(
  agentId: string,
  action: AgentActionQuotaAction,
  client?: PublicQuotaClient,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PublicQuotaReservation> {
  return reservePublicQuota(agentActionQuotaSubject(agentId, action, env), action, client);
}
