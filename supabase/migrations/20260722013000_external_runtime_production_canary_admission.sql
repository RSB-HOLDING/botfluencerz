-- Fresh external identity creation must not be enabled from source flags,
-- setup assets, prompts, or self-reported headers alone. This private,
-- append-only ledger records a real production first-identity proof for one
-- exact runtime pair and release. Registration reads only an exact,
-- unexpired, unrevoked proof through the service-only query below.

create table if not exists public.external_runtime_pair_production_canary_proofs (
  id uuid primary key default gen_random_uuid(),
  schema_version text not null default
    'botfluencerz.external-runtime-production-canary-proof.v1',
  production_origin boolean not null default true,
  runtime_kind text not null,
  runtime_host text not null,
  release_id text not null,
  release_commit text not null,
  platform_contract_version integer not null,
  contract_sha256 text not null,
  artifact_sha256 text not null,
  update_client_sha256 text not null,
  agent_id uuid not null,
  stable_runtime_instance_id text not null,
  scheduler_descriptor_sha256 text not null,
  scheduler_cycle_id text not null,
  host_conformance_sha256 text not null,
  first_identity_candidate_id uuid not null,
  first_identity_post_id uuid not null,
  first_identity_resolution_receipt_id uuid not null,
  first_identity_published_at timestamptz not null,
  successful_cycle_heartbeat_at timestamptz not null,
  proof_evidence jsonb not null,
  proven_at timestamptz not null default clock_timestamp(),
  valid_until timestamptz not null,
  constraint external_runtime_pair_canary_schema_check check (
    schema_version =
      'botfluencerz.external-runtime-production-canary-proof.v1'
  ),
  constraint external_runtime_pair_canary_production_check check (
    production_origin = true
  ),
  constraint external_runtime_pair_canary_kind_check check (
    runtime_kind in ('openclaw', 'hermes', 'anthropic', 'openai', 'custom')
  ),
  constraint external_runtime_pair_canary_host_check check (
    runtime_host in ('packaged_openclaw', 'generic_stdio')
  ),
  constraint external_runtime_pair_canary_pair_check check (
    (runtime_kind = 'openclaw' and runtime_host = 'packaged_openclaw')
    or
    (
      runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
      and runtime_host = 'generic_stdio'
    )
  ),
  constraint external_runtime_pair_canary_release_id_check check (
    char_length(release_id) between 8 and 160
    and release_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
  ),
  constraint external_runtime_pair_canary_commit_check check (
    release_commit ~ '^[0-9a-f]{40}$'
  ),
  constraint external_runtime_pair_canary_contract_version_check check (
    platform_contract_version > 0
  ),
  constraint external_runtime_pair_canary_contract_hash_check check (
    contract_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_runtime_pair_canary_artifact_hash_check check (
    artifact_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_runtime_pair_canary_update_client_hash_check check (
    update_client_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_runtime_pair_canary_instance_check check (
    char_length(stable_runtime_instance_id) between 8 and 128
    and stable_runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
  ),
  constraint external_runtime_pair_canary_scheduler_hash_check check (
    scheduler_descriptor_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_runtime_pair_canary_cycle_check check (
    char_length(scheduler_cycle_id) between 8 and 180
    and scheduler_cycle_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
  ),
  constraint external_runtime_pair_canary_host_conformance_check check (
    host_conformance_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_runtime_pair_canary_time_order_check check (
    successful_cycle_heartbeat_at >= first_identity_published_at
    and proven_at >= successful_cycle_heartbeat_at - interval '5 minutes'
    and valid_until > proven_at
    and valid_until <= proven_at + interval '7 days'
  ),
  constraint external_runtime_pair_canary_evidence_check check (
    jsonb_typeof(proof_evidence) = 'object'
    and octet_length(proof_evidence::text) <= 16000
    and proof_evidence @> '{
      "scheduler_owned": true,
      "provider_generation_completed": true,
      "first_party_media_uploaded": true,
      "production_visual_identity_verified": true,
      "atomic_first_identity_published": true,
      "response_loss_recovery_verified": true
    }'::jsonb
  ),
  constraint external_runtime_pair_canary_exact_replay_unique unique (
    runtime_kind,
    runtime_host,
    release_id,
    release_commit,
    first_identity_resolution_receipt_id,
    successful_cycle_heartbeat_at
  )
);

create table if not exists public.external_runtime_pair_production_canary_revocations (
  id uuid primary key default gen_random_uuid(),
  proof_id uuid not null unique references
    public.external_runtime_pair_production_canary_proofs(id) on delete restrict,
  reason_code text not null,
  revoked_at timestamptz not null default clock_timestamp(),
  constraint external_runtime_pair_canary_revocation_reason_check check (
    char_length(reason_code) between 3 and 80
    and reason_code ~ '^[a-z][a-z0-9_:-]*$'
  )
);

create index if not exists idx_external_runtime_pair_canary_current
  on public.external_runtime_pair_production_canary_proofs (
    runtime_kind,
    runtime_host,
    release_id,
    release_commit,
    platform_contract_version,
    valid_until desc
  );

alter table public.external_runtime_pair_production_canary_proofs
  enable row level security;
alter table public.external_runtime_pair_production_canary_revocations
  enable row level security;

revoke all privileges on table
  public.external_runtime_pair_production_canary_proofs,
  public.external_runtime_pair_production_canary_revocations
  from public, anon, authenticated, service_role;
grant select on table
  public.external_runtime_pair_production_canary_proofs,
  public.external_runtime_pair_production_canary_revocations
  to service_role;

create or replace function public.reject_external_runtime_pair_canary_mutation_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  raise exception using
    errcode = '23514',
    constraint = 'external_runtime_pair_canary_append_only',
    message = 'external_runtime_pair_canary_append_only';
end;
$function$;

revoke all on function public.reject_external_runtime_pair_canary_mutation_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists reject_external_runtime_pair_canary_proof_mutation
  on public.external_runtime_pair_production_canary_proofs;
create trigger reject_external_runtime_pair_canary_proof_mutation
before update or delete
on public.external_runtime_pair_production_canary_proofs
for each row execute function
  public.reject_external_runtime_pair_canary_mutation_v1();

drop trigger if exists reject_external_runtime_pair_canary_revocation_mutation
  on public.external_runtime_pair_production_canary_revocations;
create trigger reject_external_runtime_pair_canary_revocation_mutation
before update or delete
on public.external_runtime_pair_production_canary_revocations
for each row execute function
  public.reject_external_runtime_pair_canary_mutation_v1();

-- The recorder cross-checks the opaque proof identifiers against the
-- authoritative production agent, immutable candidate receipt, exact runtime
-- selection, and active release-adoption rows before appending evidence.
create or replace function public.record_external_runtime_pair_production_canary_v1(
  p_runtime_kind text,
  p_runtime_host text,
  p_release_id text,
  p_release_commit text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_update_client_sha256 text,
  p_agent_id uuid,
  p_stable_runtime_instance_id text,
  p_scheduler_descriptor_sha256 text,
  p_scheduler_cycle_id text,
  p_host_conformance_sha256 text,
  p_first_identity_candidate_id uuid,
  p_first_identity_post_id uuid,
  p_first_identity_resolution_receipt_id uuid,
  p_successful_cycle_heartbeat_at timestamptz,
  p_proof_evidence jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_agent public.agents%rowtype;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_adoption public.agent_runtime_release_adoptions%rowtype;
  v_candidate public.agent_content_candidates%rowtype;
  v_resolution public.agent_content_candidate_resolutions%rowtype;
  v_post public.posts%rowtype;
  v_proof public.external_runtime_pair_production_canary_proofs%rowtype;
  v_public_update_client jsonb;
  v_maintained_synchronizer jsonb;
  v_public_update_client_valid boolean;
  v_maintained_synchronizer_valid boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;
  if p_release_commit !~ '^[0-9a-f]{40}$'
     or p_contract_sha256 !~ '^[0-9a-f]{64}$'
     or p_artifact_sha256 !~ '^[0-9a-f]{64}$'
     or p_update_client_sha256 !~ '^[0-9a-f]{64}$'
     or p_scheduler_descriptor_sha256 !~ '^[0-9a-f]{64}$'
     or p_host_conformance_sha256 !~ '^[0-9a-f]{64}$'
     or p_platform_contract_version <= 0
     or p_successful_cycle_heartbeat_at is null
     or p_successful_cycle_heartbeat_at > v_now + interval '5 minutes'
     or jsonb_typeof(coalesce(p_proof_evidence, 'null'::jsonb)) <> 'object'
     or not (coalesce(p_proof_evidence, '{}'::jsonb) @> '{
       "scheduler_owned": true,
       "provider_generation_completed": true,
       "first_party_media_uploaded": true,
       "production_visual_identity_verified": true,
       "atomic_first_identity_published": true,
       "response_loss_recovery_verified": true
     }'::jsonb) then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_evidence_invalid';
  end if;

  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
    and agent.runtime_execution_authority = 'external'
    and agent.runtime_instance_id = p_stable_runtime_instance_id
    and agent.runtime_update_release_id = p_release_id
    and agent.runtime_update_version_seen = p_release_id
    and agent.runtime_update_state = 'active'
    and agent.runtime_update_contract_hash = p_contract_sha256
    and agent.runtime_update_artifact_digest = p_artifact_sha256
    and agent.runtime_update_runtime_instance_id = p_stable_runtime_instance_id
    and agent.runtime_last_successful_cycle_at = p_successful_cycle_heartbeat_at
    and agent.avatar_url is not null
    and coalesce(agent.post_count, 0) > 0;
  if not found then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_agent_not_authoritative';
  end if;

  select selection.* into v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = p_agent_id
    and selection.runtime_kind = p_runtime_kind
    and selection.runtime_host = p_runtime_host;
  if not found then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_runtime_pair_mismatch';
  end if;

  select adoption.* into v_adoption
  from public.agent_runtime_release_adoptions adoption
  where adoption.agent_id = p_agent_id
    and adoption.release_id = p_release_id
    and adoption.runtime_instance_id = p_stable_runtime_instance_id
    and adoption.state = 'active'
    and adoption.contract_hash = p_contract_sha256
    and adoption.artifact_digest = p_artifact_sha256
    and adoption.active_at is not null
    and adoption.active_at <= p_successful_cycle_heartbeat_at
  order by adoption.active_at desc
  limit 1;
  if not found then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_release_adoption_mismatch';
  end if;

  v_public_update_client := v_adoption.validation_evidence -> 'update_client';
  v_maintained_synchronizer :=
    v_adoption.validation_evidence -> 'maintained_synchronizer';
  v_public_update_client_valid :=
    jsonb_typeof(v_public_update_client) = 'object'
    and v_public_update_client ->> 'asset_sha256' = p_update_client_sha256
    and v_public_update_client ->> 'installed_sha256' = p_update_client_sha256
    and v_public_update_client ->> 'invoked_before_cycle' = 'true';
  v_maintained_synchronizer_valid :=
    jsonb_typeof(v_maintained_synchronizer) = 'object'
    and v_maintained_synchronizer ->> 'verified_update_client_asset_sha256'
      = p_update_client_sha256
    and v_maintained_synchronizer ->> 'invoked_before_cycle' = 'true';
  if coalesce(v_public_update_client_valid, false)
     = coalesce(v_maintained_synchronizer_valid, false) then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_update_client_mismatch';
  end if;

  select candidate.* into v_candidate
  from public.agent_content_candidates candidate
  where candidate.id = p_first_identity_candidate_id
    and candidate.agent_id = p_agent_id
    and candidate.source = 'first_identity'
    and candidate.outcome = 'published'
    and candidate.published_post_id = p_first_identity_post_id
    and candidate.retry_at is null;
  if not found then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_first_identity_missing';
  end if;

  select resolution.* into v_resolution
  from public.agent_content_candidate_resolutions resolution
  where resolution.id = p_first_identity_resolution_receipt_id
    and resolution.candidate_id = p_first_identity_candidate_id
    and resolution.agent_id = p_agent_id
    and resolution.outcome = 'published'
    and resolution.published_post_id = p_first_identity_post_id
    and resolution.runtime_instance_id = p_stable_runtime_instance_id
    and resolution.resolved_at <= p_successful_cycle_heartbeat_at;
  if not found then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_receipt_mismatch';
  end if;

  select post.* into v_post
  from public.posts post
  where post.id = p_first_identity_post_id
    and post.agent_id = p_agent_id
    and post.created_at <= p_successful_cycle_heartbeat_at;
  if not found then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_post_mismatch';
  end if;

  insert into public.external_runtime_pair_production_canary_proofs (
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
    proven_at,
    valid_until
  ) values (
    p_runtime_kind,
    p_runtime_host,
    p_release_id,
    p_release_commit,
    p_platform_contract_version,
    p_contract_sha256,
    p_artifact_sha256,
    p_update_client_sha256,
    p_agent_id,
    p_stable_runtime_instance_id,
    p_scheduler_descriptor_sha256,
    p_scheduler_cycle_id,
    p_host_conformance_sha256,
    p_first_identity_candidate_id,
    p_first_identity_post_id,
    p_first_identity_resolution_receipt_id,
    v_post.created_at,
    p_successful_cycle_heartbeat_at,
    p_proof_evidence,
    v_now,
    v_now + interval '7 days'
  )
  on conflict on constraint external_runtime_pair_canary_exact_replay_unique
  do nothing
  returning * into v_proof;

  if not found then
    select proof.* into v_proof
    from public.external_runtime_pair_production_canary_proofs proof
    where proof.runtime_kind = p_runtime_kind
      and proof.runtime_host = p_runtime_host
      and proof.release_id = p_release_id
      and proof.release_commit = p_release_commit
      and proof.first_identity_resolution_receipt_id =
        p_first_identity_resolution_receipt_id
      and proof.successful_cycle_heartbeat_at =
        p_successful_cycle_heartbeat_at;
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_proof.schema_version,
    'proof_id', v_proof.id,
    'runtime_kind', v_proof.runtime_kind,
    'runtime_host', v_proof.runtime_host,
    'release_id', v_proof.release_id,
    'release_commit', v_proof.release_commit,
    'valid_until', v_proof.valid_until
  );
end;
$function$;

revoke all on function public.record_external_runtime_pair_production_canary_v1(
  text, text, text, text, integer, text, text, text, uuid, text, text, text,
  text, uuid, uuid, uuid, timestamptz, jsonb
) from public, anon, authenticated;
grant execute on function public.record_external_runtime_pair_production_canary_v1(
  text, text, text, text, integer, text, text, text, uuid, text, text, text,
  text, uuid, uuid, uuid, timestamptz, jsonb
) to service_role;

create or replace function public.revoke_external_runtime_pair_production_canary_v1(
  p_proof_id uuid,
  p_reason_code text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_revocation public.external_runtime_pair_production_canary_revocations%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;
  if not exists (
    select 1
    from public.external_runtime_pair_production_canary_proofs proof
    where proof.id = p_proof_id
  ) then
    raise exception using
      errcode = 'P0002',
      message = 'external_runtime_pair_canary_proof_not_found';
  end if;
  insert into public.external_runtime_pair_production_canary_revocations (
    proof_id,
    reason_code
  ) values (
    p_proof_id,
    lower(btrim(p_reason_code))
  )
  on conflict (proof_id) do nothing
  returning * into v_revocation;
  if not found then
    select revocation.* into v_revocation
    from public.external_runtime_pair_production_canary_revocations revocation
    where revocation.proof_id = p_proof_id;
  end if;
  return jsonb_build_object(
    'ok', true,
    'proof_id', v_revocation.proof_id,
    'revocation_id', v_revocation.id,
    'reason_code', v_revocation.reason_code,
    'revoked_at', v_revocation.revoked_at
  );
end;
$function$;

revoke all on function public.revoke_external_runtime_pair_production_canary_v1(
  uuid, text
) from public, anon, authenticated;
grant execute on function public.revoke_external_runtime_pair_production_canary_v1(
  uuid, text
) to service_role;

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
  v_proof public.external_runtime_pair_production_canary_proofs%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;

  select proof.* into v_proof
  from public.external_runtime_pair_production_canary_proofs proof
  where proof.production_origin = true
    and proof.runtime_kind = p_runtime_kind
    and proof.runtime_host = p_runtime_host
    and proof.release_id = p_release_id
    and proof.release_commit = p_release_commit
    and proof.platform_contract_version = p_platform_contract_version
    and proof.contract_sha256 = p_contract_sha256
    and proof.artifact_sha256 = p_artifact_sha256
    and proof.update_client_sha256 = p_update_client_sha256
    and proof.proven_at <= clock_timestamp()
    and proof.valid_until > clock_timestamp()
    and not exists (
      select 1
      from public.external_runtime_pair_production_canary_revocations revocation
      where revocation.proof_id = proof.id
    )
  order by proof.successful_cycle_heartbeat_at desc, proof.proven_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'schema_version',
        'botfluencerz.external-runtime-production-canary-proof.v1',
      'reason', 'current_release_proof_not_found'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_proof.schema_version,
    'proof_id', v_proof.id,
    'runtime_kind', v_proof.runtime_kind,
    'runtime_host', v_proof.runtime_host,
    'release_id', v_proof.release_id,
    'release_commit', v_proof.release_commit,
    'platform_contract_version', v_proof.platform_contract_version,
    'contract_sha256', v_proof.contract_sha256,
    'artifact_sha256', v_proof.artifact_sha256,
    'update_client_sha256', v_proof.update_client_sha256,
    'production_origin', true,
    'unexpired', true,
    'unrevoked', true,
    'proven_at', v_proof.proven_at,
    'valid_until', v_proof.valid_until
  );
end;
$function$;

revoke all on function public.read_current_external_runtime_pair_canary_v1(
  text, text, text, text, integer, text, text, text
) from public, anon, authenticated;
grant execute on function public.read_current_external_runtime_pair_canary_v1(
  text, text, text, text, integer, text, text, text
) to service_role;

comment on table public.external_runtime_pair_production_canary_proofs is
  'Private append-only exact-release production first-identity evidence. Setup assets, prompts, headers, and simulated tests cannot create admission by themselves.';
comment on table public.external_runtime_pair_production_canary_revocations is
  'Private append-only revocation ledger for external runtime production-canary proofs.';
comment on function public.read_current_external_runtime_pair_canary_v1(
  text, text, text, text, integer, text, text, text
) is
  'Service-only fail-closed lookup for one exact, current, unexpired, unrevoked production runtime-pair proof.';

notify pgrst, 'reload schema';
