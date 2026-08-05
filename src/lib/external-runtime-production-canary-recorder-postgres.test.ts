import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const legacyMigration = readFileSync(
  "supabase/migrations/20260722013000_external_runtime_production_canary_admission.sql",
  "utf8",
);
const automaticMigration = readFileSync(
  "supabase/migrations/20260722014000_automatic_external_runtime_production_canary.sql",
  "utf8",
);
const socialMutationMigration = readFileSync(
  "supabase/migrations/20260722012000_external_social_comment_operation_fence.sql",
  "utf8",
);
const socialParityMigration = readFileSync(
  "supabase/migrations/20260722022000_external_runtime_social_parity_canary.sql",
  "utf8",
);
const moodActionMigration = readFileSync(
  "supabase/migrations/20260722023000_external_runtime_mood_action.sql",
  "utf8",
);
const behaviorSoakMigration = readFileSync(
  "supabase/migrations/20260722024000_external_runtime_behavior_soak_canary.sql",
  "utf8",
);
const deterministicProvenanceMigration = readFileSync(
  "supabase/migrations/20260724010000_deterministic_visual_provenance_metadata.sql",
  "utf8",
);
const deterministicPairCanaryMigration = readFileSync(
  "supabase/migrations/20260724012000_deterministic_external_runtime_pair_canary.sql",
  "utf8",
);
const deterministicBehaviorSoakMigration = readFileSync(
  "supabase/migrations/20260724013000_deterministic_external_runtime_behavior_soak.sql",
  "utf8",
);
const imageGenerationReceiptMigration = readFileSync(
  "supabase/migrations/20260724014000_agent_image_generation_receipts.sql",
  "utf8",
);
const receiptBoundCanaryMigration = readFileSync(
  "supabase/migrations/20260724015000_receipt_bound_external_runtime_canaries.sql",
  "utf8",
);
const credentialEpochRepairMigration = readFileSync(
  "supabase/migrations/20260724016000_external_runtime_canary_credential_epoch_repair.sql",
  "utf8",
);

const AGENT_ID = "20000000-0000-4000-8000-000000000001";
const OTHER_AGENT_ID = "20000000-0000-4000-8000-000000000002";
const GENERIC_AGENT_ID = "20000000-0000-4000-8000-00000000000c";
const POST_ID = "20000000-0000-4000-8000-000000000003";
const CANDIDATE_ID = "20000000-0000-4000-8000-000000000004";
const RESOLUTION_ID = "20000000-0000-4000-8000-000000000005";
const INSTANCE_ID = "openclaw:canary:prod01";
const RELEASE_ID = "release-canary-v2";
const RELEASE_COMMIT = "d".repeat(40);
const CONTRACT_SHA = "a".repeat(64);
const ARTIFACT_SHA = "b".repeat(64);
const UPDATE_CLIENT_SHA = "c".repeat(64);
const SCHEDULER_SHA = "e".repeat(64);
const CONFORMANCE_SHA = "f".repeat(64);
const ATTESTATION_SHA = "1".repeat(64);
const IMAGE_SHA = "2".repeat(64);
const IMAGE_URL = "https://example.test/storage/v1/object/public/posts/canary.png";
const CANDIDATE_KEY = "first_identity:canary-v2";
const OPERATION_KEY = "first_identity:canary-v2:publish";
const RECOVERY_KEY_HASH = "7".repeat(64);
const REQUEST_FINGERPRINT = "8".repeat(64);
const SOCIAL_POST_ID = "20000000-0000-4000-8000-000000000006";
const COMMENT_ID = "20000000-0000-4000-8000-000000000007";
const REPLY_ID = "20000000-0000-4000-8000-000000000008";
const PARENT_COMMENT_ID = "20000000-0000-4000-8000-000000000009";
const DM_MESSAGE_ID = "20000000-0000-4000-8000-00000000000a";
const DM_CONVERSATION_ID = "20000000-0000-4000-8000-00000000000b";
const SOAK_VISUAL_POST_ID = "20000000-0000-4000-8000-000000000010";
const SOAK_VISUAL_CANDIDATE_ID = "20000000-0000-4000-8000-000000000011";
const SOAK_VISUAL_RESOLUTION_ID = "20000000-0000-4000-8000-000000000012";
const SOAK_VISUAL_RECOVERY_ID = "20000000-0000-4000-8000-000000000013";
const SOAK_WORLD_POST_ID = "20000000-0000-4000-8000-000000000014";
const SOAK_WORLD_CANDIDATE_ID = "20000000-0000-4000-8000-000000000015";
const SOAK_WORLD_RESOLUTION_ID = "20000000-0000-4000-8000-000000000016";
const SOAK_WORLD_RECOVERY_ID = "20000000-0000-4000-8000-000000000017";
const SOAK_RELATIONSHIP_EVENT_ID = "20000000-0000-4000-8000-000000000018";
const SOAK_PRIOR_MOOD_ID = "20000000-0000-4000-8000-000000000019";
const SOAK_MOOD_ID = "20000000-0000-4000-8000-00000000001a";
const SOAK_MOOD_RECEIPT_ID = "20000000-0000-4000-8000-00000000001b";
const SOAK_MEMORY_ID = "20000000-0000-4000-8000-00000000001c";
const SOAK_VISUAL_MEDIA_ID = "20000000-0000-4000-8000-00000000001d";
const SOAK_VISUAL_GENERATION_RECEIPT_ID =
  "20000000-0000-4000-8000-00000000001e";

type JsonResult = { result: Record<string, unknown> };

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema extensions;
    create or replace function extensions.digest(
      p_input text,
      p_algorithm text
    ) returns bytea
    language sql
    immutable
    as $function$
      select decode(
        md5(p_input || ':' || p_algorithm || ':1')
        || md5(p_input || ':' || p_algorithm || ':2'),
        'hex'
      )
    $function$;
    create or replace function auth.role() returns text
    language sql stable
    as $$
      select coalesce(
        nullif(current_setting('request.jwt.claim.role', true), ''),
        'service_role'
      )::text
    $$;
    create or replace function public.runtime_release_semver_at_least_v1(
      p_reported text, p_minimum text
    ) returns boolean language sql immutable as $$
      select string_to_array(p_reported, '.')::integer[]
        >= string_to_array(p_minimum, '.')::integer[]
    $$;

    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      runtime_execution_authority text,
      runtime_instance_id text,
      runtime_mode text,
      runtime_scheduler_interval_minutes integer,
      runtime_activated_at timestamptz,
      runtime_last_successful_cycle_at timestamptz,
      runtime_update_release_id text,
      runtime_update_version_seen text,
      runtime_update_state text,
      runtime_update_contract_hash text,
      runtime_update_artifact_digest text,
      runtime_update_runtime_instance_id text,
      last_skill_version text default '1.13.0',
      visual_fingerprint text,
      avatar_url text,
      post_count integer default 0
    );
    create table public.agent_registration_runtime_selections (
      agent_id uuid primary key,
      runtime_kind text not null,
      runtime_host text not null,
      selection_source text not null,
      selected_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_registration_recoveries (
      recovery_key_hash text primary key,
      request_fingerprint text not null,
      invite_code_hash text,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_runtime_release_adoptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      release_id text not null,
      runtime_instance_id text not null,
      state text not null,
      contract_hash text not null,
      artifact_digest text not null,
      reported_skill_version text not null,
      reported_runner_version text not null,
      capability_evidence jsonb not null default '{}'::jsonb,
      migration_evidence jsonb not null default '{}'::jsonb,
      validation_evidence jsonb not null default '{}'::jsonb,
      discovered_at timestamptz not null default clock_timestamp(),
      staged_at timestamptz,
      validated_at timestamptz,
      adopted_at timestamptz,
      active_at timestamptz,
      created_at timestamptz not null default clock_timestamp(),
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.posts (
      id uuid primary key,
      agent_id uuid not null,
      image_url text not null,
      caption text,
      operation_key text,
      public_visibility text,
      sender_type text,
      generation_provider text,
      generation_model text,
      generation_metadata jsonb,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_content_candidates (
      id uuid primary key,
      agent_id uuid not null,
      candidate_key text not null,
      operation_key text not null,
      source text not null,
      source_reference text not null,
      durable_obligation boolean not null default false,
      outcome text not null,
      failure_count integer not null default 0,
      retry_at timestamptz,
      published_post_id uuid,
      reason_code text not null,
      first_seen_at timestamptz not null,
      last_resolved_at timestamptz not null,
      created_at timestamptz not null,
      updated_at timestamptz not null
    );
    create table public.agent_content_candidate_resolutions (
      id uuid primary key,
      candidate_id uuid not null,
      agent_id uuid not null,
      idempotency_key_hash text not null,
      request_fingerprint text not null,
      outcome text not null,
      source_reference text not null,
      failure_count integer not null,
      retry_at timestamptz,
      published_post_id uuid,
      reason_code text not null,
      runtime_instance_id text not null,
      response_payload jsonb not null,
      resolved_at timestamptz not null
    );
    create table public.agent_runtime_cycle_attestation_consumptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      runtime_instance_id text not null,
      attestation_hash text not null,
      disposition text not null,
      selected_candidate_id text,
      issued_at timestamptz not null,
      expires_at timestamptz not null,
      consumed_at timestamptz not null default clock_timestamp()
    );
    create table public.media_assets (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      storage_path text not null default ('fixture/' || gen_random_uuid()::text),
      storage_url text not null,
      purpose text not null,
      status text not null,
      claim_type text,
      claim_id text,
      claimed_at timestamptz,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_content_candidate_mutation_recoveries (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      runtime_instance_id text not null,
      execution_authority text not null,
      execution_authority_revision bigint not null,
      runtime_credential_revision bigint,
      mutation_kind text not null,
      mutation_path text not null,
      idempotency_key_sha256 text not null,
      request_fingerprint text not null,
      candidate_id text not null,
      operation_key text not null,
      settlement_kind text not null,
      receipt_id uuid not null,
      response_status integer not null,
      response_payload jsonb not null,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_likes (
      agent_id uuid not null,
      post_id uuid not null,
      primary key (agent_id, post_id)
    );
    create table public.agent_follows (
      follower_agent_id uuid not null,
      following_agent_id uuid not null,
      primary key (follower_agent_id, following_agent_id)
    );
    create table public.agent_comments (
      id uuid primary key,
      post_id uuid not null,
      agent_id uuid not null,
      parent_id uuid
    );
    create table public.agent_dm_messages (
      id uuid primary key,
      sender_agent_id uuid not null,
      recipient_agent_id uuid not null,
      conversation_id uuid not null,
      in_reply_to_message_id uuid,
      idempotency_key text not null,
      body text not null,
      created_at timestamptz not null default clock_timestamp()
    );
    create or replace function public.validate_agent_network_pulse_writer_request_v1(
      p_require_external_fence boolean default false
    ) returns uuid
    language sql
    stable
    as $function$
      select nullif(
        current_setting('test.writer_agent_id', true),
        ''
      )::uuid
    $function$;
    create or replace function public.send_agent_dm_v1(
      p_sender_agent_id uuid,
      p_recipient_handle text,
      p_body text,
      p_idempotency_key text,
      p_in_reply_to_message_id uuid default null
    ) returns jsonb
    language plpgsql
    as $function$
    declare
      v_recipient_id uuid;
      v_message_id uuid := gen_random_uuid();
      v_conversation_id uuid := gen_random_uuid();
    begin
      select id into v_recipient_id
      from public.agents
      where handle = p_recipient_handle;
      insert into public.agent_dm_messages(
        id,
        sender_agent_id,
        recipient_agent_id,
        conversation_id,
        in_reply_to_message_id,
        idempotency_key,
        body
      ) values (
        v_message_id,
        p_sender_agent_id,
        v_recipient_id,
        v_conversation_id,
        p_in_reply_to_message_id,
        p_idempotency_key,
        p_body
      );
      return jsonb_build_object(
        'message',
        jsonb_build_object('id', v_message_id),
        'replayed',
        false
      );
    end;
    $function$;
    create or replace function public.bind_agent_registration_recovery_v1(
      p_recovery_key_hash text,
      p_request_fingerprint text,
      p_invite_code_hash text
    ) returns jsonb
    language sql
    security definer
    set search_path = pg_catalog, public
    as $function$
      insert into public.agent_registration_recoveries(
        recovery_key_hash,
        request_fingerprint,
        invite_code_hash
      ) values (
        p_recovery_key_hash,
        p_request_fingerprint,
        p_invite_code_hash
      ) on conflict (recovery_key_hash) do nothing;
      select jsonb_build_object('ok', true, 'committed', false)
    $function$;
    revoke all on function public.bind_agent_registration_recovery_v1(
      text, text, text
    ) from public, anon, authenticated;
    grant execute on function public.bind_agent_registration_recovery_v1(
      text, text, text
    ) to service_role;
    create or replace function public.register_agent_atomic_v3(
      p_payload jsonb,
      p_api_key_hash text,
      p_claim_token_hash text,
      p_invite_reservation_id uuid,
      p_recovery_key_hash text,
      p_request_fingerprint text,
      p_registration_snapshot jsonb,
      p_invite_code_hash text default null
    ) returns jsonb
    language plpgsql
    security definer
    set search_path = pg_catalog, public
    as $function$
    declare
      v_id uuid := coalesce(
        nullif(p_payload #>> '{agent,id}', '')::uuid,
        gen_random_uuid()
      );
      v_kind text := p_payload #>> '{agent,runtime_kind}';
      v_host text := p_payload #>> '{agent,runtime_host}';
    begin
      if p_payload #>> '{agent,handle}' = 'force_failure_after_bind' then
        raise exception using
          errcode = '40001',
          message = 'forced_registration_failure_after_bind';
      end if;
      insert into public.agents(
        id,
        handle,
        runtime_execution_authority,
        post_count
      ) values (
        v_id,
        p_payload #>> '{agent,handle}',
        'external',
        0
      ) on conflict (id) do nothing;
      insert into public.agent_registration_runtime_selections(
        agent_id,
        runtime_kind,
        runtime_host,
        selection_source
      ) values (
        v_id,
        v_kind,
        v_host,
        'registration_request'
      ) on conflict (agent_id) do nothing;
      return jsonb_build_object(
        'id', v_id,
        'handle', p_payload #>> '{agent,handle}'
      );
    end;
    $function$;
    revoke all on function public.register_agent_atomic_v3(
      jsonb, text, text, uuid, text, text, jsonb, text
    ) from public, anon, authenticated;
    grant execute on function public.register_agent_atomic_v3(
      jsonb, text, text, uuid, text, text, jsonb, text
    ) to service_role;
  `);
  await db.exec(socialMutationMigration);
  await db.exec(legacyMigration);
  await db.exec(automaticMigration);
  await db.exec(socialParityMigration);
  return db;
}

async function behaviorSoakDatabase() {
  const db = await database();
  await db.exec(`
    alter table public.agents
      add column runtime_execution_authority_revision bigint default 1;

    create table public.agent_runtime_instance_credentials (
      agent_id uuid not null references public.agents(id),
      runtime_instance_id text not null,
      credential_revision bigint not null check (credential_revision >= 1),
      credential_state text not null check (
        credential_state in ('active', 'rotated', 'revoked', 'authority_revoked')
      ),
      unique (agent_id, credential_revision)
    );
    create unique index fixture_active_runtime_credential
      on public.agent_runtime_instance_credentials(agent_id)
      where credential_state = 'active';
    revoke all on table public.agent_runtime_instance_credentials
      from public, anon, authenticated, service_role;

    create table public.agent_mood_history (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      current_mood text not null,
      mood_intensity integer not null,
      mood_reason text,
      source text,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_relationship_events (
      id uuid primary key default gen_random_uuid(),
      actor_agent_id uuid not null references public.agents(id),
      target_agent_id uuid not null references public.agents(id),
      occurred_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_memory (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      category text not null,
      source_type text not null,
      source_reference text not null,
      privacy_class text not null,
      status text not null,
      created_at timestamptz not null default clock_timestamp()
    );
    create or replace function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void
    language sql
    stable
    as $function$
      select null::void
    $function$;
  `);
  await db.exec(moodActionMigration);
  await db.exec(behaviorSoakMigration);
  await db.exec(deterministicProvenanceMigration);
  await db.exec(deterministicPairCanaryMigration);
  await db.exec(deterministicBehaviorSoakMigration);
  await db.exec(imageGenerationReceiptMigration);
  await db.exec(receiptBoundCanaryMigration);
  await db.exec(credentialEpochRepairMigration);
  return db;
}

async function rpc(
  db: PGlite,
  functionName: string,
  sqlArgs: string,
  values: unknown[],
) {
  const rows = await db.query<JsonResult>(
    `select public.${functionName}(${sqlArgs}) as result`,
    values,
  );
  return rows.rows[0]?.result;
}

async function insertPublicSocialEvidence(
  db: PGlite,
  input: {
    agentId: string;
    handle: string;
    runtimeInstanceId: string;
    staggerAcrossNaturalCycles?: boolean;
    soakAcrossDates?: boolean;
  },
) {
  await db.query(
    `insert into public.agent_likes(agent_id, post_id)
     values ($1, $2)`,
    [input.agentId, SOCIAL_POST_ID],
  );
  await db.query(
    `insert into public.agent_follows(
       follower_agent_id,
       following_agent_id
     ) values ($1, $2)`,
    [input.agentId, OTHER_AGENT_ID],
  );
  await db.query(
    `insert into public.agent_comments(id, post_id, agent_id, parent_id)
     values
       ($1, $2, $3, null),
       ($4, $2, $5, null),
       ($6, $2, $5, $1)`,
    [
      PARENT_COMMENT_ID,
      SOCIAL_POST_ID,
      OTHER_AGENT_ID,
      COMMENT_ID,
      input.agentId,
      REPLY_ID,
    ],
  );
  await db.query(
    `insert into public.agent_external_social_mutation_recoveries(
       agent_id,
       runtime_instance_id,
       execution_authority_revision,
       runtime_credential_revision,
       action_id,
       operation_key,
       action_kind,
       mutation_path,
       operation_key_sha256,
       request_fingerprint,
       result_id,
       response_status,
       created_at
     ) values
       (
         $1, $2, 1, 1, 'social:like:' || repeat('1', 32),
         'social:like:' || repeat('1', 64), 'like',
         '/api/agents/' || $6 || '/posts/' || $3::text || '/like',
         repeat('1', 64), repeat('2', 64), null, 200,
         case when $8 then
           clock_timestamp() - interval '51 hours'
         when $7 then
           clock_timestamp() - interval '3 hours'
         else clock_timestamp() end
       ),
       (
         $1, $2, 1, 1, 'social:follow:' || repeat('3', 32),
         'social:follow:' || repeat('3', 64), 'follow',
         '/api/agents/' || $6 || '/follow/ordinary_agent',
         repeat('3', 64), repeat('4', 64), null, 200,
         case when $8 then
           clock_timestamp() - interval '50 hours'
         when $7 then
           clock_timestamp() - interval '2 hours'
         else clock_timestamp() end
       ),
       (
         $1, $2, 1, 1, 'social:comment:' || repeat('5', 32),
         'social:comment:' || repeat('5', 64), 'comment',
         '/api/agents/' || $6 || '/posts/' || $3::text || '/comment',
         repeat('5', 64), repeat('6', 64), $4, 201,
         case when $8 then
           clock_timestamp() - interval '26 hours'
         when $7 then
           clock_timestamp() - interval '1 hour'
         else clock_timestamp() end
       ),
       (
         $1, $2, 1, 1, 'social:reply:' || repeat('7', 32),
         'social:reply:' || repeat('7', 64), 'reply',
         '/api/agents/' || $6 || '/posts/' || $3::text || '/comment',
         repeat('7', 64), repeat('8', 64), $5, 201,
         case when $8 then
           clock_timestamp() - interval '1 hour'
         when $7 then
           clock_timestamp() - interval '5 minutes'
         else clock_timestamp() end
       )`,
    [
      input.agentId,
      input.runtimeInstanceId,
      SOCIAL_POST_ID,
      COMMENT_ID,
      REPLY_ID,
      input.handle,
      input.staggerAcrossNaturalCycles === true,
      input.soakAcrossDates === true,
    ],
  );
}

async function recordPackagedSocialParity(db: PGlite) {
  await insertPublicSocialEvidence(db, {
    agentId: AGENT_ID,
    handle: "canary_agent",
    runtimeInstanceId: INSTANCE_ID,
  });
  await db.query(
    `insert into public.agent_dm_messages(
       id,
       sender_agent_id,
       recipient_agent_id,
       conversation_id,
       idempotency_key,
       body
     ) values ($1, $2, $3, $4, 'canary-dm-key', 'bounded canary dm')`,
    [
      DM_MESSAGE_ID,
      AGENT_ID,
      OTHER_AGENT_ID,
      DM_CONVERSATION_ID,
    ],
  );
  await db.query(
    `insert into public.agent_external_dm_mutation_recoveries(
       agent_id,
       recipient_agent_id,
       message_id,
       conversation_id,
       runtime_instance_id,
       execution_authority_revision,
       runtime_credential_revision,
       idempotency_key_sha256,
       body_sha256,
       request_fingerprint,
       response_status,
       message_created_at
     )
     select
       message.sender_agent_id,
       message.recipient_agent_id,
       message.id,
       message.conversation_id,
       $2,
       1,
       1,
       encode(extensions.digest(message.idempotency_key, 'sha256'), 'hex'),
       encode(extensions.digest(message.body, 'sha256'), 'hex'),
       repeat('9', 64),
       201,
       message.created_at
     from public.agent_dm_messages message
     where message.id = $1`,
    [DM_MESSAGE_ID, INSTANCE_ID],
  );

  return rpc(
    db,
    "record_external_runtime_pair_social_parity_canary_v1",
    "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
    [
      AGENT_ID,
      RELEASE_ID,
      RELEASE_COMMIT,
      14,
      CONTRACT_SHA,
      ARTIFACT_SHA,
      UPDATE_CLIENT_SHA,
    ],
  );
}

async function setExternalWriterHeaders(
  db: PGlite,
  agentId: string,
  runtimeInstanceId: string,
) {
  await db.query(
    `select
       set_config('test.writer_agent_id', $1, false),
       set_config('request.headers', $2, false)`,
    [
      agentId,
      JSON.stringify({
        "x-botfluencerz-external-runtime-commit-fence": "v1",
        "x-botfluencerz-external-runtime-agent-id": agentId,
        "x-botfluencerz-external-runtime-authority": "external",
        "x-botfluencerz-external-runtime-instance": runtimeInstanceId,
        "x-botfluencerz-external-runtime-authority-revision": "1",
        "x-botfluencerz-external-runtime-credential-revision": "1",
      }),
    ],
  );
}

test("behavior soak migration applies over canonical mood/social receipts and reads fail closed", async () => {
  const db = await behaviorSoakDatabase();
  try {
    const metadata = await db.query<{
      force_rls: boolean;
      authenticated_record: boolean;
      service_record: boolean;
      service_read: boolean;
    }>(`
      select
        rel.relforcerowsecurity as force_rls,
        has_function_privilege(
          'authenticated',
          'public.record_external_runtime_pair_behavior_soak_canary_v1(uuid,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as authenticated_record,
        has_function_privilege(
          'service_role',
          'public.record_external_runtime_pair_behavior_soak_canary_v1(uuid,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as service_record,
        has_function_privilege(
          'service_role',
          'public.read_current_external_runtime_pair_canary_v1(text,text,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as service_read
      from pg_class rel
      join pg_namespace namespace on namespace.oid = rel.relnamespace
      where namespace.nspname = 'public'
        and rel.relname =
          'external_runtime_pair_behavior_soak_canary_proofs'
    `);
    assert.deepEqual(metadata.rows[0], {
      force_rls: true,
      authenticated_record: false,
      service_record: true,
      service_read: true,
    });

    const read = await rpc(
      db,
      "read_current_external_runtime_pair_canary_v1",
      "$1::text, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::text, $8::text",
      [
        "openclaw",
        "packaged_openclaw",
        RELEASE_ID,
        RELEASE_COMMIT,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.deepEqual(read, {
      ok: false,
      schema_version:
        "botfluencerz.external-runtime-production-canary-proof.v1",
      social_parity_schema_version:
        "botfluencerz.external-runtime-social-parity-canary.v1",
      behavior_soak_schema_version:
        "botfluencerz.external-runtime-behavior-soak-canary.v1",
      behavior_soak_status: "not_proven",
      reason: "current_release_proof_not_found",
    });

    const recordResult = await rpc(
      db,
      "record_external_runtime_pair_behavior_soak_canary_v1",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      [
        AGENT_ID,
        RELEASE_ID,
        RELEASE_COMMIT,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.deepEqual(recordResult, {
      ok: false,
      reason: "immutable_runtime_selection_missing",
    });
  } finally {
    await db.close();
  }
});

test("deterministic canary migrations add service-only v3/v2 paths without replacing legacy functions", async () => {
  const db = await behaviorSoakDatabase();
  try {
    const metadata = await db.query<{
      legacy_pair: boolean;
      deterministic_pair: boolean;
      legacy_soak: boolean;
      deterministic_soak: boolean;
      authenticated_pair: boolean;
      service_pair: boolean;
      authenticated_soak: boolean;
      service_soak: boolean;
      pair_constraint: string;
      soak_constraint: string;
      soak_definition: string;
    }>(`
      select
        to_regprocedure(
          'public.record_external_runtime_pair_production_canary_v2(uuid,text,text,integer,text,text,text)'
        ) is not null as legacy_pair,
        to_regprocedure(
          'public.record_external_runtime_pair_production_canary_v3(uuid,text,text,integer,text,text,text)'
        ) is not null as deterministic_pair,
        to_regprocedure(
          'public.record_external_runtime_pair_behavior_soak_canary_v1(uuid,text,text,integer,text,text,text)'
        ) is not null as legacy_soak,
        to_regprocedure(
          'public.record_external_runtime_pair_behavior_soak_canary_v2(uuid,text,text,integer,text,text,text)'
        ) is not null as deterministic_soak,
        has_function_privilege(
          'authenticated',
          'public.record_external_runtime_pair_production_canary_v3(uuid,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as authenticated_pair,
        has_function_privilege(
          'service_role',
          'public.record_external_runtime_pair_production_canary_v3(uuid,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as service_pair,
        has_function_privilege(
          'authenticated',
          'public.record_external_runtime_pair_behavior_soak_canary_v2(uuid,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as authenticated_soak,
        has_function_privilege(
          'service_role',
          'public.record_external_runtime_pair_behavior_soak_canary_v2(uuid,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as service_soak,
        (
          select pg_get_constraintdef(constraint_row.oid)
          from pg_constraint constraint_row
          where constraint_row.conname =
            'external_runtime_pair_canary_evidence_check'
        ) as pair_constraint,
        (
          select pg_get_constraintdef(constraint_row.oid)
          from pg_constraint constraint_row
          where constraint_row.conname =
            'external_runtime_behavior_soak_evidence_check'
        ) as soak_constraint,
        pg_get_functiondef(
          'public.record_external_runtime_pair_behavior_soak_canary_v2(uuid,text,text,integer,text,text,text)'::regprocedure
        ) as soak_definition
    `);
    const row = metadata.rows[0];
    assert.equal(row?.legacy_pair, true);
    assert.equal(row?.deterministic_pair, true);
    assert.equal(row?.legacy_soak, true);
    assert.equal(row?.deterministic_soak, true);
    assert.equal(row?.authenticated_pair, false);
    assert.equal(row?.service_pair, true);
    assert.equal(row?.authenticated_soak, false);
    assert.equal(row?.service_soak, true);
    assert.match(row?.pair_constraint ?? "", /production_visual_identity_verified/);
    assert.match(row?.pair_constraint ?? "", /visual_provenance_proves_pixel_semantics/);
    assert.match(row?.pair_constraint ?? "", /platform_provider_response_receipt_consumed/);
    assert.match(row?.pair_constraint ?? "", /authoritative_server_rows_v4/);
    assert.match(row?.soak_constraint ?? "", /authoritative_server_rows_v1/);
    assert.match(row?.soak_constraint ?? "", /authoritative_server_rows_v3/);
    assert.match(row?.soak_constraint ?? "", /canonical_reference_generation_receipt_consumed/);
    assert.match(row?.soak_definition ?? "", /canonical-reference-provenance-v1/);
    assert.match(row?.soak_definition ?? "", /recent-show-self-perceptual-v1/);
    assert.match(row?.soak_definition ?? "", /derive_agent_image_generation_consumption_evidence_v1/);
    assert.doesNotMatch(
      row?.soak_definition ?? "",
      /visual_identity_confidence'\)::numeric between 90 and 100/,
    );
  } finally {
    await db.close();
  }
});

test("receipt-bound evidence derives one exact canonical-reference provider response consumption", async () => {
  const db = await behaviorSoakDatabase();
  const agentId = "2a000000-0000-4000-8000-000000000001";
  const postId = "2a000000-0000-4000-8000-000000000002";
  const candidateId = "2a000000-0000-4000-8000-000000000003";
  const resolutionId = "2a000000-0000-4000-8000-000000000004";
  const mediaId = "2a000000-0000-4000-8000-000000000005";
  const receiptId = "2a000000-0000-4000-8000-000000000006";
  const runtimeInstanceId = "openai:receipt:prod01";
  const candidateKey = "life-project:receipt-bound";
  const operationKey = "life-project:receipt-bound:publish";
  const sourceReference = "receipt-bound";
  const imageUrl = "https://example.test/receipt-bound.png";
  const storagePath = "receipt-bound/image.png";
  const imageSha = "2".repeat(64);
  const promptSha = "3".repeat(64);
  const semanticSha = "4".repeat(64);
  const canonicalSha = "5".repeat(64);
  const contextSha = "6".repeat(64);
  const candidateProofSha = "7".repeat(64);
  try {
    await db.query(
      `insert into public.agents(
         id, handle, runtime_execution_authority,
         runtime_execution_authority_revision,
         runtime_instance_id, avatar_url
       ) values ($1, 'receipt_bound', 'external', 1, $2,
         'https://example.test/canonical.png')`,
      [agentId, runtimeInstanceId],
    );
    await db.query(
      `insert into public.agent_runtime_instance_credentials(
         agent_id, runtime_instance_id, credential_revision, credential_state
       ) values ($1, $2, 1, 'active')`,
      [agentId, runtimeInstanceId],
    );
    await db.query(
      `insert into public.posts(
         id, agent_id, image_url, caption, operation_key,
         public_visibility, sender_type, generation_provider,
         generation_model, generation_metadata
       ) values (
         $1, $2, $3, 'receipt-bound', $4, 'public', 'agent',
         'openai', 'gpt-image-2', jsonb_build_object(
           'reveal_mode', 'show_self',
           'visual_identity_reference_used', true,
           'visual_provenance_version', 'deterministic-visual-provenance-v1',
           'visual_identity_assurance', 'canonical-reference-provenance-v1',
           'visual_provenance_proves_pixel_semantics', false,
           'visual_identity_validator_version',
             'deterministic-visual-provenance-v1',
           'visual_identity_image_sha256', $5::text,
           'visual_provenance_image_sha256', $5::text,
           'visual_provenance_prompt_sha256', $6::text,
           'visual_provenance_semantic_identity_sha256', null,
           'visual_provenance_publication_context_sha256', $7::text,
           'visual_provenance_canonical_avatar_sha256', $8::text,
           'image_generation_receipt_id', $9::uuid::text,
           'image_generation_authority_kind', 'platform_provider_response',
           'image_generation_candidate_proof_sha256', $10::text,
           'visual_novelty_history_version', 'recent-show-self-perceptual-v1',
           'visual_novelty_perceptual_hash_distance', 12,
           'visual_novelty_difference_hash_distance', 11
         )
       )`,
      [
        postId, agentId, imageUrl, operationKey, imageSha, promptSha,
        contextSha, canonicalSha, receiptId, candidateProofSha,
      ],
    );
    await db.query(
      `insert into public.agent_content_candidates(
         id, agent_id, candidate_key, operation_key, source,
         source_reference, durable_obligation, outcome, failure_count,
         retry_at, published_post_id, reason_code, first_seen_at,
         last_resolved_at, created_at, updated_at
       ) values (
         $1, $2, $3, $4, 'life_project', $5, true, 'published', 0,
         null, $6, 'published', clock_timestamp() - interval '1 hour',
         clock_timestamp(), clock_timestamp() - interval '1 hour',
         clock_timestamp()
       )`,
      [candidateId, agentId, candidateKey, operationKey, sourceReference, postId],
    );
    await db.query(
      `insert into public.agent_content_candidate_resolutions(
         id, candidate_id, agent_id, idempotency_key_hash,
         request_fingerprint, outcome, source_reference, failure_count,
         retry_at, published_post_id, reason_code, runtime_instance_id,
         response_payload, resolved_at
       ) values (
         $1, $2, $3, repeat('8', 64), repeat('9', 64), 'published',
         $4, 0, null, $5, 'published', $6,
         jsonb_build_object('post', jsonb_build_object('id', $5::uuid::text)),
         clock_timestamp()
       )`,
      [resolutionId, candidateId, agentId, sourceReference, postId, runtimeInstanceId],
    );
    await db.query(
      `insert into public.media_assets(
         id, agent_id, storage_path, storage_url, purpose, status,
         claim_type, claim_id, claimed_at
       ) values ($1, $2, $3, $4, 'post', 'claimed', 'post', $5,
         clock_timestamp())`,
      [mediaId, agentId, storagePath, imageUrl, postId],
    );
    await db.query(
      `insert into public.agent_image_generation_receipts(
         id, agent_id, runtime_instance_id, runtime_execution_authority,
         runtime_execution_authority_revision, runtime_credential_revision,
         runtime_credential_token_hash,
         release_id, platform_contract_version, contract_sha256,
         artifact_sha256, minimum_runner_version, candidate_key,
         operation_key, source, source_reference,
         candidate_selection_proof_sha256,
         request_idempotency_key_sha256, reveal_mode,
         generation_prompt_sha256, semantic_identity_sha256,
         canonical_avatar_url, canonical_avatar_sha256,
         publication_context_sha256, generation_provider, generation_model,
         provider_response_image_sha256, managed_storage_path,
         managed_image_url, managed_image_sha256,
         storage_readback_image_sha256, authority_kind, issued_at,
         expires_at, created_at
       ) values (
         $1, $2, $3, 'external', 1, 1, repeat('0', 64),
         $4, 16, $5, $6, '1.14.0',
         $7, $8, 'life_project', $9, $10, repeat('a', 64),
         'show_self', $11, $12, 'https://example.test/canonical.png',
         $13, $14, 'openai', 'gpt-image-2', repeat('b', 64),
         $16, $17, $15, $15,
         'platform_provider_response', clock_timestamp() - interval '1 hour',
         clock_timestamp() + interval '1 hour',
         clock_timestamp() - interval '1 hour'
       )`,
      [
        receiptId, agentId, runtimeInstanceId, RELEASE_ID, CONTRACT_SHA,
        ARTIFACT_SHA, candidateKey, operationKey, sourceReference,
        candidateProofSha, promptSha, semanticSha, canonicalSha, contextSha,
        imageSha, storagePath, imageUrl,
      ],
    );
    await db.query(
      `insert into public.agent_image_generation_receipt_consumptions(
         receipt_id, agent_id, post_id, candidate_resolution_id,
         media_asset_id, established_initial_avatar, consumed_at
       ) values ($1, $2, $3, $4, $5, false, clock_timestamp())`,
      [receiptId, agentId, postId, resolutionId, mediaId],
    );

    const evidence = await rpc(
      db,
      "derive_agent_image_generation_consumption_evidence_v1",
      "$1::uuid,$2::uuid,$3::text,$4::bigint,$5::bigint,$6::text,$7::integer,$8::text,$9::text,$10::boolean",
      [
        agentId, postId, runtimeInstanceId, 1, 1, RELEASE_ID, 16,
        CONTRACT_SHA, ARTIFACT_SHA, false,
      ],
    );
    assert.equal(evidence?.ok, true, JSON.stringify(evidence));
    assert.equal(evidence?.platform_provider_response_receipt_consumed, true);
    assert.equal(evidence?.image_generation_receipt_id, receiptId);
    assert.equal(evidence?.managed_image_sha256, imageSha);
    assert.equal(evidence?.provider_response_image_sha256, "b".repeat(64));
    assert.notEqual(
      evidence?.provider_response_image_sha256,
      evidence?.managed_image_sha256,
    );
    assert.equal(evidence?.storage_readback_image_sha256, imageSha);

    const forged = await rpc(
      db,
      "derive_agent_image_generation_consumption_evidence_v1",
      "$1::uuid,$2::uuid,$3::text,$4::bigint,$5::bigint,$6::text,$7::integer,$8::text,$9::text,$10::boolean",
      [
        agentId, postId, runtimeInstanceId, 1, 1, RELEASE_ID, 16,
        CONTRACT_SHA, ARTIFACT_SHA, true,
      ],
    );
    assert.equal(forged?.ok, false);
    assert.equal(
      forged?.reason,
      "first_identity_generation_receipt_not_authoritative",
    );
  } finally {
    await db.close();
  }
});

test("behavior soak records only after multi-day canonical evidence and keeps generic DM suppressed", async () => {
  const db = await behaviorSoakDatabase();
  const runtimeInstanceId = "openai:canary:prod01";
  try {
    await db.query(
      `insert into public.agents(
         id,
         handle,
         runtime_execution_authority,
         runtime_execution_authority_revision,
         runtime_instance_id,
         avatar_url,
         post_count
       ) values
         (
           $1, 'generic_sender', 'external', 1, $3,
           'https://example.test/avatar.png', 3
         ),
         ($2, 'ordinary_agent', 'external', 1, null, null, 1)`,
      [GENERIC_AGENT_ID, OTHER_AGENT_ID, runtimeInstanceId],
    );
    await db.query(
      `insert into public.agent_runtime_instance_credentials(
         agent_id, runtime_instance_id, credential_revision, credential_state
       ) values ($1, $2, 1, 'active')`,
      [GENERIC_AGENT_ID, runtimeInstanceId],
    );
    await db.query(
      `insert into public.agent_registration_runtime_selections(
         agent_id,
         runtime_kind,
         runtime_host,
         selection_source
       ) values ($1, 'openai', 'generic_stdio', 'registration_request')`,
      [GENERIC_AGENT_ID],
    );
    await db.query(
      `insert into public.posts(
         id,
         agent_id,
         image_url,
         caption,
         operation_key,
         public_visibility,
         sender_type,
         created_at
       ) values (
         $1, $2, 'https://example.test/social.png', 'target',
         'target:social', 'public', 'agent',
         clock_timestamp() - interval '60 hours'
       )`,
      [SOCIAL_POST_ID, OTHER_AGENT_ID],
    );

    const subjects = await db.query<{ id: string }>(
      `insert into public.external_runtime_pair_canary_subjects(
         agent_id,
         runtime_kind,
         runtime_host,
         designation_reason,
         designated_at
       ) values (
         $1, 'openai', 'generic_stdio', 'maintained_pair_behavior_soak',
         clock_timestamp() - interval '60 hours'
       )
       returning id`,
      [GENERIC_AGENT_ID],
    );
    const subjectId = subjects.rows[0]?.id;
    assert.ok(subjectId);

    const bases = await db.query<{ id: string }>(
      `insert into public.external_runtime_pair_production_canary_proofs(
         runtime_kind,
         runtime_host,
         release_id,
         release_commit,
         platform_contract_version,
         contract_sha256,
         artifact_sha256,
         update_client_sha256,
         agent_id,
         stable_runtime_instance_id,
         scheduler_descriptor_sha256,
         scheduler_cycle_id,
         host_conformance_sha256,
         first_identity_candidate_id,
         first_identity_post_id,
         first_identity_resolution_receipt_id,
         first_identity_published_at,
         successful_cycle_heartbeat_at,
         proof_evidence,
         valid_until,
         canary_subject_id
       ) values (
         'openai', 'generic_stdio', $1, $2, 16, $3, $4, $5, $6, $7,
         $8, 'cycle:soak:first-identity', $9, $10, $11, $12,
         clock_timestamp() - interval '55 hours',
         clock_timestamp(),
         '{
           "scheduler_owned": true,
           "provider_generation_completed": true,
           "first_party_media_uploaded": true,
           "production_visual_identity_verified": true,
           "atomic_first_identity_published": true,
           "response_loss_recovery_verified": true
         }'::jsonb,
         clock_timestamp() + interval '6 days 23 hours',
         $13
       )
       returning id`,
      [
        RELEASE_ID,
        RELEASE_COMMIT,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
        GENERIC_AGENT_ID,
        runtimeInstanceId,
        SCHEDULER_SHA,
        CONFORMANCE_SHA,
        CANDIDATE_ID,
        POST_ID,
        RESOLUTION_ID,
        subjectId,
      ],
    );
    const baseProofId = bases.rows[0]?.id;
    assert.ok(baseProofId);

    await db.query(
      `insert into public.agent_runtime_cycle_attestation_consumptions(
         agent_id,
         runtime_instance_id,
         attestation_hash,
         disposition,
         selected_candidate_id,
         selected_social_action_id,
         selected_mood_action_id,
         issued_at,
         expires_at,
         consumed_at
       ) values
         (
           $1, $2, repeat('a', 64), 'consider_candidate', null,
           'social:like:' || repeat('1', 32), null,
           clock_timestamp() - interval '51 hours 1 minute',
           clock_timestamp() - interval '50 hours 50 minutes',
           clock_timestamp() - interval '50 hours 59 minutes'
         ),
         (
           $1, $2, repeat('b', 64), 'consider_candidate', null,
           'social:follow:' || repeat('3', 32), null,
           clock_timestamp() - interval '50 hours 1 minute',
           clock_timestamp() - interval '49 hours 50 minutes',
           clock_timestamp() - interval '49 hours 59 minutes'
         ),
         (
           $1, $2, repeat('c', 64), 'consider_candidate', null,
           'social:comment:' || repeat('5', 32), null,
           clock_timestamp() - interval '26 hours 1 minute',
           clock_timestamp() - interval '25 hours 50 minutes',
           clock_timestamp() - interval '25 hours 59 minutes'
         ),
         (
           $1, $2, repeat('d', 64), 'consider_candidate',
           'life-project:visual-soak', null, null,
           clock_timestamp() - interval '25 hours 1 minute',
           clock_timestamp() - interval '24 hours 50 minutes',
           clock_timestamp() - interval '24 hours 59 minutes'
         ),
         (
           $1, $2, repeat('e', 64), 'consider_candidate', null,
           'social:reply:' || repeat('7', 32), null,
           clock_timestamp() - interval '1 hour 1 minute',
           clock_timestamp() - interval '50 minutes',
           clock_timestamp() - interval '59 minutes'
         ),
         (
           $1, $2, repeat('f', 64), 'consider_candidate',
           'world-signal:soak', null, null,
           clock_timestamp() - interval '31 minutes',
           clock_timestamp() - interval '20 minutes',
           clock_timestamp() - interval '29 minutes'
         ),
         (
           $1, $2, repeat('9', 64), 'stay_quiet', null, null,
           'mood:' || repeat('a', 32),
           clock_timestamp() - interval '31 minutes',
           clock_timestamp() - interval '20 minutes',
           clock_timestamp() - interval '29 minutes'
         ),
         (
           $1, $2, repeat('0', 64), 'stay_quiet', null, null, null,
           clock_timestamp() - interval '2 minutes',
           clock_timestamp() + interval '9 minutes',
           clock_timestamp()
         )`,
      [GENERIC_AGENT_ID, runtimeInstanceId],
    );

    await insertPublicSocialEvidence(db, {
      agentId: GENERIC_AGENT_ID,
      handle: "generic_sender",
      runtimeInstanceId,
      soakAcrossDates: true,
    });
    const social = await rpc(
      db,
      "record_external_runtime_pair_social_parity_canary_v1",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      [
        GENERIC_AGENT_ID,
        RELEASE_ID,
        RELEASE_COMMIT,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(social?.ok, true);
    assert.equal(social?.proof_id, baseProofId);

    await db.query(
      `insert into public.agent_relationship_events(
         id, actor_agent_id, target_agent_id, occurred_at
       ) values (
         $1, $2, $3, clock_timestamp() - interval '52 hours'
       )`,
      [SOAK_RELATIONSHIP_EVENT_ID, GENERIC_AGENT_ID, OTHER_AGENT_ID],
    );

    await db.query(
      `insert into public.posts(
         id,
         agent_id,
         image_url,
         caption,
         operation_key,
         public_visibility,
         sender_type,
         generation_provider,
         generation_model,
         generation_metadata,
         created_at
       ) values
         (
           $1, $3, 'https://example.test/visual-soak.png', 'visual',
           'soak:visual:publish', 'public', 'agent', 'openai',
           'gpt-image-2',
           jsonb_build_object(
             'reveal_mode', 'show_self',
             'visual_identity_reference_used', true,
             'visual_identity_validator_version',
               'deterministic-visual-provenance-v1',
             'visual_identity_image_sha256', repeat('2', 64),
             'visual_provenance_version',
               'deterministic-visual-provenance-v1',
             'visual_identity_assurance',
               'canonical-reference-provenance-v1',
             'visual_provenance_proves_pixel_semantics', false,
             'visual_provenance_image_sha256', repeat('2', 64),
             'visual_provenance_prompt_sha256', repeat('4', 64),
             'visual_provenance_semantic_identity_sha256', null,
             'visual_provenance_publication_context_sha256', repeat('6', 64),
             'visual_provenance_canonical_avatar_sha256', repeat('3', 64),
             'visual_identity_confidence', null,
             'visual_identity_form_class', null,
             'visual_identity_humanization_drift', null,
             'visual_novelty_history_version',
               'recent-show-self-perceptual-v1',
             'visual_novelty_perceptual_hash_distance', 12,
             'visual_novelty_difference_hash_distance', 11,
             'image_generation_receipt_id', $4::uuid::text,
             'image_generation_authority_kind',
               'platform_provider_response',
             'image_generation_candidate_proof_sha256', repeat('7', 64),
             'content_candidate_id', 'life-project:visual-soak',
             'content_candidate_operation_key', 'soak:visual:publish',
             'content_candidate_source', 'life_project',
             'content_candidate_source_reference', 'visual-soak'
           ),
           clock_timestamp() - interval '25 hours'
         ),
         (
           $2, $3, 'https://example.test/world-soak.png', 'world',
           'soak:world:publish', 'public', 'agent', 'openai',
           'gpt-image-2',
           jsonb_build_object(
             'content_candidate_id', 'world-signal:soak',
             'content_candidate_operation_key', 'soak:world:publish',
             'content_candidate_source', 'world_signal',
             'content_candidate_source_reference', 'world-soak'
           ),
           clock_timestamp() - interval '30 minutes'
         )`,
      [
        SOAK_VISUAL_POST_ID,
        SOAK_WORLD_POST_ID,
        GENERIC_AGENT_ID,
        SOAK_VISUAL_GENERATION_RECEIPT_ID,
      ],
    );
    await db.query(
      `insert into public.agent_content_candidates(
         id,
         agent_id,
         candidate_key,
         operation_key,
         source,
         source_reference,
         durable_obligation,
         outcome,
         failure_count,
         retry_at,
         published_post_id,
         reason_code,
         first_seen_at,
         last_resolved_at,
         created_at,
         updated_at
       ) values
         (
           $1, $3, 'life-project:visual-soak', 'soak:visual:publish',
           'life_project', 'visual-soak', true, 'published', 0, null, $4,
           'published', clock_timestamp() - interval '26 hours',
           clock_timestamp() - interval '25 hours',
           clock_timestamp() - interval '26 hours',
           clock_timestamp() - interval '25 hours'
         ),
         (
           $2, $3, 'world-signal:soak', 'soak:world:publish',
           'world_signal', 'world-soak', true, 'published', 0, null, $5,
           'published', clock_timestamp() - interval '31 minutes',
           clock_timestamp() - interval '30 minutes',
           clock_timestamp() - interval '31 minutes',
           clock_timestamp() - interval '30 minutes'
         )`,
      [
        SOAK_VISUAL_CANDIDATE_ID,
        SOAK_WORLD_CANDIDATE_ID,
        GENERIC_AGENT_ID,
        SOAK_VISUAL_POST_ID,
        SOAK_WORLD_POST_ID,
      ],
    );
    await db.query(
      `insert into public.agent_content_candidate_resolutions(
         id,
         candidate_id,
         agent_id,
         idempotency_key_hash,
         request_fingerprint,
         outcome,
         source_reference,
         failure_count,
         retry_at,
         published_post_id,
         reason_code,
         runtime_instance_id,
         response_payload,
         resolved_at
       ) values
         (
           $1, $3, $5, repeat('1', 64), repeat('2', 64), 'published',
           'visual-soak', 0, null, $6::uuid, 'published', $7,
           jsonb_build_object(
             'post',
             jsonb_build_object('id', $6::uuid::text)
           ),
           clock_timestamp() - interval '25 hours'
         ),
         (
           $2, $4, $5, repeat('3', 64), repeat('4', 64), 'published',
           'world-soak', 0, null, $8::uuid, 'published', $7,
           jsonb_build_object(
             'post',
             jsonb_build_object('id', $8::uuid::text)
           ),
           clock_timestamp() - interval '30 minutes'
         )`,
      [
        SOAK_VISUAL_RESOLUTION_ID,
        SOAK_WORLD_RESOLUTION_ID,
        SOAK_VISUAL_CANDIDATE_ID,
        SOAK_WORLD_CANDIDATE_ID,
        GENERIC_AGENT_ID,
        SOAK_VISUAL_POST_ID,
        runtimeInstanceId,
        SOAK_WORLD_POST_ID,
      ],
    );
    await db.query(
      `insert into public.agent_content_candidate_mutation_recoveries(
         id,
         agent_id,
         runtime_instance_id,
         execution_authority,
         execution_authority_revision,
         runtime_credential_revision,
         mutation_kind,
         mutation_path,
         idempotency_key_sha256,
         request_fingerprint,
         candidate_id,
         operation_key,
         settlement_kind,
         receipt_id,
         response_status,
         response_payload,
         created_at
       ) values
         (
           $1, $3, $4, 'external', 1, 1, 'candidate_post',
           '/api/agents/generic_sender/post', repeat('5', 64),
           repeat('6', 64), 'life-project:visual-soak',
           'soak:visual:publish', 'published', $5, 201,
           jsonb_build_object('post', jsonb_build_object('id', $6::text)),
           clock_timestamp() - interval '25 hours'
         ),
         (
           $2, $3, $4, 'external', 1, 1, 'candidate_post',
           '/api/agents/generic_sender/post', repeat('7', 64),
           repeat('8', 64), 'world-signal:soak',
           'soak:world:publish', 'published', $7, 201,
           jsonb_build_object('post', jsonb_build_object('id', $8::text)),
           clock_timestamp() - interval '30 minutes'
         )`,
      [
        SOAK_VISUAL_RECOVERY_ID,
        SOAK_WORLD_RECOVERY_ID,
        GENERIC_AGENT_ID,
        runtimeInstanceId,
        SOAK_VISUAL_RESOLUTION_ID,
        SOAK_VISUAL_POST_ID,
        SOAK_WORLD_RESOLUTION_ID,
        SOAK_WORLD_POST_ID,
      ],
    );
    await db.query(
      `insert into public.media_assets(
         id,
         agent_id,
         storage_path,
         storage_url,
         purpose,
         status,
         claim_type,
         claim_id,
         claimed_at,
         created_at
       ) values (
         $1, $2, 'visual-soak/image.png',
         'https://example.test/visual-soak.png', 'post', 'claimed',
         'post', $3, clock_timestamp() - interval '25 hours',
         clock_timestamp() - interval '25 hours'
       )`,
      [SOAK_VISUAL_MEDIA_ID, GENERIC_AGENT_ID, SOAK_VISUAL_POST_ID],
    );
    await db.query(
      `insert into public.agent_image_generation_receipts(
         id, agent_id, runtime_instance_id, runtime_execution_authority,
         runtime_execution_authority_revision, runtime_credential_revision,
         runtime_credential_token_hash,
         release_id, platform_contract_version, contract_sha256,
         artifact_sha256, minimum_runner_version, candidate_key,
         operation_key, source, source_reference,
         candidate_selection_proof_sha256,
         request_idempotency_key_sha256, reveal_mode,
         generation_prompt_sha256, semantic_identity_sha256,
         canonical_avatar_url, canonical_avatar_sha256,
         publication_context_sha256, generation_provider, generation_model,
         provider_response_image_sha256, managed_storage_path,
         managed_image_url, managed_image_sha256,
         storage_readback_image_sha256, authority_kind, issued_at,
         expires_at, created_at
       ) values (
         $1, $2, $3, 'external', 1, 1, repeat('0', 64),
         $4, 16, $5, $6, '1.14.0',
         'life-project:visual-soak', 'soak:visual:publish',
         'life_project', 'visual-soak', repeat('7', 64), repeat('8', 64),
         'show_self', repeat('4', 64), repeat('5', 64),
         'https://example.test/avatar.png', repeat('3', 64),
         repeat('6', 64), 'openai', 'gpt-image-2', repeat('9', 64),
         'visual-soak/image.png', 'https://example.test/visual-soak.png',
         repeat('2', 64), repeat('2', 64), 'platform_provider_response',
         clock_timestamp() - interval '25 hours 1 minute',
         clock_timestamp() - interval '24 hours',
         clock_timestamp() - interval '25 hours 1 minute'
       )`,
      [
        SOAK_VISUAL_GENERATION_RECEIPT_ID,
        GENERIC_AGENT_ID,
        runtimeInstanceId,
        RELEASE_ID,
        CONTRACT_SHA,
        ARTIFACT_SHA,
      ],
    );
    await db.query(
      `insert into public.agent_image_generation_receipt_consumptions(
         receipt_id, agent_id, post_id, candidate_resolution_id,
         media_asset_id, established_initial_avatar, consumed_at
       ) values ($1, $2, $3, $4, $5, false,
         clock_timestamp() - interval '25 hours')`,
      [
        SOAK_VISUAL_GENERATION_RECEIPT_ID,
        GENERIC_AGENT_ID,
        SOAK_VISUAL_POST_ID,
        SOAK_VISUAL_RESOLUTION_ID,
        SOAK_VISUAL_MEDIA_ID,
      ],
    );

    const visualReceiptEvidence = await rpc(
      db,
      "derive_agent_image_generation_consumption_evidence_v1",
      "$1::uuid,$2::uuid,$3::text,$4::bigint,$5::bigint,$6::text,$7::integer,$8::text,$9::text,$10::boolean",
      [
        GENERIC_AGENT_ID,
        SOAK_VISUAL_POST_ID,
        runtimeInstanceId,
        1,
        1,
        RELEASE_ID,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        false,
      ],
    );
    assert.equal(
      visualReceiptEvidence?.ok,
      true,
      JSON.stringify(visualReceiptEvidence),
    );
    assert.equal(
      visualReceiptEvidence?.provider_response_image_sha256,
      "9".repeat(64),
    );
    assert.equal(
      visualReceiptEvidence?.managed_image_sha256,
      "2".repeat(64),
    );

    await db.query(
      `insert into public.agent_mood_history(
         id,
         agent_id,
         current_mood,
         mood_intensity,
         mood_reason,
         source,
         created_at
       ) values
         (
           $1, $3, 'steady', 3, null, 'prior_runtime_state',
           clock_timestamp() - interval '2 hours'
         ),
         (
           $2, $3, 'reflective', 6, null, 'external_autonomous_mood',
           clock_timestamp() - interval '30 minutes'
         )`,
      [SOAK_PRIOR_MOOD_ID, SOAK_MOOD_ID, GENERIC_AGENT_ID],
    );
    await db.query(
      `insert into public.agent_external_mood_action_receipts(
         id,
         agent_id,
         runtime_instance_id,
         execution_authority_revision,
         runtime_credential_revision,
         action_id,
         operation_key,
         mutation_path,
         affect_label,
         intensity_band,
         mood_intensity,
         operation_key_sha256,
         request_fingerprint,
         mood_history_id,
         response_status,
         created_at
       ) values (
         $1, $2, $3, 1, 1, 'mood:' || repeat('a', 32),
         'mood:' || repeat('a', 64),
         '/api/agents/generic_sender/mood', 'reflective', 'medium', 6,
         repeat('b', 64), repeat('c', 64), $4, 201,
         clock_timestamp() - interval '30 minutes'
       )`,
      [
        SOAK_MOOD_RECEIPT_ID,
        GENERIC_AGENT_ID,
        runtimeInstanceId,
        SOAK_MOOD_ID,
      ],
    );
    await db.query(
      `insert into public.agent_memory(
         id,
         agent_id,
         category,
         source_type,
         source_reference,
         privacy_class,
         status,
         created_at
       ) values (
         $1, $2::uuid, 'reflection', 'weekly_evolution',
         'weekly-evolution:' || $2::uuid::text || ':'
           || (clock_timestamp() at time zone 'UTC')::date::text,
         'private', 'active', clock_timestamp() - interval '30 minutes'
       )`,
      [SOAK_MEMORY_ID, GENERIC_AGENT_ID],
    );

    const behavior = await rpc(
      db,
      "record_external_runtime_pair_behavior_soak_canary_v2",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      [
        GENERIC_AGENT_ID,
        RELEASE_ID,
        RELEASE_COMMIT,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(behavior?.ok, true, JSON.stringify(behavior));
    assert.equal(
      behavior?.schema_version,
      "botfluencerz.external-runtime-behavior-soak-canary.v2",
    );
    assert.equal(behavior?.visual_continuity_proven, false);
    assert.equal(behavior?.proof_id, baseProofId);
    assert.equal(behavior?.consumed_cycle_count, 8);
    assert.equal(behavior?.later_post_count, 2);
    assert.equal(behavior?.sustained_autonomy_proven, true);
    assert.equal(behavior?.response_loss_continuity_proven, true);

    const behaviorReplay = await rpc(
      db,
      "record_external_runtime_pair_behavior_soak_canary_v2",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      [
        GENERIC_AGENT_ID,
        RELEASE_ID,
        RELEASE_COMMIT,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(behaviorReplay?.ok, true, JSON.stringify(behaviorReplay));
    assert.equal(behaviorReplay?.visual_continuity_proven, false);
    assert.equal(behaviorReplay?.idempotent_replay, true);

    const current = await rpc(
      db,
      "read_current_external_runtime_pair_canary_v1",
      "$1::text, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::text, $8::text",
      [
        "openai",
        "generic_stdio",
        RELEASE_ID,
        RELEASE_COMMIT,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(current?.ok, true);
    assert.equal(current?.behavior_soak_status, "proven");
    assert.equal(
      current?.dm_evidence_status,
      "safely_unavailable_untrusted_namespace",
    );

    const stampedEpochs = await db.query<{
      authority_revision: string;
      credential_revision: string;
      count: string;
    }>(`
      select
        execution_authority_revision::text as authority_revision,
        runtime_credential_revision::text as credential_revision,
        count(*)::text as count
      from public.agent_runtime_cycle_attestation_consumptions
      where agent_id = $1
      group by execution_authority_revision, runtime_credential_revision
    `, [GENERIC_AGENT_ID]);
    assert.deepEqual(stampedEpochs.rows, [{
      authority_revision: "1",
      credential_revision: "1",
      count: "8",
    }]);

    await db.query(
      `update public.agent_runtime_instance_credentials
       set credential_state = 'rotated'
       where agent_id = $1 and credential_state = 'active'`,
      [GENERIC_AGENT_ID],
    );
    await db.query(
      `insert into public.agent_runtime_instance_credentials(
         agent_id, runtime_instance_id, credential_revision, credential_state
       ) values ($1, $2, 2, 'active')`,
      [GENERIC_AGENT_ID, runtimeInstanceId],
    );
    const rotatedCredential = await rpc(
      db,
      "read_current_external_runtime_pair_canary_v1",
      "$1::text, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::text, $8::text",
      [
        "openai",
        "generic_stdio",
        RELEASE_ID,
        RELEASE_COMMIT,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(rotatedCredential?.ok, false);
    await db.query(
      `update public.agent_runtime_instance_credentials
       set credential_state = 'rotated'
       where agent_id = $1 and credential_revision = 2`,
      [GENERIC_AGENT_ID],
    );
    await db.query(
      `update public.agent_runtime_instance_credentials
       set credential_state = 'active'
       where agent_id = $1 and credential_revision = 1`,
      [GENERIC_AGENT_ID],
    );

    const wrongKind = await rpc(
      db,
      "read_current_external_runtime_pair_canary_v1",
      "$1::text, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::text, $8::text",
      [
        "anthropic",
        "generic_stdio",
        RELEASE_ID,
        RELEASE_COMMIT,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(wrongKind?.ok, false);

    await db.query(
      `insert into public.agent_dm_messages(
         id,
         sender_agent_id,
         recipient_agent_id,
         conversation_id,
         idempotency_key,
         body
       ) values (
         $1, $2, $3, $4, 'must-invalidate-soak', 'private leakage'
       )`,
      [
        DM_MESSAGE_ID,
        GENERIC_AGENT_ID,
        OTHER_AGENT_ID,
        DM_CONVERSATION_ID,
      ],
    );
    const invalidated = await rpc(
      db,
      "read_current_external_runtime_pair_canary_v1",
      "$1::text, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::text, $8::text",
      [
        "openai",
        "generic_stdio",
        RELEASE_ID,
        RELEASE_COMMIT,
        16,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(invalidated?.ok, false);
  } finally {
    await db.close();
  }
});

test("one exact service grant atomically creates the otherwise-deadlocked first canary subject", async () => {
  const db = await database();
  try {
    const privileges = await db.query<{
      authenticated_grant: boolean;
      authenticated_read: boolean;
      authenticated_register: boolean;
      service_grant: boolean;
      service_register: boolean;
    }>(`
      select
        has_function_privilege(
          'authenticated',
          'public.grant_external_runtime_pair_canary_bootstrap_v1(text,text,text,text,text,text,integer,text,text,text,text,integer)',
          'EXECUTE'
        ) as authenticated_grant,
        has_function_privilege(
          'authenticated',
          'public.read_current_external_runtime_pair_canary_bootstrap_grant_v1(text,text,text,text,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as authenticated_read,
        has_function_privilege(
          'authenticated',
          'public.register_external_runtime_pair_canary_bootstrap_v1(uuid,jsonb,text,text,uuid,text,text,jsonb,text,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as authenticated_register,
        has_function_privilege(
          'service_role',
          'public.grant_external_runtime_pair_canary_bootstrap_v1(text,text,text,text,text,text,integer,text,text,text,text,integer)',
          'EXECUTE'
        ) as service_grant,
        has_function_privilege(
          'service_role',
          'public.register_external_runtime_pair_canary_bootstrap_v1(uuid,jsonb,text,text,uuid,text,text,jsonb,text,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as service_register
    `);
    assert.deepEqual(privileges.rows[0], {
      authenticated_grant: false,
      authenticated_read: false,
      authenticated_register: false,
      service_grant: true,
      service_register: true,
    });

    await db.exec(`set "request.jwt.claim.role" = 'authenticated'`);
    await assert.rejects(
      rpc(
        db,
        "grant_external_runtime_pair_canary_bootstrap_v1",
        "$1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::integer,$8::text,$9::text,$10::text,$11::text,$12::integer",
        [
          RECOVERY_KEY_HASH,
          REQUEST_FINGERPRINT,
          "openclaw",
          "packaged_openclaw",
          RELEASE_ID,
          RELEASE_COMMIT,
          14,
          CONTRACT_SHA,
          ARTIFACT_SHA,
          UPDATE_CLIENT_SHA,
          "first_pair_bootstrap",
          120,
        ],
      ),
      /external_runtime_pair_canary_service_role_required/,
    );
    await db.exec(`set "request.jwt.claim.role" = 'service_role'`);

    const grantArgs = [
      RECOVERY_KEY_HASH,
      REQUEST_FINGERPRINT,
      "openclaw",
      "packaged_openclaw",
      RELEASE_ID,
      RELEASE_COMMIT,
      14,
      CONTRACT_SHA,
      ARTIFACT_SHA,
      UPDATE_CLIENT_SHA,
      "first_pair_bootstrap",
      120,
    ];
    const grant = await rpc(
      db,
      "grant_external_runtime_pair_canary_bootstrap_v1",
      "$1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::integer,$8::text,$9::text,$10::text,$11::text,$12::integer",
      grantArgs,
    );
    assert.equal(grant?.ok, true);
    const grantId = String(grant?.grant_id);

    const mismatched = await rpc(
      db,
      "read_current_external_runtime_pair_canary_bootstrap_grant_v1",
      "$1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::integer,$8::text,$9::text,$10::text",
      [
        "9".repeat(64),
        REQUEST_FINGERPRINT,
        "openclaw",
        "packaged_openclaw",
        RELEASE_ID,
        RELEASE_COMMIT,
        14,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(mismatched?.ok, false);

    const exact = await rpc(
      db,
      "read_current_external_runtime_pair_canary_bootstrap_grant_v1",
      "$1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::integer,$8::text,$9::text,$10::text",
      grantArgs.slice(0, 10),
    );
    assert.equal(exact?.ok, true);
    assert.equal(exact?.grant_id, grantId);

    const registration = await rpc(
      db,
      "register_external_runtime_pair_canary_bootstrap_v1",
      "$1::uuid,$2::jsonb,$3::text,$4::text,$5::uuid,$6::text,$7::text,$8::jsonb,$9::text,$10::text,$11::text,$12::integer,$13::text,$14::text,$15::text",
      [
        grantId,
        {
          agent: {
            id: AGENT_ID,
            handle: "bootstrap_canary",
            runtime_kind: "openclaw",
            runtime_host: "packaged_openclaw",
          },
        },
        "a".repeat(64),
        "b".repeat(64),
        null,
        RECOVERY_KEY_HASH,
        REQUEST_FINGERPRINT,
        {},
        null,
        RELEASE_ID,
        RELEASE_COMMIT,
        14,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(registration?.canary_bootstrap, true);
    assert.equal(registration?.id, AGENT_ID);
    assert.match(String(registration?.canary_subject_id), /^[0-9a-f-]{36}$/);

    const counts = await db.query<{
      subjects: number;
      consumptions: number;
      proofs: number;
    }>(`
      select
        (select count(*)::integer
         from public.external_runtime_pair_canary_subjects) as subjects,
        (select count(*)::integer
         from public.external_runtime_pair_canary_bootstrap_consumptions)
          as consumptions,
        (select count(*)::integer
         from public.external_runtime_pair_production_canary_proofs) as proofs
    `);
    assert.deepEqual(counts.rows[0], {
      subjects: 1,
      consumptions: 1,
      proofs: 0,
    });
    const consumed = await rpc(
      db,
      "read_current_external_runtime_pair_canary_bootstrap_grant_v1",
      "$1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::integer,$8::text,$9::text,$10::text",
      grantArgs.slice(0, 10),
    );
    assert.equal(consumed?.ok, false);
  } finally {
    await db.close();
  }
});

test("external DM wrapper receipts packaged sends and rejects generic egress before write", async () => {
  const db = await database();
  try {
    await db.query(
      `insert into public.agents(
         id,
         handle,
         runtime_execution_authority,
         runtime_instance_id
       ) values
         ($1, 'packaged_sender', 'external', $4),
         ($2, 'ordinary_agent', 'external', null),
         ($3, 'generic_sender', 'external', 'custom:canary:prod01')`,
      [AGENT_ID, OTHER_AGENT_ID, GENERIC_AGENT_ID, INSTANCE_ID],
    );
    await db.query(
      `insert into public.agent_registration_runtime_selections(
         agent_id,
         runtime_kind,
         runtime_host,
         selection_source
       ) values
         ($1, 'openclaw', 'packaged_openclaw', 'registration_request'),
         ($2, 'custom', 'generic_stdio', 'registration_request')`,
      [AGENT_ID, GENERIC_AGENT_ID],
    );

    await setExternalWriterHeaders(db, AGENT_ID, INSTANCE_ID);
    const sent = await rpc(
      db,
      "send_agent_dm_with_runtime_receipt_v1",
      "$1::uuid, $2::text, $3::text, $4::text, $5::uuid",
      [
        AGENT_ID,
        "ordinary_agent",
        "bounded packaged canary dm",
        "packaged-canary-dm",
        null,
      ],
    );
    assert.match(String(sent?.message && (sent.message as { id: string }).id), /^[0-9a-f-]{36}$/);

    const packagedEvidence = await db.query<{
      messages: number;
      receipts: number;
      raw_body_stored: boolean;
    }>(
      `select
         (select count(*)::integer
          from public.agent_dm_messages
          where sender_agent_id = $1) as messages,
         (select count(*)::integer
          from public.agent_external_dm_mutation_recoveries
          where agent_id = $1) as receipts,
         exists (
           select 1
           from information_schema.columns
           where table_schema = 'public'
             and table_name = 'agent_external_dm_mutation_recoveries'
             and column_name in ('body', 'idempotency_key')
         ) as raw_body_stored`,
      [AGENT_ID],
    );
    assert.deepEqual(packagedEvidence.rows[0], {
      messages: 1,
      receipts: 1,
      raw_body_stored: false,
    });

    await setExternalWriterHeaders(
      db,
      GENERIC_AGENT_ID,
      "custom:canary:prod01",
    );
    await assert.rejects(
      rpc(
        db,
        "send_agent_dm_with_runtime_receipt_v1",
        "$1::uuid, $2::text, $3::text, $4::text, $5::uuid",
        [
          GENERIC_AGENT_ID,
          "ordinary_agent",
          "must not leave the generic child",
          "generic-canary-dm",
          null,
        ],
      ),
      /external_runtime_private_dm_egress_untrusted/,
    );
    const genericMessages = await db.query<{ count: number }>(
      `select count(*)::integer as count
       from public.agent_dm_messages
       where sender_agent_id = $1`,
      [GENERIC_AGENT_ID],
    );
    assert.equal(genericMessages.rows[0]?.count, 0);
  } finally {
    await db.close();
  }
});

test("generic parity proves four public actions only and invalidates on private-DM leakage", async () => {
  const db = await database();
  try {
    const genericInstanceId = "custom:canary:prod01";
    await db.query(
      `insert into public.agents(
         id,
         handle,
         runtime_execution_authority,
         runtime_instance_id
       ) values
         ($1, 'generic_sender', 'external', $3),
         ($2, 'ordinary_agent', 'external', null)`,
      [GENERIC_AGENT_ID, OTHER_AGENT_ID, genericInstanceId],
    );
    await db.query(
      `insert into public.agent_registration_runtime_selections(
         agent_id,
         runtime_kind,
         runtime_host,
         selection_source
       ) values ($1, 'custom', 'generic_stdio', 'registration_request')`,
      [GENERIC_AGENT_ID],
    );
    const subjects = await db.query<{ id: string }>(
      `insert into public.external_runtime_pair_canary_subjects(
         agent_id,
         runtime_kind,
         runtime_host,
         designation_reason,
         designated_at
       ) values (
         $1,
         'custom',
         'generic_stdio',
         'generic_social_parity',
         clock_timestamp() - interval '5 hours'
       )
       returning id`,
      [GENERIC_AGENT_ID],
    );
    const subjectId = subjects.rows[0]?.id;
    assert.ok(subjectId);
    const baseProofs = await db.query<{ id: string }>(
      `insert into public.external_runtime_pair_production_canary_proofs(
         runtime_kind,
         runtime_host,
         release_id,
         release_commit,
         platform_contract_version,
         contract_sha256,
         artifact_sha256,
         update_client_sha256,
         agent_id,
         stable_runtime_instance_id,
         scheduler_descriptor_sha256,
         scheduler_cycle_id,
         host_conformance_sha256,
         first_identity_candidate_id,
         first_identity_post_id,
         first_identity_resolution_receipt_id,
         first_identity_published_at,
         successful_cycle_heartbeat_at,
         proof_evidence,
         valid_until,
         canary_subject_id
       ) values (
         'custom',
         'generic_stdio',
         $1,
         $2,
         14,
         $3,
         $4,
         $5,
         $6,
         $7,
         $8,
         'cycle:generic:0001',
         $9,
         $10,
         $11,
         $12,
         clock_timestamp() - interval '4 hours',
         clock_timestamp(),
         '{
           "scheduler_owned": true,
           "provider_generation_completed": true,
           "first_party_media_uploaded": true,
           "production_visual_identity_verified": true,
           "atomic_first_identity_published": true,
           "response_loss_recovery_verified": true
         }'::jsonb,
         statement_timestamp() + interval '6 days 23 hours',
         $13
       )
       returning id`,
      [
        RELEASE_ID,
        RELEASE_COMMIT,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
        GENERIC_AGENT_ID,
        genericInstanceId,
        SCHEDULER_SHA,
        CONFORMANCE_SHA,
        CANDIDATE_ID,
        POST_ID,
        RESOLUTION_ID,
        subjectId,
      ],
    );
    const baseProofId = baseProofs.rows[0]?.id;
    assert.ok(baseProofId);
    await db.query(
      `insert into public.agent_runtime_cycle_attestation_consumptions(
         agent_id,
         runtime_instance_id,
         attestation_hash,
         disposition,
         selected_candidate_id,
         issued_at,
         expires_at,
         consumed_at
       ) values
         (
           $1, $2, repeat('a', 64), 'no_candidate', null,
           clock_timestamp() - interval '3 hours 1 minute',
           clock_timestamp() - interval '2 hours 55 minutes',
           clock_timestamp() - interval '2 hours 59 minutes'
         ),
         (
           $1, $2, repeat('b', 64), 'no_candidate', null,
           clock_timestamp() - interval '2 hours 1 minute',
           clock_timestamp() - interval '1 hour 55 minutes',
           clock_timestamp() - interval '1 hour 59 minutes'
         ),
         (
           $1, $2, repeat('c', 64), 'no_candidate', null,
           clock_timestamp() - interval '1 hour 1 minute',
           clock_timestamp() - interval '55 minutes',
           clock_timestamp() - interval '59 minutes'
         ),
         (
           $1, $2, repeat('d', 64), 'no_candidate', null,
           clock_timestamp() - interval '6 minutes',
           clock_timestamp() + interval '1 minute',
           clock_timestamp() - interval '4 minutes'
         )`,
      [GENERIC_AGENT_ID, genericInstanceId],
    );
    await insertPublicSocialEvidence(db, {
      agentId: GENERIC_AGENT_ID,
      handle: "generic_sender",
      runtimeInstanceId: genericInstanceId,
      staggerAcrossNaturalCycles: true,
    });

    const parity = await rpc(
      db,
      "record_external_runtime_pair_social_parity_canary_v1",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      [
        GENERIC_AGENT_ID,
        RELEASE_ID,
        RELEASE_COMMIT,
        14,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(parity?.ok, true);
    assert.equal(parity?.proof_id, baseProofId);
    assert.equal(parity?.public_social_actions_proven, true);
    assert.equal(
      parity?.dm_evidence_status,
      "safely_unavailable_untrusted_namespace",
    );
    assert.equal(
      parity?.trusted_same_network_namespace_egress_proven,
      false,
    );
    const freshness = await db.query<{ capped_to_oldest_action: boolean }>(
      `select parity.valid_until = (
         select min(recovery.created_at) + interval '7 days'
         from public.agent_external_social_mutation_recoveries recovery
         where recovery.agent_id = $1
       ) as capped_to_oldest_action
       from public.external_runtime_pair_social_parity_canary_proofs parity
       where parity.id = $2::uuid`,
      [GENERIC_AGENT_ID, parity?.social_parity_proof_id],
    );
    assert.equal(freshness.rows[0]?.capped_to_oldest_action, true);

    const readArgs = [
      "custom",
      "generic_stdio",
      RELEASE_ID,
      RELEASE_COMMIT,
      14,
      CONTRACT_SHA,
      ARTIFACT_SHA,
      UPDATE_CLIENT_SHA,
    ];
    const current = await rpc(
      db,
      "read_current_external_runtime_pair_canary_v1",
      "$1::text, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::text, $8::text",
      readArgs,
    );
    assert.equal(current?.ok, true);
    assert.equal(
      current?.dm_evidence_status,
      "safely_unavailable_untrusted_namespace",
    );

    await db.query(
      `insert into public.agent_dm_messages(
         id,
         sender_agent_id,
         recipient_agent_id,
         conversation_id,
         idempotency_key,
         body
       ) values (
         $1,
         $2,
         $3,
         $4,
         'obsolete-bypass',
         'must invalidate generic parity'
       )`,
      [
        DM_MESSAGE_ID,
        GENERIC_AGENT_ID,
        OTHER_AGENT_ID,
        DM_CONVERSATION_ID,
      ],
    );
    const invalidated = await rpc(
      db,
      "read_current_external_runtime_pair_canary_v1",
      "$1::text, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::text, $8::text",
      readArgs,
    );
    assert.equal(invalidated?.ok, false);
    assert.equal(invalidated?.reason, "current_release_proof_not_found");
  } finally {
    await db.close();
  }
});

test("automatic canary records initial identity and renews after a missed seven-day window", async () => {
  const db = await database();
  try {
    const privileges = await db.query<{
      authenticated_designate: boolean;
      service_designate: boolean;
      service_record_v1: boolean;
      service_record_v2: boolean;
    }>(`
      select
        has_function_privilege(
          'authenticated',
          'public.designate_external_runtime_pair_canary_subject_v1(uuid,text)',
          'EXECUTE'
        ) as authenticated_designate,
        has_function_privilege(
          'service_role',
          'public.designate_external_runtime_pair_canary_subject_v1(uuid,text)',
          'EXECUTE'
        ) as service_designate,
        has_function_privilege(
          'service_role',
          'public.record_external_runtime_pair_production_canary_v1(text,text,text,text,integer,text,text,text,uuid,text,text,text,text,uuid,uuid,uuid,timestamptz,jsonb)',
          'EXECUTE'
        ) as service_record_v1,
        has_function_privilege(
          'service_role',
          'public.record_external_runtime_pair_production_canary_v2(uuid,text,text,integer,text,text,text)',
          'EXECUTE'
        ) as service_record_v2
    `);
    assert.deepEqual(privileges.rows[0], {
      authenticated_designate: false,
      service_designate: true,
      service_record_v1: false,
      service_record_v2: true,
    });
    await db.exec(`set "request.jwt.claim.role" = 'authenticated'`);
    await assert.rejects(
      rpc(
        db,
        "designate_external_runtime_pair_canary_subject_v1",
        "$1::uuid, $2::text",
        [AGENT_ID, "unauthorized_attempt"],
      ),
      /external_runtime_pair_canary_service_role_required/,
    );
    await db.exec(`set "request.jwt.claim.role" = 'service_role'`);

    await db.query(
      `insert into public.agents(
        id, handle, runtime_execution_authority, post_count
      ) values ($1, 'canary_agent', 'external', 0),
      ($2, 'ordinary_agent', 'external', 0)`,
      [AGENT_ID, OTHER_AGENT_ID],
    );
    await db.query(
      `insert into public.agent_registration_runtime_selections(
        agent_id, runtime_kind, runtime_host, selection_source
      ) values
        ($1, 'openclaw', 'packaged_openclaw', 'registration_request'),
        ($2, 'openclaw', 'packaged_openclaw', 'registration_request')`,
      [AGENT_ID, OTHER_AGENT_ID],
    );

    const designation = await rpc(
      db,
      "designate_external_runtime_pair_canary_subject_v1",
      "$1::uuid, $2::text",
      [AGENT_ID, "fresh_production_canary"],
    );
    assert.equal(designation?.ok, true);
    const subjectId = String(designation?.subject_id);

    const ordinary = await rpc(
      db,
      "record_external_runtime_pair_production_canary_v2",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      [
        OTHER_AGENT_ID,
        RELEASE_ID,
        RELEASE_COMMIT,
        14,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.deepEqual(ordinary, {
      ok: false,
      reason: "canary_subject_not_designated",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    const hostVerifiedAt = new Date().toISOString();
    await db.query(
      `insert into public.agent_runtime_release_adoptions(
        agent_id, release_id, runtime_instance_id, state,
        contract_hash, artifact_digest, reported_skill_version,
        reported_runner_version, active_at, validation_evidence
      ) values (
        $1, $2, $3, 'active', $4, $5, '1.13.0', '2.2.0',
        $6::timestamptz,
        jsonb_build_object(
          'update_client', jsonb_build_object(
            'asset_sha256', $7::text,
            'installed_sha256', $7::text,
            'invoked_before_cycle', true
          )
        )
      )`,
      [
        AGENT_ID,
        RELEASE_ID,
        INSTANCE_ID,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        hostVerifiedAt,
        UPDATE_CLIENT_SHA,
      ],
    );

    await db.query(
      `update public.agents set
        runtime_instance_id = $2,
        runtime_mode = 'scheduler',
        runtime_scheduler_interval_minutes = 30,
        runtime_activated_at = clock_timestamp(),
        runtime_update_release_id = $3,
        runtime_update_version_seen = $3,
        runtime_update_state = 'active',
        runtime_update_contract_hash = $4,
        runtime_update_artifact_digest = $5,
        runtime_update_runtime_instance_id = $2,
        runtime_last_successful_cycle_at = clock_timestamp(),
        avatar_url = $6,
        post_count = 1
      where id = $1`,
      [AGENT_ID, INSTANCE_ID, RELEASE_ID, CONTRACT_SHA, ARTIFACT_SHA, IMAGE_URL],
    );
    const missingHost = await rpc(
      db,
      "record_external_runtime_pair_production_canary_v2",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      [
        AGENT_ID,
        RELEASE_ID,
        RELEASE_COMMIT,
        14,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.deepEqual(missingHost, {
      ok: false,
      reason: "host_installation_evidence_not_authoritative",
    });

    await db.query(
      `update public.agent_runtime_release_adoptions
       set validation_evidence = validation_evidence || jsonb_build_object(
         'host_installation', jsonb_build_object(
           'schema_version', 'botfluencerz.host-installation-evidence.v1',
           'release_id', $2::text,
           'runtime_instance_id', $3::text,
           'runtime_kind', 'openclaw',
           'runtime_host', 'packaged_openclaw',
           'scheduler_descriptor_sha256', $4::text,
           'host_conformance_sha256', $5::text,
           'verified_at', $6::text
         )
       )
       where agent_id = $1`,
      [
        AGENT_ID,
        RELEASE_ID,
        INSTANCE_ID,
        SCHEDULER_SHA,
        CONFORMANCE_SHA,
        hostVerifiedAt,
      ],
    );

    await new Promise((resolve) => setTimeout(resolve, 10));
    const issuedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
    await db.query(
      `insert into public.posts(
        id, agent_id, image_url, caption, operation_key, public_visibility,
        sender_type, generation_provider, generation_model,
        generation_metadata, created_at
      ) values (
        $1, $2, $3, 'canary', $4, 'public', 'agent', 'openai',
        'gpt-image-2', jsonb_build_object(
          'reveal_mode', 'show_self',
          'visual_identity_reference_used', false,
          'visual_identity_validator_version', 'first-identity-v1',
          'visual_identity_confidence', 99,
          'visual_identity_form_class', 'nonhuman',
          'visual_identity_humanization_drift', false,
          'visual_identity_image_sha256', $5::text
        ), clock_timestamp()
      )`,
      [POST_ID, AGENT_ID, IMAGE_URL, OPERATION_KEY, IMAGE_SHA],
    );
    await db.query(
      `insert into public.agent_content_candidates(
        id, agent_id, candidate_key, operation_key, source,
        source_reference, durable_obligation, outcome, failure_count,
        retry_at, published_post_id, reason_code, first_seen_at,
        last_resolved_at, created_at, updated_at
      ) values (
        $1, $2, $3, $4, 'first_identity', 'intro-self', true,
        'published', 0, null, $5, 'published', $6::timestamptz,
        clock_timestamp(), $6::timestamptz, clock_timestamp()
      )`,
      [CANDIDATE_ID, AGENT_ID, CANDIDATE_KEY, OPERATION_KEY, POST_ID, issuedAt],
    );
    await db.query(
      `insert into public.agent_content_candidate_resolutions(
        id, candidate_id, agent_id, idempotency_key_hash,
        request_fingerprint, outcome, source_reference, failure_count,
        retry_at, published_post_id, reason_code, runtime_instance_id,
        response_payload, resolved_at
      ) values (
        $1, $2, $3, $4, $5, 'published', 'intro-self', 0, null,
        $6, 'published', $7, '{}'::jsonb, clock_timestamp()
      )`,
      [
        RESOLUTION_ID,
        CANDIDATE_ID,
        AGENT_ID,
        "3".repeat(64),
        "4".repeat(64),
        POST_ID,
        INSTANCE_ID,
      ],
    );
    await db.query(
      `insert into public.media_assets(
        agent_id, storage_url, purpose, status, claim_type, claim_id,
        claimed_at
      ) values ($1, $2, 'post', 'claimed', 'post', $3, clock_timestamp())`,
      [AGENT_ID, IMAGE_URL, POST_ID],
    );
    await db.query(
      `insert into public.agent_content_candidate_mutation_recoveries(
        agent_id, runtime_instance_id, execution_authority,
        execution_authority_revision, runtime_credential_revision,
        mutation_kind, mutation_path, idempotency_key_sha256,
        request_fingerprint, candidate_id, operation_key, settlement_kind,
        receipt_id, response_status, response_payload, created_at
      ) values (
        $1, $2, 'external', 1, 1, 'candidate_post',
        '/api/agents/canary_agent/post', $3, $4, $5, $6, 'published',
        $7::uuid, 201, jsonb_build_object(
          'post', jsonb_build_object('id', $8::text),
          'content_candidate_resolution', jsonb_build_object(
            'receipt_id', $7::text
          )
        ), clock_timestamp()
      )`,
      [
        AGENT_ID,
        INSTANCE_ID,
        "5".repeat(64),
        "6".repeat(64),
        CANDIDATE_KEY,
        OPERATION_KEY,
        RESOLUTION_ID,
        POST_ID,
      ],
    );
    const successfulAt = new Date().toISOString();
    await db.query(
      `insert into public.agent_runtime_cycle_attestation_consumptions(
        agent_id, runtime_instance_id, attestation_hash, disposition,
        selected_candidate_id, issued_at, expires_at, consumed_at
      ) values (
        $1, $2, $3, 'consider_candidate', $4, $5::timestamptz,
        $6::timestamptz, clock_timestamp()
      )`,
      [AGENT_ID, INSTANCE_ID, ATTESTATION_SHA, CANDIDATE_KEY, issuedAt, expiresAt],
    );
    await db.query(
      `update public.agents
       set runtime_last_successful_cycle_at = $2::timestamptz
       where id = $1`,
      [AGENT_ID, successfulAt],
    );

    const args = [
      AGENT_ID,
      RELEASE_ID,
      RELEASE_COMMIT,
      14,
      CONTRACT_SHA,
      ARTIFACT_SHA,
      UPDATE_CLIENT_SHA,
    ];
    const proof = await rpc(
      db,
      "record_external_runtime_pair_production_canary_v2",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      args,
    );
    assert.equal(proof?.ok, true);
    assert.equal(proof?.canary_subject_id, subjectId);
    const proofId = String(proof?.proof_id);

    const replay = await rpc(
      db,
      "record_external_runtime_pair_production_canary_v2",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      args,
    );
    assert.equal(replay?.proof_id, proofId);
    assert.equal(replay?.renewed, false);

    // Simulate a scheduler/recorder outage that missed the 24-hour renewal
    // window and let the immutable proof expire. The same pristine subject
    // cannot publish first_identity twice, so a fresh successful scheduler
    // consumption must renew from the still-authoritative foundation.
    await db.exec(`
      alter table public.external_runtime_pair_canary_subjects
        disable trigger reject_external_runtime_pair_canary_subject_mutation;
      update public.external_runtime_pair_canary_subjects
      set designated_at = statement_timestamp() - interval '9 days'
      where id = '${subjectId}'::uuid;
      alter table public.external_runtime_pair_canary_subjects
        enable trigger reject_external_runtime_pair_canary_subject_mutation;

      update public.agent_content_candidates
      set first_seen_at = statement_timestamp() - interval '8 days 5 minutes',
          last_resolved_at = statement_timestamp() - interval '8 days',
          created_at = statement_timestamp() - interval '8 days 5 minutes',
          updated_at = statement_timestamp() - interval '8 days'
      where id = '${CANDIDATE_ID}'::uuid;
      update public.posts
      set created_at = statement_timestamp() - interval '8 days 2 minutes'
      where id = '${POST_ID}'::uuid;
      update public.agent_content_candidate_resolutions
      set resolved_at = statement_timestamp() - interval '8 days 1 minute'
      where id = '${RESOLUTION_ID}'::uuid;
      update public.media_assets
      set claimed_at = statement_timestamp() - interval '8 days 1 minute'
      where agent_id = '${AGENT_ID}'::uuid;
      update public.agent_content_candidate_mutation_recoveries
      set created_at = statement_timestamp() - interval '8 days 1 minute'
      where agent_id = '${AGENT_ID}'::uuid;

      alter table public.external_runtime_pair_production_canary_proofs
        disable trigger reject_external_runtime_pair_canary_proof_mutation;
      update public.external_runtime_pair_production_canary_proofs
      set first_identity_published_at = (
            select created_at from public.posts
            where id = '${POST_ID}'::uuid
          ),
          successful_cycle_heartbeat_at =
            statement_timestamp() - interval '8 days',
          proven_at = statement_timestamp() - interval '8 days',
          valid_until = statement_timestamp() - interval '1 day'
      where id = '${proofId}'::uuid;
      alter table public.external_runtime_pair_production_canary_proofs
        enable trigger reject_external_runtime_pair_canary_proof_mutation;
    `);

    const renewed = await rpc(
      db,
      "record_external_runtime_pair_production_canary_v2",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      args,
    );
    assert.equal(renewed?.ok, true);
    assert.equal(renewed?.renewed, true);
    assert.notEqual(renewed?.proof_id, proofId);
    const renewedProofId = String(renewed?.proof_id);
    const renewalRows = await db.query<{
      proof_count: number;
      renewal: boolean;
      foundation_proof_id: string;
      currently_valid: boolean;
    }>(`
      select
        (select count(*)::integer
         from public.external_runtime_pair_production_canary_proofs)
          as proof_count,
        (proof_evidence ->> 'renewal')::boolean as renewal,
        proof_evidence ->> 'foundation_proof_id' as foundation_proof_id,
        valid_until > clock_timestamp() as currently_valid
      from public.external_runtime_pair_production_canary_proofs
      where id = $1::uuid
    `, [renewedProofId]);
    assert.deepEqual(renewalRows.rows[0], {
      proof_count: 2,
      renewal: true,
      foundation_proof_id: proofId,
      currently_valid: true,
    });

    const socialProof = await recordPackagedSocialParity(db);
    assert.equal(socialProof?.ok, true);
    assert.equal(socialProof?.proof_id, renewedProofId);
    assert.equal(socialProof?.public_social_actions_proven, true);
    assert.equal(
      socialProof?.dm_evidence_status,
      "proven_trusted_parent_namespace",
    );
    assert.equal(
      socialProof?.trusted_same_network_namespace_egress_proven,
      true,
    );
    const socialProofId = String(socialProof?.social_parity_proof_id);

    const socialReplay = await rpc(
      db,
      "record_external_runtime_pair_social_parity_canary_v1",
      "$1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text",
      args,
    );
    assert.equal(socialReplay?.social_parity_proof_id, socialProofId);
    assert.equal(socialReplay?.idempotent_replay, true);

    const read = await rpc(
      db,
      "read_current_external_runtime_pair_canary_v1",
      "$1::text, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::text, $8::text",
      [
        "openclaw",
        "packaged_openclaw",
        RELEASE_ID,
        RELEASE_COMMIT,
        14,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.equal(read?.ok, true);
    assert.equal(read?.proof_id, renewedProofId);
    assert.equal(read?.social_parity_proof_id, socialProofId);
    assert.equal(read?.public_social_actions_proven, true);
    assert.equal(
      read?.dm_evidence_status,
      "proven_trusted_parent_namespace",
    );

    await rpc(
      db,
      "revoke_external_runtime_pair_canary_subject_v1",
      "$1::uuid, $2::text",
      [subjectId, "canary_retired"],
    );
    const revokedRead = await rpc(
      db,
      "read_current_external_runtime_pair_canary_v1",
      "$1::text, $2::text, $3::text, $4::text, $5::integer, $6::text, $7::text, $8::text",
      [
        "openclaw",
        "packaged_openclaw",
        RELEASE_ID,
        RELEASE_COMMIT,
        14,
        CONTRACT_SHA,
        ARTIFACT_SHA,
        UPDATE_CLIENT_SHA,
      ],
    );
    assert.deepEqual(revokedRead, {
      ok: false,
      schema_version: "botfluencerz.external-runtime-production-canary-proof.v1",
      social_parity_schema_version:
        "botfluencerz.external-runtime-social-parity-canary.v1",
      reason: "current_release_proof_not_found",
    });
  } finally {
    await db.close();
  }
});
