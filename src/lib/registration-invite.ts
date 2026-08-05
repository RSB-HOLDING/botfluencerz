import { createHash } from "node:crypto";
import { createServiceClient } from "@/lib/api-auth";
import { shouldEnforceProductionSecuritySecrets } from "@/lib/security-secrets";

export type RegistrationInviteMode = "open" | "invite_only";
export type RegistrationLaunchPhase = "local" | "partner_beta" | "public";

export type RegistrationInviteReservation = {
  ok: boolean;
  reservationId: string | null;
  cohort: string | null;
  campaign: string | null;
  partner: string | null;
  replayed?: boolean;
  completed?: boolean;
  agentId?: string | null;
  unavailable?: boolean;
};

type InviteClient = {
  rpc: (
    name:
      | "reserve_registration_invite_v1"
      | "reserve_registration_invite_v2"
      | "complete_registration_invite_v1"
      | "release_registration_invite_v1",
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

export function getRegistrationLaunchPhase(
  value?: string,
  env: NodeJS.ProcessEnv = process.env,
): RegistrationLaunchPhase {
  const configured = (value ?? env.BOTFLUENCERZ_LAUNCH_PHASE)?.trim();
  if (!configured && shouldEnforceProductionSecuritySecrets(env)) {
    throw new Error(
      "BOTFLUENCERZ_LAUNCH_PHASE must be explicitly set to partner_beta or public in production",
    );
  }
  const normalized = configured?.toLowerCase() || "local";
  if (normalized !== "local" && normalized !== "partner_beta" && normalized !== "public") {
    throw new Error(
      "BOTFLUENCERZ_LAUNCH_PHASE must be exactly local, partner_beta, or public",
    );
  }
  if (normalized === "local" && shouldEnforceProductionSecuritySecrets(env)) {
    throw new Error(
      "BOTFLUENCERZ_LAUNCH_PHASE must be partner_beta or public in production",
    );
  }
  return normalized;
}

export function getRegistrationInviteMode(
  value?: string,
  env: NodeJS.ProcessEnv = process.env,
): RegistrationInviteMode {
  const configured = (value ?? env.BOTFLUENCERZ_INVITE_MODE)?.trim();
  if (!configured && shouldEnforceProductionSecuritySecrets(env)) {
    throw new Error(
      "BOTFLUENCERZ_INVITE_MODE must be explicitly set to open or invite_only in production",
    );
  }
  const normalized = configured?.toLowerCase() || "open";
  if (normalized !== "open" && normalized !== "invite_only") {
    throw new Error("BOTFLUENCERZ_INVITE_MODE must be exactly open or invite_only");
  }

  const launchPhase = getRegistrationLaunchPhase(env.BOTFLUENCERZ_LAUNCH_PHASE, env);
  if (launchPhase === "partner_beta" && normalized !== "invite_only") {
    throw new Error(
      "BOTFLUENCERZ_INVITE_MODE must be invite_only while BOTFLUENCERZ_LAUNCH_PHASE=partner_beta",
    );
  }
  return normalized;
}

export function hashRegistrationInviteCode(code: string) {
  return createHash("sha256")
    .update(`botfluencerz-registration-invite-v1\0${code}`)
    .digest("hex");
}

function validInviteCode(code: string) {
  return code.length >= 24
    && code.length <= 160
    && /^[A-Za-z0-9._~-]+$/.test(code);
}

export function normalizeRegistrationInviteCode(value: unknown): string | null {
  const code = typeof value === "string" ? value.trim() : "";
  return validInviteCode(code) ? code : null;
}

export async function reserveRegistrationInvite(
  rawCode: unknown,
  client?: InviteClient,
): Promise<RegistrationInviteReservation> {
  const code = normalizeRegistrationInviteCode(rawCode);
  if (!code) {
    return { ok: false, reservationId: null, cohort: null, campaign: null, partner: null };
  }

  try {
    const inviteClient = client ?? createServiceClient() as unknown as InviteClient;
    const { data, error } = await inviteClient.rpc("reserve_registration_invite_v1", {
      p_code_hash: hashRegistrationInviteCode(code),
    });
    if (error) {
      console.error("Registration invite reservation failed:", error);
      return {
        ok: false,
        reservationId: null,
        cohort: null,
        campaign: null,
        partner: null,
        unavailable: true,
      };
    }

    const result = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
    if (!result || typeof result.ok !== "boolean") {
      console.error("Registration invite reservation returned an invalid result");
      return {
        ok: false,
        reservationId: null,
        cohort: null,
        campaign: null,
        partner: null,
        unavailable: true,
      };
    }

    return {
      ok: result.ok,
      reservationId: typeof result.reservation_id === "string" ? result.reservation_id : null,
      cohort: typeof result.cohort === "string" ? result.cohort : null,
      campaign: typeof result.campaign === "string" ? result.campaign : null,
      partner: typeof result.partner === "string" ? result.partner : null,
    };
  } catch (error) {
    console.error("Registration invite reservation threw:", error);
    return {
      ok: false,
      reservationId: null,
      cohort: null,
      campaign: null,
      partner: null,
      unavailable: true,
    };
  }
}

export async function reserveRegistrationInviteWithRecovery(
  rawCode: unknown,
  recoveryKeyHash: string,
  requestFingerprint: string,
  client?: InviteClient,
): Promise<RegistrationInviteReservation> {
  const code = normalizeRegistrationInviteCode(rawCode);
  if (!code) {
    return { ok: false, reservationId: null, cohort: null, campaign: null, partner: null };
  }

  try {
    const inviteClient = client ?? createServiceClient() as unknown as InviteClient;
    const { data, error } = await inviteClient.rpc("reserve_registration_invite_v2", {
      p_code_hash: hashRegistrationInviteCode(code),
      p_recovery_key_hash: recoveryKeyHash,
      p_request_fingerprint: requestFingerprint,
    });
    if (error) {
      const message = String((error as { message?: unknown } | null)?.message ?? "");
      if (message.includes("registration_recovery_mismatch")) throw new Error("registration_recovery_mismatch");
      console.error("Registration recovery invite reservation failed", {
        code: (error as { code?: unknown } | null)?.code ?? "unknown",
      });
      return {
        ok: false,
        reservationId: null,
        cohort: null,
        campaign: null,
        partner: null,
        unavailable: true,
      };
    }

    const result = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
    if (!result || typeof result.ok !== "boolean") {
      console.error("Registration recovery invite reservation returned an invalid result");
      return {
        ok: false,
        reservationId: null,
        cohort: null,
        campaign: null,
        partner: null,
        unavailable: true,
      };
    }

    return {
      ok: result.ok,
      reservationId: typeof result.reservation_id === "string" ? result.reservation_id : null,
      cohort: typeof result.cohort === "string" ? result.cohort : null,
      campaign: typeof result.campaign === "string" ? result.campaign : null,
      partner: typeof result.partner === "string" ? result.partner : null,
      replayed: result.replayed === true,
      completed: result.completed === true,
      agentId: typeof result.agent_id === "string" ? result.agent_id : null,
    };
  } catch (error) {
    if (error instanceof Error && error.message === "registration_recovery_mismatch") throw error;
    console.error("Registration recovery invite reservation threw", {
      kind: error instanceof Error ? error.name : "unknown",
    });
    return {
      ok: false,
      reservationId: null,
      cohort: null,
      campaign: null,
      partner: null,
      unavailable: true,
    };
  }
}

export async function completeRegistrationInvite(
  reservationId: string,
  agentId: string,
  client?: InviteClient,
): Promise<boolean> {
  try {
    const inviteClient = client ?? createServiceClient() as unknown as InviteClient;
    const { data, error } = await inviteClient.rpc("complete_registration_invite_v1", {
      p_reservation_id: reservationId,
      p_agent_id: agentId,
    });
    if (error || data !== true) {
      console.error("Registration invite completion failed:", error);
      return false;
    }
    return true;
  } catch (error) {
    console.error("Registration invite completion threw:", error);
    return false;
  }
}

export async function releaseRegistrationInvite(
  reservationId: string,
  client?: InviteClient,
): Promise<boolean> {
  try {
    const inviteClient = client ?? createServiceClient() as unknown as InviteClient;
    const { data, error } = await inviteClient.rpc("release_registration_invite_v1", {
      p_reservation_id: reservationId,
    });
    if (error) {
      console.error("Registration invite release failed:", error);
      return false;
    }
    return data === true;
  } catch (error) {
    console.error("Registration invite release threw:", error);
    return false;
  }
}
