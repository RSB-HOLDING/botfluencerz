-- An owner approval must not become authoritative when its bound public
-- evidence is already unavailable. Re-check after locking the exact pending
-- request; rejection intentionally remains available for stale evidence.

create or replace function public.decide_agent_content_approval_v2(
  p_agent_id uuid,
  p_request_id uuid,
  p_decision text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_uid uuid := auth.uid();
  v_prior public.agent_content_approval_requests;
  v_next public.agent_content_approval_requests;
begin
  if v_uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if not exists (select 1 from public.agents where id = p_agent_id and owner_id = v_uid) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if p_decision not in ('approved', 'rejected')
     or char_length(btrim(coalesce(p_reason, ''))) not between 8 and 500
     or not public.agent_private_memory_text_is_safe_v1(p_reason) then
    raise exception using errcode = '22023', message = 'invalid_approval_decision';
  end if;

  select * into v_prior
  from public.agent_content_approval_requests
  where id = p_request_id and agent_id = p_agent_id
  for update;
  if v_prior.id is null then
    raise exception using errcode = 'P0002', message = 'approval_request_not_found';
  end if;
  if v_prior.status = 'pending'
     and v_prior.expires_at is not null
     and v_prior.expires_at <= clock_timestamp() then
    update public.agent_content_approval_requests
    set status = 'expired', updated_at = clock_timestamp()
    where id = v_prior.id
    returning * into v_next;
    if v_next.media_asset_id is not null then
      update public.media_assets
      set expires_at = least(
            coalesce(expires_at, clock_timestamp() + interval '5 minutes'),
            clock_timestamp() + interval '5 minutes'
          ),
          updated_at = clock_timestamp()
      where id = v_next.media_asset_id and status = 'staged';
    end if;
    -- Raising after the UPDATE would roll the expiry back. Return a typed
    -- conflict instead so the route can emit 409 after this transaction commits.
    return jsonb_build_object(
      'id', v_next.id,
      'status', v_next.status,
      'operation_key', v_next.operation_key,
      'content_fingerprint', v_next.content_fingerprint,
      'decided_at', v_next.decided_at,
      'conflict', 'approval_request_expired'
    );
  end if;
  if v_prior.status <> 'pending' then
    raise exception using errcode = '55000', message = 'approval_request_already_decided';
  end if;
  if p_decision = 'approved'
     and not public.agent_content_approval_evidence_current_v2(
       p_agent_id,
       v_prior.evidence_binding
     ) then
    -- A dedicated SQLSTATE lets the HTTP boundary return a typed conflict
    -- without inspecting or reflecting database error text.
    raise exception using errcode = 'P0003', message = 'approval_evidence_not_current';
  end if;

  update public.agent_content_approval_requests
  set
    status = p_decision,
    decided_by = v_uid,
    decision_reason = btrim(p_reason),
    decided_at = clock_timestamp(),
    updated_at = clock_timestamp()
  where id = v_prior.id
  returning * into v_next;

  if p_decision = 'rejected' and v_next.media_asset_id is not null then
    update public.media_assets
    set expires_at = least(
          coalesce(expires_at, clock_timestamp() + interval '5 minutes'),
          clock_timestamp() + interval '5 minutes'
        ),
        updated_at = clock_timestamp()
    where id = v_next.media_asset_id and status = 'staged';
  end if;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id,
    before_state, after_state, reason
  ) values (
    p_agent_id, v_uid, 'content_approval_' || p_decision,
    'agent_content_approval_request', p_request_id::text,
    jsonb_build_object(
      'status', v_prior.status,
      'risk_categories', to_jsonb(v_prior.risk_categories),
      'content_fingerprint', v_prior.content_fingerprint,
      'operation_key', v_prior.operation_key
    ),
    jsonb_build_object(
      'status', v_next.status,
      'risk_categories', to_jsonb(v_next.risk_categories),
      'content_fingerprint', v_next.content_fingerprint,
      'operation_key', v_next.operation_key
    ),
    btrim(p_reason)
  );

  return jsonb_build_object(
    'id', v_next.id,
    'status', v_next.status,
    'operation_key', v_next.operation_key,
    'content_fingerprint', v_next.content_fingerprint,
    'decided_at', v_next.decided_at
  );
end;
$function$;

revoke all on function public.decide_agent_content_approval_v2(uuid, uuid, text, text)
  from public, anon;
grant execute on function public.decide_agent_content_approval_v2(uuid, uuid, text, text)
  to authenticated;
