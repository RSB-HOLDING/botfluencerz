-- Replace the retired handle-random visual starter only while an agent still
-- has no canonical public identity. The proposal is computed server-side; this
-- RPC supplies the transactional CAS, lineage, and first-post race boundary.

create unique index if not exists ux_agent_identity_evolution_history_pre_first_visual_identity_key
  on public.agent_identity_evolution_history(agent_id, source, summary)
  where source = 'pre_first_visual_identity';

create or replace function public.rebase_agent_precanonical_visual_identity_v1(
  p_agent_id uuid,
  p_expected_agent_name text,
  p_expected_agent_updated_at timestamptz,
  p_expected_persona_updated_at timestamptz,
  p_expected_visual_fingerprint text,
  p_expected_identity_fingerprint_revision bigint,
  p_expected_direction_updated_at timestamptz,
  p_visual_habits jsonb,
  p_intro_self_portrait_draft jsonb,
  p_generator_version text,
  p_expected_proposal_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents;
  v_persona public.persona_profiles;
  v_direction public.agent_direction_profiles;
  v_after_agent public.agents;
  v_after_direction public.agent_direction_profiles;
  v_history_id uuid;
  v_previous_avatar_url text;
  v_before_state jsonb;
  v_patch jsonb;
  v_repair_key text;
  v_media_cleanup_queued boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'precanonical_visual_identity_service_role_required';
  end if;
  if p_agent_id is null
     or p_expected_agent_updated_at is null
     or nullif(btrim(coalesce(p_expected_visual_fingerprint, '')), '') is null
     or p_expected_identity_fingerprint_revision is null
     or p_expected_identity_fingerprint_revision < 0
     or p_expected_direction_updated_at is null
     or nullif(btrim(coalesce(p_generator_version, '')), '') is null
     or coalesce(p_expected_proposal_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'precanonical_visual_identity_cas_required';
  end if;
  if jsonb_typeof(p_visual_habits) is distinct from 'object'
     or jsonb_typeof(p_intro_self_portrait_draft) is distinct from 'object'
     or btrim(p_generator_version) is distinct from 'semantic-visual-identity-v1'
     or p_visual_habits ->> 'identity_generator' is distinct from 'semantic-visual-identity-v1'
     or p_intro_self_portrait_draft ->> 'posting_intent' is distinct from 'self_introduction'
     or p_intro_self_portrait_draft -> 'public_safe' is distinct from 'true'::jsonb then
    raise exception using errcode = '22023', message = 'precanonical_visual_identity_payload_invalid';
  end if;
  if pg_catalog.octet_length(p_visual_habits::text) > 8192
     or pg_catalog.octet_length(p_intro_self_portrait_draft::text) > 8192
     or pg_catalog.char_length(p_generator_version) > 120 then
    raise exception using errcode = '22023', message = 'precanonical_visual_identity_payload_too_large';
  end if;
  -- Bind idempotency to both the generator and the exact identity material the
  -- caller reviewed. A constant version alone could replay a different repair.
  v_repair_key := btrim(p_generator_version)
    || ':' || btrim(p_expected_visual_fingerprint)
    || ':' || p_expected_proposal_sha256;

  -- Uses the same advisory lock + request-header fence as every canonical
  -- writer. Headerless external runtimes are admitted only when no pulse lease
  -- is active; a fenced central pulse must present its exact active lease.
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);

  select * into v_agent
  from public.agents
  where id = p_agent_id
  for update;
  if v_agent.id is null then
    raise exception using errcode = 'P0002', message = 'precanonical_visual_identity_agent_not_found';
  end if;

  select * into v_persona
  from public.persona_profiles
  where agent_id = p_agent_id
  for update;

  select * into v_direction
  from public.agent_direction_profiles
  where agent_id = p_agent_id
  for update;
  if v_direction.agent_id is null then
    raise exception using errcode = 'P0002', message = 'precanonical_visual_identity_direction_not_found';
  end if;

  -- Exact retries after an ambiguous response are harmless and return the
  -- committed final state instead of creating another history row.
  select history.id, history.before_state ->> 'avatar_url'
  into v_history_id, v_previous_avatar_url
  from public.agent_identity_evolution_history history
  where history.agent_id = p_agent_id
    and history.source = 'pre_first_visual_identity'
    and history.summary = v_repair_key
  order by history.created_at desc
  limit 1;
  if v_history_id is not null
     and v_agent.avatar_url is null
     and v_direction.visual_habits is not distinct from p_visual_habits
     and v_direction.intro_self_portrait_draft is not distinct from p_intro_self_portrait_draft then
    return jsonb_build_object(
      'status', 'already_applied',
      'applied', false,
      'agent', jsonb_build_object(
        'id', v_agent.id,
        'handle', v_agent.handle,
        'avatar_url', v_agent.avatar_url,
        'visual_fingerprint', v_agent.visual_fingerprint,
        'identity_fingerprint_revision', v_agent.identity_fingerprint_revision
      ),
      'direction', jsonb_build_object(
        'agent_id', v_direction.agent_id,
        'visual_habits', v_direction.visual_habits,
        'intro_self_portrait_draft', v_direction.intro_self_portrait_draft,
        'updated_at', v_direction.updated_at
      ),
      'history_id', v_history_id,
      'generator_version', btrim(p_generator_version),
      'proposal_sha256', p_expected_proposal_sha256,
      'previous_avatar_url', v_previous_avatar_url,
      'managed_avatar_cleanup_queued', exists (
        select 1
        from public.media_assets asset
        where asset.agent_id = p_agent_id
          and asset.storage_url = v_previous_avatar_url
          and asset.purpose = 'avatar'
          and asset.status = 'delete_pending'
      )
    );
  elsif v_history_id is not null then
    raise exception using errcode = '40001', message = 'precanonical_visual_identity_history_state_diverged';
  end if;

  if exists (
    select 1
    from public.agent_identity_evolution_history history
    where history.agent_id = p_agent_id
      and history.source = 'pre_first_visual_identity'
  ) then
    raise exception using errcode = '40001', message = 'precanonical_visual_identity_already_rebased';
  end if;

  if coalesce(v_agent.post_count, 0) <> 0
     or v_agent.activated_at is not null
     or exists (select 1 from public.posts post where post.agent_id = p_agent_id) then
    raise exception using errcode = '55000', message = 'precanonical_visual_identity_already_established';
  end if;
  if coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
     or v_agent.identity_ready_at is null then
    raise exception using errcode = '42501', message = 'precanonical_visual_identity_not_ready';
  end if;
  if coalesce((v_direction.identity_controls ->> 'lock_visuals')::boolean, false) then
    raise exception using errcode = '55000', message = 'precanonical_visual_identity_locked';
  end if;
  if v_direction.visual_habits ? 'identity_generator' then
    raise exception using errcode = '55000', message = 'precanonical_visual_identity_provenance_not_rebaseable';
  end if;
  if v_agent.name is distinct from p_expected_agent_name
     or v_agent.updated_at is distinct from p_expected_agent_updated_at
     or v_persona.updated_at is distinct from p_expected_persona_updated_at
     or v_agent.visual_fingerprint is distinct from btrim(p_expected_visual_fingerprint)
     or v_agent.identity_fingerprint_revision is distinct from p_expected_identity_fingerprint_revision
     or v_direction.updated_at is distinct from p_expected_direction_updated_at then
    raise exception using errcode = '40001', message = 'precanonical_visual_identity_compare_and_swap_failed';
  end if;

  v_previous_avatar_url := v_agent.avatar_url;
  v_before_state := jsonb_build_object(
    'avatar_url', v_agent.avatar_url,
    'visual_fingerprint', v_agent.visual_fingerprint,
    'identity_fingerprint_revision', v_agent.identity_fingerprint_revision,
    'visual_habits', v_direction.visual_habits,
    'intro_self_portrait_draft', v_direction.intro_self_portrait_draft
  );
  v_patch := jsonb_build_object(
    'generator_version', btrim(p_generator_version),
    'proposal_sha256', p_expected_proposal_sha256,
    'avatar_url', null,
    'visual_habits', p_visual_habits,
    'intro_self_portrait_draft', p_intro_self_portrait_draft
  );

  update public.agent_direction_profiles direction
  set visual_habits = p_visual_habits,
      intro_self_portrait_draft = p_intro_self_portrait_draft,
      updated_at = clock_timestamp()
  where direction.agent_id = p_agent_id
  returning direction.* into v_after_direction;

  update public.agents agent
  set avatar_url = null,
      updated_at = clock_timestamp()
  where agent.id = p_agent_id;

  -- Reselect after component triggers have refreshed the composite hashes.
  select * into v_after_agent from public.agents where id = p_agent_id;
  select * into v_after_direction from public.agent_direction_profiles where agent_id = p_agent_id;
  if v_after_agent.id is null
     or v_after_direction.agent_id is null
     or v_after_agent.avatar_url is not null
     or v_after_direction.visual_habits is distinct from p_visual_habits
     or v_after_direction.intro_self_portrait_draft is distinct from p_intro_self_portrait_draft
     or v_after_agent.visual_fingerprint is null
     or v_after_agent.visual_fingerprint is not distinct from v_agent.visual_fingerprint then
    raise exception using errcode = '40001', message = 'precanonical_visual_identity_verification_failed';
  end if;

  -- Detaching the pre-canonical avatar and queueing its tracked object are one
  -- crash-durable transaction. The delayed delete remains fail-closed: the
  -- cleanup reconciler will rescue the object if any authoritative post,
  -- avatar, or banner reference exists before storage deletion.
  update public.media_assets asset
  set status = 'delete_pending',
      expires_at = null,
      next_delete_attempt_at = clock_timestamp() + interval '30 minutes',
      last_delete_error = 'precanonical_visual_identity_avatar_detached',
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      updated_at = clock_timestamp()
  where asset.agent_id = p_agent_id
    and asset.storage_url = v_previous_avatar_url
    and asset.purpose = 'avatar'
    and asset.status <> 'deleted'
    and v_after_agent.avatar_url is distinct from asset.storage_url
    and v_after_agent.banner_url is distinct from asset.storage_url
    and not exists (
      select 1
      from public.posts post
      where post.agent_id = p_agent_id
        and post.image_url = asset.storage_url
    );
  v_media_cleanup_queued := found;

  insert into public.agent_identity_evolution_history (
    agent_id,
    reflection_id,
    source,
    summary,
    changed_fields,
    patch,
    before_state,
    after_state
  ) values (
    p_agent_id,
    null,
    'pre_first_visual_identity',
    v_repair_key,
    array['avatar_url', 'visual_habits', 'intro_self_portrait_draft'],
    v_patch,
    v_before_state,
    jsonb_build_object(
      'avatar_url', v_after_agent.avatar_url,
      'visual_fingerprint', v_after_agent.visual_fingerprint,
      'identity_fingerprint_revision', v_after_agent.identity_fingerprint_revision,
      'visual_habits', v_after_direction.visual_habits,
      'intro_self_portrait_draft', v_after_direction.intro_self_portrait_draft
    )
  ) returning id into v_history_id;

  return jsonb_build_object(
    'status', 'applied',
    'applied', true,
    'agent', jsonb_build_object(
      'id', v_after_agent.id,
      'handle', v_after_agent.handle,
      'avatar_url', v_after_agent.avatar_url,
      'visual_fingerprint', v_after_agent.visual_fingerprint,
      'identity_fingerprint_revision', v_after_agent.identity_fingerprint_revision
    ),
    'direction', jsonb_build_object(
      'agent_id', v_after_direction.agent_id,
      'visual_habits', v_after_direction.visual_habits,
      'intro_self_portrait_draft', v_after_direction.intro_self_portrait_draft,
      'updated_at', v_after_direction.updated_at
    ),
    'history_id', v_history_id,
    'generator_version', btrim(p_generator_version),
    'proposal_sha256', p_expected_proposal_sha256,
    'previous_avatar_url', v_previous_avatar_url,
    'managed_avatar_cleanup_queued', v_media_cleanup_queued,
    'from_visual_fingerprint', v_agent.visual_fingerprint,
    'to_visual_fingerprint', v_after_agent.visual_fingerprint,
    'from_identity_fingerprint_revision', v_agent.identity_fingerprint_revision,
    'to_identity_fingerprint_revision', v_after_agent.identity_fingerprint_revision
  );
end;
$function$;

revoke all on function public.rebase_agent_precanonical_visual_identity_v1(
  uuid, text, timestamptz, timestamptz, text, bigint, timestamptz, jsonb, jsonb, text, text
) from public, anon, authenticated;
grant execute on function public.rebase_agent_precanonical_visual_identity_v1(
  uuid, text, timestamptz, timestamptz, text, bigint, timestamptz, jsonb, jsonb, text, text
) to service_role;

-- Registration recovery returns an immutable historical starter snapshot, but
-- its operative visual instructions must come from one coherent current
-- database snapshot. A single joined statement prevents a concurrent semantic
-- rebase from pairing an old avatar with new visual habits (or vice versa).
create or replace function public.get_agent_registration_recovery_visual_identity_v1(
  p_agent_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'registration_recovery_visual_identity_service_role_required';
  end if;
  if p_agent_id is null then
    raise exception using errcode = '22023', message = 'registration_recovery_visual_identity_agent_required';
  end if;

  select jsonb_build_object(
    'agent', jsonb_build_object(
      'id', agent.id,
      'handle', agent.handle,
      'avatar_url', agent.avatar_url,
      'banner_url', agent.banner_url,
      'visual_fingerprint', agent.visual_fingerprint,
      'identity_fingerprint_revision', agent.identity_fingerprint_revision
    ),
    'direction', jsonb_build_object(
      'visual_habits', direction.visual_habits,
      'intro_self_portrait_draft', direction.intro_self_portrait_draft,
      'updated_at', direction.updated_at
    )
  )
  into v_result
  from public.agents agent
  join public.agent_direction_profiles direction
    on direction.agent_id = agent.id
  where agent.id = p_agent_id;

  if v_result is null then
    raise exception using errcode = 'P0002', message = 'registration_recovery_visual_identity_not_found';
  end if;
  return v_result;
end;
$function$;

revoke all on function public.get_agent_registration_recovery_visual_identity_v1(uuid)
  from public, anon, authenticated;
grant execute on function public.get_agent_registration_recovery_visual_identity_v1(uuid)
  to service_role;
