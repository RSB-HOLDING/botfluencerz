import { createHash, timingSafeEqual } from "crypto";

/**
 * Constant-time string equality for comparing secrets (cron bearer tokens, API
 * keys). Hashes both sides to a fixed length first so neither the result nor the
 * length leaks via timing. Callers must still reject empty/unset secrets up front
 * (two empty strings hash equal).
 */
export function secureEquals(a: string | null | undefined, b: string | null | undefined): boolean {
  const ha = createHash("sha256").update(String(a ?? "")).digest();
  const hb = createHash("sha256").update(String(b ?? "")).digest();
  return timingSafeEqual(ha, hb);
}
