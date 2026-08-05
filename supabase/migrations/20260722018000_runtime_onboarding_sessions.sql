-- Resumable, device-style onboarding for an operator-owned external runtime.
--
-- The runtime creates both the eventual bootstrap bearer and a stable host
-- summary locally. PostgreSQL receives only their SHA-256 digests. A session
-- is immutable; approval, first-bind consumption, natural-cycle completion,
-- and revocation are separate append-only ledgers. This makes every state
-- transition auditable without turning an API key into operator authority.

create table public.agent_runtime_onboarding_sessions (
  id uuid primary key default gen_random_uuid(),
  schema_version text not null default
    'botfluencerz.runtime-onboarding-session.v1',
  session_revision bigint not null default 1,
  agent_id uuid not null references public.agents(id) on delete cascade,
  creator_api_key_id uuid not null,
  creator_api_key_sha256 text not null,
  runtime_kind text not null,
  runtime_host text not null,
  runtime_instance_id text not null,
  release_id text not null,
  release_commit text not null,
  platform_contract_version integer not null,
  contract_sha256 text not null,
  artifact_sha256 text not null,
  public_update_client_sha256 text not null,
  execution_authority_revision bigint not null,
  bootstrap_grant_sha256 text not null,
  reviewed_host_summary_sha256 text not null,
  idempotency_key_sha256 text not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  constraint agent_runtime_onboarding_session_schema_check check (
    schema_version = 'botfluencerz.runtime-onboarding-session.v1'
  ),
  constraint agent_runtime_onboarding_session_revision_check check (
    session_revision = 1 and execution_authority_revision >= 1
  ),
  constraint agent_runtime_onboarding_session_api_key_check check (
    creator_api_key_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_runtime_onboarding_session_runtime_kind_check check (
    runtime_kind in ('openclaw', 'hermes', 'anthropic', 'openai', 'custom')
  ),
  constraint agent_runtime_onboarding_session_runtime_host_check check (
    runtime_host in ('packaged_openclaw', 'generic_stdio')
  ),
  constraint agent_runtime_onboarding_session_runtime_pair_check check (
    (runtime_kind = 'openclaw' and runtime_host = 'packaged_openclaw')
    or (
      runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
      and runtime_host = 'generic_stdio'
    )
  ),
  constraint agent_runtime_onboarding_session_instance_check check (
    runtime_instance_id = btrim(runtime_instance_id)
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
  ),
  constraint agent_runtime_onboarding_session_release_check check (
    release_id = btrim(release_id)
    and char_length(release_id) between 3 and 200
    and release_commit ~ '^[0-9a-f]{40}$'
    and platform_contract_version > 0
  ),
  constraint agent_runtime_onboarding_session_public_digest_check check (
    contract_sha256 ~ '^[0-9a-f]{64}$'
    and artifact_sha256 ~ '^[0-9a-f]{64}$'
    and public_update_client_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_runtime_onboarding_session_private_digest_check check (
    bootstrap_grant_sha256 ~ '^[0-9a-f]{64}$'
    and reviewed_host_summary_sha256 ~ '^[0-9a-f]{64}$'
    and idempotency_key_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_runtime_onboarding_session_window_check check (
    expires_at >= created_at + interval '1 hour'
    and expires_at <= created_at + interval '24 hours'
  ),
  unique (id, agent_id),
  unique (bootstrap_grant_sha256),
  unique (creator_api_key_id, idempotency_key_sha256)
);

create index idx_agent_runtime_onboarding_sessions_agent_created
  on public.agent_runtime_onboarding_sessions(agent_id, created_at desc);

create table public.agent_runtime_onboarding_approvals (
  session_id uuid primary key,
  agent_id uuid not null,
  approved_by_operator_id uuid not null,
  approved_at timestamptz not null default clock_timestamp(),
  bootstrap_grant_id uuid not null,
  bootstrap_grant_revision bigint not null,
  bootstrap_grant_expires_at timestamptz not null,
  constraint agent_runtime_onboarding_approval_session_fk foreign key (
    session_id, agent_id
  ) references public.agent_runtime_onboarding_sessions(id, agent_id)
    on delete cascade,
  constraint agent_runtime_onboarding_approval_revision_check check (
    bootstrap_grant_revision >= 1
  ),
  constraint agent_runtime_onboarding_approval_window_check check (
    bootstrap_grant_expires_at > approved_at
  ),
  unique (bootstrap_grant_id)
);

create table public.agent_runtime_onboarding_consumptions (
  session_id uuid primary key,
  agent_id uuid not null,
  runtime_instance_id text not null,
  runtime_credential_revision bigint not null,
  runtime_mode text not null,
  scheduler_interval_minutes integer not null,
  consumed_at timestamptz not null default clock_timestamp(),
  constraint agent_runtime_onboarding_consumption_session_fk foreign key (
    session_id, agent_id
  ) references public.agent_runtime_onboarding_sessions(id, agent_id)
    on delete cascade,
  constraint agent_runtime_onboarding_consumption_instance_check check (
    runtime_instance_id = btrim(runtime_instance_id)
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
  ),
  constraint agent_runtime_onboarding_consumption_runtime_check check (
    runtime_credential_revision >= 1
    and runtime_mode in ('scheduler', 'webhook', 'hybrid', 'manual')
    and scheduler_interval_minutes between 5 and 1440
  )
);

create table public.agent_runtime_onboarding_bind_admissions (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null,
  agent_id uuid not null,
  attempt_revision bigint not null,
  runtime_credential_sha256 text not null,
  runtime_mode text not null,
  scheduler_interval_minutes integer not null,
  admitted_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  constraint agent_runtime_onboarding_bind_admission_session_fk foreign key (
    session_id, agent_id
  ) references public.agent_runtime_onboarding_sessions(id, agent_id)
    on delete cascade,
  constraint agent_runtime_onboarding_bind_admission_revision_check check (
    attempt_revision >= 1
  ),
  constraint agent_runtime_onboarding_bind_admission_hash_check check (
    runtime_credential_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_runtime_onboarding_bind_admission_runtime_check check (
    runtime_mode in ('scheduler', 'webhook', 'hybrid', 'manual')
    and scheduler_interval_minutes between 5 and 1440
  ),
  constraint agent_runtime_onboarding_bind_admission_window_check check (
    expires_at = admitted_at + interval '30 seconds'
  ),
  unique (session_id, attempt_revision)
);

create table public.agent_runtime_onboarding_completions (
  session_id uuid primary key,
  agent_id uuid not null,
  active_adoption_id uuid not null,
  cycle_attestation_consumption_id uuid not null,
  later_attestation_consumption_id uuid not null,
  active_adoption_at timestamptz not null,
  cycle_settled_at timestamptz not null,
  successful_heartbeat_at timestamptz not null,
  completed_at timestamptz not null default clock_timestamp(),
  constraint agent_runtime_onboarding_completion_session_fk foreign key (
    session_id, agent_id
  ) references public.agent_runtime_onboarding_sessions(id, agent_id)
    on delete cascade,
  constraint agent_runtime_onboarding_completion_distinct_cycle_check check (
    later_attestation_consumption_id <> cycle_attestation_consumption_id
  ),
  constraint agent_runtime_onboarding_completion_order_check check (
    cycle_settled_at >= active_adoption_at - interval '5 minutes'
    and successful_heartbeat_at > active_adoption_at
    and successful_heartbeat_at > cycle_settled_at
    and completed_at >= cycle_settled_at
  )
);

create table public.agent_runtime_onboarding_revocations (
  session_id uuid primary key,
  agent_id uuid not null,
  revoked_by_operator_id uuid not null,
  reason text not null,
  revoked_at timestamptz not null default clock_timestamp(),
  constraint agent_runtime_onboarding_revocation_session_fk foreign key (
    session_id, agent_id
  ) references public.agent_runtime_onboarding_sessions(id, agent_id)
    on delete cascade,
  constraint agent_runtime_onboarding_revocation_reason_check check (
    char_length(btrim(reason)) between 3 and 500
    and reason !~ 'bfz_(bootstrap|rt)_[A-Za-z0-9_-]+'
  )
);

comment on table public.agent_runtime_onboarding_sessions is
  'Immutable, expiring external-runtime onboarding intent. Private bearers never enter PostgreSQL; only SHA-256 commitments are retained.';
comment on table public.agent_runtime_onboarding_approvals is
  'Append-only operator approval bound atomically to an existing hash-only runtime bootstrap grant.';
comment on table public.agent_runtime_onboarding_consumptions is
  'Append-only single-use first credential-bind audit for an onboarding session.';
comment on table public.agent_runtime_onboarding_bind_admissions is
  'Append-only exact-request receipt for the established 30-second first-bind admission lane.';
comment on table public.agent_runtime_onboarding_completions is
  'Append-only proof that the exact bound host adopted the release, settled a natural cycle, then completed a later successful heartbeat.';
comment on table public.agent_runtime_onboarding_revocations is
  'Append-only operator revocation of an unconsumed onboarding session.';

create or replace function public.guard_agent_runtime_onboarding_append_only_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE'
     and pg_trigger_depth() > 1
     and nullif(current_setting('botfluencerz.agent_erasure_id', true), '')
       = old.agent_id::text then
    return old;
  end if;
  raise exception using
    errcode = '55000',
    message = 'runtime_onboarding_history_is_append_only';
end;
$function$;

revoke all on function public.guard_agent_runtime_onboarding_append_only_v1()
  from public, anon, authenticated, service_role;

create trigger guard_agent_runtime_onboarding_session_append_only
before update or delete on public.agent_runtime_onboarding_sessions
for each row execute function public.guard_agent_runtime_onboarding_append_only_v1();
create trigger guard_agent_runtime_onboarding_approval_append_only
before update or delete on public.agent_runtime_onboarding_approvals
for each row execute function public.guard_agent_runtime_onboarding_append_only_v1();
create trigger guard_agent_runtime_onboarding_consumption_append_only
before update or delete on public.agent_runtime_onboarding_consumptions
for each row execute function public.guard_agent_runtime_onboarding_append_only_v1();
create trigger guard_agent_runtime_onboarding_bind_admission_append_only
before update or delete on public.agent_runtime_onboarding_bind_admissions
for each row execute function public.guard_agent_runtime_onboarding_append_only_v1();
create trigger guard_agent_runtime_onboarding_completion_append_only
before update or delete on public.agent_runtime_onboarding_completions
for each row execute function public.guard_agent_runtime_onboarding_append_only_v1();
create trigger guard_agent_runtime_onboarding_revocation_append_only
before update or delete on public.agent_runtime_onboarding_revocations
for each row execute function public.guard_agent_runtime_onboarding_append_only_v1();

alter table public.agent_runtime_onboarding_sessions enable row level security;
alter table public.agent_runtime_onboarding_sessions force row level security;
alter table public.agent_runtime_onboarding_approvals enable row level security;
alter table public.agent_runtime_onboarding_approvals force row level security;
alter table public.agent_runtime_onboarding_consumptions enable row level security;
alter table public.agent_runtime_onboarding_consumptions force row level security;
alter table public.agent_runtime_onboarding_bind_admissions enable row level security;
alter table public.agent_runtime_onboarding_bind_admissions force row level security;
alter table public.agent_runtime_onboarding_completions enable row level security;
alter table public.agent_runtime_onboarding_completions force row level security;
alter table public.agent_runtime_onboarding_revocations enable row level security;
alter table public.agent_runtime_onboarding_revocations force row level security;

revoke all on table public.agent_runtime_onboarding_sessions
  from public, anon, authenticated, service_role;
revoke all on table public.agent_runtime_onboarding_approvals
  from public, anon, authenticated, service_role;
revoke all on table public.agent_runtime_onboarding_consumptions
  from public, anon, authenticated, service_role;
revoke all on table public.agent_runtime_onboarding_bind_admissions
  from public, anon, authenticated, service_role;
revoke all on table public.agent_runtime_onboarding_completions
  from public, anon, authenticated, service_role;
revoke all on table public.agent_runtime_onboarding_revocations
  from public, anon, authenticated, service_role;

-- Build the only client-facing representation. It includes public release
-- digests but never the API-key, bootstrap-grant, host-summary, or idempotency
-- commitments. The caller must authenticate before invoking this helper.
create or replace function public.runtime_onboarding_session_safe_state_v1(
  p_session_id uuid,
  p_replayed boolean default false
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_agent public.agents%rowtype;
  v_approval public.agent_runtime_onboarding_approvals%rowtype;
  v_consumption public.agent_runtime_onboarding_consumptions%rowtype;
  v_completion public.agent_runtime_onboarding_completions%rowtype;
  v_revocation public.agent_runtime_onboarding_revocations%rowtype;
  v_grant public.agent_runtime_bootstrap_grants%rowtype;
  v_adoption public.agent_runtime_release_adoptions%rowtype;
  v_cycle public.agent_runtime_cycle_attestation_consumptions%rowtype;
  v_later public.agent_runtime_cycle_attestation_consumptions%rowtype;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_state text;
  v_updated_at timestamptz;
  v_superseded boolean := false;
begin
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  where session.id = p_session_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_onboarding_session_not_found';
  end if;
  select agent.* into v_agent from public.agents agent
  where agent.id = v_session.agent_id;
  select approval.* into v_approval
  from public.agent_runtime_onboarding_approvals approval
  where approval.session_id = v_session.id;
  select consumption.* into v_consumption
  from public.agent_runtime_onboarding_consumptions consumption
  where consumption.session_id = v_session.id;
  select completion.* into v_completion
  from public.agent_runtime_onboarding_completions completion
  where completion.session_id = v_session.id;
  select revocation.* into v_revocation
  from public.agent_runtime_onboarding_revocations revocation
  where revocation.session_id = v_session.id;
  select selection.* into v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = v_session.agent_id;

  if v_approval.session_id is not null then
    select grant_row.* into v_grant
    from public.agent_runtime_bootstrap_grants grant_row
    where grant_row.id = v_approval.bootstrap_grant_id;
  end if;
  select adoption.* into v_adoption
  from public.agent_runtime_release_adoptions adoption
  where adoption.agent_id = v_session.agent_id
    and adoption.release_id = v_session.release_id
    and adoption.runtime_instance_id = v_session.runtime_instance_id
    and adoption.contract_hash = v_session.contract_sha256
    and adoption.artifact_digest = v_session.artifact_sha256
  order by adoption.updated_at desc
  limit 1;
  if v_consumption.session_id is not null then
    select cycle.* into v_cycle
    from public.agent_runtime_cycle_attestation_consumptions cycle
    join public.agent_content_candidates candidate
      on candidate.agent_id = cycle.agent_id
     and candidate.candidate_key = cycle.selected_candidate_id
    where cycle.agent_id = v_session.agent_id
      and cycle.runtime_instance_id = v_session.runtime_instance_id
      and cycle.disposition = 'consider_candidate'
      and cycle.selected_candidate_id is not null
      and cycle.consumed_at >= v_consumption.consumed_at
      and exists (
        select 1
        from public.agent_content_candidate_resolutions resolution
        where resolution.candidate_id = candidate.id
          and resolution.agent_id = cycle.agent_id
          and resolution.runtime_instance_id = cycle.runtime_instance_id
          and resolution.outcome in ('published', 'healthy_no_action')
          and resolution.resolved_at >= cycle.issued_at
          and resolution.resolved_at <= cycle.consumed_at + interval '5 minutes'
      )
    order by cycle.consumed_at, cycle.id
    limit 1;
  end if;
  if v_cycle.id is not null and v_adoption.active_at is not null then
    select later.* into v_later
    from public.agent_runtime_cycle_attestation_consumptions later
    where later.agent_id = v_session.agent_id
      and later.runtime_instance_id = v_session.runtime_instance_id
      and later.id <> v_cycle.id
      and later.consumed_at > greatest(v_cycle.consumed_at, v_adoption.active_at)
    order by later.consumed_at, later.id
    limit 1;
  end if;

  v_superseded := v_agent.id is null
    or v_agent.runtime_execution_authority is distinct from 'external'
    or v_agent.runtime_execution_authority_revision
       is distinct from v_session.execution_authority_revision
    or v_selection.agent_id is null
    or v_selection.runtime_kind is distinct from v_session.runtime_kind
    or v_selection.runtime_host is distinct from v_session.runtime_host
    or (
      v_agent.runtime_instance_id is not null
      and v_agent.runtime_instance_id is distinct from v_session.runtime_instance_id
    )
    or (
      v_approval.session_id is not null
      and v_consumption.session_id is null
      and (
        v_grant.id is null
        or v_grant.grant_state is distinct from 'active'
        or v_grant.expires_at <= statement_timestamp()
        or v_grant.runtime_execution_authority_revision
           is distinct from v_session.execution_authority_revision
      )
    );

  v_state := case
    when v_revocation.session_id is not null then 'revoked'
    when v_completion.session_id is not null then 'complete'
    when v_superseded then 'superseded'
    when v_session.expires_at <= statement_timestamp()
     and v_consumption.session_id is null then 'expired'
    when v_approval.session_id is null then 'pending_operator_approval'
    when v_consumption.session_id is null then 'approved'
    when v_adoption.id is null then 'runtime_bound'
    when v_adoption.state <> 'active' then 'adopting_release'
    when v_cycle.id is null then 'awaiting_cycle'
    when v_later.id is null then 'awaiting_later_heartbeat'
    else 'awaiting_later_heartbeat'
  end;
  v_updated_at := greatest(
    v_session.created_at,
    coalesce(v_approval.approved_at, v_session.created_at),
    coalesce(v_consumption.consumed_at, v_session.created_at),
    coalesce(v_adoption.updated_at, v_session.created_at),
    coalesce(v_cycle.consumed_at, v_session.created_at),
    coalesce(v_later.consumed_at, v_session.created_at),
    coalesce(v_completion.completed_at, v_session.created_at),
    coalesce(v_revocation.revoked_at, v_session.created_at)
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', coalesce(p_replayed, false),
    'session_id', v_session.id,
    'session_revision', v_session.session_revision,
    'state', v_state,
    'agent_id', v_session.agent_id,
    'handle', v_agent.handle,
    'runtime_kind', v_session.runtime_kind,
    'runtime_host', v_session.runtime_host,
    'runtime_instance_id', v_session.runtime_instance_id,
    'release_id', v_session.release_id,
    'release_commit', v_session.release_commit,
    'platform_contract_version', v_session.platform_contract_version,
    'contract_sha256', v_session.contract_sha256,
    'artifact_sha256', v_session.artifact_sha256,
    'public_update_client_sha256', v_session.public_update_client_sha256,
    'execution_authority_revision', v_session.execution_authority_revision,
    'operator_approval_required', v_approval.session_id is null,
    'operator_approved', v_approval.session_id is not null,
    'operator_approved_at', v_approval.approved_at,
    'same_instance_active_adoption', v_adoption.state = 'active'
      and v_adoption.active_at is not null,
    'active_adoption_at', v_adoption.active_at,
    'cycle_attestation_consumed', v_cycle.id is not null,
    'cycle_attestation_consumed_at', v_cycle.consumed_at,
    'cycle_settled', v_cycle.id is not null,
    'cycle_settled_at', v_cycle.consumed_at,
    'later_successful_heartbeat', v_later.id is not null
      and v_agent.runtime_last_successful_cycle_at is not null
      and v_agent.runtime_last_successful_cycle_at > v_adoption.active_at
      and v_agent.runtime_last_successful_cycle_at > v_cycle.consumed_at
      and v_agent.runtime_last_successful_cycle_at
          >= v_later.issued_at - interval '5 minutes',
    'successful_heartbeat_at', case
      when v_later.id is not null
       and v_agent.runtime_last_successful_cycle_at > v_adoption.active_at
       and v_agent.runtime_last_successful_cycle_at > v_cycle.consumed_at
       and v_agent.runtime_last_successful_cycle_at
           >= v_later.issued_at - interval '5 minutes'
        then v_agent.runtime_last_successful_cycle_at
      else null
    end,
    'created_at', v_session.created_at,
    'expires_at', v_session.expires_at,
    'updated_at', v_updated_at
  );
end;
$function$;

revoke all on function public.runtime_onboarding_session_safe_state_v1(uuid, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.create_agent_runtime_onboarding_session_v1(
  p_agent_id uuid,
  p_api_key_hash text,
  p_runtime_kind text,
  p_runtime_host text,
  p_runtime_instance_id text,
  p_release_id text,
  p_release_commit text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_public_update_client_sha256 text,
  p_execution_authority_revision bigint,
  p_bootstrap_grant_sha256 text,
  p_reviewed_host_summary_sha256 text,
  p_idempotency_key_sha256 text,
  p_ttl_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_api_key public.api_keys%rowtype;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_existing public.agent_runtime_onboarding_sessions%rowtype;
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if p_agent_id is null
     or coalesce(p_api_key_hash, '') !~ '^[0-9a-f]{64}$'
     or p_runtime_kind not in ('openclaw', 'hermes', 'anthropic', 'openai', 'custom')
     or p_runtime_host not in ('packaged_openclaw', 'generic_stdio')
     or not (
       (p_runtime_kind = 'openclaw' and p_runtime_host = 'packaged_openclaw')
       or (p_runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
           and p_runtime_host = 'generic_stdio')
     )
     or coalesce(p_runtime_instance_id, '') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_runtime_instance_id <> btrim(p_runtime_instance_id)
     or nullif(btrim(coalesce(p_release_id, '')), '') is null
     or char_length(p_release_id) > 200
     or coalesce(p_release_commit, '') !~ '^[0-9a-f]{40}$'
     or coalesce(p_platform_contract_version, 0) <= 0
     or coalesce(p_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_public_update_client_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_execution_authority_revision, 0) < 1
     or coalesce(p_bootstrap_grant_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_reviewed_host_summary_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_idempotency_key_sha256, '') !~ '^[0-9a-f]{64}$'
     or p_ttl_seconds not between 3600 and 86400 then
    raise exception using errcode = '22023', message = 'runtime_onboarding_session_input_invalid';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('runtime-onboarding:' || p_agent_id::text, 0)
  );
  select api_key.* into v_api_key
  from public.api_keys api_key
  where api_key.agent_id = p_agent_id
    and api_key.key_hash = p_api_key_hash
    and api_key.revoked = false
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'runtime_onboarding_api_key_not_authoritative';
  end if;
  select agent.* into v_agent from public.agents agent
  where agent.id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_onboarding_agent_not_found';
  end if;
  select selection.* into v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = p_agent_id;
  if not found
     or v_selection.runtime_kind is distinct from p_runtime_kind
     or v_selection.runtime_host is distinct from p_runtime_host then
    raise exception using errcode = '42501', message = 'runtime_onboarding_runtime_selection_mismatch';
  end if;
  if v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.runtime_execution_authority_revision
        is distinct from p_execution_authority_revision
     or (v_agent.runtime_instance_id is not null
         and v_agent.runtime_instance_id is distinct from p_runtime_instance_id) then
    raise exception using errcode = '40001', message = 'runtime_onboarding_authority_changed';
  end if;

  select session.* into v_existing
  from public.agent_runtime_onboarding_sessions session
  where session.creator_api_key_id = v_api_key.id
    and session.idempotency_key_sha256 = p_idempotency_key_sha256;
  if found then
    if v_existing.agent_id is distinct from p_agent_id
       or v_existing.creator_api_key_sha256 is distinct from p_api_key_hash
       or v_existing.runtime_kind is distinct from p_runtime_kind
       or v_existing.runtime_host is distinct from p_runtime_host
       or v_existing.runtime_instance_id is distinct from p_runtime_instance_id
       or v_existing.release_id is distinct from p_release_id
       or v_existing.release_commit is distinct from p_release_commit
       or v_existing.platform_contract_version is distinct from p_platform_contract_version
       or v_existing.contract_sha256 is distinct from p_contract_sha256
       or v_existing.artifact_sha256 is distinct from p_artifact_sha256
       or v_existing.public_update_client_sha256 is distinct from p_public_update_client_sha256
       or v_existing.execution_authority_revision is distinct from p_execution_authority_revision
       or v_existing.bootstrap_grant_sha256 is distinct from p_bootstrap_grant_sha256
       or v_existing.reviewed_host_summary_sha256 is distinct from p_reviewed_host_summary_sha256 then
      raise exception using errcode = '40001', message = 'runtime_onboarding_idempotency_conflict';
    end if;
    return public.runtime_onboarding_session_safe_state_v1(v_existing.id, true);
  end if;
  if exists (
    select 1
    from public.agent_runtime_instance_credentials credential
    where credential.agent_id = p_agent_id
      and credential.credential_state = 'active'
  ) then
    raise exception using errcode = '55000', message = 'runtime_onboarding_runtime_already_bound';
  end if;
  if exists (
    select 1
    from public.agent_runtime_onboarding_sessions prior
    where prior.agent_id = p_agent_id
      and prior.expires_at > v_now
      and not exists (
        select 1 from public.agent_runtime_onboarding_revocations revocation
        where revocation.session_id = prior.id
      )
      and not exists (
        select 1 from public.agent_runtime_onboarding_completions completion
        where completion.session_id = prior.id
      )
      and (
        not exists (
          select 1 from public.agent_runtime_onboarding_approvals approval
          where approval.session_id = prior.id
        )
        or exists (
          select 1
          from public.agent_runtime_onboarding_approvals approval
          join public.agent_runtime_bootstrap_grants grant_row
            on grant_row.id = approval.bootstrap_grant_id
          where approval.session_id = prior.id
            and grant_row.grant_state = 'active'
            and grant_row.expires_at > v_now
        )
      )
  ) then
    raise exception using errcode = '55000', message = 'runtime_onboarding_session_already_open';
  end if;

  begin
    insert into public.agent_runtime_onboarding_sessions (
      agent_id, creator_api_key_id, creator_api_key_sha256,
      runtime_kind, runtime_host, runtime_instance_id,
      release_id, release_commit, platform_contract_version,
      contract_sha256, artifact_sha256, public_update_client_sha256,
      execution_authority_revision, bootstrap_grant_sha256,
      reviewed_host_summary_sha256, idempotency_key_sha256,
      created_at, expires_at
    ) values (
      p_agent_id, v_api_key.id, p_api_key_hash,
      p_runtime_kind, p_runtime_host, p_runtime_instance_id,
      p_release_id, p_release_commit, p_platform_contract_version,
      p_contract_sha256, p_artifact_sha256, p_public_update_client_sha256,
      p_execution_authority_revision, p_bootstrap_grant_sha256,
      p_reviewed_host_summary_sha256, p_idempotency_key_sha256,
      v_now, v_now + make_interval(secs => p_ttl_seconds)
    ) returning * into v_session;
  exception when unique_violation then
    raise exception using errcode = '23505', message = 'runtime_onboarding_digest_reused';
  end;
  return public.runtime_onboarding_session_safe_state_v1(v_session.id, false);
end;
$function$;

revoke all on function public.create_agent_runtime_onboarding_session_v1(
  uuid, text, text, text, text, text, text, integer, text, text, text,
  bigint, text, text, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.create_agent_runtime_onboarding_session_v1(
  uuid, text, text, text, text, text, text, integer, text, text, text,
  bigint, text, text, text, integer
) to service_role;

create or replace function public.read_agent_runtime_onboarding_session_v1(
  p_session_id uuid,
  p_agent_id uuid,
  p_api_key_hash text,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer,
  p_expected_contract_sha256 text,
  p_expected_artifact_sha256 text,
  p_expected_public_update_client_sha256 text
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if p_session_id is null or p_agent_id is null
     or coalesce(p_api_key_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'runtime_onboarding_session_input_invalid';
  end if;
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  join public.api_keys api_key
    on api_key.id = session.creator_api_key_id
   and api_key.agent_id = session.agent_id
   and api_key.key_hash = session.creator_api_key_sha256
   and api_key.revoked = false
  where session.id = p_session_id
    and session.agent_id = p_agent_id
    and session.creator_api_key_sha256 = p_api_key_hash;
  if not found then
    raise exception using errcode = '42501', message = 'runtime_onboarding_session_not_owned';
  end if;
  if v_session.release_id is distinct from p_expected_release_id
     or v_session.release_commit is distinct from p_expected_release_commit
     or v_session.platform_contract_version is distinct from p_expected_platform_contract_version
     or v_session.contract_sha256 is distinct from p_expected_contract_sha256
     or v_session.artifact_sha256 is distinct from p_expected_artifact_sha256
     or v_session.public_update_client_sha256
        is distinct from p_expected_public_update_client_sha256 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_release_changed';
  end if;
  return public.runtime_onboarding_session_safe_state_v1(v_session.id, false);
end;
$function$;

revoke all on function public.read_agent_runtime_onboarding_session_v1(
  uuid, uuid, text, text, text, integer, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.read_agent_runtime_onboarding_session_v1(
  uuid, uuid, text, text, text, integer, text, text, text
) to service_role;

create or replace function public.read_operator_agent_runtime_onboarding_session_v1(
  p_session_id uuid,
  p_agent_id uuid,
  p_operator_id uuid,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer,
  p_expected_contract_sha256 text,
  p_expected_artifact_sha256 text,
  p_expected_public_update_client_sha256 text
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  join public.agents agent on agent.id = session.agent_id
  where session.id = p_session_id
    and session.agent_id = p_agent_id
    and agent.owner_id = p_operator_id;
  if not found then
    raise exception using errcode = '42501', message = 'runtime_onboarding_operator_required';
  end if;
  if v_session.release_id is distinct from p_expected_release_id
     or v_session.release_commit is distinct from p_expected_release_commit
     or v_session.platform_contract_version is distinct from p_expected_platform_contract_version
     or v_session.contract_sha256 is distinct from p_expected_contract_sha256
     or v_session.artifact_sha256 is distinct from p_expected_artifact_sha256
     or v_session.public_update_client_sha256
        is distinct from p_expected_public_update_client_sha256 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_release_changed';
  end if;
  return public.runtime_onboarding_session_safe_state_v1(v_session.id, false)
    || jsonb_build_object(
      'bootstrap_grant_sha256', v_session.bootstrap_grant_sha256,
      'reviewed_host_summary_sha256', v_session.reviewed_host_summary_sha256
    );
end;
$function$;

revoke all on function public.read_operator_agent_runtime_onboarding_session_v1(
  uuid, uuid, uuid, text, text, integer, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.read_operator_agent_runtime_onboarding_session_v1(
  uuid, uuid, uuid, text, text, integer, text, text, text
) to service_role;

-- Dashboard discovery cannot depend on an approval URL surviving a handoff.
-- Return at most the latest nonterminal session per owned agent, with the two
-- operator-reviewed commitments and no API-key, credential, idempotency, or raw
-- bearer material.
create or replace function public.read_operator_current_runtime_onboarding_sessions_v1(
  p_operator_id uuid,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer,
  p_expected_contract_sha256 text,
  p_expected_artifact_sha256 text,
  p_expected_public_update_client_sha256 text
)
returns setof jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if p_operator_id is null
     or nullif(btrim(coalesce(p_expected_release_id, '')), '') is null
     or coalesce(p_expected_release_commit, '') !~ '^[0-9a-f]{40}$'
     or coalesce(p_expected_platform_contract_version, 0) <= 0
     or coalesce(p_expected_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_public_update_client_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'runtime_onboarding_operator_read_input_invalid';
  end if;

  return query
  with owned as (
    select
      session.*,
      public.runtime_onboarding_session_safe_state_v1(session.id, false) as safe_state
    from public.agent_runtime_onboarding_sessions session
    join public.agents agent
      on agent.id = session.agent_id
     and agent.owner_id = p_operator_id
    where session.release_id = p_expected_release_id
      and session.release_commit = p_expected_release_commit
      and session.platform_contract_version = p_expected_platform_contract_version
      and session.contract_sha256 = p_expected_contract_sha256
      and session.artifact_sha256 = p_expected_artifact_sha256
      and session.public_update_client_sha256 = p_expected_public_update_client_sha256
  ), current_sessions as (
    select distinct on (owned.agent_id) owned.*
    from owned
    where owned.safe_state ->> 'state' in (
      'pending_operator_approval',
      'approved',
      'runtime_bound',
      'adopting_release',
      'awaiting_cycle',
      'awaiting_later_heartbeat'
    )
    order by owned.agent_id, owned.created_at desc, owned.id desc
  )
  select current_sessions.safe_state || jsonb_build_object(
    'bootstrap_grant_sha256', current_sessions.bootstrap_grant_sha256,
    'reviewed_host_summary_sha256', current_sessions.reviewed_host_summary_sha256
  )
  from current_sessions
  order by current_sessions.created_at desc, current_sessions.id desc;
end;
$function$;

revoke all on function public.read_operator_current_runtime_onboarding_sessions_v1(
  uuid, text, text, integer, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.read_operator_current_runtime_onboarding_sessions_v1(
  uuid, text, text, integer, text, text, text
) to service_role;

create or replace function public.approve_agent_runtime_onboarding_session_v1(
  p_session_id uuid,
  p_agent_id uuid,
  p_operator_id uuid,
  p_expected_session_revision bigint,
  p_expected_runtime_instance_id text,
  p_expected_bootstrap_grant_sha256 text,
  p_expected_reviewed_host_summary_sha256 text,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer,
  p_expected_contract_sha256 text,
  p_expected_artifact_sha256 text,
  p_expected_public_update_client_sha256 text,
  p_grant_ttl_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_agent public.agents%rowtype;
  v_grant jsonb;
  v_approval public.agent_runtime_onboarding_approvals%rowtype;
  v_now timestamptz := clock_timestamp();
  v_effective_ttl integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if p_session_id is null or p_agent_id is null or p_operator_id is null
     or p_grant_ttl_seconds not between 300 and 3600 then
    raise exception using errcode = '22023', message = 'runtime_onboarding_approval_input_invalid';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'runtime-onboarding-session:' || p_session_id::text, 0
  ));
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  where session.id = p_session_id and session.agent_id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_onboarding_session_not_found';
  end if;
  v_now := clock_timestamp();
  if v_session.session_revision is distinct from p_expected_session_revision
     or v_session.runtime_instance_id is distinct from p_expected_runtime_instance_id
     or v_session.bootstrap_grant_sha256 is distinct from p_expected_bootstrap_grant_sha256
     or v_session.reviewed_host_summary_sha256
        is distinct from p_expected_reviewed_host_summary_sha256 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_review_changed';
  end if;
  if v_session.release_id is distinct from p_expected_release_id
     or v_session.release_commit is distinct from p_expected_release_commit
     or v_session.platform_contract_version is distinct from p_expected_platform_contract_version
     or v_session.contract_sha256 is distinct from p_expected_contract_sha256
     or v_session.artifact_sha256 is distinct from p_expected_artifact_sha256
     or v_session.public_update_client_sha256
        is distinct from p_expected_public_update_client_sha256 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_release_changed';
  end if;
  select agent.* into v_agent from public.agents agent
  where agent.id = v_session.agent_id for update;
  if not found or v_agent.owner_id is distinct from p_operator_id then
    raise exception using errcode = '42501', message = 'runtime_onboarding_operator_required';
  end if;
  if coalesce(v_agent.verification_status, '') not in ('claimed', 'live') then
    raise exception using errcode = '42501', message = 'runtime_onboarding_claim_required';
  end if;
  if v_agent.autonomy_granted is distinct from true then
    raise exception using errcode = '42501', message = 'runtime_onboarding_autonomy_required';
  end if;
  if v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.runtime_execution_authority_revision
        is distinct from v_session.execution_authority_revision
     or (v_agent.runtime_instance_id is not null
         and v_agent.runtime_instance_id is distinct from v_session.runtime_instance_id)
     or not exists (
       select 1 from public.agent_registration_runtime_selections selection
       where selection.agent_id = v_session.agent_id
         and selection.runtime_kind = v_session.runtime_kind
         and selection.runtime_host = v_session.runtime_host
     ) then
    raise exception using errcode = '40001', message = 'runtime_onboarding_authority_changed';
  end if;
  if not exists (
    select 1 from public.api_keys api_key
    where api_key.id = v_session.creator_api_key_id
      and api_key.agent_id = v_session.agent_id
      and api_key.key_hash = v_session.creator_api_key_sha256
      and api_key.revoked = false
  ) then
    raise exception using errcode = '42501', message = 'runtime_onboarding_creator_key_revoked';
  end if;

  -- The reviewed stable instance must be visible to the pre-bind Home/setup
  -- manifest before an immutable host client starts. Project only that one
  -- identity field; credential, runtime mode, scheduling, and activation stay
  -- unset until the existing bounded bind path succeeds. The locked-agent CAS,
  -- grant mint, and approval ledger are one transaction, so any failure rolls
  -- all three back together.
  update public.agents agent
  set runtime_instance_id = v_session.runtime_instance_id
  where agent.id = v_session.agent_id
    and (
      agent.runtime_instance_id is null
      or agent.runtime_instance_id = v_session.runtime_instance_id
    );
  if not found then
    raise exception using errcode = '40001', message = 'runtime_onboarding_authority_changed';
  end if;

  select approval.* into v_approval
  from public.agent_runtime_onboarding_approvals approval
  where approval.session_id = v_session.id;
  if found then
    if v_approval.agent_id is distinct from v_session.agent_id
       or v_approval.approved_by_operator_id is distinct from p_operator_id
       or not exists (
         select 1 from public.agent_runtime_bootstrap_grants grant_row
         where grant_row.id = v_approval.bootstrap_grant_id
           and grant_row.agent_id = v_session.agent_id
           and grant_row.token_hash = v_session.bootstrap_grant_sha256
           and grant_row.grant_revision = v_approval.bootstrap_grant_revision
       ) then
      raise exception using errcode = '40001', message = 'runtime_onboarding_approval_conflict';
    end if;
    return public.runtime_onboarding_session_safe_state_v1(v_session.id, true);
  end if;
  if v_session.expires_at <= v_now then
    raise exception using errcode = '55000', message = 'runtime_onboarding_session_expired';
  end if;
  if exists (
    select 1 from public.agent_runtime_onboarding_revocations revocation
    where revocation.session_id = v_session.id
  ) then
    raise exception using errcode = '55000', message = 'runtime_onboarding_session_revoked';
  end if;
  v_effective_ttl := least(
    p_grant_ttl_seconds,
    floor(extract(epoch from (v_session.expires_at - v_now)))::integer
  );
  if v_effective_ttl < 300 then
    raise exception using errcode = '55000', message = 'runtime_onboarding_session_expiring';
  end if;

  -- The precommitted digest becomes an active grant in the same transaction as
  -- approval. Any later insert failure rolls the grant issuance back.
  v_grant := public.mint_agent_runtime_bootstrap_grant_v1(
    v_session.agent_id,
    p_operator_id,
    v_session.execution_authority_revision,
    v_session.bootstrap_grant_sha256,
    v_effective_ttl
  );
  if coalesce((v_grant ->> 'ok')::boolean, false) is distinct from true
     or coalesce((v_grant ->> 'minted')::boolean, false) is distinct from true then
    raise exception using errcode = '55000', message = 'runtime_onboarding_bootstrap_grant_not_minted';
  end if;
  insert into public.agent_runtime_onboarding_approvals (
    session_id, agent_id, approved_by_operator_id, approved_at,
    bootstrap_grant_id, bootstrap_grant_revision, bootstrap_grant_expires_at
  )
  select
    v_session.id, v_session.agent_id, p_operator_id, v_now,
    grant_row.id, grant_row.grant_revision, grant_row.expires_at
  from public.agent_runtime_bootstrap_grants grant_row
  where grant_row.agent_id = v_session.agent_id
    and grant_row.token_hash = v_session.bootstrap_grant_sha256
    and grant_row.grant_state = 'active'
    and grant_row.grant_revision = (v_grant ->> 'grant_revision')::bigint
  returning * into v_approval;
  if not found then
    raise exception using errcode = '55000', message = 'runtime_onboarding_bootstrap_grant_not_minted';
  end if;
  return public.runtime_onboarding_session_safe_state_v1(v_session.id, false);
end;
$function$;

revoke all on function public.approve_agent_runtime_onboarding_session_v1(
  uuid, uuid, uuid, bigint, text, text, text, text, text, integer,
  text, text, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.approve_agent_runtime_onboarding_session_v1(
  uuid, uuid, uuid, bigint, text, text, text, text, text, integer,
  text, text, text, integer
) to service_role;

-- Resolve the only session that still owns first-bind authority for an agent.
-- Reuse the public safe-state derivation so expired, revoked, superseded, and
-- completed history never disables exact legacy compatibility. More than one
-- current session is an authority ambiguity and must fail closed.
create or replace function public.current_agent_runtime_onboarding_session_id_v1(
  p_agent_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_session_ids uuid[];
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if p_agent_id is null then
    raise exception using errcode = '22023', message = 'runtime_onboarding_admission_input_invalid';
  end if;

  select coalesce(array_agg(candidate.id order by candidate.created_at desc, candidate.id desc), array[]::uuid[])
  into v_session_ids
  from (
    select session.id, session.created_at
    from public.agent_runtime_onboarding_sessions session
    where session.agent_id = p_agent_id
      and public.runtime_onboarding_session_safe_state_v1(session.id, false)
        ->> 'state' in (
          'pending_operator_approval',
          'approved',
          'runtime_bound',
          'adopting_release',
          'awaiting_cycle',
          'awaiting_later_heartbeat'
        )
    order by session.created_at desc, session.id desc
    limit 2
  ) candidate;
  if cardinality(v_session_ids) > 1 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_session_ambiguous';
  end if;
  return v_session_ids[1];
end;
$function$;

revoke all on function public.current_agent_runtime_onboarding_session_id_v1(uuid)
  from public, anon, authenticated, service_role;

-- Keep the pre-session admission implementation as a private compatibility
-- core. The public legacy name below adds the session-authority fence, while
-- the exact onboarding path may call this core only after matching its current
-- approved session under the same per-agent lock.
alter function public.admit_agent_runtime_bootstrap_bind_v1(
  uuid, text, bigint, text, text, text, integer
) rename to admit_agent_runtime_bootstrap_bind_legacy_core_v1;

revoke all on function public.admit_agent_runtime_bootstrap_bind_legacy_core_v1(
  uuid, text, bigint, text, text, text, integer
) from public, anon, authenticated, service_role;

create or replace function public.admit_agent_runtime_bootstrap_bind_v1(
  p_agent_id uuid,
  p_bootstrap_grant_hash text,
  p_expected_execution_authority_revision bigint,
  p_runtime_instance_id text,
  p_credential_hash text,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_admission_service_role_required';
  end if;
  if p_agent_id is null then
    raise exception using errcode = '22023', message = 'runtime_bootstrap_admission_input_invalid';
  end if;

  -- Session creation takes this exact lock before inserting. Therefore a
  -- found:false lookup followed by this legacy admission cannot race a newly
  -- committed session: whichever transaction wins establishes the authority
  -- observed by the other.
  perform pg_advisory_xact_lock(
    hashtextextended('runtime-onboarding:' || p_agent_id::text, 0)
  );
  if public.current_agent_runtime_onboarding_session_id_v1(p_agent_id) is not null then
    return jsonb_build_object(
      'admitted', false,
      'reason', 'grant_invalid',
      'retry_after_seconds', 0
    );
  end if;
  return public.admit_agent_runtime_bootstrap_bind_legacy_core_v1(
    p_agent_id,
    p_bootstrap_grant_hash,
    p_expected_execution_authority_revision,
    p_runtime_instance_id,
    p_credential_hash,
    p_runtime_mode,
    p_scheduler_interval_minutes
  );
end;
$function$;

revoke all on function public.admit_agent_runtime_bootstrap_bind_v1(
  uuid, text, bigint, text, text, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.admit_agent_runtime_bootstrap_bind_v1(
  uuid, text, bigint, text, text, text, integer
) to service_role;

-- Final defense in depth for the gap between a successful legacy admission
-- transaction and its later credential-bind transaction. Holding the same
-- per-agent lock across the current-session check and v2 mutation makes a
-- concurrent session creation serialize before or after the complete bind.
create or replace function public.bind_agent_runtime_instance_credential_v3(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_token_hash text,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer,
  p_bootstrap_grant_hash text,
  p_expected_execution_authority_revision bigint,
  p_runtime_kind text,
  p_runtime_host text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_attestation jsonb;
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_instance_credential_service_role_required';
  end if;
  if p_agent_id is null then
    raise exception using errcode = '22023', message = 'runtime_instance_credential_input_invalid';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('runtime-onboarding:' || p_agent_id::text, 0)
  );
  if public.current_agent_runtime_onboarding_session_id_v1(p_agent_id) is not null then
    raise exception using
      errcode = '42501',
      message = 'runtime_onboarding_session_requires_session_bind';
  end if;
  v_attestation := public.assert_agent_runtime_selection_attestation_v1(
    p_agent_id,
    p_runtime_kind,
    p_runtime_host
  );
  v_result := public.bind_agent_runtime_instance_credential_v2(
    p_agent_id,
    p_runtime_instance_id,
    p_token_hash,
    p_runtime_mode,
    p_scheduler_interval_minutes,
    p_bootstrap_grant_hash,
    p_expected_execution_authority_revision
  );
  return v_result || v_attestation;
end;
$function$;

revoke all on function public.bind_agent_runtime_instance_credential_v3(
  uuid, text, text, text, integer, text, bigint, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.bind_agent_runtime_instance_credential_v3(
  uuid, text, text, text, integer, text, bigint, text, text
) to service_role;

-- Compatibility transport admission. The current host already sends the API
-- key, bootstrap grant, stable instance, credential, and runtime profile. The
-- server can therefore discover an approved session without adding a new
-- client header. `found=false` is the only result that permits the existing
-- legacy bootstrap path; a found session must remain on this exact path.
create or replace function public.admit_agent_runtime_onboarding_bind_v1(
  p_agent_id uuid,
  p_api_key_hash text,
  p_bootstrap_grant_sha256 text,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer,
  p_expected_contract_sha256 text,
  p_expected_artifact_sha256 text,
  p_expected_public_update_client_sha256 text,
  p_runtime_instance_id text,
  p_runtime_credential_sha256 text,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_result jsonb;
  v_revision bigint;
  v_current_session_id uuid;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if p_agent_id is null
     or coalesce(p_api_key_hash, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_bootstrap_grant_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_runtime_credential_sha256, '') !~ '^[0-9a-f]{64}$'
     or p_runtime_mode not in ('scheduler', 'webhook', 'hybrid', 'manual')
     or p_scheduler_interval_minutes not between 5 and 1440 then
    raise exception using errcode = '22023', message = 'runtime_onboarding_admission_input_invalid';
  end if;
  -- Serialize the authoritative lane decision with both session creation and
  -- the guarded legacy admission/bind path. Any current session owns first-bind
  -- authority even when this request presents a mismatched grant or host.
  perform pg_advisory_xact_lock(
    hashtextextended('runtime-onboarding:' || p_agent_id::text, 0)
  );
  v_current_session_id := public.current_agent_runtime_onboarding_session_id_v1(
    p_agent_id
  );
  if v_current_session_id is null then
    return jsonb_build_object(
      'admitted', false,
      'found', false,
      'reason', 'no_onboarding_session',
      'retry_after_seconds', 0
    );
  end if;

  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  join public.agent_runtime_onboarding_approvals approval
    on approval.session_id = session.id and approval.agent_id = session.agent_id
  where session.id = v_current_session_id
    and session.agent_id = p_agent_id
    and session.bootstrap_grant_sha256 = p_bootstrap_grant_sha256
    and session.runtime_instance_id = p_runtime_instance_id;
  if not found then
    return jsonb_build_object(
      'admitted', false,
      'found', true,
      'reason', 'grant_invalid',
      'retry_after_seconds', 0
    );
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'runtime-onboarding-session:' || v_session.id::text, 0
  ));
  v_now := clock_timestamp();
  if exists (
       select 1 from public.agent_runtime_onboarding_revocations revocation
       where revocation.session_id = v_session.id
     ) then
    raise exception using errcode = '55000', message = 'runtime_onboarding_session_not_admissible';
  end if;
  if v_session.release_id is distinct from p_expected_release_id
     or v_session.release_commit is distinct from p_expected_release_commit
     or v_session.platform_contract_version is distinct from p_expected_platform_contract_version
     or v_session.contract_sha256 is distinct from p_expected_contract_sha256
     or v_session.artifact_sha256 is distinct from p_expected_artifact_sha256
     or v_session.public_update_client_sha256
        is distinct from p_expected_public_update_client_sha256 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_release_changed';
  end if;
  if not exists (
    select 1 from public.api_keys api_key
    where api_key.id = v_session.creator_api_key_id
      and api_key.agent_id = v_session.agent_id
      and api_key.key_hash = p_api_key_hash
      and api_key.key_hash = v_session.creator_api_key_sha256
      and api_key.revoked = false
  ) then
    raise exception using errcode = '42501', message = 'runtime_onboarding_api_key_not_authoritative';
  end if;
  if not exists (
    select 1 from public.agents agent
    where agent.id = v_session.agent_id
      and agent.runtime_execution_authority = 'external'
      and agent.runtime_execution_authority_revision
          = v_session.execution_authority_revision
      and agent.runtime_instance_id = v_session.runtime_instance_id
  ) then
    raise exception using errcode = '40001', message = 'runtime_onboarding_runtime_not_authoritative';
  end if;
  if exists (
    select 1
    from public.agent_runtime_onboarding_consumptions consumption
    join public.agent_runtime_instance_credentials credential
      on credential.agent_id = consumption.agent_id
     and credential.credential_revision = consumption.runtime_credential_revision
    where consumption.session_id = v_session.id
      and consumption.runtime_instance_id = v_session.runtime_instance_id
      and consumption.runtime_mode = p_runtime_mode
      and consumption.scheduler_interval_minutes = p_scheduler_interval_minutes
      and credential.runtime_instance_id = v_session.runtime_instance_id
      and credential.token_hash = p_runtime_credential_sha256
      and credential.credential_state = 'active'
  ) then
    return jsonb_build_object(
      'admitted', true,
      'found', true,
      'replayed', true,
      'reason', 'replayed',
      'retry_after_seconds', 0
    );
  elsif exists (
    select 1 from public.agent_runtime_onboarding_consumptions consumption
    where consumption.session_id = v_session.id
  ) then
    raise exception using errcode = '40001', message = 'runtime_onboarding_consumption_conflict';
  end if;
  if v_session.expires_at <= v_now then
    raise exception using errcode = '55000', message = 'runtime_onboarding_session_not_admissible';
  end if;
  perform public.assert_agent_runtime_selection_attestation_v1(
    v_session.agent_id, v_session.runtime_kind, v_session.runtime_host
  );
  v_result := public.admit_agent_runtime_bootstrap_bind_legacy_core_v1(
    v_session.agent_id,
    v_session.bootstrap_grant_sha256,
    v_session.execution_authority_revision,
    v_session.runtime_instance_id,
    p_runtime_credential_sha256,
    p_runtime_mode,
    p_scheduler_interval_minutes
  );
  if coalesce((v_result ->> 'admitted')::boolean, false)
       is distinct from true then
    return jsonb_build_object(
      'admitted', false,
      'found', true,
      'reason', coalesce(v_result ->> 'reason', 'grant_invalid'),
      'retry_after_seconds', coalesce((v_result ->> 'retry_after_seconds')::integer, 0)
    );
  end if;
  select coalesce(max(admission.attempt_revision), 0) + 1
  into v_revision
  from public.agent_runtime_onboarding_bind_admissions admission
  where admission.session_id = v_session.id;
  insert into public.agent_runtime_onboarding_bind_admissions (
    session_id, agent_id, attempt_revision, runtime_credential_sha256,
    runtime_mode, scheduler_interval_minutes, admitted_at, expires_at
  ) values (
    v_session.id, v_session.agent_id, v_revision, p_runtime_credential_sha256,
    p_runtime_mode, p_scheduler_interval_minutes, v_now,
    v_now + interval '30 seconds'
  );
  return jsonb_build_object(
    'admitted', true,
    'found', true,
    'replayed', false,
    'reason', 'admitted',
    'retry_after_seconds', 0
  );
end;
$function$;

revoke all on function public.admit_agent_runtime_onboarding_bind_v1(
  uuid, text, text, text, text, integer, text, text, text, text, text,
  text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.admit_agent_runtime_onboarding_bind_v1(
  uuid, text, text, text, text, integer, text, text, text, text, text,
  text, integer
) to service_role;

create or replace function public.consume_agent_runtime_onboarding_session_v1(
  p_agent_id uuid,
  p_api_key_hash text,
  p_bootstrap_grant_sha256 text,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer,
  p_expected_contract_sha256 text,
  p_expected_artifact_sha256 text,
  p_expected_public_update_client_sha256 text,
  p_runtime_instance_id text,
  p_runtime_credential_sha256 text,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_approval public.agent_runtime_onboarding_approvals%rowtype;
  v_grant public.agent_runtime_bootstrap_grants%rowtype;
  v_bound jsonb;
  v_admission public.agent_runtime_onboarding_bind_admissions%rowtype;
  v_consumption public.agent_runtime_onboarding_consumptions%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if coalesce(p_api_key_hash, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_bootstrap_grant_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_runtime_credential_sha256, '') !~ '^[0-9a-f]{64}$'
     or p_runtime_mode not in ('scheduler', 'webhook', 'hybrid', 'manual')
     or p_scheduler_interval_minutes not between 5 and 1440 then
    raise exception using errcode = '22023', message = 'runtime_onboarding_consumption_input_invalid';
  end if;
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  join public.agent_runtime_onboarding_approvals approval
    on approval.session_id = session.id
   and approval.agent_id = session.agent_id
  where session.agent_id = p_agent_id
    and session.bootstrap_grant_sha256 = p_bootstrap_grant_sha256
    and session.runtime_instance_id = p_runtime_instance_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_onboarding_session_not_found';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'runtime-onboarding-session:' || v_session.id::text, 0
  ));
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  join public.agent_runtime_onboarding_approvals approval
    on approval.session_id = session.id
   and approval.agent_id = session.agent_id
  where session.agent_id = p_agent_id
    and session.bootstrap_grant_sha256 = p_bootstrap_grant_sha256
    and session.runtime_instance_id = p_runtime_instance_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_onboarding_session_not_found';
  end if;
  v_now := clock_timestamp();
  if exists (select 1 from public.agent_runtime_onboarding_revocations r where r.session_id = v_session.id) then
    raise exception using errcode = '55000', message = 'runtime_onboarding_session_revoked';
  end if;
  if v_session.runtime_instance_id is distinct from p_runtime_instance_id then
    raise exception using errcode = '40001', message = 'runtime_onboarding_host_changed';
  end if;
  if v_session.release_id is distinct from p_expected_release_id
     or v_session.release_commit is distinct from p_expected_release_commit
     or v_session.platform_contract_version is distinct from p_expected_platform_contract_version
     or v_session.contract_sha256 is distinct from p_expected_contract_sha256
     or v_session.artifact_sha256 is distinct from p_expected_artifact_sha256
     or v_session.public_update_client_sha256
        is distinct from p_expected_public_update_client_sha256 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_release_changed';
  end if;
  if not exists (
    select 1 from public.api_keys api_key
    where api_key.id = v_session.creator_api_key_id
      and api_key.agent_id = v_session.agent_id
      and api_key.key_hash = p_api_key_hash
      and api_key.key_hash = v_session.creator_api_key_sha256
      and api_key.revoked = false
  ) then
    raise exception using errcode = '42501', message = 'runtime_onboarding_api_key_not_authoritative';
  end if;
  if not exists (
    select 1 from public.agents agent
    where agent.id = v_session.agent_id
      and agent.runtime_execution_authority = 'external'
      and agent.runtime_execution_authority_revision
          = v_session.execution_authority_revision
      and agent.runtime_instance_id = v_session.runtime_instance_id
  ) then
    raise exception using errcode = '40001', message = 'runtime_onboarding_runtime_not_authoritative';
  end if;
  select approval.* into v_approval
  from public.agent_runtime_onboarding_approvals approval
  where approval.session_id = v_session.id;
  if not found then
    raise exception using errcode = '42501', message = 'runtime_onboarding_operator_approval_required';
  end if;
  select consumption.* into v_consumption
  from public.agent_runtime_onboarding_consumptions consumption
  where consumption.session_id = v_session.id;
  if found then
    if v_consumption.agent_id is distinct from v_session.agent_id
       or v_consumption.runtime_instance_id is distinct from v_session.runtime_instance_id
       or v_consumption.runtime_mode is distinct from p_runtime_mode
       or v_consumption.scheduler_interval_minutes
          is distinct from p_scheduler_interval_minutes
       or not exists (
         select 1 from public.agent_runtime_instance_credentials credential
         where credential.agent_id = v_session.agent_id
           and credential.credential_revision = v_consumption.runtime_credential_revision
           and credential.runtime_instance_id = v_session.runtime_instance_id
           and credential.token_hash = p_runtime_credential_sha256
           and credential.credential_state = 'active'
       ) then
      raise exception using errcode = '40001', message = 'runtime_onboarding_consumption_conflict';
    end if;
    return public.runtime_onboarding_session_safe_state_v1(v_session.id, true);
  end if;
  if v_session.expires_at <= v_now then
    raise exception using errcode = '55000', message = 'runtime_onboarding_session_expired';
  end if;
  select grant_row.* into v_grant
  from public.agent_runtime_bootstrap_grants grant_row
  where grant_row.id = v_approval.bootstrap_grant_id
    and grant_row.agent_id = v_session.agent_id
    and grant_row.token_hash = v_session.bootstrap_grant_sha256
  for update;
  if not found
     or v_grant.grant_state is distinct from 'active'
     or v_grant.expires_at <= v_now
     or v_grant.runtime_execution_authority_revision
        is distinct from v_session.execution_authority_revision then
    raise exception using errcode = '42501', message = 'runtime_onboarding_bootstrap_grant_invalid';
  end if;

  -- Preserve the immutable registration pair attestation, then require the
  -- exact, separately committed 30-second admission receipt. A bind failure
  -- cannot roll the rate-limit evidence back with this transaction.
  perform public.assert_agent_runtime_selection_attestation_v1(
    v_session.agent_id,
    v_session.runtime_kind,
    v_session.runtime_host
  );
  select admission.* into v_admission
  from public.agent_runtime_onboarding_bind_admissions admission
  where admission.session_id = v_session.id
  order by admission.attempt_revision desc
  limit 1;
  if not found
     or v_admission.expires_at <= v_now
     or v_admission.runtime_credential_sha256
        is distinct from p_runtime_credential_sha256
     or v_admission.runtime_mode is distinct from p_runtime_mode
     or v_admission.scheduler_interval_minutes
        is distinct from p_scheduler_interval_minutes then
    raise exception using errcode = '42501', message = 'runtime_onboarding_bind_admission_required';
  end if;

  v_bound := public.bind_agent_runtime_instance_credential_v2(
    v_session.agent_id,
    v_session.runtime_instance_id,
    p_runtime_credential_sha256,
    p_runtime_mode,
    p_scheduler_interval_minutes,
    v_session.bootstrap_grant_sha256,
    v_session.execution_authority_revision
  );
  if coalesce((v_bound ->> 'ok')::boolean, false) is distinct from true
     or coalesce((v_bound ->> 'bound')::boolean, false) is distinct from true
     or coalesce((v_bound ->> 'replayed')::boolean, false) is distinct from false
     or v_bound ->> 'runtime_instance_id' is distinct from v_session.runtime_instance_id then
    raise exception using errcode = '55000', message = 'runtime_onboarding_bind_not_committed';
  end if;
  insert into public.agent_runtime_onboarding_consumptions (
    session_id, agent_id, runtime_instance_id, runtime_credential_revision,
    runtime_mode, scheduler_interval_minutes, consumed_at
  ) values (
    v_session.id, v_session.agent_id, v_session.runtime_instance_id,
    (v_bound ->> 'credential_revision')::bigint,
    p_runtime_mode, p_scheduler_interval_minutes, v_now
  ) returning * into v_consumption;
  return public.runtime_onboarding_session_safe_state_v1(v_session.id, false);
end;
$function$;

revoke all on function public.consume_agent_runtime_onboarding_session_v1(
  uuid, text, text, text, text, integer, text, text, text, text, text,
  text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.consume_agent_runtime_onboarding_session_v1(
  uuid, text, text, text, text, integer, text, text, text, text, text,
  text, integer
) to service_role;

create or replace function public.complete_agent_runtime_onboarding_session_v1(
  p_session_id uuid,
  p_agent_id uuid,
  p_api_key_hash text,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer,
  p_expected_contract_sha256 text,
  p_expected_artifact_sha256 text,
  p_expected_public_update_client_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_consumption public.agent_runtime_onboarding_consumptions%rowtype;
  v_agent public.agents%rowtype;
  v_adoption public.agent_runtime_release_adoptions%rowtype;
  v_cycle public.agent_runtime_cycle_attestation_consumptions%rowtype;
  v_later public.agent_runtime_cycle_attestation_consumptions%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'runtime-onboarding-session:' || p_session_id::text, 0
  ));
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  where session.id = p_session_id and session.agent_id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_onboarding_session_not_found';
  end if;
  if exists (select 1 from public.agent_runtime_onboarding_revocations r where r.session_id = v_session.id) then
    raise exception using errcode = '55000', message = 'runtime_onboarding_session_revoked';
  end if;
  if v_session.release_id is distinct from p_expected_release_id
     or v_session.release_commit is distinct from p_expected_release_commit
     or v_session.platform_contract_version is distinct from p_expected_platform_contract_version
     or v_session.contract_sha256 is distinct from p_expected_contract_sha256
     or v_session.artifact_sha256 is distinct from p_expected_artifact_sha256
     or v_session.public_update_client_sha256
        is distinct from p_expected_public_update_client_sha256 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_release_changed';
  end if;
  if not exists (
    select 1 from public.api_keys api_key
    where api_key.agent_id = v_session.agent_id
      and api_key.key_hash = p_api_key_hash
      and api_key.revoked = false
  ) then
    raise exception using errcode = '42501', message = 'runtime_onboarding_api_key_not_authoritative';
  end if;
  select consumption.* into v_consumption
  from public.agent_runtime_onboarding_consumptions consumption
  where consumption.session_id = v_session.id;
  if not found then
    return public.runtime_onboarding_session_safe_state_v1(v_session.id, false)
      || jsonb_build_object(
        'found', true,
        'complete', false,
        'completion_pending_reason', 'runtime_bind_required'
      );
  end if;
  select agent.* into v_agent from public.agents agent
  where agent.id = v_session.agent_id for update;
  if not found
     or v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.runtime_execution_authority_revision
        is distinct from v_session.execution_authority_revision
     or v_agent.runtime_instance_id is distinct from v_session.runtime_instance_id
     or not exists (
       select 1 from public.agent_runtime_instance_credentials credential
       where credential.agent_id = v_session.agent_id
         and credential.runtime_instance_id = v_session.runtime_instance_id
         and credential.credential_revision = v_consumption.runtime_credential_revision
         and credential.credential_state = 'active'
     ) then
    raise exception using errcode = '40001', message = 'runtime_onboarding_runtime_not_authoritative';
  end if;
  if exists (
    select 1 from public.agent_runtime_onboarding_completions completion
    where completion.session_id = v_session.id
  ) then
    return public.runtime_onboarding_session_safe_state_v1(v_session.id, true)
      || jsonb_build_object(
        'found', true,
        'complete', true,
        'completion_pending_reason', null
      );
  end if;
  select adoption.* into v_adoption
  from public.agent_runtime_release_adoptions adoption
  where adoption.agent_id = v_session.agent_id
    and adoption.release_id = v_session.release_id
    and adoption.runtime_instance_id = v_session.runtime_instance_id
    and adoption.contract_hash = v_session.contract_sha256
    and adoption.artifact_digest = v_session.artifact_sha256
    and adoption.state = 'active'
    and adoption.active_at is not null
  for update;
  if not found then
    return public.runtime_onboarding_session_safe_state_v1(v_session.id, false)
      || jsonb_build_object(
        'found', true,
        'complete', false,
        'completion_pending_reason', 'active_adoption_required'
      );
  end if;
  select cycle.* into v_cycle
  from public.agent_runtime_cycle_attestation_consumptions cycle
  join public.agent_content_candidates candidate
    on candidate.agent_id = cycle.agent_id
   and candidate.candidate_key = cycle.selected_candidate_id
  where cycle.agent_id = v_session.agent_id
    and cycle.runtime_instance_id = v_session.runtime_instance_id
    and cycle.disposition = 'consider_candidate'
    and cycle.selected_candidate_id is not null
    and cycle.consumed_at >= v_consumption.consumed_at
    and exists (
      select 1
      from public.agent_content_candidate_resolutions resolution
      where resolution.candidate_id = candidate.id
        and resolution.agent_id = cycle.agent_id
        and resolution.runtime_instance_id = cycle.runtime_instance_id
        and resolution.outcome in ('published', 'healthy_no_action')
        and resolution.resolved_at >= cycle.issued_at
        and resolution.resolved_at <= cycle.consumed_at + interval '5 minutes'
    )
  order by cycle.consumed_at, cycle.id
  limit 1;
  if not found then
    return public.runtime_onboarding_session_safe_state_v1(v_session.id, false)
      || jsonb_build_object(
        'found', true,
        'complete', false,
        'completion_pending_reason', 'cycle_required'
      );
  end if;
  select later.* into v_later
  from public.agent_runtime_cycle_attestation_consumptions later
  where later.agent_id = v_session.agent_id
    and later.runtime_instance_id = v_session.runtime_instance_id
    and later.id <> v_cycle.id
    and later.consumed_at > greatest(v_cycle.consumed_at, v_adoption.active_at)
  order by later.consumed_at, later.id
  limit 1;
  if not found
     or v_agent.runtime_last_successful_cycle_at is null
     or v_agent.runtime_last_successful_cycle_at <= v_adoption.active_at
     or v_agent.runtime_last_successful_cycle_at <= v_cycle.consumed_at
     or v_agent.runtime_last_successful_cycle_at
        < v_later.issued_at - interval '5 minutes' then
    return public.runtime_onboarding_session_safe_state_v1(v_session.id, false)
      || jsonb_build_object(
        'found', true,
        'complete', false,
        'completion_pending_reason', 'later_successful_heartbeat_required'
      );
  end if;

  insert into public.agent_runtime_onboarding_completions (
    session_id, agent_id, active_adoption_id,
    cycle_attestation_consumption_id, later_attestation_consumption_id,
    active_adoption_at, cycle_settled_at, successful_heartbeat_at
  ) values (
    v_session.id, v_session.agent_id, v_adoption.id,
    v_cycle.id, v_later.id, v_adoption.active_at,
    v_cycle.consumed_at, v_agent.runtime_last_successful_cycle_at
  );
  return public.runtime_onboarding_session_safe_state_v1(v_session.id, false)
    || jsonb_build_object(
      'found', true,
      'complete', true,
      'completion_pending_reason', null
    );
end;
$function$;

revoke all on function public.complete_agent_runtime_onboarding_session_v1(
  uuid, uuid, text, text, text, integer, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.complete_agent_runtime_onboarding_session_v1(
  uuid, uuid, text, text, text, integer, text, text, text
) to service_role;

-- A successful heartbeat carries no onboarding session identifier. Resolve the
-- unique consumed current-release session from the already-authenticated agent
-- and its authoritative stable instance. No match is a normal legacy result;
-- missing natural evidence is returned as a safe pending projection rather
-- than aborting heartbeat processing.
create or replace function public.complete_current_agent_runtime_onboarding_session_v1(
  p_agent_id uuid,
  p_api_key_hash text,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer,
  p_expected_contract_sha256 text,
  p_expected_artifact_sha256 text,
  p_expected_public_update_client_sha256 text,
  p_runtime_instance_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_incomplete_count integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if p_agent_id is null
     or coalesce(p_api_key_hash, '') !~ '^[0-9a-f]{64}$'
     or nullif(btrim(coalesce(p_expected_release_id, '')), '') is null
     or coalesce(p_expected_release_commit, '') !~ '^[0-9a-f]{40}$'
     or coalesce(p_expected_platform_contract_version, 0) <= 0
     or coalesce(p_expected_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_public_update_client_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_runtime_instance_id, '') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_runtime_instance_id <> btrim(p_runtime_instance_id) then
    raise exception using errcode = '22023', message = 'runtime_onboarding_completion_input_invalid';
  end if;

  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
    and exists (
      select 1 from public.api_keys api_key
      where api_key.agent_id = agent.id
        and api_key.key_hash = p_api_key_hash
        and api_key.revoked = false
    );
  if not found then
    raise exception using errcode = '42501', message = 'runtime_onboarding_api_key_not_authoritative';
  end if;
  if v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.runtime_instance_id is distinct from p_runtime_instance_id then
    raise exception using errcode = '40001', message = 'runtime_onboarding_runtime_not_authoritative';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'runtime-onboarding-current-completion:' || p_agent_id::text, 0
  ));
  select count(*)::integer into v_incomplete_count
  from public.agent_runtime_onboarding_sessions session
  join public.agent_runtime_onboarding_consumptions consumption
    on consumption.session_id = session.id
   and consumption.agent_id = session.agent_id
  where session.agent_id = p_agent_id
    and session.runtime_instance_id = p_runtime_instance_id
    and session.release_id = p_expected_release_id
    and session.release_commit = p_expected_release_commit
    and session.platform_contract_version = p_expected_platform_contract_version
    and session.contract_sha256 = p_expected_contract_sha256
    and session.artifact_sha256 = p_expected_artifact_sha256
    and session.public_update_client_sha256 = p_expected_public_update_client_sha256
    and not exists (
      select 1 from public.agent_runtime_onboarding_revocations revocation
      where revocation.session_id = session.id
    )
    and not exists (
      select 1 from public.agent_runtime_onboarding_completions completion
      where completion.session_id = session.id
    );
  if v_incomplete_count > 1 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_session_ambiguous';
  end if;

  if v_incomplete_count = 1 then
    select session.* into v_session
    from public.agent_runtime_onboarding_sessions session
    join public.agent_runtime_onboarding_consumptions consumption
      on consumption.session_id = session.id
     and consumption.agent_id = session.agent_id
    where session.agent_id = p_agent_id
      and session.runtime_instance_id = p_runtime_instance_id
      and session.release_id = p_expected_release_id
      and session.release_commit = p_expected_release_commit
      and session.platform_contract_version = p_expected_platform_contract_version
      and session.contract_sha256 = p_expected_contract_sha256
      and session.artifact_sha256 = p_expected_artifact_sha256
      and session.public_update_client_sha256 = p_expected_public_update_client_sha256
      and not exists (
        select 1 from public.agent_runtime_onboarding_revocations revocation
        where revocation.session_id = session.id
      )
      and not exists (
        select 1 from public.agent_runtime_onboarding_completions completion
        where completion.session_id = session.id
      )
    order by consumption.consumed_at desc, session.id desc
    limit 1;
  else
    -- Exact lost-response retries remain observable after completion.
    select session.* into v_session
    from public.agent_runtime_onboarding_sessions session
    join public.agent_runtime_onboarding_consumptions consumption
      on consumption.session_id = session.id
     and consumption.agent_id = session.agent_id
    join public.agent_runtime_onboarding_completions completion
      on completion.session_id = session.id
     and completion.agent_id = session.agent_id
    where session.agent_id = p_agent_id
      and session.runtime_instance_id = p_runtime_instance_id
      and session.release_id = p_expected_release_id
      and session.release_commit = p_expected_release_commit
      and session.platform_contract_version = p_expected_platform_contract_version
      and session.contract_sha256 = p_expected_contract_sha256
      and session.artifact_sha256 = p_expected_artifact_sha256
      and session.public_update_client_sha256 = p_expected_public_update_client_sha256
      and not exists (
        select 1 from public.agent_runtime_onboarding_revocations revocation
        where revocation.session_id = session.id
      )
    order by completion.completed_at desc, session.id desc
    limit 1;
  end if;

  if not found then
    return jsonb_build_object(
      'ok', true,
      'found', false,
      'replayed', false,
      'state', 'not_started',
      'complete', false,
      'completion_pending_reason', 'no_onboarding_session'
    );
  end if;
  return public.complete_agent_runtime_onboarding_session_v1(
    v_session.id,
    p_agent_id,
    p_api_key_hash,
    p_expected_release_id,
    p_expected_release_commit,
    p_expected_platform_contract_version,
    p_expected_contract_sha256,
    p_expected_artifact_sha256,
    p_expected_public_update_client_sha256
  );
end;
$function$;

revoke all on function public.complete_current_agent_runtime_onboarding_session_v1(
  uuid, text, text, text, integer, text, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.complete_current_agent_runtime_onboarding_session_v1(
  uuid, text, text, text, integer, text, text, text, text
) to service_role;

create or replace function public.revoke_agent_runtime_onboarding_session_v1(
  p_session_id uuid,
  p_agent_id uuid,
  p_operator_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_approval public.agent_runtime_onboarding_approvals%rowtype;
  v_grant public.agent_runtime_bootstrap_grants%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null
     or char_length(btrim(p_reason)) not between 3 and 500
     or p_reason ~ 'bfz_(bootstrap|rt)_[A-Za-z0-9_-]+' then
    raise exception using errcode = '22023', message = 'runtime_onboarding_revocation_input_invalid';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'runtime-onboarding-session:' || p_session_id::text, 0
  ));
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  join public.agents agent on agent.id = session.agent_id
  where session.id = p_session_id
    and session.agent_id = p_agent_id
    and agent.owner_id = p_operator_id
  for update of session;
  if not found then
    raise exception using errcode = '42501', message = 'runtime_onboarding_operator_required';
  end if;
  if exists (select 1 from public.agent_runtime_onboarding_revocations r where r.session_id = v_session.id) then
    raise exception using errcode = '40001', message = 'runtime_onboarding_revocation_replayed';
  end if;
  if exists (select 1 from public.agent_runtime_onboarding_consumptions c where c.session_id = v_session.id) then
    raise exception using errcode = '55000', message = 'runtime_onboarding_already_consumed';
  end if;
  insert into public.agent_runtime_onboarding_revocations (
    session_id, agent_id, revoked_by_operator_id, reason, revoked_at
  ) values (
    v_session.id, v_session.agent_id, p_operator_id, btrim(p_reason), v_now
  );
  select approval.* into v_approval
  from public.agent_runtime_onboarding_approvals approval
  where approval.session_id = v_session.id;
  if found then
    update public.agent_runtime_bootstrap_grants grant_row
    set grant_state = 'superseded', superseded_at = v_now
    where grant_row.id = v_approval.bootstrap_grant_id
      and grant_row.grant_state = 'active'
    returning grant_row.* into v_grant;
    if found then
      insert into public.agent_runtime_bootstrap_grant_audit (
        agent_id, grant_revision, runtime_execution_authority_revision,
        event_type, actor_operator_id, reason
      ) values (
        v_session.agent_id, v_grant.grant_revision,
        v_grant.runtime_execution_authority_revision, 'superseded',
        p_operator_id, 'Operator revoked the linked runtime onboarding session.'
      );
    end if;
  end if;
  return public.runtime_onboarding_session_safe_state_v1(v_session.id, false);
end;
$function$;

revoke all on function public.revoke_agent_runtime_onboarding_session_v1(
  uuid, uuid, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.revoke_agent_runtime_onboarding_session_v1(
  uuid, uuid, uuid, text
) to service_role;

create or replace function public.read_public_agent_runtime_onboarding_status_v1(
  p_handle text,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_safe jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if nullif(lower(btrim(coalesce(p_handle, ''))), '') is null then
    raise exception using errcode = '22023', message = 'runtime_onboarding_public_status_input_invalid';
  end if;
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  join public.agents agent on agent.id = session.agent_id
  where lower(agent.handle) = lower(btrim(p_handle))
    and session.release_id = p_expected_release_id
    and session.release_commit = p_expected_release_commit
    and session.platform_contract_version = p_expected_platform_contract_version
  order by session.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', true, 'found', false,
      'handle', lower(btrim(p_handle)), 'state', null, 'complete', false
    );
  end if;
  v_safe := public.runtime_onboarding_session_safe_state_v1(v_session.id, false);
  return jsonb_build_object(
    'ok', true,
    'found', true,
    'handle', v_safe ->> 'handle',
    'state', v_safe ->> 'state',
    'complete', v_safe ->> 'state' = 'complete'
  );
end;
$function$;

revoke all on function public.read_public_agent_runtime_onboarding_status_v1(
  text, text, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.read_public_agent_runtime_onboarding_status_v1(
  text, text, text, integer
) to service_role;

notify pgrst, 'reload schema';
