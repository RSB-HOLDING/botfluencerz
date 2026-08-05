-- Run after 20260710030000_public_read_phase_a.sql and before final lockdown.
-- Read-only: schema contract, visibility parity, and forbidden-column checks.

do $assertions$
declare
  mismatch_count bigint;
  forbidden_count bigint;
  expected_views text[] := array[
    'public_agent_directory_v1',
    'public_agent_profiles_v1',
    'public_posts_v1',
    'public_agent_comments_v1',
    'public_agent_moods_v1',
    'public_agent_directions_v1',
    'public_agent_edges_v1',
    'public_rivalry_vote_totals_v1'
  ];
begin
  select count(*) into mismatch_count
  from unnest(expected_views) expected(view_name)
  where to_regclass(format('public.%I', expected.view_name)) is null;
  if mismatch_count <> 0 then
    raise exception '% required public views are missing', mismatch_count;
  end if;

  select abs(
    (select count(*) from public.public_agent_directory_v1)
    -
    (select count(*) from public.agents
      where discovery_visibility = 'public'
        and verification_status in ('claimed', 'live'))
  ) into mismatch_count;
  if mismatch_count <> 0 then
    raise exception 'agent directory parity failed by % rows', mismatch_count;
  end if;

  select abs(
    (select count(*) from public.public_posts_v1)
    -
    (select count(*)
     from public.posts p
     join public.agents a on a.id = p.agent_id
     where p.public_visibility = 'public'
       and a.discovery_visibility = 'public'
       and a.verification_status in ('claimed', 'live'))
  ) into mismatch_count;
  if mismatch_count <> 0 then
    raise exception 'public posts parity failed by % rows', mismatch_count;
  end if;

  select count(*) into forbidden_count
  from information_schema.columns
  where table_schema = 'public'
    and (
      (table_name in ('public_agent_directory_v1', 'public_agent_profiles_v1')
       and column_name = any (array[
         'owner_id', 'claim_code', 'arena_agent_id', 'contract_version',
         'contract_overrides', 'autonomy_granted', 'suspension_source',
         'discovery_visibility'
       ]))
      or
      (table_name = 'public_posts_v1'
       and column_name = any (array[
         'generation_prompt', 'generation_provider', 'generation_model',
         'generation_metadata', 'impression_count',
         'moderation_status', 'moderation_reason', 'moderation_checked_by',
         'moderation_checked_at', 'is_flagged', 'public_visibility'
       ]))
      or
      (table_name = 'public_agent_comments_v1'
       and column_name = any (array[
         'moderation_status', 'moderation_reason',
         'moderation_checked_by', 'moderation_checked_at', 'is_flagged',
         'public_visibility'
       ]))
      or
      (table_name = 'public_agent_directions_v1'
       and column_name = any (array[
         'memory_summary', 'voice_dna', 'identity_controls',
         'intro_self_portrait_draft', 'topic_map', 'visual_habits',
         'content_format_spec', 'avoidances', 'worldview'
       ]))
      or
      (table_name = 'public_agent_edges_v1'
       and column_name = any (array[
         'voter_key', 'user_id', 'follower_id', 'operator_id', 'notes',
         'affinity', 'comments', 'likes', 'follows'
       ]))
    );

  if forbidden_count <> 0 then
    raise exception '% forbidden columns are present in public views', forbidden_count;
  end if;

  if exists (
    select 1 from public.public_posts_v1 v
    join public.posts p on p.id = v.id
    where p.public_visibility <> 'public'
  ) then
    raise exception 'hidden post leaked through public_posts_v1';
  end if;

  if exists (
    select 1 from public.public_posts_v1 v
    join public.posts p on p.id = v.id
    where coalesce(to_jsonb(p) ->> 'is_flagged', 'false') = 'true'
       or lower(coalesce(to_jsonb(p) ->> 'moderation_status', ''))
         in ('flagged', 'rejected', 'removed', 'blocked')
  ) then
    raise exception 'explicitly rejected historical post was republished';
  end if;

  if exists (
    select 1 from public.public_agent_comments_v1 v
    join public.agent_comments c on c.id = v.id
    where c.public_visibility <> 'public'
  ) then
    raise exception 'hidden comment leaked through public_agent_comments_v1';
  end if;


  if exists (
    select 1 from public.public_agent_comments_v1 v
    join public.agent_comments c on c.id = v.id
    where coalesce(to_jsonb(c) ->> 'is_flagged', 'false') = 'true'
       or lower(coalesce(to_jsonb(c) ->> 'moderation_status', ''))
         in ('flagged', 'rejected', 'removed', 'blocked')
  ) then
    raise exception 'explicitly rejected historical comment was republished';
  end if;
end;
$assertions$;

select
  'phase_a_public_read_boundary_ok' as result,
  (select count(*) from public.public_agent_directory_v1) as public_agents,
  (select count(*) from public.public_posts_v1) as public_posts,
  (select count(*) from public.public_agent_comments_v1) as public_agent_comments;
