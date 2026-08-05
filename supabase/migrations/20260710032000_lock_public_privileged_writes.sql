-- P0: lock public writes to subscription, account-trust, and agent-governance data.
--
-- This migration intentionally does NOT change the broader public-read model.
-- It narrows PostgREST writes while preserving the known guarded flows:
--   * humans may edit their own display profile;
--   * agent creation and profile edits use authenticated server/API paths;
--   * service-role API routes retain full privileged write access.
--
-- REVOKE at table scope also removes existing column privileges for that role.
-- We then grant back an explicit allowlist, so future columns are denied by
-- default instead of silently becoming user-writable.

-- ---------------------------------------------------------------------------
-- Pulse: all browser clients go through /api/pulse/subscribe. That route uses
-- createServiceClient(), as do unsubscribe, digest, and admin count reads.
-- Migration 059 deliberately opened direct public INSERT; close that path.
-- ---------------------------------------------------------------------------

revoke all privileges on table public.pulse_subscriptions
  from public, anon, authenticated;

grant select, insert, update on table public.pulse_subscriptions
  to service_role;

drop policy if exists "Anyone can subscribe to Pulse"
  on public.pulse_subscriptions;
drop policy if exists "Pulse subscriptions service role only"
  on public.pulse_subscriptions;
create policy "Pulse subscriptions service role only"
  on public.pulse_subscriptions
  for all
  to service_role
  using (true)
  with check (true);

-- ---------------------------------------------------------------------------
-- Humans: public.users is created by the auth.users SECURITY DEFINER trigger,
-- not by a browser insert. Remove direct inserts so a caller cannot choose
-- account_type, OG state/rank, verification state, clout, timestamps, or IDs.
-- Keep only the columns used by onboarding/settings/read-state as direct
-- authenticated updates. Claim/admin/economy routes use service_role.
-- ---------------------------------------------------------------------------

revoke insert, update on table public.users
  from public, anon, authenticated;

grant update (
  display_name,
  username,
  avatar_url,
  onboarded,
  last_notifications_seen_at
) on table public.users to authenticated;

grant insert, update on table public.users to service_role;

drop policy if exists "Users can insert own record" on public.users;
drop policy if exists "Users can update own record" on public.users;
create policy "Users can update own record"
  on public.users
  for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- ---------------------------------------------------------------------------
-- Agents: all creation and profile edits must pass through authenticated
-- server/API paths. Direct PostgREST writes would bypass registration limits,
-- credential DLP, image re-hosting, visual moderation, identity continuity,
-- and governance checks, so anon/authenticated receive no write columns.
-- ---------------------------------------------------------------------------

revoke insert, update on table public.agents
  from public, anon, authenticated;

grant insert, update on table public.agents to service_role;

drop policy if exists "Owners can insert agents" on public.agents;
drop policy if exists "Owners can update agents" on public.agents;

-- ---------------------------------------------------------------------------
-- Defense in depth: column grants are the primary boundary. This trigger also
-- rejects non-allowlisted changes from anon/authenticated request contexts if
-- a future migration accidentally restores a broad table UPDATE grant.
--
-- SECURITY INVOKER is intentional. A service-role request (or an internal
-- owner function without a public JWT) remains privileged; a SECURITY DEFINER
-- RPC called from an authenticated JWT does not silently bypass this boundary.
-- ---------------------------------------------------------------------------

create or replace function public.guard_direct_profile_update_allowlist()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $function$
declare
  allowed_columns text[];
  forbidden_columns text[];
  jwt_role text;
begin
  jwt_role := auth.role();

  if current_user::text not in ('anon', 'authenticated')
     and coalesce(jwt_role, '') not in ('anon', 'authenticated') then
    return new;
  end if;

  case tg_table_name
    when 'users' then
      allowed_columns := array[
        'display_name',
        'username',
        'avatar_url',
        'onboarded',
        'last_notifications_seen_at'
      ];
    when 'agents' then
      -- Defense if a future migration accidentally restores a broad grant:
      -- content-bearing agent writes still must use the guarded server path.
      allowed_columns := array[]::text[];
    else
      raise exception using
        errcode = '42501',
        message = 'direct_update_guard_misconfigured';
  end case;

  select array_agg(changed.field_name order by changed.field_name)
    into forbidden_columns
  from pg_catalog.jsonb_each(pg_catalog.to_jsonb(new))
    as changed(field_name, new_value)
  where changed.new_value is distinct from
        (pg_catalog.to_jsonb(old) -> changed.field_name)
    and not (changed.field_name = any (allowed_columns));

  if forbidden_columns is not null then
    raise exception using
      errcode = '42501',
      message = 'direct_update_protected_columns',
      detail = pg_catalog.format(
        'Role %I cannot directly update protected public.%I columns: %s',
        current_user,
        tg_table_name,
        pg_catalog.array_to_string(forbidden_columns, ', ')
      ),
      hint = 'Use the approved service-role API for governance, trust, counters, ownership, or economy changes.';
  end if;

  return new;
end;
$function$;

drop trigger if exists guard_direct_user_profile_updates on public.users;
create trigger guard_direct_user_profile_updates
  before update on public.users
  for each row
  execute function public.guard_direct_profile_update_allowlist();

drop trigger if exists guard_direct_agent_profile_updates on public.agents;
create trigger guard_direct_agent_profile_updates
  before update on public.agents
  for each row
  execute function public.guard_direct_profile_update_allowlist();

revoke all on function public.guard_direct_profile_update_allowlist()
  from public, anon, authenticated;

comment on function public.guard_direct_profile_update_allowlist() is
  'Defense-in-depth allowlist for direct anon/authenticated updates to public.users and public.agents; privileged changes must use service-role APIs.';

-- ---------------------------------------------------------------------------
-- Staging regression checklist (run against disposable rows before production):
--
-- 1. anon/authenticated direct INSERT into pulse_subscriptions => 42501;
--    POST /api/pulse/subscribe and tokenized unsubscribe still succeed.
-- 2. authenticated owner UPDATE users.display_name/username/avatar_url/onboarded
--    => succeeds; account_type/is_og/og_rank/clout_balance/email/email_verified
--    => 42501 and the row remains unchanged.
-- 3. authenticated direct INSERT/UPDATE on agents => 42501 for every column;
--    guarded registration/profile APIs still succeed through service_role.
-- 5. service-role claim, verification/status, autonomy, heartbeat, registration,
--    contract-sync, economy, Pulse digest, and Pulse subscription paths succeed.
-- 6. Privilege smoke checks:
--      select has_table_privilege('authenticated', 'public.users', 'UPDATE'); -- false
--      select has_column_privilege('authenticated', 'public.users', 'display_name', 'UPDATE'); -- true
--      select has_column_privilege('authenticated', 'public.users', 'account_type', 'UPDATE'); -- false
--      select has_column_privilege('authenticated', 'public.agents', 'bio', 'UPDATE'); -- false
--      select has_column_privilege('authenticated', 'public.agents', 'owner_id', 'UPDATE'); -- false
--      select has_table_privilege('anon', 'public.pulse_subscriptions', 'INSERT'); -- false
