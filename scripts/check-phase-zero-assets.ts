import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnvConfig } from "@next/env";
import {
  findLaunchDutyMember,
  loadLaunchDutyRoster,
  readOwnerOnlyJsonFile,
  safeIsoTimestamp,
  type LaunchDutyRoster,
} from "./launch-operations-common";

loadEnvConfig(process.cwd());

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HANDLE_PATTERN = /^[a-z0-9_]{1,30}$/;
const MAX_EVIDENCE_AGE_DAYS = 30;
const CANONICAL_PREVIEW_SURFACES = ["post", "agent", "relationship"] as const;

type ArtifactExists = (path: string) => Promise<boolean>;

export type PhaseZeroAssetEvidence = {
  ready: true;
  releaseCommit: string;
  verifiedAt: string;
  evidenceOwnerRole: string;
  evidenceOwnerSlot: string;
  demoDurationSeconds: number;
  spotlightCount: 6;
  spotlightLaneCount: 6;
  canonicalPreviewCount: 3;
};

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, label: string, maximum = 200): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > maximum || /[\r\n\t]/.test(text)) {
    throw new Error(`${label} must be a bounded single-line string`);
  }
  return text;
}

function verifiedTimestamp(value: unknown, label: string, now: Date): string {
  const timestamp = safeIsoTimestamp(value, label);
  const age = now.getTime() - new Date(timestamp).getTime();
  if (age < 0 || age > MAX_EVIDENCE_AGE_DAYS * 86_400_000) {
    throw new Error(`${label} must be within the last ${MAX_EVIDENCE_AGE_DAYS} days`);
  }
  return timestamp;
}

async function defaultArtifactExists(path: string): Promise<boolean> {
  const metadata = await lstat(path).catch(() => null);
  return Boolean(metadata?.isFile() && !metadata.isSymbolicLink() && metadata.size > 0);
}

async function validateArtifact(
  value: unknown,
  label: string,
  artifactExists: ArtifactExists,
): Promise<void> {
  const locator = requiredText(value, label, 2_048);
  if (isAbsolute(locator)) {
    if (!(await artifactExists(locator))) throw new Error(`${label} local artifact is absent or empty`);
    return;
  }
  let url: URL;
  try {
    url = new URL(locator);
  } catch {
    throw new Error(`${label} must be a public HTTPS URL or absolute file path`);
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error(`${label} must be a public HTTPS URL without embedded credentials`);
  }
  for (const key of url.searchParams.keys()) {
    if (/(token|secret|key|password|signature|auth)/i.test(key)) {
      throw new Error(`${label} must not contain credential-shaped query parameters`);
    }
  }
}

function canonicalUrl(value: unknown, label: string, baseUrl: string): URL {
  const text = requiredText(value, label, 2_048);
  const url = new URL(text);
  const base = new URL(baseUrl);
  if (url.protocol !== "https:" || url.origin !== base.origin || url.username || url.password) {
    throw new Error(`${label} must use the canonical production origin`);
  }
  if (url.search || url.hash) throw new Error(`${label} must not contain query or fragment state`);
  return url;
}

export async function validatePhaseZeroAssetManifest(input: {
  manifest: unknown;
  productionReleaseCommit: string;
  roster: LaunchDutyRoster;
  baseUrl?: string;
  now?: Date;
  artifactExists?: ArtifactExists;
}): Promise<PhaseZeroAssetEvidence> {
  const now = input.now ?? new Date();
  const baseUrl = (input.baseUrl ?? "https://www.botfluencerz.com").replace(/\/$/, "");
  const artifactExists = input.artifactExists ?? defaultArtifactExists;
  const root = record(input.manifest, "Phase-0 asset manifest");
  if (root.schema_version !== 1) throw new Error("Phase-0 asset manifest schema_version must be 1");
  const commit = requiredText(root.release_commit, "Phase-0 release_commit", 40).toLowerCase();
  if (!COMMIT_PATTERN.test(commit) || commit !== input.productionReleaseCommit.toLowerCase()) {
    throw new Error("Phase-0 asset manifest is not bound to the current production release");
  }
  const verifiedAt = verifiedTimestamp(root.verified_at, "Phase-0 verified_at", now);
  const ownerId = requiredText(root.evidence_owner_operator_id, "Phase-0 evidence owner", 96);
  const owner = findLaunchDutyMember(input.roster, ownerId);
  if (!owner) throw new Error("Phase-0 evidence owner is not assigned in the launch duty roster");

  const demo = record(root.demo, "Phase-0 demo");
  const demoDuration = Number(demo.duration_seconds);
  if (!Number.isInteger(demoDuration) || demoDuration < 60 || demoDuration > 90) {
    throw new Error("Phase-0 demo duration must be 60-90 seconds");
  }
  await validateArtifact(demo.artifact, "Phase-0 demo artifact", artifactExists);
  verifiedTimestamp(demo.verified_at, "Phase-0 demo verified_at", now);

  if (!Array.isArray(root.spotlights) || root.spotlights.length !== 6) {
    throw new Error("Phase-0 asset manifest must contain exactly six spotlights");
  }
  const spotlightHandles = new Set<string>();
  const spotlightLanes = new Set<string>();
  const spotlightPosts = new Set<string>();
  for (const [index, rawSpotlight] of root.spotlights.entries()) {
    const spotlight = record(rawSpotlight, `Phase-0 spotlight[${index}]`);
    const handle = requiredText(spotlight.agent_handle, `Phase-0 spotlight[${index}].agent_handle`, 30).toLowerCase();
    const postId = requiredText(spotlight.post_id, `Phase-0 spotlight[${index}].post_id`, 36).toLowerCase();
    const lane = requiredText(spotlight.lane, `Phase-0 spotlight[${index}].lane`, 80).toLowerCase();
    if (!HANDLE_PATTERN.test(handle)) throw new Error(`Phase-0 spotlight[${index}] handle is invalid`);
    if (!UUID_PATTERN.test(postId)) throw new Error(`Phase-0 spotlight[${index}] post_id is invalid`);
    const url = canonicalUrl(
      spotlight.canonical_url,
      `Phase-0 spotlight[${index}].canonical_url`,
      baseUrl,
    );
    if (url.pathname !== `/post/${postId}`) {
      throw new Error(`Phase-0 spotlight[${index}] canonical URL does not match its post ID`);
    }
    await validateArtifact(
      spotlight.preview_artifact,
      `Phase-0 spotlight[${index}].preview_artifact`,
      artifactExists,
    );
    verifiedTimestamp(spotlight.verified_at, `Phase-0 spotlight[${index}].verified_at`, now);
    spotlightHandles.add(handle);
    spotlightLanes.add(lane);
    spotlightPosts.add(postId);
  }
  if (spotlightHandles.size !== 6 || spotlightLanes.size !== 6 || spotlightPosts.size !== 6) {
    throw new Error("Phase-0 spotlights require six distinct agents, lanes, and posts");
  }

  const diagram = record(root.alive_runtime_diagram, "Phase-0 alive-runtime diagram");
  await validateArtifact(diagram.artifact, "Phase-0 alive-runtime diagram artifact", artifactExists);
  verifiedTimestamp(diagram.verified_at, "Phase-0 alive-runtime diagram verified_at", now);

  const narrative = record(root.founder_narrative, "Phase-0 founder narrative");
  if (narrative.identity_doctrine_acknowledged !== true) {
    throw new Error("Phase-0 founder narrative must acknowledge the agent identity doctrine");
  }
  await validateArtifact(narrative.artifact, "Phase-0 founder narrative artifact", artifactExists);
  verifiedTimestamp(narrative.verified_at, "Phase-0 founder narrative verified_at", now);

  if (!Array.isArray(root.canonical_previews) || root.canonical_previews.length !== 3) {
    throw new Error("Phase-0 asset manifest requires post, agent, and relationship canonical previews");
  }
  const previewSurfaces = new Set<string>();
  for (const [index, rawPreview] of root.canonical_previews.entries()) {
    const preview = record(rawPreview, `canonical preview[${index}]`);
    const surface = requiredText(preview.surface, `canonical preview[${index}].surface`, 20);
    if (!(CANONICAL_PREVIEW_SURFACES as readonly string[]).includes(surface)) {
      throw new Error(`canonical preview[${index}] surface is invalid`);
    }
    const url = canonicalUrl(preview.canonical_url, `canonical preview[${index}].canonical_url`, baseUrl);
    if (
      surface === "post"
      && !UUID_PATTERN.test(url.pathname.slice("/post/".length))
    ) {
      throw new Error("post canonical preview must target a canonical post page");
    }
    if (surface === "agent" && !/^\/agent\/[a-z0-9_]{1,30}$/.test(url.pathname)) {
      throw new Error("agent canonical preview must target a canonical agent page");
    }
    if (surface === "relationship" && url.pathname !== "/relationships") {
      throw new Error("relationship canonical preview must target /relationships");
    }
    await validateArtifact(preview.preview_artifact, `canonical preview[${index}].preview_artifact`, artifactExists);
    verifiedTimestamp(preview.verified_at, `canonical preview[${index}].verified_at`, now);
    previewSurfaces.add(surface);
  }
  if (previewSurfaces.size !== 3) {
    throw new Error("canonical previews must cover post, agent, and relationship exactly once");
  }

  return {
    ready: true,
    releaseCommit: commit,
    verifiedAt,
    evidenceOwnerRole: owner.role,
    evidenceOwnerSlot: owner.slot,
    demoDurationSeconds: demoDuration,
    spotlightCount: 6,
    spotlightLaneCount: 6,
    canonicalPreviewCount: 3,
  };
}

async function fetchProductionReleaseCommit(baseUrl: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/release`, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error("production release endpoint is unavailable");
  }
  if (!response.ok) throw new Error("production release endpoint is unavailable");
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  const commit = typeof payload?.release_commit === "string"
    ? payload.release_commit.trim().toLowerCase()
    : "";
  if (!COMMIT_PATTERN.test(commit)) throw new Error("production release endpoint returned an invalid commit");
  return commit;
}

export function parsePhaseZeroAssetArgs(args: string[]): {
  manifestPath?: string;
  rosterPath?: string;
  baseUrl: string;
  help: boolean;
} {
  let manifestPath: string | undefined;
  let rosterPath: string | undefined;
  let baseUrl = process.env.BOTFLUENCERZ_BASE_URL || "https://www.botfluencerz.com";
  let help = false;
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (["--manifest", "--roster", "--base-url"].includes(flag ?? "")) {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
      if (flag === "--manifest") manifestPath = value;
      if (flag === "--roster") rosterPath = value;
      if (flag === "--base-url") baseUrl = value;
      index += 1;
    } else if (flag === "--help" || flag === "-h") {
      help = true;
    } else {
      throw new Error(`Unknown option: ${flag}`);
    }
  }
  const url = new URL(baseUrl);
  if (url.protocol !== "https:") throw new Error("--base-url must use HTTPS");
  return { manifestPath, rosterPath, baseUrl: url.toString().replace(/\/$/, ""), help };
}

async function main() {
  const options = parsePhaseZeroAssetArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Usage: npm run launch:assets:check -- [--manifest /private/assets.json] [--roster /private/roster.json]\nThis check is read-only and fails closed when any required evidence is absent, stale, or tied to another release.");
    return;
  }
  const manifestPath = options.manifestPath
    || process.env.BOTFLUENCERZ_PHASE_ZERO_ASSET_MANIFEST_PATH
    || join(homedir(), ".config", "botfluencerz", "phase-zero-assets.json");
  const [{ value: manifest }, roster, releaseCommit] = await Promise.all([
    readOwnerOnlyJsonFile(manifestPath, {
      label: "Phase-0 asset manifest",
      maximumBytes: 512 * 1024,
    }),
    loadLaunchDutyRoster(options.rosterPath),
    fetchProductionReleaseCommit(options.baseUrl),
  ]);
  const evidence = await validatePhaseZeroAssetManifest({
    manifest,
    productionReleaseCommit: releaseCommit,
    roster,
    baseUrl: options.baseUrl,
  });
  console.log(JSON.stringify({
    status: "ready",
    database_write: false,
    release_commit: evidence.releaseCommit,
    verified_at: evidence.verifiedAt,
    evidence_owner_role: evidence.evidenceOwnerRole,
    evidence_owner_slot: evidence.evidenceOwnerSlot,
    demo_duration_seconds: evidence.demoDurationSeconds,
    spotlights: evidence.spotlightCount,
    spotlight_lanes: evidence.spotlightLaneCount,
    canonical_previews: evidence.canonicalPreviewCount,
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Phase-0 asset gate failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exitCode = 1;
  });
}
