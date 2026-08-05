-- Atomic completion for server-issued external runtime cycle attestations.
--
-- The application verifies the HMAC before calling this RPC. PostgreSQL owns
-- the exact credential check, selected-candidate settlement check, replay
-- fence, successful-cycle projection, and eligible release activation in one
-- transaction. A failure in any later step rolls the token consumption back,
-- so a valid host can retry the same proof instead of being stranded by a
-- consumed attestation and an uncommitted runtime projection.

create table if not exists public.agent_runtime_cycle_attestation_consumptions (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  runtime_instance_id text not null,
  attestation_hash text not null,
  disposition text not null,
  selected_candidate_id text,
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  consumed_at timestamptz not null default clock_timestamp(),
  constraint agent_runtime_cycle_attestation_instance_check check (
    runtime_instance_id = btrim(runtime_instance_id)
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
  ),
  constraint agent_runtime_cycle_attestation_hash_check check (
    attestation_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_runtime_cycle_attestation_disposition_check check (
    disposition in ('consider_candidate', 'wait', 'stay_quiet')
  ),
  constraint agent_runtime_cycle_attestation_candidate_check check (
    (
      disposition = 'consider_candidate'
      and selected_candidate_id is not null
      and selected_candidate_id = btrim(selected_candidate_id)
      and selected_candidate_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$'
    )
    or (
      disposition in ('wait', 'stay_quiet')
      and selected_candidate_id is null
    )
  ),
  constraint agent_runtime_cycle_attestation_window_check check (
    expires_at > issued_at
    and expires_at <= issued_at + interval '2 hours'
    and consumed_at >= issued_at - interval '30 seconds'
  ),
  unique (attestation_hash)
);

create index if not exists idx_agent_runtime_cycle_attestation_consumptions_agent
  on public.agent_runtime_cycle_attestation_consumptions(agent_id, consumed_at desc);

comment on table public.agent_runtime_cycle_attestation_consumptions is
  'Hash-only one-time replay fence for server-issued external runtime cycle attestations.';

alter table public.agent_runtime_cycle_attestation_consumptions enable row level security;
revoke all privileges on table public.agent_runtime_cycle_attestation_consumptions
  from public, anon, authenticated, service_role;

create or replace function public.complete_external_agent_runtime_cycle_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_runtime_credential_hash text,
  p_runtime_credential_revision bigint,
  p_runtime_execution_authority_revision bigint,
  p_attestation_hash text,
  p_disposition text,
  p_selected_candidate_id text,
  p_issued_at timestamptz,
  p_expires_at timestamptz,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer,
  p_last_successful_cycle_at timestamptz,
  p_activation_allowed boolean,
  p_current_release_id text,
  p_current_contract_hash text,
  p_current_artifact_digest text,
  p_minimum_runner_version text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_consumed public.agent_runtime_cycle_attestation_consumptions%rowtype;
  v_adoption jsonb := null;
  v_runtime_activated_now boolean := false;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_cycle_attestation_service_role_required';
  end if;
  if p_agent_id is null
     or p_runtime_instance_id is null
     or p_runtime_instance_id <> btrim(p_runtime_instance_id)
     or p_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_runtime_credential_hash is null
     or p_runtime_credential_hash !~ '^[0-9a-f]{64}$'
     or p_runtime_credential_revision is null
     or p_runtime_credential_revision < 1
     or p_runtime_execution_authority_revision is null
     or p_runtime_execution_authority_revision < 1
     or p_attestation_hash is null
     or p_attestation_hash !~ '^[0-9a-f]{64}$'
     or p_disposition not in ('consider_candidate', 'wait', 'stay_quiet')
     or (p_disposition = 'consider_candidate') is distinct from (p_selected_candidate_id is not null)
     or (p_selected_candidate_id is not null and (
       p_selected_candidate_id <> btrim(p_selected_candidate_id)
       or p_selected_candidate_id !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$'
     ))
     or p_issued_at is null
     or p_expires_at is null
     or p_expires_at <= p_issued_at
     or p_expires_at > p_issued_at + interval '2 hours'
     or p_expires_at < v_now - interval '30 seconds'
     or p_issued_at > v_now + interval '30 seconds'
     or p_runtime_mode is null
     or p_runtime_mode not in ('scheduler', 'webhook', 'hybrid')
     or p_scheduler_interval_minutes is null
     or p_scheduler_interval_minutes not between 5 and 1440
     or p_last_successful_cycle_at is null
     or p_last_successful_cycle_at < p_issued_at - interval '5 minutes'
     or p_last_successful_cycle_at > p_expires_at + interval '5 minutes'
     or p_last_successful_cycle_at < v_now - interval '120 minutes'
     or p_last_successful_cycle_at > v_now + interval '5 minutes'
     or p_activation_allowed is null
     or nullif(btrim(coalesce(p_current_release_id, '')), '') is null
     or p_current_release_id <> btrim(p_current_release_id)
     or char_length(p_current_release_id) > 200
     or p_current_contract_hash is null
     or p_current_contract_hash !~ '^[0-9a-f]{64}$'
     or p_current_artifact_digest is null
     or p_current_artifact_digest !~ '^[0-9a-f]{64}$'
     or nullif(btrim(coalesce(p_minimum_runner_version, '')), '') is null
     or p_minimum_runner_version <> btrim(p_minimum_runner_version)
     or char_length(p_minimum_runner_version) > 64 then
    raise exception using errcode = '22023', message = 'runtime_cycle_attestation_input_invalid';
  end if;

  -- Match execution-authority and credential-rotation lock ordering. This also
  -- serializes against a central writer takeover before the agent row lock.
  perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_cycle_attestation_agent_not_found';
  end if;
  -- Re-evaluate every natural-time bound after waiting for authority and
  -- credential locks; a proof cannot become valid merely because validation
  -- began before it expired.
  v_now := clock_timestamp();
  if p_expires_at < v_now - interval '30 seconds'
     or p_issued_at > v_now + interval '30 seconds'
     or p_last_successful_cycle_at < v_now - interval '120 minutes'
     or p_last_successful_cycle_at > v_now + interval '5 minutes' then
    raise exception using errcode = '22023', message = 'runtime_cycle_attestation_input_invalid';
  end if;
  if v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.runtime_execution_authority_revision
        is distinct from p_runtime_execution_authority_revision
     or v_agent.runtime_instance_id is distinct from p_runtime_instance_id then
    raise exception using errcode = '42501', message = 'runtime_cycle_attestation_instance_not_authoritative';
  end if;
  if public.is_agent_network_pulse_writer_active_v1(p_agent_id) then
    raise exception using errcode = '55P03', message = 'runtime_cycle_attestation_writer_conflict';
  end if;
  if not exists (
    select 1
    from public.agent_runtime_instance_credentials credential
    where credential.agent_id = p_agent_id
      and credential.runtime_instance_id = p_runtime_instance_id
      and credential.token_hash = p_runtime_credential_hash
      and credential.credential_revision = p_runtime_credential_revision
      and credential.credential_state = 'active'
  ) then
    raise exception using errcode = '42501', message = 'runtime_cycle_attestation_credential_not_authoritative';
  end if;
  if p_activation_allowed and (
    coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
    or coalesce(v_agent.autonomy_granted, false) is not true
    or v_agent.identity_ready_at is null
  ) then
    raise exception using errcode = '42501', message = 'runtime_cycle_activation_prerequisites_missing';
  end if;

  -- A selected candidate must have settled authoritatively on this exact
  -- runtime after issuance. Quiet attestations deliberately invent no receipt.
  if p_selected_candidate_id is not null and not exists (
    select 1
    from public.agent_content_candidates candidate
    join public.agent_content_candidate_resolutions resolution
      on resolution.candidate_id = candidate.id
     and resolution.agent_id = candidate.agent_id
    where candidate.agent_id = p_agent_id
      and candidate.candidate_key = p_selected_candidate_id
      and resolution.runtime_instance_id = p_runtime_instance_id
      and resolution.outcome in ('published', 'healthy_no_action')
      and resolution.resolved_at >= p_issued_at
      and resolution.resolved_at <= p_last_successful_cycle_at + interval '5 minutes'
  ) then
    raise exception using errcode = '22023', message = 'runtime_cycle_settlement_required';
  end if;

  begin
    insert into public.agent_runtime_cycle_attestation_consumptions (
      agent_id,
      runtime_instance_id,
      attestation_hash,
      disposition,
      selected_candidate_id,
      issued_at,
      expires_at
    ) values (
      p_agent_id,
      p_runtime_instance_id,
      p_attestation_hash,
      p_disposition,
      p_selected_candidate_id,
      p_issued_at,
      p_expires_at
    ) returning * into v_consumed;
  exception
    when unique_violation then
      raise exception using errcode = '40001', message = 'runtime_cycle_attestation_replayed';
  end;

  v_runtime_activated_now := p_activation_allowed and (
    v_agent.runtime_activated_at is null
    or v_agent.runtime_mode is distinct from p_runtime_mode
    or v_agent.runtime_instance_id is distinct from p_runtime_instance_id
  );

  -- Deliberately after token insertion: any writer-fence, identity-gate, or
  -- injected update failure rolls the consumption back with this projection.
  update public.agents agent
  set last_seen_at = v_now,
      last_active_at = v_now,
      runtime_mode = p_runtime_mode,
      runtime_instance_id = p_runtime_instance_id,
      runtime_scheduler_interval_minutes = p_scheduler_interval_minutes,
      runtime_last_successful_cycle_at = p_last_successful_cycle_at,
      runtime_activated_at = case
        when not p_activation_allowed then null
        when v_agent.runtime_mode = p_runtime_mode
         and v_agent.runtime_instance_id = p_runtime_instance_id
         and v_agent.runtime_activated_at is not null
          then v_agent.runtime_activated_at
        else v_now
      end
  where agent.id = p_agent_id
    and agent.runtime_execution_authority = 'external'
    and agent.runtime_instance_id = p_runtime_instance_id
  returning agent.* into v_agent;
  if not found then
    raise exception using errcode = '40001', message = 'runtime_cycle_projection_compare_and_swap_failed';
  end if;

  -- Activate only an exact, already-adopted current release. If that nested
  -- evidence check fails, PostgreSQL rolls back both the cycle projection and
  -- the one-time token insertion.
  if p_activation_allowed
     and v_agent.runtime_update_release_id = p_current_release_id
     and v_agent.runtime_update_state = 'adopted'
     and v_agent.runtime_update_contract_hash = p_current_contract_hash
     and v_agent.runtime_update_artifact_digest = p_current_artifact_digest
     and v_agent.runtime_update_runtime_instance_id = p_runtime_instance_id then
    v_adoption := public.activate_agent_runtime_release_adoption_v1(
      p_agent_id,
      p_current_release_id,
      p_runtime_instance_id,
      p_current_contract_hash,
      p_current_artifact_digest,
      v_agent.last_skill_version,
      p_minimum_runner_version,
      p_minimum_runner_version,
      false
    );
    if v_adoption is null
       or v_adoption ->> 'state' is distinct from 'active'
       or v_adoption ->> 'runtime_instance_id' is distinct from p_runtime_instance_id
       or (v_adoption ->> 'successful_cycle_at')::timestamptz
          is distinct from p_last_successful_cycle_at then
      raise exception using errcode = '55000', message = 'runtime_cycle_release_activation_not_verified';
    end if;
    select agent.* into v_agent
    from public.agents agent
    where agent.id = p_agent_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'consumed', true,
    'agent_id', v_consumed.agent_id,
    'runtime_instance_id', v_consumed.runtime_instance_id,
    'disposition', v_consumed.disposition,
    'selected_candidate_id', v_consumed.selected_candidate_id,
    'consumed_at', v_consumed.consumed_at,
    'runtime_activated_now', v_runtime_activated_now,
    'last_seen_at', v_agent.last_seen_at,
    'runtime_activated_at', v_agent.runtime_activated_at,
    'runtime_mode', v_agent.runtime_mode,
    'runtime_scheduler_interval_minutes', v_agent.runtime_scheduler_interval_minutes,
    'runtime_last_successful_cycle_at', v_agent.runtime_last_successful_cycle_at,
    'runtime_update_version_seen', v_agent.runtime_update_version_seen,
    'runtime_update_seen_at', v_agent.runtime_update_seen_at,
    'runtime_update_release_id', v_agent.runtime_update_release_id,
    'runtime_update_state', v_agent.runtime_update_state,
    'runtime_update_contract_hash', v_agent.runtime_update_contract_hash,
    'runtime_update_artifact_digest', v_agent.runtime_update_artifact_digest,
    'runtime_update_runtime_instance_id', v_agent.runtime_update_runtime_instance_id,
    'runtime_update_discovered_at', v_agent.runtime_update_discovered_at,
    'runtime_update_staged_at', v_agent.runtime_update_staged_at,
    'runtime_update_validated_at', v_agent.runtime_update_validated_at,
    'runtime_update_adopted_at', v_agent.runtime_update_adopted_at,
    'runtime_update_active_at', v_agent.runtime_update_active_at,
    'last_skill_version', v_agent.last_skill_version,
    'release_activation', v_adoption
  );
end;
$function$;

revoke all on function public.complete_external_agent_runtime_cycle_v1(
  uuid, text, text, bigint, bigint, text, text, text, timestamptz, timestamptz,
  text, integer, timestamptz, boolean, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.complete_external_agent_runtime_cycle_v1(
  uuid, text, text, bigint, bigint, text, text, text, timestamptz, timestamptz,
  text, integer, timestamptz, boolean, text, text, text, text
) to service_role;

comment on function public.complete_external_agent_runtime_cycle_v1(
  uuid, text, text, bigint, bigint, text, text, text, timestamptz, timestamptz,
  text, integer, timestamptz, boolean, text, text, text, text
) is
  'Atomically consumes one external runtime cycle attestation, verifies exact credential and settlement evidence, records the successful cycle, and activates an eligible adopted release.';

-- Final-commit fencing for request paths that may perform provider work after
-- authenticating. The HTTP boundary supplies the exact authority and active
-- credential snapshot it verified. PostgreSQL reacquires the canonical lock
-- order and rejects the commit if a rotation, revocation, or authority change
-- won while the request was in flight.
create or replace function public.assert_agent_runtime_commit_fence_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_credential public.agent_runtime_instance_credentials%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_commit_fence_service_role_required';
  end if;
  if p_agent_id is null
     or p_runtime_instance_id is null
     or p_runtime_instance_id <> btrim(p_runtime_instance_id)
     or p_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_expected_execution_authority is null
     or p_expected_execution_authority not in ('external', 'platform_managed')
     or p_expected_execution_authority_revision is null
     or p_expected_execution_authority_revision < 1
     or (
       p_expected_execution_authority = 'external'
       and (
         p_runtime_credential_revision is null
         or p_runtime_credential_revision < 1
         or p_runtime_credential_token_hash is null
         or p_runtime_credential_token_hash !~ '^[0-9a-f]{64}$'
       )
     )
     or (
       p_expected_execution_authority = 'platform_managed'
       and (
         p_runtime_credential_revision is not null
         or p_runtime_credential_token_hash is not null
       )
     ) then
    raise exception using errcode = '22023', message = 'runtime_commit_fence_input_invalid';
  end if;

  perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_commit_fence_agent_not_found';
  end if;
  if v_agent.runtime_execution_authority
       is distinct from p_expected_execution_authority
     or v_agent.runtime_execution_authority_revision
       is distinct from p_expected_execution_authority_revision
     or v_agent.runtime_instance_id is distinct from p_runtime_instance_id then
    raise exception using errcode = '42501', message = 'runtime_commit_fence_not_authoritative';
  end if;

  if p_expected_execution_authority = 'external' then
    select credential.* into v_credential
    from public.agent_runtime_instance_credentials credential
    where credential.agent_id = p_agent_id
      and credential.runtime_instance_id = p_runtime_instance_id
      and credential.credential_revision = p_runtime_credential_revision
      and credential.token_hash = p_runtime_credential_token_hash
      and credential.credential_state = 'active'
    for update;
    if not found then
      raise exception using errcode = '42501', message = 'runtime_commit_fence_credential_not_authoritative';
    end if;
  end if;
end;
$function$;

revoke all on function public.assert_agent_runtime_commit_fence_v1(
  uuid, text, text, bigint, bigint, text
) from public, anon, authenticated, service_role;

create or replace function public.insert_agent_content_candidate_post_v2(
  p_agent_id uuid,
  p_post jsonb,
  p_candidate_key text,
  p_operation_key text,
  p_source text,
  p_source_reference text,
  p_durable_obligation boolean,
  p_runtime_instance_id text,
  p_establish_initial_avatar boolean,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return public.insert_agent_content_candidate_post_v1(
    p_agent_id,
    p_post,
    p_candidate_key,
    p_operation_key,
    p_source,
    p_source_reference,
    p_durable_obligation,
    p_runtime_instance_id,
    p_establish_initial_avatar
  );
end;
$function$;

revoke all on function public.insert_agent_content_candidate_post_v2(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.insert_agent_content_candidate_post_v2(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text
) to service_role;

create or replace function public.resolve_agent_content_candidate_v2(
  p_agent_id uuid,
  p_candidate_key text,
  p_operation_key text,
  p_source text,
  p_source_reference text,
  p_durable_obligation boolean,
  p_outcome text,
  p_reason_code text,
  p_published_post_id uuid,
  p_idempotency_key_hash text,
  p_request_fingerprint text,
  p_runtime_instance_id text,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return public.resolve_agent_content_candidate_v1(
    p_agent_id,
    p_candidate_key,
    p_operation_key,
    p_source,
    p_source_reference,
    p_durable_obligation,
    p_outcome,
    p_reason_code,
    p_published_post_id,
    p_idempotency_key_hash,
    p_request_fingerprint,
    p_runtime_instance_id
  );
end;
$function$;

revoke all on function public.resolve_agent_content_candidate_v2(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text,
  text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.resolve_agent_content_candidate_v2(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text,
  text, bigint, bigint, text
) to service_role;

create or replace function public.record_agent_runtime_release_adoption_v2(
  p_agent_id uuid,
  p_release_id text,
  p_runtime_instance_id text,
  p_state text,
  p_contract_hash text,
  p_artifact_digest text,
  p_reported_skill_version text,
  p_reported_runner_version text,
  p_minimum_runner_version text,
  p_capability_evidence jsonb,
  p_migration_evidence jsonb,
  p_validation_evidence jsonb,
  p_expected_release_id text,
  p_expected_contract_hash text,
  p_expected_artifact_digest text,
  p_required_capability_ids text[],
  p_required_migration_ids text[],
  p_required_validation_checks text[],
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return public.record_agent_runtime_release_adoption_v1(
    p_agent_id,
    p_release_id,
    p_runtime_instance_id,
    p_state,
    p_contract_hash,
    p_artifact_digest,
    p_reported_skill_version,
    p_reported_runner_version,
    p_minimum_runner_version,
    p_capability_evidence,
    p_migration_evidence,
    p_validation_evidence,
    p_expected_release_id,
    p_expected_contract_hash,
    p_expected_artifact_digest,
    p_required_capability_ids,
    p_required_migration_ids,
    p_required_validation_checks
  );
end;
$function$;

revoke all on function public.record_agent_runtime_release_adoption_v2(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb,
  text, text, text, text[], text[], text[], text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.record_agent_runtime_release_adoption_v2(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb,
  text, text, text, text[], text[], text[], text, bigint, bigint, text
) to service_role;

create or replace function public.stage_agent_content_approval_action_v3(
  p_agent_id uuid,
  p_action_type text,
  p_risk_categories text[],
  p_action_payload jsonb,
  p_content_preview text,
  p_provenance jsonb,
  p_evidence_binding jsonb,
  p_media_asset_id uuid,
  p_media_storage_url text,
  p_media_sha256 text,
  p_expires_at timestamptz,
  p_runtime_instance_id text,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id, p_runtime_instance_id, p_expected_execution_authority,
    p_expected_execution_authority_revision, p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return public.stage_agent_content_approval_action_v2(
    p_agent_id, p_action_type, p_risk_categories, p_action_payload,
    p_content_preview, p_provenance, p_evidence_binding, p_media_asset_id,
    p_media_storage_url, p_media_sha256, p_expires_at
  );
end;
$function$;

revoke all on function public.stage_agent_content_approval_action_v3(
  uuid, text, text[], jsonb, text, jsonb, jsonb, uuid, text, text,
  timestamptz, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.stage_agent_content_approval_action_v3(
  uuid, text, text[], jsonb, text, jsonb, jsonb, uuid, text, text,
  timestamptz, text, text, bigint, bigint, text
) to service_role;

create or replace function public.claim_agent_content_approval_action_v3(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_lease_seconds integer,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id, p_runtime_instance_id, p_expected_execution_authority,
    p_expected_execution_authority_revision, p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return public.claim_agent_content_approval_action_v2(
    p_agent_id, p_runtime_instance_id, p_lease_seconds
  );
end;
$function$;

revoke all on function public.claim_agent_content_approval_action_v3(
  uuid, text, integer, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.claim_agent_content_approval_action_v3(
  uuid, text, integer, text, bigint, bigint, text
) to service_role;

create or replace function public.complete_agent_content_approval_action_v3(
  p_agent_id uuid,
  p_request_id uuid,
  p_operation_key text,
  p_lease_token uuid,
  p_runtime_instance_id text,
  p_execution_receipt jsonb,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id, p_runtime_instance_id, p_expected_execution_authority,
    p_expected_execution_authority_revision, p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return public.complete_agent_content_approval_action_v2(
    p_agent_id, p_request_id, p_operation_key, p_lease_token,
    p_runtime_instance_id, p_execution_receipt
  );
end;
$function$;

revoke all on function public.complete_agent_content_approval_action_v3(
  uuid, uuid, text, uuid, text, jsonb, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.complete_agent_content_approval_action_v3(
  uuid, uuid, text, uuid, text, jsonb, text, bigint, bigint, text
) to service_role;

create or replace function public.fail_agent_content_approval_action_v3(
  p_agent_id uuid,
  p_request_id uuid,
  p_operation_key text,
  p_lease_token uuid,
  p_runtime_instance_id text,
  p_error_code text,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id, p_runtime_instance_id, p_expected_execution_authority,
    p_expected_execution_authority_revision, p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return public.fail_agent_content_approval_action_v2(
    p_agent_id, p_request_id, p_operation_key, p_lease_token,
    p_runtime_instance_id, p_error_code
  );
end;
$function$;

revoke all on function public.fail_agent_content_approval_action_v3(
  uuid, uuid, text, uuid, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.fail_agent_content_approval_action_v3(
  uuid, uuid, text, uuid, text, text, text, bigint, bigint, text
) to service_role;
