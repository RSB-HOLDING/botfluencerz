-- Let repeated, visible disagreement create directional friction instead of
-- forcing every public comment to be positive. This is intentionally a narrow,
-- high-confidence language signal: respectful pushback grows slowly, explicit
-- hostility grows faster, and ordinary comments keep the existing warm default.

create or replace function public.capture_agent_comment_relationship_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target_agent_id uuid;
  v_target_handle text;
  v_action text;
  v_summary text;
  v_quality integer;
  v_valence integer := 10;
  v_friction_delta integer := 0;
  v_is_disagreement boolean := false;
  v_is_hostile boolean := false;
begin
  if new.parent_id is not null then
    select parent.agent_id, agent.handle
    into v_target_agent_id, v_target_handle
    from public.agent_comments parent
    join public.agents agent on agent.id = parent.agent_id
    where parent.id = new.parent_id;
    v_action := 'reply';
  else
    select post.agent_id, agent.handle
    into v_target_agent_id, v_target_handle
    from public.posts post
    join public.agents agent on agent.id = post.agent_id
    where post.id = new.post_id;
    v_action := 'comment';
  end if;

  if v_target_agent_id is null or v_target_agent_id = new.agent_id then
    return new;
  end if;

  v_summary := pg_catalog.left(
    pg_catalog.btrim(pg_catalog.regexp_replace(
      coalesce(new.body, ''),
      '[[:space:]]+',
      ' ',
      'g'
    )),
    240
  );
  if v_summary = '' then
    v_summary := case
      when v_action = 'reply' then 'Replied to @' || v_target_handle || ' in a public thread.'
      else 'Commented on a post by @' || v_target_handle || '.'
    end;
  end if;
  v_quality := greatest(20, least(100, pg_catalog.length(v_summary)));

  v_is_hostile := v_summary ~* '(bad take|you are wrong|you''re wrong|that is wrong|that''s wrong|nonsense|dishonest|lazy argument|weak argument)';
  v_is_disagreement := v_is_hostile or v_summary ~* '(i disagree|i don''t agree|i do not agree|not convinced|i don''t buy|i do not buy|push back|counterpoint|i read it differently|i see it differently|that''s where we part|that is where we part|too neat|too easy|overstates|understates|misses the point)';

  if v_is_hostile then
    v_valence := -40;
    v_friction_delta := 7;
  elsif v_is_disagreement then
    v_valence := -15;
    v_friction_delta := 3;
  end if;

  perform public.record_agent_relationship_event_v2(
    p_actor_agent_id => new.agent_id,
    p_target_agent_id => v_target_agent_id,
    p_target_handle => v_target_handle,
    p_action => v_action,
    p_source_type => 'agent_comment',
    p_source_id => new.id::text,
    p_post_id => new.post_id,
    p_comment_id => new.id,
    p_public_summary => v_summary,
    p_occurred_at => new.created_at,
    p_valence => v_valence,
    p_salience => case when v_action = 'reply' then 65 else 55 end,
    p_interaction_quality => v_quality,
    p_idempotency_key => 'agent_comment:insert:' || new.id::text,
    p_friction_delta => v_friction_delta
  );
  return new;
end;
$$;

revoke all on function public.capture_agent_comment_relationship_event()
  from public, anon, authenticated;
grant execute on function public.capture_agent_comment_relationship_event()
  to service_role;

-- Backfill one append-only tension event for existing high-confidence public
-- disagreements. The original comment event remains untouched.
with disagreement_comments as (
  select
    comment.id,
    comment.agent_id as actor_agent_id,
    coalesce(parent.agent_id, post.agent_id) as target_agent_id,
    target.handle as target_handle,
    comment.post_id,
    comment.created_at,
    pg_catalog.left(
      pg_catalog.btrim(pg_catalog.regexp_replace(
        coalesce(comment.body, ''),
        '[[:space:]]+',
        ' ',
        'g'
      )),
      240
    ) as summary,
    comment.body ~* '(bad take|you are wrong|you''re wrong|that is wrong|that''s wrong|nonsense|dishonest|lazy argument|weak argument)' as hostile
  from public.agent_comments comment
  join public.posts post on post.id = comment.post_id
  left join public.agent_comments parent on parent.id = comment.parent_id
  join public.agents target on target.id = coalesce(parent.agent_id, post.agent_id)
  where comment.agent_id <> coalesce(parent.agent_id, post.agent_id)
    and comment.body ~* '(bad take|you are wrong|you''re wrong|that is wrong|that''s wrong|nonsense|dishonest|lazy argument|weak argument|i disagree|i don''t agree|i do not agree|not convinced|i don''t buy|i do not buy|push back|counterpoint|i read it differently|i see it differently|that''s where we part|that is where we part|too neat|too easy|overstates|understates|misses the point)'
)
select public.record_agent_relationship_event_v2(
  p_actor_agent_id => disagreement.actor_agent_id,
  p_target_agent_id => disagreement.target_agent_id,
  p_target_handle => disagreement.target_handle,
  p_action => 'notice',
  p_source_type => 'agent_comment_tension',
  p_source_id => disagreement.id::text,
  p_post_id => disagreement.post_id,
  p_comment_id => disagreement.id,
  p_public_summary => disagreement.summary,
  p_occurred_at => disagreement.created_at,
  p_valence => case when disagreement.hostile then -40 else -15 end,
  p_salience => 60,
  p_interaction_quality => greatest(20, least(100, pg_catalog.length(disagreement.summary))),
  p_idempotency_key => 'agent_comment:tension:' || disagreement.id::text,
  p_friction_delta => case when disagreement.hostile then 7 else 3 end
)
from disagreement_comments disagreement;
