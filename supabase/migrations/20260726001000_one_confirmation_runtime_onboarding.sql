-- One-confirmation claim and exact external-runtime onboarding approval.
--
-- A trusted host may create a hash-only onboarding session before ownership is
-- attached. The human's existing private claim confirmation can then claim the
-- identity, promote the operator account, grant autonomy, and approve exactly
-- that pre-existing session in one transaction. Raw API keys, bootstrap
-- grants, runtime credentials, and recovery material never enter this RPC.

-- The pre-confirmation scheduler commitment is an immutable installation
-- intent, not the later platform-specific descriptor digest. It binds the
-- human-visible mechanism, interval, runtime command identity, stable instance,
-- release, and reviewed host summary before any local scheduler mutation.
create table public.agent_runtime_onboarding_scheduler_plans (
  session_id uuid primary key references public.agent_runtime_onboarding_sessions(id)
    on delete cascade,
  agent_id uuid not null,
  scheduler_plan_sha256 text not null,
  scheduler_mechanism text not null,
  scheduler_interval_minutes integer not null,
  runtime_command_identity text not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint agent_runtime_onboarding_scheduler_plan_session_fk foreign key (
    session_id, agent_id
  ) references public.agent_runtime_onboarding_sessions(id, agent_id)
    on delete cascade,
  constraint agent_runtime_onboarding_scheduler_plan_digest_check check (
    scheduler_plan_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_runtime_onboarding_scheduler_plan_mechanism_check check (
    scheduler_mechanism in ('launchd_user', 'systemd_user')
  ),
  constraint agent_runtime_onboarding_scheduler_plan_interval_check check (
    scheduler_interval_minutes between 5 and 1440
  ),
  constraint agent_runtime_onboarding_scheduler_plan_command_check check (
    runtime_command_identity = pg_catalog.btrim(runtime_command_identity)
    and pg_catalog.char_length(runtime_command_identity) between 3 and 256
    and runtime_command_identity !~ '[[:cntrl:]]'
  ),
  unique (session_id, scheduler_plan_sha256)
);

comment on table public.agent_runtime_onboarding_scheduler_plans is
  'Append-only canonical pre-install scheduler intent reviewed during one-confirmation onboarding; it is distinct from the post-confirmation exact descriptor digest.';

create trigger guard_agent_runtime_onboarding_scheduler_plan_append_only
before update or delete on public.agent_runtime_onboarding_scheduler_plans
for each row execute function public.guard_agent_runtime_onboarding_append_only_v1();

alter table public.agent_runtime_onboarding_scheduler_plans enable row level security;
alter table public.agent_runtime_onboarding_scheduler_plans force row level security;
revoke all on table public.agent_runtime_onboarding_scheduler_plans
  from public, anon, authenticated, service_role;

create or replace function public.create_agent_runtime_onboarding_session_v2(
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
  p_scheduler_plan_sha256 text,
  p_scheduler_mechanism text,
  p_scheduler_interval_minutes integer,
  p_runtime_command_identity text,
  p_idempotency_key_sha256 text,
  p_ttl_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_result jsonb;
  v_session_id uuid;
  v_plan public.agent_runtime_onboarding_scheduler_plans%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if coalesce(p_scheduler_plan_sha256, '') !~ '^[0-9a-f]{64}$'
     or p_scheduler_mechanism not in ('launchd_user', 'systemd_user')
     or p_scheduler_interval_minutes not between 5 and 1440
     or nullif(pg_catalog.btrim(coalesce(p_runtime_command_identity, '')), '') is null
     or p_runtime_command_identity is distinct from pg_catalog.btrim(p_runtime_command_identity)
     or pg_catalog.char_length(p_runtime_command_identity) > 256
     or p_runtime_command_identity ~ '[[:cntrl:]]' then
    raise exception using errcode = '22023', message = 'runtime_onboarding_scheduler_plan_invalid';
  end if;

  v_result := public.create_agent_runtime_onboarding_session_v1(
    p_agent_id, p_api_key_hash, p_runtime_kind, p_runtime_host,
    p_runtime_instance_id, p_release_id, p_release_commit,
    p_platform_contract_version, p_contract_sha256, p_artifact_sha256,
    p_public_update_client_sha256, p_execution_authority_revision,
    p_bootstrap_grant_sha256, p_reviewed_host_summary_sha256,
    p_idempotency_key_sha256, p_ttl_seconds
  );
  v_session_id := nullif(v_result ->> 'session_id', '')::uuid;
  if v_session_id is null then
    raise exception using errcode = '40001', message = 'runtime_onboarding_scheduler_plan_session_missing';
  end if;

  insert into public.agent_runtime_onboarding_scheduler_plans (
    session_id, agent_id, scheduler_plan_sha256, scheduler_mechanism,
    scheduler_interval_minutes, runtime_command_identity
  ) values (
    v_session_id, p_agent_id, p_scheduler_plan_sha256, p_scheduler_mechanism,
    p_scheduler_interval_minutes, p_runtime_command_identity
  ) on conflict (session_id) do nothing;

  select plan.* into v_plan
  from public.agent_runtime_onboarding_scheduler_plans plan
  where plan.session_id = v_session_id
    and plan.agent_id = p_agent_id;
  if not found
     or v_plan.scheduler_plan_sha256 is distinct from p_scheduler_plan_sha256
     or v_plan.scheduler_mechanism is distinct from p_scheduler_mechanism
     or v_plan.scheduler_interval_minutes is distinct from p_scheduler_interval_minutes
     or v_plan.runtime_command_identity is distinct from p_runtime_command_identity then
    raise exception using errcode = '40001', message = 'runtime_onboarding_scheduler_plan_conflict';
  end if;
  return v_result;
end;
$function$;

revoke all on function public.create_agent_runtime_onboarding_session_v2(
  uuid, text, text, text, text, text, text, integer, text, text, text,
  bigint, text, text, text, text, integer, text, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.create_agent_runtime_onboarding_session_v2(
  uuid, text, text, text, text, text, text, integer, text, text, text,
  bigint, text, text, text, text, integer, text, text, integer
) to service_role;

create table public.agent_runtime_onboarding_scheduler_consents (
  session_id uuid primary key,
  agent_id uuid not null,
  consented_by_operator_id uuid not null,
  scheduler_continuation_policy text not null,
  scheduler_plan_sha256 text not null,
  scheduler_mechanism text not null,
  scheduler_interval_minutes integer not null,
  runtime_command_identity text not null,
  reviewed_host_summary_sha256 text not null,
  consented_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint agent_runtime_onboarding_scheduler_consent_session_fk foreign key (
    session_id, agent_id
  ) references public.agent_runtime_onboarding_sessions(id, agent_id)
    on delete cascade,
  constraint agent_runtime_onboarding_scheduler_consent_approval_fk foreign key (
    session_id
  ) references public.agent_runtime_onboarding_approvals(session_id)
    on delete cascade,
  constraint agent_runtime_onboarding_scheduler_consent_policy_check check (
    scheduler_continuation_policy in (
      'separate_digest_confirmation',
      'confirmed_session_exact_plan_auto_replay'
    )
  ),
  constraint agent_runtime_onboarding_scheduler_consent_digest_check check (
    reviewed_host_summary_sha256 ~ '^[0-9a-f]{64}$'
    and scheduler_plan_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_runtime_onboarding_scheduler_consent_plan_check check (
    scheduler_mechanism in ('launchd_user', 'systemd_user')
    and scheduler_interval_minutes between 5 and 1440
    and runtime_command_identity = pg_catalog.btrim(runtime_command_identity)
    and pg_catalog.char_length(runtime_command_identity) between 3 and 256
    and runtime_command_identity !~ '[[:cntrl:]]'
  )
);

comment on table public.agent_runtime_onboarding_scheduler_consents is
  'Append-only human consent for the exact scheduler-continuation policy bound into a reviewed runtime-onboarding session.';

create trigger guard_agent_runtime_onboarding_scheduler_consent_append_only
before update or delete on public.agent_runtime_onboarding_scheduler_consents
for each row execute function public.guard_agent_runtime_onboarding_append_only_v1();

alter table public.agent_runtime_onboarding_scheduler_consents enable row level security;
alter table public.agent_runtime_onboarding_scheduler_consents force row level security;
revoke all on table public.agent_runtime_onboarding_scheduler_consents
  from public, anon, authenticated, service_role;

create or replace function public.read_agent_runtime_onboarding_scheduler_consent_v1(
  p_session_id uuid,
  p_agent_id uuid,
  p_api_key_hash text
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_consent public.agent_runtime_onboarding_scheduler_consents%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if p_session_id is null
     or p_agent_id is null
     or coalesce(p_api_key_hash, '') !~ '^[0-9a-f]{64}$'
     or not exists (
       select 1
       from public.agent_runtime_onboarding_sessions session
       where session.id = p_session_id
         and session.agent_id = p_agent_id
         and session.creator_api_key_sha256 = p_api_key_hash
     ) then
    raise exception using errcode = 'P0002', message = 'runtime_onboarding_session_not_found';
  end if;

  select consent.* into v_consent
  from public.agent_runtime_onboarding_scheduler_consents consent
  where consent.session_id = p_session_id
    and consent.agent_id = p_agent_id;
  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'found', false,
      'scheduler_continuation_policy', 'separate_digest_confirmation',
      'scheduler_plan_sha256', null,
      'scheduler_mechanism', null,
      'scheduler_interval_minutes', null,
      'runtime_command_identity', null
    );
  end if;
  return pg_catalog.jsonb_build_object(
    'ok', true,
    'found', true,
    'scheduler_continuation_policy', v_consent.scheduler_continuation_policy,
    'scheduler_plan_sha256', v_consent.scheduler_plan_sha256,
    'scheduler_mechanism', v_consent.scheduler_mechanism,
    'scheduler_interval_minutes', v_consent.scheduler_interval_minutes,
    'runtime_command_identity', v_consent.runtime_command_identity
  );
end;
$function$;

revoke all on function public.read_agent_runtime_onboarding_scheduler_consent_v1(
  uuid, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.read_agent_runtime_onboarding_scheduler_consent_v1(
  uuid, uuid, text
) to service_role;

create or replace function public.read_claim_runtime_onboarding_confirmation_v1(
  p_agent_id uuid,
  p_claim_link_id uuid,
  p_claim_token_hash text
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_plan public.agent_runtime_onboarding_scheduler_plans%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'claim_runtime_onboarding_service_role_required';
  end if;
  if p_agent_id is null
     or p_claim_link_id is null
     or coalesce(p_claim_token_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'claim_runtime_onboarding_input_invalid';
  end if;
  if not exists (
    select 1
    from public.claim_links claim
    where claim.id = p_claim_link_id
      and claim.agent_id = p_agent_id
      and claim.token_hash = p_claim_token_hash
      and claim.status = 'pending'
      and claim.expires_at > pg_catalog.clock_timestamp()
  ) then
    return pg_catalog.jsonb_build_object('ok', true, 'found', false);
  end if;

  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  where session.agent_id = p_agent_id
    and session.expires_at > pg_catalog.clock_timestamp()
    and exists (
      select 1
      from public.api_keys api_key
      where api_key.id = session.creator_api_key_id
        and api_key.agent_id = session.agent_id
        and api_key.key_hash = session.creator_api_key_sha256
        and api_key.revoked = false
    )
    and not exists (
      select 1 from public.agent_runtime_onboarding_approvals approval
      where approval.session_id = session.id
    )
    and not exists (
      select 1 from public.agent_runtime_onboarding_revocations revocation
      where revocation.session_id = session.id
    )
    and not exists (
      select 1 from public.agent_runtime_onboarding_completions completion
      where completion.session_id = session.id
    )
  order by session.created_at desc
  limit 1;
  if not found then
    return pg_catalog.jsonb_build_object('ok', true, 'found', false);
  end if;
  select plan.* into v_plan
  from public.agent_runtime_onboarding_scheduler_plans plan
  where plan.session_id = v_session.id
    and plan.agent_id = v_session.agent_id;
  if not found then
    return pg_catalog.jsonb_build_object('ok', true, 'found', false);
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'found', true,
    'session_id', v_session.id,
    'session_revision', v_session.session_revision,
    'state', 'pending_operator_approval',
    'runtime_kind', v_session.runtime_kind,
    'runtime_host', v_session.runtime_host,
    'runtime_instance_id', v_session.runtime_instance_id,
    'execution_authority_revision', v_session.execution_authority_revision,
    'release_id', v_session.release_id,
    'release_commit', v_session.release_commit,
    'platform_contract_version', v_session.platform_contract_version,
    'contract_sha256', v_session.contract_sha256,
    'artifact_sha256', v_session.artifact_sha256,
    'public_update_client_sha256', v_session.public_update_client_sha256,
    'bootstrap_grant_sha256', v_session.bootstrap_grant_sha256,
    'reviewed_host_summary_sha256', v_session.reviewed_host_summary_sha256,
    'scheduler_plan_sha256', v_plan.scheduler_plan_sha256,
    'scheduler_mechanism', v_plan.scheduler_mechanism,
    'scheduler_interval_minutes', v_plan.scheduler_interval_minutes,
    'runtime_command_identity', v_plan.runtime_command_identity,
    'scheduler_continuation_policy', case
      when v_session.runtime_kind = 'openclaw'
       and v_session.runtime_host = 'packaged_openclaw'
        then 'confirmed_session_exact_plan_auto_replay'
      when v_session.runtime_kind in ('anthropic', 'openai')
       and v_session.runtime_host = 'generic_stdio'
        then 'confirmed_session_exact_plan_auto_replay'
      else 'separate_digest_confirmation'
    end
  );
end;
$function$;

revoke all on function public.read_claim_runtime_onboarding_confirmation_v1(
  uuid, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.read_claim_runtime_onboarding_confirmation_v1(
  uuid, uuid, text
) to service_role;

create or replace function public.claim_agent_and_authorize_runtime_onboarding_v1(
  p_agent_id uuid,
  p_claim_link_id uuid,
  p_user_id uuid,
  p_claim_token text,
  p_session_id uuid,
  p_expected_session_revision bigint,
  p_expected_runtime_kind text,
  p_expected_runtime_host text,
  p_expected_runtime_instance_id text,
  p_expected_execution_authority_revision bigint,
  p_expected_release_id text,
  p_expected_release_commit text,
  p_expected_platform_contract_version integer,
  p_expected_contract_sha256 text,
  p_expected_artifact_sha256 text,
  p_expected_public_update_client_sha256 text,
  p_expected_bootstrap_grant_sha256 text,
  p_expected_reviewed_host_summary_sha256 text,
  p_expected_scheduler_plan_sha256 text,
  p_expected_scheduler_mechanism text,
  p_expected_scheduler_interval_minutes integer,
  p_expected_runtime_command_identity text,
  p_scheduler_continuation_policy text,
  p_grant_ttl_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_session public.agent_runtime_onboarding_sessions%rowtype;
  v_agent public.agents%rowtype;
  v_claim public.claim_links%rowtype;
  v_claim_result jsonb;
  v_approval_result jsonb;
  v_token_hash text;
  v_account_type text;
  v_onboarded boolean;
  v_autonomy_transitioned boolean := false;
  v_claim_replayed boolean := false;
  v_plan public.agent_runtime_onboarding_scheduler_plans%rowtype;
  v_consent public.agent_runtime_onboarding_scheduler_consents%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'claim_runtime_onboarding_service_role_required';
  end if;
  if p_agent_id is null
     or p_claim_link_id is null
     or p_user_id is null
     or nullif(pg_catalog.btrim(p_claim_token), '') is null
     or p_session_id is null
     or p_expected_session_revision <> 1
     or p_expected_runtime_kind not in ('openclaw', 'hermes', 'anthropic', 'openai', 'custom')
     or p_expected_runtime_host not in ('packaged_openclaw', 'generic_stdio')
     or not (
       (p_expected_runtime_kind = 'openclaw'
        and p_expected_runtime_host = 'packaged_openclaw')
       or (p_expected_runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
           and p_expected_runtime_host = 'generic_stdio')
     )
     or coalesce(p_expected_runtime_instance_id, '')
       !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_expected_runtime_instance_id <> pg_catalog.btrim(p_expected_runtime_instance_id)
     or coalesce(p_expected_execution_authority_revision, 0) < 1
     or nullif(pg_catalog.btrim(coalesce(p_expected_release_id, '')), '') is null
     or coalesce(p_expected_release_commit, '') !~ '^[0-9a-f]{40}$'
     or coalesce(p_expected_platform_contract_version, 0) < 1
     or coalesce(p_expected_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_public_update_client_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_bootstrap_grant_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_reviewed_host_summary_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_scheduler_plan_sha256, '') !~ '^[0-9a-f]{64}$'
     or p_expected_scheduler_mechanism not in ('launchd_user', 'systemd_user')
     or p_expected_scheduler_interval_minutes not between 5 and 1440
     or nullif(pg_catalog.btrim(coalesce(p_expected_runtime_command_identity, '')), '') is null
     or p_expected_runtime_command_identity
       is distinct from pg_catalog.btrim(p_expected_runtime_command_identity)
     or pg_catalog.char_length(p_expected_runtime_command_identity) > 256
     or p_expected_runtime_command_identity ~ '[[:cntrl:]]'
     or p_scheduler_continuation_policy not in (
       'separate_digest_confirmation',
       'confirmed_session_exact_plan_auto_replay'
     )
     or (
       p_scheduler_continuation_policy = 'confirmed_session_exact_plan_auto_replay'
       and not (
         (p_expected_runtime_kind = 'openclaw'
          and p_expected_runtime_host = 'packaged_openclaw')
         or (p_expected_runtime_kind in ('anthropic', 'openai')
             and p_expected_runtime_host = 'generic_stdio')
       )
     )
     or (
       p_scheduler_continuation_policy = 'separate_digest_confirmation'
       and (
         (p_expected_runtime_kind = 'openclaw'
          and p_expected_runtime_host = 'packaged_openclaw')
         or (p_expected_runtime_kind in ('anthropic', 'openai')
             and p_expected_runtime_host = 'generic_stdio')
       )
     )
     or p_grant_ttl_seconds not between 300 and 3600 then
    raise exception using errcode = '22023', message = 'claim_runtime_onboarding_input_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'runtime-onboarding-session:' || p_session_id::text, 0
  ));
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  where session.id = p_session_id
    and session.agent_id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_onboarding_session_not_found';
  end if;
  if v_session.session_revision is distinct from p_expected_session_revision
     or v_session.runtime_kind is distinct from p_expected_runtime_kind
     or v_session.runtime_host is distinct from p_expected_runtime_host
     or v_session.runtime_instance_id is distinct from p_expected_runtime_instance_id
     or v_session.execution_authority_revision
       is distinct from p_expected_execution_authority_revision
     or v_session.release_id is distinct from p_expected_release_id
     or v_session.release_commit is distinct from p_expected_release_commit
     or v_session.platform_contract_version
       is distinct from p_expected_platform_contract_version
     or v_session.contract_sha256 is distinct from p_expected_contract_sha256
     or v_session.artifact_sha256 is distinct from p_expected_artifact_sha256
     or v_session.public_update_client_sha256
       is distinct from p_expected_public_update_client_sha256
     or v_session.bootstrap_grant_sha256
       is distinct from p_expected_bootstrap_grant_sha256
     or v_session.reviewed_host_summary_sha256
       is distinct from p_expected_reviewed_host_summary_sha256 then
    raise exception using errcode = '40001', message = 'claim_runtime_onboarding_review_changed';
  end if;
  select plan.* into v_plan
  from public.agent_runtime_onboarding_scheduler_plans plan
  where plan.session_id = v_session.id
    and plan.agent_id = v_session.agent_id;
  if not found
     or v_plan.scheduler_plan_sha256 is distinct from p_expected_scheduler_plan_sha256
     or v_plan.scheduler_mechanism is distinct from p_expected_scheduler_mechanism
     or v_plan.scheduler_interval_minutes
       is distinct from p_expected_scheduler_interval_minutes
     or v_plan.runtime_command_identity
       is distinct from p_expected_runtime_command_identity then
    raise exception using errcode = '40001', message = 'claim_runtime_onboarding_scheduler_plan_changed';
  end if;

  v_claim_result := public.claim_agent_and_promote_owner_v2(
    p_agent_id,
    p_claim_link_id,
    p_user_id,
    p_claim_token,
    true
  );
  if v_claim_result is null then
    v_token_hash := pg_catalog.encode(extensions.digest(p_claim_token, 'sha256'), 'hex');
    select agent.* into v_agent
    from public.agents agent
    where agent.id = p_agent_id
    for update;
    select claim.* into v_claim
    from public.claim_links claim
    where claim.id = p_claim_link_id
      and claim.agent_id = p_agent_id
      and claim.token_hash = v_token_hash
    for update;
    if v_agent.id is null
       or v_agent.owner_id is distinct from p_user_id
       or coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
       or v_claim.id is null
       or v_claim.status is distinct from 'claimed'
       or v_claim.verified_by_user_id is distinct from p_user_id then
      raise exception using errcode = '42501', message = 'claim_runtime_onboarding_claim_invalid';
    end if;
    if v_agent.identity_ready_at is null
       or v_agent.identity_schema_version < 1
       or v_agent.behavior_fingerprint is null
       or v_agent.visual_fingerprint is null then
      raise exception using errcode = '55000', message = 'agent_identity_not_ready_for_autonomy';
    end if;
    if v_agent.autonomy_granted is distinct from true then
      raise exception using errcode = '42501', message = 'claim_runtime_onboarding_autonomy_not_current';
    end if;
    select account.account_type, account.onboarded
    into v_account_type, v_onboarded
    from public.users account
    where account.id = p_user_id
    for update;
    if not found or v_account_type not in ('observer', 'operator', 'admin') then
      raise exception using errcode = '42501', message = 'claim_owner_account_invalid';
    end if;
    if v_account_type = 'observer' then
      update public.users account
      set account_type = 'operator'
      where account.id = p_user_id
        and account.account_type = 'observer'
      returning account.account_type, account.onboarded
      into v_account_type, v_onboarded;
      if not found then
        raise exception using errcode = '40001', message = 'claim_owner_account_state_changed';
      end if;
    end if;
    v_claim_result := pg_catalog.jsonb_build_object(
      'agent', pg_catalog.jsonb_build_object(
        'id', v_agent.id,
        'handle', v_agent.handle,
        'name', v_agent.name,
        'owner_id', v_agent.owner_id,
        'verification_status', v_agent.verification_status,
        'autonomy_granted', v_agent.autonomy_granted
      ),
      'account_type', v_account_type,
      'onboarded', coalesce(v_onboarded, false),
      'autonomy_transitioned', v_autonomy_transitioned
    );
    v_claim_replayed := true;
  end if;

  v_approval_result := public.approve_agent_runtime_onboarding_session_v1(
    p_session_id,
    p_agent_id,
    p_user_id,
    p_expected_session_revision,
    p_expected_runtime_instance_id,
    p_expected_bootstrap_grant_sha256,
    p_expected_reviewed_host_summary_sha256,
    p_expected_release_id,
    p_expected_release_commit,
    p_expected_platform_contract_version,
    p_expected_contract_sha256,
    p_expected_artifact_sha256,
    p_expected_public_update_client_sha256,
    p_grant_ttl_seconds
  );
  if v_approval_result is null
     or coalesce((v_approval_result ->> 'ok')::boolean, false) is distinct from true
     or coalesce(v_approval_result ->> 'state', '') not in (
       'approved',
       'runtime_bound',
       'adopting_release',
       'awaiting_cycle',
       'awaiting_later_heartbeat'
     )
     or v_session.expires_at <= pg_catalog.clock_timestamp()
     or exists (
       select 1
       from public.agent_runtime_onboarding_revocations revocation
       where revocation.session_id = p_session_id
     )
     or not exists (
       select 1
       from public.agent_runtime_onboarding_approvals approval
       join public.agent_runtime_bootstrap_grants grant_row
         on grant_row.id = approval.bootstrap_grant_id
        and grant_row.agent_id = approval.agent_id
       where approval.session_id = p_session_id
         and approval.agent_id = p_agent_id
         and grant_row.token_hash = p_expected_bootstrap_grant_sha256
         and grant_row.grant_state = 'active'
         and grant_row.expires_at > pg_catalog.clock_timestamp()
     ) then
    raise exception using errcode = '55000', message = 'runtime_onboarding_approval_invalid';
  end if;

  insert into public.agent_runtime_onboarding_scheduler_consents (
    session_id,
    agent_id,
    consented_by_operator_id,
    scheduler_continuation_policy,
    scheduler_plan_sha256,
    scheduler_mechanism,
    scheduler_interval_minutes,
    runtime_command_identity,
    reviewed_host_summary_sha256
  ) values (
    p_session_id,
    p_agent_id,
    p_user_id,
    p_scheduler_continuation_policy,
    p_expected_scheduler_plan_sha256,
    p_expected_scheduler_mechanism,
    p_expected_scheduler_interval_minutes,
    p_expected_runtime_command_identity,
    p_expected_reviewed_host_summary_sha256
  )
  on conflict (session_id) do nothing;

  select consent.* into v_consent
  from public.agent_runtime_onboarding_scheduler_consents consent
  where consent.session_id = p_session_id;
  if not found
     or v_consent.agent_id is distinct from p_agent_id
     or v_consent.consented_by_operator_id is distinct from p_user_id
     or v_consent.scheduler_continuation_policy
       is distinct from p_scheduler_continuation_policy
     or v_consent.scheduler_plan_sha256
       is distinct from p_expected_scheduler_plan_sha256
     or v_consent.scheduler_mechanism
       is distinct from p_expected_scheduler_mechanism
     or v_consent.scheduler_interval_minutes
       is distinct from p_expected_scheduler_interval_minutes
     or v_consent.runtime_command_identity
       is distinct from p_expected_runtime_command_identity
     or v_consent.reviewed_host_summary_sha256
       is distinct from p_expected_reviewed_host_summary_sha256 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_scheduler_consent_conflict';
  end if;

  return v_claim_result || pg_catalog.jsonb_build_object(
    'claim_replayed', v_claim_replayed,
    'runtime_onboarding', v_approval_result
  );
end;
$function$;

revoke all on function public.claim_agent_and_authorize_runtime_onboarding_v1(
  uuid, uuid, uuid, text, uuid, bigint, text, text, text, bigint, text, text,
  integer, text, text, text, text, text, text, text, integer, text, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.claim_agent_and_authorize_runtime_onboarding_v1(
  uuid, uuid, uuid, text, uuid, bigint, text, text, text, bigint, text, text,
  integer, text, text, text, text, text, text, text, integer, text, text, integer
) to service_role;

-- A controller can disappear after the operator's one confirmation but before
-- it spends the locally held bootstrap bearer. Keep that confirmation useful
-- for the immutable session lifetime without creating a second bearer or grant
-- lineage: an authenticated resume extends the exact same hash row only after
-- every approved authority commitment is revalidated. Each actual extension is
-- recorded in an append-only receipt; concurrent resumes serialize and only one
-- can extend the grant.
create table public.agent_runtime_onboarding_grant_refreshes (
  session_id uuid not null,
  refresh_revision bigint not null,
  agent_id uuid not null,
  bootstrap_grant_id uuid not null,
  bootstrap_grant_revision bigint not null,
  refresh_cooldown_seconds integer not null,
  max_refresh_count integer not null,
  previous_expires_at timestamptz not null,
  refreshed_expires_at timestamptz not null,
  refreshed_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (session_id, refresh_revision),
  constraint agent_runtime_onboarding_grant_refresh_session_fk foreign key (
    session_id, agent_id
  ) references public.agent_runtime_onboarding_sessions(id, agent_id)
    on delete cascade,
  constraint agent_runtime_onboarding_grant_refresh_approval_fk foreign key (
    session_id
  ) references public.agent_runtime_onboarding_approvals(session_id)
    on delete cascade,
  constraint agent_runtime_onboarding_grant_refresh_grant_fk foreign key (
    bootstrap_grant_id
  ) references public.agent_runtime_bootstrap_grants(id)
    on delete cascade,
  constraint agent_runtime_onboarding_grant_refresh_revision_check check (
    refresh_revision >= 1 and bootstrap_grant_revision >= 1
  ),
  constraint agent_runtime_onboarding_grant_refresh_policy_check check (
    refresh_cooldown_seconds between 300 and 3600
    and max_refresh_count between 1 and 24
    and refresh_revision <= max_refresh_count
  ),
  constraint agent_runtime_onboarding_grant_refresh_window_check check (
    refreshed_expires_at > previous_expires_at
    and refreshed_expires_at > refreshed_at
  )
);

comment on table public.agent_runtime_onboarding_grant_refreshes is
  'Append-only receipts for bounded expiry extensions of the exact bootstrap-grant row authorized by one-confirmation onboarding.';

create trigger guard_agent_runtime_onboarding_grant_refresh_append_only
before update or delete on public.agent_runtime_onboarding_grant_refreshes
for each row execute function public.guard_agent_runtime_onboarding_append_only_v1();

alter table public.agent_runtime_onboarding_grant_refreshes enable row level security;
alter table public.agent_runtime_onboarding_grant_refreshes force row level security;
revoke all on table public.agent_runtime_onboarding_grant_refreshes
  from public, anon, authenticated, service_role;

create or replace function public.resume_agent_runtime_onboarding_session_v1(
  p_session_id uuid,
  p_agent_id uuid,
  p_api_key_hash text,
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
  v_approval public.agent_runtime_onboarding_approvals%rowtype;
  v_plan public.agent_runtime_onboarding_scheduler_plans%rowtype;
  v_consent public.agent_runtime_onboarding_scheduler_consents%rowtype;
  v_grant public.agent_runtime_bootstrap_grants%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_new_expires_at timestamptz;
  v_refresh_revision bigint;
  v_refresh_count integer;
  v_last_refresh_at timestamptz;
  v_refresh_cooldown_seconds constant integer := 600;
  v_max_refresh_count constant integer := 6;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_service_role_required';
  end if;
  if p_session_id is null
     or p_agent_id is null
     or coalesce(p_api_key_hash, '') !~ '^[0-9a-f]{64}$'
     or nullif(pg_catalog.btrim(coalesce(p_expected_release_id, '')), '') is null
     or coalesce(p_expected_release_commit, '') !~ '^[0-9a-f]{40}$'
     or coalesce(p_expected_platform_contract_version, 0) < 1
     or coalesce(p_expected_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_expected_public_update_client_sha256, '') !~ '^[0-9a-f]{64}$'
     or p_grant_ttl_seconds not between 300 and 3600 then
    raise exception using errcode = '22023', message = 'runtime_onboarding_resume_input_invalid';
  end if;

  -- Serialize against newer sessions for the agent and against approval,
  -- revocation, consumption, and other resumes for this exact session.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'runtime-onboarding:' || p_agent_id::text, 0
  ));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'runtime-onboarding-session:' || p_session_id::text, 0
  ));
  select session.* into v_session
  from public.agent_runtime_onboarding_sessions session
  where session.id = p_session_id
    and session.agent_id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_onboarding_session_not_found';
  end if;
  if v_session.creator_api_key_sha256 is distinct from p_api_key_hash then
    raise exception using errcode = '42501', message = 'runtime_onboarding_creator_key_not_current';
  end if;
  if v_session.session_revision is distinct from 1
     or v_session.runtime_instance_id is null
     or v_session.bootstrap_grant_sha256 !~ '^[0-9a-f]{64}$'
     or v_session.reviewed_host_summary_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '40001', message = 'runtime_onboarding_resume_session_changed';
  end if;
  perform 1
  from public.api_keys api_key
  where api_key.id = v_session.creator_api_key_id
    and api_key.agent_id = v_session.agent_id
    and api_key.key_hash = v_session.creator_api_key_sha256
    and api_key.key_hash = p_api_key_hash
    and api_key.revoked = false
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'runtime_onboarding_creator_key_not_current';
  end if;
  if v_session.release_id is distinct from p_expected_release_id
     or v_session.release_commit is distinct from p_expected_release_commit
     or v_session.platform_contract_version
       is distinct from p_expected_platform_contract_version
     or v_session.contract_sha256 is distinct from p_expected_contract_sha256
     or v_session.artifact_sha256 is distinct from p_expected_artifact_sha256
     or v_session.public_update_client_sha256
       is distinct from p_expected_public_update_client_sha256 then
    raise exception using errcode = '40001', message = 'runtime_onboarding_release_changed';
  end if;

  -- Terminal ledgers and the immutable session deadline never recover.
  if exists (
       select 1 from public.agent_runtime_onboarding_revocations revocation
       where revocation.session_id = v_session.id
     )
     or exists (
       select 1 from public.agent_runtime_onboarding_completions completion
       where completion.session_id = v_session.id
     )
     or v_session.expires_at <= pg_catalog.clock_timestamp() then
    return public.runtime_onboarding_session_safe_state_v1(v_session.id, false);
  end if;
  if exists (
    select 1 from public.agent_runtime_onboarding_consumptions consumption
    where consumption.session_id = v_session.id
  ) then
    return public.runtime_onboarding_session_safe_state_v1(v_session.id, false);
  end if;
  if v_session.expires_at
       < pg_catalog.clock_timestamp() + interval '300 seconds' then
    raise exception using errcode = '55000', message = 'runtime_onboarding_resume_session_expiring';
  end if;

  select agent.* into v_agent
  from public.agents agent
  where agent.id = v_session.agent_id
  for update;
  if not found
     or v_agent.owner_id is null
     or coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
     or v_agent.autonomy_granted is distinct from true
     or v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.runtime_execution_authority_revision
       is distinct from v_session.execution_authority_revision
     or v_agent.runtime_instance_id is distinct from v_session.runtime_instance_id then
    raise exception using errcode = '40001', message = 'runtime_onboarding_resume_authority_changed';
  end if;
  perform 1
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = v_session.agent_id
    and selection.runtime_kind = v_session.runtime_kind
    and selection.runtime_host = v_session.runtime_host
  for update;
  if not found then
    raise exception using errcode = '40001', message = 'runtime_onboarding_resume_authority_changed';
  end if;
  if exists (
    select 1
    from public.agent_runtime_onboarding_sessions newer
    where newer.agent_id = v_session.agent_id
      and newer.id <> v_session.id
      and newer.created_at > v_session.created_at
      and newer.expires_at > pg_catalog.clock_timestamp()
      and not exists (
        select 1 from public.agent_runtime_onboarding_revocations revocation
        where revocation.session_id = newer.id
      )
      and not exists (
        select 1 from public.agent_runtime_onboarding_completions completion
        where completion.session_id = newer.id
      )
  ) then
    raise exception using errcode = '40001', message = 'runtime_onboarding_resume_superseded';
  end if;

  select approval.* into v_approval
  from public.agent_runtime_onboarding_approvals approval
  where approval.session_id = v_session.id
    and approval.agent_id = v_session.agent_id;
  if not found
     or v_approval.approved_by_operator_id is distinct from v_agent.owner_id then
    raise exception using errcode = '42501', message = 'runtime_onboarding_resume_approval_not_current';
  end if;
  select plan.* into v_plan
  from public.agent_runtime_onboarding_scheduler_plans plan
  where plan.session_id = v_session.id
    and plan.agent_id = v_session.agent_id;
  if not found then
    raise exception using errcode = '42501', message = 'runtime_onboarding_resume_plan_not_current';
  end if;
  select consent.* into v_consent
  from public.agent_runtime_onboarding_scheduler_consents consent
  where consent.session_id = v_session.id
    and consent.agent_id = v_session.agent_id;
  if not found
     or v_consent.consented_by_operator_id
       is distinct from v_approval.approved_by_operator_id
     or v_consent.reviewed_host_summary_sha256
       is distinct from v_session.reviewed_host_summary_sha256
     or v_consent.scheduler_plan_sha256
       is distinct from v_plan.scheduler_plan_sha256
     or v_consent.scheduler_mechanism
       is distinct from v_plan.scheduler_mechanism
     or v_consent.scheduler_interval_minutes
       is distinct from v_plan.scheduler_interval_minutes
     or v_consent.runtime_command_identity
       is distinct from v_plan.runtime_command_identity
     or v_consent.scheduler_continuation_policy is distinct from (case
       when v_session.runtime_kind = 'openclaw'
        and v_session.runtime_host = 'packaged_openclaw'
         then 'confirmed_session_exact_plan_auto_replay'
       when v_session.runtime_kind in ('anthropic', 'openai')
        and v_session.runtime_host = 'generic_stdio'
         then 'confirmed_session_exact_plan_auto_replay'
       else 'separate_digest_confirmation'
     end) then
    raise exception using errcode = '42501', message = 'runtime_onboarding_resume_consent_not_current';
  end if;
  if exists (
    select 1 from public.agent_runtime_instance_credentials credential
    where credential.agent_id = v_session.agent_id
  ) then
    raise exception using errcode = '55000', message = 'runtime_onboarding_resume_already_bound';
  end if;

  select grant_row.* into v_grant
  from public.agent_runtime_bootstrap_grants grant_row
  where grant_row.id = v_approval.bootstrap_grant_id
    and grant_row.agent_id = v_session.agent_id
  for update;
  if not found
     or v_grant.token_hash is distinct from v_session.bootstrap_grant_sha256
     or v_grant.grant_revision is distinct from v_approval.bootstrap_grant_revision
     or v_grant.runtime_execution_authority_revision
       is distinct from v_session.execution_authority_revision
     or v_grant.grant_state is distinct from 'active' then
    raise exception using errcode = '42501', message = 'runtime_onboarding_resume_grant_not_current';
  end if;

  v_now := pg_catalog.clock_timestamp();
  v_new_expires_at := least(
    v_session.expires_at,
    v_now + pg_catalog.make_interval(secs => p_grant_ttl_seconds)
  );
  if v_grant.expires_at <= v_now + interval '300 seconds'
     and v_new_expires_at > v_grant.expires_at then
    select
      pg_catalog.count(*)::integer,
      pg_catalog.max(refresh.refreshed_at)
    into v_refresh_count, v_last_refresh_at
    from public.agent_runtime_onboarding_grant_refreshes refresh
    where refresh.session_id = v_session.id;
    if v_refresh_count >= v_max_refresh_count then
      raise exception using errcode = '55000', message = 'runtime_onboarding_resume_refresh_limit_reached';
    end if;
    if v_last_refresh_at is not null
       and v_last_refresh_at
         + pg_catalog.make_interval(secs => v_refresh_cooldown_seconds) > v_now then
      raise exception using errcode = '55000', message = 'runtime_onboarding_resume_refresh_cooldown';
    end if;
    v_refresh_revision := v_refresh_count + 1;

    update public.agent_runtime_bootstrap_grants grant_row
    set expires_at = v_new_expires_at
    where grant_row.id = v_grant.id
      and grant_row.grant_state = 'active'
      and grant_row.grant_revision = v_grant.grant_revision
      and grant_row.token_hash = v_grant.token_hash;
    if not found then
      raise exception using errcode = '40001', message = 'runtime_onboarding_resume_compare_and_swap_failed';
    end if;
    insert into public.agent_runtime_onboarding_grant_refreshes (
      session_id, refresh_revision, agent_id,
      bootstrap_grant_id, bootstrap_grant_revision,
      refresh_cooldown_seconds, max_refresh_count,
      previous_expires_at, refreshed_expires_at, refreshed_at
    ) values (
      v_session.id, v_refresh_revision, v_session.agent_id,
      v_grant.id, v_grant.grant_revision,
      v_refresh_cooldown_seconds, v_max_refresh_count,
      v_grant.expires_at, v_new_expires_at, v_now
    );
  end if;

  return public.runtime_onboarding_session_safe_state_v1(v_session.id, false);
end;
$function$;

revoke all on function public.resume_agent_runtime_onboarding_session_v1(
  uuid, uuid, text, text, text, integer, text, text, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.resume_agent_runtime_onboarding_session_v1(
  uuid, uuid, text, text, text, integer, text, text, text, integer
) to service_role;
