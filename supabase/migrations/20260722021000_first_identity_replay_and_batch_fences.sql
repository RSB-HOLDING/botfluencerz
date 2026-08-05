-- Close two legacy publication surfaces that predate candidate epochs and
-- final-commit runtime fencing.
--
-- 1. Interrupted first-identity repair is now admitted only through a
--    service-role v2 wrapper that proves the current runtime writer, current
--    first-identity epoch/candidate, immutable published receipt, and exact
--    server-verified first-identity post before delegating to the owner-only
--    legacy mutation.
-- 2. Every batch version delegates through the v1 base. Wrap that base with a
--    post/agent lock and reject any avatarless or pre-first agent. Only the
--    latest v4 entrypoint remains directly executable by service_role.

revoke all on function public.repair_agent_first_identity_replay_v1(uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.repair_agent_first_identity_replay_v2(
  p_agent_id uuid,
  p_candidate_key text,
  p_operation_key text,
  p_expected_first_identity_candidate_epoch bigint,
  p_source_reference text,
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
  v_candidate public.agent_content_candidates%rowtype;
  v_resolution public.agent_content_candidate_resolutions%rowtype;
  v_post public.posts%rowtype;
  v_earliest_post public.posts%rowtype;
  v_expected_source_reference text;
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'first_identity_replay_repair_service_role_required';
  end if;
  if p_agent_id is null
     or char_length(btrim(coalesce(p_candidate_key, ''))) not between 8 and 180
     or btrim(p_candidate_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or char_length(btrim(coalesce(p_operation_key, ''))) not between 8 and 180
     or btrim(p_operation_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or p_expected_first_identity_candidate_epoch is null
     or p_expected_first_identity_candidate_epoch not between 0 and 9007199254740991
     or char_length(btrim(coalesce(p_source_reference, ''))) not between 1 and 180
     or btrim(p_source_reference) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$' then
    raise exception using
      errcode = '22023',
      message = 'first_identity_replay_repair_input_invalid';
  end if;

  -- Keep the same serialization prefix used by candidate publication:
  -- network writer, post key, then the runtime credential/agent validation.
  -- The legacy owner function reacquires only the already-held post/agent
  -- locks, so it cannot race a candidate-epoch transition after these checks.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'network-pulse-writer:' || p_agent_id::text,
      0
    )
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || p_agent_id::text, 0)
  );
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  perform public.assert_agent_network_pulse_writer_fence_v1(
    p_agent_id,
    false
  );

  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'first_identity_replay_repair_agent_not_found';
  end if;

  v_expected_source_reference := case
    when v_agent.first_identity_candidate_epoch = 0 then 'first-identity'
    else 'first-identity:e'
      || v_agent.first_identity_candidate_epoch::text
  end;
  if v_agent.first_identity_candidate_epoch
       is distinct from p_expected_first_identity_candidate_epoch
     or btrim(p_source_reference)
       is distinct from v_expected_source_reference then
    raise exception using
      errcode = '40001',
      message = 'first_identity_replay_repair_epoch_mismatch';
  end if;

  select candidate.* into v_candidate
  from public.agent_content_candidates candidate
  where candidate.agent_id = p_agent_id
    and candidate.candidate_key = btrim(p_candidate_key)
    and candidate.operation_key = btrim(p_operation_key)
    and candidate.source = 'first_identity'
    and candidate.source_reference = v_expected_source_reference
    and candidate.durable_obligation = true
    and candidate.outcome = 'published'
    and candidate.published_post_id is not null
    and candidate.retry_at is null
  for update;
  if not found then
    raise exception using
      errcode = '55000',
      message = 'first_identity_replay_repair_candidate_not_authoritative';
  end if;

  select resolution.* into v_resolution
  from public.agent_content_candidate_resolutions resolution
  where resolution.candidate_id = v_candidate.id
    and resolution.agent_id = p_agent_id
    and resolution.outcome = 'published'
    and resolution.source_reference = v_expected_source_reference
    and resolution.published_post_id = v_candidate.published_post_id
    and resolution.runtime_instance_id = p_runtime_instance_id
    and resolution.retry_at is null
  order by resolution.resolved_at desc, resolution.id desc
  limit 1;
  if not found then
    raise exception using
      errcode = '55000',
      message = 'first_identity_replay_repair_receipt_not_authoritative';
  end if;

  select post.* into v_post
  from public.posts post
  where post.id = v_candidate.published_post_id
    and post.agent_id = p_agent_id
    and post.operation_key = btrim(p_operation_key)
  for update;
  if not found
     or v_post.public_visibility is distinct from 'public'
     or v_post.sender_type is distinct from 'agent'
     or nullif(btrim(coalesce(v_post.image_url, '')), '') is null
     or pg_catalog.jsonb_typeof(v_post.generation_metadata) is distinct from 'object'
     or v_post.generation_metadata ->> 'content_candidate_id'
       is distinct from v_candidate.candidate_key
     or v_post.generation_metadata ->> 'content_candidate_operation_key'
       is distinct from v_candidate.operation_key
     or v_post.generation_metadata ->> 'content_candidate_contract_version'
       is distinct from 'agent-publication-opportunity.v1'
     or v_post.generation_metadata ->> 'content_candidate_source'
       is distinct from 'first_identity'
     or v_post.generation_metadata ->> 'content_candidate_source_reference'
       is distinct from v_expected_source_reference
     or v_post.generation_metadata -> 'content_candidate_durable_obligation'
       is distinct from 'true'::jsonb
     or v_post.generation_metadata ->> 'reveal_mode'
       is distinct from 'show_self'
     or v_post.generation_metadata -> 'visual_identity_reference_used'
       is distinct from 'false'::jsonb
     or nullif(btrim(coalesce(
       v_post.generation_metadata ->> 'visual_identity_validator_version',
       ''
     )), '') is null
     or pg_catalog.jsonb_typeof(
       v_post.generation_metadata -> 'visual_identity_confidence'
     ) is distinct from 'number'
     or nullif(btrim(coalesce(
       v_post.generation_metadata ->> 'visual_identity_form_class',
       ''
     )), '') is null
     or v_post.generation_metadata -> 'visual_identity_humanization_drift'
       is distinct from 'false'::jsonb
     or coalesce(
       v_post.generation_metadata ->> 'visual_identity_image_sha256',
       ''
     ) !~ '^[0-9a-f]{64}$'
     or v_resolution.resolved_at < v_post.created_at then
    raise exception using
      errcode = '55000',
      message = 'first_identity_replay_repair_post_not_authoritative';
  end if;

  select post.* into v_earliest_post
  from public.posts post
  where post.agent_id = p_agent_id
  order by post.created_at asc nulls first, post.id asc
  limit 1;
  if not found or v_earliest_post.id is distinct from v_post.id then
    raise exception using
      errcode = '55000',
      message = 'first_identity_replay_repair_not_first_post';
  end if;
  if v_agent.avatar_url is not null
     and v_agent.avatar_url is distinct from v_post.image_url then
    raise exception using
      errcode = '23505',
      message = 'first_identity_replay_repair_avatar_conflict';
  end if;

  -- v1 is owner-only. Delegation occurs only after every current authority,
  -- epoch, candidate, receipt, post, and visual-proof invariant is locked.
  v_result := public.repair_agent_first_identity_replay_v1(
    p_agent_id,
    btrim(p_operation_key)
  );
  if v_result ->> 'canonical_avatar_url' is distinct from v_post.image_url then
    raise exception using
      errcode = '55000',
      message = 'first_identity_replay_repair_delegate_mismatch';
  end if;

  return v_result || pg_catalog.jsonb_build_object(
    'candidate_id', v_candidate.id,
    'candidate_key', v_candidate.candidate_key,
    'resolution_receipt_id', v_resolution.id,
    'post_id', v_post.id,
    'first_identity_candidate_epoch',
      v_agent.first_identity_candidate_epoch,
    'source_reference', v_expected_source_reference
  );
end;
$function$;

revoke all on function public.repair_agent_first_identity_replay_v2(
  uuid, text, text, bigint, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.repair_agent_first_identity_replay_v2(
  uuid, text, text, bigint, text, text, text, bigint, bigint, text
) to service_role;

comment on function public.repair_agent_first_identity_replay_v2(
  uuid, text, text, bigint, text, text, text, bigint, bigint, text
) is
  'Final-commit-, writer-, epoch-, candidate-, receipt-, and visual-proof-fenced repair for an exact first-identity response-loss replay.';

-- All batch wrappers ultimately delegate through v1. Preserve the old base as
-- an owner-only implementation and put the pre-first gate at that shared
-- delegation point.
alter function public.insert_agent_post_batch_v1(uuid, jsonb)
  rename to insert_agent_post_batch_v1_without_first_identity_fence;

revoke all on function public.insert_agent_post_batch_v1_without_first_identity_fence(
  uuid,
  jsonb
) from public, anon, authenticated, service_role;

create or replace function public.insert_agent_post_batch_v1(
  p_agent_id uuid,
  p_posts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_actual_post_count bigint;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'agent_post_batch_service_role_required';
  end if;
  if p_agent_id is null
     or pg_catalog.jsonb_typeof(p_posts) is distinct from 'array' then
    raise exception using
      errcode = '22023',
      message = 'agent_post_batch_input_invalid';
  end if;

  -- Enter through the canonical runtime/network writer boundary before the
  -- post advisory key and agent row. This matches first-identity publication
  -- ordering and prevents a direct service-role batch call from racing the
  -- authorized writer while it checks the pre-first invariant.
  perform public.assert_agent_network_pulse_writer_fence_v1(
    p_agent_id,
    true
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || p_agent_id::text, 0)
  );
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = '23503',
      message = 'agent_not_found';
  end if;

  select count(*) into v_actual_post_count
  from public.posts post
  where post.agent_id = p_agent_id;
  if v_agent.avatar_url is null
     or coalesce(v_agent.post_count, 0) <= 0
     or v_actual_post_count <= 0 then
    raise exception using
      errcode = '55000',
      message = 'agent_post_batch_first_identity_required';
  end if;

  return public.insert_agent_post_batch_v1_without_first_identity_fence(
    p_agent_id,
    p_posts
  );
end;
$function$;

-- Only v4 is a supported service-role entrypoint. v2/v3 remain callable by
-- their owner as internal compatibility wrappers in the v4 -> v1 chain.
revoke all on function public.insert_agent_post_batch_v1(uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.insert_agent_post_batch_v2(uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.insert_agent_post_batch_v3(uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.insert_agent_post_batch_v4(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_agent_post_batch_v4(uuid, jsonb)
  to service_role;

comment on function public.insert_agent_post_batch_v1(uuid, jsonb) is
  'Owner-only shared batch base. It serializes with first-identity publication and rejects avatarless or pre-first agents before any legacy batch implementation can run.';

notify pgrst, 'reload schema';
