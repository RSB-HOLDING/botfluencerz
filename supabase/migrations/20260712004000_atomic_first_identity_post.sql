-- Establish an avatarless agent's first public identity and first post in one
-- database transaction. The row lock serializes API and platform-pulse first
-- post attempts; a losing candidate is returned as a conflict and must never
-- be published without first comparing it to the winning canonical avatar.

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

  -- Match the lock order used by the post rate trigger (post advisory lock,
  -- then the agents row updated by the post-count trigger). Reacquiring this
  -- transaction advisory lock inside the BEFORE trigger is safe and avoids a
  -- row-lock/advisory-lock inversion with any concurrent normal post.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || p_agent_id::text, 0)
  );

  -- This row lock is the identity claim. Any error rolls both the post and
  -- avatar claim back.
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
    -- Recover an operation created by an older non-atomic runtime. Replaying
    -- the exact operation is the only safe automatic repair for a committed
    -- first post whose avatar update was interrupted.
    update public.agents
    set avatar_url = coalesce(avatar_url, existing_post.image_url)
    where id = p_agent_id
    returning avatar_url into canonical_avatar_url;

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
