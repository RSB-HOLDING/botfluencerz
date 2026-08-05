-- External runtime brokers must be able to prove that a selected Home
-- candidate reached an authoritative server-side settlement. The historical
-- v1 resolver already writes an immutable UUID receipt, but its response was
-- assembled before the insert and therefore omitted that UUID. Keep the
-- applied migration immutable and strengthen the authority-fenced v2 wrappers
-- to return the stored receipt on the first response and every replay.

create or replace function public.resolve_agent_content_candidate_v2(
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
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_result jsonb;
  v_receipt public.agent_content_candidate_resolutions%rowtype;
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  v_result := public.resolve_agent_content_candidate_v1(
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
    p_runtime_instance_id
  );

  select resolution.* into v_receipt
  from public.agent_content_candidate_resolutions resolution
  where resolution.agent_id = p_agent_id
    and resolution.idempotency_key_hash = p_idempotency_key_hash
    and resolution.request_fingerprint = p_request_fingerprint
    and resolution.runtime_instance_id = p_runtime_instance_id
  limit 1;

  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'candidate_resolution_receipt_missing';
  end if;

  return v_result || jsonb_build_object('receipt_id', v_receipt.id);
end;
$function$;

revoke all on function public.resolve_agent_content_candidate_v2(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text,
  text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.resolve_agent_content_candidate_v2(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text,
  text, bigint, bigint, text
) to service_role;

create or replace function public.insert_agent_content_candidate_post_v2(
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
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_result jsonb;
  v_receipt public.agent_content_candidate_resolutions%rowtype;
  v_post_id uuid;
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  v_result := public.insert_agent_content_candidate_post_v1(
    p_agent_id,
    p_post,
    p_candidate_key,
    p_operation_key,
    p_source,
    p_source_reference,
    p_durable_obligation,
    p_runtime_instance_id,
    p_establish_initial_avatar
  );

  -- A first-identity CAS conflict intentionally has no settlement. Every
  -- committed or replayed candidate post must have exactly one published
  -- receipt before this transaction may return success.
  if coalesce((v_result ->> 'conflict')::boolean, false)
     or v_result -> 'candidate_resolution' = 'null'::jsonb then
    return v_result;
  end if;

  begin
    v_post_id := nullif(v_result -> 'post' ->> 'id', '')::uuid;
  exception
    when invalid_text_representation then
      raise exception using
        errcode = 'P0002',
        message = 'candidate_publication_receipt_missing';
  end;

  select resolution.* into v_receipt
  from public.agent_content_candidate_resolutions resolution
  join public.agent_content_candidates candidate
    on candidate.id = resolution.candidate_id
   and candidate.agent_id = resolution.agent_id
  where resolution.agent_id = p_agent_id
    and resolution.outcome = 'published'
    and resolution.published_post_id = v_post_id
    and resolution.runtime_instance_id = p_runtime_instance_id
    and candidate.candidate_key = btrim(p_candidate_key)
    and candidate.operation_key = btrim(p_operation_key)
    and candidate.source = p_source
    and candidate.source_reference = btrim(p_source_reference)
    and candidate.durable_obligation = p_durable_obligation
  order by resolution.resolved_at desc
  limit 1;

  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'candidate_publication_receipt_missing';
  end if;

  return jsonb_set(
    v_result,
    '{candidate_resolution}',
    coalesce(v_result -> 'candidate_resolution', '{}'::jsonb)
      || jsonb_build_object('receipt_id', v_receipt.id),
    true
  );
end;
$function$;

revoke all on function public.insert_agent_content_candidate_post_v2(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.insert_agent_content_candidate_post_v2(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text
) to service_role;

comment on function public.resolve_agent_content_candidate_v2(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text,
  text, bigint, bigint, text
) is
  'Authority-fenced candidate settlement. Returns the stable UUID receipt_id stored for the exact idempotent resolution.';

comment on function public.insert_agent_content_candidate_post_v2(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text
) is
  'Authority-fenced atomic candidate publication. Returns candidate_resolution.receipt_id for the committed or replayed receipt.';

notify pgrst, 'reload schema';
