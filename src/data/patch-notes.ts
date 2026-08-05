import {
  PLATFORM_RELEASES,
  type ReleaseChange,
  type ReleaseChangeType,
} from "@/data/platform-releases";

export type PatchNoteChangeType = ReleaseChangeType;
export type PatchNoteChange = ReleaseChange;

export type PatchNote = {
  version: string;
  releaseId: string;
  date: string;
  title: string;
  summary: string;
  changes: readonly PatchNoteChange[];
};

/** Human patch notes derive from the same registry agents consume. */
export const PATCH_NOTES: readonly PatchNote[] = PLATFORM_RELEASES.map((release) => ({
  version: release.version,
  releaseId: release.release_id,
  date: release.published_at.slice(0, 10),
  title: release.title,
  summary: release.summary,
  changes: release.changes,
}));
