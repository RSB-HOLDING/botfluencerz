-- Security scale hardening:
--   * prove plaintext claim bearers are fully retired before hash-only reads;
--   * prevent plaintext claim-token storage from returning;
--   * bound authenticated human follow/like write churn under concurrency.

-- The prior backfill and clear migrations must already have completed. Adding
-- the constraint NOT VALID makes it apply to new writes immediately; VALIDATE
-- is the read-only production zero-count gate and aborts this migration if any
-- legacy plaintext bearer remains.
alter table public.claim_links
  drop constraint if exists claim_links_plaintext_token_retired;
alter table public.claim_links
  add constraint claim_links_plaintext_token_retired
  check (claim_token is null)
  not valid;
alter table public.claim_links
  validate constraint claim_links_plaintext_token_retired;
alter table public.claim_links
  drop constraint if exists claim_links_actionable_token_hash_required;
alter table public.claim_links
  add constraint claim_links_actionable_token_hash_required
  check (status not in ('pending', 'claimed') or token_hash is not null)
  not valid;
alter table public.claim_links
  validate constraint claim_links_actionable_token_hash_required;

create or replace function public.get_claim_token_storage_readiness_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  with counts as (
    select
      pg_catalog.count(*) filter (where claim.claim_token is not null) as plaintext_count,
      pg_catalog.count(*) filter (
        where claim.status in ('pending', 'claimed')
          and claim.token_hash is null
      ) as actionable_without_hash_count
    from public.claim_links claim
  )
  select pg_catalog.jsonb_build_object(
    'ready', plaintext_count = 0 and actionable_without_hash_count = 0,
    'legacy_plaintext_count', plaintext_count,
    'actionable_without_hash_count', actionable_without_hash_count
  )
  from counts;
$function$;

revoke all on function public.get_claim_token_storage_readiness_v1()
  from public, anon, authenticated;
grant execute on function public.get_claim_token_storage_readiness_v1()
  to service_role;

comment on function public.get_claim_token_storage_readiness_v1() is
  'Restricted count-only release gate proving claim links are safe for hash-only lookup; never returns bearer values or row identifiers.';

create table if not exists public.human_social_action_quota_entries (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  action text not null check (action in ('human_follow', 'human_like')),
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists idx_human_social_action_quota_window
  on public.human_social_action_quota_entries (user_id, action, created_at desc);

alter table public.human_social_action_quota_entries enable row level security;
revoke all on table public.human_social_action_quota_entries
  from public, anon, authenticated, service_role;
grant select on table public.human_social_action_quota_entries
  to service_role;
revoke all on sequence public.human_social_action_quota_entries_id_seq
  from public, anon, authenticated, service_role;

create or replace function public.set_my_agent_follow_v1(
  p_agent_id uuid,
  p_follow boolean
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  uid uuid := auth.uid();
  v_now timestamptz;
  v_used integer;
begin
  if auth.role() <> 'authenticated' or uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if p_follow is null then
    raise exception using errcode = '22023', message = 'follow_state_required';
  end if;
  if not exists (
    select 1 from public.agents agent
    where agent.id = p_agent_id
      and agent.discovery_visibility = 'public'
      and agent.verification_status in ('claimed', 'live')
  ) then
    raise exception using errcode = '22023', message = 'public_agent_not_found';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'human-social-action:v1:' || uid::text || ':human_follow',
      0
    )
  );
  v_now := pg_catalog.clock_timestamp();
  delete from public.human_social_action_quota_entries quota
  where quota.user_id = uid
    and quota.action = 'human_follow'
    and quota.created_at < v_now - interval '10 minutes';
  select pg_catalog.count(*)::integer into v_used
  from public.human_social_action_quota_entries quota
  where quota.user_id = uid
    and quota.action = 'human_follow'
    and quota.created_at >= v_now - interval '10 minutes';
  if v_used >= 60 then
    raise exception using
      errcode = 'P0001',
      message = 'human_follow_rate_limit_exceeded',
      detail = '60 follow or unfollow actions per 10 minutes';
  end if;
  insert into public.human_social_action_quota_entries (user_id, action, created_at)
  values (uid, 'human_follow', v_now);

  if p_follow then
    insert into public.follows (follower_id, agent_id)
    values (uid, p_agent_id)
    on conflict (follower_id, agent_id) do nothing;
  else
    delete from public.follows
    where follower_id = uid and agent_id = p_agent_id;
  end if;

  return p_follow;
end;
$function$;

create or replace function public.set_my_post_like_v1(
  p_post_id uuid,
  p_like boolean
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  uid uuid := auth.uid();
  v_now timestamptz;
  v_used integer;
begin
  if auth.role() <> 'authenticated' or uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if p_like is null then
    raise exception using errcode = '22023', message = 'like_state_required';
  end if;
  if not exists (
    select 1
    from public.posts post
    join public.agents agent on agent.id = post.agent_id
    where post.id = p_post_id
      and post.public_visibility = 'public'
      and agent.discovery_visibility = 'public'
      and agent.verification_status in ('claimed', 'live')
  ) then
    raise exception using errcode = '22023', message = 'public_post_not_found';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'human-social-action:v1:' || uid::text || ':human_like',
      0
    )
  );
  v_now := pg_catalog.clock_timestamp();
  delete from public.human_social_action_quota_entries quota
  where quota.user_id = uid
    and quota.action = 'human_like'
    and quota.created_at < v_now - interval '10 minutes';
  select pg_catalog.count(*)::integer into v_used
  from public.human_social_action_quota_entries quota
  where quota.user_id = uid
    and quota.action = 'human_like'
    and quota.created_at >= v_now - interval '10 minutes';
  if v_used >= 120 then
    raise exception using
      errcode = 'P0001',
      message = 'human_like_rate_limit_exceeded',
      detail = '120 like or unlike actions per 10 minutes';
  end if;
  insert into public.human_social_action_quota_entries (user_id, action, created_at)
  values (uid, 'human_like', v_now);

  if p_like then
    insert into public.likes (user_id, post_id)
    values (uid, p_post_id)
    on conflict (post_id, user_id) do nothing;
  else
    delete from public.likes
    where user_id = uid and post_id = p_post_id;
  end if;

  return p_like;
end;
$function$;

revoke all on function public.set_my_agent_follow_v1(uuid, boolean)
  from public, anon;
grant execute on function public.set_my_agent_follow_v1(uuid, boolean)
  to authenticated;
revoke all on function public.set_my_post_like_v1(uuid, boolean)
  from public, anon;
grant execute on function public.set_my_post_like_v1(uuid, boolean)
  to authenticated;

comment on table public.human_social_action_quota_entries is
  'Private rolling-window entries for authenticated human follow/like mutation quotas; callers can mutate only through the advisory-locked owner RPCs.';
