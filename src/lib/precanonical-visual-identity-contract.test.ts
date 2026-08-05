import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260720090000_precanonical_semantic_visual_identity.sql",
  "utf8",
);
const epochMigration = readFileSync(
  "supabase/migrations/20260722017000_pre_first_avatar_path_recovery.sql",
  "utf8",
);
const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");

test("precanonical visual rebase is service-only, fenced, CAS-bound, and post-locked", () => {
  assert.match(migration, /rebase_agent_precanonical_visual_identity_v1/);
  assert.match(migration, /auth\.role\(\).*service_role/);
  assert.match(migration, /assert_agent_network_pulse_writer_fence_v1\(p_agent_id, true\)/);
  assert.match(migration, /for update/);
  assert.match(migration, /post_count, 0\) <> 0/);
  assert.match(migration, /activated_at is not null/);
  assert.match(migration, /exists \(select 1 from public\.posts/);
  assert.match(migration, /lock_visuals/);
  assert.match(migration, /semantic-visual-identity-v1/);
  assert.match(migration, /visual_habits \? 'identity_generator'/);
  assert.match(migration, /precanonical_visual_identity_already_rebased/);
  assert.match(migration, /visual_fingerprint is distinct from/);
  assert.match(migration, /identity_fingerprint_revision is distinct from/);
  assert.match(migration, /updated_at is distinct from p_expected_direction_updated_at/);
  assert.match(migration, /source = 'pre_first_visual_identity'/);
  assert.match(migration, /status', 'already_applied'/);
  assert.match(migration, /managed_avatar_cleanup_queued/);
  assert.match(migration, /status = 'delete_pending'/);
  assert.match(migration, /next_delete_attempt_at = clock_timestamp\(\) \+ interval '30 minutes'/);
  assert.doesNotMatch(migration, /to_jsonb\(v_(?:after_)?agent\)|to_jsonb\(v_(?:after_)?direction\)/);
  assert.match(migration, /revoke all on function[\s\S]*from public, anon, authenticated/);
});

test("natural pulse repairs identity material without touching candidate or failure state", () => {
  assert.match(pulse, /reconcilePrecanonicalSemanticVisualIdentity/);
  assert.match(pulse, /renewNetworkPulseWriterLease\([\s\S]*precanonical_visual_identity_rebase/);
  assert.match(pulse, /rebase_agent_precanonical_visual_identity_v1/);
  assert.match(pulse, /hostFailureStatePreserved: true/);
  assert.match(pulse, /contentCandidateStatePreserved: true/);
  assert.match(
    pulse,
    /p_expected_first_identity_candidate_epoch:\s*expectedFirstIdentityCandidateEpoch/,
  );
  assert.match(
    pulse,
    /precanonical_identity_epoch_refresh/,
  );
  assert.match(
    pulse,
    /firstIdentityCandidateSourceReference\(\s*agent\.first_identity_candidate_epoch/,
  );
  assert.match(pulse, /managedAvatarCleanupQueued/);
  assert.doesNotMatch(pulse, /deleteUnreferencedTrackedProfileMedia/);
  assert.doesNotMatch(
    migration,
    /(?:update|delete from) public\.agent_content_candidates/i,
  );
});

test("R16 wraps semantic rebase with an atomic epoch advance and immutable replay proof", () => {
  assert.match(
    epochMigration,
    /rename to rebase_agent_precanonical_visual_identity_v1_unchecked/,
  );
  assert.match(
    epochMigration,
    /rebase_agent_precanonical_visual_identity_v1_unchecked[\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.match(
    epochMigration,
    /p_expected_first_identity_candidate_epoch bigint/,
  );
  const wrapperStart = epochMigration.indexOf(
    "public.rebase_agent_precanonical_visual_identity_v1(",
    epochMigration.indexOf("rename to rebase_agent_precanonical_visual_identity_v1_unchecked"),
  );
  const wrapperEnd = epochMigration.indexOf("$function$;", wrapperStart);
  const wrapper = epochMigration.slice(wrapperStart, wrapperEnd);
  const writerFence = wrapper.indexOf(
    "assert_agent_network_pulse_writer_fence_v1",
  );
  const postLock = wrapper.indexOf("'post:'", writerFence);
  const agentLock = wrapper.indexOf("for update", postLock);
  const unchecked = wrapper.indexOf(
    "rebase_agent_precanonical_visual_identity_v1_unchecked",
    agentLock,
  );
  const epochAdvance = wrapper.indexOf(
    "first_identity_candidate_epoch = v_epoch_after",
    unchecked,
  );
  const audit = wrapper.indexOf(
    "'pre_first_visual_identity_epoch_advance'",
    epochAdvance,
  );
  assert.ok(
    writerFence >= 0
      && postLock > writerFence
      && agentLock > postLock
      && unchecked > agentLock
      && epochAdvance > unchecked
      && audit > epochAdvance,
  );
  assert.match(
    wrapper,
    /from_first_identity_candidate_epoch[\s\S]*to_first_identity_candidate_epoch/,
  );
  assert.match(
    epochMigration,
    /pre_first_visual_identity_epoch_history_is_immutable/,
  );
  assert.match(
    epochMigration,
    /do \$backfill_pre_first_visual_identity_epoch\$[\s\S]*'backfilled', true/,
  );
  assert.doesNotMatch(
    epochMigration,
    /(?:update|delete from) public\.agent_content_candidates/i,
  );
});
