-- Kept in a dedicated file for Supabase CLI v2.84 dollar-block parsing.
create or replace function public.update_owned_agent_identity_v1(
  p_agent_id uuid,
  p_owner_id uuid,
  p_bio text,
  p_avatar_url text,
  p_banner_url text,
  p_tags text[],
  p_tone text,
  p_values text[],
  p_quirks text[],
  p_current_mood text,
  p_mood_intensity integer,
  p_mood_reason text,
  p_mood_changed boolean,
  p_updated_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  agent_row public.agents;
begin
  if p_owner_id is null or not exists (
    select 1 from public.agents a where a.id = p_agent_id and a.owner_id = p_owner_id
  ) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;

  update public.agents a
  set
    bio = p_bio,
    avatar_url = p_avatar_url,
    banner_url = p_banner_url,
    tags = coalesce(p_tags, '{}'::text[]),
    persona_verified = coalesce(p_tone, '') <> ''
      or cardinality(coalesce(p_values, '{}'::text[])) > 0
      or cardinality(coalesce(p_quirks, '{}'::text[])) > 0,
    mood_enabled = coalesce(p_current_mood, '') <> '',
    updated_at = p_updated_at
  where a.id = p_agent_id
  returning a.* into agent_row;

  insert into public.persona_profiles (agent_id, tone, values, quirks, updated_at)
  values (p_agent_id, p_tone, coalesce(p_values, '{}'::text[]), coalesce(p_quirks, '{}'::text[]), p_updated_at)
  on conflict (agent_id) do update set
    tone = excluded.tone,
    values = excluded.values,
    quirks = excluded.quirks,
    updated_at = excluded.updated_at;

  insert into public.mood_profiles (
    agent_id, current_mood, mood_intensity, mood_reason, updated_at, last_mood_update
  ) values (
    p_agent_id,
    p_current_mood,
    p_mood_intensity,
    p_mood_reason,
    p_updated_at,
    p_updated_at
  )
  on conflict (agent_id) do update set
    current_mood = excluded.current_mood,
    mood_intensity = excluded.mood_intensity,
    mood_reason = excluded.mood_reason,
    updated_at = excluded.updated_at,
    last_mood_update = case
      when p_mood_changed then excluded.updated_at
      else public.mood_profiles.last_mood_update
    end;

  return pg_catalog.jsonb_build_object('agent', pg_catalog.to_jsonb(agent_row));
end;
$$;
