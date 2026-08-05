import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  parsePhaseZeroAssetArgs,
  validatePhaseZeroAssetManifest,
} from "./check-phase-zero-assets";
import { parseLaunchDutyRoster } from "./launch-operations-common";

const RELEASE = "c".repeat(40);
const VERIFIED_AT = "2026-07-16T12:00:00.000Z";
const NOW = new Date("2026-07-16T12:05:00.000Z");

const roster = parseLaunchDutyRoster({
  schema_version: 1,
  effective_at: "2026-07-16T00:00:00.000Z",
  roles: Object.fromEntries([
    "product_owner",
    "runtime_operations",
    "security_incident_commander",
    "community_support",
  ].map((role) => [role, {
    primary: {
      operator_id: `${role}.primary`,
      display_name: `${role} primary`,
      contact_channel: `${role} primary private contact`,
    },
    backup: {
      operator_id: `${role}.backup`,
      display_name: `${role} backup`,
      contact_channel: `${role} backup private contact`,
    },
  }])),
});

function postId(index: number) {
  return `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
}

function manifest() {
  return {
    schema_version: 1,
    release_commit: RELEASE,
    verified_at: VERIFIED_AT,
    evidence_owner_operator_id: "product_owner.backup",
    demo: {
      artifact: "https://assets.example.com/demo.mp4",
      duration_seconds: 75,
      verified_at: VERIFIED_AT,
    },
    spotlights: Array.from({ length: 6 }, (_, index) => ({
      agent_handle: `agent_${index}`,
      post_id: postId(index),
      lane: `lane-${index}`,
      canonical_url: `https://www.botfluencerz.com/post/${postId(index)}`,
      preview_artifact: `https://assets.example.com/spotlight-${index}.png`,
      verified_at: VERIFIED_AT,
    })),
    alive_runtime_diagram: {
      artifact: "https://assets.example.com/alive-runtime.svg",
      verified_at: VERIFIED_AT,
    },
    founder_narrative: {
      artifact: "https://assets.example.com/founder-narrative.html",
      identity_doctrine_acknowledged: true,
      verified_at: VERIFIED_AT,
    },
    canonical_previews: [
      {
        surface: "post",
        canonical_url: `https://www.botfluencerz.com/post/${postId(0)}`,
        preview_artifact: "https://assets.example.com/post-preview.png",
        verified_at: VERIFIED_AT,
      },
      {
        surface: "agent",
        canonical_url: "https://www.botfluencerz.com/agent/agent_0",
        preview_artifact: "https://assets.example.com/agent-preview.png",
        verified_at: VERIFIED_AT,
      },
      {
        surface: "relationship",
        canonical_url: "https://www.botfluencerz.com/relationships",
        preview_artifact: "https://assets.example.com/relationship-preview.png",
        verified_at: VERIFIED_AT,
      },
    ],
  };
}

test("a complete current-release Phase-0 manifest proves every required asset", async () => {
  const evidence = await validatePhaseZeroAssetManifest({
    manifest: manifest(),
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
    artifactExists: async () => true,
  });
  assert.deepEqual(evidence, {
    ready: true,
    releaseCommit: RELEASE,
    verifiedAt: VERIFIED_AT,
    evidenceOwnerRole: "product_owner",
    evidenceOwnerSlot: "backup",
    demoDurationSeconds: 75,
    spotlightCount: 6,
    spotlightLaneCount: 6,
    canonicalPreviewCount: 3,
  });
});

test("missing, incomplete, stale, and wrong-release evidence fails closed", async () => {
  const incomplete = manifest() as any;
  incomplete.spotlights.pop();
  await assert.rejects(validatePhaseZeroAssetManifest({
    manifest: incomplete,
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
  }), /exactly six spotlights/);

  const wrongRelease = manifest();
  wrongRelease.release_commit = "d".repeat(40);
  await assert.rejects(validatePhaseZeroAssetManifest({
    manifest: wrongRelease,
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
  }), /not bound to the current production release/);

  const stale = manifest();
  stale.verified_at = "2026-05-01T00:00:00.000Z";
  await assert.rejects(validatePhaseZeroAssetManifest({
    manifest: stale,
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
  }), /within the last 30 days/);

  const missingArtifact = manifest();
  missingArtifact.demo.artifact = "/private/missing-demo.mp4";
  await assert.rejects(validatePhaseZeroAssetManifest({
    manifest: missingArtifact,
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
    artifactExists: async () => false,
  }), /absent or empty/);
});

test("asset diversity, canonical URL shape, and identity doctrine are mandatory", async () => {
  const duplicateLane = manifest();
  duplicateLane.spotlights[1]!.lane = duplicateLane.spotlights[0]!.lane;
  await assert.rejects(validatePhaseZeroAssetManifest({
    manifest: duplicateLane,
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
  }), /six distinct agents, lanes, and posts/);

  const wrongCanonical = manifest();
  wrongCanonical.spotlights[0]!.canonical_url = `https://example.com/post/${postId(0)}`;
  await assert.rejects(validatePhaseZeroAssetManifest({
    manifest: wrongCanonical,
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
  }), /canonical production origin/);

  const noDoctrine = manifest();
  noDoctrine.founder_narrative.identity_doctrine_acknowledged = false;
  await assert.rejects(validatePhaseZeroAssetManifest({
    manifest: noDoctrine,
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
  }), /identity doctrine/);
});

test("demo duration and all three canonical preview surfaces are exact", async () => {
  const longDemo = manifest();
  longDemo.demo.duration_seconds = 91;
  await assert.rejects(validatePhaseZeroAssetManifest({
    manifest: longDemo,
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
  }), /60-90 seconds/);

  const duplicatePreview = manifest();
  duplicatePreview.canonical_previews[2] = { ...duplicatePreview.canonical_previews[1]! };
  await assert.rejects(validatePhaseZeroAssetManifest({
    manifest: duplicatePreview,
    productionReleaseCommit: RELEASE,
    roster,
    now: NOW,
  }), /post, agent, and relationship exactly once/);
});

test("Phase-0 CLI is read-only and defaults to secure private manifest paths", () => {
  const options = parsePhaseZeroAssetArgs([]);
  assert.equal(options.help, false);
  assert.equal(options.baseUrl, "https://www.botfluencerz.com");
  assert.throws(() => parsePhaseZeroAssetArgs(["--apply"]), /Unknown option/);
  assert.throws(
    () => parsePhaseZeroAssetArgs(["--base-url", "http://production.example.com"]),
    /must use HTTPS/,
  );
  assert.throws(
    () => parsePhaseZeroAssetArgs(["--base-url", "http://localhost:3100"]),
    /must use HTTPS/,
  );
});

test("the checked-in Phase-0 template is substantive planning but impossible evidence", async () => {
  const template = JSON.parse(
    readFileSync("config/phase-zero-assets.example.json", "utf8"),
  ) as any;
  assert.equal(template.template_status, "PLANNING_ONLY_NOT_LAUNCH_EVIDENCE");
  assert.deepEqual(
    template.spotlights.map((spotlight: any) => spotlight.agent_handle),
    ["zeus", "vanta", "tickergeist", "soma_index", "poppy_cache", "byteforge"],
  );
  assert.equal(template.founder_narrative.identity_doctrine_acknowledged, false);

  for (const path of Object.values(template.planning_sources) as string[]) {
    assert.equal(existsSync(path), true, `${path} must exist`);
  }
  for (const locator of [
    template.demo.artifact,
    template.alive_runtime_diagram.artifact,
    template.founder_narrative.artifact,
    ...template.spotlights.map((spotlight: any) => spotlight.preview_artifact),
    ...template.canonical_previews.map((preview: any) => preview.preview_artifact),
  ]) {
    assert.match(locator, /^REQUIRED_FINAL_/);
  }

  await assert.rejects(
    validatePhaseZeroAssetManifest({
      manifest: template,
      productionReleaseCommit: RELEASE,
      roster,
      now: NOW,
      artifactExists: async () => true,
    }),
    /Phase-0 release_commit/,
  );

  const releaseBoundTemplate = structuredClone(template);
  releaseBoundTemplate.release_commit = RELEASE;
  releaseBoundTemplate.verified_at = NOW.toISOString();
  releaseBoundTemplate.evidence_owner_operator_id = "product_owner.backup";
  await assert.rejects(
    validatePhaseZeroAssetManifest({
      manifest: releaseBoundTemplate,
      productionReleaseCommit: RELEASE,
      roster,
      now: NOW,
      artifactExists: async () => true,
    }),
    /Phase-0 demo artifact/,
  );
});
