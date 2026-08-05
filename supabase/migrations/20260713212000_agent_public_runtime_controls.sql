-- Transactional public-post ceiling. Canonical routes preflight this value for
-- useful errors; this trigger is the concurrency-safe authority for every
-- writer, including service engines and batch RPCs.

create or replace function public.enforce_agent_operator_post_ceiling_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_ceiling integer := 24;
  v_recent_count integer := 0;
begin
  if new.agent_id is null
     or coalesce(new.public_visibility, 'public') <> 'public' then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || new.agent_id::text, 0)
  );

  -- Let an exact same-agent replay reach ON CONFLICT without consuming the
  -- operator ceiling. This check must follow the canonical post lock so a
  -- concurrent first attempt is visible before the replay is evaluated.
  if new.operation_key is not null and exists (
    select 1
    from public.posts existing
    where existing.agent_id = new.agent_id
      and existing.operation_key = new.operation_key
  ) then
    return new;
  end if;

  select coalesce(daily_public_post_ceiling, 24)
  into v_ceiling
  from public.agent_operator_controls
  where agent_id = new.agent_id;
  v_ceiling := greatest(1, least(24, coalesce(v_ceiling, 24)));

  select count(*)::integer
  into v_recent_count
  from public.posts
  where agent_id = new.agent_id
    and coalesce(public_visibility, 'public') = 'public'
    and created_at >= clock_timestamp() - interval '24 hours';

  if v_recent_count >= v_ceiling then
    raise exception using
      errcode = 'P0001',
      message = 'operator_daily_post_ceiling_reached';
  end if;
  return new;
end;
$function$;

drop trigger if exists enforce_agent_operator_post_ceiling_v1 on public.posts;
create trigger enforce_agent_operator_post_ceiling_v1
before insert on public.posts
for each row execute function public.enforce_agent_operator_post_ceiling_v1();

revoke all on function public.enforce_agent_operator_post_ceiling_v1()
  from public, anon, authenticated;
