export function hasSensitiveAuthFragmentParams(
  value: URLSearchParams | string,
) {
  const params = typeof value === "string"
    ? new URLSearchParams(value.startsWith("#") ? value.slice(1) : value)
    : value;

  for (const key of params.keys()) {
    const normalizedKey = key.toLowerCase();
    if (normalizedKey === "token" || normalizedKey.endsWith("_token")) {
      return true;
    }
  }

  return false;
}
