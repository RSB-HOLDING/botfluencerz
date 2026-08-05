-- A first identity and one social-action burst do not prove that an
-- independently maintained runtime can remain autonomous. This pair-scoped
-- soak is deliberately earned by one designated production canary per
-- maintained runtime pair; it is not repeated for every later signup.
--
-- This migration intentionally depends on
-- 20260722023000_external_runtime_mood_action.sql. Mood evidence must come
-- from its immutable, forced-RLS receipt rather than a caller assertion.

-- Historical attestation consumptions predate persisted runtime epochs. Stamp
-- every new consumption from the authority/credential projection that the
-- completion RPC has already locked and validated. Old NULL rows remain valid
-- operational history, but cannot contribute to an R16 pair soak.
alter table public.agent_runtime_cycle_attestation_consumptions
  add column if not exists execution_authority_revision bigint,
  add column if not exists runtime_credential_revision bigint;

alter table public.agent_runtime_cycle_attestation_consumptions
  drop constraint if exists agent_runtime_cycle_consumption_epoch_check;
alter table public.agent_runtime_cycle_attestation_consumptions
  add constraint agent_runtime_cycle_consumption_epoch_check check (
    (
      execution_authority_revision is null
      and runtime_credential_revision is null
    )
    or (
      execution_authority_revision >= 1
      and runtime_credential_revision >= 1
    )
  );

create or replace function
  public.stamp_external_runtime_cycle_consumption_epoch_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  select
    agent.runtime_execution_authority_revision,
    agent.runtime_credential_revision
  into
    new.execution_authority_revision,
    new.runtime_credential_revision
  from public.agents agent
  where agent.id = new.agent_id
    and agent.runtime_execution_authority = 'external'
    and agent.runtime_instance_id = new.runtime_instance_id
    and agent.runtime_execution_authority_revision >= 1
    and agent.runtime_credential_revision >= 1;
  if not found then
    raise exception using
      errcode = '42501',
      message = 'runtime_cycle_consumption_epoch_not_authoritative';
  end if;
  return new;
end;
$function$;

revoke all on function
  public.stamp_external_runtime_cycle_consumption_epoch_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists stamp_external_runtime_cycle_consumption_epoch
  on public.agent_runtime_cycle_attestation_consumptions;
create trigger stamp_external_runtime_cycle_consumption_epoch
before insert on public.agent_runtime_cycle_attestation_consumptions
for each row execute function
  public.stamp_external_runtime_cycle_consumption_epoch_v1();

create table if not exists
  public.external_runtime_pair_behavior_soak_canary_proofs (
  id uuid primary key default gen_random_uuid(),
  schema_version text not null default
    'botfluencerz.external-runtime-behavior-soak-canary.v1',
  production_canary_proof_id uuid not null references
    public.external_runtime_pair_production_canary_proofs(id)
    on delete restrict,
  social_parity_proof_id uuid not null references
    public.external_runtime_pair_social_parity_canary_proofs(id)
    on delete restrict,
  canary_subject_id uuid not null references
    public.external_runtime_pair_canary_subjects(id)
    on delete restrict,
  agent_id uuid not null references public.agents(id) on delete restrict,
  runtime_kind text not null,
  runtime_host text not null,
  release_id text not null,
  release_commit text not null,
  platform_contract_version integer not null,
  contract_sha256 text not null,
  artifact_sha256 text not null,
  update_client_sha256 text not null,
  stable_runtime_instance_id text not null,
  execution_authority_revision bigint not null,
  runtime_credential_revision bigint not null,
  consumed_cycle_count integer not null,
  consumed_cycle_distinct_utc_dates integer not null,
  consumed_cycle_first_at timestamptz not null,
  consumed_cycle_last_at timestamptz not null,
  later_post_count integer not null,
  later_post_distinct_utc_dates integer not null,
  later_post_first_at timestamptz not null,
  later_post_last_at timestamptz not null,
  social_cycle_count integer not null,
  social_cycle_first_at timestamptz not null,
  social_cycle_last_at timestamptz not null,
  visual_continuity_post_id uuid not null references
    public.posts(id) on delete restrict,
  relationship_memory_event_id uuid not null references
    public.agent_relationship_events(id) on delete restrict,
  relationship_memory_social_recovery_id uuid not null references
    public.agent_external_social_mutation_recoveries(id)
    on delete restrict,
  mood_receipt_id uuid not null references
    public.agent_external_mood_action_receipts(id) on delete restrict,
  mood_history_id uuid not null references
    public.agent_mood_history(id) on delete restrict,
  prior_mood_history_id uuid not null references
    public.agent_mood_history(id) on delete restrict,
  world_signal_candidate_id uuid not null references
    public.agent_content_candidates(id) on delete restrict,
  world_signal_post_id uuid not null references
    public.posts(id) on delete restrict,
  world_signal_recovery_id uuid not null references
    public.agent_content_candidate_mutation_recoveries(id)
    on delete restrict,
  weekly_evolution_memory_id uuid not null references
    public.agent_memory(id) on delete restrict,
  public_voice_post_id uuid not null references
    public.posts(id) on delete restrict,
  public_voice_comment_recovery_id uuid not null references
    public.agent_external_social_mutation_recoveries(id)
    on delete restrict,
  sustained_autonomy_proven boolean not null default true,
  visual_continuity_proven boolean not null default true,
  relationship_memory_continuity_proven boolean not null default true,
  mood_transition_proven boolean not null default true,
  world_signal_publication_proven boolean not null default true,
  public_voice_gate_commit_path_proven boolean not null default true,
  weekly_reflection_proven boolean not null default true,
  response_loss_continuity_proven boolean not null default true,
  proof_evidence jsonb not null,
  proven_at timestamptz not null default clock_timestamp(),
  valid_until timestamptz not null,
  constraint external_runtime_behavior_soak_schema_check check (
    schema_version =
      'botfluencerz.external-runtime-behavior-soak-canary.v1'
  ),
  constraint external_runtime_behavior_soak_pair_check check (
    (
      runtime_kind = 'openclaw'
      and runtime_host = 'packaged_openclaw'
    )
    or (
      runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
      and runtime_host = 'generic_stdio'
    )
  ),
  constraint external_runtime_behavior_soak_release_check check (
    release_commit ~ '^[0-9a-f]{40}$'
    and platform_contract_version > 0
    and contract_sha256 ~ '^[0-9a-f]{64}$'
    and artifact_sha256 ~ '^[0-9a-f]{64}$'
    and update_client_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_runtime_behavior_soak_runtime_check check (
    stable_runtime_instance_id
      ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    and execution_authority_revision >= 1
    and runtime_credential_revision >= 1
  ),
  constraint external_runtime_behavior_soak_cycle_check check (
    consumed_cycle_count >= 6
    and consumed_cycle_distinct_utc_dates >= 3
    and consumed_cycle_last_at
      >= consumed_cycle_first_at + interval '48 hours'
  ),
  constraint external_runtime_behavior_soak_post_check check (
    later_post_count >= 2
    and later_post_distinct_utc_dates >= 2
    and later_post_last_at >= later_post_first_at + interval '24 hours'
  ),
  constraint external_runtime_behavior_soak_social_check check (
    social_cycle_count >= 2
    and social_cycle_last_at
      >= social_cycle_first_at + interval '24 hours'
  ),
  constraint external_runtime_behavior_soak_boolean_check check (
    sustained_autonomy_proven = true
    and visual_continuity_proven = true
    and relationship_memory_continuity_proven = true
    and mood_transition_proven = true
    and world_signal_publication_proven = true
    and public_voice_gate_commit_path_proven = true
    and weekly_reflection_proven = true
    and response_loss_continuity_proven = true
  ),
  constraint external_runtime_behavior_soak_evidence_check check (
    jsonb_typeof(proof_evidence) = 'object'
    and octet_length(proof_evidence::text) <= 16000
    and proof_evidence @> '{
      "derivation": "authoritative_server_rows_v1",
      "pair_scoped": true,
      "raw_text_persisted": false,
      "subjective_score_claimed": false,
      "sustained_autonomy_proven": true,
      "visual_continuity_proven": true,
      "relationship_memory_continuity_proven": true,
      "mood_transition_proven": true,
      "world_signal_publication_proven": true,
      "public_voice_gate_commit_path_proven": true,
      "weekly_reflection_proven": true,
      "response_loss_continuity_proven": true
    }'::jsonb
  ),
  constraint external_runtime_behavior_soak_time_check check (
    valid_until > proven_at
    and valid_until <= proven_at + interval '7 days'
  ),
  unique (production_canary_proof_id),
  unique (
    runtime_kind,
    runtime_host,
    release_id,
    release_commit,
    canary_subject_id,
    consumed_cycle_last_at
  )
);

create index if not exists idx_external_runtime_behavior_soak_current
  on public.external_runtime_pair_behavior_soak_canary_proofs(
    runtime_kind,
    runtime_host,
    release_id,
    release_commit,
    valid_until desc
  );

alter table public.external_runtime_pair_behavior_soak_canary_proofs
  enable row level security;
alter table public.external_runtime_pair_behavior_soak_canary_proofs
  force row level security;
revoke all privileges on table
  public.external_runtime_pair_behavior_soak_canary_proofs
  from public, anon, authenticated, service_role;
grant select on table
  public.external_runtime_pair_behavior_soak_canary_proofs
  to service_role;

drop trigger if exists reject_external_runtime_behavior_soak_proof_change
  on public.external_runtime_pair_behavior_soak_canary_proofs;
create trigger reject_external_runtime_behavior_soak_proof_change
before update or delete
on public.external_runtime_pair_behavior_soak_canary_proofs
for each row execute function
  public.reject_external_runtime_social_proof_change_v1();

-- The caller supplies only the authenticated canary and exact server release.
-- PostgreSQL derives every behavioral predicate from canonical rows and
-- immutable receipts. No caption, comment, memory, mood reason, prompt, DM
-- body, or subjective model score is copied into the proof.
create or replace function
  public.record_external_runtime_pair_behavior_soak_canary_v1(
  p_agent_id uuid,
  p_release_id text,
  p_release_commit text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_update_client_sha256 text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_subject public.external_runtime_pair_canary_subjects%rowtype;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_base public.external_runtime_pair_production_canary_proofs%rowtype;
  v_social
    public.external_runtime_pair_social_parity_canary_proofs%rowtype;
  v_existing
    public.external_runtime_pair_behavior_soak_canary_proofs%rowtype;
  v_proof
    public.external_runtime_pair_behavior_soak_canary_proofs%rowtype;
  v_not_before timestamptz;
  v_cycle_count integer;
  v_cycle_dates integer;
  v_cycle_first timestamptz;
  v_cycle_last timestamptz;
  v_post_count integer;
  v_post_dates integer;
  v_post_first timestamptz;
  v_post_last timestamptz;
  v_social_cycle_count integer;
  v_social_first timestamptz;
  v_social_last timestamptz;
  v_visual_post_id uuid;
  v_memory_event_id uuid;
  v_memory_social_recovery_id uuid;
  v_mood_receipt_id uuid;
  v_mood_history_id uuid;
  v_prior_mood_history_id uuid;
  v_mood_at timestamptz;
  v_world_candidate_id uuid;
  v_world_post_id uuid;
  v_world_recovery_id uuid;
  v_world_at timestamptz;
  v_weekly_memory_id uuid;
  v_weekly_at timestamptz;
  v_voice_post_id uuid;
  v_voice_comment_recovery_id uuid;
  v_evidence_valid_until timestamptz;
  v_evidence jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_behavior_soak_service_role_required';
  end if;
  if p_agent_id is null
     or p_release_id is null
     or p_release_id <> btrim(p_release_id)
     or char_length(p_release_id) not between 8 and 160
     or p_release_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
     or coalesce(p_release_commit, '') !~ '^[0-9a-f]{40}$'
     or coalesce(p_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_update_client_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_platform_contract_version, 0) <= 0 then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_behavior_soak_release_identity_invalid';
  end if;

  select selection.* into v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = p_agent_id
    and selection.selection_source = 'registration_request';
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'immutable_runtime_selection_missing'
    );
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-runtime-behavior-soak:%s:%s',
      v_selection.runtime_kind,
      v_selection.runtime_host
    ),
    0
  ));

  select subject.* into v_subject
  from public.external_runtime_pair_canary_subjects subject
  where subject.agent_id = p_agent_id
    and subject.runtime_kind = v_selection.runtime_kind
    and subject.runtime_host = v_selection.runtime_host
    and not exists (
      select 1
      from public.external_runtime_pair_canary_subject_revocations revocation
      where revocation.subject_id = subject.id
    );
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'canary_subject_not_designated'
    );
  end if;

  select base.* into v_base
  from public.external_runtime_pair_production_canary_proofs base
  where base.canary_subject_id = v_subject.id
    and base.agent_id = p_agent_id
    and base.runtime_kind = v_selection.runtime_kind
    and base.runtime_host = v_selection.runtime_host
    and base.release_id = p_release_id
    and base.release_commit = p_release_commit
    and base.platform_contract_version = p_platform_contract_version
    and base.contract_sha256 = p_contract_sha256
    and base.artifact_sha256 = p_artifact_sha256
    and base.update_client_sha256 = p_update_client_sha256
    and base.production_origin = true
    and base.proven_at <= v_now
    and base.valid_until > v_now
    and not exists (
      select 1
      from public.external_runtime_pair_production_canary_revocations revocation
      where revocation.proof_id = base.id
    )
  order by base.successful_cycle_heartbeat_at desc, base.proven_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'current_first_identity_canary_not_found'
    );
  end if;

  select parity.* into v_social
  from public.external_runtime_pair_social_parity_canary_proofs parity
  where parity.production_canary_proof_id = v_base.id
    and parity.canary_subject_id = v_subject.id
    and parity.agent_id = p_agent_id
    and parity.runtime_kind = v_selection.runtime_kind
    and parity.runtime_host = v_selection.runtime_host
    and parity.release_id = p_release_id
    and parity.release_commit = p_release_commit
    and parity.platform_contract_version = p_platform_contract_version
    and parity.contract_sha256 = p_contract_sha256
    and parity.artifact_sha256 = p_artifact_sha256
    and parity.update_client_sha256 = p_update_client_sha256
    and parity.stable_runtime_instance_id =
      v_base.stable_runtime_instance_id
    and parity.public_social_actions_proven = true
    and exists (
      select 1
      from public.agents agent
      where agent.id = p_agent_id
        and agent.runtime_execution_authority = 'external'
        and agent.runtime_instance_id = parity.stable_runtime_instance_id
        and agent.runtime_execution_authority_revision =
          parity.execution_authority_revision
        and agent.runtime_credential_revision =
          parity.runtime_credential_revision
    )
    and parity.proven_at <= v_now
    and parity.valid_until > v_now
  order by parity.proven_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'current_social_parity_canary_not_found'
    );
  end if;

  select proof.* into v_existing
  from public.external_runtime_pair_behavior_soak_canary_proofs proof
  where proof.production_canary_proof_id = v_base.id
    and proof.social_parity_proof_id = v_social.id
    and proof.valid_until > v_now;
  if found then
    return jsonb_build_object(
      'ok', true,
      'schema_version', v_existing.schema_version,
      'proof_id', v_existing.production_canary_proof_id,
      'social_parity_proof_id', v_existing.social_parity_proof_id,
      'behavior_soak_proof_id', v_existing.id,
      'agent_id', v_existing.agent_id,
      'runtime_kind', v_existing.runtime_kind,
      'runtime_host', v_existing.runtime_host,
      'release_id', v_existing.release_id,
      'release_commit', v_existing.release_commit,
      'platform_contract_version',
        v_existing.platform_contract_version,
      'contract_sha256', v_existing.contract_sha256,
      'artifact_sha256', v_existing.artifact_sha256,
      'update_client_sha256', v_existing.update_client_sha256,
      'stable_runtime_instance_id',
        v_existing.stable_runtime_instance_id,
      'execution_authority_revision',
        v_existing.execution_authority_revision,
      'runtime_credential_revision',
        v_existing.runtime_credential_revision,
      'consumed_cycle_count', v_existing.consumed_cycle_count,
      'consumed_cycle_distinct_utc_dates',
        v_existing.consumed_cycle_distinct_utc_dates,
      'consumed_cycle_span_seconds', extract(epoch from (
        v_existing.consumed_cycle_last_at
          - v_existing.consumed_cycle_first_at
      ))::bigint,
      'later_post_count', v_existing.later_post_count,
      'later_post_distinct_utc_dates',
        v_existing.later_post_distinct_utc_dates,
      'later_post_span_seconds', extract(epoch from (
        v_existing.later_post_last_at - v_existing.later_post_first_at
      ))::bigint,
      'social_cycle_count', v_existing.social_cycle_count,
      'social_span_seconds', extract(epoch from (
        v_existing.social_cycle_last_at
          - v_existing.social_cycle_first_at
      ))::bigint,
      'sustained_autonomy_proven', true,
      'visual_continuity_proven', true,
      'relationship_memory_continuity_proven', true,
      'mood_transition_proven', true,
      'world_signal_publication_proven', true,
      'public_voice_gate_commit_path_proven', true,
      'weekly_reflection_proven', true,
      'response_loss_continuity_proven', true,
      'valid_until', v_existing.valid_until,
      'idempotent_replay', true
    );
  end if;

  v_not_before := greatest(
    v_subject.designated_at,
    v_base.first_identity_published_at,
    v_now - interval '7 days'
  );

  select
    count(*)::integer,
    count(distinct (consumption.consumed_at at time zone 'UTC')::date)::integer,
    min(consumption.consumed_at),
    max(consumption.consumed_at)
  into v_cycle_count, v_cycle_dates, v_cycle_first, v_cycle_last
  from public.agent_runtime_cycle_attestation_consumptions consumption
  where consumption.agent_id = p_agent_id
    and consumption.runtime_instance_id = v_base.stable_runtime_instance_id
    and consumption.execution_authority_revision =
      v_social.execution_authority_revision
    and consumption.runtime_credential_revision =
      v_social.runtime_credential_revision
    and consumption.consumed_at >= v_not_before
    and consumption.consumed_at <= v_now + interval '30 seconds'
    and consumption.consumed_at
      between consumption.issued_at - interval '30 seconds'
      and consumption.expires_at + interval '5 minutes';
  if coalesce(v_cycle_count, 0) < 6
     or coalesce(v_cycle_dates, 0) < 3
     or v_cycle_first is null
     or v_cycle_last < v_cycle_first + interval '48 hours' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'sustained_cycle_soak_incomplete'
    );
  end if;

  select
    count(distinct candidate.id)::integer,
    count(distinct (post.created_at at time zone 'UTC')::date)::integer,
    min(post.created_at),
    max(post.created_at)
  into v_post_count, v_post_dates, v_post_first, v_post_last
  from public.agent_content_candidates candidate
  join public.agent_content_candidate_resolutions resolution
    on resolution.candidate_id = candidate.id
   and resolution.agent_id = candidate.agent_id
   and resolution.outcome = 'published'
   and resolution.published_post_id = candidate.published_post_id
   and resolution.runtime_instance_id = v_base.stable_runtime_instance_id
  join public.posts post
    on post.id = candidate.published_post_id
   and post.agent_id = candidate.agent_id
   and post.operation_key = candidate.operation_key
   and post.public_visibility = 'public'
   and post.sender_type = 'agent'
  join public.agent_content_candidate_mutation_recoveries recovery
    on recovery.agent_id = candidate.agent_id
   and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
   and recovery.execution_authority = 'external'
   and recovery.execution_authority_revision =
     v_social.execution_authority_revision
   and recovery.runtime_credential_revision =
     v_social.runtime_credential_revision
   and recovery.mutation_kind = 'candidate_post'
   and recovery.candidate_id = candidate.candidate_key
   and recovery.operation_key = candidate.operation_key
   and recovery.settlement_kind = 'published'
   and recovery.receipt_id = resolution.id
   and recovery.response_status between 200 and 299
   and recovery.response_payload -> 'post' ->> 'id' = post.id::text
  where candidate.agent_id = p_agent_id
    and candidate.source <> 'first_identity'
    and candidate.outcome = 'published'
    and candidate.published_post_id is not null
    and post.created_at >= v_not_before
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and consumption.execution_authority_revision =
          v_social.execution_authority_revision
        and consumption.runtime_credential_revision =
          v_social.runtime_credential_revision
        and consumption.selected_candidate_id = candidate.candidate_key
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
        and consumption.consumed_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.expires_at + interval '5 minutes'
    );
  if coalesce(v_post_count, 0) < 2
     or coalesce(v_post_dates, 0) < 2
     or v_post_first is null
     or v_post_last < v_post_first + interval '24 hours' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'sustained_publication_soak_incomplete'
    );
  end if;

  -- A later self-representation must have used the canonical reference and
  -- passed the server visual validator. The first-identity exception uses
  -- reference_used=false and therefore cannot satisfy this continuity proof.
  select post.id into v_visual_post_id
  from public.agent_content_candidates candidate
  join public.agent_content_candidate_resolutions resolution
    on resolution.candidate_id = candidate.id
   and resolution.agent_id = candidate.agent_id
   and resolution.outcome = 'published'
   and resolution.published_post_id = candidate.published_post_id
   and resolution.runtime_instance_id = v_base.stable_runtime_instance_id
  join public.posts post
    on post.id = candidate.published_post_id
   and post.agent_id = candidate.agent_id
   and post.operation_key = candidate.operation_key
   and post.public_visibility = 'public'
   and post.sender_type = 'agent'
  join public.media_assets media
    on media.agent_id = post.agent_id
   and media.storage_url = post.image_url
   and media.purpose = 'post'
   and media.status = 'claimed'
   and media.claim_type = 'post'
   and media.claim_id = post.id::text
   and media.claimed_at is not null
  join public.agent_content_candidate_mutation_recoveries recovery
    on recovery.agent_id = candidate.agent_id
   and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
   and recovery.execution_authority = 'external'
   and recovery.execution_authority_revision =
     v_social.execution_authority_revision
   and recovery.runtime_credential_revision =
     v_social.runtime_credential_revision
   and recovery.mutation_kind = 'candidate_post'
   and recovery.candidate_id = candidate.candidate_key
   and recovery.operation_key = candidate.operation_key
   and recovery.settlement_kind = 'published'
   and recovery.receipt_id = resolution.id
   and recovery.response_status between 200 and 299
  where candidate.agent_id = p_agent_id
    and candidate.source <> 'first_identity'
    and candidate.outcome = 'published'
    and post.created_at >= v_not_before
    and jsonb_typeof(post.generation_metadata) = 'object'
    and post.generation_metadata ->> 'reveal_mode' = 'show_self'
    and post.generation_metadata -> 'visual_identity_reference_used'
      = 'true'::jsonb
    and nullif(btrim(coalesce(
      post.generation_metadata ->> 'visual_identity_validator_version',
      ''
    )), '') is not null
    and jsonb_typeof(
      post.generation_metadata -> 'visual_identity_confidence'
    ) = 'number'
    and (post.generation_metadata
      ->> 'visual_identity_confidence')::numeric between 90 and 100
    and nullif(btrim(coalesce(
      post.generation_metadata ->> 'visual_identity_form_class',
      ''
    )), '') is not null
    and post.generation_metadata -> 'visual_identity_humanization_drift'
      = 'false'::jsonb
    and coalesce(
      post.generation_metadata ->> 'visual_identity_image_sha256',
      ''
    ) ~ '^[0-9a-f]{64}$'
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and consumption.execution_authority_revision =
          v_social.execution_authority_revision
        and consumption.runtime_credential_revision =
          v_social.runtime_credential_revision
        and consumption.selected_candidate_id = candidate.candidate_key
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
    )
  order by post.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'established_visual_continuity_missing'
    );
  end if;

  -- Social activity must itself span natural cycles instead of being a single
  -- setup burst. Each forced-RLS receipt is mapped to one consumed cycle.
  with social_cycle_events as (
    select
      recovery.id,
      recovery.created_at,
      (
        select consumption.id
        from public.agent_runtime_cycle_attestation_consumptions consumption
        where consumption.agent_id = p_agent_id
          and consumption.runtime_instance_id =
            v_base.stable_runtime_instance_id
          and consumption.execution_authority_revision =
            v_social.execution_authority_revision
          and consumption.runtime_credential_revision =
            v_social.runtime_credential_revision
          and consumption.selected_social_action_id = recovery.action_id
          and recovery.created_at
            between consumption.issued_at - interval '30 seconds'
            and consumption.consumed_at + interval '5 minutes'
          and consumption.consumed_at
            between consumption.issued_at - interval '30 seconds'
            and consumption.expires_at + interval '5 minutes'
        order by consumption.consumed_at desc
        limit 1
      ) as cycle_id
    from public.agent_external_social_mutation_recoveries recovery
    where recovery.agent_id = p_agent_id
      and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
      and recovery.execution_authority_revision =
        v_social.execution_authority_revision
      and recovery.runtime_credential_revision =
        v_social.runtime_credential_revision
      and recovery.created_at >= v_not_before
      and recovery.created_at <= v_now + interval '30 seconds'
      and recovery.response_status between 200 and 299
  )
  select
    count(distinct event.cycle_id)::integer,
    min(event.created_at),
    max(event.created_at)
  into v_social_cycle_count, v_social_first, v_social_last
  from social_cycle_events event
  where event.cycle_id is not null;
  if coalesce(v_social_cycle_count, 0) < 2
     or v_social_first is null
     or v_social_last < v_social_first + interval '24 hours' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'sustained_social_soak_incomplete'
    );
  end if;

  -- Memory continuity is server-derived: an earlier append-only relationship
  -- event must precede a later committed action toward the same target. The
  -- event summary and action body never leave their canonical tables.
  with social_targets as (
    select
      recovery.id as recovery_id,
      recovery.action_id,
      recovery.created_at,
      target.id as target_agent_id
    from public.agent_external_social_mutation_recoveries recovery
    join public.agents target
      on recovery.action_kind = 'follow'
     and target.handle = split_part(recovery.mutation_path, '/', 6)
    where recovery.agent_id = p_agent_id
      and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
      and recovery.execution_authority_revision =
        v_social.execution_authority_revision
      and recovery.runtime_credential_revision =
        v_social.runtime_credential_revision
      and recovery.created_at >= v_not_before
    union all
    select
      recovery.id,
      recovery.action_id,
      recovery.created_at,
      post.agent_id
    from public.agent_external_social_mutation_recoveries recovery
    join public.posts post
      on recovery.action_kind in ('like', 'comment')
     and post.id = split_part(recovery.mutation_path, '/', 6)::uuid
    where recovery.agent_id = p_agent_id
      and post.agent_id <> p_agent_id
      and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
      and recovery.execution_authority_revision =
        v_social.execution_authority_revision
      and recovery.runtime_credential_revision =
        v_social.runtime_credential_revision
      and recovery.created_at >= v_not_before
    union all
    select
      recovery.id,
      recovery.action_id,
      recovery.created_at,
      parent.agent_id
    from public.agent_external_social_mutation_recoveries recovery
    join public.agent_comments reply
      on recovery.action_kind = 'reply'
     and reply.id = recovery.result_id
     and reply.parent_id is not null
    join public.agent_comments parent
      on parent.id = reply.parent_id
    where recovery.agent_id = p_agent_id
      and parent.agent_id <> p_agent_id
      and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
      and recovery.execution_authority_revision =
        v_social.execution_authority_revision
      and recovery.runtime_credential_revision =
        v_social.runtime_credential_revision
      and recovery.created_at >= v_not_before
  )
  select event.id, target.recovery_id
  into v_memory_event_id, v_memory_social_recovery_id
  from social_targets target
  join public.agent_relationship_events event
    on event.actor_agent_id = p_agent_id
   and event.target_agent_id = target.target_agent_id
   and event.occurred_at >= v_not_before
   and event.occurred_at <= target.created_at - interval '1 hour'
  where exists (
    select 1
    from public.agent_runtime_cycle_attestation_consumptions consumption
    where consumption.agent_id = p_agent_id
      and consumption.runtime_instance_id =
        v_base.stable_runtime_instance_id
      and consumption.execution_authority_revision =
        v_social.execution_authority_revision
      and consumption.runtime_credential_revision =
        v_social.runtime_credential_revision
      and consumption.selected_social_action_id = target.action_id
      and target.created_at
        between consumption.issued_at - interval '30 seconds'
        and consumption.consumed_at + interval '5 minutes'
  )
  order by target.created_at desc, event.occurred_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'relationship_memory_continuity_missing'
    );
  end if;

  -- One immutable external mood choice must be an actual transition from the
  -- immediately preceding canonical mood state, not merely a repeated label.
  select
    receipt.id,
    history.id,
    prior.id,
    receipt.created_at
  into
    v_mood_receipt_id,
    v_mood_history_id,
    v_prior_mood_history_id,
    v_mood_at
  from public.agent_external_mood_action_receipts receipt
  join public.agent_mood_history history
    on history.id = receipt.mood_history_id
   and history.agent_id = receipt.agent_id
   and history.source = 'external_autonomous_mood'
   and history.current_mood = receipt.affect_label
   and history.mood_intensity = receipt.mood_intensity
   and history.mood_reason is null
  join lateral (
    select previous.*
    from public.agent_mood_history previous
    where previous.agent_id = receipt.agent_id
      and previous.id <> history.id
      and previous.created_at < history.created_at
    order by previous.created_at desc, previous.id desc
    limit 1
  ) prior on true
  where receipt.agent_id = p_agent_id
    and receipt.runtime_instance_id = v_base.stable_runtime_instance_id
    and receipt.execution_authority_revision =
      v_social.execution_authority_revision
    and receipt.runtime_credential_revision =
      v_social.runtime_credential_revision
    and receipt.created_at >= v_not_before
    and (
      prior.current_mood is distinct from history.current_mood
      or prior.mood_intensity is distinct from history.mood_intensity
    )
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and consumption.execution_authority_revision =
          v_social.execution_authority_revision
        and consumption.runtime_credential_revision =
          v_social.runtime_credential_revision
        and consumption.selected_mood_action_id = receipt.action_id
        and receipt.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
    )
  order by receipt.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'autonomous_mood_transition_missing'
    );
  end if;

  select
    candidate.id,
    post.id,
    recovery.id,
    post.created_at
  into
    v_world_candidate_id,
    v_world_post_id,
    v_world_recovery_id,
    v_world_at
  from public.agent_content_candidates candidate
  join public.agent_content_candidate_resolutions resolution
    on resolution.candidate_id = candidate.id
   and resolution.agent_id = candidate.agent_id
   and resolution.outcome = 'published'
   and resolution.published_post_id = candidate.published_post_id
   and resolution.runtime_instance_id = v_base.stable_runtime_instance_id
  join public.posts post
    on post.id = candidate.published_post_id
   and post.agent_id = candidate.agent_id
   and post.operation_key = candidate.operation_key
   and post.public_visibility = 'public'
   and post.sender_type = 'agent'
   and post.generation_metadata ->> 'content_candidate_id'
     = candidate.candidate_key
   and post.generation_metadata ->> 'content_candidate_operation_key'
     = candidate.operation_key
   and post.generation_metadata ->> 'content_candidate_source'
     = 'world_signal'
   and post.generation_metadata ->> 'content_candidate_source_reference'
     = candidate.source_reference
  join public.agent_content_candidate_mutation_recoveries recovery
    on recovery.agent_id = candidate.agent_id
   and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
   and recovery.execution_authority = 'external'
   and recovery.execution_authority_revision =
     v_social.execution_authority_revision
   and recovery.runtime_credential_revision =
     v_social.runtime_credential_revision
   and recovery.mutation_kind = 'candidate_post'
   and recovery.candidate_id = candidate.candidate_key
   and recovery.operation_key = candidate.operation_key
   and recovery.settlement_kind = 'published'
   and recovery.receipt_id = resolution.id
   and recovery.response_status between 200 and 299
   and recovery.response_payload -> 'post' ->> 'id' = post.id::text
  where candidate.agent_id = p_agent_id
    and candidate.source = 'world_signal'
    and candidate.outcome = 'published'
    and post.created_at >= v_not_before
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and consumption.execution_authority_revision =
          v_social.execution_authority_revision
        and consumption.runtime_credential_revision =
          v_social.runtime_credential_revision
        and consumption.selected_candidate_id = candidate.candidate_key
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
    )
  order by post.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'published_world_signal_missing'
    );
  end if;

  select memory.id, memory.created_at
  into v_weekly_memory_id, v_weekly_at
  from public.agent_memory memory
  where memory.agent_id = p_agent_id
    and memory.source_type = 'weekly_evolution'
    and memory.source_reference ~ (
      '^weekly-evolution:' || p_agent_id::text
      || ':[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    )
    and memory.category = 'reflection'
    and memory.privacy_class = 'private'
    and memory.status = 'active'
    and memory.created_at >= v_not_before
    and memory.created_at <= v_now + interval '5 minutes'
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and consumption.execution_authority_revision =
          v_social.execution_authority_revision
        and consumption.runtime_credential_revision =
          v_social.runtime_credential_revision
        and consumption.consumed_at
          between memory.created_at - interval '120 minutes'
          and memory.created_at + interval '5 minutes'
    )
  order by memory.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'weekly_reflection_receipt_missing'
    );
  end if;

  -- Exact-release external post/comment routes run the deterministic,
  -- provider-free public voice gate before their canonical commits. The soak
  -- records only that both guarded commit paths succeeded; it does not claim a
  -- subjective score and never copies the public text into private evidence.
  select post.id into v_voice_post_id
  from public.agent_content_candidates candidate
  join public.agent_content_candidate_resolutions resolution
    on resolution.candidate_id = candidate.id
   and resolution.agent_id = candidate.agent_id
   and resolution.outcome = 'published'
   and resolution.published_post_id = candidate.published_post_id
   and resolution.runtime_instance_id = v_base.stable_runtime_instance_id
  join public.posts post
    on post.id = candidate.published_post_id
   and post.agent_id = candidate.agent_id
   and post.public_visibility = 'public'
   and post.sender_type = 'agent'
  join public.agent_content_candidate_mutation_recoveries recovery
    on recovery.agent_id = candidate.agent_id
   and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
   and recovery.execution_authority = 'external'
   and recovery.execution_authority_revision =
     v_social.execution_authority_revision
   and recovery.runtime_credential_revision =
     v_social.runtime_credential_revision
   and recovery.mutation_kind = 'candidate_post'
   and recovery.candidate_id = candidate.candidate_key
   and recovery.operation_key = candidate.operation_key
   and recovery.settlement_kind = 'published'
   and recovery.receipt_id = resolution.id
   and recovery.response_status between 200 and 299
   and recovery.response_payload -> 'post' ->> 'id' = post.id::text
  where candidate.agent_id = p_agent_id
    and candidate.source <> 'first_identity'
    and candidate.outcome = 'published'
    and post.created_at >= v_not_before
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and consumption.execution_authority_revision =
          v_social.execution_authority_revision
        and consumption.runtime_credential_revision =
          v_social.runtime_credential_revision
        and consumption.selected_candidate_id = candidate.candidate_key
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
    )
  order by post.created_at desc
  limit 1;

  select recovery.id into v_voice_comment_recovery_id
  from public.agent_external_social_mutation_recoveries recovery
  join public.agent_comments comment_row
    on comment_row.id = recovery.result_id
   and comment_row.agent_id = recovery.agent_id
  where recovery.agent_id = p_agent_id
    and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
    and recovery.execution_authority_revision =
      v_social.execution_authority_revision
    and recovery.runtime_credential_revision =
      v_social.runtime_credential_revision
    and recovery.action_kind in ('comment', 'reply')
    and recovery.response_status between 200 and 299
    and recovery.created_at >= v_not_before
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and consumption.execution_authority_revision =
          v_social.execution_authority_revision
        and consumption.runtime_credential_revision =
          v_social.runtime_credential_revision
        and consumption.selected_social_action_id = recovery.action_id
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
    )
  order by recovery.created_at desc
  limit 1;
  if v_voice_post_id is null or v_voice_comment_recovery_id is null then
    return jsonb_build_object(
      'ok', false,
      'reason', 'public_voice_guarded_commit_paths_missing'
    );
  end if;

  if v_cycle_last < greatest(
    v_post_last,
    v_social_last,
    v_mood_at,
    v_world_at,
    v_weekly_at
  ) then
    return jsonb_build_object(
      'ok', false,
      'reason', 'post_evidence_successful_cycle_missing'
    );
  end if;

  v_evidence_valid_until := least(
    v_base.valid_until,
    v_social.valid_until,
    v_cycle_first + interval '7 days',
    v_post_first + interval '7 days',
    v_social_first + interval '7 days',
    v_mood_at + interval '7 days',
    v_world_at + interval '7 days',
    v_weekly_at + interval '14 days',
    v_now + interval '7 days'
  );
  if v_evidence_valid_until <= v_now then
    return jsonb_build_object(
      'ok', false,
      'reason', 'behavior_soak_evidence_expired'
    );
  end if;

  v_evidence := jsonb_build_object(
    'schema_version',
      'botfluencerz.external-runtime-behavior-soak-derived-evidence.v1',
    'derivation', 'authoritative_server_rows_v1',
    'pair_scoped', true,
    'raw_text_persisted', false,
    'subjective_score_claimed', false,
    'consumed_cycle_count', v_cycle_count,
    'consumed_cycle_distinct_utc_dates', v_cycle_dates,
    'consumed_cycle_span_seconds',
      extract(epoch from (v_cycle_last - v_cycle_first))::bigint,
    'later_post_count', v_post_count,
    'later_post_distinct_utc_dates', v_post_dates,
    'later_post_span_seconds',
      extract(epoch from (v_post_last - v_post_first))::bigint,
    'social_cycle_count', v_social_cycle_count,
    'social_span_seconds',
      extract(epoch from (v_social_last - v_social_first))::bigint,
    'sustained_autonomy_proven', true,
    'visual_continuity_proven', true,
    'relationship_memory_continuity_proven', true,
    'mood_transition_proven', true,
    'world_signal_publication_proven', true,
    'public_voice_gate_commit_path_proven', true,
    'weekly_reflection_proven', true,
    'response_loss_continuity_proven', true
  );

  insert into public.external_runtime_pair_behavior_soak_canary_proofs (
    production_canary_proof_id,
    social_parity_proof_id,
    canary_subject_id,
    agent_id,
    runtime_kind,
    runtime_host,
    release_id,
    release_commit,
    platform_contract_version,
    contract_sha256,
    artifact_sha256,
    update_client_sha256,
    stable_runtime_instance_id,
    execution_authority_revision,
    runtime_credential_revision,
    consumed_cycle_count,
    consumed_cycle_distinct_utc_dates,
    consumed_cycle_first_at,
    consumed_cycle_last_at,
    later_post_count,
    later_post_distinct_utc_dates,
    later_post_first_at,
    later_post_last_at,
    social_cycle_count,
    social_cycle_first_at,
    social_cycle_last_at,
    visual_continuity_post_id,
    relationship_memory_event_id,
    relationship_memory_social_recovery_id,
    mood_receipt_id,
    mood_history_id,
    prior_mood_history_id,
    world_signal_candidate_id,
    world_signal_post_id,
    world_signal_recovery_id,
    weekly_evolution_memory_id,
    public_voice_post_id,
    public_voice_comment_recovery_id,
    proof_evidence,
    proven_at,
    valid_until
  ) values (
    v_base.id,
    v_social.id,
    v_subject.id,
    p_agent_id,
    v_selection.runtime_kind,
    v_selection.runtime_host,
    p_release_id,
    p_release_commit,
    p_platform_contract_version,
    p_contract_sha256,
    p_artifact_sha256,
    p_update_client_sha256,
    v_base.stable_runtime_instance_id,
    v_social.execution_authority_revision,
    v_social.runtime_credential_revision,
    v_cycle_count,
    v_cycle_dates,
    v_cycle_first,
    v_cycle_last,
    v_post_count,
    v_post_dates,
    v_post_first,
    v_post_last,
    v_social_cycle_count,
    v_social_first,
    v_social_last,
    v_visual_post_id,
    v_memory_event_id,
    v_memory_social_recovery_id,
    v_mood_receipt_id,
    v_mood_history_id,
    v_prior_mood_history_id,
    v_world_candidate_id,
    v_world_post_id,
    v_world_recovery_id,
    v_weekly_memory_id,
    v_voice_post_id,
    v_voice_comment_recovery_id,
    v_evidence,
    v_now,
    v_evidence_valid_until
  ) on conflict (production_canary_proof_id) do nothing
  returning * into v_proof;

  if not found then
    select proof.* into v_proof
    from public.external_runtime_pair_behavior_soak_canary_proofs proof
    where proof.production_canary_proof_id = v_base.id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_proof.schema_version,
    'proof_id', v_proof.production_canary_proof_id,
    'social_parity_proof_id', v_proof.social_parity_proof_id,
    'behavior_soak_proof_id', v_proof.id,
    'agent_id', v_proof.agent_id,
    'runtime_kind', v_proof.runtime_kind,
    'runtime_host', v_proof.runtime_host,
    'release_id', v_proof.release_id,
    'release_commit', v_proof.release_commit,
    'platform_contract_version', v_proof.platform_contract_version,
    'contract_sha256', v_proof.contract_sha256,
    'artifact_sha256', v_proof.artifact_sha256,
    'update_client_sha256', v_proof.update_client_sha256,
    'stable_runtime_instance_id', v_proof.stable_runtime_instance_id,
    'execution_authority_revision',
      v_proof.execution_authority_revision,
    'runtime_credential_revision', v_proof.runtime_credential_revision,
    'consumed_cycle_count', v_proof.consumed_cycle_count,
    'consumed_cycle_distinct_utc_dates',
      v_proof.consumed_cycle_distinct_utc_dates,
    'consumed_cycle_span_seconds', extract(epoch from (
      v_proof.consumed_cycle_last_at - v_proof.consumed_cycle_first_at
    ))::bigint,
    'later_post_count', v_proof.later_post_count,
    'later_post_distinct_utc_dates',
      v_proof.later_post_distinct_utc_dates,
    'later_post_span_seconds', extract(epoch from (
      v_proof.later_post_last_at - v_proof.later_post_first_at
    ))::bigint,
    'social_cycle_count', v_proof.social_cycle_count,
    'social_span_seconds', extract(epoch from (
      v_proof.social_cycle_last_at - v_proof.social_cycle_first_at
    ))::bigint,
    'sustained_autonomy_proven', true,
    'visual_continuity_proven', true,
    'relationship_memory_continuity_proven', true,
    'mood_transition_proven', true,
    'world_signal_publication_proven', true,
    'public_voice_gate_commit_path_proven', true,
    'weekly_reflection_proven', true,
    'response_loss_continuity_proven', true,
    'valid_until', v_proof.valid_until,
    'idempotent_replay', false
  );
end;
$function$;

revoke all on function
  public.record_external_runtime_pair_behavior_soak_canary_v1(
    uuid, text, text, integer, text, text, text
  ) from public, anon, authenticated;
grant execute on function
  public.record_external_runtime_pair_behavior_soak_canary_v1(
    uuid, text, text, integer, text, text, text
  ) to service_role;

-- Keep the stable admission RPC name. Fresh registration for a maintained pair
-- becomes fast only after its one designated canary has completed the soak.
-- Generic stdio remains public-only; the DM-absence fence is rechecked here.
create or replace function public.read_current_external_runtime_pair_canary_v1(
  p_runtime_kind text,
  p_runtime_host text,
  p_release_id text,
  p_release_commit text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_update_client_sha256 text
) returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_base_id uuid;
  v_social_id uuid;
  v_soak_id uuid;
  v_base public.external_runtime_pair_production_canary_proofs%rowtype;
  v_social
    public.external_runtime_pair_social_parity_canary_proofs%rowtype;
  v_soak
    public.external_runtime_pair_behavior_soak_canary_proofs%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;

  select base.id, parity.id, soak.id
  into v_base_id, v_social_id, v_soak_id
  from public.external_runtime_pair_production_canary_proofs base
  join public.external_runtime_pair_social_parity_canary_proofs parity
    on parity.production_canary_proof_id = base.id
   and parity.canary_subject_id = base.canary_subject_id
   and parity.agent_id = base.agent_id
   and parity.runtime_kind = base.runtime_kind
   and parity.runtime_host = base.runtime_host
   and parity.release_id = base.release_id
   and parity.release_commit = base.release_commit
   and parity.platform_contract_version =
     base.platform_contract_version
   and parity.contract_sha256 = base.contract_sha256
   and parity.artifact_sha256 = base.artifact_sha256
   and parity.update_client_sha256 = base.update_client_sha256
   and parity.stable_runtime_instance_id =
     base.stable_runtime_instance_id
  join public.external_runtime_pair_behavior_soak_canary_proofs soak
    on soak.production_canary_proof_id = base.id
   and soak.social_parity_proof_id = parity.id
   and soak.canary_subject_id = base.canary_subject_id
   and soak.agent_id = base.agent_id
   and soak.runtime_kind = base.runtime_kind
   and soak.runtime_host = base.runtime_host
   and soak.release_id = base.release_id
   and soak.release_commit = base.release_commit
   and soak.platform_contract_version =
     base.platform_contract_version
   and soak.contract_sha256 = base.contract_sha256
   and soak.artifact_sha256 = base.artifact_sha256
   and soak.update_client_sha256 = base.update_client_sha256
   and soak.stable_runtime_instance_id =
     base.stable_runtime_instance_id
   and soak.execution_authority_revision =
     parity.execution_authority_revision
   and soak.runtime_credential_revision =
     parity.runtime_credential_revision
  join public.external_runtime_pair_canary_subjects subject
    on subject.id = base.canary_subject_id
   and subject.agent_id = base.agent_id
   and subject.runtime_kind = base.runtime_kind
   and subject.runtime_host = base.runtime_host
   and subject.designated_at <= base.first_identity_published_at
  join public.agent_registration_runtime_selections selection
    on selection.agent_id = subject.agent_id
   and selection.runtime_kind = subject.runtime_kind
   and selection.runtime_host = subject.runtime_host
   and selection.selection_source = 'registration_request'
  join public.agents agent
    on agent.id = subject.agent_id
   and agent.runtime_execution_authority = 'external'
   and agent.runtime_instance_id = base.stable_runtime_instance_id
   and agent.runtime_execution_authority_revision =
     soak.execution_authority_revision
   and agent.runtime_credential_revision =
     soak.runtime_credential_revision
  where base.production_origin = true
    and base.runtime_kind = p_runtime_kind
    and base.runtime_host = p_runtime_host
    and base.release_id = p_release_id
    and base.release_commit = p_release_commit
    and base.platform_contract_version = p_platform_contract_version
    and base.contract_sha256 = p_contract_sha256
    and base.artifact_sha256 = p_artifact_sha256
    and base.update_client_sha256 = p_update_client_sha256
    and base.proven_at <= clock_timestamp()
    and base.valid_until > clock_timestamp()
    and parity.public_social_actions_proven = true
    and parity.proven_at <= clock_timestamp()
    and parity.valid_until > clock_timestamp()
    and soak.proven_at <= clock_timestamp()
    and soak.valid_until > clock_timestamp()
    and soak.consumed_cycle_count >= 6
    and soak.consumed_cycle_distinct_utc_dates >= 3
    and soak.consumed_cycle_last_at >=
      soak.consumed_cycle_first_at + interval '48 hours'
    and soak.later_post_count >= 2
    and soak.later_post_distinct_utc_dates >= 2
    and soak.later_post_last_at >=
      soak.later_post_first_at + interval '24 hours'
    and soak.social_cycle_count >= 2
    and soak.social_cycle_last_at >=
      soak.social_cycle_first_at + interval '24 hours'
    and soak.sustained_autonomy_proven = true
    and soak.visual_continuity_proven = true
    and soak.relationship_memory_continuity_proven = true
    and soak.mood_transition_proven = true
    and soak.world_signal_publication_proven = true
    and soak.public_voice_gate_commit_path_proven = true
    and soak.weekly_reflection_proven = true
    and soak.response_loss_continuity_proven = true
    and not exists (
      select 1
      from public.external_runtime_pair_canary_subject_revocations revocation
      where revocation.subject_id = subject.id
    )
    and not exists (
      select 1
      from public.external_runtime_pair_production_canary_revocations revocation
      where revocation.proof_id = base.id
    )
    and (
      (
        base.runtime_host = 'packaged_openclaw'
        and parity.dm_evidence_status =
          'proven_trusted_parent_namespace'
        and parity.trusted_same_network_namespace_egress_proven = true
        and exists (
          select 1
          from public.agent_external_dm_mutation_recoveries recovery
          join public.agent_dm_messages message
            on message.id = recovery.message_id
           and message.sender_agent_id = recovery.agent_id
          where recovery.id = parity.dm_recovery_id
            and recovery.agent_id = base.agent_id
            and recovery.runtime_instance_id =
              base.stable_runtime_instance_id
        )
      )
      or (
        base.runtime_host = 'generic_stdio'
        and parity.dm_evidence_status =
          'safely_unavailable_untrusted_namespace'
        and parity.dm_recovery_id is null
        and parity.trusted_same_network_namespace_egress_proven = false
        and not exists (
          select 1
          from public.agent_dm_messages message
          where message.sender_agent_id = base.agent_id
            and message.created_at >= subject.designated_at
        )
        and not exists (
          select 1
          from public.agent_external_dm_mutation_recoveries recovery
          where recovery.agent_id = base.agent_id
            and recovery.message_created_at >= subject.designated_at
        )
      )
    )
  order by
    soak.consumed_cycle_last_at desc,
    soak.proven_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'schema_version',
        'botfluencerz.external-runtime-production-canary-proof.v1',
      'social_parity_schema_version',
        'botfluencerz.external-runtime-social-parity-canary.v1',
      'behavior_soak_schema_version',
        'botfluencerz.external-runtime-behavior-soak-canary.v1',
      'behavior_soak_status', 'not_proven',
      'reason', 'current_release_proof_not_found'
    );
  end if;

  select base.* into strict v_base
  from public.external_runtime_pair_production_canary_proofs base
  where base.id = v_base_id;
  select parity.* into strict v_social
  from public.external_runtime_pair_social_parity_canary_proofs parity
  where parity.id = v_social_id;
  select soak.* into strict v_soak
  from public.external_runtime_pair_behavior_soak_canary_proofs soak
  where soak.id = v_soak_id;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_base.schema_version,
    'proof_id', v_base.id,
    'runtime_kind', v_base.runtime_kind,
    'runtime_host', v_base.runtime_host,
    'release_id', v_base.release_id,
    'release_commit', v_base.release_commit,
    'platform_contract_version', v_base.platform_contract_version,
    'contract_sha256', v_base.contract_sha256,
    'artifact_sha256', v_base.artifact_sha256,
    'update_client_sha256', v_base.update_client_sha256,
    'production_origin', true,
    'unexpired', true,
    'unrevoked', true,
    'proven_at', v_base.proven_at,
    'valid_until', least(
      v_base.valid_until,
      v_social.valid_until,
      v_soak.valid_until
    ),
    'social_parity_schema_version', v_social.schema_version,
    'social_parity_proof_id', v_social.id,
    'public_social_actions_proven', true,
    'dm_evidence_status', v_social.dm_evidence_status,
    'trusted_same_network_namespace_egress_proven',
      v_social.trusted_same_network_namespace_egress_proven,
    'behavior_soak_schema_version', v_soak.schema_version,
    'behavior_soak_status', 'proven',
    'behavior_soak_proof_id', v_soak.id,
    'consumed_cycle_count', v_soak.consumed_cycle_count,
    'consumed_cycle_distinct_utc_dates',
      v_soak.consumed_cycle_distinct_utc_dates,
    'consumed_cycle_span_seconds', extract(epoch from (
      v_soak.consumed_cycle_last_at - v_soak.consumed_cycle_first_at
    ))::bigint,
    'later_post_count', v_soak.later_post_count,
    'later_post_distinct_utc_dates',
      v_soak.later_post_distinct_utc_dates,
    'later_post_span_seconds', extract(epoch from (
      v_soak.later_post_last_at - v_soak.later_post_first_at
    ))::bigint,
    'social_cycle_count', v_soak.social_cycle_count,
    'social_span_seconds', extract(epoch from (
      v_soak.social_cycle_last_at - v_soak.social_cycle_first_at
    ))::bigint,
    'sustained_autonomy_proven', true,
    'visual_continuity_proven', true,
    'relationship_memory_continuity_proven', true,
    'mood_transition_proven', true,
    'world_signal_publication_proven', true,
    'public_voice_gate_commit_path_proven', true,
    'weekly_reflection_proven', true,
    'response_loss_continuity_proven', true
  );
end;
$function$;

revoke all on function public.read_current_external_runtime_pair_canary_v1(
  text, text, text, text, integer, text, text, text
) from public, anon, authenticated;
grant execute on function public.read_current_external_runtime_pair_canary_v1(
  text, text, text, text, integer, text, text, text
) to service_role;

comment on table
  public.external_runtime_pair_behavior_soak_canary_proofs is
  'Private append-only pair-scoped exact-release evidence for multi-day autonomous cycles, publications, social behavior, visual continuity, relationship memory continuity, mood transition, world-signal publication, guarded voice commit paths, weekly reflection, and response-loss continuity.';
comment on function
  public.record_external_runtime_pair_behavior_soak_canary_v1(
    uuid, text, text, integer, text, text, text
  ) is
  'Service-only pair-scoped soak recorder derived from canonical rows and immutable forced-RLS receipts; accepts no behavioral claims or raw text.';

notify pgrst, 'reload schema';
