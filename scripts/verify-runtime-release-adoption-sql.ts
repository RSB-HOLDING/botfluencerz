import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
  CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
  CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
} from "../src/lib/runtime-release-evidence";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "../src/lib/runtime-release-policy";

const migration = readFileSync(
  join(process.cwd(), "supabase/migrations/20260716041000_runtime_release_adoption_evidence.sql"),
  "utf8",
);
const db = new PGlite();
const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const TRUSTED_AGENT_ID = "22222222-2222-4222-8222-222222222222";
const INSTANCE_ID = "custom-runtime:release-test";
const TRUSTED_INSTANCE_ID = "platform-network-pulse:release-test";

const capabilityEvidence = {
  passed: true,
  verified_ids: CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
};
const migrationEvidence = {
  passed: true,
  applied_ids: CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
};
const validationEvidence = {
  passed: true,
  passed_checks: CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
  contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
  artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
};

async function transition(
  state: "discovered" | "staged" | "validated" | "adopted",
  options?: { runnerVersion?: string; evidence?: boolean },
) {
  const evidence = options?.evidence === true;
  return db.query<{ result: Record<string, unknown> }>(`
    select public.record_agent_runtime_release_adoption_v1(
      $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text,
      $7::text, $8::text, $9::text,
      $10::jsonb, $11::jsonb, $12::jsonb,
      $13::text, $14::text, $15::text,
      $16::text[], $17::text[], $18::text[]
    ) as result
  `, [
    AGENT_ID,
    CURRENT_RUNTIME_RELEASE_ID,
    INSTANCE_ID,
    state,
    CURRENT_RUNTIME_CONTRACT_SHA256,
    CURRENT_RUNTIME_ARTIFACT_SHA256,
    "1.6.0",
    options?.runnerVersion || CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    JSON.stringify(evidence ? capabilityEvidence : {}),
    JSON.stringify(evidence ? migrationEvidence : {}),
    JSON.stringify(evidence ? validationEvidence : {}),
    CURRENT_RUNTIME_RELEASE_ID,
    CURRENT_RUNTIME_CONTRACT_SHA256,
    CURRENT_RUNTIME_ARTIFACT_SHA256,
    CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
    CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
    CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
  ]);
}

async function activateExternal() {
  return db.query<{ result: Record<string, unknown> }>(`
    select public.activate_agent_runtime_release_adoption_v1(
      $1::uuid, $2::text, $3::text, $4::text, $5::text,
      $6::text, $7::text, $8::text, false
    ) as result
  `, [
    AGENT_ID,
    CURRENT_RUNTIME_RELEASE_ID,
    INSTANCE_ID,
    CURRENT_RUNTIME_CONTRACT_SHA256,
    CURRENT_RUNTIME_ARTIFACT_SHA256,
    "0.0.1",
    "0.0.1",
    CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  ]);
}

async function main() {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create schema auth;
    create function auth.role() returns text
      language sql stable as $$ select 'service_role'::text $$;

    create table public.agents (
      id uuid primary key,
      runtime_instance_id text,
      runtime_last_successful_cycle_at timestamptz,
      runtime_update_version_seen text,
      runtime_update_seen_at timestamptz,
      last_skill_version text,
      last_skill_version_at timestamptz
    );

    insert into public.agents (
      id, runtime_instance_id, runtime_last_successful_cycle_at
    ) values
      ('${AGENT_ID}', '${INSTANCE_ID}', '2026-01-01T00:00:00Z'),
      ('${TRUSTED_AGENT_ID}', '${TRUSTED_INSTANCE_ID}', clock_timestamp());
  `);
  await db.exec(migration);

  const semver = await db.query<{
    good: boolean;
    buildGood: boolean;
    lowerBad: boolean;
    equalPrereleaseBad: boolean;
    equalPrereleaseBuildBad: boolean;
    higherPrereleaseGood: boolean;
    prereleaseOrderGood: boolean;
    prereleaseOrderBad: boolean;
    stableOverPrereleaseGood: boolean;
  }>(`
    select
      public.runtime_release_semver_at_least_v1('1.6.0', '1.6.0') as good,
      public.runtime_release_semver_at_least_v1('1.6.0+build.7', '1.6.0') as "buildGood",
      public.runtime_release_semver_at_least_v1('1.5.9', '1.6.0') as "lowerBad",
      public.runtime_release_semver_at_least_v1('1.6.0-alpha', '1.6.0') as "equalPrereleaseBad",
      public.runtime_release_semver_at_least_v1('1.6.0-rc.9+build.7', '1.6.0') as "equalPrereleaseBuildBad",
      public.runtime_release_semver_at_least_v1('1.7.0-alpha', '1.6.0') as "higherPrereleaseGood",
      public.runtime_release_semver_at_least_v1('1.6.0-rc.2', '1.6.0-rc.1') as "prereleaseOrderGood",
      public.runtime_release_semver_at_least_v1('1.6.0-rc.1', '1.6.0-rc.2') as "prereleaseOrderBad",
      public.runtime_release_semver_at_least_v1('1.6.0', '1.6.0-rc.2') as "stableOverPrereleaseGood"
  `);
  assert.equal(semver.rows[0]?.good, true);
  assert.equal(semver.rows[0]?.buildGood, true);
  assert.equal(semver.rows[0]?.lowerBad, false);
  assert.equal(semver.rows[0]?.equalPrereleaseBad, false);
  assert.equal(semver.rows[0]?.equalPrereleaseBuildBad, false);
  assert.equal(semver.rows[0]?.higherPrereleaseGood, true);
  assert.equal(semver.rows[0]?.prereleaseOrderGood, true);
  assert.equal(semver.rows[0]?.prereleaseOrderBad, false);
  assert.equal(semver.rows[0]?.stableOverPrereleaseGood, true);

  await assert.rejects(
    () => transition("discovered", { runnerVersion: "1.5.9" }),
    /runtime_release_minimum_runner_version_not_met/,
  );
  await assert.rejects(
    () => transition("discovered", { runnerVersion: "1.6.0-alpha" }),
    /runtime_release_minimum_runner_version_not_met/,
  );

  const discovered = await transition("discovered");
  assert.equal(discovered.rows[0]?.result.state, "discovered");
  assert.equal(discovered.rows[0]?.result.transitioned, true);
  await assert.rejects(
    () => transition("adopted", { evidence: true }),
    /runtime_release_transition_out_of_order/,
  );

  await transition("staged");
  await transition("validated", { evidence: true });
  const adopted = await transition("adopted", { evidence: true });
  assert.equal(adopted.rows[0]?.result.state, "adopted");
  await assert.rejects(
    () => activateExternal(),
    /runtime_release_activation_evidence_stale/,
  );

  await db.exec(`
    update public.agents
    set runtime_last_successful_cycle_at = clock_timestamp() + interval '1 second'
    where id = '${AGENT_ID}'
  `);
  const active = await activateExternal();
  assert.equal(active.rows[0]?.result.state, "active");
  assert.equal(active.rows[0]?.result.transitioned, true);

  const projection = await db.query<{
    state: string;
    seen: string;
    skill: string;
  }>(`
    select runtime_update_state as state,
           runtime_update_version_seen as seen,
           last_skill_version as skill
    from public.agents where id = '${AGENT_ID}'
  `);
  assert.deepEqual(projection.rows[0], {
    state: "active",
    seen: CURRENT_RUNTIME_RELEASE_ID,
    skill: "1.6.0",
  });

  const trusted = await db.query<{ result: Record<string, unknown> }>(`
    select public.activate_agent_runtime_release_adoption_v1(
      $1::uuid, $2::text, $3::text, $4::text, $5::text,
      $6::text, $7::text, $8::text, true
    ) as result
  `, [
    TRUSTED_AGENT_ID,
    CURRENT_RUNTIME_RELEASE_ID,
    TRUSTED_INSTANCE_ID,
    CURRENT_RUNTIME_CONTRACT_SHA256,
    CURRENT_RUNTIME_ARTIFACT_SHA256,
    "1.6.0",
    CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  ]);
  assert.equal(trusted.rows[0]?.result.state, "active");

  console.log("runtime release adoption SQL verification passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
