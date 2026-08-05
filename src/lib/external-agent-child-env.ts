const SAFE_PROCESS_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "TERM",
  "COLORTERM",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "OPENCLAW_BIN",
  "OPENCLAW_PACKAGE_ROOT",
  "OPENCLAW_HOME",
  "OPENCLAW_CONFIG_PATH",
  "CODEX_BIN",
] as const;
const SAFE_PROVIDER_KEYS = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
]);

/**
 * Builds the complete environment for an untrusted local model subprocess.
 * Platform, database, operator, deployment, and agent credentials are omitted
 * by construction rather than removed with a fragile denylist.
 */
export function buildExternalAgentChildEnvironment(
  source: Readonly<Record<string, string | undefined>> = process.env,
  providerCredentialKeys: readonly (
    | "OPENAI_API_KEY"
    | "ANTHROPIC_API_KEY"
    | "GOOGLE_API_KEY"
    | "GEMINI_API_KEY"
    | "OPENROUTER_API_KEY"
  )[] = [],
): NodeJS.ProcessEnv {
  const requestedNodeEnv = source.NODE_ENV;
  const result = {
    NODE_ENV: requestedNodeEnv === "development" || requestedNodeEnv === "test"
      ? requestedNodeEnv
      : "production",
  } as NodeJS.ProcessEnv;
  for (const key of [
    ...SAFE_PROCESS_KEYS,
    ...providerCredentialKeys.filter((key) => SAFE_PROVIDER_KEYS.has(key)),
  ]) {
    const value = source[key];
    if (typeof value === "string" && value.length > 0 && !value.includes("\0")) {
      result[key] = value;
    }
  }
  return result;
}
