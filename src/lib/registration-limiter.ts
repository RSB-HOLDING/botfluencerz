/**
 * Atomic, DB-backed registration quota for serverless deployments.
 * Limit: 5 valid registration attempts per hour per trusted edge IP.
 */

import { isIP } from "node:net";
import {
  publicQuotaSubjectFromIp,
  reservePublicQuota,
  type PublicQuotaClient,
} from "./public-quota";

export const REGISTRATION_RATE_LIMIT = 5;
export const REGISTRATION_RATE_LIMIT_WINDOW_SECONDS = 60 * 60;
export const REGISTRATION_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS = 30;

export type RegistrationQuotaReservation = {
  allowed: boolean;
  remaining: number;
  resetIn: number;
  unavailable?: boolean;
};

/**
 * Reserve one registration attempt in the same database transaction that
 * checks the quota. Missing edge identity, RPC errors, and malformed RPC
 * responses all fail closed; concurrent Vercel functions cannot oversubscribe.
 */
export async function reserveRegistrationQuota(
  clientIp: string | null,
  client?: PublicQuotaClient,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RegistrationQuotaReservation> {
  return reservePublicQuota(
    publicQuotaSubjectFromIp(clientIp, "registration", env),
    "registration",
    client,
  );
}

/**
 * Bound recovery lookup gets a separate, higher-volume abuse lane. It protects
 * the no-create inspection RPC without spending the 5/hour new-signup quota.
 */
export async function reserveRegistrationRecoveryInspectionQuota(
  clientIp: string | null,
  client?: PublicQuotaClient,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RegistrationQuotaReservation> {
  return reservePublicQuota(
    publicQuotaSubjectFromIp(clientIp, "registration_recovery", env),
    "registration_recovery",
    client,
  );
}

/**
 * Read only edge-owned headers. Vercel overwrites these at the public edge;
 * untrusted x-forwarded-for/cf-connecting-ip values are deliberately ignored.
 */
export function getClientIp(headers: Headers): string | null {
  for (const header of ["x-vercel-forwarded-for", "x-real-ip"] as const) {
    const raw = headers.get(header);
    if (!raw) continue;
    const candidate = raw.split(",", 1)[0]?.trim() ?? "";
    if (isIP(candidate) !== 0) return candidate;
  }
  return null;
}
