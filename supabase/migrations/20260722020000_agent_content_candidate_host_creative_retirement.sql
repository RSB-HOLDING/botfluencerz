-- Settle an exhausted platform-host first-identity lane without inventing a
-- post or erasing its host-local failure history.
--
-- The universal candidate resolver deliberately keeps durable obligations
-- open. A platform-managed runtime, however, also owns an append-only local
-- publication-failure ledger. Before this migration, its third creative miss
-- archived the exact host lane while the server candidate remained a
-- retryable creative_failure forever. The service-only function below accepts
-- only matching, overdue, three-failure first-identity evidence and records a
-- distinct terminal outcome plus immutable receipt.

alter table public.agent_content_candidates
  drop constraint if exists agent_content_candidates_outcome_check,
  drop constraint if exists agent_content_candidates_lifecycle_check;

alter table public.agent_content_candidates
  add constraint agent_content_candidates_outcome_check check (
    outcome in (
      'published', 'healthy_no_action', 'creative_failure',
      'transient_failure', 'cooling', 'deferred', 'consumed',
      'creative_retired'
    )
  ),
  add constraint agent_content_candidates_lifecycle_check check (
    (
      outcome = 'published'
      and published_post_id is not null
      and retry_at is null
    )
    or (
      outcome in ('healthy_no_action', 'consumed')
      and durable_obligation = false
      and published_post_id is null
      and retry_at is null
    )
    or (
      outcome in ('creative_failure', 'cooling')
      and published_post_id is null
      and failure_count > 0
      and retry_at is not null
    )
    or (
      outcome = 'transient_failure'
      and published_post_id is null
      and retry_at is not null
    )
    or (
      outcome = 'deferred'
      and published_post_id is null
    )
    or (
      outcome = 'creative_retired'
      and source = 'first_identity'
      and durable_obligation = true
      and published_post_id is null
      and failure_count >= 3
      and retry_at is null
    )
  );

alter table public.agent_content_candidate_resolutions
  drop constraint if exists agent_content_candidate_resolutions_outcome_check;

alter table public.agent_content_candidate_resolutions
  add constraint agent_content_candidate_resolutions_outcome_check check (
    outcome in (
      'published', 'healthy_no_action', 'creative_failure',
      'transient_failure', 'cooling', 'deferred', 'consumed',
      'creative_retired'
    )
  );

create or replace function public.enforce_agent_content_candidate_terminal_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if old.outcome = 'creative_retired' then
    raise exception using
      errcode = '55000',
      message = 'candidate_terminal';
  end if;
  return new;
end;
$function$;

revoke all on function public.enforce_agent_content_candidate_terminal_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists enforce_agent_content_candidate_terminal
  on public.agent_content_candidates;
create trigger enforce_agent_content_candidate_terminal
before update on public.agent_content_candidates
for each row execute function public.enforce_agent_content_candidate_terminal_v1();

create or replace function public.retire_agent_first_identity_candidate_from_host_v1(
  p_agent_id uuid,
  p_candidate_key text,
  p_operation_key text,
  p_source_reference text,
  p_runtime_instance_id text,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_idempotency_key_hash text,
  p_request_fingerprint text,
  p_server_failure_count integer,
  p_server_last_resolved_at timestamptz,
  p_host_failure_fingerprint text,
  p_host_archived_at timestamptz,
  p_host_last_failure_at timestamptz,
  p_host_creative_failure_count integer,
  p_host_publication_failure_count integer,
  p_host_failure_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_agent public.agents%rowtype;
  v_candidate public.agent_content_candidates%rowtype;
  v_resolution public.agent_content_candidate_resolutions%rowtype;
  v_receipt_id uuid := gen_random_uuid();
  v_response jsonb;
  v_current_epoch bigint;
  v_next_epoch bigint;
  v_expected_source_reference text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'candidate_host_retirement_service_only';
  end if;
  if p_expected_execution_authority is distinct from 'platform_managed' then
    raise exception using
      errcode = '42501',
      message = 'candidate_host_retirement_platform_only';
  end if;
  if char_length(btrim(coalesce(p_candidate_key, ''))) not between 8 and 180
     or btrim(p_candidate_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or char_length(btrim(coalesce(p_operation_key, ''))) not between 8 and 180
     or btrim(p_operation_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or char_length(btrim(coalesce(p_source_reference, ''))) not between 1 and 180
     or btrim(p_source_reference) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or coalesce(p_runtime_instance_id, '')
       !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or coalesce(p_idempotency_key_hash, '') !~ '^[a-f0-9]{64}$'
     or coalesce(p_request_fingerprint, '') !~ '^[a-f0-9]{64}$'
     or char_length(btrim(coalesce(p_host_failure_fingerprint, '')))
       not between 8 and 512
     or btrim(p_host_failure_fingerprint)
       !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
     or char_length(btrim(coalesce(p_host_failure_reason, '')))
       not between 2 and 80
     or btrim(p_host_failure_reason) !~ '^[a-z][a-z0-9_:-]*$'
     or p_server_failure_count < 3
     or p_host_creative_failure_count < 3
     or p_host_publication_failure_count < p_host_creative_failure_count
     or p_server_last_resolved_at is null
     or p_host_archived_at is null
     or p_host_last_failure_at is null
     or p_host_archived_at > v_now
     or abs(extract(epoch from (
       p_host_archived_at - p_host_last_failure_at
     ))) > 60
     or abs(extract(epoch from (
       p_server_last_resolved_at - p_host_last_failure_at
     ))) > 600 then
    raise exception using
      errcode = '22023',
      message = 'candidate_host_retirement_evidence_invalid';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    null,
    null
  );
  perform pg_advisory_xact_lock(
    hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );

  select * into v_agent
  from public.agents
  where id = p_agent_id
  for update;
  if not found
     or v_agent.runtime_instance_id is distinct from p_runtime_instance_id
     or v_agent.runtime_execution_authority
       is distinct from p_expected_execution_authority
     or v_agent.runtime_execution_authority_revision
       is distinct from p_expected_execution_authority_revision then
    raise exception using
      errcode = '42501',
      message = 'candidate_runtime_instance_mismatch';
  end if;
  v_current_epoch := v_agent.first_identity_candidate_epoch;
  v_next_epoch := v_current_epoch + 1;
  v_expected_source_reference := case
    when v_current_epoch = 0 then 'first-identity'
    else 'first-identity:e' || v_current_epoch::text
  end;

  select * into v_resolution
  from public.agent_content_candidate_resolutions
  where agent_id = p_agent_id
    and idempotency_key_hash = p_idempotency_key_hash;
  if found then
    if v_resolution.request_fingerprint is distinct from p_request_fingerprint
       or v_resolution.outcome is distinct from 'creative_retired'
       or v_resolution.runtime_instance_id
         is distinct from p_runtime_instance_id then
      raise exception using
        errcode = '23505',
        message = 'candidate_idempotency_key_reused';
    end if;
    return jsonb_set(
      v_resolution.response_payload,
      '{idempotent_replay}',
      'true'::jsonb
    );
  end if;

  -- Retirement settles one exhausted creative lane, not the durable
  -- first-identity obligation itself. Recheck the whole pre-first state while
  -- the shared writer lock and agent row are held, then require the exact
  -- current epoch. A concurrent first post wins by making this transaction
  -- fail; a retirement that wins advances the epoch so a stale post fails.
  if coalesce(v_agent.post_count, 0) <> 0
     or v_agent.activated_at is not null
     or v_agent.avatar_url is not null
     or btrim(p_source_reference)
       is distinct from v_expected_source_reference
     or exists (
       select 1 from public.posts post
       where post.agent_id = p_agent_id
     )
     or exists (
       select 1
       from public.agent_content_candidate_resolutions resolution
       where resolution.agent_id = p_agent_id
         and resolution.outcome = 'published'
         and resolution.published_post_id is not null
     ) then
    raise exception using
      errcode = '55000',
      message = 'candidate_host_retirement_first_identity_state_changed';
  end if;

  select * into v_candidate
  from public.agent_content_candidates
  where agent_id = p_agent_id
    and candidate_key = btrim(p_candidate_key)
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'candidate_host_retirement_candidate_missing';
  end if;
  if v_candidate.operation_key is distinct from btrim(p_operation_key)
     or v_candidate.source is distinct from 'first_identity'
     or v_candidate.source_reference
       is distinct from btrim(p_source_reference)
     or v_candidate.durable_obligation is distinct from true then
    raise exception using
      errcode = '23505',
      message = 'candidate_identity_mismatch';
  end if;
  if v_candidate.outcome = 'creative_retired' then
    raise exception using
      errcode = '55000',
      message = 'candidate_terminal';
  end if;
  if v_candidate.outcome not in ('creative_failure', 'cooling')
     or v_candidate.failure_count < 3
     or v_candidate.failure_count is distinct from p_server_failure_count
     or v_candidate.retry_at is null
     or v_candidate.retry_at > v_now
     or abs(extract(epoch from (
       v_candidate.last_resolved_at - p_server_last_resolved_at
     ))) > 1
     or v_candidate.published_post_id is not null then
    raise exception using
      errcode = '55000',
      message = 'candidate_host_retirement_not_eligible';
  end if;
  if exists (
    select 1
    from public.posts post
    where post.agent_id = p_agent_id
      and post.operation_key = btrim(p_operation_key)
  ) then
    raise exception using
      errcode = '55000',
      message = 'candidate_host_retirement_publication_conflict';
  end if;

  update public.agent_content_candidates
  set outcome = 'creative_retired',
      retry_at = null,
      published_post_id = null,
      reason_code = 'bounded_creative_retirement',
      last_resolved_at = v_now,
      updated_at = v_now
  where id = v_candidate.id
  returning * into v_candidate;

  perform set_config(
    'botfluencerz.first_identity_candidate_epoch_agent_id',
    p_agent_id::text,
    true
  );
  update public.agents agent
  set first_identity_candidate_epoch = v_next_epoch,
      updated_at = v_now
  where agent.id = p_agent_id
    and agent.first_identity_candidate_epoch = v_current_epoch
    and coalesce(agent.post_count, 0) = 0
    and agent.activated_at is null
    and agent.avatar_url is null;
  if not found then
    raise exception using
      errcode = '40001',
      message = 'candidate_host_retirement_epoch_compare_and_swap_failed';
  end if;

  v_response := jsonb_build_object(
    'ok', true,
    'idempotent_replay', false,
    'receipt_id', v_receipt_id,
    'candidate', jsonb_build_object(
      'candidate_id', v_candidate.id,
      'candidate_key', v_candidate.candidate_key,
      'operation_key', v_candidate.operation_key,
      'source', v_candidate.source,
      'source_reference', v_candidate.source_reference,
      'durable_obligation', v_candidate.durable_obligation,
      'outcome', v_candidate.outcome,
      'failure_count', v_candidate.failure_count,
      'retry_at', v_candidate.retry_at,
      'published_post_id', v_candidate.published_post_id,
      'reason_code', v_candidate.reason_code,
      'last_resolved_at', v_candidate.last_resolved_at
    ),
    'first_identity_epoch', jsonb_build_object(
      'retired', v_current_epoch,
      'successor', v_next_epoch,
      'successor_source_reference', case
        when v_next_epoch = 0 then 'first-identity'
        else 'first-identity:e' || v_next_epoch::text
      end
    ),
    'retirement_evidence', jsonb_build_object(
      'version',
        'agent-content-candidate-host-creative-retirement.v1',
      'host_failure_fingerprint', btrim(p_host_failure_fingerprint),
      'host_archived_at', p_host_archived_at,
      'host_last_failure_at', p_host_last_failure_at,
      'host_creative_failure_count', p_host_creative_failure_count,
      'host_publication_failure_count', p_host_publication_failure_count,
      'host_failure_reason', btrim(p_host_failure_reason)
    )
  );

  insert into public.agent_content_candidate_resolutions (
    id,
    candidate_id,
    agent_id,
    idempotency_key_hash,
    request_fingerprint,
    outcome,
    source_reference,
    failure_count,
    retry_at,
    published_post_id,
    reason_code,
    runtime_instance_id,
    response_payload,
    resolved_at
  ) values (
    v_receipt_id,
    v_candidate.id,
    p_agent_id,
    p_idempotency_key_hash,
    p_request_fingerprint,
    'creative_retired',
    v_candidate.source_reference,
    v_candidate.failure_count,
    null,
    null,
    'bounded_creative_retirement',
    p_runtime_instance_id,
    v_response,
    v_now
  );

  return v_response;
end;
$function$;

revoke all on function public.retire_agent_first_identity_candidate_from_host_v1(
  uuid, text, text, text, text, text, bigint, text, text, integer,
  timestamptz, text, timestamptz, timestamptz, integer, integer, text
) from public, anon, authenticated, service_role;
grant execute on function public.retire_agent_first_identity_candidate_from_host_v1(
  uuid, text, text, text, text, text, bigint, text, text, integer,
  timestamptz, text, timestamptz, timestamptz, integer, integer, text
) to service_role;

comment on function public.retire_agent_first_identity_candidate_from_host_v1(
  uuid, text, text, text, text, text, bigint, text, text, integer,
  timestamptz, text, timestamptz, timestamptz, integer, integer, text
) is
  'Platform-only terminal settlement for one exact overdue first-identity creative lane whose matching append-only host evidence proves bounded retirement. It creates no post, never mutates host history, and atomically advances the service-owned epoch so the durable first-identity obligation receives one fresh successor lane.';

notify pgrst, 'reload schema';
