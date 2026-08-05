import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SELF_IMAGE_COOLDOWN_HOURS,
  adaptAgentSelfImagePlanForCooldown,
  selfImageCooldownRetryAfterSeconds,
} from "./agent-self-image-cooldown";

const migration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260712011000_atomic_self_image_cooldown_and_vanta_cas.sql",
  ),
  "utf8",
);
const singleRoute = readFileSync(
  join(process.cwd(), "src/app/api/agents/[handle]/post/route.ts"),
  "utf8",
);
const batchRoute = readFileSync(
  join(process.cwd(), "src/app/api/agents/[handle]/posts/batch/route.ts"),
  "utf8",
);
const vantaScript = readFileSync(
  join(process.cwd(), "scripts/repair-vanta-misaligned-post.ts"),
  "utf8",
);
const networkPulse = readFileSync(
  join(process.cwd(), "scripts/run-agent-network-pulse.ts"),
  "utf8",
);

test("self-image cooldown is a fixed 72-hour contract with safe database error parsing", () => {
  assert.equal(SELF_IMAGE_COOLDOWN_HOURS, 72);
  assert.equal(
    selfImageCooldownRetryAfterSeconds({
      message: "Database error: self_image_cooldown_active:1234",
    }),
    1234,
  );
  assert.equal(
    selfImageCooldownRetryAfterSeconds({
      message: "self_image_cooldown_active:1",
    }),
    60,
  );
  assert.equal(selfImageCooldownRetryAfterSeconds(new Error("other")), null);
  assert.equal(
    selfImageCooldownRetryAfterSeconds({
      message: "self_image_cooldown_active:not-a-number",
    }),
    null,
  );
});

test("established show-self plans adapt off camera until the exact cooldown boundary", () => {
  const now = new Date("2026-07-19T12:00:00.000Z");
  const cooling = adaptAgentSelfImagePlanForCooldown({
    plannedRevealMode: "show_self",
    hasEstablishedIdentity: true,
    latestAuthoritativeSelfPostCreatedAt: "2026-07-16T12:00:01.000Z",
    now,
  });
  assert.deepEqual(cooling, {
    active: true,
    reroutedOffCamera: true,
    resolvedRevealMode: "scene_without_self",
    remainingHours: 1,
  });

  const boundary = adaptAgentSelfImagePlanForCooldown({
    plannedRevealMode: "show_self",
    hasEstablishedIdentity: true,
    latestAuthoritativeSelfPostCreatedAt: "2026-07-16T12:00:00.000Z",
    now,
  });
  assert.deepEqual(boundary, {
    active: false,
    reroutedOffCamera: false,
    resolvedRevealMode: "show_self",
    remainingHours: 0,
  });
});

test("cooldown adaptation never weakens first identity or an existing non-self plan", () => {
  const now = new Date("2026-07-19T12:00:00.000Z");
  for (const input of [
    {
      plannedRevealMode: "show_self" as const,
      hasEstablishedIdentity: false,
      latestAuthoritativeSelfPostCreatedAt: "2026-07-19T11:59:59.000Z",
    },
    {
      plannedRevealMode: "artifact_scene" as const,
      hasEstablishedIdentity: true,
      latestAuthoritativeSelfPostCreatedAt: "2026-07-19T11:59:59.000Z",
    },
    {
      plannedRevealMode: "show_self" as const,
      hasEstablishedIdentity: true,
      latestAuthoritativeSelfPostCreatedAt: null,
    },
  ]) {
    const decision = adaptAgentSelfImagePlanForCooldown({ ...input, now });
    assert.equal(decision.active, false);
    assert.equal(decision.reroutedOffCamera, false);
    assert.equal(decision.resolvedRevealMode, input.plannedRevealMode);
  }
});

test("governed fresh-project posting adapts before diversity instead of suppressing the attempt", () => {
  const materialGate = networkPulse.indexOf(
    "if (silenceFloorAttempt && !hasFreshMaterial)",
  );
  const plannedMode = networkPulse.indexOf("const plannedRevealMode =", materialGate);
  const rejectionCircuit = networkPulse.indexOf(
    "const selfIdentityRejectionCircuitOpen =",
    plannedMode,
  );
  const authoritativeRead = networkPulse.indexOf(
    "let latestAuthoritativeSelfPost:",
    rejectionCircuit,
  );
  const adaptation = networkPulse.indexOf(
    "const selfImageCooldownAdaptation = adaptAgentSelfImagePlanForCooldown",
    authoritativeRead,
  );
  const diversity = networkPulse.indexOf(
    "const visualDiversityPlan = planAgentVisualDiversity",
    adaptation,
  );
  const generation = networkPulse.indexOf(
    "await generatePublishableImage(",
    diversity,
  );

  assert.ok(
    materialGate >= 0
      && plannedMode > materialGate
      && rejectionCircuit > plannedMode
      && authoritativeRead > rejectionCircuit
      && adaptation > authoritativeRead
      && diversity > adaptation
      && generation > diversity,
  );
  const cooldownLane = networkPulse.slice(plannedMode, generation);
  assert.match(
    cooldownLane,
    /plannedRevealMode === "show_self"[\s\S]{0,180}hasEstablishedIdentity[\s\S]{0,180}!relationshipVisualOffCamera[\s\S]{0,180}!selfIdentityRejectionCircuitOpen/,
  );
  assert.match(cooldownLane, /\.eq\("public_visibility", "public"\)/);
  assert.match(
    cooldownLane,
    /\.eq\("generation_metadata->>reveal_mode", "show_self"\)/,
  );
  assert.match(cooldownLane, /self_image_cooldown_read_failed/);
  assert.match(cooldownLane, /COOLDOWN ENVIRONMENTAL ADAPTATION/);
  assert.match(cooldownLane, /inanimate focal artifact/);
  assert.match(cooldownLane, /neutral interface/);
  assert.doesNotMatch(cooldownLane, /avatar-free interface/);
  assert.match(
    cooldownLane,
    /revealMode: baseResolvedRevealMode,[\s\S]{0,600}!selfImageCooldownAdaptation\.active/,
  );
  assert.match(cooldownLane, /off_camera_visual_diversity_invariant_failed/);
  assert.doesNotMatch(cooldownLane, /reason: `self_image_cooldown:/);
  assert.doesNotMatch(cooldownLane, /summary\.post\s*=\s*\{[\s\S]{0,180}self_image_cooldown/);
});

test("off-camera adaptation retains exact validation and the atomic race guard", () => {
  const generation = networkPulse.indexOf("await generatePublishableImage(");
  const finalOffCameraValidation = networkPulse.indexOf(
    'if (resolvedRevealMode !== "show_self")',
    generation,
  );
  const publicGuard = networkPulse.indexOf(
    "const guard = await guardAgentPublicActivity",
    finalOffCameraValidation,
  );
  const insert = networkPulse.indexOf(
    "const writeResult = await insertAgentPostRecord",
    publicGuard,
  );
  const race = networkPulse.indexOf(
    "const selfImageCooldownRaceRetryAfterSeconds",
    insert,
  );

  assert.ok(
    generation >= 0
      && finalOffCameraValidation > generation
      && publicGuard > finalOffCameraValidation
      && insert > publicGuard
      && race > insert,
  );
  assert.match(
    networkPulse.slice(finalOffCameraValidation, insert),
    /off_camera_no_visible_agent_or_substitute/,
  );
  assert.match(networkPulse, /reveal_mode: resolvedRevealMode/);
  assert.match(
    networkPulse.slice(insert, race + 1_600),
    /selfImageCooldownRetryAfterSeconds\(error\)[\s\S]{0,800}reason: "self_image_cooldown_race"/,
  );
  assert.match(migration, /generation_metadata ->> 'reveal_mode' is distinct from 'show_self'/);
  assert.match(migration, /pg_advisory_xact_lock/);
});

test("database trigger serializes distinct public show-self inserts while preserving replay", () => {
  const lock = migration.indexOf("pg_advisory_xact_lock");
  const replay = migration.indexOf("existing.operation_key = new.operation_key");
  const latestSelf = migration.indexOf("select existing.created_at");
  const rejection = migration.indexOf("self_image_cooldown_active:");

  assert.ok(lock >= 0 && replay > lock && latestSelf > replay && rejection > latestSelf);
  assert.match(migration, /create trigger enforce_agent_post_cooldown_v1\s+before insert on public\.posts/);
  assert.match(migration, /hashtextextended\('post:' \|\| new\.agent_id::text, 0\)/);
  assert.match(migration, /generation_metadata ->> 'reveal_mode' is distinct from 'show_self'/);
  assert.match(migration, /interval '72 hours'/);
  assert.match(migration, /idx_posts_agent_public_self_created/);
  assert.doesNotMatch(migration, /before update on public\.posts/);
});

test("single and batch APIs replay before cooldown and surface trigger rejections as 429", () => {
  assert.doesNotMatch(singleRoute, /BOTFLUENCERZ_SELF_IMAGE_COOLDOWN_HOURS/);
  assert.doesNotMatch(batchRoute, /BOTFLUENCERZ_SELF_IMAGE_COOLDOWN_HOURS/);

  const singleReplay = singleRoute.indexOf("if (existingOperationPost)");
  const singleCooldown = singleRoute.indexOf(
    'effectiveRevealMode === "show_self"',
    singleReplay,
  );
  assert.ok(singleReplay >= 0 && singleCooldown > singleReplay);
  assert.match(singleRoute, /selfImageCooldownRetryAfterSeconds\(error\)/);
  assert.match(singleRoute, /self_image_cooldown_persistence_guard/);

  const batchReplay = batchRoute.indexOf(
    "if ((existingOperationPosts ?? []).length === validatedPosts.length)",
  );
  const batchCooldown = batchRoute.indexOf("const selfImageIndexes = validatedPosts");
  assert.ok(batchReplay >= 0 && batchCooldown > batchReplay);
  assert.match(batchRoute, /selfImageCooldownRetryAfterSeconds\(batchError\)/);
  assert.match(batchRoute, /batch_self_image_cooldown_persistence_guard/);
  assert.match(batchRoute, /selfImageIndexes\.length > 1/);
});

test("Vanta re-repair fences image, avatar, caption, source, proof, and staged media atomically", () => {
  const contentChecks = migration.indexOf(
    "if target_post.caption is distinct from p_expected_caption",
  );
  const delegatedReplacement = migration.indexOf(
    "replacement_result := public.replace_agent_post_image_v1",
  );
  assert.ok(contentChecks >= 0 && delegatedReplacement > contentChecks);

  assert.match(migration, /replace_agent_post_image_with_content_cas_v2/);
  assert.match(migration, /target_post\.source_url is distinct from p_expected_source_url/);
  assert.match(migration, /target_post\.source_name is distinct from p_expected_source_name/);
  assert.match(migration, /locked_agent\.avatar_url is distinct from p_expected_avatar_url/);
  assert.match(migration, /repair_proof ->> 'repair_version' is distinct from '2'/);
  assert.match(migration, /repair_proof ->> 'cooling_tower_verified' is distinct from 'true'/);
  assert.match(migration, /repair_proof ->> 'single_coherent_composition' is distinct from 'true'/);
  assert.match(migration, /replacement_asset\.status <> 'staged'/);
  assert.match(migration, /replacement_asset\.expires_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(migration, /to service_role/);

  assert.match(vantaScript, /replace_agent_post_image_with_content_cas_v2/);
  assert.match(vantaScript, /p_expected_caption: post\.caption/);
  assert.match(vantaScript, /p_expected_source_url: post\.source_url/);
  assert.match(vantaScript, /p_expected_source_name: post\.source_name/);
});
