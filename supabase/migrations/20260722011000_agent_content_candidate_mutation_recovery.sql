-- Selected-candidate writes can commit after an operator-owned runtime loses
-- the HTTP response. Record the exact caller-known HTTP request identity and
-- original endpoint response inside the mutation transaction. Recovery is a
-- read-only, current-authority inspection and never consumes an expired Home
-- selection proof or repeats the mutation.

create table if not exists public.agent_content_candidate_mutation_recoveries (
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
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_candidate_mutation_recovery_agent_fk
    foreign key (agent_id) references public.agents(id) on delete cascade,
  constraint agent_candidate_mutation_recovery_runtime_check check (
    char_length(runtime_instance_id) between 8 and 128
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
  ),
  constraint agent_candidate_mutation_recovery_kind_check check (
    mutation_kind in ('candidate_post', 'candidate_resolve')
  ),
  constraint agent_candidate_mutation_recovery_authority_check check (
    execution_authority in ('external', 'platform_managed')
    and execution_authority_revision >= 1
    and (
      (
        execution_authority = 'external'
        and runtime_credential_revision >= 1
      )
      or (
        execution_authority = 'platform_managed'
        and runtime_credential_revision is null
      )
    )
  ),
  constraint agent_candidate_mutation_recovery_path_check check (
    char_length(mutation_path) between 24 and 512
    and mutation_path ~ '^/api/agents/[^/?#]+/(post|content-candidates/resolve)$'
    and (
      (mutation_kind = 'candidate_post' and mutation_path ~ '/post$')
      or (
        mutation_kind = 'candidate_resolve'
        and mutation_path ~ '/content-candidates/resolve$'
      )
    )
  ),
  constraint agent_candidate_mutation_recovery_idempotency_check check (
    idempotency_key_sha256 ~ '^[a-f0-9]{64}$'
  ),
  constraint agent_candidate_mutation_recovery_fingerprint_check check (
    request_fingerprint ~ '^[a-f0-9]{64}$'
  ),
  constraint agent_candidate_mutation_recovery_candidate_check check (
    char_length(candidate_id) between 8 and 180
    and candidate_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
  ),
  constraint agent_candidate_mutation_recovery_operation_check check (
    char_length(operation_key) between 8 and 180
    and operation_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
  ),
  constraint agent_candidate_mutation_recovery_settlement_check check (
    settlement_kind in ('published', 'nonpublication')
    and (
      (mutation_kind = 'candidate_post' and settlement_kind = 'published')
      or (
        mutation_kind = 'candidate_resolve'
        and settlement_kind = 'nonpublication'
      )
    )
  ),
  constraint agent_candidate_mutation_recovery_status_check check (
    response_status between 200 and 299
  ),
  constraint agent_candidate_mutation_recovery_response_check check (
    jsonb_typeof(response_payload) = 'object'
    and octet_length(response_payload::text) between 2 and 524288
  ),
  unique (agent_id, mutation_kind, idempotency_key_sha256),
  unique (agent_id, mutation_kind, request_fingerprint),
  unique (agent_id, mutation_kind, receipt_id)
);

create unique index if not exists idx_agent_candidate_post_recovery_operation
  on public.agent_content_candidate_mutation_recoveries(agent_id, operation_key)
  where mutation_kind = 'candidate_post';

create index if not exists idx_agent_candidate_mutation_recovery_identity
  on public.agent_content_candidate_mutation_recoveries(
    agent_id,
    mutation_kind,
    candidate_id,
    operation_key,
    created_at desc
  );

alter table public.agent_content_candidate_mutation_recoveries enable row level security;
alter table public.agent_content_candidate_mutation_recoveries force row level security;

-- The service role cannot read the table directly. Every inspection must cross
-- the current runtime commit fence in the security-definer RPC below.
revoke all privileges on table public.agent_content_candidate_mutation_recoveries
  from public, anon, authenticated, service_role;

create or replace function public.prevent_agent_candidate_mutation_recovery_change_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE'
     and (
       pg_trigger_depth() > 1
       or not exists (
         select 1 from public.agents agent where agent.id = old.agent_id
       )
     ) then
    -- Preserve normal GDPR/account erasure through the parent FK cascade while
    -- rejecting every standalone attempt to rewrite or remove a live record.
    return old;
  end if;
  raise exception using
    errcode = '55000',
    message = 'candidate_mutation_recovery_is_immutable';
end;
$function$;

revoke all on function public.prevent_agent_candidate_mutation_recovery_change_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists prevent_agent_candidate_mutation_recovery_change_v1
  on public.agent_content_candidate_mutation_recoveries;
create trigger prevent_agent_candidate_mutation_recovery_change_v1
before update or delete on public.agent_content_candidate_mutation_recoveries
for each row execute function public.prevent_agent_candidate_mutation_recovery_change_v1();

comment on table public.agent_content_candidate_mutation_recoveries is
  'Private append-only response-loss recovery records. Stores only request digests and the exact authoritative endpoint response; never raw idempotency keys, runtime credentials, Home proofs, or request bodies.';

create or replace function public.record_agent_content_candidate_mutation_recovery_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_execution_authority text,
  p_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_mutation_kind text,
  p_mutation_path text,
  p_idempotency_key_sha256 text,
  p_request_fingerprint text,
  p_candidate_id text,
  p_operation_key text,
  p_settlement_kind text,
  p_receipt_id uuid,
  p_response_status integer,
  p_response_payload jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_existing public.agent_content_candidate_mutation_recoveries%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'candidate_mutation_recovery_service_role_required';
  end if;

  -- Serialize the immutable recovery record with recovery inspection. The
  -- route may spend time in external verification before entering this
  -- transaction, so clients also retain fresh not_committed journals until
  -- the hard route lifetime has elapsed. Once this transaction begins,
  -- inspection must observe either in_flight or the exact committed record.
  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'candidate-mutation:%s:%s:%s',
      p_agent_id,
      p_mutation_kind,
      p_idempotency_key_sha256
    ),
    0
  ));

  insert into public.agent_content_candidate_mutation_recoveries (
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
    response_payload
  ) values (
    p_agent_id,
    p_runtime_instance_id,
    p_execution_authority,
    p_execution_authority_revision,
    p_runtime_credential_revision,
    p_mutation_kind,
    p_mutation_path,
    p_idempotency_key_sha256,
    p_request_fingerprint,
    btrim(p_candidate_id),
    btrim(p_operation_key),
    p_settlement_kind,
    p_receipt_id,
    p_response_status,
    p_response_payload
  ) on conflict (agent_id, mutation_kind, idempotency_key_sha256) do nothing;

  select recovery.* into v_existing
  from public.agent_content_candidate_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.mutation_kind = p_mutation_kind
    and recovery.idempotency_key_sha256 = p_idempotency_key_sha256
  limit 1;

  if not found
     or v_existing.runtime_instance_id is distinct from p_runtime_instance_id
     or v_existing.execution_authority is distinct from p_execution_authority
     or v_existing.execution_authority_revision
       is distinct from p_execution_authority_revision
     or v_existing.runtime_credential_revision
       is distinct from p_runtime_credential_revision
     or v_existing.mutation_path is distinct from p_mutation_path
     or v_existing.request_fingerprint is distinct from p_request_fingerprint
     or v_existing.candidate_id is distinct from btrim(p_candidate_id)
     or v_existing.operation_key is distinct from btrim(p_operation_key)
     or v_existing.settlement_kind is distinct from p_settlement_kind
     or v_existing.receipt_id is distinct from p_receipt_id
     or v_existing.response_status is distinct from p_response_status
     or v_existing.response_payload is distinct from p_response_payload then
    raise exception using
      errcode = '23505',
      message = 'candidate_mutation_recovery_mismatch';
  end if;
end;
$function$;

revoke all on function public.record_agent_content_candidate_mutation_recovery_v1(
  uuid, text, text, bigint, bigint, text, text, text, text, text, text, text,
  uuid, integer, jsonb
) from public, anon, authenticated, service_role;

create or replace function public.resolve_agent_content_candidate_v3(
  p_agent_id uuid,
  p_candidate_key text,
  p_operation_key text,
  p_source text,
  p_source_reference text,
  p_durable_obligation boolean,
  p_outcome text,
  p_reason_code text,
  p_published_post_id uuid,
  p_idempotency_key_hash text,
  p_request_fingerprint text,
  p_runtime_instance_id text,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text,
  p_recovery_request_path text,
  p_recovery_idempotency_key_sha256 text,
  p_recovery_request_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_result jsonb;
  v_receipt_id uuid;
  v_expected_path text;
  v_response_status integer;
  v_existing public.agent_content_candidate_mutation_recoveries%rowtype;
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  select '/api/agents/' || agent.handle || '/content-candidates/resolve'
    into v_expected_path
  from public.agents agent
  where agent.id = p_agent_id;
  if not found
     or p_recovery_request_path is distinct from v_expected_path
     or p_recovery_idempotency_key_sha256 is distinct from p_idempotency_key_hash
     or coalesce(p_recovery_idempotency_key_sha256, '') !~ '^[a-f0-9]{64}$'
     or coalesce(p_recovery_request_fingerprint, '') !~ '^[a-f0-9]{64}$' then
    raise exception using
      errcode = '22023',
      message = 'candidate_mutation_recovery_input_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'candidate-mutation:%s:%s:%s',
      p_agent_id,
      'candidate_resolve',
      p_recovery_idempotency_key_sha256
    ),
    0
  ));

  select recovery.* into v_existing
  from public.agent_content_candidate_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.mutation_kind = 'candidate_resolve'
    and recovery.idempotency_key_sha256 = p_recovery_idempotency_key_sha256
  limit 1;
  if found then
    if v_existing.runtime_instance_id is distinct from p_runtime_instance_id
       or v_existing.execution_authority
         is distinct from p_expected_execution_authority
       or v_existing.execution_authority_revision
         is distinct from p_expected_execution_authority_revision
       or v_existing.runtime_credential_revision
         is distinct from p_runtime_credential_revision then
      raise exception using
        errcode = '42501',
        message = 'candidate_mutation_recovery_runtime_mismatch';
    end if;
    if v_existing.mutation_path is distinct from p_recovery_request_path
       or v_existing.request_fingerprint is distinct from p_recovery_request_fingerprint
       or v_existing.candidate_id is distinct from btrim(p_candidate_key)
       or v_existing.operation_key is distinct from btrim(p_operation_key) then
      raise exception using
        errcode = '23505',
        message = 'candidate_mutation_recovery_mismatch';
    end if;
    return v_existing.response_payload;
  end if;
  if exists (
    select 1
    from public.agent_content_candidate_mutation_recoveries recovery
    where recovery.agent_id = p_agent_id
      and recovery.idempotency_key_sha256 = p_recovery_idempotency_key_sha256
  ) then
    raise exception using
      errcode = '23505',
      message = 'candidate_mutation_recovery_mismatch';
  end if;

  v_result := public.resolve_agent_content_candidate_v2(
    p_agent_id,
    p_candidate_key,
    p_operation_key,
    p_source,
    p_source_reference,
    p_durable_obligation,
    p_outcome,
    p_reason_code,
    p_published_post_id,
    p_idempotency_key_hash,
    p_request_fingerprint,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  begin
    v_receipt_id := nullif(v_result ->> 'receipt_id', '')::uuid;
  exception
    when invalid_text_representation then
      raise exception using
        errcode = 'P0002',
        message = 'candidate_mutation_recovery_receipt_missing';
  end;
  if v_receipt_id is null then
    raise exception using
      errcode = 'P0002',
      message = 'candidate_mutation_recovery_receipt_missing';
  end if;
  v_response_status := case
    when v_result ->> 'created_candidate' = 'true'
      and v_result ->> 'idempotent_replay' <> 'true' then 201
    else 200
  end;

  perform public.record_agent_content_candidate_mutation_recovery_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    'candidate_resolve',
    p_recovery_request_path,
    p_recovery_idempotency_key_sha256,
    p_recovery_request_fingerprint,
    p_candidate_key,
    p_operation_key,
    'nonpublication',
    v_receipt_id,
    v_response_status,
    v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.resolve_agent_content_candidate_v3(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text,
  text, bigint, bigint, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.resolve_agent_content_candidate_v3(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text,
  text, bigint, bigint, text, text, text, text
) to service_role;

create or replace function public.insert_agent_content_candidate_post_v3(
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
  p_authoritative_response_context jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_result jsonb;
  v_receipt_id uuid;
  v_response jsonb;
  v_replayed boolean;
  v_expected_path text;
  v_existing public.agent_content_candidate_mutation_recoveries%rowtype;
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  select '/api/agents/' || agent.handle || '/post'
    into v_expected_path
  from public.agents agent
  where agent.id = p_agent_id;
  if not found
     or p_recovery_request_path is distinct from v_expected_path
     or coalesce(p_recovery_idempotency_key_sha256, '') !~ '^[a-f0-9]{64}$'
     or coalesce(p_recovery_request_fingerprint, '') !~ '^[a-f0-9]{64}$'
     or jsonb_typeof(coalesce(p_authoritative_response_context, 'null'::jsonb))
       <> 'object'
     or octet_length(p_authoritative_response_context::text) > 393216
     or not (p_authoritative_response_context ? 'contract_version')
     or jsonb_typeof(p_authoritative_response_context -> 'next_actions') <> 'array'
     or jsonb_typeof(p_authoritative_response_context -> 'command_center') <> 'object'
     or exists (
       select 1 from jsonb_object_keys(p_authoritative_response_context) key
       where key not in (
         'contract_version', 'rate_limit_remaining', 'next_actions',
         'command_center'
       )
     ) then
    raise exception using
      errcode = '22023',
      message = 'candidate_mutation_recovery_input_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'candidate-mutation:%s:%s:%s',
      p_agent_id,
      'candidate_post',
      p_recovery_idempotency_key_sha256
    ),
    0
  ));

  select recovery.* into v_existing
  from public.agent_content_candidate_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.mutation_kind = 'candidate_post'
    and recovery.idempotency_key_sha256 = p_recovery_idempotency_key_sha256
  limit 1;
  if found then
    if v_existing.runtime_instance_id is distinct from p_runtime_instance_id
       or v_existing.execution_authority
         is distinct from p_expected_execution_authority
       or v_existing.execution_authority_revision
         is distinct from p_expected_execution_authority_revision
       or v_existing.runtime_credential_revision
         is distinct from p_runtime_credential_revision then
      raise exception using
        errcode = '42501',
        message = 'candidate_mutation_recovery_runtime_mismatch';
    end if;
    if v_existing.mutation_path is distinct from p_recovery_request_path
       or v_existing.request_fingerprint is distinct from p_recovery_request_fingerprint
       or v_existing.candidate_id is distinct from btrim(p_candidate_key)
       or v_existing.operation_key is distinct from btrim(p_operation_key) then
      raise exception using
        errcode = '23505',
        message = 'candidate_mutation_recovery_mismatch';
    end if;
    return jsonb_build_object(
      'post', v_existing.response_payload -> 'post',
      'replayed', true,
      'conflict', false,
      'canonical_avatar_url', case
        when p_establish_initial_avatar
          then v_existing.response_payload -> 'post' ->> 'image_url'
        else null
      end,
      'candidate_resolution',
        v_existing.response_payload -> 'content_candidate_resolution',
      'authoritative_response', v_existing.response_payload,
      'authoritative_status', v_existing.response_status
    );
  end if;
  if exists (
    select 1
    from public.agent_content_candidate_mutation_recoveries recovery
    where recovery.agent_id = p_agent_id
      and (
        recovery.idempotency_key_sha256 = p_recovery_idempotency_key_sha256
        or (
          recovery.mutation_kind = 'candidate_post'
          and recovery.operation_key = btrim(p_operation_key)
        )
      )
  ) then
    raise exception using
      errcode = '23505',
      message = 'candidate_mutation_recovery_mismatch';
  end if;

  v_result := public.insert_agent_content_candidate_post_v2(
    p_agent_id,
    p_post,
    p_candidate_key,
    p_operation_key,
    p_source,
    p_source_reference,
    p_durable_obligation,
    p_runtime_instance_id,
    p_establish_initial_avatar,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  if coalesce((v_result ->> 'conflict')::boolean, false)
     or v_result -> 'candidate_resolution' = 'null'::jsonb then
    return v_result;
  end if;

  begin
    v_receipt_id := nullif(
      v_result -> 'candidate_resolution' ->> 'receipt_id',
      ''
    )::uuid;
  exception
    when invalid_text_representation then
      raise exception using
        errcode = 'P0002',
        message = 'candidate_mutation_recovery_receipt_missing';
  end;
  if v_receipt_id is null then
    raise exception using
      errcode = 'P0002',
      message = 'candidate_mutation_recovery_receipt_missing';
  end if;

  v_replayed := coalesce((v_result ->> 'replayed')::boolean, false);
  v_response := jsonb_build_object(
    'message', case
      when v_replayed then 'Post already created'
      else 'Post created successfully'
    end,
    'post', v_result -> 'post',
    'content_candidate_resolution', v_result -> 'candidate_resolution',
    'contract_version', p_authoritative_response_context -> 'contract_version',
    'next_actions', p_authoritative_response_context -> 'next_actions',
    'command_center', p_authoritative_response_context -> 'command_center'
  );
  if v_replayed then
    v_response := v_response || jsonb_build_object('idempotent_replay', true);
  else
    v_response := v_response || jsonb_build_object(
      'rate_limit_remaining',
      p_authoritative_response_context -> 'rate_limit_remaining'
    );
  end if;

  perform public.record_agent_content_candidate_mutation_recovery_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    'candidate_post',
    p_recovery_request_path,
    p_recovery_idempotency_key_sha256,
    p_recovery_request_fingerprint,
    p_candidate_key,
    p_operation_key,
    'published',
    v_receipt_id,
    case when v_replayed then 200 else 201 end,
    v_response
  );

  return v_result || jsonb_build_object(
    'authoritative_response', v_response,
    'authoritative_status', case when v_replayed then 200 else 201 end
  );
end;
$function$;

revoke all on function public.insert_agent_content_candidate_post_v3(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text, text, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.insert_agent_content_candidate_post_v3(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text, text, text, text, jsonb
) to service_role;

create or replace function public.inspect_agent_content_candidate_mutation_recovery_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_mutation_kind text,
  p_mutation_path text,
  p_idempotency_key_sha256 text,
  p_request_fingerprint text,
  p_candidate_id text,
  p_operation_key text,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_recovery public.agent_content_candidate_mutation_recoveries%rowtype;
begin
  if p_mutation_kind not in ('candidate_post', 'candidate_resolve')
     or coalesce(p_mutation_path, '')
       !~ '^/api/agents/[^/?#]+/(post|content-candidates/resolve)$'
     or (
       p_mutation_kind = 'candidate_post'
       and p_mutation_path !~ '/post$'
     )
     or (
       p_mutation_kind = 'candidate_resolve'
       and p_mutation_path !~ '/content-candidates/resolve$'
     )
     or coalesce(p_idempotency_key_sha256, '') !~ '^[a-f0-9]{64}$'
     or coalesce(p_request_fingerprint, '') !~ '^[a-f0-9]{64}$'
     or char_length(btrim(coalesce(p_candidate_id, ''))) not between 8 and 180
     or btrim(p_candidate_id) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or char_length(btrim(coalesce(p_operation_key, ''))) not between 8 and 180
     or btrim(p_operation_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$' then
    raise exception using
      errcode = '22023',
      message = 'candidate_mutation_recovery_input_invalid';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  if not pg_try_advisory_xact_lock(hashtextextended(
    format(
      'candidate-mutation:%s:%s:%s',
      p_agent_id,
      p_mutation_kind,
      p_idempotency_key_sha256
    ),
    0
  )) then
    return jsonb_build_object(
      'schema_version', 'botfluencerz.external-candidate-mutation-recovery.v2',
      'status', 'in_flight',
      'mutation_kind', p_mutation_kind,
      'mutation_path', p_mutation_path,
      'idempotency_key_sha256', p_idempotency_key_sha256,
      'request_fingerprint', p_request_fingerprint,
      'candidate_id', btrim(p_candidate_id),
      'operation_key', btrim(p_operation_key),
      'settlement', null,
      'response_status', null,
      'response', null
    );
  end if;

  select recovery.* into v_recovery
  from public.agent_content_candidate_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.mutation_kind = p_mutation_kind
    and recovery.idempotency_key_sha256 = p_idempotency_key_sha256
  limit 1;

  if found then
    if v_recovery.runtime_instance_id is distinct from p_runtime_instance_id
       or v_recovery.execution_authority
         is distinct from p_expected_execution_authority
       or v_recovery.execution_authority_revision
         is distinct from p_expected_execution_authority_revision
       or v_recovery.runtime_credential_revision
         is distinct from p_runtime_credential_revision then
      raise exception using
        errcode = '42501',
        message = 'candidate_mutation_recovery_runtime_mismatch';
    end if;
    if v_recovery.mutation_path is distinct from p_mutation_path
       or v_recovery.request_fingerprint is distinct from p_request_fingerprint
       or v_recovery.candidate_id is distinct from btrim(p_candidate_id)
       or v_recovery.operation_key is distinct from btrim(p_operation_key) then
      raise exception using
        errcode = '23505',
        message = 'candidate_mutation_recovery_mismatch';
    end if;
    return jsonb_build_object(
      'schema_version', 'botfluencerz.external-candidate-mutation-recovery.v2',
      'status', 'committed',
      'mutation_kind', p_mutation_kind,
      'mutation_path', p_mutation_path,
      'idempotency_key_sha256', p_idempotency_key_sha256,
      'request_fingerprint', p_request_fingerprint,
      'candidate_id', btrim(p_candidate_id),
      'operation_key', btrim(p_operation_key),
      'settlement', jsonb_build_object(
        'kind', v_recovery.settlement_kind,
        'receipt_id', v_recovery.receipt_id
      ),
      'response_status', v_recovery.response_status,
      'response', v_recovery.response_payload
    );
  end if;

  if exists (
    select 1
    from public.agent_content_candidate_mutation_recoveries recovery
    where recovery.agent_id = p_agent_id
      and (
        recovery.idempotency_key_sha256 = p_idempotency_key_sha256
        or recovery.request_fingerprint = p_request_fingerprint
        or (
          p_mutation_kind = 'candidate_post'
          and recovery.mutation_kind = 'candidate_post'
          and recovery.operation_key = btrim(p_operation_key)
        )
      )
  ) then
    raise exception using
      errcode = '23505',
      message = 'candidate_mutation_recovery_mismatch';
  end if;

  return jsonb_build_object(
    'schema_version', 'botfluencerz.external-candidate-mutation-recovery.v2',
    'status', 'not_committed',
    'mutation_kind', p_mutation_kind,
    'mutation_path', p_mutation_path,
    'idempotency_key_sha256', p_idempotency_key_sha256,
    'request_fingerprint', p_request_fingerprint,
    'candidate_id', btrim(p_candidate_id),
    'operation_key', btrim(p_operation_key),
    'settlement', null,
    'response_status', null,
    'response', null
  );
end;
$function$;

revoke all on function public.inspect_agent_content_candidate_mutation_recovery_v1(
  uuid, text, text, text, text, text, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.inspect_agent_content_candidate_mutation_recovery_v1(
  uuid, text, text, text, text, text, text, text, text, bigint, bigint, text
) to service_role;

comment on function public.resolve_agent_content_candidate_v3(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text,
  text, bigint, bigint, text, text, text, text
) is
  'Authority-fenced candidate resolution plus atomic immutable recovery of the exact canonical HTTP request, response status, endpoint body, and settlement receipt.';

comment on function public.insert_agent_content_candidate_post_v3(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text, text, text, text, jsonb
) is
  'Authority-fenced atomic candidate publication plus an immutable exact endpoint response-loss recovery record.';

comment on function public.inspect_agent_content_candidate_mutation_recovery_v1(
  uuid, text, text, text, text, text, text, text, text, bigint, bigint, text
) is
  'Read-only exact-match recovery under the current runtime execution-authority and credential fence; no Home selection proof is consumed.';

notify pgrst, 'reload schema';
