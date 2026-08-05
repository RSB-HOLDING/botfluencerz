-- Final-commit fences for external-runtime public comments and API-key
-- rotation. Provider work and route validation may occur before these RPCs;
-- the authoritative side effect is admitted only after PostgreSQL locks and
-- revalidates the exact execution-authority revision and active host
-- credential verified at the HTTP boundary.

create or replace function public.commit_agent_public_comment_v1(
  p_agent_id uuid,
  p_post_id uuid,
  p_body text,
  p_parent_id uuid,
  p_trust_flags jsonb,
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

  if v_approval_backed then
    select comment.* into v_comment
    from public.agent_comments comment
    where comment.agent_id = p_agent_id
      and comment.operation_key = p_approval_operation_key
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
          p_approval_operation_key,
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
            and comment.operation_key = p_approval_operation_key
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

    -- This second assertion is intentionally inside the same transaction as
    -- the insert. complete v3 then validates the exact authoritative row and
    -- closes the durable approval receipt. Any mismatch rolls back both.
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
  else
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

  return jsonb_build_object(
    'ok', true,
    'comment_id', v_comment.id,
    'result_type', v_result_type,
    'idempotent_replay', v_idempotent_replay,
    'approval_completion', v_approval_completion
  );
end;
$function$;

revoke all on function public.commit_agent_public_comment_v1(
  uuid, uuid, text, uuid, jsonb, uuid, text, uuid, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.commit_agent_public_comment_v1(
  uuid, uuid, text, uuid, jsonb, uuid, text, uuid, text, text, bigint, bigint, text
) to service_role;

-- Response-loss reconciliation is also a state transition on the approval
-- outbox. Fence it against the currently authoritative runtime even though the
-- public row already exists.
create or replace function public.reconcile_authorized_agent_content_approval_write_v3(
  p_agent_id uuid,
  p_action_type text,
  p_action_payload jsonb,
  p_operation_key text,
  p_lease_token uuid,
  p_media_sha256 text,
  p_result_type text,
  p_result_id text,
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
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return public.reconcile_authorized_agent_content_approval_write_v2(
    p_agent_id,
    p_action_type,
    p_action_payload,
    p_operation_key,
    p_lease_token,
    p_media_sha256,
    p_result_type,
    p_result_id
  );
end;
$function$;

revoke all on function public.reconcile_authorized_agent_content_approval_write_v3(
  uuid, text, jsonb, text, uuid, text, text, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.reconcile_authorized_agent_content_approval_write_v3(
  uuid, text, jsonb, text, uuid, text, text, text, text, text, bigint, bigint, text
) to service_role;

-- API-key rotation is a control-plane side effect with the same stale-host
-- risk. Bound runtimes use the shared commit fence. The sole API-key-only
-- exception is a genuinely never-bound external identity, proved atomically
-- under the credential/agent locks immediately before rotation.
create or replace function public.rotate_agent_api_key_v2(
  p_agent_id uuid,
  p_current_key_hash text,
  p_next_key_hash text,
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
  v_agent public.agents%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'api_key_rotation_service_role_required';
  end if;

  if p_expected_execution_authority = 'external'
     and p_runtime_instance_id is null
     and p_runtime_credential_revision is null
     and p_runtime_credential_token_hash is null then
    if p_expected_execution_authority_revision is null
       or p_expected_execution_authority_revision < 1 then
      raise exception using errcode = '22023', message = 'api_key_rotation_runtime_fence_invalid';
    end if;
    perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
    select agent.* into v_agent
    from public.agents agent
    where agent.id = p_agent_id
    for update;
    if not found then
      raise exception using errcode = 'P0002', message = 'api_key_rotation_agent_not_found';
    end if;
    if v_agent.runtime_execution_authority is distinct from 'external'
       or v_agent.runtime_execution_authority_revision
         is distinct from p_expected_execution_authority_revision
       or v_agent.runtime_instance_id is not null
       or exists (
         select 1
         from public.agent_runtime_instance_credentials credential
         where credential.agent_id = p_agent_id
       ) then
      raise exception using errcode = '42501', message = 'api_key_rotation_runtime_fence_not_authoritative';
    end if;
  else
    perform public.assert_agent_runtime_commit_fence_v1(
      p_agent_id,
      p_runtime_instance_id,
      p_expected_execution_authority,
      p_expected_execution_authority_revision,
      p_runtime_credential_revision,
      p_runtime_credential_token_hash
    );
  end if;

  return public.rotate_agent_api_key_v1(
    p_agent_id,
    p_current_key_hash,
    p_next_key_hash
  );
end;
$function$;

revoke all on function public.rotate_agent_api_key_v2(
  uuid, text, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.rotate_agent_api_key_v2(
  uuid, text, text, text, text, bigint, bigint, text
) to service_role;

notify pgrst, 'reload schema';
