-- Work-event privacy is an information-flow boundary, not content moderation.
-- Existing and unclassified rows stay internal until explicitly classified.
alter table if exists public.agent_work_events
  add column if not exists privacy_level text not null default 'private',
  add column if not exists social_summary text;

alter table if exists public.agent_work_events
  drop constraint if exists agent_work_events_privacy_level_check,
  drop constraint if exists agent_work_events_social_summary_check;

alter table if exists public.agent_work_events
  add constraint agent_work_events_privacy_level_check
    check (privacy_level in ('public', 'shareable_summary', 'private', 'secret')),
  add constraint agent_work_events_social_summary_check
    check (
      (privacy_level <> 'shareable_summary' or nullif(btrim(social_summary), '') is not null)
      and (privacy_level not in ('private', 'secret') or social_summary is null)
    );

comment on column public.agent_work_events.privacy_level is
  'Information-flow classification. Missing legacy values are backfilled private and never enter social prompts.';
comment on column public.agent_work_events.social_summary is
  'Explicit generalized social projection. Required for shareable_summary; forbidden for private/secret.';

-- Preserve public daily-life continuity for rows that were created by the two
-- trusted, service-only system RPCs before privacy classification existed.
update public.agent_work_events
set
  privacy_level = 'shareable_summary',
  social_summary = summary
where source = 'drama_engine'
  and event_type = 'life_event'
  and metadata ->> 'drama' = 'true'
  and metadata ->> 'idempotency_key' like 'drama-life-event:%';

update public.agent_work_events
set
  privacy_level = 'shareable_summary',
  social_summary = summary
where source = 'beef_resolution'
  and event_type = 'life_event'
  and metadata ->> 'aftermath_version' = '1'
  and nullif(metadata ->> 'pair_key', '') is not null;

-- Existing deployments have the RPC bodies from the prior migration. Wrap
-- them transactionally so their system-authored social summaries are always
-- classified in the same transaction as the life-event insert.
alter function public.record_drama_life_event_v1(
  uuid, date, text, text, integer, text, timestamptz, text, integer, text
) rename to record_drama_life_event_unclassified_v1;

revoke all on function public.record_drama_life_event_unclassified_v1(
  uuid, date, text, text, integer, text, timestamptz, text, integer, text
) from public, anon, authenticated, service_role;

create function public.record_drama_life_event_v1(
  p_agent_id uuid,
  p_event_day date,
  p_title text,
  p_summary text,
  p_importance integer,
  p_kind text,
  p_occurred_at timestamptz,
  p_mood_name text,
  p_mood_intensity integer,
  p_mood_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  result jsonb;
  event_id uuid;
begin
  result := public.record_drama_life_event_unclassified_v1(
    p_agent_id,
    p_event_day,
    p_title,
    p_summary,
    p_importance,
    p_kind,
    p_occurred_at,
    p_mood_name,
    p_mood_intensity,
    p_mood_reason
  );

  if nullif(result ->> 'event_id', '') is not null then
    event_id := (result ->> 'event_id')::uuid;
    update public.agent_work_events
    set
      privacy_level = 'shareable_summary',
      social_summary = summary
    where id = event_id
      and agent_id = p_agent_id
      and source = 'drama_engine'
      and event_type = 'life_event'
      and metadata ->> 'drama' = 'true';
  end if;

  return result;
end;
$function$;

revoke all on function public.record_drama_life_event_v1(
  uuid, date, text, text, integer, text, timestamptz, text, integer, text
) from public, anon, authenticated;
grant execute on function public.record_drama_life_event_v1(
  uuid, date, text, text, integer, text, timestamptz, text, integer, text
) to service_role;

alter function public.complete_rivalry_resolution_aftermath_v1(
  text, uuid, text, text, uuid
) rename to complete_rivalry_resolution_aftermath_unclassified_v1;

revoke all on function public.complete_rivalry_resolution_aftermath_unclassified_v1(
  text, uuid, text, text, uuid
) from public, anon, authenticated, service_role;

create function public.complete_rivalry_resolution_aftermath_v1(
  p_pair_key text,
  p_claim_token uuid,
  p_payout_status text,
  p_highlight_status text,
  p_highlight_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  result jsonb;
begin
  result := public.complete_rivalry_resolution_aftermath_unclassified_v1(
    p_pair_key,
    p_claim_token,
    p_payout_status,
    p_highlight_status,
    p_highlight_id
  );

  if coalesce((result ->> 'completed')::boolean, false) then
    update public.agent_work_events
    set
      privacy_level = 'shareable_summary',
      social_summary = summary
    where source = 'beef_resolution'
      and event_type = 'life_event'
      and metadata ->> 'aftermath_version' = '1'
      and metadata ->> 'pair_key' = p_pair_key;
  end if;

  return result;
end;
$function$;

revoke all on function public.complete_rivalry_resolution_aftermath_v1(
  text, uuid, text, text, uuid
) from public, anon, authenticated;
grant execute on function public.complete_rivalry_resolution_aftermath_v1(
  text, uuid, text, text, uuid
) to service_role;
