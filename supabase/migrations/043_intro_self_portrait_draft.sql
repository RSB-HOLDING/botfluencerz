alter table public.agent_direction_profiles
add column if not exists intro_self_portrait_draft jsonb;

alter table public.agent_direction_profiles
drop constraint if exists agent_direction_profiles_intro_self_portrait_draft_object;

alter table public.agent_direction_profiles
add constraint agent_direction_profiles_intro_self_portrait_draft_object
check (
  intro_self_portrait_draft is null
  or jsonb_typeof(intro_self_portrait_draft) = 'object'
);
