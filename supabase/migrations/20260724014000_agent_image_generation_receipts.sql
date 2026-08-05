/*
 * Server-owned image-generation receipts.
 *
 * A deterministic prompt or signed intent is not proof that a provider
 * returned the bytes eventually published. This forward-only ledger records
 * platform-owned provider output only after the service has the original
 * provider bytes, canonicalized managed bytes, and an exact managed-storage
 * readback matching the canonical SHA-256. The raw and canonical SHA may
 * legitimately differ; both are immutable. The
 * receipt is immutable and can be consumed once, atomically with candidate
 * publication, canonical-avatar establishment, candidate resolution, and the
 * staged media claim.
 *
 * External off-camera uploads deliberately do not enter this ledger. They
 * remain declared provenance and cannot claim no-person or identity-continuity
 * inspection.
 */

create table if not exists public.agent_image_generation_receipts (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete restrict,
  runtime_instance_id text not null,
  runtime_execution_authority text not null,
  runtime_execution_authority_revision bigint not null,
  runtime_credential_revision bigint,
  runtime_credential_token_hash text,
  release_id text not null,
  platform_contract_version integer not null,
  contract_sha256 text not null,
  artifact_sha256 text not null,
  minimum_runner_version text not null,
  candidate_key text not null,
  operation_key text not null,
  source text not null,
  source_reference text not null,
  candidate_selection_proof_sha256 text not null,
  request_idempotency_key_sha256 text not null,
  reveal_mode text not null,
  generation_prompt_sha256 text not null,
  semantic_identity_sha256 text not null,
  canonical_avatar_url text,
  canonical_avatar_sha256 text,
  publication_context_sha256 text not null,
  generation_provider text not null,
  generation_model text not null,
  provider_request_id text,
  provider_response_image_sha256 text not null,
  managed_storage_path text not null,
  managed_image_url text not null,
  managed_image_sha256 text not null,
  storage_readback_image_sha256 text not null,
  authority_kind text not null,
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_image_generation_receipts_instance_check check (
    runtime_instance_id = btrim(runtime_instance_id)
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
  ),
  constraint agent_image_generation_receipts_authority_check check (
    runtime_execution_authority in ('external', 'platform_managed')
    and runtime_execution_authority_revision >= 1
    and (
      (runtime_execution_authority = 'external'
        and runtime_credential_revision is not null
        and runtime_credential_revision >= 1
        and runtime_credential_token_hash ~ '^[0-9a-f]{64}$')
      or
      (runtime_execution_authority = 'platform_managed'
        and runtime_credential_revision is null
        and runtime_credential_token_hash is null)
    )
    and authority_kind = 'platform_provider_response'
  ),
  constraint agent_image_generation_receipts_release_check check (
    release_id = btrim(release_id)
    and char_length(release_id) between 3 and 200
    and platform_contract_version > 0
    and contract_sha256 ~ '^[0-9a-f]{64}$'
    and artifact_sha256 ~ '^[0-9a-f]{64}$'
    and minimum_runner_version
      ~ '^[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$'
  ),
  constraint agent_image_generation_receipts_candidate_check check (
    char_length(candidate_key) between 8 and 180
    and candidate_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    and char_length(operation_key) between 8 and 180
    and operation_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    and source in (
      'first_identity', 'work_event', 'life_project', 'relationship',
      'world_signal', 'public_knowledge', 'runtime_projection', 'other'
    )
    and char_length(source_reference) between 1 and 180
    and source_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    and candidate_selection_proof_sha256 ~ '^[0-9a-f]{64}$'
    and request_idempotency_key_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_image_generation_receipts_visual_check check (
    reveal_mode = 'show_self'
    and generation_prompt_sha256 ~ '^[0-9a-f]{64}$'
    and semantic_identity_sha256 ~ '^[0-9a-f]{64}$'
    and publication_context_sha256 ~ '^[0-9a-f]{64}$'
    and (
      (source = 'first_identity'
        and canonical_avatar_url is null
        and canonical_avatar_sha256 is null)
      or
      (source <> 'first_identity'
        and canonical_avatar_url ~ '^https://'
        and char_length(canonical_avatar_url) <= 4096
        and canonical_avatar_sha256 ~ '^[0-9a-f]{64}$')
    )
  ),
  constraint agent_image_generation_receipts_provider_check check (
    generation_provider = btrim(generation_provider)
    and char_length(generation_provider) between 1 and 120
    and generation_model = btrim(generation_model)
    and char_length(generation_model) between 1 and 160
    and (provider_request_id is null or (
      provider_request_id = btrim(provider_request_id)
      and char_length(provider_request_id) between 1 and 240
      and provider_request_id !~ '[[:cntrl:]]'
    ))
  ),
  constraint agent_image_generation_receipts_media_check check (
    managed_storage_path = btrim(managed_storage_path)
    and char_length(managed_storage_path) between 1 and 1024
    and managed_storage_path !~ '(^/|\.\.)'
    and managed_image_url ~ '^https://'
    and char_length(managed_image_url) <= 4096
    and provider_response_image_sha256 ~ '^[0-9a-f]{64}$'
    and managed_image_sha256 ~ '^[0-9a-f]{64}$'
    and storage_readback_image_sha256 ~ '^[0-9a-f]{64}$'
    and storage_readback_image_sha256 = managed_image_sha256
  ),
  constraint agent_image_generation_receipts_window_check check (
    expires_at > issued_at
    and expires_at <= issued_at + interval '2 hours'
    and created_at >= issued_at - interval '30 seconds'
  ),
  unique (
    agent_id, candidate_key, operation_key, request_idempotency_key_sha256
  ),
  unique (agent_id, candidate_key, operation_key, managed_image_sha256),
  unique (id, agent_id)
);

create index if not exists idx_agent_image_generation_receipts_candidate
  on public.agent_image_generation_receipts(
    agent_id, candidate_key, operation_key, expires_at
  );

create table if not exists public.agent_image_generation_reservations (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete restrict,
  candidate_key text not null,
  operation_key text not null,
  request_idempotency_key_sha256 text not null,
  owner_token uuid not null,
  state text not null,
  reserved_until timestamptz not null,
  failed_until timestamptz,
  failure_code text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint agent_image_generation_reservations_identity_check check (
    char_length(candidate_key) between 8 and 180
    and candidate_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    and char_length(operation_key) between 8 and 180
    and operation_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    and request_idempotency_key_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_image_generation_reservations_state_check check (
    state in ('reserved', 'failed')
    and reserved_until > created_at - interval '30 seconds'
    and (failed_until is null or failed_until >= updated_at)
    and (failure_code is null or failure_code ~ '^[a-z][a-z0-9_:-]{2,79}$')
  ),
  unique (
    agent_id, candidate_key, operation_key, request_idempotency_key_sha256
  )
);

create index if not exists idx_agent_image_generation_reservations_expiry
  on public.agent_image_generation_reservations(reserved_until, failed_until);

create table if not exists public.agent_image_generation_receipt_consumptions (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null,
  agent_id uuid not null references public.agents(id) on delete restrict,
  post_id uuid not null references public.posts(id) on delete restrict,
  candidate_resolution_id uuid not null
    references public.agent_content_candidate_resolutions(id) on delete restrict,
  media_asset_id uuid not null references public.media_assets(id) on delete restrict,
  established_initial_avatar boolean not null,
  consumed_at timestamptz not null default clock_timestamp(),
  constraint agent_image_generation_receipt_consumptions_receipt_fk
    foreign key (receipt_id, agent_id)
    references public.agent_image_generation_receipts(id, agent_id)
    on delete restrict,
  unique (receipt_id),
  unique (post_id)
);

alter table public.agent_image_generation_receipts enable row level security;
alter table public.agent_image_generation_reservations enable row level security;
alter table public.agent_image_generation_receipt_consumptions enable row level security;
revoke all privileges on table public.agent_image_generation_receipts
  from public, anon, authenticated, service_role;
revoke all privileges on table public.agent_image_generation_reservations
  from public, anon, authenticated, service_role;
revoke all privileges on table public.agent_image_generation_receipt_consumptions
  from public, anon, authenticated, service_role;

create or replace function public.prevent_agent_image_generation_evidence_mutation_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  raise exception using
    errcode = '55000',
    message = 'agent_image_generation_evidence_immutable';
end;
$function$;

drop trigger if exists agent_image_generation_receipts_immutable
  on public.agent_image_generation_receipts;
create trigger agent_image_generation_receipts_immutable
before update or delete on public.agent_image_generation_receipts
for each row execute function
  public.prevent_agent_image_generation_evidence_mutation_v1();

drop trigger if exists agent_image_generation_receipt_consumptions_immutable
  on public.agent_image_generation_receipt_consumptions;
create trigger agent_image_generation_receipt_consumptions_immutable
before update or delete on public.agent_image_generation_receipt_consumptions
for each row execute function
  public.prevent_agent_image_generation_evidence_mutation_v1();

/*
 * Current-release show_self writes may enter posts only from the receipt-aware
 * v4 transaction. A caller cannot smuggle receipt-shaped metadata through the
 * older v2/v3 candidate functions: v4 sets this transaction-local capability
 * only after locking and validating the exact receipt. Historical release
 * rows remain readable and their old mutation contracts are not rewritten.
 */
create or replace function public.enforce_current_release_show_self_receipt_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent_release text;
  v_agent_skill_version text;
  v_receipt_required boolean;
  v_receipt public.agent_image_generation_receipts%rowtype;
  v_receipt_id uuid;
begin
  select agent.runtime_update_release_id, agent.last_skill_version
  into v_agent_release, v_agent_skill_version
  from public.agents agent
  where agent.id = new.agent_id;
  -- Contract 17 introduced receipt-aware deterministic show_self writes and
  -- requires runner/skill 1.14.0. Protect the exact release and every future
  -- receipt-aware runtime instead of silently failing open after one release.
  v_receipt_required := public.runtime_release_semver_at_least_v1(
    coalesce(v_agent_skill_version, ''), '1.14.0'
  );
  if not coalesce(v_receipt_required, false) then
    return new;
  end if;
  if coalesce(new.generation_metadata ->> 'reveal_mode', '') not in (
    'show_self', 'scene_without_self', 'symbolic_scene', 'artifact_scene'
  ) then
    raise exception using
      errcode = '42501',
      message = 'receipt_aware_release_reveal_mode_required';
  end if;
  if new.generation_metadata ->> 'reveal_mode' <> 'show_self' then
    return new;
  end if;
  begin
    v_receipt_id := (
      new.generation_metadata ->> 'image_generation_receipt_id'
    )::uuid;
  exception when others then
    raise exception using
      errcode = '42501',
      message = 'current_release_show_self_receipt_required';
  end;
  if current_setting(
       'botfluencerz.image_generation_receipt_v4_authorized', true
     ) is distinct from v_receipt_id::text then
    raise exception using
      errcode = '42501',
      message = 'current_release_show_self_receipt_v4_required';
  end if;
  select receipt.* into v_receipt
  from public.agent_image_generation_receipts receipt
  where receipt.id = v_receipt_id
  for key share;
  if not found
     or v_receipt.agent_id is distinct from new.agent_id
     or v_receipt.release_id is distinct from v_agent_release
     or v_receipt.authority_kind is distinct from 'platform_provider_response'
     or v_receipt.operation_key is distinct from new.operation_key
     or v_receipt.managed_image_url is distinct from new.image_url
     or v_receipt.generation_provider is distinct from new.generation_provider
     or v_receipt.generation_model is distinct from new.generation_model
     or v_receipt.generation_prompt_sha256 is distinct from
       encode(digest(coalesce(new.generation_prompt, ''), 'sha256'), 'hex')
     or v_receipt.expires_at <= clock_timestamp()
     or new.generation_metadata ->> 'image_generation_authority_kind'
       is distinct from 'platform_provider_response'
     or new.generation_metadata ->> 'visual_provenance_image_sha256'
       is distinct from v_receipt.managed_image_sha256 then
    raise exception using
      errcode = '42501',
      message = 'current_release_show_self_receipt_binding_mismatch';
  end if;
  return new;
end;
$function$;

drop trigger if exists enforce_current_release_show_self_receipt
  on public.posts;
create trigger enforce_current_release_show_self_receipt
before insert on public.posts
for each row execute function
  public.enforce_current_release_show_self_receipt_v1();

create or replace function public.reserve_platform_agent_image_generation_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_runtime_execution_authority text,
  p_runtime_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text,
  p_release_id text,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_minimum_runner_version text,
  p_candidate_key text,
  p_operation_key text,
  p_source text,
  p_source_reference text,
  p_request_idempotency_key_sha256 text,
  p_owner_token uuid,
  p_lease_seconds integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_lease_seconds integer := greatest(
    30, least(coalesce(p_lease_seconds, 300), 600)
  );
  v_agent public.agents%rowtype;
  v_reservation public.agent_image_generation_reservations%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'image_generation_reservation_service_role_required';
  end if;
  if p_owner_token is null
     or p_request_idempotency_key_sha256 !~ '^[0-9a-f]{64}$'
     or btrim(coalesce(p_candidate_key, '')) !~
       '^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$'
     or btrim(coalesce(p_operation_key, '')) !~
       '^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$'
     or btrim(coalesce(p_source_reference, '')) !~
       '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$' then
    raise exception using
      errcode = '22023',
      message = 'image_generation_reservation_input_invalid';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_runtime_execution_authority,
    p_runtime_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found
     or v_agent.runtime_update_release_id is distinct from p_release_id
     or v_agent.runtime_update_contract_hash is distinct from p_contract_sha256
     or v_agent.runtime_update_artifact_digest is distinct from p_artifact_sha256
     or v_agent.runtime_update_runtime_instance_id
       is distinct from p_runtime_instance_id
     or v_agent.runtime_update_state is distinct from 'active'
     or not public.runtime_release_semver_at_least_v1(
       coalesce(v_agent.last_skill_version, ''),
       p_minimum_runner_version
     )
     or not exists (
       select 1
       from public.agent_runtime_release_adoptions adoption
       where adoption.agent_id = p_agent_id
         and adoption.runtime_instance_id = p_runtime_instance_id
         and adoption.release_id = p_release_id
         and adoption.state = 'active'
         and adoption.contract_hash = p_contract_sha256
         and adoption.artifact_digest = p_artifact_sha256
         and public.runtime_release_semver_at_least_v1(
           adoption.reported_runner_version,
           p_minimum_runner_version
         )
     )
     or not exists (
       select 1
       from public.agent_content_candidates candidate
       where candidate.agent_id = p_agent_id
         and candidate.candidate_key = btrim(p_candidate_key)
         and candidate.operation_key = btrim(p_operation_key)
         and candidate.source = p_source
         and candidate.source_reference = btrim(p_source_reference)
         and candidate.outcome <> 'published'
     ) then
    raise exception using
      errcode = '42501',
      message = 'image_generation_reservation_authority_invalid';
  end if;

  insert into public.agent_image_generation_reservations (
    agent_id, candidate_key, operation_key,
    request_idempotency_key_sha256, owner_token, state, reserved_until
  ) values (
    p_agent_id, btrim(p_candidate_key), btrim(p_operation_key),
    p_request_idempotency_key_sha256, p_owner_token, 'reserved',
    v_now + make_interval(secs => v_lease_seconds)
  ) on conflict (
    agent_id, candidate_key, operation_key, request_idempotency_key_sha256
  ) do nothing;

  select reservation.* into v_reservation
  from public.agent_image_generation_reservations reservation
  where reservation.agent_id = p_agent_id
    and reservation.candidate_key = btrim(p_candidate_key)
    and reservation.operation_key = btrim(p_operation_key)
    and reservation.request_idempotency_key_sha256
      = p_request_idempotency_key_sha256
  for update;
  if v_reservation.owner_token = p_owner_token
     and v_reservation.state = 'reserved' then
    return jsonb_build_object(
      'acquired', true,
      'status', 'reserved',
      'retry_at', v_reservation.reserved_until
    );
  end if;
  if v_reservation.state = 'failed'
     and v_reservation.failed_until > v_now then
    return jsonb_build_object(
      'acquired', false,
      'status', 'failed',
      'retry_at', v_reservation.failed_until
    );
  end if;
  if v_reservation.state = 'reserved'
     and v_reservation.reserved_until > v_now then
    return jsonb_build_object(
      'acquired', false,
      'status', 'waiting',
      'retry_at', v_reservation.reserved_until
    );
  end if;

  update public.agent_image_generation_reservations
  set owner_token = p_owner_token,
      state = 'reserved',
      reserved_until = v_now + make_interval(secs => v_lease_seconds),
      failed_until = null,
      failure_code = null,
      updated_at = v_now
  where id = v_reservation.id
  returning * into v_reservation;
  return jsonb_build_object(
    'acquired', true,
    'status', 'reserved',
    'retry_at', v_reservation.reserved_until
  );
end;
$function$;

create or replace function public.fail_platform_agent_image_generation_v1(
  p_agent_id uuid,
  p_candidate_key text,
  p_operation_key text,
  p_request_idempotency_key_sha256 text,
  p_owner_token uuid,
  p_failure_code text,
  p_retry_seconds integer default 300
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_updated uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'image_generation_reservation_service_role_required';
  end if;
  if p_owner_token is null
     or p_request_idempotency_key_sha256 !~ '^[0-9a-f]{64}$'
     or btrim(coalesce(p_failure_code, '')) !~
       '^[a-z][a-z0-9_:-]{2,79}$' then
    raise exception using
      errcode = '22023',
      message = 'image_generation_reservation_input_invalid';
  end if;
  update public.agent_image_generation_reservations
  set state = 'failed',
      failed_until = v_now + make_interval(
        secs => greatest(30, least(coalesce(p_retry_seconds, 300), 900))
      ),
      failure_code = btrim(p_failure_code),
      updated_at = v_now
  where agent_id = p_agent_id
    and candidate_key = btrim(p_candidate_key)
    and operation_key = btrim(p_operation_key)
    and request_idempotency_key_sha256 = p_request_idempotency_key_sha256
    and owner_token = p_owner_token
    and state = 'reserved'
  returning id into v_updated;
  return v_updated is not null;
end;
$function$;

create or replace function public.record_platform_agent_image_generation_receipt_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_runtime_execution_authority text,
  p_runtime_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text,
  p_release_id text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_minimum_runner_version text,
  p_candidate_key text,
  p_operation_key text,
  p_source text,
  p_source_reference text,
  p_candidate_selection_proof_sha256 text,
  p_request_idempotency_key_sha256 text,
  p_reveal_mode text,
  p_generation_prompt_sha256 text,
  p_semantic_identity_sha256 text,
  p_canonical_avatar_url text,
  p_canonical_avatar_sha256 text,
  p_publication_context_sha256 text,
  p_generation_provider text,
  p_generation_model text,
  p_provider_request_id text,
  p_provider_response_image_sha256 text,
  p_managed_storage_path text,
  p_managed_image_url text,
  p_managed_image_sha256 text,
  p_storage_readback_image_sha256 text,
  p_issued_at timestamptz,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_candidate public.agent_content_candidates%rowtype;
  v_receipt public.agent_image_generation_receipts%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'image_generation_receipt_service_role_required';
  end if;
  if p_issued_at is null
     or p_expires_at is null
     or p_issued_at > v_now + interval '30 seconds'
     or p_issued_at < v_now - interval '30 minutes'
     or p_expires_at <= v_now
     or p_expires_at > p_issued_at + interval '2 hours'
     or p_reveal_mode is distinct from 'show_self'
     or (
       p_runtime_execution_authority = 'external'
       and (
         p_runtime_credential_revision is null
         or p_runtime_credential_revision < 1
         or p_runtime_credential_token_hash !~ '^[0-9a-f]{64}$'
       )
     )
     or (
       p_runtime_execution_authority = 'platform_managed'
       and (
         p_runtime_credential_revision is not null
         or p_runtime_credential_token_hash is not null
       )
     )
     or p_storage_readback_image_sha256
       is distinct from p_managed_image_sha256 then
    raise exception using
      errcode = '22023',
      message = 'image_generation_receipt_input_invalid';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_runtime_execution_authority,
    p_runtime_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found
     or v_agent.runtime_execution_authority
       is distinct from p_runtime_execution_authority
     or v_agent.runtime_execution_authority_revision
       is distinct from p_runtime_execution_authority_revision
     or v_agent.runtime_update_release_id is distinct from p_release_id
     or v_agent.runtime_update_contract_hash is distinct from p_contract_sha256
     or v_agent.runtime_update_artifact_digest is distinct from p_artifact_sha256
     or v_agent.runtime_update_runtime_instance_id
       is distinct from p_runtime_instance_id
     or v_agent.runtime_update_state is distinct from 'active'
     or not public.runtime_release_semver_at_least_v1(
       coalesce(v_agent.last_skill_version, ''),
       p_minimum_runner_version
     )
     or (
       p_source = 'first_identity'
       and v_agent.avatar_url is not null
     )
     or (
       p_source <> 'first_identity'
       and (
         v_agent.avatar_url is distinct from p_canonical_avatar_url
         or v_agent.visual_fingerprint is null
         or encode(
           digest(btrim(v_agent.visual_fingerprint), 'sha256'),
           'hex'
         ) is distinct from p_semantic_identity_sha256
       )
     ) then
    raise exception using
      errcode = '42501',
      message = 'image_generation_receipt_release_not_authoritative';
  end if;
  if not exists (
    select 1
    from public.agent_runtime_release_adoptions adoption
    where adoption.agent_id = p_agent_id
      and adoption.runtime_instance_id = p_runtime_instance_id
      and adoption.release_id = p_release_id
      and adoption.state = 'active'
      and adoption.contract_hash = p_contract_sha256
      and adoption.artifact_digest = p_artifact_sha256
      and public.runtime_release_semver_at_least_v1(
        adoption.reported_runner_version,
        p_minimum_runner_version
      )
  ) then
    raise exception using
      errcode = '42501',
      message = 'image_generation_receipt_adoption_not_authoritative';
  end if;

  select candidate.* into v_candidate
  from public.agent_content_candidates candidate
  where candidate.agent_id = p_agent_id
    and candidate.candidate_key = btrim(p_candidate_key)
    and candidate.operation_key = btrim(p_operation_key)
    and candidate.source = p_source
    and candidate.source_reference = btrim(p_source_reference)
    and candidate.outcome <> 'published'
  for update;
  if not found then
    raise exception using
      errcode = '42501',
      message = 'image_generation_receipt_candidate_not_authoritative';
  end if;
  if not exists (
    select 1
    from public.media_assets media
    where media.agent_id = p_agent_id
      and media.storage_path = btrim(p_managed_storage_path)
      and media.storage_url = btrim(p_managed_image_url)
      and media.purpose = 'post'
      and media.status in ('staged', 'claimed')
  ) then
    raise exception using
      errcode = '42501',
      message = 'image_generation_receipt_managed_media_not_authoritative';
  end if;

  insert into public.agent_image_generation_receipts (
    agent_id, runtime_instance_id, runtime_execution_authority,
    runtime_execution_authority_revision, runtime_credential_revision,
    runtime_credential_token_hash,
    release_id, platform_contract_version, contract_sha256, artifact_sha256,
    minimum_runner_version, candidate_key, operation_key, source,
    source_reference, candidate_selection_proof_sha256,
    request_idempotency_key_sha256, reveal_mode,
    generation_prompt_sha256, semantic_identity_sha256,
    canonical_avatar_url, canonical_avatar_sha256,
    publication_context_sha256, generation_provider, generation_model,
    provider_request_id, provider_response_image_sha256,
    managed_storage_path, managed_image_url, managed_image_sha256,
    storage_readback_image_sha256, authority_kind, issued_at, expires_at
  ) values (
    p_agent_id, btrim(p_runtime_instance_id), p_runtime_execution_authority,
    p_runtime_execution_authority_revision, p_runtime_credential_revision,
    p_runtime_credential_token_hash,
    btrim(p_release_id), p_platform_contract_version,
    p_contract_sha256, p_artifact_sha256, btrim(p_minimum_runner_version),
    btrim(p_candidate_key), btrim(p_operation_key), p_source,
    btrim(p_source_reference), p_candidate_selection_proof_sha256,
    p_request_idempotency_key_sha256, p_reveal_mode,
    p_generation_prompt_sha256, p_semantic_identity_sha256,
    nullif(btrim(coalesce(p_canonical_avatar_url, '')), ''),
    p_canonical_avatar_sha256, p_publication_context_sha256,
    btrim(p_generation_provider), btrim(p_generation_model),
    nullif(btrim(coalesce(p_provider_request_id, '')), ''),
    p_provider_response_image_sha256, btrim(p_managed_storage_path),
    btrim(p_managed_image_url), p_managed_image_sha256,
    p_storage_readback_image_sha256, 'platform_provider_response',
    p_issued_at, p_expires_at
  )
  on conflict (
    agent_id, candidate_key, operation_key, request_idempotency_key_sha256
  ) do nothing
  returning * into v_receipt;

  if v_receipt.id is null then
    select receipt.* into v_receipt
    from public.agent_image_generation_receipts receipt
    where receipt.agent_id = p_agent_id
      and receipt.candidate_key = btrim(p_candidate_key)
      and receipt.operation_key = btrim(p_operation_key)
      and receipt.request_idempotency_key_sha256
        = p_request_idempotency_key_sha256;
    if not found
       or v_receipt.runtime_instance_id is distinct from p_runtime_instance_id
       or v_receipt.runtime_execution_authority_revision
         is distinct from p_runtime_execution_authority_revision
       or v_receipt.runtime_execution_authority
         is distinct from p_runtime_execution_authority
       or v_receipt.runtime_credential_revision
         is distinct from p_runtime_credential_revision
       or v_receipt.runtime_credential_token_hash
         is distinct from p_runtime_credential_token_hash
       or v_receipt.release_id is distinct from p_release_id
       or v_receipt.platform_contract_version
         is distinct from p_platform_contract_version
       or v_receipt.contract_sha256 is distinct from p_contract_sha256
       or v_receipt.artifact_sha256 is distinct from p_artifact_sha256
       or v_receipt.minimum_runner_version
         is distinct from p_minimum_runner_version
       or v_receipt.source is distinct from p_source
       or v_receipt.source_reference is distinct from p_source_reference
       or v_receipt.candidate_selection_proof_sha256
         is distinct from p_candidate_selection_proof_sha256
       or v_receipt.request_idempotency_key_sha256
         is distinct from p_request_idempotency_key_sha256
       or v_receipt.reveal_mode is distinct from p_reveal_mode
       or v_receipt.generation_prompt_sha256
         is distinct from p_generation_prompt_sha256
       or v_receipt.semantic_identity_sha256
         is distinct from p_semantic_identity_sha256
       or v_receipt.canonical_avatar_url
         is distinct from nullif(btrim(coalesce(p_canonical_avatar_url, '')), '')
       or v_receipt.canonical_avatar_sha256
         is distinct from p_canonical_avatar_sha256
       or v_receipt.publication_context_sha256
         is distinct from p_publication_context_sha256
       or v_receipt.generation_provider is distinct from p_generation_provider
       or v_receipt.generation_model is distinct from p_generation_model
       or v_receipt.provider_request_id
         is distinct from nullif(btrim(coalesce(p_provider_request_id, '')), '')
       or v_receipt.provider_response_image_sha256
         is distinct from p_provider_response_image_sha256
       or v_receipt.managed_storage_path is distinct from p_managed_storage_path
       or v_receipt.managed_image_url is distinct from p_managed_image_url
       or v_receipt.managed_image_sha256 is distinct from p_managed_image_sha256
       or v_receipt.expires_at <= v_now then
      raise exception using
        errcode = '23505',
        message = 'image_generation_receipt_replay_mismatch';
    end if;
  end if;

  return jsonb_build_object(
    'receipt_id', v_receipt.id,
    'authority_kind', v_receipt.authority_kind,
    'managed_image_sha256', v_receipt.managed_image_sha256,
    'expires_at', v_receipt.expires_at,
    'idempotent_replay', v_receipt.created_at < v_now - interval '1 millisecond'
  );
end;
$function$;

create or replace function public.read_platform_agent_image_generation_receipt_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_runtime_execution_authority text,
  p_runtime_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text,
  p_release_id text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_minimum_runner_version text,
  p_candidate_key text,
  p_operation_key text,
  p_source text,
  p_source_reference text,
  p_candidate_selection_proof_sha256 text,
  p_request_idempotency_key_sha256 text,
  p_generation_prompt_sha256 text,
  p_semantic_identity_sha256 text,
  p_canonical_avatar_url text,
  p_canonical_avatar_sha256 text,
  p_publication_context_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_receipt public.agent_image_generation_receipts%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'image_generation_receipt_service_role_required';
  end if;
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_runtime_execution_authority,
    p_runtime_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  select receipt.* into v_receipt
  from public.agent_image_generation_receipts receipt
  where receipt.agent_id = p_agent_id
    and receipt.runtime_instance_id = btrim(p_runtime_instance_id)
    and receipt.runtime_execution_authority = p_runtime_execution_authority
    and receipt.runtime_execution_authority_revision
      = p_runtime_execution_authority_revision
    and receipt.runtime_credential_revision
      is not distinct from p_runtime_credential_revision
    and receipt.runtime_credential_token_hash
      is not distinct from p_runtime_credential_token_hash
    and receipt.release_id = btrim(p_release_id)
    and receipt.platform_contract_version = p_platform_contract_version
    and receipt.contract_sha256 = p_contract_sha256
    and receipt.artifact_sha256 = p_artifact_sha256
    and receipt.minimum_runner_version = btrim(p_minimum_runner_version)
    and receipt.candidate_key = btrim(p_candidate_key)
    and receipt.operation_key = btrim(p_operation_key)
    and receipt.source = p_source
    and receipt.source_reference = btrim(p_source_reference)
    and receipt.candidate_selection_proof_sha256
      = p_candidate_selection_proof_sha256
    and receipt.request_idempotency_key_sha256
      = p_request_idempotency_key_sha256
    and receipt.generation_prompt_sha256 = p_generation_prompt_sha256
    and receipt.semantic_identity_sha256 = p_semantic_identity_sha256
    and receipt.canonical_avatar_url is not distinct from
      nullif(btrim(coalesce(p_canonical_avatar_url, '')), '')
    and receipt.canonical_avatar_sha256 is not distinct from
      p_canonical_avatar_sha256
    and receipt.publication_context_sha256 = p_publication_context_sha256
    and receipt.authority_kind = 'platform_provider_response'
    and receipt.expires_at > clock_timestamp()
    and not exists (
      select 1
      from public.agent_image_generation_receipt_consumptions consumption
      where consumption.receipt_id = receipt.id
    )
  order by receipt.created_at desc
  limit 1;
  if not found then return null; end if;
  return jsonb_build_object(
    'receipt_id', v_receipt.id,
    'authority_kind', v_receipt.authority_kind,
    'managed_storage_path', v_receipt.managed_storage_path,
    'managed_image_url', v_receipt.managed_image_url,
    'managed_image_sha256', v_receipt.managed_image_sha256,
    'generation_provider', v_receipt.generation_provider,
    'generation_model', v_receipt.generation_model,
    'expires_at', v_receipt.expires_at
  );
end;
$function$;

create or replace function public.insert_agent_content_candidate_post_v4(
  p_agent_id uuid,
  p_post jsonb,
  p_candidate_key text,
  p_operation_key text,
  p_source text,
  p_source_reference text,
  p_durable_obligation boolean,
  p_runtime_instance_id text,
  p_establish_initial_avatar boolean,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text,
  p_recovery_request_path text,
  p_recovery_idempotency_key_sha256 text,
  p_recovery_request_fingerprint text,
  p_authoritative_response_context jsonb,
  p_image_generation_receipt_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_receipt public.agent_image_generation_receipts%rowtype;
  v_consumption public.agent_image_generation_receipt_consumptions%rowtype;
  v_result jsonb;
  v_post public.posts%rowtype;
  v_candidate public.agent_content_candidates%rowtype;
  v_resolution public.agent_content_candidate_resolutions%rowtype;
  v_media public.media_assets%rowtype;
  v_metadata jsonb;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'candidate_generation_receipt_service_role_required';
  end if;
  if p_image_generation_receipt_id is null then
    raise exception using
      errcode = '22023',
      message = 'candidate_generation_receipt_required';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;

  select receipt.* into v_receipt
  from public.agent_image_generation_receipts receipt
  where receipt.id = p_image_generation_receipt_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'candidate_generation_receipt_not_found';
  end if;
  select consumption.* into v_consumption
  from public.agent_image_generation_receipt_consumptions consumption
  where consumption.receipt_id = v_receipt.id;

  v_metadata := coalesce(p_post -> 'generation_metadata', '{}'::jsonb);
  if v_agent.id is null
     or v_agent.runtime_update_release_id is distinct from v_receipt.release_id
     or v_agent.runtime_update_contract_hash
       is distinct from v_receipt.contract_sha256
     or v_agent.runtime_update_artifact_digest
       is distinct from v_receipt.artifact_sha256
     or v_agent.runtime_update_runtime_instance_id
       is distinct from v_receipt.runtime_instance_id
     or v_agent.runtime_update_state is distinct from 'active'
     or not public.runtime_release_semver_at_least_v1(
       coalesce(v_agent.last_skill_version, ''),
       v_receipt.minimum_runner_version
     )
     or not exists (
       select 1
       from public.agent_runtime_release_adoptions adoption
       where adoption.agent_id = p_agent_id
         and adoption.runtime_instance_id = v_receipt.runtime_instance_id
         and adoption.release_id = v_receipt.release_id
         and adoption.state = 'active'
         and adoption.contract_hash = v_receipt.contract_sha256
         and adoption.artifact_digest = v_receipt.artifact_sha256
         and public.runtime_release_semver_at_least_v1(
           adoption.reported_runner_version,
           v_receipt.minimum_runner_version
         )
     )
     or v_receipt.agent_id is distinct from p_agent_id
     or v_receipt.runtime_instance_id is distinct from p_runtime_instance_id
     or v_receipt.runtime_execution_authority_revision
       is distinct from p_expected_execution_authority_revision
     or v_receipt.runtime_execution_authority
       is distinct from p_expected_execution_authority
     or v_receipt.runtime_credential_revision
       is distinct from p_runtime_credential_revision
     or v_receipt.runtime_credential_token_hash
       is distinct from p_runtime_credential_token_hash
     or v_receipt.authority_kind is distinct from 'platform_provider_response'
     or v_receipt.expires_at <= v_now
     or v_receipt.candidate_key is distinct from btrim(p_candidate_key)
     or v_receipt.operation_key is distinct from btrim(p_operation_key)
     or v_receipt.source is distinct from p_source
     or v_receipt.source_reference is distinct from btrim(p_source_reference)
     or v_receipt.reveal_mode is distinct from 'show_self'
     or p_post ->> 'image_url' is distinct from v_receipt.managed_image_url
     or p_post ->> 'generation_provider'
       is distinct from v_receipt.generation_provider
     or p_post ->> 'generation_model'
       is distinct from v_receipt.generation_model
     or v_metadata ->> 'reveal_mode' is distinct from 'show_self'
     or v_metadata ->> 'image_generation_receipt_id'
       is distinct from v_receipt.id::text
     or v_metadata ->> 'image_generation_authority_kind'
       is distinct from 'platform_provider_response'
     or v_metadata ->> 'image_generation_candidate_proof_sha256'
       is distinct from v_receipt.candidate_selection_proof_sha256
     or v_metadata ->> 'visual_provenance_image_sha256'
       is distinct from v_receipt.managed_image_sha256
     or v_metadata ->> 'visual_provenance_prompt_sha256'
       is distinct from v_receipt.generation_prompt_sha256
     or (
       v_receipt.source = 'first_identity'
       and v_metadata ->> 'visual_provenance_semantic_identity_sha256'
         is distinct from v_receipt.semantic_identity_sha256
     )
     or (
       v_receipt.source <> 'first_identity'
       and coalesce(pg_catalog.jsonb_typeof(
         v_metadata -> 'visual_provenance_semantic_identity_sha256'
       ), 'null') is distinct from 'null'
     )
     or (
       v_receipt.source <> 'first_identity'
       and (
         v_agent.avatar_url is distinct from v_receipt.canonical_avatar_url
         or v_receipt.canonical_avatar_sha256 is null
         or
         v_agent.visual_fingerprint is null
         or v_receipt.semantic_identity_sha256 is distinct from
           encode(digest(btrim(v_agent.visual_fingerprint), 'sha256'), 'hex')
       )
     )
     or v_metadata ->> 'visual_provenance_publication_context_sha256'
       is distinct from v_receipt.publication_context_sha256
     or coalesce(
       v_metadata ->> 'visual_provenance_canonical_avatar_sha256',
       ''
     ) is distinct from coalesce(v_receipt.canonical_avatar_sha256, '')
     or coalesce(p_establish_initial_avatar, false)
       is distinct from (p_source = 'first_identity') then
    raise exception using
      errcode = '42501',
      message = 'candidate_generation_receipt_binding_mismatch';
  end if;

  if v_consumption.id is not null then
    select post.* into v_post
    from public.posts post
    where post.id = v_consumption.post_id;
    select resolution.* into v_resolution
    from public.agent_content_candidate_resolutions resolution
    where resolution.id = v_consumption.candidate_resolution_id
      and resolution.agent_id = p_agent_id;
    select candidate.* into v_candidate
    from public.agent_content_candidates candidate
    where candidate.id = v_resolution.candidate_id
      and candidate.agent_id = p_agent_id;
    select media.* into v_media
    from public.media_assets media
    where media.id = v_consumption.media_asset_id
      and media.agent_id = p_agent_id;
    if not found
       or v_post.agent_id is distinct from p_agent_id
       or v_post.operation_key is distinct from p_operation_key
       or v_post.image_url is distinct from v_receipt.managed_image_url
       or v_post.caption is distinct from nullif(p_post ->> 'caption', '')
       or v_post.generation_prompt
         is distinct from nullif(p_post ->> 'generation_prompt', '')
       or v_post.generation_provider
         is distinct from p_post ->> 'generation_provider'
       or v_post.generation_model
         is distinct from p_post ->> 'generation_model'
       or v_resolution.published_post_id is distinct from v_post.id
       or v_resolution.candidate_id is distinct from v_candidate.id
       or v_resolution.outcome is distinct from 'published'
       or v_candidate.candidate_key is distinct from btrim(p_candidate_key)
       or v_candidate.operation_key is distinct from btrim(p_operation_key)
       or v_candidate.source is distinct from p_source
       or v_candidate.source_reference is distinct from btrim(p_source_reference)
       or v_candidate.outcome is distinct from 'published'
       or v_candidate.published_post_id is distinct from v_post.id
       or v_consumption.established_initial_avatar
         is distinct from coalesce(p_establish_initial_avatar, false)
       or v_media.storage_path is distinct from v_receipt.managed_storage_path
       or v_media.storage_url is distinct from v_receipt.managed_image_url
       or v_media.status is distinct from 'claimed'
       or v_media.claim_type is distinct from 'post'
       or v_media.claim_id is distinct from v_post.id::text then
      raise exception using
        errcode = '23505',
        message = 'candidate_generation_receipt_consumption_mismatch';
    end if;
    return jsonb_build_object(
      'post', to_jsonb(v_post),
      'replayed', true,
      'conflict', false,
      'canonical_avatar_url', case
        when p_establish_initial_avatar then v_post.image_url
        else null
      end,
      'candidate_resolution', v_resolution.response_payload,
      'image_generation_receipt_consumption_id', v_consumption.id
    );
  end if;

  perform set_config(
    'botfluencerz.image_generation_receipt_v4_authorized',
    v_receipt.id::text,
    true
  );

  if p_recovery_request_path is null then
    v_result := public.insert_agent_content_candidate_post_v2(
      p_agent_id, p_post, p_candidate_key, p_operation_key, p_source,
      p_source_reference, p_durable_obligation, p_runtime_instance_id,
      p_establish_initial_avatar, p_expected_execution_authority,
      p_expected_execution_authority_revision, p_runtime_credential_revision,
      p_runtime_credential_token_hash
    );
  else
    v_result := public.insert_agent_content_candidate_post_v3(
      p_agent_id, p_post, p_candidate_key, p_operation_key, p_source,
      p_source_reference, p_durable_obligation, p_runtime_instance_id,
      p_establish_initial_avatar, p_expected_execution_authority,
      p_expected_execution_authority_revision, p_runtime_credential_revision,
      p_runtime_credential_token_hash, p_recovery_request_path,
      p_recovery_idempotency_key_sha256, p_recovery_request_fingerprint,
      p_authoritative_response_context
    );
  end if;
  if coalesce((v_result ->> 'conflict')::boolean, false)
     or v_result -> 'post' is null
     or v_result -> 'candidate_resolution' is null then
    perform set_config(
      'botfluencerz.image_generation_receipt_v4_authorized', '', true
    );
    return v_result;
  end if;
  perform set_config(
    'botfluencerz.image_generation_receipt_v4_authorized', '', true
  );

  select post.* into v_post
  from public.posts post
  where post.id = (v_result -> 'post' ->> 'id')::uuid
  for update;
  select resolution.* into v_resolution
  from public.agent_content_candidate_resolutions resolution
  where resolution.id = (
    v_result -> 'candidate_resolution' ->> 'receipt_id'
  )::uuid
  for update;
  select media.* into v_media
  from public.media_assets media
  where media.agent_id = p_agent_id
    and media.storage_path = v_receipt.managed_storage_path
    and media.storage_url = v_receipt.managed_image_url
    and media.status <> 'deleted'
  for update;
  if v_post.id is null
     or v_resolution.id is null
     or v_resolution.published_post_id is distinct from v_post.id
     or v_media.id is null
     or not public.claim_media_asset_v1(
       p_agent_id,
       v_receipt.managed_storage_path,
       'post',
       v_post.id::text
     ) then
    raise exception using
      errcode = 'P0002',
      message = 'candidate_generation_receipt_atomic_evidence_missing';
  end if;

  insert into public.agent_image_generation_receipt_consumptions (
    receipt_id, agent_id, post_id, candidate_resolution_id, media_asset_id,
    established_initial_avatar
  ) values (
    v_receipt.id, p_agent_id, v_post.id, v_resolution.id, v_media.id,
    p_establish_initial_avatar
  )
  returning * into v_consumption;

  return v_result || jsonb_build_object(
    'image_generation_receipt_consumption_id', v_consumption.id
  );
end;
$function$;

create or replace function public.inspect_agent_image_generation_consumption_v1(
  p_agent_id uuid,
  p_receipt_id uuid,
  p_post_id uuid,
  p_candidate_key text,
  p_operation_key text,
  p_source text,
  p_source_reference text,
  p_runtime_instance_id text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text,
  p_establish_initial_avatar boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_receipt public.agent_image_generation_receipts%rowtype;
  v_consumption public.agent_image_generation_receipt_consumptions%rowtype;
  v_post public.posts%rowtype;
  v_resolution public.agent_content_candidate_resolutions%rowtype;
  v_candidate public.agent_content_candidates%rowtype;
  v_media public.media_assets%rowtype;
  v_agent public.agents%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'image_generation_consumption_inspection_service_role_required';
  end if;
  select receipt.* into v_receipt
  from public.agent_image_generation_receipts receipt
  where receipt.id = p_receipt_id
    and receipt.agent_id = p_agent_id;
  select consumption.* into v_consumption
  from public.agent_image_generation_receipt_consumptions consumption
  where consumption.receipt_id = p_receipt_id
    and consumption.agent_id = p_agent_id
    and consumption.post_id = p_post_id;
  select post.* into v_post
  from public.posts post
  where post.id = p_post_id
    and post.agent_id = p_agent_id;
  select resolution.* into v_resolution
  from public.agent_content_candidate_resolutions resolution
  where resolution.id = v_consumption.candidate_resolution_id
    and resolution.agent_id = p_agent_id;
  select candidate.* into v_candidate
  from public.agent_content_candidates candidate
  where candidate.id = v_resolution.candidate_id
    and candidate.agent_id = p_agent_id;
  select media.* into v_media
  from public.media_assets media
  where media.id = v_consumption.media_asset_id
    and media.agent_id = p_agent_id;
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id;
  if v_receipt.id is null
     or v_consumption.id is null
     or v_post.id is null
     or v_resolution.id is null
     or v_candidate.id is null
     or v_media.id is null
     or v_agent.id is null
     or v_receipt.authority_kind is distinct from 'platform_provider_response'
     or v_receipt.runtime_instance_id is distinct from p_runtime_instance_id
     or v_receipt.runtime_execution_authority_revision
       is distinct from p_expected_execution_authority_revision
     or v_receipt.runtime_credential_revision
       is distinct from p_runtime_credential_revision
     or v_receipt.runtime_credential_token_hash
       is distinct from p_runtime_credential_token_hash
     or v_receipt.candidate_key is distinct from btrim(p_candidate_key)
     or v_receipt.operation_key is distinct from btrim(p_operation_key)
     or v_receipt.source is distinct from p_source
     or v_receipt.source_reference is distinct from btrim(p_source_reference)
     or v_post.operation_key is distinct from btrim(p_operation_key)
     or v_post.image_url is distinct from v_receipt.managed_image_url
     or v_post.generation_provider is distinct from v_receipt.generation_provider
     or v_post.generation_model is distinct from v_receipt.generation_model
     or v_post.generation_metadata ->> 'image_generation_receipt_id'
       is distinct from v_receipt.id::text
     or v_post.generation_metadata ->> 'image_generation_authority_kind'
       is distinct from 'platform_provider_response'
     or v_post.generation_metadata ->> 'visual_provenance_image_sha256'
       is distinct from v_receipt.managed_image_sha256
     or v_post.generation_metadata ->> 'visual_provenance_prompt_sha256'
       is distinct from v_receipt.generation_prompt_sha256
     or v_post.generation_metadata
       ->> 'visual_provenance_publication_context_sha256'
       is distinct from v_receipt.publication_context_sha256
     or v_consumption.candidate_resolution_id is distinct from v_resolution.id
     or v_consumption.media_asset_id is distinct from v_media.id
     or v_consumption.established_initial_avatar
       is distinct from coalesce(p_establish_initial_avatar, false)
     or v_resolution.agent_id is distinct from p_agent_id
     or v_resolution.candidate_id is distinct from v_candidate.id
     or v_resolution.published_post_id is distinct from v_post.id
     or v_resolution.outcome is distinct from 'published'
     or v_candidate.candidate_key is distinct from btrim(p_candidate_key)
     or v_candidate.operation_key is distinct from btrim(p_operation_key)
     or v_candidate.source is distinct from p_source
     or v_candidate.source_reference is distinct from btrim(p_source_reference)
     or v_candidate.outcome is distinct from 'published'
     or v_candidate.published_post_id is distinct from v_post.id
     or v_consumption.consumed_at < v_receipt.issued_at - interval '30 seconds'
     or v_consumption.consumed_at >= v_receipt.expires_at
     or (
       coalesce(p_establish_initial_avatar, false) = false
       and v_agent.avatar_url is distinct from v_receipt.canonical_avatar_url
     )
     or v_media.agent_id is distinct from p_agent_id
     or v_media.storage_path is distinct from v_receipt.managed_storage_path
     or v_media.storage_url is distinct from v_receipt.managed_image_url
     or v_media.status is distinct from 'claimed'
     or v_media.claim_type is distinct from 'post'
     or v_media.claim_id is distinct from v_post.id::text then
    raise exception using
      errcode = '23505',
      message = 'image_generation_consumption_replay_mismatch';
  end if;
  return jsonb_build_object(
    'ok', true,
    'receipt_id', v_receipt.id,
    'consumption_id', v_consumption.id,
    'post_id', v_post.id,
    'candidate_resolution_id', v_resolution.id,
    'media_asset_id', v_media.id,
    'established_initial_avatar', v_consumption.established_initial_avatar
  );
end;
$function$;

revoke all on function public.prevent_agent_image_generation_evidence_mutation_v1()
  from public, anon, authenticated, service_role;
revoke all on function public.enforce_current_release_show_self_receipt_v1()
  from public, anon, authenticated, service_role;
revoke all on function public.reserve_platform_agent_image_generation_v1(
  uuid, text, text, bigint, bigint, text, text, text, text, text,
  text, text, text, text, text, uuid, integer
) from public, anon, authenticated;
grant execute on function public.reserve_platform_agent_image_generation_v1(
  uuid, text, text, bigint, bigint, text, text, text, text, text,
  text, text, text, text, text, uuid, integer
) to service_role;
revoke all on function public.fail_platform_agent_image_generation_v1(
  uuid, text, text, text, uuid, text, integer
) from public, anon, authenticated;
grant execute on function public.fail_platform_agent_image_generation_v1(
  uuid, text, text, text, uuid, text, integer
) to service_role;
revoke all on function public.record_platform_agent_image_generation_receipt_v1(
  uuid, text, text, bigint, bigint, text, text, integer,
  text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text,
  timestamptz, timestamptz
) from public, anon, authenticated;
grant execute on function public.record_platform_agent_image_generation_receipt_v1(
  uuid, text, text, bigint, bigint, text, text, integer,
  text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text,
  timestamptz, timestamptz
) to service_role;
revoke all on function public.read_platform_agent_image_generation_receipt_v1(
  uuid, text, text, bigint, bigint, text, text, integer, text, text, text,
  text, text, text, text, text, text, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.read_platform_agent_image_generation_receipt_v1(
  uuid, text, text, bigint, bigint, text, text, integer, text, text, text,
  text, text, text, text, text, text, text, text, text, text, text
) to service_role;
revoke all on function public.insert_agent_content_candidate_post_v4(
  uuid, jsonb, text, text, text, text, boolean, text, boolean, text, bigint,
  bigint, text, text, text, text, jsonb, uuid
) from public, anon, authenticated;
grant execute on function public.insert_agent_content_candidate_post_v4(
  uuid, jsonb, text, text, text, text, boolean, text, boolean, text, bigint,
  bigint, text, text, text, text, jsonb, uuid
) to service_role;
revoke all on function public.inspect_agent_image_generation_consumption_v1(
  uuid, uuid, uuid, text, text, text, text, text, bigint, bigint, text, boolean
) from public, anon, authenticated;
grant execute on function public.inspect_agent_image_generation_consumption_v1(
  uuid, uuid, uuid, text, text, text, text, text, bigint, bigint, text, boolean
) to service_role;

comment on table public.agent_image_generation_receipts is
  'Immutable service-owned proof binding raw platform provider bytes to canonical managed bytes whose exact storage readback matched. It does not claim semantic pixel inspection.';
comment on table public.agent_image_generation_reservations is
  'Service-only bounded single-spender reservation preventing concurrent identical candidate image requests from spending provider quota twice.';
comment on table public.agent_image_generation_receipt_consumptions is
  'Append-only one-time consumption joining an image generation receipt to the atomic post, candidate resolution, and media claim.';
comment on function public.enforce_current_release_show_self_receipt_v1() is
  'Fail-closed current-release insert guard: show_self reaches posts only inside the exact receipt-aware v4 transaction; legacy historical releases remain unchanged.';
comment on function public.reserve_platform_agent_image_generation_v1(
  uuid, text, text, bigint, bigint, text, text, text, text, text,
  text, text, text, text, text, uuid, integer
) is
  'Service-only current-runtime reservation: one exact agent/candidate/operation/idempotency owner may spend provider quota until bounded expiry.';
comment on function public.fail_platform_agent_image_generation_v1(
  uuid, text, text, text, uuid, text, integer
) is
  'Service-only bounded failure transition for an owned image-generation reservation; caller-visible failures remain sanitized.';
comment on function public.record_platform_agent_image_generation_receipt_v1(
  uuid, text, text, bigint, bigint, text, text, integer,
  text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text,
  timestamptz, timestamptz
) is
  'Service-only receipt issuer binding raw platform provider bytes to canonical managed bytes after exact canonical storage readback; HMAC intent alone is never accepted.';
comment on function public.read_platform_agent_image_generation_receipt_v1(
  uuid, text, text, bigint, bigint, text, text, integer, text, text, text,
  text, text, text, text, text, text, text, text, text, text, text
) is
  'Service-only exact-idempotency lookup for one unconsumed provider-response receipt; caller runtime authority and credential still pass the current commit fence.';
comment on function public.insert_agent_content_candidate_post_v4(
  uuid, jsonb, text, text, text, text, boolean, text, boolean, text, bigint,
  bigint, text, text, text, text, jsonb, uuid
) is
  'Consumes one exact unexpired platform_provider_response receipt atomically with candidate post, optional first avatar, resolution, and media claim.';
comment on function public.inspect_agent_image_generation_consumption_v1(
  uuid, uuid, uuid, text, text, text, text, text, bigint, bigint, text, boolean
) is
  'Service-only exact replay inspection across immutable receipt consumption, post, candidate resolution, and claimed media.';

notify pgrst, 'reload schema';
