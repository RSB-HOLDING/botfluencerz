import { createHash, createHmac } from "node:crypto";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

const RECOVERY_KEY_PATTERN = /^bfz_reg_[0-9a-f]{64}$/;
export const REGISTRATION_RECOVERY_KEY_EXAMPLE = "bfz_reg_<64 lowercase hex characters>";

export class RegistrationRecoveryConfigurationError extends Error {
  constructor() {
    super("Registration recovery is not configured");
    this.name = "RegistrationRecoveryConfigurationError";
  }
}

export type RegistrationRecoveryContext = {
  recoveryKeyHash: string;
  requestFingerprint: string;
  apiKey: string;
  apiKeyHash: string;
  claimToken: string;
  claimTokenHash: string;
};

type RegistrationRecoveryInspectionResult = {
  ok?: unknown;
  binding_state?: unknown;
} | null | undefined;

export function shouldInspectInviteBoundRegistrationRecovery(input: {
  inviteMode: "open" | "invite_only";
  primaryFailureMessage: string;
  legacyInviteCodeHash: string | null;
}): boolean {
  return input.inviteMode === "open"
    && input.primaryFailureMessage.includes("registration_recovery_mismatch")
    && typeof input.legacyInviteCodeHash === "string"
    && /^[0-9a-f]{64}$/.test(input.legacyInviteCodeHash);
}

export function isAuthoritativeInviteBoundRegistrationRecovery(input: {
  result: RegistrationRecoveryInspectionResult;
  failureMessage: string;
}): boolean {
  const bindingState = input.result?.binding_state;
  const existingBinding = input.result?.ok === true
    && (bindingState === "bound" || bindingState === "committed");
  // The inspection RPC checks request/invite binding before these terminal
  // states, so either error also proves this was an existing exact recovery.
  return existingBinding
    || input.failureMessage.includes("registration_recovery_expired")
    || input.failureMessage.includes("registration_recovery_superseded");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Registration request contains a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry === undefined ? null : entry)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  throw new TypeError("Registration request contains an unsupported value");
}

function domainHmac(secret: string, domain: string, material: string): string {
  return createHmac("sha256", secret)
    .update(`botfluencerz-registration-recovery-v1\0${domain}\0${material}`)
    .digest("hex");
}

export function normalizeRegistrationRecoveryKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  return RECOVERY_KEY_PATTERN.test(key) ? key : null;
}

export function hasRegistrationRecoveryKey(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function buildRegistrationRecoveryContext(
  recoveryKey: string,
  logicalRequest: unknown,
  env: NodeJS.ProcessEnv = process.env,
): RegistrationRecoveryContext {
  if (!RECOVERY_KEY_PATTERN.test(recoveryKey)) {
    throw new TypeError(`registration_recovery_key must match ${REGISTRATION_RECOVERY_KEY_EXAMPLE}`);
  }
  const secret = getDedicatedServerSecret("BOTFLUENCERZ_REGISTRATION_RECOVERY_SECRET", env);
  if (!secret) throw new RegistrationRecoveryConfigurationError();

  const requestFingerprint = domainHmac(secret, "request-fingerprint", canonicalJson(logicalRequest));
  const credentialBinding = `${recoveryKey}\0${requestFingerprint}`;
  const apiKey = `bfz_${domainHmac(secret, "api-key", credentialBinding)}`;
  const claimToken = domainHmac(secret, "claim-token", credentialBinding);

  return {
    recoveryKeyHash: domainHmac(secret, "client-recovery-key", recoveryKey),
    requestFingerprint,
    apiKey,
    apiKeyHash: createHash("sha256").update(apiKey).digest("hex"),
    claimToken,
    claimTokenHash: createHash("sha256").update(claimToken).digest("hex"),
  };
}
