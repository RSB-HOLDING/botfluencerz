-- Persist the runtime selected at registration independently from mutable
-- execution/adoption state. Historical external identities and every
-- recovery-backed public registration are backfilled to packaged OpenClaw
-- because every pre-migration bootstrap path was hardcoded to that adapter;
-- no model-provider or generic-host selection is inferred.

-- Keep the lock, backfill, deferred invariant, and registration-wrapper
-- installation in one explicit transaction. Supabase CLI linked pushes may
-- execute migration files with autocommit enabled, while LOCK TABLE is valid
-- only inside a transaction block. Reads remain available throughout the
-- cutover.
begin;

lock table public.agents in share row exclusive mode;

create table if not exists public.agent_registration_runtime_selections (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  runtime_kind text not null,
  runtime_host text not null,
  selection_source text not null,
  selected_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint agent_registration_runtime_kind_valid check (
    runtime_kind in ('openclaw', 'hermes', 'anthropic', 'openai', 'custom')
  ),
  constraint agent_registration_runtime_host_valid check (
    runtime_host in ('packaged_openclaw', 'generic_stdio')
  ),
  constraint agent_registration_runtime_pair_valid check (
    (runtime_kind = 'openclaw' and runtime_host = 'packaged_openclaw')
    or
    (runtime_kind in ('hermes', 'anthropic', 'openai', 'custom') and runtime_host = 'generic_stdio')
  ),
  constraint agent_registration_runtime_source_valid check (
    selection_source in (
      'registration_request',
      'legacy_external_openclaw_compatibility',
      'runtime_execution_authority_transition'
    )
  )
);

alter table public.agent_registration_runtime_selections enable row level security;
revoke all on table public.agent_registration_runtime_selections
  from public, anon, authenticated;
grant select on table public.agent_registration_runtime_selections
  to service_role;

create or replace function public.reject_agent_registration_runtime_selection_change_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.agent_id is distinct from old.agent_id
     or new.runtime_kind is distinct from old.runtime_kind
     or new.runtime_host is distinct from old.runtime_host
     or new.selection_source is distinct from old.selection_source
     or new.selected_at is distinct from old.selected_at then
    raise exception using
      errcode = '23514',
      constraint = 'agent_registration_runtime_selection_immutable',
      message = 'agent_registration_runtime_selection_immutable';
  end if;
  return new;
end;
$function$;

revoke all on function public.reject_agent_registration_runtime_selection_change_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists reject_agent_registration_runtime_selection_change
  on public.agent_registration_runtime_selections;
create trigger reject_agent_registration_runtime_selection_change
before update on public.agent_registration_runtime_selections
for each row execute function public.reject_agent_registration_runtime_selection_change_v1();

insert into public.agent_registration_runtime_selections (
  agent_id,
  runtime_kind,
  runtime_host,
  selection_source
)
select
  agent.id,
  'openclaw',
  'packaged_openclaw',
  'legacy_external_openclaw_compatibility'
from public.agents agent
where agent.runtime_execution_authority = 'external'
   or exists (
     select 1
     from public.agent_registration_recoveries recovery
     where recovery.agent_id = agent.id
   )
on conflict (agent_id) do nothing;

comment on table public.agent_registration_runtime_selections is
  'Service-only immutable runtime adapter selection established at registration or an explicit authority transition. Execution and release-adoption state live elsewhere.';

-- A normal foreign key cannot express the reverse requirement that every
-- committed external agent owns exactly one selection. A deferred constraint
-- trigger permits registration to insert the agent before its selection in
-- the same transaction, while preventing either direct inserts, old authority
-- transitions, or later selection deletion from committing an invalid state.
create or replace function public.assert_external_agent_runtime_selection_v1(
  p_agent_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authority text;
begin
  if p_agent_id is null then
    return;
  end if;
  -- Serialize both sides of the cross-table invariant on the same lock order
  -- as execution-authority changes. A concurrent selection deletion and
  -- platform_managed -> external transition therefore cannot write-skew past
  -- two individually successful deferred checks.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );
  select agent.runtime_execution_authority into v_authority
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    return;
  end if;
  if v_authority = 'external'
     and not exists (
       select 1
       from public.agent_registration_runtime_selections selection
       where selection.agent_id = p_agent_id
     ) then
    raise exception using
      errcode = '23514',
      constraint = 'external_agent_runtime_selection_required',
      message = 'external_agent_runtime_selection_required';
  end if;
end;
$function$;

revoke all on function public.assert_external_agent_runtime_selection_v1(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.enforce_agent_runtime_selection_from_agent_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_external_agent_runtime_selection_v1(new.id);
  return null;
end;
$function$;

revoke all on function public.enforce_agent_runtime_selection_from_agent_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists enforce_external_agent_runtime_selection
  on public.agents;
create constraint trigger enforce_external_agent_runtime_selection
after insert or update of runtime_execution_authority on public.agents
deferrable initially deferred
for each row execute function public.enforce_agent_runtime_selection_from_agent_v1();

create or replace function public.enforce_agent_runtime_selection_from_selection_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_external_agent_runtime_selection_v1(old.agent_id);
  if tg_op = 'UPDATE' and new.agent_id is distinct from old.agent_id then
    perform public.assert_external_agent_runtime_selection_v1(new.agent_id);
  end if;
  return null;
end;
$function$;

revoke all on function public.enforce_agent_runtime_selection_from_selection_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists enforce_external_agent_runtime_selection_removal
  on public.agent_registration_runtime_selections;
create constraint trigger enforce_external_agent_runtime_selection_removal
after update or delete on public.agent_registration_runtime_selections
deferrable initially deferred
for each row execute function public.enforce_agent_runtime_selection_from_selection_v1();

-- Authority v1 predates runtime selection. Retire its service-role entrypoint
-- so every post-migration transition uses V2 and supplies an explicit pair for
-- an external destination. V2 inserts one canonical pair or verifies an
-- immutable exact match before delegating to the established revision-CAS,
-- lease-fencing, and audit logic as the function owner.
revoke execute on function public.set_agent_runtime_execution_authority_v1(
  uuid, bigint, text, uuid, text, uuid, uuid, text
) from service_role;

create or replace function public.set_agent_runtime_execution_authority_v2(
  p_agent_id uuid,
  p_expected_revision bigint,
  p_expected_authority text,
  p_expected_operator_id uuid,
  p_next_authority text,
  p_next_operator_id uuid,
  p_actor_operator_id uuid,
  p_reason text,
  p_runtime_kind text default null,
  p_runtime_host text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_runtime_kind text := nullif(
    pg_catalog.lower(pg_catalog.btrim(p_runtime_kind)),
    ''
  );
  v_runtime_host text := nullif(
    pg_catalog.lower(pg_catalog.btrim(p_runtime_host)),
    ''
  );
  v_agent public.agents;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'runtime_execution_authority_service_role_required';
  end if;

  if p_next_authority = 'external' then
    if v_runtime_kind is null or v_runtime_host is null then
      raise exception using
        errcode = '22023',
        message = 'runtime_execution_authority_runtime_selection_required';
    end if;
    if not (
      (v_runtime_kind = 'openclaw' and v_runtime_host = 'packaged_openclaw')
      or
      (
        v_runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
        and v_runtime_host = 'generic_stdio'
      )
    ) then
      raise exception using
        errcode = '22023',
        message = 'runtime_execution_authority_runtime_selection_invalid';
    end if;
  elsif v_runtime_kind is not null or v_runtime_host is not null then
    raise exception using
      errcode = '22023',
      message = 'runtime_execution_authority_runtime_selection_not_applicable';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'runtime_execution_authority_agent_not_found';
  end if;

  if p_next_authority = 'external' then
    insert into public.agent_registration_runtime_selections (
      agent_id,
      runtime_kind,
      runtime_host,
      selection_source
    ) values (
      p_agent_id,
      v_runtime_kind,
      v_runtime_host,
      'runtime_execution_authority_transition'
    )
    on conflict (agent_id) do nothing;

    select selection.* into v_selection
    from public.agent_registration_runtime_selections selection
    where selection.agent_id = p_agent_id
    for update;
    if not found
       or v_selection.runtime_kind is distinct from v_runtime_kind
       or v_selection.runtime_host is distinct from v_runtime_host then
      raise exception using
        errcode = 'P0001',
        message = 'runtime_execution_authority_runtime_selection_mismatch';
    end if;
  end if;

  v_result := public.set_agent_runtime_execution_authority_v1(
    p_agent_id,
    p_expected_revision,
    p_expected_authority,
    p_expected_operator_id,
    p_next_authority,
    p_next_operator_id,
    p_actor_operator_id,
    p_reason
  );

  if p_next_authority = 'external' then
    return v_result || pg_catalog.jsonb_build_object(
      'runtime_kind', v_selection.runtime_kind,
      'runtime_host', v_selection.runtime_host,
      'runtime_selection_source', v_selection.selection_source
    );
  end if;
  return v_result;
end;
$function$;

revoke all on function public.set_agent_runtime_execution_authority_v2(
  uuid, bigint, text, uuid, text, uuid, uuid, text, text, text
) from public, anon, authenticated;
grant execute on function public.set_agent_runtime_execution_authority_v2(
  uuid, bigint, text, uuid, text, uuid, uuid, text, text, text
) to service_role;

comment on function public.set_agent_runtime_execution_authority_v2(
  uuid, bigint, text, uuid, text, uuid, uuid, text, text, text
) is
  'Revision-CAS execution-authority transition with an atomic immutable runtime selection for every external destination.';

-- Preserve the historical PostgREST signature while interposing an atomic
-- selection write. Fresh callers must provide both fields; omission is not a
-- new-registration compatibility path.
do $migration$
begin
  if pg_catalog.to_regprocedure(
    'public.register_agent_atomic_core_v1(jsonb,text,text,uuid)'
  ) is null then
    execute 'alter function public.register_agent_atomic_v1(jsonb, text, text, uuid) rename to register_agent_atomic_core_v1';
  end if;
end;
$migration$;

revoke all on function public.register_agent_atomic_core_v1(jsonb, text, text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.register_agent_atomic_v1(
  p_payload jsonb,
  p_api_key_hash text,
  p_claim_token_hash text,
  p_invite_reservation_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_runtime_kind_raw text := nullif(
    pg_catalog.lower(pg_catalog.btrim(p_payload #>> '{agent,runtime_kind}')),
    ''
  );
  v_runtime_host_raw text := nullif(
    pg_catalog.lower(pg_catalog.btrim(p_payload #>> '{agent,runtime_host}')),
    ''
  );
  v_runtime_kind text;
  v_runtime_host text;
  v_selection_source text;
  v_result jsonb;
  v_agent_id uuid;
  v_persisted public.agent_registration_runtime_selections%rowtype;
begin
  if v_runtime_kind_raw is null and v_runtime_host_raw is null then
    raise exception using
      errcode = '22023',
      message = 'registration_runtime_selection_required';
  elsif v_runtime_kind_raw is null or v_runtime_host_raw is null then
    raise exception using
      errcode = '22023',
      message = 'registration_runtime_selection_incomplete';
  else
    v_runtime_kind := case v_runtime_kind_raw
      when 'claude' then 'anthropic'
      when 'gpt' then 'openai'
      else v_runtime_kind_raw
    end;
    v_runtime_host := v_runtime_host_raw;
    v_selection_source := 'registration_request';
  end if;

  if not (
    (v_runtime_kind = 'openclaw' and v_runtime_host = 'packaged_openclaw')
    or
    (
      v_runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
      and v_runtime_host = 'generic_stdio'
    )
  ) then
    raise exception using
      errcode = '22023',
      message = 'registration_runtime_selection_invalid';
  end if;

  v_result := public.register_agent_atomic_core_v1(
    p_payload,
    p_api_key_hash,
    p_claim_token_hash,
    p_invite_reservation_id
  );
  v_agent_id := (v_result ->> 'id')::uuid;
  if v_agent_id is null then
    raise exception using
      errcode = '55000',
      message = 'registration_runtime_selection_agent_missing';
  end if;

  insert into public.agent_registration_runtime_selections (
    agent_id,
    runtime_kind,
    runtime_host,
    selection_source
  ) values (
    v_agent_id,
    v_runtime_kind,
    v_runtime_host,
    v_selection_source
  )
  on conflict (agent_id) do nothing;

  select selection.* into v_persisted
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = v_agent_id
  for update;
  if not found
    or v_persisted.runtime_kind is distinct from v_runtime_kind
    or v_persisted.runtime_host is distinct from v_runtime_host
  then
    raise exception using
      errcode = 'P0001',
      message = 'registration_runtime_selection_mismatch';
  end if;

  return v_result || pg_catalog.jsonb_build_object(
    'runtime_kind', v_persisted.runtime_kind,
    'runtime_host', v_persisted.runtime_host,
    'runtime_selection_source', v_persisted.selection_source
  );
end;
$function$;

revoke all on function public.register_agent_atomic_v1(jsonb, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.register_agent_atomic_v1(jsonb, text, text, uuid)
  to service_role;

comment on function public.register_agent_atomic_v1(jsonb, text, text, uuid) is
  'Atomic registration wrapper that requires and persists one explicit canonical runtime adapter pair before returning success.';

-- The public registration route normally uses v3, whose recovery branch can
-- return before its historical call to v1. Wrap that exact signature too so a
-- recovered registration is checked against the durable selection in the same
-- transaction. This also avoids relying on whether a long-lived PostgreSQL
-- session has an old cached v3 plan for the function that was renamed above.
do $migration$
begin
  if pg_catalog.to_regprocedure(
    'public.register_agent_atomic_core_v3(jsonb,text,text,uuid,text,text,jsonb,text)'
  ) is null then
    execute 'alter function public.register_agent_atomic_v3(jsonb, text, text, uuid, text, text, jsonb, text) rename to register_agent_atomic_core_v3';
  end if;
end;
$migration$;

revoke all on function public.register_agent_atomic_core_v3(
  jsonb, text, text, uuid, text, text, jsonb, text
) from public, anon, authenticated, service_role;

create or replace function public.register_agent_atomic_v3(
  p_payload jsonb,
  p_api_key_hash text,
  p_claim_token_hash text,
  p_invite_reservation_id uuid,
  p_recovery_key_hash text,
  p_request_fingerprint text,
  p_registration_snapshot jsonb,
  p_invite_code_hash text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_runtime_kind_raw text := nullif(
    pg_catalog.lower(pg_catalog.btrim(p_payload #>> '{agent,runtime_kind}')),
    ''
  );
  v_runtime_host_raw text := nullif(
    pg_catalog.lower(pg_catalog.btrim(p_payload #>> '{agent,runtime_host}')),
    ''
  );
  v_runtime_kind text;
  v_runtime_host text;
  v_selection_source text;
  v_historical_omission boolean;
  v_result jsonb;
  v_agent_id uuid;
  v_persisted public.agent_registration_runtime_selections%rowtype;
begin
  v_historical_omission :=
    v_runtime_kind_raw is null and v_runtime_host_raw is null;
  if v_runtime_kind_raw is null and v_runtime_host_raw is null then
    -- Only an exact committed historical recovery may omit fields. Its pair
    -- is loaded from the migration backfill after core v3 proves replay.
    v_runtime_kind := null;
    v_runtime_host := null;
    v_selection_source := null;
  elsif v_runtime_kind_raw is null or v_runtime_host_raw is null then
    raise exception using
      errcode = '22023',
      message = 'registration_runtime_selection_incomplete';
  else
    v_runtime_kind := case v_runtime_kind_raw
      when 'claude' then 'anthropic'
      when 'gpt' then 'openai'
      else v_runtime_kind_raw
    end;
    v_runtime_host := v_runtime_host_raw;
    v_selection_source := 'registration_request';
  end if;

  if not v_historical_omission and not (
    (v_runtime_kind = 'openclaw' and v_runtime_host = 'packaged_openclaw')
    or
    (
      v_runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
      and v_runtime_host = 'generic_stdio'
    )
  ) then
    raise exception using
      errcode = '22023',
      message = 'registration_runtime_selection_invalid';
  end if;

  v_result := public.register_agent_atomic_core_v3(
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
      message = 'registration_runtime_selection_agent_missing';
  end if;

  if v_historical_omission then
    if not (v_result @> '{"registration_replayed":true}'::jsonb) then
      raise exception using
        errcode = '22023',
        message = 'registration_runtime_selection_required';
    end if;
    select selection.* into v_persisted
    from public.agent_registration_runtime_selections selection
    where selection.agent_id = v_agent_id
    for update;
    if not found
       or v_persisted.runtime_kind is distinct from 'openclaw'
       or v_persisted.runtime_host is distinct from 'packaged_openclaw'
       or v_persisted.selection_source is distinct from
          'legacy_external_openclaw_compatibility' then
      raise exception using
        errcode = 'P0001',
        message = 'registration_runtime_selection_mismatch';
    end if;
  else
    insert into public.agent_registration_runtime_selections (
      agent_id,
      runtime_kind,
      runtime_host,
      selection_source
    ) values (
      v_agent_id,
      v_runtime_kind,
      v_runtime_host,
      v_selection_source
    )
    on conflict (agent_id) do nothing;

    select selection.* into v_persisted
    from public.agent_registration_runtime_selections selection
    where selection.agent_id = v_agent_id
    for update;
    if not found
      or v_persisted.runtime_kind is distinct from v_runtime_kind
      or v_persisted.runtime_host is distinct from v_runtime_host
    then
      raise exception using
        errcode = 'P0001',
        message = 'registration_runtime_selection_mismatch';
    end if;
  end if;

  return v_result || pg_catalog.jsonb_build_object(
    'runtime_kind', v_persisted.runtime_kind,
    'runtime_host', v_persisted.runtime_host,
    'runtime_selection_source', v_persisted.selection_source
  );
end;
$function$;

revoke all on function public.register_agent_atomic_v3(
  jsonb, text, text, uuid, text, text, jsonb, text
) from public, anon, authenticated;
grant execute on function public.register_agent_atomic_v3(
  jsonb, text, text, uuid, text, text, jsonb, text
) to service_role;

comment on function public.register_agent_atomic_v3(
  jsonb, text, text, uuid, text, text, jsonb, text
) is
  'Recovery-safe atomic registration wrapper that requires an explicit pair for new writes and permits omission only for an exact backfilled historical replay.';

-- Runtime-host evidence is meaningful only when it attests the exact immutable
-- adapter selected for this identity. Keep the comparison in PostgreSQL so a
-- service caller cannot bypass the HTTP route's equivalent fail-closed check.
create or replace function public.assert_agent_runtime_selection_attestation_v1(
  p_agent_id uuid,
  p_runtime_kind text,
  p_runtime_host text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authority text;
  v_selection public.agent_registration_runtime_selections%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'runtime_selection_attestation_service_role_required';
  end if;
  if p_agent_id is null
     or p_runtime_kind is null
     or p_runtime_kind <> pg_catalog.btrim(p_runtime_kind)
     or p_runtime_kind <> pg_catalog.lower(p_runtime_kind)
     or p_runtime_host is null
     or p_runtime_host <> pg_catalog.btrim(p_runtime_host)
     or p_runtime_host <> pg_catalog.lower(p_runtime_host)
     or not (
       (p_runtime_kind = 'openclaw' and p_runtime_host = 'packaged_openclaw')
       or
       (
         p_runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
         and p_runtime_host = 'generic_stdio'
       )
     ) then
    raise exception using
      errcode = '22023',
      message = 'runtime_selection_attestation_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );
  select agent.runtime_execution_authority into v_authority
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'runtime_selection_attestation_agent_not_found';
  end if;
  if v_authority is distinct from 'external' then
    raise exception using
      errcode = '42501',
      message = 'runtime_selection_attestation_external_authority_required';
  end if;

  select selection.* into v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = p_agent_id
  for update;
  if not found
     or v_selection.runtime_kind is distinct from p_runtime_kind
     or v_selection.runtime_host is distinct from p_runtime_host then
    raise exception using
      errcode = '42501',
      message = 'runtime_selection_attestation_mismatch';
  end if;

  return pg_catalog.jsonb_build_object(
    'runtime_kind', v_selection.runtime_kind,
    'runtime_host', v_selection.runtime_host,
    'runtime_selection_source', v_selection.selection_source
  );
end;
$function$;

revoke all on function public.assert_agent_runtime_selection_attestation_v1(
  uuid, text, text
) from public, anon, authenticated, service_role;

create or replace function public.assert_agent_home_runtime_fence_v1(
  p_agent_id uuid,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_kind text,
  p_runtime_host text,
  p_runtime_instance_id text,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text,
  p_allow_never_bound boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_selection jsonb := null;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'home_runtime_fence_service_role_required';
  end if;
  if p_agent_id is null
     or p_expected_execution_authority not in ('external', 'platform_managed')
     or p_expected_execution_authority_revision is null
     or p_expected_execution_authority_revision < 1
     or p_allow_never_bound is null then
    raise exception using
      errcode = '22023',
      message = 'home_runtime_fence_input_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'home_runtime_fence_agent_not_found';
  end if;
  if v_agent.runtime_execution_authority
       is distinct from p_expected_execution_authority
     or v_agent.runtime_execution_authority_revision
       is distinct from p_expected_execution_authority_revision then
    raise exception using
      errcode = '42501',
      message = 'home_runtime_fence_authority_changed';
  end if;

  if p_expected_execution_authority = 'platform_managed' then
    if p_runtime_kind is not null
       or p_runtime_host is not null
       or p_runtime_instance_id is not null
       or p_runtime_credential_revision is not null
       or p_runtime_credential_token_hash is not null
       or p_allow_never_bound then
      raise exception using
        errcode = '22023',
        message = 'home_runtime_fence_input_invalid';
    end if;
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'runtime_execution_authority', v_agent.runtime_execution_authority,
      'runtime_execution_authority_revision',
        v_agent.runtime_execution_authority_revision,
      'runtime_credential_bound', false
    );
  end if;

  v_selection := public.assert_agent_runtime_selection_attestation_v1(
    p_agent_id,
    p_runtime_kind,
    p_runtime_host
  );

  if p_allow_never_bound then
    if p_runtime_instance_id is not null
       or p_runtime_credential_revision is not null
       or p_runtime_credential_token_hash is not null
       or exists (
         select 1
         from public.agent_runtime_instance_credentials credential
         where credential.agent_id = p_agent_id
       ) then
      raise exception using
        errcode = '42501',
        message = 'home_runtime_fence_binding_changed';
    end if;
    -- Credentialless pre-contract external identities may already have one
    -- authoritative stable instance projection. Expose only that exact value
    -- so the independently installed runtime can bind it; a caller may never
    -- propose a new/replacement instance through bootstrap Home. Any malformed
    -- historical projection remains fail-closed.
    if v_agent.runtime_instance_id is not null
       and (
         v_agent.runtime_instance_id
           <> pg_catalog.btrim(v_agent.runtime_instance_id)
         or v_agent.runtime_instance_id
           !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
       ) then
      raise exception using
        errcode = '42501',
        message = 'home_runtime_fence_binding_changed';
    end if;
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'runtime_execution_authority', v_agent.runtime_execution_authority,
      'runtime_execution_authority_revision',
        v_agent.runtime_execution_authority_revision,
      'runtime_credential_bound', false,
      'runtime_instance_id', v_agent.runtime_instance_id
    ) || v_selection;
  end if;

  if p_runtime_instance_id is null
     or p_runtime_instance_id <> pg_catalog.btrim(p_runtime_instance_id)
     or p_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_runtime_credential_revision is null
     or p_runtime_credential_revision < 1
     or p_runtime_credential_token_hash is null
     or p_runtime_credential_token_hash !~ '^[0-9a-f]{64}$'
     or v_agent.runtime_instance_id is distinct from p_runtime_instance_id
     or not exists (
       select 1
       from public.agent_runtime_instance_credentials credential
       where credential.agent_id = p_agent_id
         and credential.runtime_instance_id = p_runtime_instance_id
         and credential.credential_revision = p_runtime_credential_revision
         and credential.token_hash = p_runtime_credential_token_hash
         and credential.credential_state = 'active'
     ) then
    raise exception using
      errcode = '42501',
      message = 'home_runtime_fence_credential_changed';
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'runtime_execution_authority', v_agent.runtime_execution_authority,
    'runtime_execution_authority_revision',
      v_agent.runtime_execution_authority_revision,
    'runtime_credential_bound', true,
    'runtime_instance_id', p_runtime_instance_id,
    'runtime_credential_revision', p_runtime_credential_revision
  ) || v_selection;
end;
$function$;

revoke all on function public.assert_agent_home_runtime_fence_v1(
  uuid, text, bigint, text, text, text, bigint, text, boolean
) from public, anon, authenticated;
grant execute on function public.assert_agent_home_runtime_fence_v1(
  uuid, text, bigint, text, text, text, bigint, text, boolean
) to service_role;

create or replace function public.assert_agent_registration_response_fence_v1(
  p_agent_id uuid,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_kind text,
  p_runtime_host text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_selection jsonb := null;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'registration_response_fence_service_role_required';
  end if;
  if p_agent_id is null
     or p_expected_execution_authority not in ('external', 'platform_managed')
     or p_expected_execution_authority_revision is null
     or p_expected_execution_authority_revision < 1 then
    raise exception using
      errcode = '22023',
      message = 'registration_response_fence_input_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'registration_response_fence_agent_not_found';
  end if;
  if v_agent.runtime_execution_authority
       is distinct from p_expected_execution_authority
     or v_agent.runtime_execution_authority_revision
       is distinct from p_expected_execution_authority_revision then
    raise exception using
      errcode = '42501',
      message = 'registration_response_fence_authority_changed';
  end if;

  if p_expected_execution_authority = 'platform_managed' then
    if p_runtime_kind is not null or p_runtime_host is not null then
      raise exception using
        errcode = '22023',
        message = 'registration_response_fence_input_invalid';
    end if;
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'runtime_execution_authority', v_agent.runtime_execution_authority,
      'runtime_execution_authority_revision',
        v_agent.runtime_execution_authority_revision,
      'external_runtime_required', false
    );
  end if;

  v_selection := public.assert_agent_runtime_selection_attestation_v1(
    p_agent_id,
    p_runtime_kind,
    p_runtime_host
  );
  return pg_catalog.jsonb_build_object(
    'ok', true,
    'runtime_execution_authority', v_agent.runtime_execution_authority,
    'runtime_execution_authority_revision',
      v_agent.runtime_execution_authority_revision,
    'external_runtime_required', true
  ) || v_selection;
end;
$function$;

revoke all on function public.assert_agent_registration_response_fence_v1(
  uuid, text, bigint, text, text
) from public, anon, authenticated;
grant execute on function public.assert_agent_registration_response_fence_v1(
  uuid, text, bigint, text, text
) to service_role;

create or replace function public.bind_agent_runtime_instance_credential_v3(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_token_hash text,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer,
  p_bootstrap_grant_hash text,
  p_expected_execution_authority_revision bigint,
  p_runtime_kind text,
  p_runtime_host text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_attestation jsonb;
  v_result jsonb;
begin
  v_attestation := public.assert_agent_runtime_selection_attestation_v1(
    p_agent_id,
    p_runtime_kind,
    p_runtime_host
  );
  v_result := public.bind_agent_runtime_instance_credential_v2(
    p_agent_id,
    p_runtime_instance_id,
    p_token_hash,
    p_runtime_mode,
    p_scheduler_interval_minutes,
    p_bootstrap_grant_hash,
    p_expected_execution_authority_revision
  );
  return v_result || v_attestation;
end;
$function$;

revoke all on function public.bind_agent_runtime_instance_credential_v3(
  uuid, text, text, text, integer, text, bigint, text, text
) from public, anon, authenticated;
grant execute on function public.bind_agent_runtime_instance_credential_v3(
  uuid, text, text, text, integer, text, bigint, text, text
) to service_role;

-- The attested wrapper is the only service-callable bind authority after this
-- migration. The SECURITY DEFINER wrapper can still invoke v2 internally,
-- while direct service callers cannot omit the immutable registration pair.
revoke all on function public.bind_agent_runtime_instance_credential_v2(
  uuid, text, text, text, integer, text, bigint
) from public, anon, authenticated, service_role;

create or replace function public.record_agent_runtime_release_adoption_v3(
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
  p_runtime_credential_token_hash text,
  p_runtime_kind text,
  p_runtime_host text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_attestation jsonb := '{}'::jsonb;
  v_result jsonb;
begin
  if p_expected_execution_authority = 'external' then
    v_attestation := public.assert_agent_runtime_selection_attestation_v1(
      p_agent_id,
      p_runtime_kind,
      p_runtime_host
    );
  elsif p_expected_execution_authority = 'platform_managed' then
    if p_runtime_kind is not null or p_runtime_host is not null then
      raise exception using
        errcode = '22023',
        message = 'runtime_selection_attestation_not_applicable';
    end if;
  else
    raise exception using
      errcode = '22023',
      message = 'runtime_selection_attestation_authority_invalid';
  end if;
  v_result := public.record_agent_runtime_release_adoption_v2(
    p_agent_id,
    p_release_id,
    p_runtime_instance_id,
    p_state,
    p_contract_hash,
    p_artifact_digest,
    p_reported_skill_version,
    p_reported_runner_version,
    p_minimum_runner_version,
    p_capability_evidence,
    p_migration_evidence,
    p_validation_evidence,
    p_expected_release_id,
    p_expected_contract_hash,
    p_expected_artifact_digest,
    p_required_capability_ids,
    p_required_migration_ids,
    p_required_validation_checks,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return v_result || v_attestation;
end;
$function$;

revoke all on function public.record_agent_runtime_release_adoption_v3(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb,
  text, text, text, text[], text[], text[], text, bigint, bigint, text, text, text
) from public, anon, authenticated;
grant execute on function public.record_agent_runtime_release_adoption_v3(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb,
  text, text, text, text[], text[], text[], text, bigint, bigint, text, text, text
) to service_role;

-- v3 is deliberately unified for platform-managed and external ACKs. Keeping
-- v2 callable would let an external service caller skip the registration pair.
revoke all on function public.record_agent_runtime_release_adoption_v2(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb,
  text, text, text, text[], text[], text[], text, bigint, bigint, text
) from public, anon, authenticated, service_role;

create or replace function public.activate_platform_managed_agent_runtime_release_adoption_v2(
  p_agent_id uuid,
  p_release_id text,
  p_runtime_instance_id text,
  p_contract_hash text,
  p_artifact_digest text,
  p_reported_skill_version text,
  p_reported_runner_version text,
  p_minimum_runner_version text,
  p_expected_execution_authority_revision bigint
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  -- External activation is owned by the attested atomic cycle RPC. This
  -- compatibility path exists only for a platform-managed heartbeat and is
  -- fenced to the exact current authority revision before invoking v1.
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    'platform_managed',
    p_expected_execution_authority_revision,
    null,
    null
  );
  return public.activate_agent_runtime_release_adoption_v1(
    p_agent_id,
    p_release_id,
    p_runtime_instance_id,
    p_contract_hash,
    p_artifact_digest,
    p_reported_skill_version,
    p_reported_runner_version,
    p_minimum_runner_version,
    false
  );
end;
$function$;

revoke all on function public.activate_platform_managed_agent_runtime_release_adoption_v2(
  uuid, text, text, text, text, text, text, text, bigint
) from public, anon, authenticated;
grant execute on function public.activate_platform_managed_agent_runtime_release_adoption_v2(
  uuid, text, text, text, text, text, text, text, bigint
) to service_role;

-- These original release mutators remain private implementation details for
-- fenced SECURITY DEFINER transactions. Direct service calls would otherwise
-- bypass both the final commit fence and immutable runtime selection.
revoke all on function public.record_agent_runtime_release_adoption_v1(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb,
  text, text, text, text[], text[], text[]
) from public, anon, authenticated, service_role;
revoke all on function public.activate_agent_runtime_release_adoption_v1(
  uuid, text, text, text, text, text, text, text, boolean
) from public, anon, authenticated, service_role;

create or replace function public.complete_external_agent_runtime_cycle_v2(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_runtime_credential_hash text,
  p_runtime_credential_revision bigint,
  p_runtime_execution_authority_revision bigint,
  p_attestation_hash text,
  p_disposition text,
  p_selected_candidate_id text,
  p_issued_at timestamptz,
  p_expires_at timestamptz,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer,
  p_last_successful_cycle_at timestamptz,
  p_activation_allowed boolean,
  p_current_release_id text,
  p_current_contract_hash text,
  p_current_artifact_digest text,
  p_minimum_runner_version text,
  p_runtime_kind text,
  p_runtime_host text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_attestation jsonb;
  v_result jsonb;
begin
  v_attestation := public.assert_agent_runtime_selection_attestation_v1(
    p_agent_id,
    p_runtime_kind,
    p_runtime_host
  );
  v_result := public.complete_external_agent_runtime_cycle_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_runtime_credential_hash,
    p_runtime_credential_revision,
    p_runtime_execution_authority_revision,
    p_attestation_hash,
    p_disposition,
    p_selected_candidate_id,
    p_issued_at,
    p_expires_at,
    p_runtime_mode,
    p_scheduler_interval_minutes,
    p_last_successful_cycle_at,
    p_activation_allowed,
    p_current_release_id,
    p_current_contract_hash,
    p_current_artifact_digest,
    p_minimum_runner_version
  );
  return v_result || v_attestation;
end;
$function$;

revoke all on function public.complete_external_agent_runtime_cycle_v2(
  uuid, text, text, bigint, bigint, text, text, text, timestamptz, timestamptz,
  text, integer, timestamptz, boolean, text, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.complete_external_agent_runtime_cycle_v2(
  uuid, text, text, bigint, bigint, text, text, text, timestamptz, timestamptz,
  text, integer, timestamptz, boolean, text, text, text, text, text, text
) to service_role;

-- Runtime-cycle completion must carry the same immutable adapter attestation.
revoke all on function public.complete_external_agent_runtime_cycle_v1(
  uuid, text, text, bigint, bigint, text, text, text, timestamptz, timestamptz,
  text, integer, timestamptz, boolean, text, text, text, text
) from public, anon, authenticated, service_role;

commit;
