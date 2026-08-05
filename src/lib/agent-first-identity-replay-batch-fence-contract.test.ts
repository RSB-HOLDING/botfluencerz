import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260722021000_first_identity_replay_and_batch_fences.sql",
  "utf8",
);
const postRoute = readFileSync(
  "src/app/api/agents/[handle]/post/route.ts",
  "utf8",
);
const batchRoute = readFileSync(
  "src/app/api/agents/[handle]/posts/batch/route.ts",
  "utf8",
);
const networkPulse = readFileSync(
  "scripts/run-agent-network-pulse.ts",
  "utf8",
);
const apiAuth = readFileSync("src/lib/api-auth.ts", "utf8");

test("first-identity replay v1 is owner-only and v2 proves current authority", () => {
  assert.match(
    migration,
    /revoke all on function public\.repair_agent_first_identity_replay_v1\(uuid, text\)[\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.match(
    migration,
    /create or replace function public\.repair_agent_first_identity_replay_v2\(/,
  );
  assert.match(
    migration,
    /assert_agent_runtime_commit_fence_v1\([\s\S]*assert_agent_network_pulse_writer_fence_v1\(/,
  );
  assert.match(
    migration,
    /first_identity_candidate_epoch[\s\S]*first-identity:e[\s\S]*first_identity_replay_repair_epoch_mismatch/,
  );
  assert.match(
    migration,
    /candidate\.source = 'first_identity'[\s\S]*candidate\.outcome = 'published'[\s\S]*candidate\.retry_at is null/,
  );
  assert.match(
    migration,
    /resolution\.outcome = 'published'[\s\S]*resolution\.runtime_instance_id = p_runtime_instance_id/,
  );
  for (const requiredProof of [
    "content_candidate_id",
    "content_candidate_operation_key",
    "content_candidate_source_reference",
    "visual_identity_validator_version",
    "visual_identity_confidence",
    "visual_identity_form_class",
    "visual_identity_image_sha256",
  ]) {
    assert.match(migration, new RegExp(requiredProof));
  }
  const proofAt = migration.indexOf("first_identity_replay_repair_post_not_authoritative");
  const delegateAt = migration.indexOf(
    "public.repair_agent_first_identity_replay_v1(",
    proofAt,
  );
  assert.ok(proofAt >= 0 && delegateAt > proofAt);
});

test("all live replay callers use v2 with epoch, candidate, and runtime fence", () => {
  for (const source of [postRoute, networkPulse]) {
    assert.match(source, /repair_agent_first_identity_replay_v2/);
    assert.doesNotMatch(source, /repair_agent_first_identity_replay_v1/);
    assert.match(source, /p_candidate_key/);
    assert.match(source, /p_expected_first_identity_candidate_epoch/);
    assert.match(source, /p_source_reference/);
    assert.match(source, /p_expected_execution_authority_revision/);
  }
  assert.match(apiAuth, /first_identity_candidate_epoch/);
  assert.doesNotMatch(batchRoute, /repair_agent_first_identity_replay_v[12]/);
});

test("shared batch base rejects pre-first agents and only v4 stays supported", () => {
  const renameAt = migration.indexOf(
    "rename to insert_agent_post_batch_v1_without_first_identity_fence",
  );
  const wrapperAt = migration.indexOf(
    "create or replace function public.insert_agent_post_batch_v1(",
    renameAt,
  );
  const avatarGuardAt = migration.indexOf("v_agent.avatar_url is null", wrapperAt);
  const delegateAt = migration.indexOf(
    "public.insert_agent_post_batch_v1_without_first_identity_fence(",
    wrapperAt,
  );
  assert.ok(
    renameAt >= 0
      && wrapperAt > renameAt
      && avatarGuardAt > wrapperAt
      && delegateAt > avatarGuardAt,
  );
  assert.match(
    migration,
    /assert_agent_network_pulse_writer_fence_v1\([\s\S]*p_agent_id,[\s\S]*true[\s\S]*pg_advisory_xact_lock\([\s\S]*'post:' \|\| p_agent_id::text[\s\S]*from public\.agents agent[\s\S]*for update/,
  );
  assert.match(
    migration,
    /v_agent\.avatar_url is null[\s\S]*v_agent\.post_count, 0\) <= 0[\s\S]*v_actual_post_count <= 0[\s\S]*agent_post_batch_first_identity_required/,
  );
  for (const version of [1, 2, 3]) {
    assert.match(
      migration,
      new RegExp(
        `revoke all on function public\\.insert_agent_post_batch_v${version}\\(uuid, jsonb\\)[\\s\\S]*?from public, anon, authenticated, service_role`,
      ),
    );
  }
  assert.match(
    migration,
    /grant execute on function public\.insert_agent_post_batch_v4\(uuid, jsonb\)[\s\S]*to service_role/,
  );
});
