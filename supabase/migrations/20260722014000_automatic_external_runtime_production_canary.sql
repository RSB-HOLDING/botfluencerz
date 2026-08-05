-- Automatic, authoritative production-canary evidence.
--
-- The v1 recorder accepted caller-selected identifiers, digests, and proof
-- booleans. Even though it was service-only, that shape made a manual proof
-- assembly path possible. V2 accepts only the server's exact release identity
-- and an agent id. PostgreSQL derives the immutable runtime pair, stable
-- instance, host-installation digests, selected scheduler attestation,
-- first-identity publication, verifier result, first-party media claim,
-- response-loss recovery record, and successful heartbeat from authoritative
-- rows written by the normal production paths.

create table if not exists public.external_runtime_pair_canary_subjects (
  id uuid primary key default gen_random_uuid(),
  schema_version text not null default
    'botfluencerz.external-runtime-canary-subject.v1',
  agent_id uuid not null,
  runtime_kind text not null,
  runtime_host text not null,
  designation_reason text not null,
  designated_at timestamptz not null default clock_timestamp(),
  constraint external_runtime_pair_canary_subject_schema_check check (
    schema_version = 'botfluencerz.external-runtime-canary-subject.v1'
  ),
  constraint external_runtime_pair_canary_subject_kind_check check (
    runtime_kind in ('openclaw', 'hermes', 'anthropic', 'openai', 'custom')
  ),
  constraint external_runtime_pair_canary_subject_host_check check (
    runtime_host in ('packaged_openclaw', 'generic_stdio')
  ),
  constraint external_runtime_pair_canary_subject_pair_check check (
    (runtime_kind = 'openclaw' and runtime_host = 'packaged_openclaw')
    or (
      runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
      and runtime_host = 'generic_stdio'
    )
  ),
  constraint external_runtime_pair_canary_subject_reason_check check (
    char_length(designation_reason) between 3 and 80
    and designation_reason ~ '^[a-z][a-z0-9_:-]*$'
  )
);

create table if not exists public.external_runtime_pair_canary_subject_revocations (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null unique references
    public.external_runtime_pair_canary_subjects(id) on delete restrict,
  reason_code text not null,
  revoked_at timestamptz not null default clock_timestamp(),
  constraint external_runtime_pair_canary_subject_revocation_reason_check check (
    char_length(reason_code) between 3 and 80
    and reason_code ~ '^[a-z][a-z0-9_:-]*$'
  )
);

create index if not exists idx_external_runtime_pair_canary_subject_pair
  on public.external_runtime_pair_canary_subjects(
    runtime_kind,
    runtime_host,
    designated_at desc
  );
create index if not exists idx_external_runtime_pair_canary_subject_agent
  on public.external_runtime_pair_canary_subjects(agent_id, designated_at desc);

alter table public.external_runtime_pair_canary_subjects enable row level security;
alter table public.external_runtime_pair_canary_subject_revocations
  enable row level security;
revoke all privileges on table
  public.external_runtime_pair_canary_subjects,
  public.external_runtime_pair_canary_subject_revocations
  from public, anon, authenticated, service_role;
grant select on table
  public.external_runtime_pair_canary_subjects,
  public.external_runtime_pair_canary_subject_revocations
  to service_role;

drop trigger if exists reject_external_runtime_pair_canary_subject_mutation
  on public.external_runtime_pair_canary_subjects;
create trigger reject_external_runtime_pair_canary_subject_mutation
before update or delete on public.external_runtime_pair_canary_subjects
for each row execute function
  public.reject_external_runtime_pair_canary_mutation_v1();

drop trigger if exists reject_external_runtime_pair_canary_subject_revocation_mutation
  on public.external_runtime_pair_canary_subject_revocations;
create trigger reject_external_runtime_pair_canary_subject_revocation_mutation
before update or delete on public.external_runtime_pair_canary_subject_revocations
for each row execute function
  public.reject_external_runtime_pair_canary_mutation_v1();

alter table public.external_runtime_pair_production_canary_proofs
  add column if not exists canary_subject_id uuid references
    public.external_runtime_pair_canary_subjects(id) on delete restrict;
create index if not exists idx_external_runtime_pair_canary_proof_subject
  on public.external_runtime_pair_production_canary_proofs(
    canary_subject_id,
    proven_at desc
  );

-- Retire the caller-assembled recorder. Existing rows remain immutable, but
-- the current-proof reader below deliberately ignores every proof without a
-- live server-designated subject binding.
revoke all on function public.record_external_runtime_pair_production_canary_v1(
  text, text, text, text, integer, text, text, text, uuid, text, text, text,
  text, uuid, uuid, uuid, timestamptz, jsonb
) from public, anon, authenticated, service_role;

create or replace function public.designate_external_runtime_pair_canary_subject_v1(
  p_agent_id uuid,
  p_reason_code text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_existing public.external_runtime_pair_canary_subjects%rowtype;
  v_subject public.external_runtime_pair_canary_subjects%rowtype;
  v_reason text := lower(btrim(coalesce(p_reason_code, '')));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;
  if p_agent_id is null
     or char_length(v_reason) not between 3 and 80
     or v_reason !~ '^[a-z][a-z0-9_:-]*$' then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_subject_input_invalid';
  end if;

  select selection.* into v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = p_agent_id
    and selection.selection_source = 'registration_request';
  if not found then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_subject_fresh_selection_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-runtime-canary-subject:%s:%s',
      v_selection.runtime_kind,
      v_selection.runtime_host
    ),
    0
  ));

  select subject.* into v_existing
  from public.external_runtime_pair_canary_subjects subject
  where subject.runtime_kind = v_selection.runtime_kind
    and subject.runtime_host = v_selection.runtime_host
    and not exists (
      select 1
      from public.external_runtime_pair_canary_subject_revocations revocation
      where revocation.subject_id = subject.id
    )
  order by subject.designated_at desc
  limit 1;
  if found then
    if v_existing.agent_id is distinct from p_agent_id then
      raise exception using
        errcode = '23505',
        message = 'external_runtime_pair_canary_subject_pair_already_designated';
    end if;
    return jsonb_build_object(
      'ok', true,
      'idempotent_replay', true,
      'subject_id', v_existing.id,
      'agent_id', v_existing.agent_id,
      'runtime_kind', v_existing.runtime_kind,
      'runtime_host', v_existing.runtime_host,
      'designated_at', v_existing.designated_at
    );
  end if;

  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found
     or v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.avatar_url is not null
     or coalesce(v_agent.post_count, 0) <> 0
     or exists (
       select 1 from public.posts post where post.agent_id = p_agent_id
     )
     or exists (
       select 1
       from public.agent_content_candidates candidate
       where candidate.agent_id = p_agent_id
         and candidate.source = 'first_identity'
         and candidate.outcome = 'published'
     ) then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_subject_pristine_agent_required';
  end if;

  insert into public.external_runtime_pair_canary_subjects (
    agent_id,
    runtime_kind,
    runtime_host,
    designation_reason
  ) values (
    p_agent_id,
    v_selection.runtime_kind,
    v_selection.runtime_host,
    v_reason
  ) returning * into v_subject;

  return jsonb_build_object(
    'ok', true,
    'idempotent_replay', false,
    'subject_id', v_subject.id,
    'agent_id', v_subject.agent_id,
    'runtime_kind', v_subject.runtime_kind,
    'runtime_host', v_subject.runtime_host,
    'designated_at', v_subject.designated_at
  );
end;
$function$;

revoke all on function public.designate_external_runtime_pair_canary_subject_v1(
  uuid, text
) from public, anon, authenticated;
grant execute on function public.designate_external_runtime_pair_canary_subject_v1(
  uuid, text
) to service_role;

create or replace function public.revoke_external_runtime_pair_canary_subject_v1(
  p_subject_id uuid,
  p_reason_code text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_subject public.external_runtime_pair_canary_subjects%rowtype;
  v_revocation public.external_runtime_pair_canary_subject_revocations%rowtype;
  v_reason text := lower(btrim(coalesce(p_reason_code, '')));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;
  if p_subject_id is null
     or char_length(v_reason) not between 3 and 80
     or v_reason !~ '^[a-z][a-z0-9_:-]*$' then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_subject_revocation_invalid';
  end if;

  select subject.* into v_subject
  from public.external_runtime_pair_canary_subjects subject
  where subject.id = p_subject_id;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'external_runtime_pair_canary_subject_not_found';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-runtime-canary-subject:%s:%s',
      v_subject.runtime_kind,
      v_subject.runtime_host
    ),
    0
  ));

  insert into public.external_runtime_pair_canary_subject_revocations (
    subject_id,
    reason_code
  ) values (
    v_subject.id,
    v_reason
  )
  on conflict (subject_id) do nothing
  returning * into v_revocation;
  if not found then
    select revocation.* into v_revocation
    from public.external_runtime_pair_canary_subject_revocations revocation
    where revocation.subject_id = v_subject.id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'subject_id', v_subject.id,
    'revocation_id', v_revocation.id,
    'reason_code', v_revocation.reason_code,
    'revoked_at', v_revocation.revoked_at
  );
end;
$function$;

revoke all on function public.revoke_external_runtime_pair_canary_subject_v1(
  uuid, text
) from public, anon, authenticated;
grant execute on function public.revoke_external_runtime_pair_canary_subject_v1(
  uuid, text
) to service_role;

-- A proof-gated registration cannot create the very first pristine canary
-- subject for a pair. Keep that bootstrap exceptional, exact, and private:
-- the service may grant one HMAC-bound registration request a short-lived,
-- single-use pass. The atomic wrapper below creates the ordinary external
-- identity through register_agent_atomic_v3 and designates it in the same
-- transaction. No public caller can grant, inspect, consume, or designate.
create table if not exists
  public.external_runtime_pair_canary_bootstrap_grants (
    id uuid primary key default gen_random_uuid(),
    schema_version text not null default
      'botfluencerz.external-runtime-canary-bootstrap-grant.v1',
    recovery_key_hash text not null,
    request_fingerprint text not null,
    runtime_kind text not null,
    runtime_host text not null,
    release_id text not null,
    release_commit text not null,
    platform_contract_version integer not null,
    contract_sha256 text not null,
    artifact_sha256 text not null,
    update_client_sha256 text not null,
    reason_code text not null,
    granted_at timestamptz not null default clock_timestamp(),
    valid_until timestamptz not null,
    constraint external_runtime_pair_canary_bootstrap_schema_check check (
      schema_version =
        'botfluencerz.external-runtime-canary-bootstrap-grant.v1'
    ),
    constraint external_runtime_pair_canary_bootstrap_recovery_hash_check
      check (recovery_key_hash ~ '^[0-9a-f]{64}$'),
    constraint external_runtime_pair_canary_bootstrap_request_hash_check
      check (request_fingerprint ~ '^[0-9a-f]{64}$'),
    constraint external_runtime_pair_canary_bootstrap_kind_check check (
      runtime_kind in ('openclaw', 'hermes', 'anthropic', 'openai', 'custom')
    ),
    constraint external_runtime_pair_canary_bootstrap_host_check check (
      runtime_host in ('packaged_openclaw', 'generic_stdio')
    ),
    constraint external_runtime_pair_canary_bootstrap_pair_check check (
      (runtime_kind = 'openclaw' and runtime_host = 'packaged_openclaw')
      or (
        runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
        and runtime_host = 'generic_stdio'
      )
    ),
    constraint external_runtime_pair_canary_bootstrap_release_check check (
      char_length(release_id) between 8 and 160
      and release_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
      and release_commit ~ '^[0-9a-f]{40}$'
      and platform_contract_version > 0
      and contract_sha256 ~ '^[0-9a-f]{64}$'
      and artifact_sha256 ~ '^[0-9a-f]{64}$'
      and update_client_sha256 ~ '^[0-9a-f]{64}$'
    ),
    constraint external_runtime_pair_canary_bootstrap_reason_check check (
      char_length(reason_code) between 3 and 80
      and reason_code ~ '^[a-z][a-z0-9_:-]*$'
    ),
    constraint external_runtime_pair_canary_bootstrap_window_check check (
      valid_until > granted_at
      and valid_until <= granted_at + interval '4 hours'
    )
  );

create table if not exists
  public.external_runtime_pair_canary_bootstrap_revocations (
    id uuid primary key default gen_random_uuid(),
    grant_id uuid not null unique references
      public.external_runtime_pair_canary_bootstrap_grants(id)
      on delete restrict,
    reason_code text not null,
    revoked_at timestamptz not null default clock_timestamp(),
    constraint external_runtime_pair_canary_bootstrap_revocation_reason_check
      check (
        char_length(reason_code) between 3 and 80
        and reason_code ~ '^[a-z][a-z0-9_:-]*$'
      )
  );

create table if not exists
  public.external_runtime_pair_canary_bootstrap_consumptions (
    id uuid primary key default gen_random_uuid(),
    grant_id uuid not null unique references
      public.external_runtime_pair_canary_bootstrap_grants(id)
      on delete restrict,
    subject_id uuid not null unique references
      public.external_runtime_pair_canary_subjects(id)
      on delete restrict,
    agent_id uuid not null unique,
    consumed_at timestamptz not null default clock_timestamp()
  );

create index if not exists
  idx_external_runtime_pair_canary_bootstrap_pair
  on public.external_runtime_pair_canary_bootstrap_grants(
    runtime_kind,
    runtime_host,
    granted_at desc
  );
create index if not exists
  idx_external_runtime_pair_canary_bootstrap_request
  on public.external_runtime_pair_canary_bootstrap_grants(
    recovery_key_hash,
    request_fingerprint,
    granted_at desc
  );

alter table public.external_runtime_pair_canary_bootstrap_grants
  enable row level security;
alter table public.external_runtime_pair_canary_bootstrap_revocations
  enable row level security;
alter table public.external_runtime_pair_canary_bootstrap_consumptions
  enable row level security;
revoke all privileges on table
  public.external_runtime_pair_canary_bootstrap_grants,
  public.external_runtime_pair_canary_bootstrap_revocations,
  public.external_runtime_pair_canary_bootstrap_consumptions
  from public, anon, authenticated, service_role;
grant select on table
  public.external_runtime_pair_canary_bootstrap_grants,
  public.external_runtime_pair_canary_bootstrap_revocations,
  public.external_runtime_pair_canary_bootstrap_consumptions
  to service_role;

drop trigger if exists reject_external_runtime_pair_canary_bootstrap_mutation
  on public.external_runtime_pair_canary_bootstrap_grants;
create trigger reject_external_runtime_pair_canary_bootstrap_mutation
before update or delete on public.external_runtime_pair_canary_bootstrap_grants
for each row execute function
  public.reject_external_runtime_pair_canary_mutation_v1();
drop trigger if exists
  reject_external_runtime_pair_canary_bootstrap_revocation_mutation
  on public.external_runtime_pair_canary_bootstrap_revocations;
create trigger
  reject_external_runtime_pair_canary_bootstrap_revocation_mutation
before update or delete
  on public.external_runtime_pair_canary_bootstrap_revocations
for each row execute function
  public.reject_external_runtime_pair_canary_mutation_v1();
drop trigger if exists
  reject_external_runtime_pair_canary_bootstrap_consumption_mutation
  on public.external_runtime_pair_canary_bootstrap_consumptions;
create trigger
  reject_external_runtime_pair_canary_bootstrap_consumption_mutation
before update or delete
  on public.external_runtime_pair_canary_bootstrap_consumptions
for each row execute function
  public.reject_external_runtime_pair_canary_mutation_v1();

create or replace function
  public.grant_external_runtime_pair_canary_bootstrap_v1(
    p_recovery_key_hash text,
    p_request_fingerprint text,
    p_runtime_kind text,
    p_runtime_host text,
    p_release_id text,
    p_release_commit text,
    p_platform_contract_version integer,
    p_contract_sha256 text,
    p_artifact_sha256 text,
    p_update_client_sha256 text,
    p_reason_code text,
    p_valid_for_minutes integer default 120
  ) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_kind text := lower(btrim(coalesce(p_runtime_kind, '')));
  v_host text := lower(btrim(coalesce(p_runtime_host, '')));
  v_reason text := lower(btrim(coalesce(p_reason_code, '')));
  v_existing public.external_runtime_pair_canary_bootstrap_grants%rowtype;
  v_grant public.external_runtime_pair_canary_bootstrap_grants%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;
  if coalesce(p_recovery_key_hash, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_request_fingerprint, '') !~ '^[0-9a-f]{64}$'
     or not (
       (v_kind = 'openclaw' and v_host = 'packaged_openclaw')
       or (
         v_kind in ('hermes', 'anthropic', 'openai', 'custom')
         and v_host = 'generic_stdio'
       )
     )
     or p_release_id is null
     or p_release_id <> btrim(p_release_id)
     or char_length(p_release_id) not between 8 and 160
     or p_release_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
     or coalesce(p_release_commit, '') !~ '^[0-9a-f]{40}$'
     or coalesce(p_platform_contract_version, 0) <= 0
     or coalesce(p_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_update_client_sha256, '') !~ '^[0-9a-f]{64}$'
     or char_length(v_reason) not between 3 and 80
     or v_reason !~ '^[a-z][a-z0-9_:-]*$'
     or coalesce(p_valid_for_minutes, 0) not between 5 and 240 then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_bootstrap_input_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format('external-runtime-canary-subject:%s:%s', v_kind, v_host),
    0
  ));
  if exists (
    select 1
    from public.external_runtime_pair_canary_subjects subject
    where subject.runtime_kind = v_kind
      and subject.runtime_host = v_host
      and not exists (
        select 1
        from public.external_runtime_pair_canary_subject_revocations revocation
        where revocation.subject_id = subject.id
      )
  ) then
    raise exception using
      errcode = '23505',
      message =
        'external_runtime_pair_canary_bootstrap_subject_already_designated';
  end if;

  select bootstrap.* into v_existing
  from public.external_runtime_pair_canary_bootstrap_grants bootstrap
  where bootstrap.runtime_kind = v_kind
    and bootstrap.runtime_host = v_host
    and bootstrap.valid_until > v_now
    and not exists (
      select 1
      from public.external_runtime_pair_canary_bootstrap_revocations revocation
      where revocation.grant_id = bootstrap.id
    )
    and not exists (
      select 1
      from public.external_runtime_pair_canary_bootstrap_consumptions consumption
      where consumption.grant_id = bootstrap.id
    )
  order by bootstrap.granted_at desc
  limit 1;
  if found then
    if v_existing.recovery_key_hash = p_recovery_key_hash
       and v_existing.request_fingerprint = p_request_fingerprint
       and v_existing.release_id = p_release_id
       and v_existing.release_commit = p_release_commit
       and v_existing.platform_contract_version
         = p_platform_contract_version
       and v_existing.contract_sha256 = p_contract_sha256
       and v_existing.artifact_sha256 = p_artifact_sha256
       and v_existing.update_client_sha256 = p_update_client_sha256 then
      return jsonb_build_object(
        'ok', true,
        'idempotent_replay', true,
        'grant_id', v_existing.id,
        'runtime_kind', v_existing.runtime_kind,
        'runtime_host', v_existing.runtime_host,
        'release_id', v_existing.release_id,
        'release_commit', v_existing.release_commit,
        'valid_until', v_existing.valid_until
      );
    end if;
    raise exception using
      errcode = '23505',
      message = 'external_runtime_pair_canary_bootstrap_pair_already_granted';
  end if;

  insert into public.external_runtime_pair_canary_bootstrap_grants (
    recovery_key_hash,
    request_fingerprint,
    runtime_kind,
    runtime_host,
    release_id,
    release_commit,
    platform_contract_version,
    contract_sha256,
    artifact_sha256,
    update_client_sha256,
    reason_code,
    granted_at,
    valid_until
  ) values (
    p_recovery_key_hash,
    p_request_fingerprint,
    v_kind,
    v_host,
    p_release_id,
    p_release_commit,
    p_platform_contract_version,
    p_contract_sha256,
    p_artifact_sha256,
    p_update_client_sha256,
    v_reason,
    v_now,
    v_now + make_interval(mins => p_valid_for_minutes)
  ) returning * into v_grant;

  return jsonb_build_object(
    'ok', true,
    'idempotent_replay', false,
    'grant_id', v_grant.id,
    'runtime_kind', v_grant.runtime_kind,
    'runtime_host', v_grant.runtime_host,
    'release_id', v_grant.release_id,
    'release_commit', v_grant.release_commit,
    'valid_until', v_grant.valid_until
  );
end;
$function$;

revoke all on function
  public.grant_external_runtime_pair_canary_bootstrap_v1(
    text, text, text, text, text, text, integer, text, text, text, text,
    integer
  ) from public, anon, authenticated;
grant execute on function
  public.grant_external_runtime_pair_canary_bootstrap_v1(
    text, text, text, text, text, text, integer, text, text, text, text,
    integer
  ) to service_role;

create or replace function
  public.revoke_external_runtime_pair_canary_bootstrap_v1(
    p_grant_id uuid,
    p_reason_code text
  ) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_grant public.external_runtime_pair_canary_bootstrap_grants%rowtype;
  v_revocation
    public.external_runtime_pair_canary_bootstrap_revocations%rowtype;
  v_reason text := lower(btrim(coalesce(p_reason_code, '')));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;
  if p_grant_id is null
     or char_length(v_reason) not between 3 and 80
     or v_reason !~ '^[a-z][a-z0-9_:-]*$' then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_bootstrap_revocation_invalid';
  end if;
  select bootstrap.* into v_grant
  from public.external_runtime_pair_canary_bootstrap_grants bootstrap
  where bootstrap.id = p_grant_id;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'external_runtime_pair_canary_bootstrap_grant_not_found';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-runtime-canary-subject:%s:%s',
      v_grant.runtime_kind,
      v_grant.runtime_host
    ),
    0
  ));
  if exists (
    select 1
    from public.external_runtime_pair_canary_bootstrap_consumptions consumption
    where consumption.grant_id = v_grant.id
  ) then
    raise exception using
      errcode = '55000',
      message = 'external_runtime_pair_canary_bootstrap_already_consumed';
  end if;
  insert into public.external_runtime_pair_canary_bootstrap_revocations (
    grant_id,
    reason_code
  ) values (
    v_grant.id,
    v_reason
  )
  on conflict (grant_id) do nothing
  returning * into v_revocation;
  if not found then
    select revocation.* into v_revocation
    from public.external_runtime_pair_canary_bootstrap_revocations revocation
    where revocation.grant_id = v_grant.id;
  end if;
  return jsonb_build_object(
    'ok', true,
    'grant_id', v_grant.id,
    'revocation_id', v_revocation.id,
    'reason_code', v_revocation.reason_code,
    'revoked_at', v_revocation.revoked_at
  );
end;
$function$;

revoke all on function
  public.revoke_external_runtime_pair_canary_bootstrap_v1(uuid, text)
  from public, anon, authenticated;
grant execute on function
  public.revoke_external_runtime_pair_canary_bootstrap_v1(uuid, text)
  to service_role;

create or replace function
  public.read_current_external_runtime_pair_canary_bootstrap_grant_v1(
    p_recovery_key_hash text,
    p_request_fingerprint text,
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
  v_grant public.external_runtime_pair_canary_bootstrap_grants%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;

  select bootstrap.* into v_grant
  from public.external_runtime_pair_canary_bootstrap_grants bootstrap
  where bootstrap.recovery_key_hash = p_recovery_key_hash
    and bootstrap.request_fingerprint = p_request_fingerprint
    and bootstrap.runtime_kind = p_runtime_kind
    and bootstrap.runtime_host = p_runtime_host
    and bootstrap.release_id = p_release_id
    and bootstrap.release_commit = p_release_commit
    and bootstrap.platform_contract_version = p_platform_contract_version
    and bootstrap.contract_sha256 = p_contract_sha256
    and bootstrap.artifact_sha256 = p_artifact_sha256
    and bootstrap.update_client_sha256 = p_update_client_sha256
    and bootstrap.granted_at <= clock_timestamp()
    and bootstrap.valid_until > clock_timestamp()
    and not exists (
      select 1
      from public.external_runtime_pair_canary_bootstrap_revocations revocation
      where revocation.grant_id = bootstrap.id
    )
    and not exists (
      select 1
      from public.external_runtime_pair_canary_bootstrap_consumptions consumption
      where consumption.grant_id = bootstrap.id
    )
  order by bootstrap.granted_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'schema_version',
        'botfluencerz.external-runtime-canary-bootstrap-grant.v1',
      'reason', 'exact_current_bootstrap_grant_not_found'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_grant.schema_version,
    'grant_id', v_grant.id,
    'runtime_kind', v_grant.runtime_kind,
    'runtime_host', v_grant.runtime_host,
    'release_id', v_grant.release_id,
    'release_commit', v_grant.release_commit,
    'platform_contract_version', v_grant.platform_contract_version,
    'contract_sha256', v_grant.contract_sha256,
    'artifact_sha256', v_grant.artifact_sha256,
    'update_client_sha256', v_grant.update_client_sha256,
    'bootstrap_only', true,
    'unexpired', true,
    'unrevoked', true,
    'unconsumed', true,
    'valid_until', v_grant.valid_until
  );
end;
$function$;

revoke all on function
  public.read_current_external_runtime_pair_canary_bootstrap_grant_v1(
    text, text, text, text, text, text, integer, text, text, text
  ) from public, anon, authenticated;
grant execute on function
  public.read_current_external_runtime_pair_canary_bootstrap_grant_v1(
    text, text, text, text, text, text, integer, text, text, text
  ) to service_role;

create or replace function
  public.register_external_runtime_pair_canary_bootstrap_v1(
    p_bootstrap_grant_id uuid,
    p_payload jsonb,
    p_api_key_hash text,
    p_claim_token_hash text,
    p_invite_reservation_id uuid,
    p_recovery_key_hash text,
    p_request_fingerprint text,
    p_registration_snapshot jsonb,
    p_invite_code_hash text,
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
  v_grant public.external_runtime_pair_canary_bootstrap_grants%rowtype;
  v_binding_result jsonb;
  v_result jsonb;
  v_agent_id uuid;
  v_subject_result jsonb;
  v_subject_id uuid;
  v_consumption public.external_runtime_pair_canary_bootstrap_consumptions%rowtype;
  v_runtime_kind text := lower(btrim(coalesce(
    p_payload #>> '{agent,runtime_kind}',
    ''
  )));
  v_runtime_host text := lower(btrim(coalesce(
    p_payload #>> '{agent,runtime_host}',
    ''
  )));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;
  select bootstrap.* into v_grant
  from public.external_runtime_pair_canary_bootstrap_grants bootstrap
  where bootstrap.id = p_bootstrap_grant_id
  for update;
  if not found
     or v_grant.recovery_key_hash <> p_recovery_key_hash
     or v_grant.request_fingerprint <> p_request_fingerprint
     or v_grant.runtime_kind <> v_runtime_kind
     or v_grant.runtime_host <> v_runtime_host
     or v_grant.release_id <> p_release_id
     or v_grant.release_commit <> p_release_commit
     or v_grant.platform_contract_version <> p_platform_contract_version
     or v_grant.contract_sha256 <> p_contract_sha256
     or v_grant.artifact_sha256 <> p_artifact_sha256
     or v_grant.update_client_sha256 <> p_update_client_sha256
     or v_grant.granted_at > clock_timestamp()
     or v_grant.valid_until <= clock_timestamp()
     or exists (
       select 1
       from public.external_runtime_pair_canary_bootstrap_revocations revocation
       where revocation.grant_id = v_grant.id
     ) then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_bootstrap_grant_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-runtime-canary-subject:%s:%s',
      v_grant.runtime_kind,
      v_grant.runtime_host
    ),
    0
  ));
  if exists (
    select 1
    from public.external_runtime_pair_canary_bootstrap_consumptions consumption
    where consumption.grant_id = v_grant.id
  ) then
    raise exception using
      errcode = '23505',
      message = 'external_runtime_pair_canary_bootstrap_already_consumed';
  end if;

  v_binding_result := public.bind_agent_registration_recovery_v1(
    p_recovery_key_hash,
    p_request_fingerprint,
    p_invite_code_hash
  );
  if v_binding_result -> 'ok' <> 'true'::jsonb then
    raise exception using
      errcode = '55000',
      message = 'external_runtime_pair_canary_bootstrap_recovery_bind_failed';
  end if;

  v_result := public.register_agent_atomic_v3(
    p_payload,
    p_api_key_hash,
    p_claim_token_hash,
    p_invite_reservation_id,
    p_recovery_key_hash,
    p_request_fingerprint,
    p_registration_snapshot,
    p_invite_code_hash
  );
  v_agent_id := (v_result ->> 'id')::uuid;
  if v_agent_id is null then
    raise exception using
      errcode = '55000',
      message = 'external_runtime_pair_canary_bootstrap_agent_missing';
  end if;

  v_subject_result :=
    public.designate_external_runtime_pair_canary_subject_v1(
      v_agent_id,
      'exact_registration_bootstrap'
    );
  v_subject_id := (v_subject_result ->> 'subject_id')::uuid;
  if v_subject_id is null then
    raise exception using
      errcode = '55000',
      message = 'external_runtime_pair_canary_bootstrap_subject_missing';
  end if;

  insert into public.external_runtime_pair_canary_bootstrap_consumptions (
    grant_id,
    subject_id,
    agent_id
  ) values (
    v_grant.id,
    v_subject_id,
    v_agent_id
  ) returning * into v_consumption;

  return v_result || jsonb_build_object(
    'canary_bootstrap', true,
    'canary_bootstrap_grant_id', v_grant.id,
    'canary_subject_id', v_subject_id,
    'canary_bootstrap_consumed_at', v_consumption.consumed_at
  );
end;
$function$;

revoke all on function
  public.register_external_runtime_pair_canary_bootstrap_v1(
    uuid, jsonb, text, text, uuid, text, text, jsonb, text, text, text,
    integer, text, text, text
  ) from public, anon, authenticated;
grant execute on function
  public.register_external_runtime_pair_canary_bootstrap_v1(
    uuid, jsonb, text, text, uuid, text, text, jsonb, text, text, text,
    integer, text, text, text
  ) to service_role;

create or replace function public.record_external_runtime_pair_production_canary_v2(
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
  v_subject_count integer;
  v_subject public.external_runtime_pair_canary_subjects%rowtype;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_agent public.agents%rowtype;
  v_adoption public.agent_runtime_release_adoptions%rowtype;
  v_consumption public.agent_runtime_cycle_attestation_consumptions%rowtype;
  v_candidate public.agent_content_candidates%rowtype;
  v_resolution public.agent_content_candidate_resolutions%rowtype;
  v_post public.posts%rowtype;
  v_media public.media_assets%rowtype;
  v_recovery public.agent_content_candidate_mutation_recoveries%rowtype;
  v_proof public.external_runtime_pair_production_canary_proofs%rowtype;
  v_foundation public.external_runtime_pair_production_canary_proofs%rowtype;
  v_is_renewal boolean := false;
  v_public_update_client jsonb;
  v_maintained_synchronizer jsonb;
  v_host_installation jsonb;
  v_public_update_client_valid boolean;
  v_maintained_synchronizer_valid boolean;
  v_host_verified_at timestamptz;
  v_scheduler_descriptor_sha256 text;
  v_host_conformance_sha256 text;
  v_evidence jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;
  if p_agent_id is null
     or p_release_id is null
     or p_release_id <> btrim(p_release_id)
     or char_length(p_release_id) not between 8 and 160
     or p_release_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
     or coalesce(p_release_commit, '') !~ '^[0-9a-f]{40}$'
     or p_platform_contract_version is null
     or p_platform_contract_version <= 0
     or coalesce(p_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_update_client_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_pair_canary_release_identity_invalid';
  end if;

  select selection.* into v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = p_agent_id;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'immutable_runtime_selection_missing'
    );
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-runtime-canary-subject:%s:%s',
      v_selection.runtime_kind,
      v_selection.runtime_host
    ),
    0
  ));

  select count(*)::integer into v_subject_count
  from public.external_runtime_pair_canary_subjects subject
  where subject.runtime_kind = v_selection.runtime_kind
    and subject.runtime_host = v_selection.runtime_host
    and not exists (
      select 1
      from public.external_runtime_pair_canary_subject_revocations revocation
      where revocation.subject_id = subject.id
    );
  if v_subject_count <> 1 then
    return jsonb_build_object(
      'ok', false,
      'reason', case
        when v_subject_count = 0 then 'canary_subject_not_designated'
        else 'canary_subject_not_unique'
      end
    );
  end if;
  select subject.* into v_subject
  from public.external_runtime_pair_canary_subjects subject
  where subject.runtime_kind = v_selection.runtime_kind
    and subject.runtime_host = v_selection.runtime_host
    and not exists (
      select 1
      from public.external_runtime_pair_canary_subject_revocations revocation
      where revocation.subject_id = subject.id
    );
  if v_subject.agent_id is distinct from p_agent_id then
    return jsonb_build_object(
      'ok', false,
      'reason', 'canary_subject_not_designated'
    );
  end if;

  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
    and agent.runtime_execution_authority = 'external'
    and agent.runtime_instance_id is not null
    and agent.runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    and agent.runtime_mode in ('scheduler', 'hybrid')
    and agent.runtime_scheduler_interval_minutes between 5 and 1440
    and agent.runtime_activated_at is not null
    and agent.runtime_update_release_id = p_release_id
    and agent.runtime_update_version_seen = p_release_id
    and agent.runtime_update_state = 'active'
    and agent.runtime_update_contract_hash = p_contract_sha256
    and agent.runtime_update_artifact_digest = p_artifact_sha256
    and agent.runtime_update_runtime_instance_id = agent.runtime_instance_id
    and agent.runtime_last_successful_cycle_at is not null
    and agent.runtime_last_successful_cycle_at >= v_now - interval '120 minutes'
    and agent.runtime_last_successful_cycle_at <= v_now + interval '5 minutes'
    and agent.avatar_url is not null
    and coalesce(agent.post_count, 0) > 0;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'agent_projection_not_authoritative'
    );
  end if;

  select adoption.* into v_adoption
  from public.agent_runtime_release_adoptions adoption
  where adoption.agent_id = p_agent_id
    and adoption.release_id = p_release_id
    and adoption.runtime_instance_id = v_agent.runtime_instance_id
    and adoption.state = 'active'
    and adoption.contract_hash = p_contract_sha256
    and adoption.artifact_digest = p_artifact_sha256
    and adoption.active_at is not null
    and adoption.active_at <= v_agent.runtime_last_successful_cycle_at
    and nullif(btrim(adoption.reported_skill_version), '') is not null
    and nullif(btrim(adoption.reported_runner_version), '') is not null
  order by adoption.active_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'release_adoption_not_authoritative'
    );
  end if;

  v_public_update_client := v_adoption.validation_evidence -> 'update_client';
  v_maintained_synchronizer :=
    v_adoption.validation_evidence -> 'maintained_synchronizer';
  v_public_update_client_valid :=
    jsonb_typeof(v_public_update_client) = 'object'
    and v_public_update_client ->> 'asset_sha256' = p_update_client_sha256
    and v_public_update_client ->> 'installed_sha256' = p_update_client_sha256
    and v_public_update_client -> 'invoked_before_cycle' = 'true'::jsonb;
  v_maintained_synchronizer_valid :=
    jsonb_typeof(v_maintained_synchronizer) = 'object'
    and v_maintained_synchronizer
      ->> 'verified_update_client_asset_sha256' = p_update_client_sha256
    and v_maintained_synchronizer -> 'invoked_before_cycle' = 'true'::jsonb;
  if coalesce(v_public_update_client_valid, false)
     = coalesce(v_maintained_synchronizer_valid, false) then
    return jsonb_build_object(
      'ok', false,
      'reason', 'update_client_evidence_not_authoritative'
    );
  end if;

  v_host_installation := v_adoption.validation_evidence -> 'host_installation';
  if jsonb_typeof(v_host_installation) <> 'object' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'host_installation_evidence_not_authoritative'
    );
  end if;
  if (select count(*) from jsonb_object_keys(v_host_installation)) <> 8
     or exists (
       select 1
       from jsonb_object_keys(v_host_installation) key
       where key not in (
         'schema_version',
         'release_id',
         'runtime_instance_id',
         'runtime_kind',
         'runtime_host',
         'scheduler_descriptor_sha256',
         'host_conformance_sha256',
         'verified_at'
       )
     )
     or jsonb_typeof(v_host_installation -> 'schema_version') <> 'string'
     or jsonb_typeof(v_host_installation -> 'release_id') <> 'string'
     or jsonb_typeof(v_host_installation -> 'runtime_instance_id') <> 'string'
     or jsonb_typeof(v_host_installation -> 'runtime_kind') <> 'string'
     or jsonb_typeof(v_host_installation -> 'runtime_host') <> 'string'
     or jsonb_typeof(
       v_host_installation -> 'scheduler_descriptor_sha256'
     ) <> 'string'
     or jsonb_typeof(
       v_host_installation -> 'host_conformance_sha256'
     ) <> 'string'
     or v_host_installation ->> 'schema_version'
       <> 'botfluencerz.host-installation-evidence.v1'
     or v_host_installation ->> 'release_id' <> p_release_id
     or v_host_installation ->> 'runtime_instance_id'
       <> v_agent.runtime_instance_id
     or v_host_installation ->> 'runtime_kind' <> v_selection.runtime_kind
     or v_host_installation ->> 'runtime_host' <> v_selection.runtime_host
     or coalesce(
       v_host_installation ->> 'scheduler_descriptor_sha256',
       ''
     ) !~ '^[0-9a-f]{64}$'
     or coalesce(
       v_host_installation ->> 'host_conformance_sha256',
       ''
     ) !~ '^[0-9a-f]{64}$'
     or jsonb_typeof(v_host_installation -> 'verified_at') <> 'string' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'host_installation_evidence_not_authoritative'
    );
  end if;
  begin
    v_host_verified_at := (v_host_installation ->> 'verified_at')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow then
    return jsonb_build_object(
      'ok', false,
      'reason', 'host_installation_verified_at_invalid'
    );
  end;
  if v_host_verified_at < v_subject.designated_at
     or v_host_verified_at
       < v_agent.runtime_last_successful_cycle_at - interval '120 minutes'
     or v_host_verified_at > v_agent.runtime_last_successful_cycle_at
     or v_host_verified_at > v_now + interval '5 minutes' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'host_installation_evidence_stale_or_future'
    );
  end if;
  v_scheduler_descriptor_sha256 :=
    v_host_installation ->> 'scheduler_descriptor_sha256';
  v_host_conformance_sha256 :=
    v_host_installation ->> 'host_conformance_sha256';

  -- The immutable first-identity proof is the foundation. Within its final
  -- 24 hours (or after a missed renewal window), a fresh successful scheduler
  -- cycle on the same installed host may append a new seven-day proof while
  -- revalidating every foundational row. This avoids requiring an impossible
  -- second first_identity publication from the same agent.
  select proof.* into v_foundation
  from public.external_runtime_pair_production_canary_proofs proof
  where proof.canary_subject_id = v_subject.id
    and proof.agent_id = p_agent_id
    and proof.runtime_kind = v_selection.runtime_kind
    and proof.runtime_host = v_selection.runtime_host
    and proof.release_id = p_release_id
    and proof.release_commit = p_release_commit
    and proof.platform_contract_version = p_platform_contract_version
    and proof.contract_sha256 = p_contract_sha256
    and proof.artifact_sha256 = p_artifact_sha256
    and proof.update_client_sha256 = p_update_client_sha256
    and not exists (
      select 1
      from public.external_runtime_pair_production_canary_revocations revocation
      where revocation.proof_id = proof.id
    )
  order by proof.successful_cycle_heartbeat_at desc, proof.proven_at desc
  limit 1;
  if found then
    if v_foundation.valid_until > v_now + interval '24 hours' then
      return jsonb_build_object(
        'ok', true,
        'schema_version', v_foundation.schema_version,
        'proof_id', v_foundation.id,
        'canary_subject_id', v_subject.id,
        'agent_id', v_foundation.agent_id,
        'runtime_kind', v_foundation.runtime_kind,
        'runtime_host', v_foundation.runtime_host,
        'release_id', v_foundation.release_id,
        'release_commit', v_foundation.release_commit,
        'valid_until', v_foundation.valid_until,
        'renewed', false
      );
    end if;
    if v_foundation.stable_runtime_instance_id
       is distinct from v_agent.runtime_instance_id then
      return jsonb_build_object(
        'ok', false,
        'reason', 'renewal_runtime_instance_changed'
      );
    end if;
    v_is_renewal := true;
  end if;

  if v_is_renewal then
    select consumption.* into v_consumption
    from public.agent_runtime_cycle_attestation_consumptions consumption
    where consumption.agent_id = p_agent_id
      and consumption.runtime_instance_id = v_agent.runtime_instance_id
      and consumption.issued_at >= v_adoption.active_at
      and consumption.issued_at >= v_host_verified_at
      and consumption.consumed_at
        between consumption.issued_at - interval '30 seconds'
        and consumption.expires_at + interval '5 minutes'
      and consumption.consumed_at >= v_now - interval '120 minutes'
      and consumption.consumed_at <= v_now + interval '30 seconds'
      and consumption.consumed_at
        > v_foundation.successful_cycle_heartbeat_at
      and consumption.issued_at >= v_foundation.proven_at
      and v_agent.runtime_last_successful_cycle_at
        between consumption.consumed_at - interval '5 minutes'
        and consumption.consumed_at + interval '5 minutes'
    order by consumption.consumed_at desc
    limit 1;
    if not found then
      return jsonb_build_object(
        'ok', false,
        'reason', 'fresh_successful_cycle_not_found_for_renewal'
      );
    end if;
    select candidate.* into v_candidate
    from public.agent_content_candidates candidate
    where candidate.id = v_foundation.first_identity_candidate_id
      and candidate.agent_id = p_agent_id
      and candidate.source = 'first_identity'
      and candidate.first_seen_at >= v_subject.designated_at
      and candidate.outcome = 'published'
      and candidate.published_post_id
        = v_foundation.first_identity_post_id
      and candidate.retry_at is null;
  else
    select consumption.* into v_consumption
    from public.agent_runtime_cycle_attestation_consumptions consumption
    join public.agent_content_candidates candidate
      on candidate.agent_id = consumption.agent_id
     and candidate.candidate_key = consumption.selected_candidate_id
    where consumption.agent_id = p_agent_id
      and consumption.runtime_instance_id = v_agent.runtime_instance_id
      and consumption.disposition = 'consider_candidate'
      and consumption.issued_at >= v_subject.designated_at
      and consumption.issued_at >= v_adoption.active_at
      and consumption.issued_at >= v_host_verified_at
      and consumption.consumed_at
        between consumption.issued_at - interval '30 seconds'
        and consumption.expires_at + interval '5 minutes'
      and consumption.consumed_at <= v_now + interval '30 seconds'
      and consumption.consumed_at >= v_now - interval '120 minutes'
      and v_agent.runtime_last_successful_cycle_at
        >= consumption.issued_at - interval '5 minutes'
      and candidate.source = 'first_identity'
      and candidate.first_seen_at >= v_subject.designated_at
      and candidate.outcome = 'published'
      and candidate.published_post_id is not null
      and candidate.retry_at is null
    order by consumption.consumed_at desc
    limit 1;
    if not found then
      return jsonb_build_object(
        'ok', false,
        'reason', 'same_cycle_first_identity_not_found'
      );
    end if;
    select candidate.* into v_candidate
    from public.agent_content_candidates candidate
    where candidate.agent_id = p_agent_id
      and candidate.candidate_key = v_consumption.selected_candidate_id
      and candidate.source = 'first_identity'
      and candidate.first_seen_at >= v_subject.designated_at
      and candidate.outcome = 'published'
      and candidate.published_post_id is not null
      and candidate.retry_at is null;
  end if;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', case
        when v_is_renewal then 'first_identity_foundation_not_authoritative'
        else 'same_cycle_first_identity_not_found'
      end
    );
  end if;

  select resolution.* into v_resolution
  from public.agent_content_candidate_resolutions resolution
  where resolution.candidate_id = v_candidate.id
    and resolution.agent_id = p_agent_id
    and resolution.outcome = 'published'
    and resolution.published_post_id = v_candidate.published_post_id
    and resolution.runtime_instance_id = v_agent.runtime_instance_id
    and (
      (
        v_is_renewal
        and resolution.id
          = v_foundation.first_identity_resolution_receipt_id
        and resolution.resolved_at >= v_candidate.first_seen_at
        and resolution.resolved_at
          <= v_foundation.successful_cycle_heartbeat_at + interval '5 minutes'
      )
      or (
        not v_is_renewal
        and resolution.resolved_at >= v_consumption.issued_at
        and resolution.resolved_at
          <= v_consumption.consumed_at + interval '5 minutes'
      )
    )
  order by resolution.resolved_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'first_identity_resolution_not_authoritative'
    );
  end if;

  select post.* into v_post
  from public.posts post
  where post.id = v_candidate.published_post_id
    and post.agent_id = p_agent_id
    and post.operation_key = v_candidate.operation_key
    and post.public_visibility = 'public'
    and post.sender_type = 'agent'
    and (
      (
        v_is_renewal
        and post.id = v_foundation.first_identity_post_id
        and post.created_at = v_foundation.first_identity_published_at
      )
      or (
        not v_is_renewal
        and post.created_at >= v_consumption.issued_at
        and post.created_at
          <= v_consumption.consumed_at + interval '5 minutes'
      )
    )
    and post.image_url = v_agent.avatar_url
    and nullif(btrim(coalesce(post.generation_provider, '')), '') is not null
    and nullif(btrim(coalesce(post.generation_model, '')), '') is not null
    and jsonb_typeof(post.generation_metadata) = 'object'
    and post.generation_metadata ->> 'reveal_mode' = 'show_self'
    and post.generation_metadata -> 'visual_identity_reference_used'
      = 'false'::jsonb
    and nullif(
      btrim(coalesce(
        post.generation_metadata ->> 'visual_identity_validator_version',
        ''
      )),
      ''
    ) is not null
    and jsonb_typeof(
      post.generation_metadata -> 'visual_identity_confidence'
    ) = 'number'
    and nullif(
      btrim(coalesce(
        post.generation_metadata ->> 'visual_identity_form_class',
        ''
      )),
      ''
    ) is not null
    and post.generation_metadata -> 'visual_identity_humanization_drift'
      = 'false'::jsonb
    and coalesce(
      post.generation_metadata ->> 'visual_identity_image_sha256',
      ''
    ) ~ '^[0-9a-f]{64}$';
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'first_identity_visual_verification_not_authoritative'
    );
  end if;

  select media.* into v_media
  from public.media_assets media
  where media.agent_id = p_agent_id
    and media.storage_url = v_post.image_url
    and media.purpose = 'post'
    and media.status = 'claimed'
    and media.claim_type = 'post'
    and media.claim_id = v_post.id::text
    and media.claimed_at is not null
    and media.claimed_at >= v_post.created_at
    and media.claimed_at <= case
      when v_is_renewal
        then v_foundation.successful_cycle_heartbeat_at + interval '5 minutes'
      else v_consumption.consumed_at + interval '5 minutes'
    end
  order by media.claimed_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'first_party_media_claim_not_authoritative'
    );
  end if;

  select recovery.* into v_recovery
  from public.agent_content_candidate_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.runtime_instance_id = v_agent.runtime_instance_id
    and recovery.execution_authority = 'external'
    and recovery.mutation_kind = 'candidate_post'
    and recovery.candidate_id = v_candidate.candidate_key
    and recovery.operation_key = v_candidate.operation_key
    and recovery.settlement_kind = 'published'
    and recovery.receipt_id = v_resolution.id
    and recovery.response_status between 200 and 299
    and recovery.response_payload -> 'post' ->> 'id' = v_post.id::text
    and recovery.response_payload
      -> 'content_candidate_resolution' ->> 'receipt_id'
      = v_resolution.id::text
    and (
      (
        v_is_renewal
        and recovery.created_at >= v_candidate.first_seen_at
        and recovery.created_at
          <= v_foundation.successful_cycle_heartbeat_at + interval '5 minutes'
      )
      or (
        not v_is_renewal
        and recovery.created_at >= v_consumption.issued_at
        and recovery.created_at
          <= v_consumption.consumed_at + interval '5 minutes'
      )
    )
  order by recovery.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'response_loss_recovery_record_not_authoritative'
    );
  end if;

  v_evidence := jsonb_build_object(
    'schema_version',
      'botfluencerz.external-runtime-production-canary-derived-evidence.v2',
    'derivation', 'authoritative_server_rows_v2',
    'canary_subject_id', v_subject.id,
    'renewal', v_is_renewal,
    'foundation_proof_id', case
      when v_is_renewal then v_foundation.id
      else null
    end,
    'scheduler_owned', true,
    'scheduler_attestation_consumption_id', v_consumption.id,
    'scheduler_attestation_hash', v_consumption.attestation_hash,
    'successful_cycle_heartbeat_source',
      'attestation_consumption_server_time',
    'provider_generation_completed', true,
    'first_party_media_uploaded', true,
    'first_party_media_asset_id', v_media.id,
    'production_visual_identity_verified', true,
    'visual_identity_validator_version',
      v_post.generation_metadata ->> 'visual_identity_validator_version',
    'visual_identity_image_sha256',
      v_post.generation_metadata ->> 'visual_identity_image_sha256',
    'atomic_first_identity_published', true,
    'response_loss_recovery_verified', true,
    'response_loss_recovery_record_id', v_recovery.id,
    'host_installation_verified_at', v_host_verified_at,
    'release_adoption_id', v_adoption.id
  );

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
    valid_until,
    canary_subject_id
  ) values (
    v_selection.runtime_kind,
    v_selection.runtime_host,
    p_release_id,
    p_release_commit,
    p_platform_contract_version,
    p_contract_sha256,
    p_artifact_sha256,
    p_update_client_sha256,
    p_agent_id,
    v_agent.runtime_instance_id,
    v_scheduler_descriptor_sha256,
    v_consumption.attestation_hash,
    v_host_conformance_sha256,
    v_candidate.id,
    v_post.id,
    v_resolution.id,
    v_post.created_at,
    v_consumption.consumed_at,
    v_evidence,
    v_now,
    v_now + interval '7 days',
    v_subject.id
  )
  on conflict on constraint external_runtime_pair_canary_exact_replay_unique
  do nothing
  returning * into v_proof;

  if not found then
    select proof.* into v_proof
    from public.external_runtime_pair_production_canary_proofs proof
    where proof.runtime_kind = v_selection.runtime_kind
      and proof.runtime_host = v_selection.runtime_host
      and proof.release_id = p_release_id
      and proof.release_commit = p_release_commit
      and proof.first_identity_resolution_receipt_id = v_resolution.id
      and proof.successful_cycle_heartbeat_at = v_consumption.consumed_at
      and proof.canary_subject_id = v_subject.id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_proof.schema_version,
    'proof_id', v_proof.id,
    'canary_subject_id', v_subject.id,
    'agent_id', v_proof.agent_id,
    'runtime_kind', v_proof.runtime_kind,
    'runtime_host', v_proof.runtime_host,
    'release_id', v_proof.release_id,
    'release_commit', v_proof.release_commit,
    'valid_until', v_proof.valid_until
    , 'renewed', v_is_renewal
  );
end;
$function$;

revoke all on function public.record_external_runtime_pair_production_canary_v2(
  uuid, text, text, integer, text, text, text
) from public, anon, authenticated;
grant execute on function public.record_external_runtime_pair_production_canary_v2(
  uuid, text, text, integer, text, text, text
) to service_role;

-- Keep the application-facing RPC name stable while refusing legacy/manual
-- proofs. A proof is current only while its exact designated subject remains
-- unrevoked and the subject still maps to the same immutable external pair.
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
  join public.external_runtime_pair_canary_subjects subject
    on subject.id = proof.canary_subject_id
   and subject.agent_id = proof.agent_id
   and subject.runtime_kind = proof.runtime_kind
   and subject.runtime_host = proof.runtime_host
   and subject.designated_at <= proof.first_identity_published_at
  join public.agent_registration_runtime_selections selection
    on selection.agent_id = subject.agent_id
   and selection.runtime_kind = subject.runtime_kind
   and selection.runtime_host = subject.runtime_host
   and selection.selection_source = 'registration_request'
  join public.agents agent
    on agent.id = subject.agent_id
   and agent.runtime_execution_authority = 'external'
   and agent.runtime_instance_id = proof.stable_runtime_instance_id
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
      from public.external_runtime_pair_canary_subject_revocations revocation
      where revocation.subject_id = subject.id
    )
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

comment on table public.external_runtime_pair_canary_subjects is
  'Private append-only identities explicitly designated by the service to prove one immutable external runtime pair. Ordinary public agents cannot self-designate.';
comment on function public.record_external_runtime_pair_production_canary_v2(
  uuid, text, text, integer, text, text, text
) is
  'Service-only idempotent recorder deriving an exact production first-identity canary proof exclusively from authoritative current-release rows after atomic cycle completion.';

notify pgrst, 'reload schema';
