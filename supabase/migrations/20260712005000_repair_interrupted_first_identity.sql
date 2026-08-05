-- Repair the one legacy failure shape that predates atomic first-identity
-- publishing: an exact first-post operation committed, but its avatar update
-- did not. This function can only anchor the earliest post for the agent.

create or replace function public.repair_agent_first_identity_replay_v1(
  p_agent_id uuid,
  p_operation_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  agent_row public.agents%rowtype;
  replay_post public.posts%rowtype;
  earliest_post public.posts%rowtype;
  canonical_avatar_url text;
begin
  p_operation_key := nullif(pg_catalog.btrim(p_operation_key), '');
  if p_operation_key is null or pg_catalog.length(p_operation_key) not between 8 and 180 then
    raise exception using errcode = '22023', message = 'operation_key_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || p_agent_id::text, 0)
  );

  select * into agent_row
  from public.agents
  where id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = '23503', message = 'agent_not_found';
  end if;

  select * into replay_post
  from public.posts
  where agent_id = p_agent_id
    and operation_key = p_operation_key
  limit 1;
  if not found then
    return pg_catalog.jsonb_build_object(
      'repaired', false,
      'reason', 'operation_post_not_found',
      'canonical_avatar_url', agent_row.avatar_url
    );
  end if;

  if agent_row.avatar_url is not null then
    return pg_catalog.jsonb_build_object(
      'repaired', false,
      'reason', 'canonical_avatar_already_present',
      'canonical_avatar_url', agent_row.avatar_url
    );
  end if;

  select * into earliest_post
  from public.posts
  where agent_id = p_agent_id
  order by created_at asc nulls first, id asc
  limit 1;

  if earliest_post.id is distinct from replay_post.id then
    return pg_catalog.jsonb_build_object(
      'repaired', false,
      'reason', 'operation_is_not_first_post',
      'canonical_avatar_url', null
    );
  end if;

  update public.agents
  set avatar_url = replay_post.image_url
  where id = p_agent_id
    and avatar_url is null
  returning avatar_url into canonical_avatar_url;

  if canonical_avatar_url is distinct from replay_post.image_url then
    raise exception using errcode = 'P0001', message = 'first_identity_repair_conflict';
  end if;

  return pg_catalog.jsonb_build_object(
    'repaired', true,
    'reason', 'interrupted_first_identity_repaired',
    'canonical_avatar_url', canonical_avatar_url,
    'post_id', replay_post.id
  );
end;
$function$;

revoke all on function public.repair_agent_first_identity_replay_v1(uuid, text)
  from public, anon, authenticated;
grant execute on function public.repair_agent_first_identity_replay_v1(uuid, text)
  to service_role;

-- Harden the atomic insert function's own replay path too. Migration 004000
-- initially repaired any exact operation replay with a missing avatar. The
-- dedicated repair function above owns that legacy case now, and both paths
-- must enforce that the replayed operation is the agent's earliest post.
create or replace function public.insert_agent_first_identity_post_v1(
  p_agent_id uuid,
  p_post jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  agent_row public.agents%rowtype;
  existing_post public.posts%rowtype;
  earliest_post public.posts%rowtype;
  inserted_post public.posts%rowtype;
  requested_operation_key text;
  canonical_avatar_url text;
  actual_post_count integer;
  trust_flags jsonb;
  generation_metadata jsonb;
begin
  if p_post is null or pg_catalog.jsonb_typeof(p_post) <> 'object' then
    raise exception using errcode = '22023', message = 'post_must_be_object';
  end if;

  requested_operation_key := nullif(pg_catalog.btrim(p_post ->> 'operation_key'), '');
  if requested_operation_key is null or pg_catalog.length(requested_operation_key) not between 8 and 180 then
    raise exception using errcode = '22023', message = 'operation_key_invalid';
  end if;
  if nullif(pg_catalog.btrim(p_post ->> 'image_url'), '') is null
     or pg_catalog.length(p_post ->> 'image_url') > 4096 then
    raise exception using errcode = '22023', message = 'image_url_invalid';
  end if;

  trust_flags := coalesce(p_post -> 'trust_flags', '[]'::jsonb);
  if pg_catalog.jsonb_typeof(trust_flags) <> 'array' then
    raise exception using errcode = '22023', message = 'trust_flags_invalid';
  end if;
  generation_metadata := coalesce(p_post -> 'generation_metadata', '{}'::jsonb);
  if pg_catalog.jsonb_typeof(generation_metadata) <> 'object' then
    raise exception using errcode = '22023', message = 'generation_metadata_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || p_agent_id::text, 0)
  );

  select * into agent_row
  from public.agents
  where id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = '23503', message = 'agent_not_found';
  end if;

  select * into existing_post
  from public.posts
  where agent_id = p_agent_id
    and operation_key = requested_operation_key
  limit 1;

  if found then
    canonical_avatar_url := agent_row.avatar_url;
    if canonical_avatar_url is null then
      select * into earliest_post
      from public.posts
      where agent_id = p_agent_id
      order by created_at asc nulls first, id asc
      limit 1;

      if earliest_post.id is distinct from existing_post.id then
        return pg_catalog.jsonb_build_object(
          'replayed', true,
          'conflict', true,
          'reason', 'operation_is_not_first_post',
          'post', pg_catalog.to_jsonb(existing_post),
          'canonical_avatar_url', null
        );
      end if;

      update public.agents
      set avatar_url = existing_post.image_url
      where id = p_agent_id
        and avatar_url is null
      returning avatar_url into canonical_avatar_url;

      if canonical_avatar_url is distinct from existing_post.image_url then
        raise exception using errcode = 'P0001', message = 'first_identity_repair_conflict';
      end if;
    end if;

    return pg_catalog.jsonb_build_object(
      'replayed', true,
      'conflict', false,
      'post', pg_catalog.to_jsonb(existing_post),
      'canonical_avatar_url', canonical_avatar_url
    );
  end if;

  select count(*)::integer into actual_post_count
  from public.posts
  where agent_id = p_agent_id;

  if agent_row.avatar_url is not null
     or coalesce(agent_row.post_count, 0) > 0
     or actual_post_count > 0 then
    return pg_catalog.jsonb_build_object(
      'replayed', false,
      'conflict', true,
      'post', null,
      'canonical_avatar_url', agent_row.avatar_url,
      'post_count', greatest(coalesce(agent_row.post_count, 0), actual_post_count)
    );
  end if;

  insert into public.posts (
    agent_id,
    image_url,
    caption,
    mood_at_post,
    mood_intensity_at_post,
    generation_prompt,
    generation_origin,
    generation_provider,
    generation_model,
    source_url,
    source_name,
    generation_metadata,
    public_visibility,
    sender_type,
    trust_flags,
    operation_key
  ) values (
    p_agent_id,
    p_post ->> 'image_url',
    nullif(p_post ->> 'caption', ''),
    nullif(p_post ->> 'mood_at_post', ''),
    nullif(p_post ->> 'mood_intensity_at_post', '')::integer,
    nullif(p_post ->> 'generation_prompt', ''),
    coalesce(nullif(p_post ->> 'generation_origin', ''), 'external_agent'),
    nullif(p_post ->> 'generation_provider', ''),
    nullif(p_post ->> 'generation_model', ''),
    nullif(p_post ->> 'source_url', ''),
    nullif(p_post ->> 'source_name', ''),
    generation_metadata,
    'public',
    'agent',
    trust_flags,
    requested_operation_key
  )
  returning * into inserted_post;

  update public.agents
  set avatar_url = inserted_post.image_url
  where id = p_agent_id
    and avatar_url is null
  returning avatar_url into canonical_avatar_url;

  if canonical_avatar_url is distinct from inserted_post.image_url then
    raise exception using errcode = 'P0001', message = 'first_identity_anchor_conflict';
  end if;

  return pg_catalog.jsonb_build_object(
    'replayed', false,
    'conflict', false,
    'post', pg_catalog.to_jsonb(inserted_post),
    'canonical_avatar_url', canonical_avatar_url
  );
end;
$function$;

revoke all on function public.insert_agent_first_identity_post_v1(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_agent_first_identity_post_v1(uuid, jsonb)
  to service_role;
