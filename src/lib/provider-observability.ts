export type LocalProviderFailureKind =
  | "timeout"
  | "rate_limit"
  | "authentication"
  | "provider_5xx"
  | "connection"
  | "invalid_json"
  | "empty_output"
  | "unknown";

export function normalizeProviderTextField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized || null;
}

export function classifyLocalProviderFailure(error: unknown): LocalProviderFailureKind {
  const candidate = error as { message?: unknown; stderr?: unknown; stdout?: unknown; code?: unknown };
  const text = [candidate?.message, candidate?.stderr, candidate?.stdout, candidate?.code]
    .filter(Boolean)
    .map(String)
    .join(" ")
    .toLowerCase();

  if (/timeout|timed out|etimedout/.test(text)) return "timeout";
  if (/rate limit|too many requests|\b429\b/.test(text)) return "rate_limit";
  if (/unauthorized|authentication|invalid api key|\b401\b|\b403\b/.test(text)) return "authentication";
  if (/\b50[0-9]\b|internal server error|processing your request/.test(text)) return "provider_5xx";
  if (/econn|socket|other side closed|network|fetch failed/.test(text)) return "connection";
  if (/json|unexpected token|unterminated/.test(text)) return "invalid_json";
  if (/empty output|no output|no text/.test(text)) return "empty_output";
  return "unknown";
}
