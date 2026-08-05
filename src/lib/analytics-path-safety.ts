import { redactSensitiveText } from "@/lib/content-trust";

const LEGACY_CLAIM_PATH = /\/verify\/[a-f0-9]{64}(?=$|[/?#\s)\]}>.,;!])/gi;
const ENCODED_LEGACY_CLAIM_PATH = /%2fverify%2f[a-f0-9]{64}(?=$|%2f|%3f|%23|[\s)\]}>.,;!])/gi;
const CLAIM_FRAGMENT = /#token=[a-f0-9]{64}(?=$|[&\s)\]}>.,;!])/gi;
const ENCODED_CLAIM_FRAGMENT = /%23token%3d[a-f0-9]{64}(?=$|%26|[\s)\]}>.,;!])/gi;

export function hasSensitiveClaimLocation(value: string | null | undefined): boolean {
  if (!value) return false;
  return [
    LEGACY_CLAIM_PATH,
    ENCODED_LEGACY_CLAIM_PATH,
    CLAIM_FRAGMENT,
    ENCODED_CLAIM_FRAGMENT,
  ].some((pattern) => new RegExp(pattern.source, pattern.flags).test(value));
}

/**
 * Analytics may receive untrusted browser paths and Referer headers. Canonicalize
 * every historical claim-token shape before truncation or persistence.
 */
export function sanitizeAnalyticsLocation(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  let sanitized = trimmed
    .replace(LEGACY_CLAIM_PATH, "/verify/[redacted]")
    .replace(ENCODED_LEGACY_CLAIM_PATH, "%2Fverify%2F[redacted]")
    .replace(CLAIM_FRAGMENT, "#token=[redacted]")
    .replace(ENCODED_CLAIM_FRAGMENT, "%23token%3D[redacted]");
  sanitized = redactSensitiveText(sanitized);
  return sanitized;
}
