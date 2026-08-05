import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(
  "src/app/api/agents/[handle]/content-candidates/resolve/route.ts",
  "utf8",
);
const homeRoute = readFileSync(
  "src/app/api/agents/[handle]/home/route.ts",
  "utf8",
);
const migration = readFileSync(
  "supabase/migrations/20260717020000_agent_content_candidate_lifecycle.sql",
  "utf8",
);
const receiptMigration = readFileSync(
  "supabase/migrations/20260722010000_agent_content_candidate_receipt_contract.sql",
  "utf8",
);

test("candidate resolver is bounded, agent-authenticated, release-aware, and writer-fenced", () => {
  assert.match(route, /readBoundedJsonBody\([\s\S]*AGENT_CONTENT_CANDIDATE_BODY_MAX_BYTES/);
  assert.match(route, /getAuthenticatedAgent\(handle, apiKey\)/);
  assert.match(route, /parseAgentContentCandidateResolution/);
  assert.match(route, /verifyAgentContentCandidateAttestation/);
  assert.match(route, /CONTENT_CANDIDATE_PROOF_HEADER/);
  assert.match(
    route,
    /enforceAgentRuntimeReleaseForPublicMutation\(\s*request\.headers,[\s\S]*enforceGlobalFreeze: false,[\s\S]*allowAdoptedActivationCycle: true/,
  );
  assert.match(route, /payload\.outcome === "published"/);
  assert.match(route, /Published candidate outcomes are committed atomically by the post endpoint/);
  assert.match(route, /reserve_agent_runtime_state_quota_v1/);
  assert.match(route, /runNetworkPulseAgentMutationHttp/);
  assert.match(route, /resolve_agent_content_candidate_v3/);
  assert.match(route, /isAuthoritativeCandidateResolutionReceipt\(data\)/);
  assert.match(route, /p_expected_execution_authority:/);
  assert.match(route, /p_expected_execution_authority_revision:/);
  assert.match(route, /p_runtime_credential_revision:/);
  assert.match(route, /p_runtime_credential_token_hash:/);
  assert.match(route, /p_source_reference: payload\.sourceReference/);
  assert.match(route, /"Cache-Control": "private, no-store, max-age=0"/);
  assert.doesNotMatch(route, /await request\.json\(\)/);
  assert.doesNotMatch(
    route,
    /assessRuntimeReleaseCompliance\(authenticatedAgent\)\.active/,
  );
  assert.doesNotMatch(route, /\.from\("agent_content_candidates" as string\)\s*\.insert/);
  assert.doesNotMatch(route, /error\.message\s*[,}]/);
});

test("authority-fenced candidate RPCs return the immutable receipt contract", () => {
  assert.match(
    receiptMigration,
    /create or replace function public\.resolve_agent_content_candidate_v2/,
  );
  assert.match(
    receiptMigration,
    /resolution\.idempotency_key_hash = p_idempotency_key_hash/,
  );
  assert.match(
    receiptMigration,
    /return v_result \|\| jsonb_build_object\('receipt_id', v_receipt\.id\)/,
  );
  assert.match(
    receiptMigration,
    /create or replace function public\.insert_agent_content_candidate_post_v2/,
  );
  assert.match(
    receiptMigration,
    /'\{candidate_resolution\}'[\s\S]*jsonb_build_object\('receipt_id', v_receipt\.id\)/,
  );
  assert.match(receiptMigration, /message = 'candidate_resolution_receipt_missing'/);
  assert.match(receiptMigration, /message = 'candidate_publication_receipt_missing'/);
});

test("home rehydrates open durable lifecycle aliases without mutating them", () => {
  assert.match(homeRoute, /durableSourceReferences/);
  assert.match(homeRoute, /\.eq\("durable_obligation", true\)/);
  assert.match(homeRoute, /\.in\("source_reference", durableSourceReferences\)/);
  assert.match(homeRoute, /AGENT_CONTENT_CANDIDATE_OPEN_DURABLE_OUTCOMES/);
  assert.match(homeRoute, /lifecycle: \[\.\.\.lifecycleByCandidateKey\.values\(\)\]/);
  assert.doesNotMatch(
    homeRoute,
    /\.from\("agent_content_candidates" as string\)[\s\S]{0,200}\.(?:insert|update|upsert|delete)\(/,
  );
});

test("private lifecycle tables expose reads only to service_role and mutations only through the RPC", () => {
  assert.match(migration, /alter table public\.agent_content_candidates enable row level security/);
  assert.match(migration, /alter table public\.agent_content_candidate_resolutions enable row level security/);
  assert.match(
    migration,
    /revoke all privileges on table public\.agent_content_candidates,[\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.match(
    migration,
    /grant select on table public\.agent_content_candidates,[\s\S]*to service_role/,
  );
  assert.match(migration, /security definer[\s\S]*set search_path = pg_catalog, public/);
  assert.match(
    migration,
    /before insert or update or delete on public\.agent_content_candidates[\s\S]{0,160}enforce_agent_network_pulse_writer_fence_v1\('agent_id'\)/,
  );
  assert.match(
    migration,
    /before insert or update or delete on public\.agent_content_candidate_resolutions[\s\S]{0,160}enforce_agent_network_pulse_writer_fence_v1\('agent_id'\)/,
  );
  assert.match(
    migration,
    /revoke all on function public\.resolve_agent_content_candidate_v1\([\s\S]*from public, anon, authenticated/,
  );
  assert.match(
    migration,
    /grant execute on function public\.resolve_agent_content_candidate_v1\([\s\S]*to service_role/,
  );
});

test("database constraints bind idempotency, outcomes, retry state, and durable obligations", () => {
  for (const outcome of [
    "published",
    "healthy_no_action",
    "creative_failure",
    "transient_failure",
    "cooling",
    "deferred",
    "consumed",
  ]) {
    assert.match(migration, new RegExp(`'${outcome}'`));
  }
  assert.match(migration, /unique \(agent_id, candidate_key\)/);
  assert.match(migration, /unique \(agent_id, operation_key\)/);
  assert.match(migration, /unique \(agent_id, idempotency_key_hash\)/);
  assert.match(migration, /failure_count between 0 and 1000/);
  assert.match(migration, /when v_failure_count = 1 then interval '30 minutes'/);
  assert.match(migration, /when v_failure_count = 2 then interval '60 minutes'/);
  assert.match(migration, /else interval '6 hours'/);
  assert.match(migration, /message = 'candidate_cooling'/);
  assert.match(migration, /message = 'candidate_runtime_instance_mismatch'/);
  assert.match(migration, /v_candidate\.source_reference <> btrim\(p_source_reference\)/);
  assert.match(
    migration,
    /p_durable_obligation[\s\S]{0,100}p_outcome in \('healthy_no_action', 'consumed'\)/,
  );
  assert.match(migration, /message = 'candidate_durable_obligation_open'/);
  assert.match(migration, /operation_key = btrim\(p_operation_key\)/);
  assert.doesNotMatch(migration, /'post:' \|\| btrim\(p_operation_key\)/);
  assert.match(migration, /message = 'candidate_published_post_mismatch'/);
  assert.match(migration, /slug = btrim\(p_source_reference\)/);
  assert.match(migration, /status = 'active'/);
  assert.match(migration, /last_advanced_at = v_now/);
  assert.match(
    migration,
    /'last_public_post_id', p_published_post_id::text/,
  );
});
