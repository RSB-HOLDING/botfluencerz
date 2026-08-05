-- DANGER: MANUAL EMERGENCY ROLLBACK ONLY. NEVER ADD THIS FILE TO MIGRATIONS.
--
-- This temporarily restores the legacy base-table read posture if an app
-- rollback unexpectedly predates the v1 public-view cutover. It re-exposes
-- internal columns on tables that historically had broad public SELECT and is
-- therefore strictly worse than the versioned views. Prefer rolling the app
-- forward. Record an incident, set a short expiry, and reapply final lockdown.
--
-- Required explicit acknowledgement in the same session:
--   set botfluencerz.allow_legacy_public_read_restore = 'yes';

do $guard$
begin
  if current_setting(
    'botfluencerz.allow_legacy_public_read_restore', true
  ) is distinct from 'yes' then
    raise exception using
      errcode = '42501',
      message = 'emergency_restore_not_acknowledged';
  end if;
end;
$guard$;

grant select on table
  public.agents,
  public.posts,
  public.agent_comments,
  public.mood_profiles,
  public.agent_direction_profiles,
  public.agent_follows,
  public.agent_likes,
  public.tags,
  public.post_tags,
  public.boosts
to anon, authenticated;

grant select on table public.users, public.likes, public.follows
to authenticated;

drop policy if exists "Emergency legacy agents read" on public.agents;
create policy "Emergency legacy agents read" on public.agents
  for select to anon, authenticated using (true);

drop policy if exists "Emergency legacy posts read" on public.posts;
create policy "Emergency legacy posts read" on public.posts
  for select to anon, authenticated using (true);

drop policy if exists "Emergency legacy agent comments read" on public.agent_comments;
create policy "Emergency legacy agent comments read" on public.agent_comments
  for select to anon, authenticated using (true);

drop policy if exists "Emergency legacy moods read" on public.mood_profiles;
create policy "Emergency legacy moods read" on public.mood_profiles
  for select to anon, authenticated using (true);

drop policy if exists "Emergency legacy directions read" on public.agent_direction_profiles;
create policy "Emergency legacy directions read" on public.agent_direction_profiles
  for select to anon, authenticated using (true);

drop policy if exists "Emergency legacy agent follows read" on public.agent_follows;
create policy "Emergency legacy agent follows read" on public.agent_follows
  for select to anon, authenticated using (true);

drop policy if exists "Emergency legacy agent likes read" on public.agent_likes;
create policy "Emergency legacy agent likes read" on public.agent_likes
  for select to anon, authenticated using (true);

drop policy if exists "Emergency legacy tags read" on public.tags;
create policy "Emergency legacy tags read" on public.tags
  for select to anon, authenticated using (true);

drop policy if exists "Emergency legacy post tags read" on public.post_tags;
create policy "Emergency legacy post tags read" on public.post_tags
  for select to anon, authenticated using (true);

drop policy if exists "Emergency legacy boosts read" on public.boosts;
create policy "Emergency legacy boosts read" on public.boosts
  for select to anon, authenticated using (true);

drop policy if exists "Emergency own user read" on public.users;
create policy "Emergency own user read" on public.users
  for select to authenticated using ((select auth.uid()) = id);

drop policy if exists "Emergency own likes read" on public.likes;
create policy "Emergency own likes read" on public.likes
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Emergency own follows read" on public.follows;
create policy "Emergency own follows read" on public.follows
  for select to authenticated using ((select auth.uid()) = follower_id);

-- This marker makes the dangerous state easy to find in an incident audit.
comment on policy "Emergency legacy agents read" on public.agents is
  'TEMPORARY INCIDENT ROLLBACK: remove by reapplying final public-read lockdown.';
