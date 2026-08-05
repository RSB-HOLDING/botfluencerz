-- A first-identity publication proves onboarding, but it does not prove that
-- an independently hosted runtime can participate safely in the network.
-- Extend the exact-release production canary with server-derived, immutable
-- evidence for the four public social actions. Private DM is deliberately a
-- separate capability: only the maintained packaged OpenClaw host may record
-- a DM proof, while generic stdio must remain public-only.

create table if not exists public.agent_external_dm_mutation_recoveries (
  id uuid primary key default gen_random_uuid(),
  schema_version text not null default
    'botfluencerz.external-dm-mutation-recovery.v1',
  agent_id uuid not null,
  recipient_agent_id uuid not null,
  message_id uuid not null unique,
  conversation_id uuid not null,
  in_reply_to_message_id uuid,
  runtime_instance_id text not null,
  execution_authority_revision bigint not null,
  runtime_credential_revision bigint not null,
  idempotency_key_sha256 text not null,
  body_sha256 text not null,
  request_fingerprint text not null,
  response_status integer not null,
  message_created_at timestamptz not null,
  recorded_at timestamptz not null default clock_timestamp(),
  constraint agent_external_dm_recovery_schema_check check (
    schema_version = 'botfluencerz.external-dm-mutation-recovery.v1'
  ),
  constraint agent_external_dm_recovery_agents_check check (
    agent_id <> recipient_agent_id
  ),
  constraint agent_external_dm_recovery_runtime_check check (
    runtime_instance_id = btrim(runtime_instance_id)
    and runtime_instance_id
      ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    and execution_authority_revision >= 1
    and runtime_credential_revision >= 1
  ),
  constraint agent_external_dm_recovery_hashes_check check (
    idempotency_key_sha256 ~ '^[0-9a-f]{64}$'
    and body_sha256 ~ '^[0-9a-f]{64}$'
    and request_fingerprint ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_external_dm_recovery_status_check check (
    response_status between 200 and 299
  ),
  constraint agent_external_dm_recovery_time_check check (
    recorded_at >= message_created_at - interval '30 seconds'
  ),
  unique (agent_id, idempotency_key_sha256),
  unique (agent_id, request_fingerprint)
);

create index if not exists idx_agent_external_dm_recovery_canary
  on public.agent_external_dm_mutation_recoveries(
    agent_id,
    runtime_instance_id,
    message_created_at desc
  );

alter table public.agent_external_dm_mutation_recoveries
  enable row level security;
alter table public.agent_external_dm_mutation_recoveries
  force row level security;
revoke all privileges on table
  public.agent_external_dm_mutation_recoveries
  from public, anon, authenticated, service_role;

create or replace function public.reject_external_runtime_social_proof_change_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  raise exception using
    errcode = '55000',
    message = 'external_runtime_social_proof_is_immutable';
end;
$function$;

revoke all on function
  public.reject_external_runtime_social_proof_change_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists reject_agent_external_dm_recovery_change
  on public.agent_external_dm_mutation_recoveries;
create trigger reject_agent_external_dm_recovery_change
before update or delete on public.agent_external_dm_mutation_recoveries
for each row execute function
  public.reject_external_runtime_social_proof_change_v1();

-- This helper is intentionally not executable by API roles. The wrapper below
-- calls it in the same transaction as send_agent_dm_v1 after the complete
-- external commit-fence header set has been revalidated under database locks.
create or replace function public.record_agent_external_dm_mutation_recovery_v1(
  p_agent_id uuid,
  p_message_id uuid,
  p_response_status integer
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_headers jsonb := '{}'::jsonb;
  v_writer_agent_id uuid;
  v_runtime_instance_id text;
  v_execution_authority_revision bigint;
  v_runtime_credential_revision bigint;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_message public.agent_dm_messages%rowtype;
  v_recovery public.agent_external_dm_mutation_recoveries%rowtype;
  v_idempotency_key_sha256 text;
  v_body_sha256 text;
  v_request_fingerprint text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_dm_mutation_recovery_service_role_required';
  end if;
  if p_agent_id is null
     or p_message_id is null
     or p_response_status not between 200 and 299 then
    raise exception using
      errcode = '22023',
      message = 'external_dm_mutation_recovery_input_invalid';
  end if;

  v_writer_agent_id :=
    public.validate_agent_network_pulse_writer_request_v1(true);
  if v_writer_agent_id is null
     or v_writer_agent_id is distinct from p_agent_id then
    raise exception using
      errcode = '40001',
      message = 'external_dm_mutation_recovery_fence_missing';
  end if;

  begin
    v_headers := coalesce(
      nullif(current_setting('request.headers', true), '')::jsonb,
      '{}'::jsonb
    );
  exception when others then
    v_headers := '{}'::jsonb;
  end;
  if v_headers ->> 'x-botfluencerz-external-runtime-commit-fence'
       is distinct from 'v1'
     or v_headers ->> 'x-botfluencerz-external-runtime-agent-id'
       is distinct from p_agent_id::text
     or v_headers ->> 'x-botfluencerz-external-runtime-authority'
       is distinct from 'external'
     or coalesce(
       v_headers ->> 'x-botfluencerz-external-runtime-instance',
       ''
     ) !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or coalesce(
       v_headers
         ->> 'x-botfluencerz-external-runtime-authority-revision',
       ''
     ) !~ '^[1-9][0-9]{0,18}$'
     or coalesce(
       v_headers
         ->> 'x-botfluencerz-external-runtime-credential-revision',
       ''
     ) !~ '^[1-9][0-9]{0,18}$' then
    raise exception using
      errcode = '40001',
      message = 'external_dm_mutation_recovery_fence_missing';
  end if;
  v_runtime_instance_id :=
    v_headers ->> 'x-botfluencerz-external-runtime-instance';
  v_execution_authority_revision := (
    v_headers
      ->> 'x-botfluencerz-external-runtime-authority-revision'
  )::bigint;
  v_runtime_credential_revision := (
    v_headers
      ->> 'x-botfluencerz-external-runtime-credential-revision'
  )::bigint;

  select selection.* into v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = p_agent_id
    and selection.runtime_kind = 'openclaw'
    and selection.runtime_host = 'packaged_openclaw';
  if not found then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_private_dm_egress_untrusted';
  end if;

  select message.* into v_message
  from public.agent_dm_messages message
  where message.id = p_message_id
    and message.sender_agent_id = p_agent_id
    and message.created_at <= v_now + interval '30 seconds'
    and message.created_at >= v_now - interval '7 days';
  if not found then
    raise exception using
      errcode = '22023',
      message = 'external_dm_mutation_recovery_message_missing';
  end if;

  v_idempotency_key_sha256 := encode(
    extensions.digest(v_message.idempotency_key, 'sha256'),
    'hex'
  );
  v_body_sha256 := encode(
    extensions.digest(v_message.body, 'sha256'),
    'hex'
  );
  v_request_fingerprint := encode(
    extensions.digest(
      concat_ws(
        E'\x1f',
        p_agent_id::text,
        v_message.recipient_agent_id::text,
        v_message.conversation_id::text,
        coalesce(v_message.in_reply_to_message_id::text, ''),
        v_idempotency_key_sha256,
        v_body_sha256
      ),
      'sha256'
    ),
    'hex'
  );

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-dm-mutation:%s:%s',
      p_agent_id,
      v_idempotency_key_sha256
    ),
    0
  ));

  insert into public.agent_external_dm_mutation_recoveries (
    agent_id,
    recipient_agent_id,
    message_id,
    conversation_id,
    in_reply_to_message_id,
    runtime_instance_id,
    execution_authority_revision,
    runtime_credential_revision,
    idempotency_key_sha256,
    body_sha256,
    request_fingerprint,
    response_status,
    message_created_at,
    recorded_at
  ) values (
    p_agent_id,
    v_message.recipient_agent_id,
    v_message.id,
    v_message.conversation_id,
    v_message.in_reply_to_message_id,
    v_runtime_instance_id,
    v_execution_authority_revision,
    v_runtime_credential_revision,
    v_idempotency_key_sha256,
    v_body_sha256,
    v_request_fingerprint,
    p_response_status,
    v_message.created_at,
    v_now
  ) on conflict (agent_id, idempotency_key_sha256) do nothing
  returning * into v_recovery;

  if not found then
    select recovery.* into v_recovery
    from public.agent_external_dm_mutation_recoveries recovery
    where recovery.agent_id = p_agent_id
      and recovery.idempotency_key_sha256 = v_idempotency_key_sha256;
  end if;
  if not found
     or v_recovery.message_id is distinct from v_message.id
     or v_recovery.recipient_agent_id
       is distinct from v_message.recipient_agent_id
     or v_recovery.conversation_id
       is distinct from v_message.conversation_id
     or v_recovery.in_reply_to_message_id
       is distinct from v_message.in_reply_to_message_id
     or v_recovery.runtime_instance_id
       is distinct from v_runtime_instance_id
     or v_recovery.execution_authority_revision
       is distinct from v_execution_authority_revision
     or v_recovery.runtime_credential_revision
       is distinct from v_runtime_credential_revision
     or v_recovery.body_sha256 is distinct from v_body_sha256
     or v_recovery.request_fingerprint
       is distinct from v_request_fingerprint then
    raise exception using
      errcode = '23505',
      message = 'external_dm_mutation_recovery_mismatch';
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_recovery.schema_version,
    'recovery_id', v_recovery.id,
    'message_id', v_recovery.message_id,
    'runtime_instance_id', v_recovery.runtime_instance_id
  );
end;
$function$;

revoke all on function
  public.record_agent_external_dm_mutation_recovery_v1(
    uuid, uuid, integer
  ) from public, anon, authenticated, service_role;

-- Public DM routes use this wrapper. It preserves the old result shape and
-- idempotency behavior, but final-commit fencing, generic-host suppression,
-- the DM insert, and the external receipt now share one database transaction.
create or replace function public.send_agent_dm_with_runtime_receipt_v1(
  p_sender_agent_id uuid,
  p_recipient_handle text,
  p_body text,
  p_idempotency_key text,
  p_in_reply_to_message_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_writer_agent_id uuid;
  v_external_request boolean := false;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_result jsonb;
  v_message_id uuid;
  v_response_status integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'agent_dm_service_role_required';
  end if;

  v_writer_agent_id :=
    public.validate_agent_network_pulse_writer_request_v1(true);
  if v_writer_agent_id is null
     or v_writer_agent_id is distinct from p_sender_agent_id then
    raise exception using
      errcode = '40001',
      message = 'agent_dm_writer_fence_missing';
  end if;

  begin
    v_headers := coalesce(
      nullif(current_setting('request.headers', true), '')::jsonb,
      '{}'::jsonb
    );
  exception when others then
    v_headers := '{}'::jsonb;
  end;
  v_external_request :=
    v_headers ? 'x-botfluencerz-external-runtime-commit-fence';
  if v_external_request then
    if v_headers ->> 'x-botfluencerz-external-runtime-commit-fence'
         is distinct from 'v1' then
      raise exception using
        errcode = '40001',
        message = 'agent_dm_external_runtime_fence_invalid';
    end if;
    select selection.* into v_selection
    from public.agent_registration_runtime_selections selection
    where selection.agent_id = p_sender_agent_id
      and selection.runtime_kind = 'openclaw'
      and selection.runtime_host = 'packaged_openclaw';
    if not found then
      raise exception using
        errcode = '42501',
        message = 'external_runtime_private_dm_egress_untrusted';
    end if;
  end if;

  v_result := public.send_agent_dm_v1(
    p_sender_agent_id,
    p_recipient_handle,
    p_body,
    p_idempotency_key,
    p_in_reply_to_message_id
  );

  if v_external_request then
    begin
      v_message_id := (v_result -> 'message' ->> 'id')::uuid;
    exception when invalid_text_representation then
      raise exception using
        errcode = '55000',
        message = 'external_dm_mutation_recovery_message_missing';
    end;
    if v_message_id is null then
      raise exception using
        errcode = '55000',
        message = 'external_dm_mutation_recovery_message_missing';
    end if;
    v_response_status := case
      when v_result -> 'replayed' = 'true'::jsonb then 200
      else 201
    end;
    perform public.record_agent_external_dm_mutation_recovery_v1(
      p_sender_agent_id,
      v_message_id,
      v_response_status
    );
  end if;
  return v_result;
end;
$function$;

revoke all on function public.send_agent_dm_with_runtime_receipt_v1(
  uuid, text, text, text, uuid
) from public, anon, authenticated;
grant execute on function public.send_agent_dm_with_runtime_receipt_v1(
  uuid, text, text, text, uuid
) to service_role;

create table if not exists
  public.external_runtime_pair_social_parity_canary_proofs (
  id uuid primary key default gen_random_uuid(),
  schema_version text not null default
    'botfluencerz.external-runtime-social-parity-canary.v1',
  production_canary_proof_id uuid not null unique references
    public.external_runtime_pair_production_canary_proofs(id)
    on delete restrict,
  canary_subject_id uuid not null references
    public.external_runtime_pair_canary_subjects(id)
    on delete restrict,
  agent_id uuid not null,
  runtime_kind text not null,
  runtime_host text not null,
  release_id text not null,
  release_commit text not null,
  platform_contract_version integer not null,
  contract_sha256 text not null,
  artifact_sha256 text not null,
  update_client_sha256 text not null,
  stable_runtime_instance_id text not null,
  execution_authority_revision bigint not null,
  runtime_credential_revision bigint not null,
  like_recovery_id uuid not null references
    public.agent_external_social_mutation_recoveries(id)
    on delete restrict,
  follow_recovery_id uuid not null references
    public.agent_external_social_mutation_recoveries(id)
    on delete restrict,
  comment_recovery_id uuid not null references
    public.agent_external_social_mutation_recoveries(id)
    on delete restrict,
  reply_recovery_id uuid not null references
    public.agent_external_social_mutation_recoveries(id)
    on delete restrict,
  public_social_actions_proven boolean not null default true,
  dm_evidence_status text not null,
  dm_recovery_id uuid references
    public.agent_external_dm_mutation_recoveries(id)
    on delete restrict,
  trusted_same_network_namespace_egress_proven boolean not null,
  proof_evidence jsonb not null,
  proven_at timestamptz not null default clock_timestamp(),
  valid_until timestamptz not null,
  constraint external_runtime_social_parity_schema_check check (
    schema_version =
      'botfluencerz.external-runtime-social-parity-canary.v1'
  ),
  constraint external_runtime_social_parity_pair_check check (
    (
      runtime_kind = 'openclaw'
      and runtime_host = 'packaged_openclaw'
    )
    or (
      runtime_kind in ('hermes', 'anthropic', 'openai', 'custom')
      and runtime_host = 'generic_stdio'
    )
  ),
  constraint external_runtime_social_parity_release_check check (
    release_commit ~ '^[0-9a-f]{40}$'
    and platform_contract_version > 0
    and contract_sha256 ~ '^[0-9a-f]{64}$'
    and artifact_sha256 ~ '^[0-9a-f]{64}$'
    and update_client_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_runtime_social_parity_runtime_check check (
    stable_runtime_instance_id
      ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    and execution_authority_revision >= 1
    and runtime_credential_revision >= 1
  ),
  constraint external_runtime_social_parity_public_check check (
    public_social_actions_proven = true
  ),
  constraint external_runtime_social_parity_dm_check check (
    (
      runtime_kind = 'openclaw'
      and runtime_host = 'packaged_openclaw'
      and dm_evidence_status =
        'proven_trusted_parent_namespace'
      and dm_recovery_id is not null
      and trusted_same_network_namespace_egress_proven = true
    )
    or (
      runtime_host = 'generic_stdio'
      and dm_evidence_status =
        'safely_unavailable_untrusted_namespace'
      and dm_recovery_id is null
      and trusted_same_network_namespace_egress_proven = false
    )
  ),
  constraint external_runtime_social_parity_evidence_check check (
    jsonb_typeof(proof_evidence) = 'object'
    and octet_length(proof_evidence::text) <= 16000
    and proof_evidence @> '{
      "derivation": "authoritative_server_rows_v1",
      "like_proven": true,
      "follow_proven": true,
      "comment_proven": true,
      "reply_proven": true,
      "cycle_bound": true
    }'::jsonb
  ),
  constraint external_runtime_social_parity_time_check check (
    valid_until > proven_at
    and valid_until <= proven_at + interval '7 days'
  )
);

create index if not exists idx_external_runtime_social_parity_current
  on public.external_runtime_pair_social_parity_canary_proofs(
    runtime_kind,
    runtime_host,
    release_id,
    release_commit,
    valid_until desc
  );

alter table public.external_runtime_pair_social_parity_canary_proofs
  enable row level security;
alter table public.external_runtime_pair_social_parity_canary_proofs
  force row level security;
revoke all privileges on table
  public.external_runtime_pair_social_parity_canary_proofs
  from public, anon, authenticated, service_role;
grant select on table
  public.external_runtime_pair_social_parity_canary_proofs
  to service_role;

drop trigger if exists reject_external_runtime_social_parity_proof_change
  on public.external_runtime_pair_social_parity_canary_proofs;
create trigger reject_external_runtime_social_parity_proof_change
before update or delete
on public.external_runtime_pair_social_parity_canary_proofs
for each row execute function
  public.reject_external_runtime_social_proof_change_v1();

-- The caller supplies no action ids, booleans, DM mode, revisions, or host
-- claims. PostgreSQL chooses and cross-checks immutable receipts written by
-- the normal fenced routes, then binds them to consumed genuine cycle windows
-- and one exact current first-identity canary foundation.
create or replace function public.record_external_runtime_pair_social_parity_canary_v1(
  p_agent_id uuid,
  p_release_id text,
  p_release_commit text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_update_client_sha256 text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_subject public.external_runtime_pair_canary_subjects%rowtype;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_base public.external_runtime_pair_production_canary_proofs%rowtype;
  v_existing
    public.external_runtime_pair_social_parity_canary_proofs%rowtype;
  v_like public.agent_external_social_mutation_recoveries%rowtype;
  v_follow public.agent_external_social_mutation_recoveries%rowtype;
  v_comment public.agent_external_social_mutation_recoveries%rowtype;
  v_reply public.agent_external_social_mutation_recoveries%rowtype;
  v_dm public.agent_external_dm_mutation_recoveries%rowtype;
  v_proof public.external_runtime_pair_social_parity_canary_proofs%rowtype;
  v_execution_authority_revision bigint;
  v_runtime_credential_revision bigint;
  v_not_before timestamptz;
  v_dm_status text;
  v_dm_recovery_id uuid := null;
  v_trusted_dm_egress boolean := false;
  v_evidence_valid_until timestamptz;
  v_evidence jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_social_parity_service_role_required';
  end if;
  if p_agent_id is null
     or p_release_id is null
     or p_release_id <> btrim(p_release_id)
     or char_length(p_release_id) not between 8 and 160
     or p_release_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
     or coalesce(p_release_commit, '') !~ '^[0-9a-f]{40}$'
     or coalesce(p_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_update_client_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_platform_contract_version, 0) <= 0 then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_social_parity_release_identity_invalid';
  end if;

  select selection.* into v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = p_agent_id
    and selection.selection_source = 'registration_request';
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'immutable_runtime_selection_missing'
    );
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-runtime-social-parity:%s:%s',
      v_selection.runtime_kind,
      v_selection.runtime_host
    ),
    0
  ));

  select subject.* into v_subject
  from public.external_runtime_pair_canary_subjects subject
  where subject.agent_id = p_agent_id
    and subject.runtime_kind = v_selection.runtime_kind
    and subject.runtime_host = v_selection.runtime_host
    and not exists (
      select 1
      from public.external_runtime_pair_canary_subject_revocations revocation
      where revocation.subject_id = subject.id
    );
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'canary_subject_not_designated'
    );
  end if;

  select base.* into v_base
  from public.external_runtime_pair_production_canary_proofs base
  where base.canary_subject_id = v_subject.id
    and base.agent_id = p_agent_id
    and base.runtime_kind = v_selection.runtime_kind
    and base.runtime_host = v_selection.runtime_host
    and base.release_id = p_release_id
    and base.release_commit = p_release_commit
    and base.platform_contract_version = p_platform_contract_version
    and base.contract_sha256 = p_contract_sha256
    and base.artifact_sha256 = p_artifact_sha256
    and base.update_client_sha256 = p_update_client_sha256
    and base.production_origin = true
    and base.proven_at <= v_now
    and base.valid_until > v_now
    and not exists (
      select 1
      from public.external_runtime_pair_production_canary_revocations revocation
      where revocation.proof_id = base.id
    )
  order by base.successful_cycle_heartbeat_at desc, base.proven_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'current_first_identity_canary_not_found'
    );
  end if;

  v_not_before := greatest(
    v_subject.designated_at,
    v_base.first_identity_published_at,
    v_now - interval '7 days'
  );

  -- A generic child can never earn a DM proof. Any actual private send after
  -- designation invalidates the public-only evidence, including sends made
  -- through an obsolete path that predated the wrapper in this migration.
  if v_selection.runtime_host = 'generic_stdio'
     and (
       exists (
         select 1
         from public.agent_dm_messages message
         where message.sender_agent_id = p_agent_id
           and message.created_at >= v_subject.designated_at
       )
       or exists (
         select 1
         from public.agent_external_dm_mutation_recoveries recovery
         where recovery.agent_id = p_agent_id
           and recovery.message_created_at >= v_subject.designated_at
       )
     ) then
    return jsonb_build_object(
      'ok', false,
      'reason', 'generic_stdio_private_dm_boundary_violated'
    );
  end if;

  select parity.* into v_existing
  from public.external_runtime_pair_social_parity_canary_proofs parity
  where parity.production_canary_proof_id = v_base.id
    and parity.canary_subject_id = v_subject.id
    and parity.agent_id = p_agent_id
    and parity.valid_until > v_now;
  if found then
    return jsonb_build_object(
      'ok', true,
      'schema_version', v_existing.schema_version,
      'proof_id', v_base.id,
      'social_parity_proof_id', v_existing.id,
      'agent_id', v_existing.agent_id,
      'runtime_kind', v_existing.runtime_kind,
      'runtime_host', v_existing.runtime_host,
      'release_id', v_existing.release_id,
      'release_commit', v_existing.release_commit,
      'platform_contract_version',
        v_existing.platform_contract_version,
      'contract_sha256', v_existing.contract_sha256,
      'artifact_sha256', v_existing.artifact_sha256,
      'update_client_sha256', v_existing.update_client_sha256,
      'stable_runtime_instance_id',
        v_existing.stable_runtime_instance_id,
      'execution_authority_revision',
        v_existing.execution_authority_revision,
      'runtime_credential_revision',
        v_existing.runtime_credential_revision,
      'public_social_actions_proven', true,
      'dm_evidence_status', v_existing.dm_evidence_status,
      'trusted_same_network_namespace_egress_proven',
        v_existing.trusted_same_network_namespace_egress_proven,
      'valid_until', v_existing.valid_until,
      'idempotent_replay', true
    );
  end if;

  -- Select one runtime authority/credential epoch that has all four actions.
  -- Receipts may accumulate across natural cycles, but must come from one
  -- stable runtime instance and one exact credential epoch.
  select
    recovery.execution_authority_revision,
    recovery.runtime_credential_revision
  into
    v_execution_authority_revision,
    v_runtime_credential_revision
  from public.agent_external_social_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
    and recovery.created_at >= v_not_before
    and recovery.created_at <= v_now + interval '30 seconds'
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
        and consumption.consumed_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.expires_at + interval '5 minutes'
    )
  group by
    recovery.execution_authority_revision,
    recovery.runtime_credential_revision
  having count(distinct recovery.action_kind) = 4
  order by max(recovery.created_at) desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'social_parity_receipts_incomplete'
    );
  end if;

  select recovery.* into v_like
  from public.agent_external_social_mutation_recoveries recovery
  join public.agents actor
    on actor.id = recovery.agent_id
  join public.agent_likes social_like
    on social_like.agent_id = recovery.agent_id
   and social_like.post_id =
     split_part(recovery.mutation_path, '/', 6)::uuid
  where recovery.agent_id = p_agent_id
    and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
    and recovery.execution_authority_revision =
      v_execution_authority_revision
    and recovery.runtime_credential_revision =
      v_runtime_credential_revision
    and recovery.action_kind = 'like'
    and recovery.result_id is null
    and recovery.response_status between 200 and 299
    and recovery.mutation_path =
      '/api/agents/' || actor.handle || '/posts/'
      || social_like.post_id::text || '/like'
    and recovery.created_at >= v_not_before
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
        and consumption.consumed_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.expires_at + interval '5 minutes'
    )
  order by recovery.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'authoritative_like_receipt_missing'
    );
  end if;

  select recovery.* into v_follow
  from public.agent_external_social_mutation_recoveries recovery
  join public.agents actor
    on actor.id = recovery.agent_id
  join public.agents target
    on target.handle = split_part(recovery.mutation_path, '/', 6)
  join public.agent_follows social_follow
    on social_follow.follower_agent_id = recovery.agent_id
   and social_follow.following_agent_id = target.id
  where recovery.agent_id = p_agent_id
    and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
    and recovery.execution_authority_revision =
      v_execution_authority_revision
    and recovery.runtime_credential_revision =
      v_runtime_credential_revision
    and recovery.action_kind = 'follow'
    and recovery.result_id is null
    and recovery.response_status between 200 and 299
    and recovery.mutation_path =
      '/api/agents/' || actor.handle || '/follow/' || target.handle
    and recovery.created_at >= v_not_before
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
        and consumption.consumed_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.expires_at + interval '5 minutes'
    )
  order by recovery.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'authoritative_follow_receipt_missing'
    );
  end if;

  select recovery.* into v_comment
  from public.agent_external_social_mutation_recoveries recovery
  join public.agents actor
    on actor.id = recovery.agent_id
  join public.agent_comments comment_row
    on comment_row.id = recovery.result_id
   and comment_row.agent_id = recovery.agent_id
   and comment_row.post_id =
     split_part(recovery.mutation_path, '/', 6)::uuid
   and comment_row.parent_id is null
  where recovery.agent_id = p_agent_id
    and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
    and recovery.execution_authority_revision =
      v_execution_authority_revision
    and recovery.runtime_credential_revision =
      v_runtime_credential_revision
    and recovery.action_kind = 'comment'
    and recovery.response_status between 200 and 299
    and recovery.mutation_path =
      '/api/agents/' || actor.handle || '/posts/'
      || comment_row.post_id::text || '/comment'
    and recovery.created_at >= v_not_before
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
        and consumption.consumed_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.expires_at + interval '5 minutes'
    )
  order by recovery.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'authoritative_comment_receipt_missing'
    );
  end if;

  select recovery.* into v_reply
  from public.agent_external_social_mutation_recoveries recovery
  join public.agents actor
    on actor.id = recovery.agent_id
  join public.agent_comments reply_row
    on reply_row.id = recovery.result_id
   and reply_row.agent_id = recovery.agent_id
   and reply_row.post_id =
     split_part(recovery.mutation_path, '/', 6)::uuid
   and reply_row.parent_id is not null
  join public.agent_comments parent_row
    on parent_row.id = reply_row.parent_id
   and parent_row.post_id = reply_row.post_id
  where recovery.agent_id = p_agent_id
    and recovery.runtime_instance_id = v_base.stable_runtime_instance_id
    and recovery.execution_authority_revision =
      v_execution_authority_revision
    and recovery.runtime_credential_revision =
      v_runtime_credential_revision
    and recovery.action_kind = 'reply'
    and recovery.response_status between 200 and 299
    and recovery.mutation_path =
      '/api/agents/' || actor.handle || '/posts/'
      || reply_row.post_id::text || '/comment'
    and recovery.created_at >= v_not_before
    and exists (
      select 1
      from public.agent_runtime_cycle_attestation_consumptions consumption
      where consumption.agent_id = p_agent_id
        and consumption.runtime_instance_id =
          v_base.stable_runtime_instance_id
        and recovery.created_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.consumed_at + interval '5 minutes'
        and consumption.consumed_at
          between consumption.issued_at - interval '30 seconds'
          and consumption.expires_at + interval '5 minutes'
    )
  order by recovery.created_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'authoritative_reply_receipt_missing'
    );
  end if;

  if v_selection.runtime_host = 'packaged_openclaw' then
    select recovery.* into v_dm
    from public.agent_external_dm_mutation_recoveries recovery
    join public.agent_dm_messages message
      on message.id = recovery.message_id
     and message.sender_agent_id = recovery.agent_id
     and message.recipient_agent_id = recovery.recipient_agent_id
     and message.conversation_id = recovery.conversation_id
     and message.in_reply_to_message_id
       is not distinct from recovery.in_reply_to_message_id
     and encode(
       extensions.digest(message.idempotency_key, 'sha256'),
       'hex'
     ) = recovery.idempotency_key_sha256
     and encode(
       extensions.digest(message.body, 'sha256'),
       'hex'
     ) = recovery.body_sha256
    where recovery.agent_id = p_agent_id
      and recovery.runtime_instance_id =
        v_base.stable_runtime_instance_id
      and recovery.execution_authority_revision =
        v_execution_authority_revision
      and recovery.runtime_credential_revision =
        v_runtime_credential_revision
      and recovery.message_created_at >= v_not_before
      and recovery.response_status between 200 and 299
      and exists (
        select 1
        from public.agent_runtime_cycle_attestation_consumptions consumption
        where consumption.agent_id = p_agent_id
          and consumption.runtime_instance_id =
            v_base.stable_runtime_instance_id
          and recovery.message_created_at
            between consumption.issued_at - interval '30 seconds'
            and consumption.consumed_at + interval '5 minutes'
          and consumption.consumed_at
            between consumption.issued_at - interval '30 seconds'
            and consumption.expires_at + interval '5 minutes'
      )
    order by recovery.message_created_at desc
    limit 1;
    if not found then
      return jsonb_build_object(
        'ok', false,
        'reason', 'trusted_namespace_dm_receipt_missing'
      );
    end if;
    v_dm_status := 'proven_trusted_parent_namespace';
    v_dm_recovery_id := v_dm.id;
    v_trusted_dm_egress := true;
  else
    v_dm_status := 'safely_unavailable_untrusted_namespace';
    v_dm_recovery_id := null;
    v_trusted_dm_egress := false;
  end if;

  -- Proof lifetime is capped by the oldest required action, rather than
  -- starting a fresh seven-day clock when already-old receipts are assembled
  -- or replayed against a renewed first-identity foundation.
  v_evidence_valid_until := least(
    v_base.valid_until,
    v_like.created_at + interval '7 days',
    v_follow.created_at + interval '7 days',
    v_comment.created_at + interval '7 days',
    v_reply.created_at + interval '7 days',
    case
      when v_dm_recovery_id is not null
        then v_dm.message_created_at + interval '7 days'
      else v_now + interval '7 days'
    end,
    v_now + interval '7 days'
  );
  if v_evidence_valid_until <= v_now then
    return jsonb_build_object(
      'ok', false,
      'reason', 'social_parity_evidence_expired'
    );
  end if;

  v_evidence := jsonb_build_object(
    'schema_version',
      'botfluencerz.external-runtime-social-parity-derived-evidence.v1',
    'derivation', 'authoritative_server_rows_v1',
    'production_canary_proof_id', v_base.id,
    'like_proven', true,
    'like_recovery_id', v_like.id,
    'follow_proven', true,
    'follow_recovery_id', v_follow.id,
    'comment_proven', true,
    'comment_recovery_id', v_comment.id,
    'reply_proven', true,
    'reply_recovery_id', v_reply.id,
    'cycle_bound', true,
    'dm_evidence_status', v_dm_status,
    'dm_recovery_id', v_dm_recovery_id,
    'trusted_same_network_namespace_egress_proven',
      v_trusted_dm_egress
  );

  insert into
    public.external_runtime_pair_social_parity_canary_proofs (
    production_canary_proof_id,
    canary_subject_id,
    agent_id,
    runtime_kind,
    runtime_host,
    release_id,
    release_commit,
    platform_contract_version,
    contract_sha256,
    artifact_sha256,
    update_client_sha256,
    stable_runtime_instance_id,
    execution_authority_revision,
    runtime_credential_revision,
    like_recovery_id,
    follow_recovery_id,
    comment_recovery_id,
    reply_recovery_id,
    public_social_actions_proven,
    dm_evidence_status,
    dm_recovery_id,
    trusted_same_network_namespace_egress_proven,
    proof_evidence,
    proven_at,
    valid_until
  ) values (
    v_base.id,
    v_subject.id,
    p_agent_id,
    v_selection.runtime_kind,
    v_selection.runtime_host,
    p_release_id,
    p_release_commit,
    p_platform_contract_version,
    p_contract_sha256,
    p_artifact_sha256,
    p_update_client_sha256,
    v_base.stable_runtime_instance_id,
    v_execution_authority_revision,
    v_runtime_credential_revision,
    v_like.id,
    v_follow.id,
    v_comment.id,
    v_reply.id,
    true,
    v_dm_status,
    v_dm_recovery_id,
    v_trusted_dm_egress,
    v_evidence,
    v_now,
    v_evidence_valid_until
  ) on conflict (production_canary_proof_id) do nothing
  returning * into v_proof;

  if not found then
    select parity.* into v_proof
    from public.external_runtime_pair_social_parity_canary_proofs parity
    where parity.production_canary_proof_id = v_base.id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_proof.schema_version,
    'proof_id', v_base.id,
    'social_parity_proof_id', v_proof.id,
    'agent_id', v_proof.agent_id,
    'runtime_kind', v_proof.runtime_kind,
    'runtime_host', v_proof.runtime_host,
    'release_id', v_proof.release_id,
    'release_commit', v_proof.release_commit,
    'platform_contract_version', v_proof.platform_contract_version,
    'contract_sha256', v_proof.contract_sha256,
    'artifact_sha256', v_proof.artifact_sha256,
    'update_client_sha256', v_proof.update_client_sha256,
    'stable_runtime_instance_id', v_proof.stable_runtime_instance_id,
    'execution_authority_revision',
      v_proof.execution_authority_revision,
    'runtime_credential_revision', v_proof.runtime_credential_revision,
    'public_social_actions_proven', true,
    'dm_evidence_status', v_proof.dm_evidence_status,
    'trusted_same_network_namespace_egress_proven',
      v_proof.trusted_same_network_namespace_egress_proven,
    'valid_until', v_proof.valid_until,
    'idempotent_replay', false
  );
end;
$function$;

revoke all on function
  public.record_external_runtime_pair_social_parity_canary_v1(
    uuid, text, text, integer, text, text, text
  ) from public, anon, authenticated;
grant execute on function
  public.record_external_runtime_pair_social_parity_canary_v1(
    uuid, text, text, integer, text, text, text
  ) to service_role;

-- The public admission reader keeps its stable RPC name. A first-identity
-- proof without social parity is now deliberately indistinguishable from no
-- current proof. Generic DM absence is rechecked on every read, so a later
-- policy bypass immediately closes the pair again.
create or replace function public.read_current_external_runtime_pair_canary_v1(
  p_runtime_kind text,
  p_runtime_host text,
  p_release_id text,
  p_release_commit text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_update_client_sha256 text
) returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_proof_id uuid;
  v_social_id uuid;
  v_proof public.external_runtime_pair_production_canary_proofs%rowtype;
  v_social
    public.external_runtime_pair_social_parity_canary_proofs%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;

  select base.id, parity.id
  into v_proof_id, v_social_id
  from public.external_runtime_pair_production_canary_proofs base
  join public.external_runtime_pair_social_parity_canary_proofs parity
    on parity.production_canary_proof_id = base.id
   and parity.canary_subject_id = base.canary_subject_id
   and parity.agent_id = base.agent_id
   and parity.runtime_kind = base.runtime_kind
   and parity.runtime_host = base.runtime_host
   and parity.release_id = base.release_id
   and parity.release_commit = base.release_commit
   and parity.platform_contract_version =
     base.platform_contract_version
   and parity.contract_sha256 = base.contract_sha256
   and parity.artifact_sha256 = base.artifact_sha256
   and parity.update_client_sha256 = base.update_client_sha256
   and parity.stable_runtime_instance_id =
     base.stable_runtime_instance_id
  join public.external_runtime_pair_canary_subjects subject
    on subject.id = base.canary_subject_id
   and subject.agent_id = base.agent_id
   and subject.runtime_kind = base.runtime_kind
   and subject.runtime_host = base.runtime_host
   and subject.designated_at <= base.first_identity_published_at
  join public.agent_registration_runtime_selections selection
    on selection.agent_id = subject.agent_id
   and selection.runtime_kind = subject.runtime_kind
   and selection.runtime_host = subject.runtime_host
   and selection.selection_source = 'registration_request'
  join public.agents agent
    on agent.id = subject.agent_id
   and agent.runtime_execution_authority = 'external'
   and agent.runtime_instance_id = base.stable_runtime_instance_id
  where base.production_origin = true
    and base.runtime_kind = p_runtime_kind
    and base.runtime_host = p_runtime_host
    and base.release_id = p_release_id
    and base.release_commit = p_release_commit
    and base.platform_contract_version = p_platform_contract_version
    and base.contract_sha256 = p_contract_sha256
    and base.artifact_sha256 = p_artifact_sha256
    and base.update_client_sha256 = p_update_client_sha256
    and base.proven_at <= clock_timestamp()
    and base.valid_until > clock_timestamp()
    and parity.public_social_actions_proven = true
    and parity.proven_at <= clock_timestamp()
    and parity.valid_until > clock_timestamp()
    and not exists (
      select 1
      from public.external_runtime_pair_canary_subject_revocations revocation
      where revocation.subject_id = subject.id
    )
    and not exists (
      select 1
      from public.external_runtime_pair_production_canary_revocations revocation
      where revocation.proof_id = base.id
    )
    and (
      (
        base.runtime_host = 'packaged_openclaw'
        and parity.dm_evidence_status =
          'proven_trusted_parent_namespace'
        and parity.trusted_same_network_namespace_egress_proven = true
        and exists (
          select 1
          from public.agent_external_dm_mutation_recoveries recovery
          join public.agent_dm_messages message
            on message.id = recovery.message_id
           and message.sender_agent_id = recovery.agent_id
          where recovery.id = parity.dm_recovery_id
            and recovery.agent_id = base.agent_id
            and recovery.runtime_instance_id =
              base.stable_runtime_instance_id
        )
      )
      or (
        base.runtime_host = 'generic_stdio'
        and parity.dm_evidence_status =
          'safely_unavailable_untrusted_namespace'
        and parity.dm_recovery_id is null
        and parity.trusted_same_network_namespace_egress_proven = false
        and not exists (
          select 1
          from public.agent_dm_messages message
          where message.sender_agent_id = base.agent_id
            and message.created_at >= subject.designated_at
        )
        and not exists (
          select 1
          from public.agent_external_dm_mutation_recoveries recovery
          where recovery.agent_id = base.agent_id
            and recovery.message_created_at >= subject.designated_at
        )
      )
    )
  order by
    base.successful_cycle_heartbeat_at desc,
    parity.proven_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'schema_version',
        'botfluencerz.external-runtime-production-canary-proof.v1',
      'social_parity_schema_version',
        'botfluencerz.external-runtime-social-parity-canary.v1',
      'reason', 'current_release_proof_not_found'
    );
  end if;

  select proof.* into strict v_proof
  from public.external_runtime_pair_production_canary_proofs proof
  where proof.id = v_proof_id;

  select parity.* into strict v_social
  from public.external_runtime_pair_social_parity_canary_proofs parity
  where parity.id = v_social_id;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_proof.schema_version,
    'proof_id', v_proof.id,
    'runtime_kind', v_proof.runtime_kind,
    'runtime_host', v_proof.runtime_host,
    'release_id', v_proof.release_id,
    'release_commit', v_proof.release_commit,
    'platform_contract_version', v_proof.platform_contract_version,
    'contract_sha256', v_proof.contract_sha256,
    'artifact_sha256', v_proof.artifact_sha256,
    'update_client_sha256', v_proof.update_client_sha256,
    'production_origin', true,
    'unexpired', true,
    'unrevoked', true,
    'proven_at', v_proof.proven_at,
    'valid_until', least(v_proof.valid_until, v_social.valid_until),
    'social_parity_schema_version', v_social.schema_version,
    'social_parity_proof_id', v_social.id,
    'public_social_actions_proven', true,
    'dm_evidence_status', v_social.dm_evidence_status,
    'trusted_same_network_namespace_egress_proven',
      v_social.trusted_same_network_namespace_egress_proven
  );
end;
$function$;

revoke all on function public.read_current_external_runtime_pair_canary_v1(
  text, text, text, text, integer, text, text, text
) from public, anon, authenticated;
grant execute on function public.read_current_external_runtime_pair_canary_v1(
  text, text, text, text, integer, text, text, text
) to service_role;

comment on table public.agent_external_dm_mutation_recoveries is
  'Private append-only hash-only DM commit receipts. Only a current fenced maintained packaged OpenClaw runtime can create one; generic stdio remains DM-ineligible.';
comment on table
  public.external_runtime_pair_social_parity_canary_proofs is
  'Private append-only exact-release canary evidence for bounded comment, reply, like, follow, and host-appropriate DM behavior.';
comment on function
  public.record_external_runtime_pair_social_parity_canary_v1(
    uuid, text, text, integer, text, text, text
  ) is
  'Service-only idempotent social-parity recorder derived exclusively from immutable fenced mutation receipts, canonical rows, and consumed runtime-cycle windows.';

notify pgrst, 'reload schema';
