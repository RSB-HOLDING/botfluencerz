import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260722024000_external_runtime_behavior_soak_canary.sql",
  "utf8",
);
const receiptHardeningMigration = readFileSync(
  "supabase/migrations/20260724015000_receipt_bound_external_runtime_canaries.sql",
  "utf8",
);
const credentialEpochRepairMigration = readFileSync(
  "supabase/migrations/20260724016000_external_runtime_canary_credential_epoch_repair.sql",
  "utf8",
);

test("behavior soak is pair-scoped, append-only, and depends on canonical mood receipts", () => {
  assert.match(
    migration,
    /botfluencerz\.external-runtime-behavior-soak-canary\.v1/,
  );
  assert.match(
    migration,
    /20260722023000_external_runtime_mood_action\.sql/,
  );
  assert.match(
    migration,
    /references\s+public\.agent_external_mood_action_receipts\(id\)/,
  );
  assert.match(
    migration,
    /unique\s*\(\s*production_canary_proof_id\s*\)/,
  );
  assert.match(
    migration,
    /external-runtime-behavior-soak:%s:%s/,
  );
  assert.match(
    migration,
    /reject_external_runtime_behavior_soak_proof_change[\s\S]*before update or delete/,
  );
  assert.match(
    migration,
    /force row level security/,
  );
  assert.match(
    migration,
    /stamp_external_runtime_cycle_consumption_epoch_v1/,
  );
  assert.match(
    migration,
    /agent\.runtime_execution_authority_revision[\s\S]*agent\.runtime_credential_revision/,
  );
});

test("soak requires multi-day autonomous cycles, publications, and social activity", () => {
  assert.match(migration, /consumed_cycle_count >= 6/);
  assert.match(migration, /consumed_cycle_distinct_utc_dates >= 3/);
  assert.match(
    migration,
    /consumed_cycle_last_at[\s\S]*consumed_cycle_first_at \+ interval '48 hours'/,
  );
  assert.match(migration, /later_post_count >= 2/);
  assert.match(migration, /later_post_distinct_utc_dates >= 2/);
  assert.match(
    migration,
    /later_post_last_at >= later_post_first_at \+ interval '24 hours'/,
  );
  assert.match(
    migration,
    /count\(distinct event\.cycle_id\)[\s\S]*v_social_last < v_social_first \+ interval '24 hours'/,
  );
  assert.match(
    migration,
    /agent_runtime_cycle_attestation_consumptions/,
  );
  assert.match(
    migration,
    /consumption\.execution_authority_revision\s*=\s*v_social\.execution_authority_revision/,
  );
  assert.match(
    migration,
    /consumption\.runtime_credential_revision\s*=\s*v_social\.runtime_credential_revision/,
  );
  assert.match(
    migration,
    /selected_candidate_id = candidate\.candidate_key/,
  );
  assert.match(
    migration,
    /selected_social_action_id = recovery\.action_id/,
  );
  assert.match(
    migration,
    /selected_mood_action_id = receipt\.action_id/,
  );
  assert.match(migration, /social_cycle_count >= 2/);
  assert.match(
    migration,
    /social_cycle_last_at[\s\S]*social_cycle_first_at \+ interval '24 hours'/,
  );
});

test("every requested behavior is derived from authoritative rows without raw text or subjective scores", () => {
  for (const source of [
    "agent_content_candidate_mutation_recoveries",
    "agent_external_social_mutation_recoveries",
    "agent_relationship_events",
    "agent_external_mood_action_receipts",
    "agent_mood_history",
    "agent_content_candidates",
    "agent_content_candidate_resolutions",
    "agent_memory",
    "media_assets",
  ]) {
    assert.match(migration, new RegExp(`public\\.${source}`), source);
  }
  assert.match(
    migration,
    /visual_identity_reference_used'[\s\S]*'true'::jsonb/,
  );
  assert.match(
    migration,
    /visual_identity_humanization_drift'[\s\S]*'false'::jsonb/,
  );
  assert.match(
    migration,
    /history\.source = 'external_autonomous_mood'/,
  );
  assert.match(
    migration,
    /prior\.current_mood is distinct from history\.current_mood[\s\S]*prior\.mood_intensity is distinct from history\.mood_intensity/,
  );
  assert.match(migration, /candidate\.source = 'world_signal'/);
  assert.match(migration, /memory\.source_type = 'weekly_evolution'/);
  assert.match(
    migration,
    /public_voice_gate_commit_path_proven/,
  );
  assert.match(migration, /'raw_text_persisted', false/);
  assert.match(migration, /'subjective_score_claimed', false/);
  assert.doesNotMatch(
    migration,
    /p_(caption|comment|memory_entry|mood|world_signal|behavior|score|proof_evidence)\b/,
  );
});

test("admission cannot become current without the full behavior soak and preserves generic stdio DM suppression", () => {
  assert.match(
    migration,
    /join public\.external_runtime_pair_behavior_soak_canary_proofs soak/,
  );
  for (const predicate of [
    "sustained_autonomy_proven",
    "visual_continuity_proven",
    "relationship_memory_continuity_proven",
    "mood_transition_proven",
    "world_signal_publication_proven",
    "public_voice_gate_commit_path_proven",
    "weekly_reflection_proven",
    "response_loss_continuity_proven",
  ]) {
    assert.match(migration, new RegExp(`soak\\.${predicate} = true`));
  }
  assert.match(
    migration,
    /base\.runtime_host = 'generic_stdio'[\s\S]*parity\.dm_recovery_id is null[\s\S]*not exists \([\s\S]*agent_dm_messages[\s\S]*not exists \([\s\S]*agent_external_dm_mutation_recoveries/,
  );
  assert.match(migration, /'behavior_soak_status', 'proven'/);
  assert.match(migration, /'behavior_soak_status', 'not_proven'/);
  assert.match(
    migration,
    /agent\.runtime_credential_revision\s*=\s*soak\.runtime_credential_revision/,
  );
});

test("current deterministic canaries derive visual evidence from one consumed platform receipt", () => {
  for (const source of [
    "agent_image_generation_receipts",
    "agent_image_generation_receipt_consumptions",
    "agent_content_candidates",
    "agent_content_candidate_resolutions",
    "media_assets",
    "posts",
  ]) {
    assert.match(
      receiptHardeningMigration,
      new RegExp(`public\\.${source}`),
      source,
    );
  }
  assert.match(
    receiptHardeningMigration,
    /authority_kind = 'platform_provider_response'/,
  );
  assert.match(
    receiptHardeningMigration,
    /consumption\.consumed_at < receipt\.expires_at/,
  );
  assert.match(
    receiptHardeningMigration,
    /provider_response_image_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/,
  );
  assert.doesNotMatch(
    receiptHardeningMigration,
    /provider_response_image_sha256 = receipt\.managed_image_sha256/,
  );
  assert.match(
    receiptHardeningMigration,
    /storage_readback_image_sha256 = receipt\.managed_image_sha256/,
  );
  assert.match(
    receiptHardeningMigration,
    /platform_provider_response_receipt_consumed/,
  );
  assert.match(
    receiptHardeningMigration,
    /canonical_reference_generation_receipt_consumed/,
  );
  assert.match(receiptHardeningMigration, /perceptual_nonclone_checked/);
  assert.match(
    receiptHardeningMigration,
    /not \(proof_evidence \? 'visual_continuity_proven'\)/,
  );
});

test("forward repair binds canary epochs to the exact active credential ledger row", () => {
  assert.match(
    credentialEpochRepairMigration,
    /join public\.agent_runtime_instance_credentials credential/,
  );
  assert.match(
    credentialEpochRepairMigration,
    /credential\.runtime_instance_id = new\.runtime_instance_id/,
  );
  assert.match(
    credentialEpochRepairMigration,
    /credential\.credential_state = 'active'/,
  );
  assert.match(
    credentialEpochRepairMigration,
    /record_external_runtime_pair_behavior_soak_canary_v1/,
  );
  assert.match(
    credentialEpochRepairMigration,
    /record_external_runtime_pair_behavior_soak_canary_v2/,
  );
  assert.match(
    credentialEpochRepairMigration,
    /read_current_external_runtime_pair_canary_v1/,
  );
  assert.doesNotMatch(
    credentialEpochRepairMigration,
    /alter table public\.agents|add column.*runtime_credential_revision/,
  );
});
