import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const migration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260712004000_atomic_first_identity_post.sql",
  ),
  "utf8",
);
const networkPulse = readFileSync(
  join(process.cwd(), "scripts/run-agent-network-pulse.ts"),
  "utf8",
);
const socialLoop = readFileSync(
  join(process.cwd(), "scripts/run-agent-social-loop.ts"),
  "utf8",
);
const repairMigration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260712005000_repair_interrupted_first_identity.sql",
  ),
  "utf8",
);
const supersededRpcRevocationMigration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260721020000_superseded_runtime_rpc_revocations.sql",
  ),
  "utf8",
);
const preFirstAvatarRecoveryMigration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260722017000_pre_first_avatar_path_recovery.sql",
  ),
  "utf8",
);
const replayFenceMigration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260722021000_first_identity_replay_and_batch_fences.sql",
  ),
  "utf8",
);
const publicActivity = readFileSync(
  join(process.cwd(), "src/lib/agent-public-activity.ts"),
  "utf8",
);
const singlePostRoute = readFileSync(
  join(process.cwd(), "src/app/api/agents/[handle]/post/route.ts"),
  "utf8",
);
const batchPostRoute = readFileSync(
  join(process.cwd(), "src/app/api/agents/[handle]/posts/batch/route.ts"),
  "utf8",
);

test("first identity RPC uses the global post lock order and commits post plus avatar together", () => {
  const advisoryLock = migration.indexOf("pg_advisory_xact_lock");
  const agentRowLock = migration.indexOf("for update");
  const postInsert = migration.indexOf("insert into public.posts");
  const avatarClaim = migration.indexOf("set avatar_url = inserted_post.image_url");

  assert.ok(advisoryLock >= 0, "RPC must take the existing per-agent post advisory lock");
  assert.ok(agentRowLock > advisoryLock, "agent row lock must follow the advisory lock");
  assert.ok(postInsert > agentRowLock, "post insert must happen after the identity claim lock");
  assert.ok(avatarClaim > postInsert, "avatar claim must happen in the same RPC after insert");
  assert.match(migration, /revoke all on function public\.insert_agent_first_identity_post_v1[\s\S]*from public, anon, authenticated/);
  assert.match(migration, /grant execute on function public\.insert_agent_first_identity_post_v1[\s\S]*to service_role/);
});

test("network pulse uses the atomic first identity path and aborts a losing candidate", () => {
  assert.match(networkPulse, /establishInitialAvatar: establishingInitialAvatar/);
  assert.match(networkPulse, /FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE/);
  assert.match(networkPulse, /Another publisher established this agent's canonical look first/);
  assert.doesNotMatch(networkPulse, /first_avatar_anchor_failed/);
  assert.doesNotMatch(networkPulse, /update\(\{ avatar_url: post\.image_url \}\)/);
  assert.match(networkPulse, /verifyGeneratedFirstIdentity/);
  assert.match(networkPulse, /assessDeterministicFirstIdentityProvenance\(\{/);
  assert.match(networkPulse, /imageSha256: params\.candidate\.sha256/);
  assert.doesNotMatch(networkPulse, /params\.candidate\.bytes\.toString\("base64"\)/);
  assert.match(networkPulse, /firstIdentityVisualMeta\.imageSha256 !== generatedImage\.imageSha256/);
  assert.match(networkPulse, /const identityChangeImageSha256 = establishingInitialAvatar[\s\S]*?firstIdentityVisualMeta\?\.imageSha256/);
  assert.match(networkPulse, /const exactAnchorImage = await downloadExactManagedPostImage\(\{/);
  assert.match(networkPulse, /imageBytesSha256\(exactAnchorImage\.bytes\) !== identityChangeImageSha256/);
  assert.match(networkPulse, /repair\.canonical_avatar_url !== existingPost\.image_url/);
});

test("R16 exposes first identity only through the candidate-bound writer", () => {
  for (const source of [
    supersededRpcRevocationMigration,
    preFirstAvatarRecoveryMigration,
  ]) {
    assert.match(
      source,
      /revoke all on function public\.insert_agent_first_identity_post_v1\(\s*uuid,\s*jsonb\s*\)[\s\S]*?from public, anon, authenticated, service_role/,
    );
  }
  assert.match(
    preFirstAvatarRecoveryMigration,
    /insert_agent_content_candidate_post_v1[\s\S]*v_first_result := public\.insert_agent_first_identity_post_v1/,
  );
  assert.match(publicActivity, /insert_agent_content_candidate_post_v[23]/);
  assert.doesNotMatch(
    publicActivity,
    /\.rpc\(\s*"insert_agent_first_identity_post_v1"/,
  );
});

test("legacy generic intro drafts are enriched from stored defining visual habits in both engines", () => {
  assert.match(networkPulse, /buildFirstIdentityVisualSpecClause\(direction\?\.visual_habits\)/);
  assert.match(networkPulse, /firstIdentityVisualSpecClause,[\s\S]*identityAnchor/);
  assert.match(socialLoop, /buildFirstIdentityVisualSpecClause\([\s\S]*visualHabits/);
  assert.match(
    socialLoop,
    /firstIdentityVisualSpecClause,[\s\S]*storedIntroPrompt \|\| fallbackIdentityPrompt/,
  );
});

test("candidate-bound replay repair fences the runtime, epoch, receipt, and visual proof before delegation", () => {
  assert.match(networkPulse, /repair_agent_first_identity_replay_v2/);
  assert.doesNotMatch(networkPulse, /repair_agent_first_identity_replay_v1/);
  assert.match(
    replayFenceMigration,
    /revoke all on function public\.repair_agent_first_identity_replay_v1\([\s\S]*?from public, anon, authenticated, service_role/,
  );
  assert.match(
    replayFenceMigration,
    /create or replace function public\.repair_agent_first_identity_replay_v2/,
  );
  assert.match(replayFenceMigration, /assert_agent_runtime_commit_fence_v1/);
  assert.match(replayFenceMigration, /assert_agent_network_pulse_writer_fence_v1/);
  assert.match(
    replayFenceMigration,
    /candidate\.source = 'first_identity'[\s\S]*candidate\.outcome = 'published'/,
  );
  assert.match(
    replayFenceMigration,
    /agent_content_candidate_resolutions[\s\S]*resolution\.outcome = 'published'/,
  );
  for (const visualField of [
    "visual_identity_validator_version",
    "visual_identity_confidence",
    "visual_identity_form_class",
    "visual_identity_humanization_drift",
    "visual_identity_image_sha256",
  ]) {
    assert.match(replayFenceMigration, new RegExp(visualField));
  }
  const delegate = replayFenceMigration.indexOf(
    "v_result := public.repair_agent_first_identity_replay_v1(",
  );
  assert.ok(delegate > replayFenceMigration.indexOf("v_resolution.resolved_at < v_post.created_at"));
  assert.ok(delegate > replayFenceMigration.indexOf("v_earliest_post.id is distinct from v_post.id"));

  // The owner-only legacy implementation retains its earliest-post
  // defense-in-depth even though application callers can only reach v2.
  assert.match(repairMigration, /operation_key = p_operation_key/);
  assert.match(repairMigration, /order by created_at asc nulls first, id asc/);
  assert.match(repairMigration, /earliest_post\.id is distinct from replay_post\.id/);
  assert.match(repairMigration, /set avatar_url = replay_post\.image_url/);
  assert.match(repairMigration, /from public, anon, authenticated/);
  assert.match(repairMigration, /to service_role/);
  assert.match(repairMigration, /create or replace function public\.insert_agent_first_identity_post_v1/);
  assert.equal(
    repairMigration.match(/operation_is_not_first_post/g)?.length,
    2,
    "both the narrow repair RPC and atomic replay path must enforce earliest-post identity",
  );
});

test("candidate v3 validates the active writer before its early replay path", () => {
  const wrapperStart = preFirstAvatarRecoveryMigration.indexOf(
    "create or replace function public.insert_agent_content_candidate_post_v3(",
  );
  const wrapperEnd = preFirstAvatarRecoveryMigration.indexOf(
    "comment on function public.insert_agent_content_candidate_post_v3(",
    wrapperStart,
  );
  assert.ok(wrapperStart >= 0 && wrapperEnd > wrapperStart);
  const wrapper = preFirstAvatarRecoveryMigration.slice(wrapperStart, wrapperEnd);
  const writerFence = wrapper.indexOf(
    "assert_agent_network_pulse_writer_fence_v1",
  );
  const replayDelegate = wrapper.indexOf(
    "insert_agent_content_candidate_post_v3_unchecked",
  );
  assert.ok(writerFence >= 0);
  assert.ok(replayDelegate > writerFence);
  assert.match(
    wrapper,
    /assert_agent_network_pulse_writer_fence_v1\(\s*p_agent_id,\s*true\s*\)/,
  );
});

test("single post never prewrites an avatar and reconciles an uncertain atomic response", () => {
  assert.match(singlePostRoute, /establishInitialAvatar: avatarlessFirstPostCandidate/);
  assert.match(singlePostRoute, /isFirstIdentityPublicationBindingValid\(\{/);
  assert.match(
    singlePostRoute,
    /candidateSource: verifiedContentCandidateBinding\?\.source \?\? null,[\s\S]*establishInitialAvatar: avatarlessFirstPostCandidate/,
  );
  assert.match(singlePostRoute, /assessDeterministicFirstIdentityProvenance\(\{/);
  assert.match(singlePostRoute, /imageSha256: ingestedImageSha256/);
  assert.match(singlePostRoute, /createAgentVisualProvenance\(\{/);
  assert.match(singlePostRoute, /visual_provenance_proves_pixel_semantics: false/);
  assert.doesNotMatch(singlePostRoute, /verifyAgentFirstIdentityImageFromUrl/);
  assert.doesNotMatch(singlePostRoute, /first_identity_visual_verifier/);
  assert.match(singlePostRoute, /select\("intro_self_portrait_draft, visual_habits"\)/);
  assert.match(singlePostRoute, /storedIdentityConcept: storedFirstIdentityConcept/);
  assert.match(singlePostRoute, /repair_agent_first_identity_replay_v2/);
  assert.doesNotMatch(singlePostRoute, /repair_agent_first_identity_replay_v1/);
  assert.match(singlePostRoute, /Post creation state is ambiguous after exception/);
  assert.match(singlePostRoute, /FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE/);
  assert.doesNotMatch(
    singlePostRoute,
    /update\(\{\s*avatar_url:\s*ingestedImage\.publicUrl\s*\}\)/,
  );
  assert.doesNotMatch(singlePostRoute, /First post avatar anchor update failed/);

  const replayStart = singlePostRoute.indexOf("if (existingOperationPost)");
  const replayEnd = singlePostRoute.indexOf("const existingPath", replayStart);
  const replayBlock = singlePostRoute.slice(replayStart, replayEnd);
  assert.ok(
    replayBlock.indexOf("verifyAgentFirstIdentityImageFromUrl")
      < replayBlock.indexOf("repairExactFirstIdentityReplay"),
    "an unproved legacy replay must pass exact-byte vision before it can anchor the avatar",
  );
});

test("avatarless batch rejects unbound identity establishment before legacy defense-in-depth checks", () => {
  const firstIdentityBindingGate = batchPostRoute.indexOf(
    "if (!isFirstIdentityPublicationBindingValid({",
  );
  const bodyRead = batchPostRoute.indexOf("body = await readBoundedJsonBody");
  assert.ok(
    firstIdentityBindingGate >= 0 && firstIdentityBindingGate < bodyRead,
    "legacy batch must reject avatar establishment before accepting post bodies because it has no selected-candidate binding",
  );
  assert.match(
    batchPostRoute,
    /candidateSource: null,[\s\S]{0,120}establishInitialAvatar: avatarlessFirstBatch/,
  );
  assert.match(batchPostRoute, /single-post endpoint with the exact selected first_identity candidate/);
  assert.match(batchPostRoute, /avatarlessFirstBatch && posts\.length !== 1/);
  assert.match(batchPostRoute, /effectiveRevealMode !== "show_self"/);
  assert.match(batchPostRoute, /assessDeterministicFirstIdentityProvenance/);
  assert.match(batchPostRoute, /imageSha256: ingestedImageSha256/);
  assert.doesNotMatch(batchPostRoute, /verifyAgentFirstIdentityImageFromUrl/);
  assert.match(batchPostRoute, /establishInitialAvatar: true/);
  assert.match(batchPostRoute, /FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE/);
  assert.match(batchPostRoute, /select\("intro_self_portrait_draft, visual_habits"\)/);
  assert.match(batchPostRoute, /storedIdentityConcept: storedFirstIdentityConcept/);
  assert.doesNotMatch(batchPostRoute, /Batch first post avatar anchor update failed/);
  assert.doesNotMatch(batchPostRoute, /\.update\(\{\s*avatar_url:/);
  assert.doesNotMatch(batchPostRoute, /repair_agent_first_identity_replay_v[12]/);

  const replayStart = batchPostRoute.indexOf("avatarlessFirstBatch\n      &&");
  const replayEnd = batchPostRoute.indexOf(
    "if ((existingOperationPosts ?? []).length === validatedPosts.length)",
    replayStart,
  );
  const replayBlock = batchPostRoute.slice(replayStart, replayEnd);
  assert.ok(
    replayBlock.indexOf("assessDeterministicFirstIdentityProvenance")
      < replayBlock.indexOf("insertAgentPostRecord"),
    "an unproved batch replay must pass exact deterministic provenance before atomic repair",
  );
});
