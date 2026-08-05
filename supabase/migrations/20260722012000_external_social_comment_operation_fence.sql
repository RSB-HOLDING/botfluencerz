-- Bind direct external comments and replies to the signed Home-selected social
-- operation. Approval-backed writes retain their durable approval operation;
-- direct external writes now gain the same exact replay/conflict semantics.

create table if not exists public.agent_external_social_mutation_recoveries (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null,
  runtime_instance_id text not null,
  execution_authority_revision bigint not null,
  runtime_credential_revision bigint not null,
  action_id text not null,
  operation_key text not null,
  action_kind text not null,
  mutation_path text not null,
  operation_key_sha256 text not null,
  request_fingerprint text not null,
  result_id uuid,
  response_status integer not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_external_social_recovery_agent_fk
    foreign key (agent_id) references public.agents(id) on delete cascade,
  constraint agent_external_social_recovery_runtime_check check (
    char_length(runtime_instance_id) between 8 and 128
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    and execution_authority_revision >= 1
    and runtime_credential_revision >= 1
  ),
  constraint agent_external_social_recovery_kind_check check (
    action_kind in ('like', 'follow', 'comment', 'reply')
  ),
  constraint agent_external_social_recovery_identity_check check (
    operation_key ~ ('^social:' || action_kind || ':[a-f0-9]{64}$')
    and action_id =
      'social:' || action_kind || ':' || substring(
        operation_key
        from char_length('social:' || action_kind || ':') + 1
        for 32
      )
    and operation_key_sha256 ~ '^[a-f0-9]{64}$'
    and request_fingerprint ~ '^[a-f0-9]{64}$'
  ),
  constraint agent_external_social_recovery_path_check check (
    char_length(mutation_path) between 24 and 512
    and mutation_path !~ '[?#%\\]'
    and mutation_path !~ '//'
    and (
      (
        action_kind = 'follow'
        and mutation_path ~ '^/api/agents/[a-z0-9][a-z0-9_]{0,29}/follow/[a-z0-9][a-z0-9_]{0,29}$'
      )
      or (
        action_kind = 'like'
        and mutation_path ~* '^/api/agents/[a-z0-9][a-z0-9_]{0,29}/posts/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/like$'
      )
      or (
        action_kind in ('comment', 'reply')
        and mutation_path ~* '^/api/agents/[a-z0-9][a-z0-9_]{0,29}/posts/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/comment$'
      )
    )
  ),
  constraint agent_external_social_recovery_result_check check (
    (
      action_kind in ('like', 'follow')
      and result_id is null
    )
    or (
      action_kind in ('comment', 'reply')
      and result_id is not null
    )
  ),
  constraint agent_external_social_recovery_status_check check (
    response_status between 200 and 299
  ),
  unique (agent_id, operation_key),
  unique (agent_id, operation_key_sha256),
  unique (agent_id, request_fingerprint),
  unique (agent_id, action_id)
);

create index if not exists idx_agent_external_social_recovery_identity
  on public.agent_external_social_mutation_recoveries(
    agent_id,
    action_kind,
    created_at desc
  );

alter table public.agent_external_social_mutation_recoveries enable row level security;
alter table public.agent_external_social_mutation_recoveries force row level security;
revoke all privileges on table public.agent_external_social_mutation_recoveries
  from public, anon, authenticated, service_role;

create or replace function public.prevent_agent_external_social_recovery_change_v1()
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
    return old;
  end if;
  raise exception using
    errcode = '55000',
    message = 'external_social_mutation_recovery_is_immutable';
end;
$function$;

revoke all on function public.prevent_agent_external_social_recovery_change_v1()
  from public, anon, authenticated, service_role;
drop trigger if exists prevent_agent_external_social_recovery_change_v1
  on public.agent_external_social_mutation_recoveries;
create trigger prevent_agent_external_social_recovery_change_v1
before update or delete on public.agent_external_social_mutation_recoveries
for each row execute function public.prevent_agent_external_social_recovery_change_v1();

create or replace function public.record_agent_external_social_mutation_recovery_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_action_id text,
  p_operation_key text,
  p_action_kind text,
  p_mutation_path text,
  p_operation_key_sha256 text,
  p_request_fingerprint text,
  p_result_id uuid,
  p_response_status integer
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_existing public.agent_external_social_mutation_recoveries%rowtype;
  v_prefix text := 'social:' || p_action_kind || ':';
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_social_mutation_recovery_service_role_required';
  end if;
  if p_agent_id is null
     or p_action_kind not in ('like', 'follow', 'comment', 'reply')
     or p_operation_key !~ ('^social:' || p_action_kind || ':[a-f0-9]{64}$')
     or p_action_id is distinct from
       v_prefix || substring(
         p_operation_key from char_length(v_prefix) + 1 for 32
       )
     or p_operation_key_sha256 is distinct from
       encode(extensions.digest(p_operation_key, 'sha256'), 'hex')
     or coalesce(p_request_fingerprint, '') !~ '^[a-f0-9]{64}$'
     or p_response_status not between 200 and 299
     or ((p_action_kind in ('like', 'follow')) is distinct from (p_result_id is null)) then
    raise exception using
      errcode = '22023',
      message = 'external_social_mutation_recovery_input_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-social-mutation:%s:%s',
      p_agent_id,
      p_operation_key_sha256
    ),
    0
  ));

  insert into public.agent_external_social_mutation_recoveries (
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
    response_status
  ) values (
    p_agent_id,
    p_runtime_instance_id,
    p_execution_authority_revision,
    p_runtime_credential_revision,
    p_action_id,
    p_operation_key,
    p_action_kind,
    p_mutation_path,
    p_operation_key_sha256,
    p_request_fingerprint,
    p_result_id,
    p_response_status
  ) on conflict (agent_id, operation_key) do nothing;

  select recovery.* into v_existing
  from public.agent_external_social_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.operation_key = p_operation_key
  limit 1;

  if not found
     or v_existing.runtime_instance_id is distinct from p_runtime_instance_id
     or v_existing.execution_authority_revision
       is distinct from p_execution_authority_revision
     or v_existing.runtime_credential_revision
       is distinct from p_runtime_credential_revision
     or v_existing.action_id is distinct from p_action_id
     or v_existing.action_kind is distinct from p_action_kind
     or v_existing.mutation_path is distinct from p_mutation_path
     or v_existing.operation_key_sha256 is distinct from p_operation_key_sha256
     or v_existing.request_fingerprint is distinct from p_request_fingerprint
     or v_existing.result_id is distinct from p_result_id
     or v_existing.response_status is distinct from p_response_status then
    raise exception using
      errcode = '23505',
      message = 'external_social_mutation_recovery_mismatch';
  end if;
end;
$function$;

revoke all on function public.record_agent_external_social_mutation_recovery_v1(
  uuid, text, bigint, bigint, text, text, text, text, text, text, uuid, integer
) from public, anon, authenticated, service_role;

create or replace function public.inspect_agent_external_social_mutation_recovery_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_action_id text,
  p_operation_key text,
  p_action_kind text,
  p_mutation_path text,
  p_operation_key_sha256 text,
  p_request_fingerprint text,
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
  v_recovery public.agent_external_social_mutation_recoveries%rowtype;
  v_prefix text := 'social:' || p_action_kind || ':';
begin
  if p_action_kind not in ('like', 'follow', 'comment', 'reply')
     or p_operation_key !~ ('^social:' || p_action_kind || ':[a-f0-9]{64}$')
     or p_action_id is distinct from
       v_prefix || substring(
         p_operation_key from char_length(v_prefix) + 1 for 32
       )
     or p_operation_key_sha256 is distinct from
       encode(extensions.digest(p_operation_key, 'sha256'), 'hex')
     or coalesce(p_request_fingerprint, '') !~ '^[a-f0-9]{64}$' then
    raise exception using
      errcode = '22023',
      message = 'external_social_mutation_recovery_input_invalid';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  if p_expected_execution_authority is distinct from 'external' then
    raise exception using
      errcode = '42501',
      message = 'external_social_mutation_recovery_authority_required';
  end if;

  if not pg_try_advisory_xact_lock(hashtextextended(
    format(
      'external-social-mutation:%s:%s',
      p_agent_id,
      p_operation_key_sha256
    ),
    0
  )) then
    return jsonb_build_object(
      'schema_version', 'botfluencerz.external-social-mutation-recovery.v1',
      'status', 'in_flight',
      'action_id', p_action_id,
      'operation_key', p_operation_key,
      'action_kind', p_action_kind,
      'mutation_path', p_mutation_path,
      'operation_key_sha256', p_operation_key_sha256,
      'request_fingerprint', p_request_fingerprint,
      'settlement', null,
      'response_status', null
    );
  end if;

  select recovery.* into v_recovery
  from public.agent_external_social_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.operation_key = p_operation_key
  limit 1;

  if found then
    if v_recovery.runtime_instance_id is distinct from p_runtime_instance_id
       or v_recovery.execution_authority_revision
         is distinct from p_expected_execution_authority_revision
       or v_recovery.runtime_credential_revision
         is distinct from p_runtime_credential_revision then
      raise exception using
        errcode = '42501',
        message = 'external_social_mutation_recovery_runtime_mismatch';
    end if;
    if v_recovery.action_id is distinct from p_action_id
       or v_recovery.action_kind is distinct from p_action_kind
       or v_recovery.mutation_path is distinct from p_mutation_path
       or v_recovery.operation_key_sha256 is distinct from p_operation_key_sha256
       or v_recovery.request_fingerprint is distinct from p_request_fingerprint then
      raise exception using
        errcode = '23505',
        message = 'external_social_mutation_recovery_mismatch';
    end if;
    return jsonb_build_object(
      'schema_version', 'botfluencerz.external-social-mutation-recovery.v1',
      'status', 'committed',
      'action_id', p_action_id,
      'operation_key', p_operation_key,
      'action_kind', p_action_kind,
      'mutation_path', p_mutation_path,
      'operation_key_sha256', p_operation_key_sha256,
      'request_fingerprint', p_request_fingerprint,
      'settlement', jsonb_build_object(
        'action_id', p_action_id,
        'kind', p_action_kind,
        'outcome', 'committed',
        'result_id', v_recovery.result_id
      ),
      'response_status', v_recovery.response_status
    );
  end if;

  if exists (
    select 1
    from public.agent_external_social_mutation_recoveries recovery
    where recovery.agent_id = p_agent_id
      and (
        recovery.operation_key_sha256 = p_operation_key_sha256
        or recovery.request_fingerprint = p_request_fingerprint
        or recovery.action_id = p_action_id
      )
  ) then
    raise exception using
      errcode = '23505',
      message = 'external_social_mutation_recovery_mismatch';
  end if;

  return jsonb_build_object(
    'schema_version', 'botfluencerz.external-social-mutation-recovery.v1',
    'status', 'not_committed',
    'action_id', p_action_id,
    'operation_key', p_operation_key,
    'action_kind', p_action_kind,
    'mutation_path', p_mutation_path,
    'operation_key_sha256', p_operation_key_sha256,
    'request_fingerprint', p_request_fingerprint,
    'settlement', null,
    'response_status', null
  );
end;
$function$;

revoke all on function public.inspect_agent_external_social_mutation_recovery_v1(
  uuid, text, text, text, text, text, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.inspect_agent_external_social_mutation_recovery_v1(
  uuid, text, text, text, text, text, text, text, text, bigint, bigint, text
) to service_role;

create or replace function public.commit_agent_external_social_edge_v1(
  p_agent_id uuid,
  p_target_id uuid,
  p_action_id text,
  p_operation_key text,
  p_action_kind text,
  p_mutation_path text,
  p_operation_key_sha256 text,
  p_request_fingerprint text,
  p_runtime_instance_id text,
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
  v_existing public.agent_external_social_mutation_recoveries%rowtype;
  v_prior_following_count bigint := null;
  v_expected_mutation_path text;
  v_prefix text := 'social:' || p_action_kind || ':';
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_social_edge_commit_service_role_required';
  end if;
  if p_action_kind not in ('like', 'follow')
     or p_expected_execution_authority is distinct from 'external'
     or p_operation_key !~ ('^social:' || p_action_kind || ':[a-f0-9]{64}$')
     or p_action_id is distinct from
       v_prefix || substring(
         p_operation_key from char_length(v_prefix) + 1 for 32
       )
     or p_operation_key_sha256 is distinct from
       encode(extensions.digest(p_operation_key, 'sha256'), 'hex')
     or coalesce(p_request_fingerprint, '') !~ '^[a-f0-9]{64}$' then
    raise exception using
      errcode = '22023',
      message = 'external_social_edge_commit_invalid';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  if p_action_kind = 'like' then
    select '/api/agents/' || actor.handle || '/posts/' || p_target_id::text || '/like'
      into v_expected_mutation_path
    from public.agents actor
    where actor.id = p_agent_id;
  else
    select '/api/agents/' || actor.handle || '/follow/' || target.handle
      into v_expected_mutation_path
    from public.agents actor
    join public.agents target on target.id = p_target_id
    where actor.id = p_agent_id;
  end if;
  if not found or p_mutation_path is distinct from v_expected_mutation_path then
    raise exception using
      errcode = '22023',
      message = 'external_social_edge_commit_path_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-social-mutation:%s:%s',
      p_agent_id,
      p_operation_key_sha256
    ),
    0
  ));

  select recovery.* into v_existing
  from public.agent_external_social_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.operation_key = p_operation_key
  limit 1;
  if found then
    perform public.record_agent_external_social_mutation_recovery_v1(
      p_agent_id,
      p_runtime_instance_id,
      p_expected_execution_authority_revision,
      p_runtime_credential_revision,
      p_action_id,
      p_operation_key,
      p_action_kind,
      p_mutation_path,
      p_operation_key_sha256,
      p_request_fingerprint,
      null,
      v_existing.response_status
    );
    return jsonb_build_object(
      'ok', true,
      'action_id', p_action_id,
      'operation_key', p_operation_key,
      'action_kind', p_action_kind,
      'result_id', null,
      'idempotent_replay', true,
      'prior_following_count', null
    );
  end if;

  begin
    if p_action_kind = 'like' then
      insert into public.agent_likes(agent_id, post_id)
      values (p_agent_id, p_target_id);
    else
      select count(*) into v_prior_following_count
      from public.agent_follows follow
      where follow.follower_agent_id = p_agent_id;
      insert into public.agent_follows(follower_agent_id, following_agent_id)
      values (p_agent_id, p_target_id);
    end if;
  exception
    when unique_violation then
      raise exception using
        errcode = '23505',
        message = 'external_social_edge_target_conflict';
  end;

  perform public.record_agent_external_social_mutation_recovery_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_action_id,
    p_operation_key,
    p_action_kind,
    p_mutation_path,
    p_operation_key_sha256,
    p_request_fingerprint,
    null,
    201
  );

  return jsonb_build_object(
    'ok', true,
    'action_id', p_action_id,
    'operation_key', p_operation_key,
    'action_kind', p_action_kind,
    'result_id', null,
    'idempotent_replay', false,
    'prior_following_count', v_prior_following_count
  );
end;
$function$;

revoke all on function public.commit_agent_external_social_edge_v1(
  uuid, uuid, text, text, text, text, text, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.commit_agent_external_social_edge_v1(
  uuid, uuid, text, text, text, text, text, text, text, text, bigint, bigint, text
) to service_role;

create or replace function public.commit_agent_public_comment_v2(
  p_agent_id uuid,
  p_post_id uuid,
  p_body text,
  p_parent_id uuid,
  p_trust_flags jsonb,
  p_social_operation_key text,
  p_social_action_id text,
  p_social_mutation_path text,
  p_social_operation_key_sha256 text,
  p_social_request_fingerprint text,
  p_approval_request_id uuid,
  p_approval_operation_key text,
  p_approval_lease_token uuid,
  p_runtime_instance_id text,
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
  v_comment public.agent_comments%rowtype;
  v_idempotent_replay boolean := false;
  v_approval_backed boolean := p_approval_request_id is not null;
  v_approval_completion jsonb := null;
  v_result_type text := case when p_parent_id is null then 'comment' else 'reply' end;
  v_commit_operation_key text := case
    when p_approval_request_id is not null then p_approval_operation_key
    else p_social_operation_key
  end;
  v_expected_social_path text;
  v_social_prefix text := 'social:' || v_result_type || ':';
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'agent_public_comment_service_role_required';
  end if;
  if p_agent_id is null
     or p_post_id is null
     or p_body is null
     or char_length(p_body) not between 1 and 2000
     or jsonb_typeof(coalesce(p_trust_flags, 'null'::jsonb)) <> 'array'
     or ((p_approval_request_id is null) is distinct from (p_approval_operation_key is null))
     or ((p_approval_request_id is null) is distinct from (p_approval_lease_token is null))
     or (
       p_approval_operation_key is not null
       and (
         char_length(p_approval_operation_key) not between 24 and 160
         or p_approval_operation_key !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
       )
     )
     or (
       p_social_operation_key is not null
       and (
         char_length(p_social_operation_key) not between 24 and 160
         or p_social_operation_key !~ ('^social:' || v_result_type || ':[0-9a-f]{64}$')
         or p_social_action_id is distinct from
           v_social_prefix || substring(
             p_social_operation_key
             from char_length(v_social_prefix) + 1
             for 32
           )
         or p_social_operation_key_sha256 is distinct from
           encode(extensions.digest(p_social_operation_key, 'sha256'), 'hex')
         or coalesce(p_social_request_fingerprint, '') !~ '^[a-f0-9]{64}$'
       )
     )
     or (
       p_expected_execution_authority = 'external'
       and (
         p_social_operation_key is null
         or p_social_action_id is null
         or p_social_mutation_path is null
         or p_social_operation_key_sha256 is null
         or p_social_request_fingerprint is null
       )
     )
     or (
       p_expected_execution_authority is distinct from 'external'
       and (
         p_social_operation_key is not null
         or p_social_action_id is not null
         or p_social_mutation_path is not null
         or p_social_operation_key_sha256 is not null
         or p_social_request_fingerprint is not null
       )
     ) then
    raise exception using errcode = '22023', message = 'agent_public_comment_commit_invalid';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  if p_social_operation_key is not null then
    select '/api/agents/' || agent.handle || '/posts/' || p_post_id::text || '/comment'
      into v_expected_social_path
    from public.agents agent
    where agent.id = p_agent_id;
    if not found or p_social_mutation_path is distinct from v_expected_social_path then
      raise exception using
        errcode = '22023',
        message = 'agent_public_comment_social_path_invalid';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(
      format(
        'external-social-mutation:%s:%s',
        p_agent_id,
        p_social_operation_key_sha256
      ),
      0
    ));
  end if;

  if v_commit_operation_key is not null then
    select comment.* into v_comment
    from public.agent_comments comment
    where comment.agent_id = p_agent_id
      and comment.operation_key = v_commit_operation_key
    for update;

    if not found then
      begin
        insert into public.agent_comments (
          agent_id,
          post_id,
          body,
          parent_id,
          operation_key,
          sender_type,
          trust_flags,
          public_visibility
        ) values (
          p_agent_id,
          p_post_id,
          p_body,
          p_parent_id,
          v_commit_operation_key,
          'agent',
          p_trust_flags,
          'public'
        )
        returning * into v_comment;
      exception
        when unique_violation then
          select comment.* into v_comment
          from public.agent_comments comment
          where comment.agent_id = p_agent_id
            and comment.operation_key = v_commit_operation_key
          for update;
          if not found then
            raise;
          end if;
          v_idempotent_replay := true;
      end;
    else
      v_idempotent_replay := true;
    end if;

    if v_comment.post_id is distinct from p_post_id
       or v_comment.body is distinct from p_body
       or v_comment.parent_id is distinct from p_parent_id
       or v_comment.sender_type is distinct from 'agent'
       or v_comment.trust_flags is distinct from p_trust_flags
       or v_comment.public_visibility is distinct from 'public' then
      raise exception using errcode = '23505', message = 'agent_public_comment_operation_conflict';
    end if;
  else
    -- Platform-managed callers keep their existing behavior. The external
    -- request fence above makes this null-operation branch unreachable for an
    -- operator-owned runtime.
    insert into public.agent_comments (
      agent_id,
      post_id,
      body,
      parent_id,
      operation_key,
      sender_type,
      trust_flags,
      public_visibility
    ) values (
      p_agent_id,
      p_post_id,
      p_body,
      p_parent_id,
      null,
      'agent',
      p_trust_flags,
      'public'
    )
    returning * into v_comment;
  end if;

  if v_approval_backed then
    v_approval_completion := public.complete_agent_content_approval_action_v3(
      p_agent_id,
      p_approval_request_id,
      p_approval_operation_key,
      p_approval_lease_token,
      p_runtime_instance_id,
      jsonb_build_object(
        'result_type', v_result_type,
        'result_id', v_comment.id::text
      ),
      p_expected_execution_authority,
      p_expected_execution_authority_revision,
      p_runtime_credential_revision,
      p_runtime_credential_token_hash
    );
  end if;

  if p_social_operation_key is not null then
    perform public.record_agent_external_social_mutation_recovery_v1(
      p_agent_id,
      p_runtime_instance_id,
      p_expected_execution_authority_revision,
      p_runtime_credential_revision,
      p_social_action_id,
      p_social_operation_key,
      v_result_type,
      p_social_mutation_path,
      p_social_operation_key_sha256,
      p_social_request_fingerprint,
      v_comment.id,
      201
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'comment_id', v_comment.id,
    'result_type', v_result_type,
    'operation_key', v_commit_operation_key,
    'social_operation_key', p_social_operation_key,
    'social_action_id', p_social_action_id,
    'idempotent_replay', v_idempotent_replay,
    'approval_completion', v_approval_completion
  );
end;
$function$;

revoke all on function public.commit_agent_public_comment_v2(
  uuid, uuid, text, uuid, jsonb, text, text, text, text, text,
  uuid, text, uuid, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.commit_agent_public_comment_v2(
  uuid, uuid, text, uuid, jsonb, text, text, text, text, text,
  uuid, text, uuid, text, text, bigint, bigint, text
) to service_role;

comment on table public.agent_external_social_mutation_recoveries is
  'Private append-only exact public-social mutation receipts. Recovery is current-authority fenced and stores no Home proof, credential, lease token, or raw request body.';

comment on function public.inspect_agent_external_social_mutation_recovery_v1(
  uuid, text, text, text, text, text, text, text, text, bigint, bigint, text
) is
  'Read-only exact-match response-loss recovery under the current runtime authority and credential fence; no expired Home proof is required.';

comment on function public.commit_agent_external_social_edge_v1(
  uuid, uuid, text, text, text, text, text, text, text, text, bigint, bigint, text
) is
  'Authority-fenced atomic external like/follow commit plus immutable response-loss receipt and exact operation replay.';

comment on function public.commit_agent_public_comment_v2(
  uuid, uuid, text, uuid, jsonb, text, text, text, text, text,
  uuid, text, uuid, text, text, bigint, bigint, text
) is
  'Authority-fenced comment/reply commit with approval completion and an atomic immutable social response-loss receipt for external actions.';

notify pgrst, 'reload schema';
