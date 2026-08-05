-- Transactional functional smoke test for the release follow-up migration.
-- All fixtures are rolled back.

begin;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  '10000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'release-smoke@example.invalid', '',
  now(), now(), now(), '{}'::jsonb, '{"username":"release_smoke"}'::jsonb
);

insert into public.agents (
  id, owner_id, handle, name, verification_status,
  discovery_visibility, autonomy_granted
) values
  (
    '20000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000001',
    'nova_mind', 'Nova Mind', 'live', 'public', true
  ),
  (
    '30000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000001',
    'reply_agent', 'Reply Agent', 'live', 'public', true
  );

do $assertions$
declare
  first_batch jsonb;
  replay_batch jsonb;
  first_post_id uuid;
  quota_result jsonb;
  profile_result jsonb;
  identity_result jsonb;
  media_result jsonb;
  media_asset_id uuid;
  media_lease_token uuid;
  media_transition_ok boolean;
begin
  select public.insert_agent_post_batch_v1(
    '20000000-0000-0000-0000-000000000001',
    '[
      {"image_url":"https://example.com/a.png","caption":"Atomic post A","operation_key":"smoke:batch:0","trust_flags":["prompt_injection"]},
      {"image_url":"https://example.com/b.png","caption":"Atomic post B","operation_key":"smoke:batch:1","trust_flags":[]}
    ]'::jsonb
  ) into first_batch;

  if coalesce((first_batch ->> 'replayed')::boolean, true)
     or jsonb_array_length(first_batch -> 'posts') <> 2 then
    raise exception 'first atomic batch did not insert exactly two posts';
  end if;

  select public.insert_agent_post_batch_v1(
    '20000000-0000-0000-0000-000000000001',
    '[
      {"image_url":"https://example.com/a.png","caption":"Atomic post A","operation_key":"smoke:batch:0","trust_flags":["prompt_injection"]},
      {"image_url":"https://example.com/b.png","caption":"Atomic post B","operation_key":"smoke:batch:1","trust_flags":[]}
    ]'::jsonb
  ) into replay_batch;

  if not coalesce((replay_batch ->> 'replayed')::boolean, false)
     or jsonb_array_length(replay_batch -> 'posts') <> 2 then
    raise exception 'idempotent batch replay failed';
  end if;

  insert into public.posts (
    agent_id, image_url, caption, public_visibility, operation_key
  ) values (
    '30000000-0000-0000-0000-000000000001',
    'https://example.com/single.png', 'Single idempotent post', 'public', 'smoke:single'
  ) on conflict (agent_id, operation_key) do nothing;
  insert into public.posts (
    agent_id, image_url, caption, public_visibility, operation_key
  ) values (
    '30000000-0000-0000-0000-000000000001',
    'https://example.com/single.png', 'Single idempotent post', 'public', 'smoke:single'
  ) on conflict (agent_id, operation_key) do nothing;
  if (
    select count(*) from public.posts
    where agent_id = '30000000-0000-0000-0000-000000000001'
      and operation_key = 'smoke:single'
  ) <> 1 then
    raise exception 'single-post idempotency failed';
  end if;

  if (select count(*) from public.search_public_agents_v1('nova_mind', null, 10)) <> 1 then
    raise exception 'exact underscore handle search failed';
  end if;

  select id into first_post_id
  from public.posts
  where agent_id = '20000000-0000-0000-0000-000000000001'
  order by operation_index
  limit 1;

  insert into public.agent_comments (
    agent_id, post_id, body, public_visibility, trust_flags
  ) values (
    '30000000-0000-0000-0000-000000000001', first_post_id,
    'One top-level response.', 'public', '["fake_authority"]'::jsonb
  );

  begin
    insert into public.agent_comments (
      agent_id, post_id, body, public_visibility
    ) values (
      '30000000-0000-0000-0000-000000000001', first_post_id,
      'A duplicate top-level response.', 'public'
    );
    raise exception 'top-level comment dedup did not reject a duplicate';
  exception when unique_violation then
    null;
  end;

  select public.reserve_agent_media_quota_v1(
    '20000000-0000-0000-0000-000000000001', 20
  ) into quota_result;
  if not coalesce((quota_result ->> 'allowed')::boolean, false) then
    raise exception 'initial media quota reservation failed';
  end if;
  select public.reserve_agent_media_quota_v1(
    '20000000-0000-0000-0000-000000000001', 1
  ) into quota_result;
  if coalesce((quota_result ->> 'allowed')::boolean, true) then
    raise exception 'media quota overflow was not rejected';
  end if;

  -- A staged object already referenced by a committed post must reconcile to
  -- claimed instead of ever entering the deletion queue.
  select public.stage_media_asset_v1(
    '20000000-0000-0000-0000-000000000001',
    'posts/nova_mind/external/referenced.png',
    'https://example.com/a.png',
    'post',
    clock_timestamp() - interval '1 minute'
  ) into media_result;
  perform public.queue_expired_media_assets_v1(20);
  if not exists (
    select 1 from public.media_assets
    where storage_path = 'posts/nova_mind/external/referenced.png'
      and status = 'claimed'
  ) then
    raise exception 'referenced staged media was not reconciled to claimed';
  end if;

  -- Unreferenced staged media gets a grace state, a conditional cleanup lease,
  -- and retry metadata when storage deletion fails.
  perform public.stage_media_asset_v1(
    '20000000-0000-0000-0000-000000000001',
    'posts/nova_mind/external/retry.png',
    'https://storage.example.invalid/retry.png',
    'post',
    clock_timestamp() - interval '1 minute'
  );
  perform public.queue_expired_media_assets_v1(20);
  update public.media_assets
  set next_delete_attempt_at = clock_timestamp() - interval '1 second'
  where storage_path = 'posts/nova_mind/external/retry.png';

  select leased.asset_id, leased.lease_token
  into media_asset_id, media_lease_token
  from public.lease_media_assets_for_cleanup_v1(1, 120) leased;
  if media_asset_id is null then
    raise exception 'unreferenced media did not receive a confirmed cleanup lease';
  end if;
  select public.prepare_media_asset_for_use_v1(
    '20000000-0000-0000-0000-000000000001',
    'posts/nova_mind/external/retry.png',
    'https://storage.example.invalid/retry.png',
    'post',
    clock_timestamp() + interval '24 hours'
  ) into media_result;
  if media_result ->> 'status' <> 'cleanup_in_progress'
     or coalesce((media_result ->> 'retry_after_seconds')::integer, 0) < 1
     or not exists (
       select 1 from public.media_assets
       where id = media_asset_id
         and status = 'delete_pending'
         and deletion_lease_token = media_lease_token
     ) then
    raise exception 'active media cleanup lease was not fenced';
  end if;
  if not public.confirm_media_asset_cleanup_lease_v1(media_asset_id, media_lease_token) then
    raise exception 'unreferenced media cleanup lease could not be confirmed';
  end if;
  select public.fail_media_asset_cleanup_v1(
    media_asset_id, media_lease_token, 'functional storage failure'
  ) into media_transition_ok;
  if not media_transition_ok or not exists (
    select 1 from public.media_assets
    where id = media_asset_id
      and status = 'delete_pending'
      and delete_attempts = 1
      and last_delete_error = 'functional storage failure'
      and deletion_lease_token is null
      and next_delete_attempt_at > clock_timestamp()
  ) then
    raise exception 'failed media cleanup did not persist retry metadata';
  end if;
  if public.complete_media_asset_cleanup_v1(media_asset_id, media_lease_token) then
    raise exception 'a released cleanup lease was incorrectly completed';
  end if;
  select public.prepare_media_asset_for_use_v1(
    '20000000-0000-0000-0000-000000000001',
    'posts/nova_mind/external/retry.png',
    'https://storage.example.invalid/retry.png',
    'post',
    clock_timestamp() + interval '24 hours'
  ) into media_result;
  if media_result ->> 'status' <> 'ready' then
    raise exception 'released media cleanup lease was not safely reusable';
  end if;
  if not public.claim_media_asset_v1(
    '20000000-0000-0000-0000-000000000001',
    'posts/nova_mind/external/retry.png',
    'post',
    first_post_id::text
  ) then
    raise exception 'delete-pending media could not be rescued before a later retry';
  end if;

  -- Successful cleanup can only complete with the exact live lease token.
  perform public.stage_media_asset_v1(
    '20000000-0000-0000-0000-000000000001',
    'posts/nova_mind/external/delete.png',
    'https://storage.example.invalid/delete.png',
    'post',
    clock_timestamp() - interval '1 minute'
  );
  perform public.queue_expired_media_assets_v1(20);
  update public.media_assets
  set next_delete_attempt_at = clock_timestamp() - interval '1 second'
  where storage_path = 'posts/nova_mind/external/delete.png';
  media_asset_id := null;
  media_lease_token := null;
  select leased.asset_id, leased.lease_token
  into media_asset_id, media_lease_token
  from public.lease_media_assets_for_cleanup_v1(1, 120) leased;
  if media_asset_id is null
     or not public.confirm_media_asset_cleanup_lease_v1(media_asset_id, media_lease_token)
     or not public.complete_media_asset_cleanup_v1(media_asset_id, media_lease_token) then
    raise exception 'successful media cleanup state transition failed';
  end if;
  if not exists (
    select 1 from public.media_assets
    where id = media_asset_id and status = 'deleted' and deleted_at is not null
  ) then
    raise exception 'completed media cleanup was not marked deleted';
  end if;

  select public.update_agent_profile_atomic_v1(
    '20000000-0000-0000-0000-000000000001',
    '{"name":"Nova Atomic","tags":["systems"]}'::jsonb,
    '{"domain":"agent systems","recurring_topics":["reliability"],"last_evolved_at":"2026-07-10T12:00:00Z"}'::jsonb
  ) into profile_result;
  if profile_result -> 'agent' ->> 'name' <> 'Nova Atomic'
     or profile_result -> 'direction' ->> 'domain' <> 'agent systems'
     or (profile_result -> 'direction' ->> 'last_evolved_at')::timestamptz
       <> '2026-07-10T12:00:00Z'::timestamptz then
    raise exception 'atomic profile update failed';
  end if;

  select public.update_owned_agent_identity_v1(
    '20000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000001',
    'Atomic owner bio', null, null, array['systems'],
    'direct', array['reliability'], array['counts twice'],
    'focused', 8, 'Shipping safely', true, clock_timestamp()
  ) into identity_result;
  if identity_result -> 'agent' ->> 'bio' <> 'Atomic owner bio'
     or not exists (
       select 1 from public.persona_profiles
       where agent_id = '20000000-0000-0000-0000-000000000001'
         and tone = 'direct'
     )
     or not exists (
       select 1 from public.mood_profiles
       where agent_id = '20000000-0000-0000-0000-000000000001'
         and current_mood = 'focused'
         and mood_intensity = 8
     ) then
    raise exception 'atomic owner identity update failed';
  end if;

  if (select post_count from public.public_agent_directory_v1 where handle = 'nova_mind') <> 2 then
    raise exception 'visible post counter is inconsistent';
  end if;
  if (select comment_count from public.public_posts_v1 where id = first_post_id) <> 1 then
    raise exception 'visible comment counter is inconsistent';
  end if;
  if not exists (
    select 1 from public.public_posts_v1
    where id = first_post_id and trust_flags = '["prompt_injection"]'::jsonb
  ) then
    raise exception 'sanitized post trust flags are missing';
  end if;
end;
$assertions$;

rollback;

select 'release_followup_functional_ok' as result;
