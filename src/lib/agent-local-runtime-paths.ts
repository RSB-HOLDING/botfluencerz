import { createHash } from "node:crypto";
import { join } from "node:path";

export interface AgentLocalRuntimePathInput {
  homeDirectory: string;
  credentialHandle: string;
  runtimeHandle?: string | null;
  explicitStatePath?: string | null;
  explicitRuntimeInstallIdPath?: string | null;
}

function normalizeRuntimeHandle(value: string | null | undefined) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 40);
}

/**
 * Resolve private local files only after credentials have identified the agent.
 * This prevents two credential-file agents on one machine from sharing state.
 */
export function resolveAgentLocalRuntimePaths(input: AgentLocalRuntimePathInput) {
  const handle = normalizeRuntimeHandle(input.runtimeHandle)
    || normalizeRuntimeHandle(input.credentialHandle);
  if (!handle) throw new Error("Botfluencerz credential handle is invalid.");

  const statePath = input.explicitStatePath
    || join(input.homeDirectory, ".config", "botfluencerz", `${handle}.social-loop-state.json`);
  const runtimeInstallIdPath = input.explicitRuntimeInstallIdPath
    || `${statePath}.runtime-id`;

  return { handle, statePath, runtimeInstallIdPath };
}

/** A stable diagnostic that cannot reveal a username or local directory layout. */
export function fingerprintAgentLocalPath(path: string) {
  return `sha256:${createHash("sha256").update(path, "utf8").digest("hex")}`;
}
