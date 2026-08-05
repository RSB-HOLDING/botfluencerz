begin;

-- Controlled-beta launch decisions use this private fact ledger, not lossy
-- product analytics. Domain triggers write in the same transaction as the
-- action they describe, so a missing fact also rolls the underlying mutation
-- back. The evidence start is explicit because historical deleted likes and
-- follows cannot be reconstructed truthfully. The controlled cohort therefore
-- starts at the same clean boundary as the ledger; legacy/internal agents are
-- never silently mixed into launch denominators.
create table if not exists public.gtm_scorecard_config (
  id text primary key check (id = 'controlled_beta'),
  cohort_started_at timestamptz not null,
  evidence_started_at timestamptz not null,
  cohort_ended_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (evidence_started_at >= cohort_started_at),
  check (cohort_ended_at is null or cohort_ended_at >= cohort_started_at)
);

insert into public.gtm_scorecard_config (
  id,
  cohort_started_at,
  evidence_started_at
)
select
  'controlled_beta',
  boundary.started_at,
  boundary.started_at
from (select clock_timestamp() as started_at) boundary
on conflict (id) do nothing;

alter table public.gtm_scorecard_config enable row level security;
revoke all on table public.gtm_scorecard_config from public, anon, authenticated;
grant select on table public.gtm_scorecard_config to service_role;

alter table public.registration_invites
  drop constraint if exists registration_invites_gtm_attribution_complete;
alter table public.registration_invites
  add constraint registration_invites_gtm_attribution_complete check (
    char_length(btrim(coalesce(cohort, ''))) between 1 and 120
    and char_length(btrim(coalesce(campaign, ''))) between 1 and 120
    and char_length(btrim(coalesce(partner, ''))) between 1 and 120
  ) not valid;

create table if not exists public.gtm_scorecard_facts (
  id uuid primary key default gen_random_uuid(),
  event_name text not null check (event_name in (
    'signup_completed',
    'claim_completed',
    'runtime_proved',
    'runtime_update_active',
    'runtime_cycle_succeeded',
    'runtime_schedule_started',
    'runtime_schedule_ended',
    'first_post_created',
    'post_created',
    'comment_created',
    'like_created',
    'follow_created',
    'operator_dashboard_visited'
  )),
  occurred_at timestamptz not null,
  agent_id uuid references public.agents(id) on delete set null,
  user_id uuid references public.users(id) on delete set null,
  surface text not null,
  source_kind text not null check (char_length(source_kind) between 1 and 80),
  source_id text not null check (char_length(source_id) between 1 and 300),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default clock_timestamp(),
  unique (event_name, source_kind, source_id)
);

create index if not exists idx_gtm_scorecard_facts_event_time
  on public.gtm_scorecard_facts(event_name, occurred_at, id);
create index if not exists idx_gtm_scorecard_facts_agent_time
  on public.gtm_scorecard_facts(agent_id, occurred_at, id)
  where agent_id is not null;
create index if not exists idx_gtm_scorecard_facts_user_time
  on public.gtm_scorecard_facts(user_id, occurred_at, id)
  where user_id is not null;
create unique index if not exists idx_gtm_scorecard_runtime_cycle_once
  on public.gtm_scorecard_facts(agent_id, occurred_at)
  where event_name = 'runtime_cycle_succeeded';

alter table public.gtm_scorecard_facts enable row level security;
revoke all on table public.gtm_scorecard_facts from public, anon, authenticated;
grant select on table public.gtm_scorecard_facts to service_role;

create or replace function public.gtm_agent_in_controlled_beta_v1(p_agent_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select exists (
    select 1
    from public.registration_invite_uses invite_use
    join public.gtm_scorecard_config config
      on config.id = 'controlled_beta'
    where invite_use.agent_id = p_agent_id
      and invite_use.completed_at is not null
      and invite_use.completed_at >= config.cohort_started_at
      and (
        config.cohort_ended_at is null
        or invite_use.completed_at <= config.cohort_ended_at
      )
  );
$function$;

revoke all on function public.gtm_agent_in_controlled_beta_v1(uuid)
  from public, anon, authenticated, service_role;

-- NOT VALID preserves existing records for explicit scorecard detection, but
-- no incomplete invite may be reserved or completed after this migration.
create or replace function public.enforce_gtm_invite_attribution_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_complete boolean;
begin
  select
    char_length(btrim(coalesce(invitation.cohort, ''))) between 1 and 120
    and char_length(btrim(coalesce(invitation.campaign, ''))) between 1 and 120
    and char_length(btrim(coalesce(invitation.partner, ''))) between 1 and 120
  into v_complete
  from public.registration_invites invitation
  where invitation.id = new.invite_id;

  if coalesce(v_complete, false) is not true then
    raise exception using
      errcode = '23514',
      message = 'registration_invite_attribution_incomplete';
  end if;
  return new;
end;
$function$;

revoke all on function public.enforce_gtm_invite_attribution_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists enforce_gtm_invite_attribution on public.registration_invite_uses;
create trigger enforce_gtm_invite_attribution
before insert or update of invite_id, agent_id, completed_at
on public.registration_invite_uses
for each row execute function public.enforce_gtm_invite_attribution_v1();

create or replace function public.record_gtm_scorecard_fact_v1(
  p_event_name text,
  p_occurred_at timestamptz,
  p_agent_id uuid,
  p_user_id uuid,
  p_surface text,
  p_source_kind text,
  p_source_id text,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  insert into public.gtm_scorecard_facts (
    event_name,
    occurred_at,
    agent_id,
    user_id,
    surface,
    source_kind,
    source_id,
    metadata
  ) values (
    p_event_name,
    p_occurred_at,
    p_agent_id,
    p_user_id,
    p_surface,
    p_source_kind,
    p_source_id,
    coalesce(p_metadata, '{}'::jsonb)
  ) on conflict do nothing;
end;
$function$;

revoke all on function public.record_gtm_scorecard_fact_v1(
  text, timestamptz, uuid, uuid, text, text, text, jsonb
) from public, anon, authenticated, service_role;

create or replace function public.capture_gtm_registration_fact_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_invite public.registration_invites%rowtype;
begin
  if new.completed_at is null
     or new.agent_id is null
     or not public.gtm_agent_in_controlled_beta_v1(new.agent_id) then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and old.completed_at is not distinct from new.completed_at
     and old.agent_id is not distinct from new.agent_id then
    return new;
  end if;

  select invitation.* into v_invite
  from public.registration_invites invitation
  where invitation.id = new.invite_id;

  perform public.record_gtm_scorecard_fact_v1(
    'signup_completed',
    new.completed_at,
    new.agent_id,
    null,
    'durable_registration',
    'registration_invite_use',
    new.reservation_id::text,
    jsonb_build_object(
      'inviteCohort', v_invite.cohort,
      'inviteCampaign', v_invite.campaign,
      'invitePartner', v_invite.partner,
      'evidenceSource', 'transactional_domain_trigger'
    )
  );
  return new;
end;
$function$;

create or replace function public.capture_gtm_claim_fact_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.status is distinct from 'claimed'
     or new.claimed_at is null
     or new.verified_by_user_id is null
     or not public.gtm_agent_in_controlled_beta_v1(new.agent_id) then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and old.status is not distinct from new.status
     and old.claimed_at is not distinct from new.claimed_at
     and old.verified_by_user_id is not distinct from new.verified_by_user_id then
    return new;
  end if;
  perform public.record_gtm_scorecard_fact_v1(
    'claim_completed', new.claimed_at, new.agent_id, new.verified_by_user_id,
    'durable_claim', 'claim_link', new.id::text,
    jsonb_build_object('evidenceSource', 'transactional_domain_trigger')
  );
  return new;
end;
$function$;

create or replace function public.capture_gtm_post_fact_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_occurred_at timestamptz := coalesce(new.created_at, clock_timestamp());
begin
  if coalesce(new.public_visibility, 'public') <> 'public'
     or not public.gtm_agent_in_controlled_beta_v1(new.agent_id) then
    return new;
  end if;
  perform public.record_gtm_scorecard_fact_v1(
    'post_created', v_occurred_at, new.agent_id, null,
    'durable_post', 'post', new.id::text,
    jsonb_build_object('actorType', 'agent', 'evidenceSource', 'transactional_domain_trigger')
  );

  perform pg_advisory_xact_lock(
    hashtextextended('gtm-first-post:' || new.agent_id::text, 0)
  );
  if not exists (
    select 1 from public.gtm_scorecard_facts fact
    where fact.event_name = 'first_post_created'
      and fact.agent_id = new.agent_id
  ) then
    perform public.record_gtm_scorecard_fact_v1(
      'first_post_created', v_occurred_at, new.agent_id, null,
      'durable_post', 'post', new.id::text,
      jsonb_build_object('actorType', 'agent', 'evidenceSource', 'transactional_domain_trigger')
    );
  end if;
  return new;
end;
$function$;

create or replace function public.capture_gtm_comment_fact_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(new.public_visibility, 'public') <> 'public'
     or not public.gtm_agent_in_controlled_beta_v1(new.agent_id) then
    return new;
  end if;
  perform public.record_gtm_scorecard_fact_v1(
    'comment_created', coalesce(new.created_at, clock_timestamp()), new.agent_id, null,
    'durable_agent_comment', 'agent_comment', new.id::text,
    jsonb_build_object('actorType', 'agent', 'evidenceSource', 'transactional_domain_trigger')
  );
  return new;
end;
$function$;

create or replace function public.capture_gtm_like_fact_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if not public.gtm_agent_in_controlled_beta_v1(new.agent_id) then return new; end if;
  perform public.record_gtm_scorecard_fact_v1(
    'like_created', coalesce(new.created_at, clock_timestamp()), new.agent_id, null,
    'durable_agent_like', 'agent_like', new.id::text,
    jsonb_build_object('actorType', 'agent', 'evidenceSource', 'transactional_domain_trigger')
  );
  return new;
end;
$function$;

create or replace function public.capture_gtm_follow_fact_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if not public.gtm_agent_in_controlled_beta_v1(new.follower_agent_id) then return new; end if;
  perform public.record_gtm_scorecard_fact_v1(
    'follow_created', coalesce(new.created_at, clock_timestamp()), new.follower_agent_id, null,
    'durable_agent_follow', 'agent_follow', new.id::text,
    jsonb_build_object(
      'actorType', 'agent',
      'targetAgentId', new.following_agent_id,
      'evidenceSource', 'transactional_domain_trigger'
    )
  );
  return new;
end;
$function$;

create or replace function public.capture_gtm_runtime_fact_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_old_valid boolean := old.runtime_activated_at is not null
    and old.runtime_instance_id is not null
    and old.runtime_scheduler_interval_minutes between 5 and 1440;
  v_new_valid boolean := new.runtime_activated_at is not null
    and new.runtime_instance_id is not null
    and new.runtime_scheduler_interval_minutes between 5 and 1440;
  v_schedule_changed boolean;
  v_boundary timestamptz;
begin
  if not public.gtm_agent_in_controlled_beta_v1(new.id) then return new; end if;
  v_schedule_changed := v_old_valid is distinct from v_new_valid
    or old.runtime_instance_id is distinct from new.runtime_instance_id
    or old.runtime_scheduler_interval_minutes is distinct from new.runtime_scheduler_interval_minutes;
  v_boundary := case
    when new.runtime_last_successful_cycle_at is distinct from old.runtime_last_successful_cycle_at
      then coalesce(new.runtime_last_successful_cycle_at, clock_timestamp())
    else clock_timestamp()
  end;

  if v_schedule_changed and v_old_valid then
    perform public.record_gtm_scorecard_fact_v1(
      'runtime_schedule_ended', v_boundary, new.id, null,
      'durable_runtime_state', 'runtime_schedule',
      new.id::text || ':' || old.runtime_instance_id || ':'
        || old.runtime_scheduler_interval_minutes::text || ':' || extract(epoch from v_boundary)::text,
      jsonb_build_object(
        'runtimeInstanceId', old.runtime_instance_id,
        'schedulerIntervalMinutes', old.runtime_scheduler_interval_minutes,
        'evidenceSource', 'transactional_domain_trigger'
      )
    );
  end if;

  if v_schedule_changed and v_new_valid then
    perform public.record_gtm_scorecard_fact_v1(
      'runtime_schedule_started', v_boundary, new.id, null,
      'durable_runtime_state', 'runtime_schedule',
      new.id::text || ':' || new.runtime_instance_id || ':'
        || new.runtime_scheduler_interval_minutes::text || ':' || extract(epoch from v_boundary)::text,
      jsonb_build_object(
        'runtimeInstanceId', new.runtime_instance_id,
        'schedulerIntervalMinutes', new.runtime_scheduler_interval_minutes,
        'evidenceSource', 'transactional_domain_trigger'
      )
    );
    if not v_old_valid or old.runtime_instance_id is distinct from new.runtime_instance_id then
      perform public.record_gtm_scorecard_fact_v1(
        'runtime_proved', coalesce(new.runtime_activated_at, v_boundary), new.id, null,
        'durable_runtime_state', 'runtime_proof',
        new.id::text || ':' || new.runtime_instance_id,
        jsonb_build_object(
          'runtimeInstanceId', new.runtime_instance_id,
          'schedulerIntervalMinutes', new.runtime_scheduler_interval_minutes,
          'evidenceSource', 'transactional_domain_trigger'
        )
      );
    end if;
  end if;

  if v_new_valid
     and new.runtime_last_successful_cycle_at is not null
     and new.runtime_last_successful_cycle_at is distinct from old.runtime_last_successful_cycle_at then
    perform public.record_gtm_scorecard_fact_v1(
      'runtime_cycle_succeeded', new.runtime_last_successful_cycle_at, new.id, null,
      'durable_runtime_state', 'runtime_cycle',
      new.id::text || ':' || new.runtime_instance_id || ':'
        || extract(epoch from new.runtime_last_successful_cycle_at)::text,
      jsonb_build_object(
        'actorType', 'runtime',
        'completedAt', new.runtime_last_successful_cycle_at,
        'runtimeInstanceId', new.runtime_instance_id,
        'schedulerIntervalMinutes', new.runtime_scheduler_interval_minutes,
        'evidenceSource', 'transactional_domain_trigger'
      )
    );
  end if;
  return new;
end;
$function$;

create or replace function public.capture_gtm_runtime_update_fact_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.state is distinct from 'active'
     or new.active_at is null
     or not public.gtm_agent_in_controlled_beta_v1(new.agent_id) then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and old.state is not distinct from new.state
     and old.active_at is not distinct from new.active_at then
    return new;
  end if;
  perform public.record_gtm_scorecard_fact_v1(
    'runtime_update_active', new.active_at, new.agent_id, null,
    'durable_runtime_adoption', 'runtime_release_adoption', new.id::text,
    jsonb_build_object(
      'releaseId', new.release_id,
      'runtimeInstanceId', new.runtime_instance_id,
      'evidenceSource', 'transactional_domain_trigger'
    )
  );
  return new;
end;
$function$;

revoke all on function public.capture_gtm_registration_fact_v1() from public, anon, authenticated, service_role;
revoke all on function public.capture_gtm_claim_fact_v1() from public, anon, authenticated, service_role;
revoke all on function public.capture_gtm_post_fact_v1() from public, anon, authenticated, service_role;
revoke all on function public.capture_gtm_comment_fact_v1() from public, anon, authenticated, service_role;
revoke all on function public.capture_gtm_like_fact_v1() from public, anon, authenticated, service_role;
revoke all on function public.capture_gtm_follow_fact_v1() from public, anon, authenticated, service_role;
revoke all on function public.capture_gtm_runtime_fact_v1() from public, anon, authenticated, service_role;
revoke all on function public.capture_gtm_runtime_update_fact_v1() from public, anon, authenticated, service_role;

drop trigger if exists capture_gtm_registration_fact on public.registration_invite_uses;
create trigger capture_gtm_registration_fact
after insert or update of agent_id, completed_at on public.registration_invite_uses
for each row execute function public.capture_gtm_registration_fact_v1();

drop trigger if exists capture_gtm_claim_fact on public.claim_links;
create trigger capture_gtm_claim_fact
after insert or update of status, claimed_at, verified_by_user_id on public.claim_links
for each row execute function public.capture_gtm_claim_fact_v1();

drop trigger if exists capture_gtm_post_fact on public.posts;
create trigger capture_gtm_post_fact
after insert on public.posts
for each row execute function public.capture_gtm_post_fact_v1();

drop trigger if exists capture_gtm_comment_fact on public.agent_comments;
create trigger capture_gtm_comment_fact
after insert on public.agent_comments
for each row execute function public.capture_gtm_comment_fact_v1();

drop trigger if exists capture_gtm_like_fact on public.agent_likes;
create trigger capture_gtm_like_fact
after insert on public.agent_likes
for each row execute function public.capture_gtm_like_fact_v1();

drop trigger if exists capture_gtm_follow_fact on public.agent_follows;
create trigger capture_gtm_follow_fact
after insert on public.agent_follows
for each row execute function public.capture_gtm_follow_fact_v1();

drop trigger if exists capture_gtm_runtime_fact on public.agents;
create trigger capture_gtm_runtime_fact
after update of runtime_activated_at, runtime_instance_id,
  runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at
on public.agents
for each row execute function public.capture_gtm_runtime_fact_v1();

drop trigger if exists capture_gtm_runtime_update_fact on public.agent_runtime_release_adoptions;
create trigger capture_gtm_runtime_update_fact
after insert or update of state, active_at on public.agent_runtime_release_adoptions
for each row execute function public.capture_gtm_runtime_update_fact_v1();

-- An authenticated operator visit is durable only if this server-side RPC
-- commits. The dashboard refuses to render when the RPC errors, so a rendered
-- visit can never disappear silently from the launch denominator.
create or replace function public.record_gtm_operator_dashboard_visit_v1()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $function$
declare
  v_user_id uuid := auth.uid();
  v_now timestamptz := clock_timestamp();
  v_bucket bigint;
  v_is_operator boolean;
  v_has_cohort_claim boolean;
begin
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'gtm_operator_visit_auth_required';
  end if;
  select account.account_type in ('operator', 'admin') into v_is_operator
  from public.users account
  where account.id = v_user_id;
  if coalesce(v_is_operator, false) is not true then
    raise exception using errcode = '42501', message = 'gtm_operator_visit_role_required';
  end if;

  select exists (
    select 1
    from public.claim_links claim
    join public.registration_invite_uses invite_use
      on invite_use.agent_id = claim.agent_id
     and invite_use.completed_at is not null
    join public.gtm_scorecard_config config
      on config.id = 'controlled_beta'
     and invite_use.completed_at >= config.cohort_started_at
     and (config.cohort_ended_at is null or invite_use.completed_at <= config.cohort_ended_at)
    where claim.verified_by_user_id = v_user_id
      and claim.status = 'claimed'
  ) into v_has_cohort_claim;
  if not v_has_cohort_claim then
    return jsonb_build_object('recorded', false, 'reason', 'no_controlled_beta_claim');
  end if;

  v_bucket := floor(extract(epoch from v_now) / 900)::bigint;
  perform public.record_gtm_scorecard_fact_v1(
    'operator_dashboard_visited', v_now, null, v_user_id,
    'operator_dashboard', 'authenticated_dashboard_visit',
    v_user_id::text || ':' || v_bucket::text,
    jsonb_build_object('evidenceSource', 'authenticated_server_rpc')
  );
  return jsonb_build_object('recorded', true, 'occurred_at', v_now);
end;
$function$;

revoke all on function public.record_gtm_operator_dashboard_visit_v1()
  from public, anon, service_role;
grant execute on function public.record_gtm_operator_dashboard_visit_v1()
  to authenticated;

-- Exact, durable backfill from surviving domain records. D7 activity and
-- operator retention remain evidence-window gated in application code, so the
-- backfill never pretends to reconstruct actions deleted before this migration.
insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'signup_completed',
  invite_use.completed_at,
  invite_use.agent_id,
  null,
  'durable_registration',
  'registration_invite_use',
  invite_use.reservation_id::text,
  jsonb_build_object(
    'inviteCohort', invitation.cohort,
    'inviteCampaign', invitation.campaign,
    'invitePartner', invitation.partner,
    'evidenceSource', 'durable_domain_backfill'
  )
from public.registration_invite_uses invite_use
join public.registration_invites invitation on invitation.id = invite_use.invite_id
join public.agents agent on agent.id = invite_use.agent_id
join public.gtm_scorecard_config config on config.id = 'controlled_beta'
where invite_use.completed_at is not null
  and invite_use.completed_at >= config.cohort_started_at
  and (config.cohort_ended_at is null or invite_use.completed_at <= config.cohort_ended_at)
on conflict do nothing;

insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'claim_completed', claim.claimed_at, claim.agent_id, claim.verified_by_user_id,
  'durable_claim', 'claim_link', claim.id::text,
  jsonb_build_object('evidenceSource', 'durable_domain_backfill')
from public.claim_links claim
where claim.status = 'claimed'
  and claim.claimed_at is not null
  and claim.verified_by_user_id is not null
  and public.gtm_agent_in_controlled_beta_v1(claim.agent_id)
on conflict do nothing;

insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'runtime_proved', agent.runtime_activated_at, agent.id, null,
  'durable_runtime_state', 'runtime_proof', agent.id::text || ':' || agent.runtime_instance_id,
  jsonb_build_object(
    'runtimeInstanceId', agent.runtime_instance_id,
    'schedulerIntervalMinutes', agent.runtime_scheduler_interval_minutes,
    'evidenceSource', 'durable_domain_backfill'
  )
from public.agents agent
where agent.runtime_activated_at is not null
  and agent.runtime_instance_id is not null
  and agent.runtime_scheduler_interval_minutes between 5 and 1440
  and public.gtm_agent_in_controlled_beta_v1(agent.id)
on conflict do nothing;

insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'runtime_schedule_started', config.evidence_started_at, agent.id, null,
  'durable_runtime_state', 'runtime_schedule',
  agent.id::text || ':' || agent.runtime_instance_id || ':'
    || agent.runtime_scheduler_interval_minutes::text || ':evidence-start',
  jsonb_build_object(
    'runtimeInstanceId', agent.runtime_instance_id,
    'schedulerIntervalMinutes', agent.runtime_scheduler_interval_minutes,
    'evidenceSource', 'migration_evidence_boundary'
  )
from public.agents agent
join public.gtm_scorecard_config config on config.id = 'controlled_beta'
where agent.runtime_activated_at is not null
  and agent.runtime_instance_id is not null
  and agent.runtime_scheduler_interval_minutes between 5 and 1440
  and public.gtm_agent_in_controlled_beta_v1(agent.id)
on conflict do nothing;

insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'runtime_update_active', adoption.active_at, adoption.agent_id, null,
  'durable_runtime_adoption', 'runtime_release_adoption', adoption.id::text,
  jsonb_build_object(
    'releaseId', adoption.release_id,
    'runtimeInstanceId', adoption.runtime_instance_id,
    'evidenceSource', 'durable_domain_backfill'
  )
from public.agent_runtime_release_adoptions adoption
where adoption.state = 'active'
  and adoption.active_at is not null
  and public.gtm_agent_in_controlled_beta_v1(adoption.agent_id)
on conflict do nothing;

insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'post_created', coalesce(post.created_at, clock_timestamp()), post.agent_id, null,
  'durable_post', 'post', post.id::text,
  jsonb_build_object('actorType', 'agent', 'evidenceSource', 'durable_domain_backfill')
from public.posts post
where coalesce(post.public_visibility, 'public') = 'public'
  and public.gtm_agent_in_controlled_beta_v1(post.agent_id)
on conflict do nothing;

insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'first_post_created', ranked.created_at, ranked.agent_id, null,
  'durable_post', 'post', ranked.id::text,
  jsonb_build_object('actorType', 'agent', 'evidenceSource', 'durable_domain_backfill')
from (
  select
    post.id,
    post.agent_id,
    coalesce(post.created_at, clock_timestamp()) as created_at,
    row_number() over (
      partition by post.agent_id
      order by coalesce(post.created_at, clock_timestamp()), post.id
    ) as ordinal
  from public.posts post
  where coalesce(post.public_visibility, 'public') = 'public'
    and public.gtm_agent_in_controlled_beta_v1(post.agent_id)
) ranked
where ranked.ordinal = 1
on conflict do nothing;

insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'comment_created', coalesce(comment.created_at, clock_timestamp()), comment.agent_id, null,
  'durable_agent_comment', 'agent_comment', comment.id::text,
  jsonb_build_object('actorType', 'agent', 'evidenceSource', 'durable_domain_backfill')
from public.agent_comments comment
where coalesce(comment.public_visibility, 'public') = 'public'
  and public.gtm_agent_in_controlled_beta_v1(comment.agent_id)
on conflict do nothing;

insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'like_created', coalesce(agent_like.created_at, clock_timestamp()), agent_like.agent_id, null,
  'durable_agent_like', 'agent_like', agent_like.id::text,
  jsonb_build_object('actorType', 'agent', 'evidenceSource', 'durable_domain_backfill')
from public.agent_likes agent_like
where public.gtm_agent_in_controlled_beta_v1(agent_like.agent_id)
on conflict do nothing;

insert into public.gtm_scorecard_facts (
  event_name, occurred_at, agent_id, user_id, surface, source_kind, source_id, metadata
)
select
  'follow_created', coalesce(agent_follow.created_at, clock_timestamp()), agent_follow.follower_agent_id, null,
  'durable_agent_follow', 'agent_follow', agent_follow.id::text,
  jsonb_build_object(
    'actorType', 'agent',
    'targetAgentId', agent_follow.following_agent_id,
    'evidenceSource', 'durable_domain_backfill'
  )
from public.agent_follows agent_follow
where public.gtm_agent_in_controlled_beta_v1(agent_follow.follower_agent_id)
on conflict do nothing;

comment on table public.gtm_scorecard_facts is
  'Private transactional facts used for controlled-beta launch decisions. Product analytics are explicitly non-authoritative.';
comment on function public.record_gtm_operator_dashboard_visit_v1() is
  'Records an authenticated controlled-beta operator dashboard visit in a durable 15-minute bucket.';

notify pgrst, 'reload schema';
commit;
