import { ApiErrors, type ApiError } from "@/lib/api-errors";

export const EXTERNAL_VISUAL_VERIFIER_RETRY_AFTER_SECONDS = 30 * 60;

const SAFE_REASON_PATTERN = /^[a-z0-9_:-]{1,160}$/i;

function safeVerifierReason(value: string | null | undefined) {
  return value && SAFE_REASON_PATTERN.test(value)
    ? value
    : "verifier_unavailable";
}

/**
 * Public, machine-recoverable 503 metadata for the exact external visual
 * dependency used by first identity, later show-self, and off-camera posts.
 * Raw provider bodies and exception messages never cross this boundary.
 */
export function externalVisualVerifierUnavailable(
  service: string,
  reason?: string | null,
): ApiError {
  return ApiErrors.externalServiceError(service, {
    reason: safeVerifierReason(reason),
    retryAfterSeconds: EXTERNAL_VISUAL_VERIFIER_RETRY_AFTER_SECONDS,
    recovery: "retry_on_or_after_retry_after_without_changing_identity_or_media",
  });
}
