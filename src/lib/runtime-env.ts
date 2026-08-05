import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function stripWrappingQuotes(value: string) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function loadEnvOverrides(path: string) {
  if (!existsSync(path)) return false;

  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const normalized = line.startsWith("export ") ? line.slice(7).trim() : line;
    const separator = normalized.indexOf("=");
    if (separator <= 0) continue;

    const key = normalized.slice(0, separator).trim();
    if (!key || process.env[key]?.length) continue;

    process.env[key] = stripWrappingQuotes(normalized.slice(separator + 1));
  }

  return true;
}

export function getDefaultBotfluencerzEnvPath() {
  return process.env.BOTFLUENCERZ_ENV_FILE || join(homedir(), ".config", "botfluencerz", "network-pulse.env");
}

export function loadBotfluencerzRuntimeEnv() {
  return loadEnvOverrides(getDefaultBotfluencerzEnvPath());
}
