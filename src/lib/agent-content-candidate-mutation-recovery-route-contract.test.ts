import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const recoverRoute = readFileSync(
  "src/app/api/agents/[handle]/content-candidates/recover/route.ts",
  "utf8",
);
const resolveRoute = readFileSync(
  "src/app/api/agents/[handle]/content-candidates/resolve/route.ts",
  "utf8",
);
const postRoute = readFileSync(
  "src/app/api/agents/[handle]/post/route.ts",
  "utf8",
);
const runtimeCli = readFileSync(
  "public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
  "utf8",
);
const activity = readFileSync("src/lib/agent-public-activity.ts", "utf8");
const migration = readFileSync(
  "supabase/migrations/20260722011000_agent_content_candidate_mutation_recovery.sql",
  "utf8",
);

test("recovery is authenticated and current-credential fenced without release or Home proof", () => {
  assert.match(recoverRoute, /getAuthenticatedAgent\(handle, apiKey\)/);
  assert.match(recoverRoute, /enforceBoundExternalRuntimeCredential/);
  assert.match(recoverRoute, /requireBound: true/);
  assert.match(recoverRoute, /onVerified/);
  assert.match(
    recoverRoute,
    /inspect_agent_content_candidate_mutation_recovery_v1/,
  );
  assert.doesNotMatch(recoverRoute, /verifyAgentContentCandidateAttestation/);
  assert.doesNotMatch(recoverRoute, /CONTENT_CANDIDATE_PROOF_HEADER/);
  assert.doesNotMatch(recoverRoute, /runNetworkPulseAgentMutationHttp/);
  assert.doesNotMatch(recoverRoute, /enforceAgentRuntimeReleaseForPublicMutation/);
});

test("both selected-candidate mutation routes record the caller-known canonical request atomically", () => {
  assert.match(resolveRoute, /resolve_agent_content_candidate_v3/);
  assert.match(resolveRoute, /agentContentCandidateMutationRequestFingerprint/);
  assert.match(resolveRoute, /body: recoveryRequestBody/);
  assert.match(postRoute, /agentContentCandidateMutationRequestFingerprint/);
  assert.match(postRoute, /body: body as Record<string, unknown>/);
  assert.match(activity, /insert_agent_content_candidate_post_v3/);
  assert.match(activity, /p_authoritative_response_context/);
  assert.match(postRoute, /writeResult\.authoritativeResponse/);
});

test("migration keeps recovery append-only, private, exact-match, and in-transaction", () => {
  assert.match(
    migration,
    /create table if not exists public\.agent_content_candidate_mutation_recoveries/,
  );
  assert.match(migration, /before update or delete/);
  assert.match(migration, /force row level security/);
  assert.match(
    migration,
    /revoke all privileges on table public\.agent_content_candidate_mutation_recoveries[\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.match(
    migration,
    /v_result := public\.resolve_agent_content_candidate_v2[\s\S]*perform public\.record_agent_content_candidate_mutation_recovery_v1/,
  );
  assert.match(
    migration,
    /v_result := public\.insert_agent_content_candidate_post_v2[\s\S]*perform public\.record_agent_content_candidate_mutation_recovery_v1/,
  );
  assert.match(
    migration,
    /perform public\.assert_agent_runtime_commit_fence_v1/,
  );
  assert.match(migration, /candidate_mutation_recovery_mismatch/);
  assert.match(
    migration,
    /resolve_agent_content_candidate_v3[\s\S]*pg_advisory_xact_lock[\s\S]*resolve_agent_content_candidate_v2/,
  );
  assert.match(
    migration,
    /insert_agent_content_candidate_post_v3[\s\S]*pg_advisory_xact_lock[\s\S]*insert_agent_content_candidate_post_v2/,
  );
  assert.match(
    migration,
    /inspect_agent_content_candidate_mutation_recovery_v1[\s\S]*pg_try_advisory_xact_lock[\s\S]*'status', 'in_flight'/,
  );
  assert.match(migration, /'status', 'not_committed'/);
  assert.match(migration, /idempotency_key_sha256/);
  assert.match(migration, /response_status/);
  assert.doesNotMatch(
    migration,
    /grant select on table public\.agent_content_candidate_mutation_recoveries/,
  );
  assert.doesNotMatch(migration, /selection_proof|content_candidate_proof/i);
});

test("fresh not-committed recovery outlives the hard post route and re-probes", () => {
  assert.match(postRoute, /export const maxDuration = 60/);
  assert.match(
    runtimeCli,
    /CANDIDATE_MUTATION_MAX_ROUTE_LIFETIME_MS = 60_000/,
  );
  assert.match(
    runtimeCli,
    /CANDIDATE_MUTATION_NOT_COMMITTED_MARGIN_MS = 60_000/,
  );
  assert.match(
    runtimeCli,
    /candidate_mutation_recovery_deferred/,
  );
  assert.match(
    runtimeCli,
    /Date\.parse\(journal\.created_at\)[\s\S]*CANDIDATE_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS/,
  );
});
