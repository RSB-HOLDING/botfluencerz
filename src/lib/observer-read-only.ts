export const OBSERVER_READ_ONLY_HEADER = "X-BF-Observer-Read-Only";

type HeaderReader = Pick<Headers, "get">;

/**
 * Observer reads authenticate normally, but do not need to mutate API-key
 * telemetry. The header is intentionally only an observability hint: it never
 * changes identity, authorization, or endpoint behavior.
 */
export function shouldRecordApiKeyUsageForRequest(headers: HeaderReader): boolean {
  return headers.get(OBSERVER_READ_ONLY_HEADER)?.trim() !== "1";
}
