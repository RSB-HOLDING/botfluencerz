import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const MIGRATION_PATH =
  "supabase/migrations/20260722020000_agent_content_candidate_host_creative_retirement.sql";
const migration = readFileSync(MIGRATION_PATH, "utf8");
const recoveryMigration = readFileSync(
  "supabase/migrations/20260722017000_pre_first_avatar_path_recovery.sql",
  "utf8",
);

test("creative retirement is a platform-only exact terminal settlement with an immutable receipt", () => {
  assert.match(
    migration,
    /outcome = 'creative_retired'[\s\S]*source = 'first_identity'[\s\S]*durable_obligation = true[\s\S]*failure_count >= 3[\s\S]*retry_at is null/,
  );
  assert.match(
    migration,
    /if old\.outcome = 'creative_retired'[\s\S]*message = 'candidate_terminal'/,
  );
  assert.match(
    migration,
    /coalesce\(auth\.role\(\), ''\) <> 'service_role'[\s\S]*candidate_host_retirement_service_only/,
  );
  assert.match(
    migration,
    /p_expected_execution_authority is distinct from 'platform_managed'/,
  );
  assert.match(migration, /assert_agent_runtime_commit_fence_v1\(/);
  assert.match(migration, /network-pulse-writer:/);
  assert.match(
    migration,
    /coalesce\(v_agent\.post_count, 0\) <> 0[\s\S]*v_agent\.activated_at is not null[\s\S]*v_agent\.avatar_url is not null[\s\S]*candidate_host_retirement_first_identity_state_changed/,
  );
  assert.match(
    migration,
    /v_expected_source_reference := case[\s\S]*first-identity:e[\s\S]*btrim\(p_source_reference\)[\s\S]*v_expected_source_reference/,
  );
  assert.match(
    migration,
    /v_candidate\.source is distinct from 'first_identity'[\s\S]*v_candidate\.durable_obligation is distinct from true/,
  );
  assert.match(
    migration,
    /insert into public\.agent_content_candidate_resolutions[\s\S]*'creative_retired'/,
  );
  assert.match(
    migration,
    /set first_identity_candidate_epoch = v_next_epoch[\s\S]*first_identity_epoch[\s\S]*'successor', v_next_epoch/,
  );
  assert.doesNotMatch(migration, /insert into public\.posts/i);
  assert.match(
    migration,
    /revoke all on function public\.retire_agent_first_identity_candidate_from_host_v1[\s\S]*from public, anon, authenticated, service_role;[\s\S]*grant execute[\s\S]*to service_role;/,
  );
});

test("recovery, retirement, and both atomic post writers serialize before checking the first-identity epoch", () => {
  const recoveryBody = recoveryMigration.slice(
    recoveryMigration.indexOf(
      "create or replace function public.recover_agent_pre_first_avatar_gap_v1(",
    ),
    recoveryMigration.indexOf(
      "revoke all on function public.recover_agent_pre_first_avatar_gap_v1(",
    ),
  );
  const candidateV1Body = recoveryMigration.slice(
    recoveryMigration.indexOf(
      "create or replace function public.insert_agent_content_candidate_post_v1(",
    ),
    recoveryMigration.indexOf(
      "revoke all on function public.insert_agent_content_candidate_post_v1(",
    ),
  );
  const candidateV3Body = recoveryMigration.slice(
    recoveryMigration.indexOf(
      "create or replace function public.insert_agent_content_candidate_post_v3(",
    ),
    recoveryMigration.indexOf(
      "revoke all on function public.insert_agent_content_candidate_post_v3(",
    ),
  );

  const assertOrdered = (source: string, markers: string[]) => {
    let cursor = -1;
    for (const marker of markers) {
      const next = source.indexOf(marker, cursor + 1);
      assert.ok(
        next > cursor,
        `expected ${JSON.stringify(marker)} after byte ${cursor}`,
      );
      cursor = next;
    }
  };
  assertOrdered(recoveryBody, [
    "assert_agent_network_pulse_writer_fence_v1",
    "pg_advisory_xact_lock(",
    "'post:'",
    "from public.agents agent",
    "for update",
    "pre_first_avatar_path_recovery_identity_already_established",
    "set avatar_url = null",
    "first_identity_candidate_epoch =",
    "agent.first_identity_candidate_epoch + 1",
  ]);
  assertOrdered(migration, [
    "assert_agent_runtime_commit_fence_v1",
    "pg_advisory_xact_lock(",
    "'network-pulse-writer:'",
    "from public.agents",
    "for update",
    "v_expected_source_reference := case",
    "candidate_host_retirement_first_identity_state_changed",
    "set outcome = 'creative_retired'",
    "set first_identity_candidate_epoch = v_next_epoch",
  ]);
  assertOrdered(candidateV1Body, [
    "assert_agent_network_pulse_writer_fence_v1(",
    "p_agent_id,\n    true",
    "pg_advisory_xact_lock(",
    "'post:'",
    "from public.agents",
    "for update",
    "candidate_first_identity_epoch_mismatch",
    "insert_agent_first_identity_post_v1",
  ]);
  assertOrdered(candidateV3Body, [
    "assert_agent_network_pulse_writer_fence_v1(",
    "p_agent_id,\n    true",
    "pg_advisory_xact_lock(",
    "'post:'",
    "from public.agents",
    "for update",
    "candidate_first_identity_epoch_mismatch",
    "insert_agent_content_candidate_post_v3_unchecked",
  ]);
});

test("the exact retirement migration is pinned by the R16 plan and runtime closure", () => {
  const plan = JSON.parse(
    readFileSync("config/release-15-to-16-migration-plan.json", "utf8"),
  ) as {
    expected_migration_count_after_apply: number;
    migrations: Array<{ file: string; sha256: string }>;
  };
  const release = JSON.parse(
    readFileSync("config/runtime-release-contract.json", "utf8"),
  ) as { runtime_schema_assets?: string[] };
  const expectedSha = createHash("sha256")
    .update(readFileSync(MIGRATION_PATH))
    .digest("hex");

  assert.equal(plan.expected_migration_count_after_apply, 175);
  assert.deepEqual(plan.migrations.find(
    (entry) => entry.file === "20260722020000_agent_content_candidate_host_creative_retirement.sql",
  ), {
    file: "20260722020000_agent_content_candidate_host_creative_retirement.sql",
    sha256: expectedSha,
  });
  assert.ok(release.runtime_schema_assets?.includes(MIGRATION_PATH));
});
