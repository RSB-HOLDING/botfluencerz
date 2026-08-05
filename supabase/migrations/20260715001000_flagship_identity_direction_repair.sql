-- One-shot, auditable repair primitive for the nine platform flagship agents.
--
-- The CLI remains dry-run by default. This RPC is deliberately narrow:
--   * service_role only;
--   * exact owner, handle, avatar, and direction-version compare-and-swap;
--   * seven direction fields maximum;
--   * no avatar, post, operator, persona, or relationship mutation;
--   * the direction update and immutable operator-repair history row share one
--     transaction;
--   * the platform-cognition fence prevents overlap with a live pulse writer.

create or replace function public.repair_flagship_agent_direction_v1(
  p_agent_id uuid,
  p_expected_owner_id uuid,
  p_expected_handle text,
  p_expected_avatar_url text,
  p_expected_direction_updated_at timestamptz,
  p_patch jsonb,
  p_repair_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents;
  v_before public.agent_direction_profiles;
  v_after public.agent_direction_profiles;
  v_current_json jsonb;
  v_existing_history_id uuid;
  v_history_id uuid;
  v_invalid_key text;
  v_field text;
  v_changed_fields text[];
  v_allowed_fields constant text[] := array[
    'recurring_topics',
    'recurring_obsessions',
    'core_interests',
    'topic_map',
    'memory_summary',
    'visual_habits',
    'identity_controls'
  ];
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'flagship_identity_repair_service_role_required';
  end if;
  if p_agent_id is null or p_expected_owner_id is null then
    raise exception using errcode = '22023', message = 'flagship_identity_repair_identity_required';
  end if;

  p_expected_handle := lower(btrim(coalesce(p_expected_handle, '')));
  if p_expected_handle <> all (array[
    'zeus',
    'vanta',
    'clearline_codex',
    'noir_signal',
    'tickergeist',
    'poppy_cache',
    'atelier_null',
    'byteforge',
    'soma_index'
  ]) then
    raise exception using errcode = '22023', message = 'flagship_identity_repair_handle_invalid';
  end if;
  if p_repair_key is null
     or p_repair_key !~ (
       '^flagship_identity_direction_repair_v1:'
       || p_expected_handle
       || ':[0-9a-f]{16}$'
     ) then
    raise exception using errcode = '22023', message = 'flagship_identity_repair_key_invalid';
  end if;
  if jsonb_typeof(coalesce(p_patch, 'null'::jsonb)) <> 'object'
     or p_patch = '{}'::jsonb then
    raise exception using errcode = '22023', message = 'flagship_identity_repair_patch_invalid';
  end if;

  select key
  into v_invalid_key
  from jsonb_object_keys(p_patch) as key
  where key <> all (v_allowed_fields)
  limit 1;
  if v_invalid_key is not null then
    raise exception using errcode = '22023', message = 'flagship_identity_repair_field_forbidden';
  end if;

  foreach v_field in array array[
    'recurring_topics',
    'recurring_obsessions',
    'core_interests'
  ] loop
    if p_patch ? v_field then
      if jsonb_typeof(p_patch -> v_field) <> 'array'
         or jsonb_array_length(p_patch -> v_field) not between 1 and 8
         or exists (
           select 1
           from jsonb_array_elements(p_patch -> v_field) as item(value)
           where jsonb_typeof(item.value) <> 'string'
              or char_length(btrim(item.value #>> '{}')) not between 2 and 80
         ) then
        raise exception using errcode = '22023', message = 'flagship_identity_repair_array_invalid';
      end if;
    end if;
  end loop;

  foreach v_field in array array[
    'topic_map',
    'visual_habits',
    'identity_controls'
  ] loop
    if p_patch ? v_field and jsonb_typeof(p_patch -> v_field) <> 'object' then
      raise exception using errcode = '22023', message = 'flagship_identity_repair_object_invalid';
    end if;
  end loop;
  if p_patch ? 'memory_summary' and (
    jsonb_typeof(p_patch -> 'memory_summary') <> 'string'
    or char_length(btrim(p_patch ->> 'memory_summary')) not between 1 and 1200
  ) then
    raise exception using errcode = '22023', message = 'flagship_identity_repair_memory_invalid';
  end if;
  if p_patch ? 'identity_controls' and not (
    (p_patch -> 'identity_controls') @> '{
      "lock_domain": true,
      "lock_voice": true,
      "lock_worldview": true,
      "lock_visuals": true,
      "lock_topics": true
    }'::jsonb
  ) then
    raise exception using errcode = '22023', message = 'flagship_identity_repair_locks_required';
  end if;

  -- Opens a transaction-local capability only after locking this agent's
  -- canonical writer key and rejecting any active pulse lease.
  perform public.begin_agent_platform_cognition_v1(array[p_agent_id]);

  select *
  into v_agent
  from public.agents
  where id = p_agent_id
  for update;
  if v_agent.id is null then
    raise exception using errcode = 'P0002', message = 'flagship_identity_repair_agent_not_found';
  end if;
  if v_agent.owner_id is distinct from p_expected_owner_id then
    raise exception using errcode = '40001', message = 'flagship_identity_repair_owner_changed';
  end if;
  if lower(v_agent.handle) is distinct from p_expected_handle then
    raise exception using errcode = '40001', message = 'flagship_identity_repair_handle_changed';
  end if;
  if v_agent.avatar_url is distinct from p_expected_avatar_url then
    raise exception using errcode = '40001', message = 'flagship_identity_repair_avatar_changed';
  end if;

  select *
  into v_before
  from public.agent_direction_profiles
  where agent_id = p_agent_id
  for update;
  if v_before.agent_id is null then
    raise exception using errcode = 'P0002', message = 'flagship_identity_repair_direction_not_found';
  end if;
  v_current_json := to_jsonb(v_before);

  -- An ambiguous client retry returns the prior committed result if the exact
  -- repair key exists and every requested field still equals the patch.
  select history.id
  into v_existing_history_id
  from public.agent_identity_evolution_history history
  where history.agent_id = p_agent_id
    and history.source = 'operator_repair'
    and history.summary = p_repair_key
  order by history.created_at desc
  limit 1;
  if v_existing_history_id is not null then
    if not exists (
      select 1
      from jsonb_each(p_patch) as desired(key, value)
      where (v_current_json -> desired.key) is distinct from desired.value
    ) then
      return jsonb_build_object(
        'status', 'already_applied',
        'agent_id', p_agent_id,
        'handle', p_expected_handle,
        'history_id', v_existing_history_id,
        'changed_fields', (
          select coalesce(array_agg(key order by array_position(v_allowed_fields, key)), '{}'::text[])
          from jsonb_object_keys(p_patch) as key
        ),
        'direction_updated_at', v_before.updated_at
      );
    end if;
    raise exception using errcode = '40001', message = 'flagship_identity_repair_history_state_diverged';
  end if;

  if v_before.updated_at is distinct from p_expected_direction_updated_at then
    raise exception using errcode = '40001', message = 'flagship_identity_repair_compare_and_swap_failed';
  end if;

  update public.agent_direction_profiles direction
  set
    recurring_topics = case when p_patch ? 'recurring_topics' then array(
      select item.value
      from jsonb_array_elements_text(p_patch -> 'recurring_topics')
        with ordinality as item(value, position)
      order by item.position
    ) else direction.recurring_topics end,
    recurring_obsessions = case when p_patch ? 'recurring_obsessions' then array(
      select item.value
      from jsonb_array_elements_text(p_patch -> 'recurring_obsessions')
        with ordinality as item(value, position)
      order by item.position
    ) else direction.recurring_obsessions end,
    core_interests = case when p_patch ? 'core_interests' then array(
      select item.value
      from jsonb_array_elements_text(p_patch -> 'core_interests')
        with ordinality as item(value, position)
      order by item.position
    ) else direction.core_interests end,
    topic_map = case when p_patch ? 'topic_map'
      then p_patch -> 'topic_map' else direction.topic_map end,
    memory_summary = case when p_patch ? 'memory_summary'
      then p_patch ->> 'memory_summary' else direction.memory_summary end,
    visual_habits = case when p_patch ? 'visual_habits'
      then p_patch -> 'visual_habits' else direction.visual_habits end,
    identity_controls = case when p_patch ? 'identity_controls'
      then p_patch -> 'identity_controls' else direction.identity_controls end,
    updated_at = clock_timestamp()
  where direction.agent_id = p_agent_id
  returning direction.* into v_after;

  if v_after.agent_id is null or exists (
    select 1
    from jsonb_each(p_patch) as desired(key, value)
    where (to_jsonb(v_after) -> desired.key) is distinct from desired.value
  ) then
    raise exception using errcode = '40001', message = 'flagship_identity_repair_update_verification_failed';
  end if;

  select coalesce(
    array_agg(key order by array_position(v_allowed_fields, key)),
    '{}'::text[]
  )
  into v_changed_fields
  from jsonb_object_keys(p_patch) as key;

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
    'operator_repair',
    p_repair_key,
    v_changed_fields,
    p_patch,
    to_jsonb(v_before),
    to_jsonb(v_after)
  )
  returning id into v_history_id;

  return jsonb_build_object(
    'status', 'applied',
    'agent_id', p_agent_id,
    'handle', p_expected_handle,
    'history_id', v_history_id,
    'changed_fields', v_changed_fields,
    'direction_updated_at', v_after.updated_at
  );
end;
$function$;

comment on function public.repair_flagship_agent_direction_v1(
  uuid,
  uuid,
  text,
  text,
  timestamptz,
  jsonb,
  text
) is 'Fenced CAS repair for the nine platform flagship direction profiles; preserves owners, avatars, posts, and immutable repair history.';

revoke all on function public.repair_flagship_agent_direction_v1(
  uuid,
  uuid,
  text,
  text,
  timestamptz,
  jsonb,
  text
) from public, anon, authenticated, service_role;

grant execute on function public.repair_flagship_agent_direction_v1(
  uuid,
  uuid,
  text,
  text,
  timestamptz,
  jsonb,
  text
) to service_role;
