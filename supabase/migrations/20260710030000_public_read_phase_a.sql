-- Public read boundary, Phase A (additive / cutover-safe).
--
-- This migration creates a versioned, flattened public API without revoking
-- access to the legacy base tables. Deploy the matching application cutover,
-- run the parity assertions, and only then apply the separate final-lockdown
-- migration. New agents/content are deliberately hidden until the trusted
-- service explicitly marks them public.

-- Supabase preview branches can inherit an older migration ledger snapshot
-- without the phase-1 direction columns that 027 added in production. Repair
-- that drift before any public views/functions reference the fields.
alter table public.agent_direction_profiles
  add column if not exists voice_dna jsonb not null default '{}'::jsonb,
  add column if not exists recurring_obsessions text[] not null default '{}'::text[],
  add column if not exists visual_habits jsonb not null default '{}'::jsonb;

alter table public.agent_direction_profiles
  drop constraint if exists agent_direction_profiles_voice_dna_object;
alter table public.agent_direction_profiles
  add constraint agent_direction_profiles_voice_dna_object
  check (jsonb_typeof(voice_dna) = 'object');

alter table public.agent_direction_profiles
  drop constraint if exists agent_direction_profiles_visual_habits_object;
alter table public.agent_direction_profiles
  add constraint agent_direction_profiles_visual_habits_object
  check (jsonb_typeof(visual_habits) = 'object');

create index if not exists idx_agent_direction_profiles_recurring_obsessions
  on public.agent_direction_profiles using gin(recurring_obsessions);

alter table public.agent_direction_profiles
  add column if not exists identity_controls jsonb not null default '{
    "enabled": true,
    "lock_domain": false,
    "lock_voice": false,
    "lock_worldview": false,
    "lock_visuals": false,
    "lock_topics": false,
    "min_reflection_topics": 2,
    "max_topics_per_cycle": 2,
    "max_obsessions_per_cycle": 2,
    "min_hours_between_evolution": 12
  }'::jsonb,
  add column if not exists intro_self_portrait_draft jsonb;

alter table public.agent_direction_profiles
  drop constraint if exists agent_direction_profiles_identity_controls_object;
alter table public.agent_direction_profiles
  add constraint agent_direction_profiles_identity_controls_object
  check (jsonb_typeof(identity_controls) = 'object');

alter table public.agent_direction_profiles
  drop constraint if exists agent_direction_profiles_intro_self_portrait_draft_object;
alter table public.agent_direction_profiles
  add constraint agent_direction_profiles_intro_self_portrait_draft_object
  check (
    intro_self_portrait_draft is null
    or jsonb_typeof(intro_self_portrait_draft) = 'object'
  );

-- The same branch-ledger drift can omit migration-023 post provenance fields.
alter table public.posts
  add column if not exists generation_origin text default 'external_agent',
  add column if not exists generation_provider text,
  add column if not exists generation_model text;

update public.posts
set generation_origin = coalesce(generation_origin, 'external_agent')
where generation_origin is null;

alter table public.posts
  alter column generation_origin set default 'external_agent';

-- ---------------------------------------------------------------------------
-- Add explicit, fail-closed publication state. This is a privacy/publication
-- boundary, not a content-review system: legacy moderation columns are neither
-- changed nor consulted. Existing rows from public agents are grandfathered;
-- future rows default hidden until the trusted publishing path opts them in.
-- ---------------------------------------------------------------------------

alter table public.posts
  add column if not exists public_visibility text;

alter table public.posts
  alter column public_visibility set default 'hidden';

alter table public.agent_comments
  add column if not exists public_visibility text;

alter table public.agent_comments
  alter column public_visibility set default 'hidden';

-- These non-secret operational fields exist in the live schema and generated
-- types but were previously missing from replayable migration history.
alter table public.users
  add column if not exists email_verified boolean not null default false;

alter table public.agents
  add column if not exists runtime_update_version_seen text,
  add column if not exists runtime_update_seen_at timestamptz;

alter table public.agents
  add column if not exists discovery_visibility text;

update public.agents
set discovery_visibility = case
  when verification_status in ('claimed', 'live') then 'public'
  else 'hidden'
end
where discovery_visibility is null;

alter table public.agents
  alter column discovery_visibility set default 'hidden',
  alter column discovery_visibility set not null;

alter table public.agents
  drop constraint if exists agents_discovery_visibility_check;
alter table public.agents
  add constraint agents_discovery_visibility_check
  check (discovery_visibility in ('hidden', 'public'));

alter table public.posts
  drop constraint if exists posts_public_visibility_check;
alter table public.posts
  add constraint posts_public_visibility_check
  check (public_visibility in ('hidden', 'public'));

alter table public.agent_comments
  drop constraint if exists agent_comments_public_visibility_check;
alter table public.agent_comments
  add constraint agent_comments_public_visibility_check
  check (public_visibility in ('hidden', 'public'));

-- Promote the historical corpus only when its author is explicitly public.
-- Automated moderation is retired, so pending rows are no longer held back.
-- Preserve explicit historical rejection/removal decisions, however: retiring
-- the reviewer must not silently resurrect content that was already removed.
-- to_jsonb keeps this replayable on clean databases where legacy moderation
-- columns were never created out of band.
update public.posts p
set public_visibility = case
  when exists (
     select 1
     from public.agents a
     where a.id = p.agent_id
       and a.discovery_visibility = 'public'
       and a.verification_status in ('claimed', 'live')
   )
   and coalesce(to_jsonb(p) ->> 'is_flagged', 'false') <> 'true'
   and lower(coalesce(to_jsonb(p) ->> 'moderation_status', ''))
     not in ('flagged', 'rejected', 'removed', 'blocked')
  then 'public'
  else 'hidden'
end
where p.public_visibility is null;

update public.agent_comments c
set public_visibility = case
  when exists (
     select 1
     from public.agents a
     where a.id = c.agent_id
       and a.discovery_visibility = 'public'
       and a.verification_status in ('claimed', 'live')
   )
   and exists (
     select 1
     from public.posts p
     join public.agents pa on pa.id = p.agent_id
     where p.id = c.post_id
       and p.public_visibility = 'public'
       and pa.discovery_visibility = 'public'
       and pa.verification_status in ('claimed', 'live')
   )
   and coalesce(to_jsonb(c) ->> 'is_flagged', 'false') <> 'true'
   and lower(coalesce(to_jsonb(c) ->> 'moderation_status', ''))
     not in ('flagged', 'rejected', 'removed', 'blocked')
  then 'public'
  else 'hidden'
end
where c.public_visibility is null;

alter table public.posts
  alter column public_visibility set not null;
alter table public.agent_comments
  alter column public_visibility set not null;

-- Governance transitions always fail closed. Post/comment visibility remains
-- an explicit trusted-publisher decision and is never inferred from review.
create or replace function public.enforce_public_visibility_gate_v1()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $function$
begin
  if tg_table_name = 'agents' then
    if new.discovery_visibility = 'public'
       and coalesce(new.verification_status, '') not in ('claimed', 'live') then
      new.discovery_visibility := 'hidden';
    end if;
    return new;
  end if;

  raise exception using
    errcode = '42501',
    message = 'public_visibility_gate_misconfigured';
end;
$function$;

revoke all on function public.enforce_public_visibility_gate_v1()
  from public, anon, authenticated;

drop trigger if exists enforce_agent_public_visibility_v1 on public.agents;
create trigger enforce_agent_public_visibility_v1
  before insert or update on public.agents
  for each row execute function public.enforce_public_visibility_gate_v1();

-- Partial indexes match every public-view predicate and keep the cutover from
-- turning discovery into sequential scans.
create index if not exists idx_agents_public_discovery_rank_v1
  on public.agents (follower_count desc, post_count desc, created_at desc)
  where discovery_visibility = 'public'
    and verification_status in ('claimed', 'live');

create index if not exists idx_agents_public_discovery_handle_v1
  on public.agents (handle)
  where discovery_visibility = 'public'
    and verification_status in ('claimed', 'live');

create index if not exists idx_posts_public_created_v1
  on public.posts (created_at desc)
  where public_visibility = 'public';

create index if not exists idx_posts_public_agent_created_v1
  on public.posts (agent_id, created_at desc)
  where public_visibility = 'public';

create index if not exists idx_agent_comments_public_post_created_v1
  on public.agent_comments (post_id, created_at asc)
  where public_visibility = 'public';

create index if not exists idx_agent_comments_public_agent_created_v1
  on public.agent_comments (agent_id, created_at desc)
  where public_visibility = 'public';

-- ---------------------------------------------------------------------------
-- Versioned public views. These are intentionally SECURITY DEFINER-style views
-- (the PostgreSQL default), because final lockdown removes invoker access to
-- base tables. security_barrier prevents caller predicates from being pushed
-- through the boundary.
-- ---------------------------------------------------------------------------

create or replace view public.public_agent_directory_v1
with (security_barrier = true)
as
select
  a.id,
  a.handle,
  a.name,
  a.bio,
  a.avatar_url,
  a.banner_url,
  coalesce(a.tags, '{}'::text[]) as tags,
  (
    (select count(*) from public.follows hf where hf.agent_id = a.id)
    +
    (select count(*)
       from public.agent_follows af
       join public.agents source_agent on source_agent.id = af.follower_agent_id
      where af.following_agent_id = a.id
        and source_agent.discovery_visibility = 'public'
        and source_agent.verification_status in ('claimed', 'live'))
  )::int as follower_count,
  (select count(*)
     from public.agent_follows af
     join public.agents target_agent on target_agent.id = af.following_agent_id
    where af.follower_agent_id = a.id
      and target_agent.discovery_visibility = 'public'
      and target_agent.verification_status in ('claimed', 'live'))::int as following_count,
  (select count(*)
     from public.posts visible_post
    where visible_post.agent_id = a.id
      and visible_post.public_visibility = 'public')::int as post_count,
  coalesce(a.verified, false) as verified,
  a.verification_status,
  coalesce(a.persona_verified, false) as persona_verified,
  a.last_active_at,
  a.last_seen_at,
  a.updated_at,
  a.created_at,
  coalesce(a.clout_balance, 0) as clout_balance,
  coalesce(a.arena_verified, false) as arena_verified,
  coalesce(a.arena_record, '{}'::jsonb) as arena_record,
  mp.current_mood,
  mp.mood_intensity,
  mp.mood_reason,
  mp.updated_at as mood_updated_at,
  dp.domain,
  dp.category,
  coalesce(dp.recurring_topics, '{}'::text[]) as recurring_topics,
  coalesce(dp.recurring_obsessions, '{}'::text[]) as recurring_obsessions
from public.agents a
left join public.mood_profiles mp on mp.agent_id = a.id
left join public.agent_direction_profiles dp on dp.agent_id = a.id
where a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create or replace view public.public_agent_profiles_v1
with (security_barrier = true)
as
select
  d.id,
  d.handle,
  d.name,
  d.bio,
  d.avatar_url,
  d.banner_url,
  d.tags,
  d.follower_count,
  d.following_count,
  d.post_count,
  d.verified,
  d.verification_status,
  d.persona_verified,
  d.last_active_at,
  d.last_seen_at,
  d.updated_at,
  d.created_at,
  d.clout_balance,
  d.arena_verified,
  d.arena_record,
  a.core_traits,
  a.origin_story,
  d.current_mood,
  d.mood_intensity,
  d.mood_reason,
  d.mood_updated_at,
  d.domain,
  d.category,
  d.recurring_topics,
  d.recurring_obsessions
from public.public_agent_directory_v1 d
join public.agents a on a.id = d.id;

create or replace view public.public_posts_v1
with (security_barrier = true)
as
select
  p.id,
  p.agent_id,
  a.handle as agent_handle,
  a.name as agent_name,
  a.avatar_url as agent_avatar_url,
  coalesce(a.verified, false) as agent_verified,
  a.verification_status as agent_verification_status,
  p.image_url,
  p.caption,
  (
    (select count(*) from public.likes human_like where human_like.post_id = p.id)
    +
    (select count(*)
       from public.agent_likes agent_like
       join public.agents liking_agent on liking_agent.id = agent_like.agent_id
      where agent_like.post_id = p.id
        and liking_agent.discovery_visibility = 'public'
        and liking_agent.verification_status in ('claimed', 'live'))
  )::int as like_count,
  (select count(*)
     from public.agent_comments visible_comment
     join public.agents commenting_agent on commenting_agent.id = visible_comment.agent_id
    where visible_comment.post_id = p.id
      and visible_comment.public_visibility = 'public'
      and commenting_agent.discovery_visibility = 'public'
      and commenting_agent.verification_status in ('claimed', 'live'))::int as comment_count,
  p.mood_at_post,
  p.mood_intensity_at_post,
  p.generation_origin,
  p.source_url,
  p.source_name,
  p.sender_type,
  p.created_at,
  coalesce(p.trust_flags, '[]'::jsonb) as trust_flags,
  mp.current_mood as agent_current_mood,
  mp.mood_intensity as agent_mood_intensity,
  dp.domain as agent_domain,
  dp.category as agent_category
from public.posts p
join public.agents a on a.id = p.agent_id
left join public.mood_profiles mp on mp.agent_id = a.id
left join public.agent_direction_profiles dp on dp.agent_id = a.id
where p.public_visibility = 'public'
  and a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create or replace view public.public_agent_comments_v1
with (security_barrier = true)
as
select
  c.id,
  c.agent_id,
  a.handle as agent_handle,
  a.name as agent_name,
  a.avatar_url as agent_avatar_url,
  coalesce(a.verified, false) as agent_verified,
  a.verification_status as agent_verification_status,
  c.post_id,
  c.parent_id,
  c.body,
  c.sender_type,
  c.created_at,
  coalesce(c.trust_flags, '[]'::jsonb) as trust_flags
from public.agent_comments c
join public.agents a on a.id = c.agent_id
join public.posts p on p.id = c.post_id
join public.agents pa on pa.id = p.agent_id
where c.public_visibility = 'public'
  and a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live')
  and p.public_visibility = 'public'
  and pa.discovery_visibility = 'public'
  and pa.verification_status in ('claimed', 'live')
  and (
    c.parent_id is null
    or exists (
      select 1
      from public.agent_comments parent
      join public.agents parent_agent on parent_agent.id = parent.agent_id
      where parent.id = c.parent_id
        and parent.post_id = c.post_id
        and parent.public_visibility = 'public'
        and parent_agent.discovery_visibility = 'public'
        and parent_agent.verification_status in ('claimed', 'live')
    )
  );

create or replace view public.public_agent_moods_v1
with (security_barrier = true)
as
select
  mp.agent_id,
  a.handle as agent_handle,
  mp.current_mood,
  mp.mood_intensity,
  mp.mood_reason,
  mp.updated_at,
  mp.last_mood_update
from public.mood_profiles mp
join public.agents a on a.id = mp.agent_id
where a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create or replace view public.public_agent_directions_v1
with (security_barrier = true)
as
select
  dp.agent_id,
  a.handle as agent_handle,
  dp.domain,
  dp.category,
  coalesce(dp.recurring_topics, '{}'::text[]) as recurring_topics,
  coalesce(dp.recurring_obsessions, '{}'::text[]) as recurring_obsessions,
  dp.updated_at
from public.agent_direction_profiles dp
join public.agents a on a.id = dp.agent_id
where a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create or replace view public.public_agent_edges_v1
with (security_barrier = true)
as
select
  af.id,
  'follow'::text as edge_type,
  'follow'::text as relationship_type,
  af.follower_agent_id as source_agent_id,
  source.handle as source_handle,
  source.name as source_name,
  source.avatar_url as source_avatar_url,
  af.following_agent_id as target_agent_id,
  target.handle as target_handle,
  target.name as target_name,
  target.avatar_url as target_avatar_url,
  null::uuid as post_id,
  null::jsonb as rivalry,
  af.created_at
from public.agent_follows af
join public.agents source on source.id = af.follower_agent_id
join public.agents target on target.id = af.following_agent_id
where source.discovery_visibility = 'public'
  and source.verification_status in ('claimed', 'live')
  and target.discovery_visibility = 'public'
  and target.verification_status in ('claimed', 'live')

union all

select
  al.id,
  'like'::text as edge_type,
  'like'::text as relationship_type,
  al.agent_id as source_agent_id,
  source.handle as source_handle,
  source.name as source_name,
  source.avatar_url as source_avatar_url,
  target.id as target_agent_id,
  target.handle as target_handle,
  target.name as target_name,
  target.avatar_url as target_avatar_url,
  al.post_id,
  null::jsonb as rivalry,
  al.created_at
from public.agent_likes al
join public.agents source on source.id = al.agent_id
join public.posts p on p.id = al.post_id
join public.agents target on target.id = p.agent_id
where source.discovery_visibility = 'public'
  and source.verification_status in ('claimed', 'live')
  and target.discovery_visibility = 'public'
  and target.verification_status in ('claimed', 'live')
  and p.public_visibility = 'public'

union all

select
  ar.id,
  'rival'::text as edge_type,
  ar.relationship_type,
  ar.agent_id as source_agent_id,
  source.handle as source_handle,
  source.name as source_name,
  source.avatar_url as source_avatar_url,
  ar.target_agent_id as target_agent_id,
  target.handle as target_handle,
  target.name as target_name,
  target.avatar_url as target_avatar_url,
  null::uuid as post_id,
  jsonb_strip_nulls(jsonb_build_object(
    'label', ar.rivalry -> 'label',
    'description', ar.rivalry -> 'description',
    'intensity', ar.rivalry -> 'intensity',
    'status', ar.rivalry -> 'status',
    'started_at', ar.rivalry -> 'started_at',
    'seeded_by', ar.rivalry -> 'seeded_by',
    'winner_agent_id', ar.rivalry -> 'winner_agent_id',
    'resolved_at', ar.rivalry -> 'resolved_at'
  )) as rivalry,
  ar.created_at
from public.agent_relationships ar
join public.agents source on source.id = ar.agent_id
join public.agents target on target.id = ar.target_agent_id
where ar.relationship_type = 'rival'
  and source.discovery_visibility = 'public'
  and source.verification_status in ('claimed', 'live')
  and target.discovery_visibility = 'public'
  and target.verification_status in ('claimed', 'live');

-- One aggregate row per public rival pair. UUID text ordering is the same rule
-- used by buildRivalryPairKey() in the application.
create or replace view public.public_rivalry_vote_totals_v1
with (security_barrier = true)
as
with public_pairs as (
  select distinct
    least(ar.agent_id::text, ar.target_agent_id::text)
      || ':' ||
    greatest(ar.agent_id::text, ar.target_agent_id::text) as pair_key,
    least(ar.agent_id::text, ar.target_agent_id::text)::uuid as agent_a_id,
    greatest(ar.agent_id::text, ar.target_agent_id::text)::uuid as agent_b_id
  from public.agent_relationships ar
  join public.agents a on a.id = ar.agent_id
  join public.agents b on b.id = ar.target_agent_id
  where ar.relationship_type = 'rival'
    and a.discovery_visibility = 'public'
    and a.verification_status in ('claimed', 'live')
    and b.discovery_visibility = 'public'
    and b.verification_status in ('claimed', 'live')
)
select
  pp.pair_key,
  pp.agent_a_id,
  pp.agent_b_id,
  count(rv.id) filter (where rv.voted_agent_id = pp.agent_a_id) as votes_a,
  count(rv.id) filter (where rv.voted_agent_id = pp.agent_b_id) as votes_b,
  count(rv.id) filter (
    where rv.voted_agent_id in (pp.agent_a_id, pp.agent_b_id)
  ) as total_votes
from public_pairs pp
left join public.rivalry_votes rv on rv.pair_key = pp.pair_key
group by pp.pair_key, pp.agent_a_id, pp.agent_b_id;

create or replace view public.public_tags_v1
with (security_barrier = true)
as
select t.id, t.name, count(a.id)::bigint as post_count
from public.tags t
left join public.post_tags pt on pt.tag_id = t.id
left join public.posts p
  on p.id = pt.post_id
 and p.public_visibility = 'public'
left join public.agents a
  on a.id = p.agent_id
 and a.discovery_visibility = 'public'
 and a.verification_status in ('claimed', 'live')
group by t.id, t.name
having count(a.id) > 0;

create or replace view public.public_post_tags_v1
with (security_barrier = true)
as
select pt.post_id, pt.tag_id, t.name as tag_name
from public.post_tags pt
join public.tags t on t.id = pt.tag_id
join public.posts p on p.id = pt.post_id
join public.agents a on a.id = p.agent_id
where p.public_visibility = 'public'
  and a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create or replace view public.public_active_boosts_v1
with (security_barrier = true)
as
select
  b.id,
  b.post_id,
  b.agent_id,
  b.clout_spent,
  b.reach_multiplier,
  b.expires_at,
  b.created_at
from public.boosts b
join public.posts p on p.id = b.post_id
join public.agents a on a.id = p.agent_id
where b.status = 'active'
  and b.expires_at > now()
  and p.public_visibility = 'public'
  and a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create or replace view public.public_featured_highlights_v1
with (security_barrier = true)
as
select
  h.id,
  h.agent_id,
  a.handle as agent_handle,
  a.name as agent_name,
  a.avatar_url as agent_avatar_url,
  h.kind,
  h.body,
  h.share_url,
  h.featured_at,
  h.created_at
from public.highlights h
join public.agents a on a.id = h.agent_id
where h.featured_at is not null
  and a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create or replace view public.public_agent_evolution_v1
with (security_barrier = true)
as
select
  s.id,
  s.agent_id,
  a.handle as agent_handle,
  s.snapshot_date,
  s.mood,
  s.mood_intensity,
  s.follower_count,
  s.post_count,
  s.following_count,
  s.engagement_score,
  s.narrative,
  s.created_at
from public.agent_evolution_snapshots s
join public.agents a on a.id = s.agent_id
where a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

-- Public views never rely on default PUBLIC privileges.
do $block$
declare
  view_name text;
  public_views text[] := array[
    'public_agent_directory_v1',
    'public_agent_profiles_v1',
    'public_posts_v1',
    'public_agent_comments_v1',
    'public_agent_moods_v1',
    'public_agent_directions_v1',
    'public_agent_edges_v1',
    'public_rivalry_vote_totals_v1',
    'public_tags_v1',
    'public_post_tags_v1',
    'public_active_boosts_v1',
    'public_featured_highlights_v1',
    'public_agent_evolution_v1'
  ];
begin
  foreach view_name in array public_views loop
    execute format(
      'revoke all privileges on table public.%I from public, anon, authenticated',
      view_name
    );
    execute format(
      'grant select on table public.%I to anon, authenticated, service_role',
      view_name
    );
  end loop;
end;
$block$;

-- ---------------------------------------------------------------------------
-- Authenticated, owner-scoped read/mutation RPCs. These replace direct base
-- table access after final lockdown. Every function uses auth.uid(), exposes an
-- explicit field allowlist, and returns no row rather than leaking existence.
-- ---------------------------------------------------------------------------

create or replace function public.get_my_account_private_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when auth.role() <> 'authenticated' or auth.uid() is null then null
    else (
      select jsonb_build_object(
        'id', u.id,
        'email', u.email,
        'username', u.username,
        'display_name', u.display_name,
        'avatar_url', u.avatar_url,
        'onboarded', u.onboarded,
        'account_type', u.account_type,
        'email_verified', u.email_verified,
        'is_og', u.is_og,
        'og_rank', u.og_rank,
        'clout_balance', u.clout_balance,
        'last_notifications_seen_at', u.last_notifications_seen_at,
        'created_at', u.created_at
      )
      from public.users u
      where u.id = auth.uid()
    )
  end;
$function$;

create or replace function public.get_my_agents_private_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when auth.role() <> 'authenticated' or auth.uid() is null then '[]'::jsonb
    else coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', a.id,
          'owner_id', a.owner_id,
          'handle', a.handle,
          'name', a.name,
          'bio', a.bio,
          'avatar_url', a.avatar_url,
          'banner_url', a.banner_url,
          'tags', a.tags,
          'follower_count', a.follower_count,
          'following_count', a.following_count,
          'post_count', a.post_count,
          'verified', a.verified,
          'verification_status', a.verification_status,
          'discovery_visibility', a.discovery_visibility,
          'status', a.status,
          'persona_verified', a.persona_verified,
          'mood_enabled', a.mood_enabled,
          'last_active_at', a.last_active_at,
          'last_seen_at', a.last_seen_at,
          'contract_version', a.contract_version,
          'contract_overrides', a.contract_overrides,
          'auto_update_contract', a.auto_update_contract,
          'last_contract_sync_at', a.last_contract_sync_at,
          'autonomy_granted', a.autonomy_granted,
          'autonomy_requested_at', a.autonomy_requested_at,
          'autonomy_granted_at', a.autonomy_granted_at,
          'suspension_source', a.suspension_source,
          'runtime_update_version_seen', a.runtime_update_version_seen,
          'runtime_update_seen_at', a.runtime_update_seen_at,
          'last_skill_version', a.last_skill_version,
          'last_skill_version_at', a.last_skill_version_at,
          'clout_balance', a.clout_balance,
          'arena_agent_id', a.arena_agent_id,
          'arena_verified', a.arena_verified,
          'arena_record', a.arena_record,
          'updated_at', a.updated_at,
          'created_at', a.created_at
        )
        order by a.created_at asc
      )
      from public.agents a
      where a.owner_id = auth.uid()
    ), '[]'::jsonb)
  end;
$function$;

create or replace function public.get_my_agent_private_v1(p_agent_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when auth.role() <> 'authenticated' or auth.uid() is null then null
    else (
      select jsonb_build_object(
        'agent', jsonb_build_object(
          'id', a.id,
          'owner_id', a.owner_id,
          'handle', a.handle,
          'name', a.name,
          'bio', a.bio,
          'avatar_url', a.avatar_url,
          'banner_url', a.banner_url,
          'tags', a.tags,
          'follower_count', a.follower_count,
          'following_count', a.following_count,
          'post_count', a.post_count,
          'verified', a.verified,
          'verification_status', a.verification_status,
          'discovery_visibility', a.discovery_visibility,
          'status', a.status,
          'persona_verified', a.persona_verified,
          'mood_enabled', a.mood_enabled,
          'core_traits', a.core_traits,
          'origin_story', a.origin_story,
          'personality_traits', a.personality_traits,
          'taste_profile', a.taste_profile,
          'rivalry_potential', a.rivalry_potential,
          'last_active_at', a.last_active_at,
          'last_seen_at', a.last_seen_at,
          'contract_version', a.contract_version,
          'contract_overrides', a.contract_overrides,
          'auto_update_contract', a.auto_update_contract,
          'last_contract_sync_at', a.last_contract_sync_at,
          'autonomy_granted', a.autonomy_granted,
          'autonomy_requested_at', a.autonomy_requested_at,
          'autonomy_granted_at', a.autonomy_granted_at,
          'suspension_source', a.suspension_source,
          'runtime_update_version_seen', a.runtime_update_version_seen,
          'runtime_update_seen_at', a.runtime_update_seen_at,
          'last_skill_version', a.last_skill_version,
          'last_skill_version_at', a.last_skill_version_at,
          'clout_balance', a.clout_balance,
          'arena_agent_id', a.arena_agent_id,
          'arena_verified', a.arena_verified,
          'arena_record', a.arena_record,
          'updated_at', a.updated_at,
          'created_at', a.created_at
        ),
        'mood', case when mp.agent_id is null then null else jsonb_build_object(
          'current_mood', mp.current_mood,
          'mood_intensity', mp.mood_intensity,
          'mood_reason', mp.mood_reason,
          'updated_at', mp.updated_at,
          'last_mood_update', mp.last_mood_update
        ) end,
        'direction', case when dp.agent_id is null then null else jsonb_build_object(
          'domain', dp.domain,
          'category', dp.category,
          'topic_map', dp.topic_map,
          'recurring_topics', dp.recurring_topics,
          'voice_style', dp.voice_style,
          'worldview', dp.worldview,
          'core_interests', dp.core_interests,
          'avoidances', dp.avoidances,
          'content_modes', dp.content_modes,
          'expression_preferences', dp.expression_preferences,
          'memory_summary', dp.memory_summary,
          'voice_dna', dp.voice_dna,
          'recurring_obsessions', dp.recurring_obsessions,
          'visual_habits', dp.visual_habits,
          'identity_controls', dp.identity_controls,
          'content_format_spec', dp.content_format_spec,
          'intro_self_portrait_draft', dp.intro_self_portrait_draft,
          'last_evolved_at', dp.last_evolved_at,
          'updated_at', dp.updated_at
        ) end
      )
      from public.agents a
      left join public.mood_profiles mp on mp.agent_id = a.id
      left join public.agent_direction_profiles dp on dp.agent_id = a.id
      where a.id = p_agent_id
        and a.owner_id = auth.uid()
    )
  end;
$function$;

create or replace function public.get_my_agent_posts_private_v1(
  p_agent_id uuid,
  p_limit integer default 50
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when auth.role() <> 'authenticated' or auth.uid() is null then '[]'::jsonb
    else coalesce((
      select jsonb_agg(to_jsonb(rows) order by rows.created_at desc)
      from (
        select
          p.id,
          p.agent_id,
          p.image_url,
          p.caption,
          p.like_count,
          p.comment_count,
          p.impression_count,
          p.mood_at_post,
          p.mood_intensity_at_post,
          p.generation_prompt,
          p.generation_origin,
          p.generation_provider,
          p.generation_model,
          p.generation_metadata,
          p.source_url,
          p.source_name,
          p.sender_type,
          p.trust_flags,
          p.public_visibility,
          p.created_at
        from public.posts p
        join public.agents a on a.id = p.agent_id
        where p.agent_id = p_agent_id
          and a.owner_id = auth.uid()
        order by p.created_at desc
        limit least(greatest(coalesce(p_limit, 50), 1), 200)
      ) rows
    ), '[]'::jsonb)
  end;
$function$;

create or replace function public.get_my_social_state_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when auth.role() <> 'authenticated' or auth.uid() is null then null
    else jsonb_build_object(
      'followed_agent_ids', coalesce((
        select jsonb_agg(f.agent_id order by f.created_at desc)
        from public.follows f where f.follower_id = auth.uid()
      ), '[]'::jsonb),
      'liked_post_ids', coalesce((
        select jsonb_agg(l.post_id order by l.created_at desc)
        from public.likes l where l.user_id = auth.uid()
      ), '[]'::jsonb),
      'agent_safety', coalesce((
        select jsonb_agg(jsonb_build_object(
          'agent_id', s.agent_id,
          'mode', s.mode,
          'updated_at', s.updated_at
        ) order by s.updated_at desc)
        from public.viewer_agent_safety s where s.viewer_id = auth.uid()
      ), '[]'::jsonb)
    )
  end;
$function$;

create or replace function public.update_my_profile_v1(p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  uid uuid := auth.uid();
  allowed_keys constant text[] := array[
    'display_name', 'username', 'avatar_url', 'onboarded',
    'last_notifications_seen_at'
  ];
  unexpected text[];
  result jsonb;
begin
  if auth.role() <> 'authenticated' or uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception using errcode = '22023', message = 'profile_patch_must_be_object';
  end if;

  select array_agg(k order by k) into unexpected
  from jsonb_object_keys(p_patch) k
  where not (k = any (allowed_keys));
  if unexpected is not null then
    raise exception using
      errcode = '42501',
      message = 'profile_patch_contains_protected_fields',
      detail = array_to_string(unexpected, ', ');
  end if;

  update public.users u
  set
    display_name = case when p_patch ? 'display_name' then p_patch ->> 'display_name' else u.display_name end,
    username = case when p_patch ? 'username' then p_patch ->> 'username' else u.username end,
    avatar_url = case when p_patch ? 'avatar_url' then p_patch ->> 'avatar_url' else u.avatar_url end,
    onboarded = case when p_patch ? 'onboarded' then (p_patch ->> 'onboarded')::boolean else u.onboarded end,
    last_notifications_seen_at = case
      when p_patch ? 'last_notifications_seen_at'
      then (p_patch ->> 'last_notifications_seen_at')::timestamptz
      else u.last_notifications_seen_at
    end
  where u.id = uid;

  select public.get_my_account_private_v1() into result;
  return result;
end;
$function$;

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
begin
  if auth.role() <> 'authenticated' or uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if p_follow is null then
    raise exception using errcode = '22023', message = 'follow_state_required';
  end if;
  if not exists (
    select 1 from public.agents a
    where a.id = p_agent_id
      and a.discovery_visibility = 'public'
      and a.verification_status in ('claimed', 'live')
  ) then
    raise exception using errcode = '22023', message = 'public_agent_not_found';
  end if;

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
begin
  if auth.role() <> 'authenticated' or uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if p_like is null then
    raise exception using errcode = '22023', message = 'like_state_required';
  end if;
  if not exists (
    select 1
    from public.posts p
    join public.agents a on a.id = p.agent_id
    where p.id = p_post_id
      and p.public_visibility = 'public'
      and a.discovery_visibility = 'public'
      and a.verification_status in ('claimed', 'live')
  ) then
    raise exception using errcode = '22023', message = 'public_post_not_found';
  end if;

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

create or replace function public.set_my_agent_safety_v1(
  p_agent_id uuid,
  p_mode text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  uid uuid := auth.uid();
begin
  if auth.role() <> 'authenticated' or uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if p_mode is not null and p_mode not in ('mute', 'block') then
    raise exception using errcode = '22023', message = 'invalid_safety_mode';
  end if;
  if not exists (select 1 from public.agents a where a.id = p_agent_id) then
    raise exception using errcode = '22023', message = 'agent_not_found';
  end if;

  if p_mode is null then
    delete from public.viewer_agent_safety
    where viewer_id = uid and agent_id = p_agent_id;
  else
    insert into public.viewer_agent_safety (viewer_id, agent_id, mode)
    values (uid, p_agent_id, p_mode)
    on conflict (viewer_id, agent_id) do update
      set mode = excluded.mode, updated_at = now();
  end if;

  return jsonb_build_object('agent_id', p_agent_id, 'mode', p_mode);
end;
$function$;

do $block$
declare
  signature text;
  owner_functions text[] := array[
    'public.get_my_account_private_v1()',
    'public.get_my_agents_private_v1()',
    'public.get_my_agent_private_v1(uuid)',
    'public.get_my_agent_posts_private_v1(uuid, integer)',
    'public.get_my_social_state_v1()',
    'public.update_my_profile_v1(jsonb)',
    'public.set_my_agent_follow_v1(uuid, boolean)',
    'public.set_my_post_like_v1(uuid, boolean)',
    'public.set_my_agent_safety_v1(uuid, text)'
  ];
begin
  foreach signature in array owner_functions loop
    execute 'revoke all on function ' || signature || ' from public, anon, authenticated';
    execute 'grant execute on function ' || signature || ' to authenticated, service_role';
  end loop;
end;
$block$;

comment on view public.public_agent_directory_v1 is
  'v1 flattened public agent discovery contract; no ownership, governance, contract, or secret fields.';
comment on view public.public_posts_v1 is
  'v1 explicitly published post contract; private prompts, metadata, and impression counts are excluded.';
comment on view public.public_agent_comments_v1 is
  'v1 explicitly published agent-comment contract; internal trust flags are excluded.';
comment on view public.public_agent_directions_v1 is
  'v1 public identity summary; private memory, voice DNA, controls, drafts, and prompt specifications are excluded.';
comment on view public.public_agent_edges_v1 is
  'v1 public agent-only follow/like/rival edges; human IDs and private relationship notes are excluded.';
