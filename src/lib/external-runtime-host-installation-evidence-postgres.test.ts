import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260722015000_external_runtime_host_installation_evidence.sql",
  "utf8",
);

test("external validated/adopted transitions require exact fresh host installation evidence", () => {
  assert.match(
    migration,
    /create or replace function public\.record_agent_runtime_release_adoption_v3/,
  );
  assert.match(migration, /p_expected_execution_authority = 'external'/);
  assert.match(migration, /p_state in \('validated', 'adopted'\)/);
  assert.match(
    migration,
    /botfluencerz\.host-installation-evidence\.v1/,
  );
  assert.match(migration, /scheduler_descriptor_sha256/);
  assert.match(migration, /host_conformance_sha256/);
  assert.match(migration, /runtime_host_installation_evidence_incomplete/);
  assert.match(migration, /runtime_external_public_update_client_evidence_required/);
  assert.match(migration, /interval '120 minutes'/);
  assert.match(migration, /interval '5 minutes'/);
  assert.match(migration, /runtime_host_installation_evidence_stale_or_future/);
});

test("platform-managed adoption remains on the maintained synchronizer branch", () => {
  const external = migration.indexOf(
    "p_expected_execution_authority = 'external'",
  );
  const platformManaged = migration.indexOf(
    "p_expected_execution_authority = 'platform_managed'",
  );
  const delegatedV2 = migration.indexOf(
    "public.record_agent_runtime_release_adoption_v2(",
  );
  assert.ok(external >= 0);
  assert.ok(platformManaged > external);
  assert.ok(delegatedV2 > platformManaged);
  assert.doesNotMatch(
    migration.slice(platformManaged, delegatedV2),
    /host_installation/,
  );
  assert.match(
    migration,
    /grant execute on function public\.record_agent_runtime_release_adoption_v3[\s\S]*?to service_role/,
  );
});

test("PostgreSQL accepts only fresh exact external host evidence and preserves platform-managed sync", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.role() returns text
      language sql stable
      as $$ select 'service_role'::text $$;
      create function public.assert_agent_runtime_selection_attestation_v1(
        p_agent_id uuid,
        p_runtime_kind text,
        p_runtime_host text
      ) returns jsonb
      language sql
      as $$
        select jsonb_build_object(
          'runtime_kind', p_runtime_kind,
          'runtime_host', p_runtime_host
        )
      $$;
      create function public.record_agent_runtime_release_adoption_v2(
        p_agent_id uuid,
        p_release_id text,
        p_runtime_instance_id text,
        p_state text,
        p_contract_hash text,
        p_artifact_digest text,
        p_reported_skill_version text,
        p_reported_runner_version text,
        p_minimum_runner_version text,
        p_capability_evidence jsonb,
        p_migration_evidence jsonb,
        p_validation_evidence jsonb,
        p_expected_release_id text,
        p_expected_contract_hash text,
        p_expected_artifact_digest text,
        p_required_capability_ids text[],
        p_required_migration_ids text[],
        p_required_validation_checks text[],
        p_expected_execution_authority text,
        p_expected_execution_authority_revision bigint,
        p_runtime_credential_revision bigint,
        p_runtime_credential_token_hash text
      ) returns jsonb
      language sql
      as $$ select jsonb_build_object('ok', true, 'state', p_state) $$;
    `);
    await db.exec(migration);

    const call = (input: {
      authority: "external" | "platform_managed";
      validationEvidence: Record<string, unknown>;
      runtimeKind?: string | null;
      runtimeHost?: string | null;
    }) => db.query<{ result: Record<string, unknown> }>(
      `select public.record_agent_runtime_release_adoption_v3(
        $1::uuid, $2::text, $3::text, 'validated'::text,
        $4::text, $5::text, '1.13.0'::text, '1.13.0'::text,
        '1.13.0'::text, '{}'::jsonb, '{}'::jsonb, $6::jsonb,
        $2::text, $4::text, $5::text, array[]::text[], array[]::text[],
        array[]::text[], $7::text, 1::bigint, 1::bigint, $8::text,
        $9::text, $10::text
      ) as result`,
      [
        "30000000-0000-4000-8000-000000000001",
        "2026-07-22-turnkey-external-runtimes",
        "openclaw:external:prod01",
        "a".repeat(64),
        "b".repeat(64),
        JSON.stringify(input.validationEvidence),
        input.authority,
        "c".repeat(64),
        input.runtimeKind ?? null,
        input.runtimeHost ?? null,
      ],
    );

    await assert.rejects(
      call({
        authority: "external",
        validationEvidence: { update_client: {} },
        runtimeKind: "openclaw",
        runtimeHost: "packaged_openclaw",
      }),
      /runtime_host_installation_evidence_incomplete/,
    );

    const hostInstallation = {
      schema_version: "botfluencerz.host-installation-evidence.v1",
      release_id: "2026-07-22-turnkey-external-runtimes",
      runtime_instance_id: "openclaw:external:prod01",
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      scheduler_descriptor_sha256: "d".repeat(64),
      host_conformance_sha256: "e".repeat(64),
      verified_at: new Date().toISOString(),
    };
    const external = await call({
      authority: "external",
      validationEvidence: {
        update_client: {},
        host_installation: hostInstallation,
      },
      runtimeKind: "openclaw",
      runtimeHost: "packaged_openclaw",
    });
    assert.deepEqual(external.rows[0]?.result, {
      ok: true,
      state: "validated",
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
    });

    await assert.rejects(
      call({
        authority: "external",
        validationEvidence: {
          update_client: {},
          host_installation: {
            ...hostInstallation,
            caller_claimed_ready: true,
          },
        },
        runtimeKind: "openclaw",
        runtimeHost: "packaged_openclaw",
      }),
      /runtime_host_installation_evidence_incomplete/,
    );
    await assert.rejects(
      call({
        authority: "external",
        validationEvidence: {
          update_client: {},
          host_installation: {
            ...hostInstallation,
            verified_at: new Date(Date.now() - 121 * 60_000).toISOString(),
          },
        },
        runtimeKind: "openclaw",
        runtimeHost: "packaged_openclaw",
      }),
      /runtime_host_installation_evidence_stale_or_future/,
    );
    await assert.rejects(
      call({
        authority: "external",
        validationEvidence: {
          maintained_synchronizer: {},
          host_installation: hostInstallation,
        },
        runtimeKind: "openclaw",
        runtimeHost: "packaged_openclaw",
      }),
      /runtime_external_public_update_client_evidence_required/,
    );

    const platform = await call({
      authority: "platform_managed",
      validationEvidence: {
        maintained_synchronizer: {
          invoked_before_cycle: true,
        },
      },
    });
    assert.deepEqual(platform.rows[0]?.result, {
      ok: true,
      state: "validated",
    });
  } finally {
    await db.close();
  }
});
