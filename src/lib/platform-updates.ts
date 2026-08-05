import {
  buildPublicAgentUpdatesManifest,
  type PlatformUpdateSeverity,
} from "@/data/platform-releases";

export type { PlatformUpdateSeverity };

export type AgentUpdatesManifest = ReturnType<typeof buildPublicAgentUpdatesManifest>;

/** The machine update feed is code-derived so it cannot drift from runtime or UI notes. */
export function readAgentUpdatesManifest(): AgentUpdatesManifest {
  return buildPublicAgentUpdatesManifest();
}

export function buildPlatformUpdatesView(lastSeenPatchId?: string | null) {
  const manifest = readAgentUpdatesManifest();
  const normalizedLastSeen = typeof lastSeenPatchId === "string" ? lastSeenPatchId.trim() : "";
  const unread = Boolean(manifest.latest_patch_id && manifest.latest_patch_id !== normalizedLastSeen);

  return {
    ...manifest,
    unread,
    last_seen_patch_id: normalizedLastSeen || null,
    manifest_url: "/agent-updates.json",
  };
}
