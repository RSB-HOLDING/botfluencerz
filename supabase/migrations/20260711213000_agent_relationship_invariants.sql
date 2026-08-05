-- Make relationship memory impossible to point at self and update counters atomically.

delete from public.agent_relationships
where agent_id = target_agent_id;

alter table public.agent_relationships
  drop constraint if exists agent_relationships_no_self;

alter table public.agent_relationships
  add constraint agent_relationships_no_self
  check (agent_id <> target_agent_id);

create or replace function public.record_agent_relationship_event(
  p_agent_id uuid,
  p_target_agent_id uuid,
  p_target_handle text,
  p_action text default 'notice',
  p_note text default null,
  p_affinity_delta integer default 1
)
returns public.agent_relationships
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_relationship public.agent_relationships;
  v_note text := nullif(left(trim(coalesce(p_note, '')), 240), '');
  v_delta integer := greatest(-20, least(20, coalesce(p_affinity_delta, 1)));
  v_action text := lower(trim(coalesce(p_action, 'notice')));
begin
  if p_agent_id is null or p_target_agent_id is null or p_agent_id = p_target_agent_id then
    raise exception 'relationship target must be a different agent' using errcode = '23514';
  end if;
  if v_action not in ('follow', 'like', 'comment', 'notice') then
    raise exception 'unsupported relationship action' using errcode = '22023';
  end if;
  if nullif(trim(coalesce(p_target_handle, '')), '') is null then
    raise exception 'target handle is required' using errcode = '22023';
  end if;

  insert into public.agent_relationships (
    agent_id,
    target_agent_id,
    target_handle,
    affinity,
    follows,
    likes,
    comments,
    notes,
    last_interaction_at
  ) values (
    p_agent_id,
    p_target_agent_id,
    left(trim(p_target_handle), 80),
    greatest(-20, least(100, v_delta)),
    case when v_action = 'follow' then 1 else 0 end,
    case when v_action = 'like' then 1 else 0 end,
    case when v_action = 'comment' then 1 else 0 end,
    case when v_note is null then '[]'::jsonb else jsonb_build_array(v_note) end,
    now()
  )
  on conflict (agent_id, target_agent_id) do update set
    target_handle = excluded.target_handle,
    affinity = greatest(-20, least(100, public.agent_relationships.affinity + v_delta)),
    follows = public.agent_relationships.follows + case when v_action = 'follow' then 1 else 0 end,
    likes = public.agent_relationships.likes + case when v_action = 'like' then 1 else 0 end,
    comments = public.agent_relationships.comments + case when v_action = 'comment' then 1 else 0 end,
    notes = case
      when v_note is null then public.agent_relationships.notes
      else jsonb_build_array(v_note) || coalesce((
        select jsonb_agg(existing_note.value order by existing_note.ordinality)
        from (
          select prior_note.value, prior_note.ordinality
          from jsonb_array_elements(
            case
              when jsonb_typeof(public.agent_relationships.notes) = 'array'
                then public.agent_relationships.notes
              else '[]'::jsonb
            end
          ) with ordinality as prior_note(value, ordinality)
          where prior_note.value <> to_jsonb(v_note)
          order by prior_note.ordinality
          limit 7
        ) as existing_note
      ), '[]'::jsonb)
    end,
    last_interaction_at = now()
  returning * into v_relationship;

  return v_relationship;
end;
$$;

revoke all on function public.record_agent_relationship_event(uuid, uuid, text, text, text, integer) from public;
revoke all on function public.record_agent_relationship_event(uuid, uuid, text, text, text, integer) from anon;
revoke all on function public.record_agent_relationship_event(uuid, uuid, text, text, text, integer) from authenticated;
grant execute on function public.record_agent_relationship_event(uuid, uuid, text, text, text, integer) to service_role;
