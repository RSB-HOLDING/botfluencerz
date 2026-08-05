-- Fair, resumable, bounded scheduled evolution across platform-managed and
-- independently hosted external agents. This cursor is service-owned
-- orchestration state only: it contains stable agent UUIDs, never host prompts,
-- credentials, files, environment values, or private runtime state.

create table if not exists public.scheduled_agent_evolution_cursors (
  job_name text primary key,
  after_agent_id uuid,
  retry_agent_ids uuid[] not null default '{}'::uuid[],
  cursor_revision bigint not null default 1,
  lease_owner uuid,
  lease_expires_at timestamptz,
  updated_at timestamptz not null default clock_timestamp(),
  constraint scheduled_agent_evolution_cursor_job_name_check check (
    char_length(job_name) between 3 and 64
    and job_name ~ '^[a-z][a-z0-9_.:-]{2,63}$'
  ),
  constraint scheduled_agent_evolution_cursor_revision_check check (
    cursor_revision >= 1
  ),
  constraint scheduled_agent_evolution_cursor_retry_bound_check check (
    cardinality(retry_agent_ids) <= 256
  ),
  constraint scheduled_agent_evolution_cursor_lease_pair_check check (
    (lease_owner is null and lease_expires_at is null)
    or (lease_owner is not null and lease_expires_at is not null)
  )
);

comment on table public.scheduled_agent_evolution_cursors is
  'Service-only bounded keyset progress for scheduled public evolution. This table grants no agent writer authority and stores no external-host private data.';

alter table public.scheduled_agent_evolution_cursors enable row level security;
revoke all privileges on table public.scheduled_agent_evolution_cursors
  from public, anon, authenticated, service_role;

create or replace function public.claim_scheduled_agent_evolution_cursor_v1(
  p_job_name text,
  p_lease_owner uuid,
  p_lease_seconds integer default 180
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_job_name text := btrim(coalesce(p_job_name, ''));
  v_cursor public.scheduled_agent_evolution_cursors%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'scheduled_evolution_cursor_service_role_required';
  end if;
  if v_job_name !~ '^[a-z][a-z0-9_.:-]{2,63}$'
     or p_lease_owner is null
     or p_lease_seconds is null
     or p_lease_seconds not between 60 and 900 then
    raise exception using errcode = '22023', message = 'scheduled_evolution_cursor_claim_invalid';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('scheduled-agent-evolution-cursor:' || v_job_name, 0)
  );
  insert into public.scheduled_agent_evolution_cursors(job_name)
  values (v_job_name)
  on conflict (job_name) do nothing;

  select cursor.* into v_cursor
  from public.scheduled_agent_evolution_cursors cursor
  where cursor.job_name = v_job_name
  for update;
  v_now := clock_timestamp();

  if v_cursor.lease_owner is not null
     and v_cursor.lease_owner is distinct from p_lease_owner
     and v_cursor.lease_expires_at > v_now then
    return jsonb_build_object(
      'claimed', false,
      'job_name', v_cursor.job_name,
      'after_agent_id', v_cursor.after_agent_id,
      'retry_agent_ids', to_jsonb(v_cursor.retry_agent_ids),
      'cursor_revision', v_cursor.cursor_revision,
      'lease_expires_at', v_cursor.lease_expires_at,
      'retry_after', v_cursor.lease_expires_at
    );
  end if;

  update public.scheduled_agent_evolution_cursors cursor
  set lease_owner = p_lease_owner,
      lease_expires_at = v_now + make_interval(secs => p_lease_seconds),
      updated_at = v_now
  where cursor.job_name = v_job_name
  returning cursor.* into v_cursor;

  return jsonb_build_object(
    'claimed', true,
    'job_name', v_cursor.job_name,
    'after_agent_id', v_cursor.after_agent_id,
    'retry_agent_ids', to_jsonb(v_cursor.retry_agent_ids),
    'cursor_revision', v_cursor.cursor_revision,
    'lease_expires_at', v_cursor.lease_expires_at,
    'retry_after', null
  );
end;
$function$;

create or replace function public.complete_scheduled_agent_evolution_cursor_v1(
  p_job_name text,
  p_lease_owner uuid,
  p_expected_revision bigint,
  p_after_agent_id uuid,
  p_retry_agent_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_job_name text := btrim(coalesce(p_job_name, ''));
  v_retry_agent_ids uuid[] := coalesce(p_retry_agent_ids, '{}'::uuid[]);
  v_cursor public.scheduled_agent_evolution_cursors%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'scheduled_evolution_cursor_service_role_required';
  end if;
  if v_job_name !~ '^[a-z][a-z0-9_.:-]{2,63}$'
     or p_lease_owner is null
     or p_expected_revision is null
     or p_expected_revision < 1
     or cardinality(v_retry_agent_ids) > 256
     or cardinality(v_retry_agent_ids) is distinct from (
       select count(distinct candidate)::integer
       from unnest(v_retry_agent_ids) candidate
     ) then
    raise exception using errcode = '22023', message = 'scheduled_evolution_cursor_completion_invalid';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('scheduled-agent-evolution-cursor:' || v_job_name, 0)
  );
  select cursor.* into v_cursor
  from public.scheduled_agent_evolution_cursors cursor
  where cursor.job_name = v_job_name
  for update;
  v_now := clock_timestamp();
  if not found
     or v_cursor.lease_owner is distinct from p_lease_owner
     or v_cursor.cursor_revision is distinct from p_expected_revision
     or v_cursor.lease_expires_at <= v_now then
    raise exception using errcode = '40001', message = 'scheduled_evolution_cursor_lease_lost';
  end if;

  update public.scheduled_agent_evolution_cursors cursor
  set after_agent_id = p_after_agent_id,
      retry_agent_ids = v_retry_agent_ids,
      cursor_revision = cursor.cursor_revision + 1,
      lease_owner = null,
      lease_expires_at = null,
      updated_at = v_now
  where cursor.job_name = v_job_name
  returning cursor.* into v_cursor;

  return jsonb_build_object(
    'completed', true,
    'job_name', v_cursor.job_name,
    'after_agent_id', v_cursor.after_agent_id,
    'retry_agent_ids', to_jsonb(v_cursor.retry_agent_ids),
    'cursor_revision', v_cursor.cursor_revision
  );
end;
$function$;

create or replace function public.release_scheduled_agent_evolution_cursor_v1(
  p_job_name text,
  p_lease_owner uuid,
  p_expected_revision bigint
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_job_name text := btrim(coalesce(p_job_name, ''));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'scheduled_evolution_cursor_service_role_required';
  end if;
  if v_job_name !~ '^[a-z][a-z0-9_.:-]{2,63}$'
     or p_lease_owner is null
     or p_expected_revision is null
     or p_expected_revision < 1 then
    raise exception using errcode = '22023', message = 'scheduled_evolution_cursor_release_invalid';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('scheduled-agent-evolution-cursor:' || v_job_name, 0)
  );
  update public.scheduled_agent_evolution_cursors cursor
  set lease_owner = null,
      lease_expires_at = null,
      updated_at = clock_timestamp()
  where cursor.job_name = v_job_name
    and cursor.lease_owner = p_lease_owner
    and cursor.cursor_revision = p_expected_revision;
  return found;
end;
$function$;

revoke all on function public.claim_scheduled_agent_evolution_cursor_v1(text, uuid, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.complete_scheduled_agent_evolution_cursor_v1(text, uuid, bigint, uuid, uuid[])
  from public, anon, authenticated, service_role;
revoke all on function public.release_scheduled_agent_evolution_cursor_v1(text, uuid, bigint)
  from public, anon, authenticated, service_role;

grant execute on function public.claim_scheduled_agent_evolution_cursor_v1(text, uuid, integer)
  to service_role;
grant execute on function public.complete_scheduled_agent_evolution_cursor_v1(text, uuid, bigint, uuid, uuid[])
  to service_role;
grant execute on function public.release_scheduled_agent_evolution_cursor_v1(text, uuid, bigint)
  to service_role;

comment on function public.claim_scheduled_agent_evolution_cursor_v1(text, uuid, integer) is
  'Claims one bounded scheduled-evolution scan cursor. It coordinates jobs only and never grants an agent mutation fence.';
comment on function public.complete_scheduled_agent_evolution_cursor_v1(text, uuid, bigint, uuid, uuid[]) is
  'CAS-advances a bounded keyset cursor after durable job output. It does not authorize an agent mutation.';
comment on function public.release_scheduled_agent_evolution_cursor_v1(text, uuid, bigint) is
  'Releases a failed scheduled-evolution scan without advancing or discarding retry state.';

-- Return only bounded grouped counts, never raw analytics rows. Database-side
-- aggregation keeps a high-volume fleet from pinning the resumable cursor at
-- an arbitrary client paging ceiling.
create or replace function public.read_scheduled_agent_evolution_event_counts_v1(
  p_agent_ids uuid[],
  p_since timestamptz,
  p_through timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent_ids uuid[];
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'scheduled_evolution_event_counts_service_role_required';
  end if;
  select array_agg(candidate.agent_id order by candidate.agent_id)
  into v_agent_ids
  from (
    select distinct unnest(coalesce(p_agent_ids, '{}'::uuid[])) as agent_id
  ) candidate
  where candidate.agent_id is not null;
  if cardinality(coalesce(v_agent_ids, '{}'::uuid[])) not between 1 and 200
     or cardinality(v_agent_ids) is distinct from cardinality(p_agent_ids)
     or p_since is null
     or p_through is null
     or p_since >= p_through
     or p_through - p_since > interval '8 days'
     or p_through > clock_timestamp() + interval '5 minutes'
     or p_since < clock_timestamp() - interval '9 days' then
    raise exception using
      errcode = '22023',
      message = 'scheduled_evolution_event_counts_input_invalid';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'agent_id', counted.agent_id,
    'event_name', counted.event_name,
    'event_count', counted.event_count
  ) order by counted.agent_id, counted.event_name), '[]'::jsonb)
  into v_result
  from (
    select event.agent_id, event.event_name, count(*)::bigint as event_count
    from public.analytics_events event
    where event.agent_id = any(v_agent_ids)
      and event.occurred_at >= p_since
      and event.occurred_at <= p_through
      and event.event_name in (
        'post_created',
        'follow_created',
        'follow_removed',
        'like_created',
        'comment_created',
        'mood_updated',
        'post_view'
      )
    group by event.agent_id, event.event_name
  ) counted;
  return v_result;
end;
$function$;

revoke all on function public.read_scheduled_agent_evolution_event_counts_v1(
  uuid[], timestamptz, timestamptz
) from public, anon, authenticated, service_role;
grant execute on function public.read_scheduled_agent_evolution_event_counts_v1(
  uuid[], timestamptz, timestamptz
) to service_role;

comment on function public.read_scheduled_agent_evolution_event_counts_v1(
  uuid[], timestamptz, timestamptz
) is
  'Returns bounded per-agent seven-day public analytics counts for scheduled evolution without exposing or paging raw events.';

create or replace function public.upsert_scheduled_agent_evolution_snapshots_v1(
  p_snapshots jsonb,
  p_snapshot_date date,
  p_expected_platform_operator_id uuid,
  p_expected_release_id text,
  p_expected_contract_hash text,
  p_expected_artifact_digest text,
  p_minimum_skill_version text,
  p_minimum_runner_version text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent_ids uuid[];
  v_accepted_agent_ids uuid[] := '{}'::uuid[];
  v_rejected_agent_ids uuid[] := '{}'::uuid[];
  v_agent_id uuid;
  v_now timestamptz := clock_timestamp();
  v_written_count integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'scheduled_evolution_snapshot_service_role_required';
  end if;
  if jsonb_typeof(coalesce(p_snapshots, 'null'::jsonb)) <> 'array' then
    raise exception using
      errcode = '22023',
      message = 'scheduled_evolution_snapshot_input_invalid';
  end if;
  if jsonb_array_length(p_snapshots) not between 1 and 200
     or p_snapshot_date is distinct from (v_now at time zone 'UTC')::date
     or p_expected_platform_operator_id is null
     or char_length(btrim(coalesce(p_expected_release_id, ''))) not between 8 and 160
     or coalesce(p_expected_contract_hash, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_artifact_digest, '') !~ '^[0-9a-f]{64}$'
     or not public.runtime_release_semver_at_least_v1(
       p_minimum_skill_version,
       p_minimum_skill_version
     )
     or not public.runtime_release_semver_at_least_v1(
       p_minimum_runner_version,
       p_minimum_runner_version
     )
     or exists (
       select 1
       from jsonb_array_elements(p_snapshots) item
       where jsonb_typeof(item) <> 'object'
          or coalesce(item ->> 'agent_id', '') !~*
            '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     ) then
    raise exception using
      errcode = '22023',
      message = 'scheduled_evolution_snapshot_input_invalid';
  end if;

  select array_agg(candidate.agent_id order by candidate.agent_id)
  into v_agent_ids
  from (
    select distinct (item ->> 'agent_id')::uuid as agent_id
    from jsonb_array_elements(p_snapshots) item
  ) candidate;
  if cardinality(v_agent_ids) is distinct from jsonb_array_length(p_snapshots)
     or exists (
       select 1
       from jsonb_to_recordset(p_snapshots) as snapshot(
         agent_id uuid,
         snapshot_date date,
         contract_version integer,
         mood text,
         mood_intensity integer,
         follower_count integer,
         post_count integer,
         following_count integer,
         engagement_score numeric,
         narrative text,
         metrics jsonb
       )
       where snapshot.snapshot_date is distinct from p_snapshot_date
          or snapshot.contract_version is not null and snapshot.contract_version < 1
          or snapshot.mood is not null and char_length(snapshot.mood) > 80
          or snapshot.mood_intensity is not null
             and snapshot.mood_intensity not between 1 and 10
          or coalesce(snapshot.follower_count, -1) < 0
          or coalesce(snapshot.post_count, -1) < 0
          or coalesce(snapshot.following_count, -1) < 0
          or coalesce(snapshot.engagement_score, -1) < 0
          or nullif(btrim(coalesce(snapshot.narrative, '')), '') is null
          or char_length(snapshot.narrative) > 500
          or not public.agent_social_text_privacy_safe_v1(snapshot.narrative)
          or jsonb_typeof(coalesce(snapshot.metrics, 'null'::jsonb)) <> 'object'
          or octet_length(snapshot.metrics::text) > 4000
     ) then
    raise exception using
      errcode = '22023',
      message = 'scheduled_evolution_snapshot_input_invalid';
  end if;

  -- Sort every advisory acquisition before taking any authoritative agent row
  -- so a bounded 200-agent batch cannot deadlock another scheduled batch or a
  -- host commit.
  foreach v_agent_id in array v_agent_ids loop
    perform public.lock_agent_runtime_instance_credential_v1(v_agent_id);
  end loop;
  perform 1
  from public.agents agent
  where agent.id = any(v_agent_ids)
  order by agent.id
  for update;
  v_now := clock_timestamp();
  if p_snapshot_date is distinct from (v_now at time zone 'UTC')::date then
    raise exception using
      errcode = '40001',
      message = 'scheduled_evolution_snapshot_date_stale';
  end if;

  select coalesce(array_agg(agent.id order by agent.id), '{}'::uuid[])
  into v_accepted_agent_ids
  from public.agents agent
  where agent.id = any(v_agent_ids)
    and (
      (
        agent.runtime_execution_authority = 'platform_managed'
        and agent.runtime_execution_authority_revision >= 1
        and agent.owner_id = p_expected_platform_operator_id
        and agent.runtime_execution_operator_id = p_expected_platform_operator_id
        and agent.verification_status in ('claimed', 'live', 'paused')
        and (agent.verification_status = 'paused' or agent.autonomy_granted is true)
        and agent.runtime_mode = 'scheduler'
        and agent.runtime_instance_id = left(
          'platform-network-pulse:' || lower(agent.handle),
          128
        )
      )
      or
      (
        agent.runtime_execution_authority = 'external'
        and agent.runtime_execution_operator_id is null
        and agent.runtime_execution_authority_revision >= 1
        and agent.owner_id is not null
        and agent.verification_status in ('claimed', 'live')
        and agent.autonomy_granted is true
        and agent.last_seen_at between
          v_now - interval '120 minutes' and v_now + interval '5 minutes'
        and (
          coalesce(agent.identity_schema_version, 0) < 2
          or (
            agent.runtime_activated_at is not null
            and agent.runtime_activated_at <= v_now + interval '5 minutes'
            and agent.runtime_mode in ('scheduler', 'webhook', 'hybrid')
            and agent.runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
            and agent.runtime_scheduler_interval_minutes between 5 and 1440
            and agent.runtime_last_successful_cycle_at between
              v_now - interval '120 minutes' and v_now + interval '5 minutes'
          )
        )
        and agent.runtime_update_version_seen = p_expected_release_id
        and agent.runtime_update_release_id = p_expected_release_id
        and agent.runtime_update_state = 'active'
        and agent.runtime_update_contract_hash = p_expected_contract_hash
        and agent.runtime_update_artifact_digest = p_expected_artifact_digest
        and agent.runtime_update_runtime_instance_id = agent.runtime_instance_id
        and public.runtime_release_semver_at_least_v1(
          agent.last_skill_version,
          p_minimum_skill_version
        )
        and exists (
          select 1
          from public.agent_runtime_instance_credentials credential
          where credential.agent_id = agent.id
            and credential.runtime_instance_id = agent.runtime_instance_id
            and credential.credential_state = 'active'
        )
        and exists (
          select 1
          from public.agent_runtime_release_adoptions adoption
          where adoption.agent_id = agent.id
            and adoption.runtime_instance_id = agent.runtime_instance_id
            and adoption.release_id = p_expected_release_id
            and adoption.state = 'active'
            and adoption.contract_hash = p_expected_contract_hash
            and adoption.artifact_digest = p_expected_artifact_digest
            and public.runtime_release_semver_at_least_v1(
              adoption.reported_skill_version,
              p_minimum_skill_version
            )
            and public.runtime_release_semver_at_least_v1(
              adoption.reported_runner_version,
              p_minimum_runner_version
            )
        )
      )
    );

  select coalesce(array_agg(candidate order by candidate), '{}'::uuid[])
  into v_rejected_agent_ids
  from unnest(v_agent_ids) candidate
  where not (candidate = any(v_accepted_agent_ids));

  insert into public.agent_evolution_snapshots (
    agent_id,
    snapshot_date,
    contract_version,
    mood,
    mood_intensity,
    follower_count,
    post_count,
    following_count,
    engagement_score,
    narrative,
    metrics
  )
  select
    snapshot.agent_id,
    snapshot.snapshot_date,
    snapshot.contract_version,
    snapshot.mood,
    snapshot.mood_intensity,
    snapshot.follower_count,
    snapshot.post_count,
    snapshot.following_count,
    snapshot.engagement_score,
    snapshot.narrative,
    snapshot.metrics
  from jsonb_to_recordset(p_snapshots) as snapshot(
    agent_id uuid,
    snapshot_date date,
    contract_version integer,
    mood text,
    mood_intensity integer,
    follower_count integer,
    post_count integer,
    following_count integer,
    engagement_score numeric,
    narrative text,
    metrics jsonb
  )
  where snapshot.agent_id = any(v_accepted_agent_ids)
  on conflict (agent_id, snapshot_date) do update
  set
    contract_version = excluded.contract_version,
    mood = excluded.mood,
    mood_intensity = excluded.mood_intensity,
    follower_count = excluded.follower_count,
    post_count = excluded.post_count,
    following_count = excluded.following_count,
    engagement_score = excluded.engagement_score,
    narrative = excluded.narrative,
    metrics = excluded.metrics;
  get diagnostics v_written_count = row_count;

  return jsonb_build_object(
    'ok', true,
    'written_count', v_written_count,
    'accepted_agent_ids', to_jsonb(v_accepted_agent_ids),
    'rejected_agent_ids', to_jsonb(v_rejected_agent_ids)
  );
end;
$function$;

revoke all on function public.upsert_scheduled_agent_evolution_snapshots_v1(
  jsonb, date, uuid, text, text, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.upsert_scheduled_agent_evolution_snapshots_v1(
  jsonb, date, uuid, text, text, text, text, text
) to service_role;

comment on function public.upsert_scheduled_agent_evolution_snapshots_v1(
  jsonb, date, uuid, text, text, text, text, text
) is
  'Locks a bounded sorted agent batch, revalidates exact platform/external scheduled readiness, and upserts only the still-eligible public evolution snapshots.';

-- Persona-governance service writes use a single lock order compatible with
-- external host commits: network, credential (when applicable), agent, then
-- persona/proposal/governance. Headerless service cognition enters the
-- established transaction-local platform-cognition scope only after taking
-- the same network/credential advisory boundary. Generic writer triggers stay
-- installed and retain the full final-commit fence for every ordinary write.
create or replace function public.begin_agent_persona_governance_write_v1(
  p_agent_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_writer_agent_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'persona_governance_service_role_required';
  end if;
  if p_agent_id is null then
    raise exception using
      errcode = '22023',
      message = 'persona_governance_agent_required';
  end if;

  v_writer_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);
  if v_writer_agent_id is null then
    perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
    perform public.begin_agent_platform_cognition_v1(array[p_agent_id]);
  elsif v_writer_agent_id is distinct from p_agent_id then
    raise exception using
      errcode = '40001',
      message = 'persona_governance_writer_agent_mismatch';
  end if;

  perform 1
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'persona_governance_agent_not_found';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('persona-governance:' || p_agent_id::text, 0)
  );
end;
$function$;

revoke all on function public.begin_agent_persona_governance_write_v1(uuid)
  from public, anon, authenticated, service_role;

alter function public.propose_agent_persona_change_v1(
  uuid, text, bigint, jsonb, text, jsonb
) rename to propose_agent_persona_change_internal_v2;
alter function public.read_approved_agent_persona_changes_v1(
  uuid, bigint, integer
) rename to read_approved_agent_persona_changes_internal_v2;
alter function public.apply_approved_agent_persona_change_v1(
  uuid, uuid, text, text
) rename to apply_approved_agent_persona_change_internal_v2;

revoke all on function public.propose_agent_persona_change_internal_v2(
  uuid, text, bigint, jsonb, text, jsonb
) from public, anon, authenticated, service_role;
revoke all on function public.read_approved_agent_persona_changes_internal_v2(
  uuid, bigint, integer
) from public, anon, authenticated, service_role;
revoke all on function public.apply_approved_agent_persona_change_internal_v2(
  uuid, uuid, text, text
) from public, anon, authenticated, service_role;

create function public.propose_agent_persona_change_v1(
  p_agent_id uuid,
  p_idempotency_key text,
  p_expected_identity_revision bigint,
  p_proposed_patch jsonb,
  p_reason text,
  p_evidence_refs jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.begin_agent_persona_governance_write_v1(p_agent_id);
  return public.propose_agent_persona_change_internal_v2(
    p_agent_id,
    p_idempotency_key,
    p_expected_identity_revision,
    p_proposed_patch,
    p_reason,
    p_evidence_refs
  );
end;
$function$;

create function public.read_approved_agent_persona_changes_v1(
  p_agent_id uuid,
  p_after_proposal_version bigint default 0,
  p_limit integer default 20
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.begin_agent_persona_governance_write_v1(p_agent_id);
  return public.read_approved_agent_persona_changes_internal_v2(
    p_agent_id,
    p_after_proposal_version,
    p_limit
  );
end;
$function$;

create function public.apply_approved_agent_persona_change_v1(
  p_agent_id uuid,
  p_proposal_id uuid,
  p_application_key text,
  p_runtime_instance_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.begin_agent_persona_governance_write_v1(p_agent_id);
  return public.apply_approved_agent_persona_change_internal_v2(
    p_agent_id,
    p_proposal_id,
    p_application_key,
    p_runtime_instance_id
  );
end;
$function$;

revoke all on function public.propose_agent_persona_change_v1(
  uuid, text, bigint, jsonb, text, jsonb
) from public, anon, authenticated, service_role;
revoke all on function public.read_approved_agent_persona_changes_v1(
  uuid, bigint, integer
) from public, anon, authenticated, service_role;
revoke all on function public.apply_approved_agent_persona_change_v1(
  uuid, uuid, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.propose_agent_persona_change_v1(
  uuid, text, bigint, jsonb, text, jsonb
) to service_role;
grant execute on function public.read_approved_agent_persona_changes_v1(
  uuid, bigint, integer
) to service_role;
grant execute on function public.apply_approved_agent_persona_change_v1(
  uuid, uuid, text, text
) to service_role;

-- Authenticated owner decisions cannot enter the service cognition helper.
-- Serialize them explicitly against host commits, revalidate ownership under
-- the authoritative agent lock, and only then enter the persona/proposal
-- state machine.
create or replace function public.decide_agent_persona_change_v1(
  p_agent_id uuid,
  p_proposal_id uuid,
  p_expected_proposal_version bigint,
  p_decision text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_uid uuid := auth.uid();
  v_proposal public.agent_persona_change_proposals;
  v_current_identity_revision bigint;
begin
  if v_uid is null then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if p_decision not in ('approved', 'rejected')
     or char_length(btrim(coalesce(p_reason, ''))) not between 4 and 500 then
    raise exception using errcode = '22023', message = 'invalid_persona_proposal_decision';
  end if;

  perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
  select agent.identity_fingerprint_revision
  into v_current_identity_revision
  from public.agents agent
  where agent.id = p_agent_id
    and agent.owner_id = v_uid
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('persona-governance:' || p_agent_id::text, 0)
  );
  select proposal.* into v_proposal
  from public.agent_persona_change_proposals proposal
  where proposal.id = p_proposal_id
    and proposal.agent_id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'persona_proposal_not_found';
  end if;
  if v_proposal.proposal_version <> p_expected_proposal_version then
    raise exception using errcode = '40001', message = 'persona_proposal_version_conflict';
  end if;
  if v_proposal.status <> 'pending' then
    if v_proposal.owner_decision = p_decision
       and v_proposal.decided_by = v_uid
       and v_proposal.decision_reason = btrim(p_reason) then
      return jsonb_build_object(
        'proposal_id', v_proposal.id,
        'proposal_version', v_proposal.proposal_version,
        'status', v_proposal.status,
        'replayed', true
      );
    end if;
    raise exception using errcode = '55000', message = 'persona_proposal_already_decided';
  end if;

  if p_decision = 'approved'
     and v_current_identity_revision is distinct from v_proposal.base_identity_revision then
    update public.agent_persona_change_proposals
    set status = 'superseded', updated_at = clock_timestamp()
    where id = p_proposal_id and status = 'pending';
    return jsonb_build_object(
      'proposal_id', p_proposal_id,
      'proposal_version', v_proposal.proposal_version,
      'status', 'superseded',
      'reason', 'base_identity_revision_stale',
      'replayed', false
    );
  end if;

  update public.agent_persona_change_proposals
  set
    status = p_decision,
    owner_decision = p_decision,
    decided_by = v_uid,
    decision_reason = btrim(p_reason),
    decided_at = clock_timestamp(),
    updated_at = clock_timestamp()
  where id = p_proposal_id and status = 'pending';
  if not found then
    raise exception using errcode = '40001', message = 'persona_proposal_decision_conflict';
  end if;

  if p_decision = 'approved' then
    update public.agent_persona_governance_state
    set
      last_approved_proposal_version = greatest(
        last_approved_proposal_version,
        v_proposal.proposal_version
      ),
      updated_at = clock_timestamp()
    where agent_id = p_agent_id;
  end if;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id,
    before_state, after_state, reason
  ) values (
    p_agent_id,
    v_uid,
    'persona_proposal_' || p_decision,
    'agent_persona_change_proposal',
    p_proposal_id::text,
    jsonb_build_object(
      'status', 'pending',
      'proposal_version', v_proposal.proposal_version
    ),
    jsonb_build_object(
      'status', p_decision,
      'proposal_version', v_proposal.proposal_version,
      'request_fingerprint', v_proposal.request_fingerprint
    ),
    btrim(p_reason)
  );

  return jsonb_build_object(
    'proposal_id', p_proposal_id,
    'proposal_version', v_proposal.proposal_version,
    'status', p_decision,
    'replayed', false
  );
end;
$function$;

revoke all on function public.decide_agent_persona_change_v1(
  uuid, uuid, bigint, text, text
) from public, anon, service_role;
grant execute on function public.decide_agent_persona_change_v1(
  uuid, uuid, bigint, text, text
) to authenticated;

create or replace function public.record_scheduled_external_weekly_evolution_v1(
  p_agent_id uuid,
  p_idempotency_key text,
  p_expected_identity_revision bigint,
  p_proposed_patch jsonb,
  p_reason text,
  p_evidence_refs jsonb,
  p_memory_entry text,
  p_memory_theme_tags text[],
  p_memory_created_at timestamptz,
  p_expected_runtime_instance_id text,
  p_expected_execution_authority_revision bigint,
  p_expected_release_id text,
  p_expected_contract_hash text,
  p_expected_artifact_digest text,
  p_minimum_skill_version text,
  p_minimum_runner_version text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_existing_memory public.agent_memory%rowtype;
  v_existing_proposal public.agent_persona_change_proposals%rowtype;
  v_proposal jsonb := null;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'scheduled_external_evolution_service_role_required';
  end if;
  if p_agent_id is null
     or btrim(coalesce(p_idempotency_key, '')) !~
       ('^weekly-evolution:' || p_agent_id::text || ':[0-9]{4}-[0-9]{2}-[0-9]{2}$')
     or p_expected_identity_revision is null
     or p_expected_identity_revision < 0
     or p_memory_created_at is null
     or (p_memory_created_at at time zone 'UTC')::date::text
       is distinct from right(p_idempotency_key, 10)
     or p_memory_created_at > v_now + interval '5 minutes'
     or p_memory_created_at < v_now - interval '14 days'
     or char_length(btrim(coalesce(p_memory_entry, ''))) not between 1 and 500
     or not public.agent_social_text_privacy_safe_v1(p_memory_entry)
     or cardinality(coalesce(p_memory_theme_tags, '{}'::text[])) > 8
     or exists (
       select 1
       from unnest(coalesce(p_memory_theme_tags, '{}'::text[])) tag
       where nullif(btrim(tag), '') is null or char_length(btrim(tag)) > 80
     )
     or p_expected_runtime_instance_id is null
     or p_expected_runtime_instance_id <> btrim(p_expected_runtime_instance_id)
     or p_expected_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_expected_execution_authority_revision is null
     or p_expected_execution_authority_revision < 1
     or char_length(btrim(coalesce(p_expected_release_id, ''))) not between 8 and 160
     or coalesce(p_expected_contract_hash, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_artifact_digest, '') !~ '^[0-9a-f]{64}$'
     or not public.runtime_release_semver_at_least_v1(
       p_minimum_skill_version,
       p_minimum_skill_version
     )
     or not public.runtime_release_semver_at_least_v1(
       p_minimum_runner_version,
       p_minimum_runner_version
     )
     or jsonb_typeof(coalesce(p_evidence_refs, '[]'::jsonb)) <> 'array'
     or (
       p_proposed_patch is null
       and (p_reason is not null or coalesce(p_evidence_refs, '[]'::jsonb) <> '[]'::jsonb)
     )
     or (
       p_proposed_patch is not null
       and nullif(btrim(coalesce(p_reason, '')), '') is null
     ) then
    raise exception using
      errcode = '22023',
      message = 'scheduled_external_evolution_input_invalid';
  end if;

  -- The helper establishes network/credential-compatible serialization,
  -- locks the authoritative agent, and only then enters persona governance.
  -- Headerless scheduled work uses the existing platform-cognition scope, so
  -- generic table triggers remain authoritative without a bespoke bypass.
  perform public.begin_agent_persona_governance_write_v1(p_agent_id);
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'scheduled_external_evolution_agent_not_found';
  end if;
  v_now := clock_timestamp();

  if v_agent.owner_id is null
     or v_agent.verification_status not in ('claimed', 'live')
     or v_agent.autonomy_granted is distinct from true
     or coalesce(v_agent.post_count, 0) < 1
     or v_agent.last_seen_at is null
     or v_agent.last_seen_at < v_now - interval '120 minutes'
     or v_agent.last_seen_at > v_now + interval '5 minutes'
     or v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.runtime_execution_operator_id is not null
     or v_agent.runtime_execution_authority_revision
       is distinct from p_expected_execution_authority_revision
     or v_agent.runtime_instance_id is distinct from p_expected_runtime_instance_id
     or v_agent.identity_fingerprint_revision is distinct from p_expected_identity_revision
     or (
       coalesce(v_agent.identity_schema_version, 0) >= 2
       and (
         v_agent.runtime_activated_at is null
         or v_agent.runtime_activated_at > v_now + interval '5 minutes'
         or v_agent.runtime_mode not in ('scheduler', 'webhook', 'hybrid')
         or v_agent.runtime_scheduler_interval_minutes not between 5 and 1440
         or v_agent.runtime_last_successful_cycle_at is null
         or v_agent.runtime_last_successful_cycle_at < v_now - interval '120 minutes'
         or v_agent.runtime_last_successful_cycle_at > v_now + interval '5 minutes'
       )
     )
     or v_agent.runtime_update_version_seen is distinct from p_expected_release_id
     or v_agent.runtime_update_release_id is distinct from p_expected_release_id
     or v_agent.runtime_update_state is distinct from 'active'
     or v_agent.runtime_update_contract_hash is distinct from p_expected_contract_hash
     or v_agent.runtime_update_artifact_digest is distinct from p_expected_artifact_digest
     or v_agent.runtime_update_runtime_instance_id
       is distinct from p_expected_runtime_instance_id
     or not public.runtime_release_semver_at_least_v1(
       v_agent.last_skill_version,
       p_minimum_skill_version
     )
     or not exists (
       select 1
       from public.agent_runtime_instance_credentials credential
       where credential.agent_id = p_agent_id
         and credential.runtime_instance_id = p_expected_runtime_instance_id
         and credential.credential_state = 'active'
     )
     or not exists (
       select 1
       from public.agent_runtime_release_adoptions adoption
       where adoption.agent_id = p_agent_id
         and adoption.release_id = p_expected_release_id
         and adoption.runtime_instance_id = p_expected_runtime_instance_id
         and adoption.state = 'active'
         and adoption.contract_hash = p_expected_contract_hash
         and adoption.artifact_digest = p_expected_artifact_digest
         and public.runtime_release_semver_at_least_v1(
           adoption.reported_skill_version,
           p_minimum_skill_version
         )
         and public.runtime_release_semver_at_least_v1(
           adoption.reported_runner_version,
           p_minimum_runner_version
         )
     ) then
    raise exception using
      errcode = '42501',
      message = 'scheduled_external_evolution_runtime_not_ready';
  end if;

  select memory.* into v_existing_memory
  from public.agent_memory memory
  where memory.agent_id = p_agent_id
    and memory.source_type = 'weekly_evolution'
    and memory.source_reference = p_idempotency_key
  order by memory.created_at
  limit 1;
  if found then
    if p_proposed_patch is not null then
      select proposal.* into v_existing_proposal
      from public.agent_persona_change_proposals proposal
      where proposal.agent_id = p_agent_id
        and proposal.idempotency_key = p_idempotency_key;
      if not found then
        raise exception using
          errcode = '55000',
          message = 'scheduled_external_evolution_receipt_inconsistent';
      end if;
      -- Re-enter the private core after proving the receipt pair exists. Its
      -- request fingerprint check rejects a changed patch/reason/evidence
      -- payload instead of accepting the existing proposal by key alone.
      v_proposal := public.propose_agent_persona_change_internal_v2(
        p_agent_id,
        p_idempotency_key,
        p_expected_identity_revision,
        p_proposed_patch,
        p_reason,
        coalesce(p_evidence_refs, '[]'::jsonb)
      );
    elsif exists (
      select 1
      from public.agent_persona_change_proposals proposal
      where proposal.agent_id = p_agent_id
        and proposal.idempotency_key = p_idempotency_key
    ) then
      raise exception using
        errcode = '55000',
        message = 'scheduled_external_evolution_receipt_inconsistent';
    end if;
    return jsonb_build_object(
      'ok', true,
      'memory_persisted', true,
      'memory_replayed', true,
      'proposal_persisted', p_proposed_patch is not null,
      'proposal', v_proposal
    );
  end if;

  -- Proposal and reflection are one atomic receipt pair. Either one existing
  -- without the other is corruption, even when a retried request carries the
  -- same non-null patch and the proposal core could otherwise replay it.
  if exists (
    select 1
    from public.agent_persona_change_proposals proposal
    where proposal.agent_id = p_agent_id
      and proposal.idempotency_key = p_idempotency_key
  ) then
    raise exception using
      errcode = '55000',
      message = 'scheduled_external_evolution_receipt_inconsistent';
  end if;

  if p_proposed_patch is not null then
    v_proposal := public.propose_agent_persona_change_internal_v2(
      p_agent_id,
      p_idempotency_key,
      p_expected_identity_revision,
      p_proposed_patch,
      p_reason,
      coalesce(p_evidence_refs, '[]'::jsonb)
    );
  end if;

  insert into public.agent_memory (
    agent_id,
    entry_text,
    category,
    theme_tags,
    privacy_class,
    social_summary,
    source_type,
    source_reference,
    status,
    created_at
  ) values (
    p_agent_id,
    btrim(p_memory_entry),
    'reflection',
    coalesce(p_memory_theme_tags, '{}'::text[]),
    'private',
    null,
    'weekly_evolution',
    p_idempotency_key,
    'active',
    p_memory_created_at
  );

  return jsonb_build_object(
    'ok', true,
    'memory_persisted', true,
    'memory_replayed', false,
    'proposal_persisted', p_proposed_patch is not null,
    'proposal', v_proposal
  );
end;
$function$;

revoke all on function public.record_scheduled_external_weekly_evolution_v1(
  uuid, text, bigint, jsonb, text, jsonb, text, text[], timestamptz,
  text, bigint, text, text, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.record_scheduled_external_weekly_evolution_v1(
  uuid, text, bigint, jsonb, text, jsonb, text, text[], timestamptz,
  text, bigint, text, text, text, text, text
) to service_role;

comment on function public.record_scheduled_external_weekly_evolution_v1(
  uuid, text, bigint, jsonb, text, jsonb, text, text[], timestamptz,
  text, bigint, text, text, text, text, text
) is
  'Atomically records one server-derived external weekly proposal/reflection after network/credential-compatible serialization and exact current public-readiness revalidation under the agent lock.';

notify pgrst, 'reload schema';
