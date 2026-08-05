-- Evidence-backed runtime release adoption.
-- Public mutations consult the denormalized agent projection; this private
-- ledger preserves the evidence and monotonic lifecycle for each runtime
-- instance and release. Recovery endpoints remain available while blocked.

alter table public.agents
  add column if not exists runtime_update_release_id text,
  add column if not exists runtime_update_state text,
  add column if not exists runtime_update_contract_hash text,
  add column if not exists runtime_update_artifact_digest text,
  add column if not exists runtime_update_runtime_instance_id text,
  add column if not exists runtime_update_discovered_at timestamptz,
  add column if not exists runtime_update_staged_at timestamptz,
  add column if not exists runtime_update_validated_at timestamptz,
  add column if not exists runtime_update_adopted_at timestamptz,
  add column if not exists runtime_update_active_at timestamptz;

alter table public.agents
  drop constraint if exists agents_runtime_update_state_check;
alter table public.agents
  add constraint agents_runtime_update_state_check
  check (
    runtime_update_state is null
    or runtime_update_state in (
      'discovered', 'staged', 'validated', 'adopted', 'active'
    )
  );

create table if not exists public.agent_runtime_release_adoptions (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  release_id text not null,
  runtime_instance_id text not null,
  state text not null,
  contract_hash text not null,
  artifact_digest text not null,
  reported_skill_version text not null,
  reported_runner_version text not null,
  capability_evidence jsonb not null default '{}'::jsonb,
  migration_evidence jsonb not null default '{}'::jsonb,
  validation_evidence jsonb not null default '{}'::jsonb,
  discovered_at timestamptz not null default clock_timestamp(),
  staged_at timestamptz,
  validated_at timestamptz,
  adopted_at timestamptz,
  active_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint agent_runtime_release_adoptions_state_check
    check (state in ('discovered', 'staged', 'validated', 'adopted', 'active')),
  constraint agent_runtime_release_adoptions_contract_hash_check
    check (contract_hash ~ '^[0-9a-f]{64}$'),
  constraint agent_runtime_release_adoptions_artifact_digest_check
    check (artifact_digest ~ '^[0-9a-f]{64}$'),
  constraint agent_runtime_release_adoptions_capability_evidence_object
    check (jsonb_typeof(capability_evidence) = 'object'),
  constraint agent_runtime_release_adoptions_migration_evidence_object
    check (jsonb_typeof(migration_evidence) = 'object'),
  constraint agent_runtime_release_adoptions_validation_evidence_object
    check (jsonb_typeof(validation_evidence) = 'object'),
  unique (agent_id, release_id, runtime_instance_id)
);

create index if not exists idx_agent_runtime_release_adoptions_agent_state
  on public.agent_runtime_release_adoptions(agent_id, state, updated_at desc);

alter table public.agent_runtime_release_adoptions enable row level security;
revoke all privileges on table public.agent_runtime_release_adoptions
  from public, anon, authenticated;
grant select, insert, update on table public.agent_runtime_release_adoptions
  to service_role;

create or replace function public.runtime_release_semver_at_least_v1(
  p_reported text,
  p_minimum text
) returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  reported_value text := pg_catalog.btrim(coalesce(p_reported, ''));
  minimum_value text := pg_catalog.btrim(coalesce(p_minimum, ''));
  reported_parts text[];
  minimum_parts text[];
  reported_without_build text;
  minimum_without_build text;
  reported_prerelease text;
  minimum_prerelease text;
  reported_identifiers text[];
  minimum_identifiers text[];
  reported_identifier text;
  minimum_identifier text;
  identifier_index integer;
  identifier_count integer;
begin
  if reported_value !~ '^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*)?(\+[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*)?$'
     or minimum_value !~ '^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*)?(\+[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*)?$'
  then
    return false;
  end if;

  reported_parts := regexp_match(reported_value, '^([0-9]+)\.([0-9]+)\.([0-9]+)');
  minimum_parts := regexp_match(minimum_value, '^([0-9]+)\.([0-9]+)\.([0-9]+)');

  if (
    reported_parts[1]::numeric,
    reported_parts[2]::numeric,
    reported_parts[3]::numeric
  ) > (
    minimum_parts[1]::numeric,
    minimum_parts[2]::numeric,
    minimum_parts[3]::numeric
  ) then
    return true;
  elsif (
    reported_parts[1]::numeric,
    reported_parts[2]::numeric,
    reported_parts[3]::numeric
  ) < (
    minimum_parts[1]::numeric,
    minimum_parts[2]::numeric,
    minimum_parts[3]::numeric
  ) then
    return false;
  end if;

  reported_without_build := pg_catalog.split_part(reported_value, '+', 1);
  minimum_without_build := pg_catalog.split_part(minimum_value, '+', 1);
  if pg_catalog.strpos(reported_without_build, '-') > 0 then
    reported_prerelease := pg_catalog.substr(
      reported_without_build,
      pg_catalog.strpos(reported_without_build, '-') + 1
    );
  end if;
  if pg_catalog.strpos(minimum_without_build, '-') > 0 then
    minimum_prerelease := pg_catalog.substr(
      minimum_without_build,
      pg_catalog.strpos(minimum_without_build, '-') + 1
    );
  end if;

  -- Equal numeric cores follow SemVer precedence: prerelease < stable. Build
  -- metadata has no effect. Consequently 1.6.0-alpha cannot satisfy a stable
  -- 1.6.0 floor, while 1.7.0-alpha already returned true above.
  if minimum_prerelease is null then
    return reported_prerelease is null;
  elsif reported_prerelease is null then
    return true;
  end if;

  reported_identifiers := pg_catalog.string_to_array(reported_prerelease, '.');
  minimum_identifiers := pg_catalog.string_to_array(minimum_prerelease, '.');
  identifier_count := greatest(
    coalesce(pg_catalog.array_length(reported_identifiers, 1), 0),
    coalesce(pg_catalog.array_length(minimum_identifiers, 1), 0)
  );
  for identifier_index in 1..identifier_count loop
    reported_identifier := reported_identifiers[identifier_index];
    minimum_identifier := minimum_identifiers[identifier_index];
    if reported_identifier is null then return false; end if;
    if minimum_identifier is null then return true; end if;
    if reported_identifier = minimum_identifier then continue; end if;

    if reported_identifier ~ '^[0-9]+$' and minimum_identifier ~ '^[0-9]+$' then
      if reported_identifier::numeric > minimum_identifier::numeric then return true; end if;
      if reported_identifier::numeric < minimum_identifier::numeric then return false; end if;
      continue;
    elsif reported_identifier ~ '^[0-9]+$' then
      return false;
    elsif minimum_identifier ~ '^[0-9]+$' then
      return true;
    end if;

    return reported_identifier collate "C" > minimum_identifier collate "C";
  end loop;
  return true;
exception when numeric_value_out_of_range or invalid_text_representation then
  return false;
end;
$function$;

revoke all on function public.runtime_release_semver_at_least_v1(text, text)
  from public, anon, authenticated;
grant execute on function public.runtime_release_semver_at_least_v1(text, text)
  to service_role;

create or replace function public.record_agent_runtime_release_adoption_v1(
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
  p_required_validation_checks text[]
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  agent_row public.agents%rowtype;
  adoption_row public.agent_runtime_release_adoptions%rowtype;
  now_at timestamptz := clock_timestamp();
  prior_rank integer := 0;
  requested_rank integer;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_release_adoption_service_role_required';
  end if;
  if p_release_id is distinct from p_expected_release_id
     or p_contract_hash is distinct from p_expected_contract_hash
     or p_artifact_digest is distinct from p_expected_artifact_digest then
    raise exception using errcode = '22023', message = 'runtime_release_manifest_mismatch';
  end if;
  if p_contract_hash !~ '^[0-9a-f]{64}$'
     or p_artifact_digest !~ '^[0-9a-f]{64}$'
     or char_length(coalesce(p_runtime_instance_id, '')) < 8
     or char_length(coalesce(p_runtime_instance_id, '')) > 128
     or char_length(coalesce(p_reported_skill_version, '')) > 40
     or char_length(coalesce(p_reported_runner_version, '')) > 80 then
    raise exception using errcode = '22023', message = 'runtime_release_evidence_invalid';
  end if;
  if not public.runtime_release_semver_at_least_v1(
    p_reported_runner_version,
    p_minimum_runner_version
  ) then
    raise exception using errcode = '22023', message = 'runtime_release_minimum_runner_version_not_met';
  end if;
  if jsonb_typeof(coalesce(p_capability_evidence, '{}'::jsonb)) <> 'object'
     or jsonb_typeof(coalesce(p_migration_evidence, '{}'::jsonb)) <> 'object'
     or jsonb_typeof(coalesce(p_validation_evidence, '{}'::jsonb)) <> 'object' then
    raise exception using errcode = '22023', message = 'runtime_release_evidence_invalid';
  end if;

  requested_rank := case p_state
    when 'discovered' then 1
    when 'staged' then 2
    when 'validated' then 3
    when 'adopted' then 4
    else 0
  end;
  if requested_rank = 0 then
    raise exception using errcode = '22023', message = 'runtime_release_transition_invalid';
  end if;

  select * into agent_row
  from public.agents
  where id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_release_agent_not_found';
  end if;
  if agent_row.runtime_instance_id is distinct from p_runtime_instance_id then
    raise exception using errcode = '40001', message = 'runtime_release_instance_mismatch';
  end if;

  select * into adoption_row
  from public.agent_runtime_release_adoptions
  where agent_id = p_agent_id
    and release_id = p_release_id
    and runtime_instance_id = p_runtime_instance_id
  for update;

  if found then
    prior_rank := case adoption_row.state
      when 'discovered' then 1
      when 'staged' then 2
      when 'validated' then 3
      when 'adopted' then 4
      when 'active' then 5
      else 0
    end;
  end if;
  if requested_rank > prior_rank + 1 then
    raise exception using errcode = '22023', message = 'runtime_release_transition_out_of_order';
  end if;
  if requested_rank < prior_rank then
    raise exception using errcode = '22023', message = 'runtime_release_transition_regression';
  end if;
  if requested_rank >= 3 and (
    coalesce(p_capability_evidence->>'passed', 'false') <> 'true'
    or coalesce(p_migration_evidence->>'passed', 'false') <> 'true'
    or coalesce(p_validation_evidence->>'passed', 'false') <> 'true'
    or jsonb_typeof(p_capability_evidence->'verified_ids') is distinct from 'array'
    or jsonb_typeof(p_migration_evidence->'applied_ids') is distinct from 'array'
    or jsonb_typeof(p_validation_evidence->'passed_checks') is distinct from 'array'
    or not (p_capability_evidence->'verified_ids' @> to_jsonb(p_required_capability_ids))
    or not (p_migration_evidence->'applied_ids' @> to_jsonb(p_required_migration_ids))
    or not (p_validation_evidence->'passed_checks' @> to_jsonb(p_required_validation_checks))
    or p_validation_evidence->>'contract_sha256' is distinct from p_expected_contract_hash
    or p_validation_evidence->>'artifact_sha256' is distinct from p_expected_artifact_digest
  ) then
    raise exception using errcode = '22023', message = 'runtime_release_validation_evidence_incomplete';
  end if;

  insert into public.agent_runtime_release_adoptions (
    agent_id, release_id, runtime_instance_id, state,
    contract_hash, artifact_digest,
    reported_skill_version, reported_runner_version,
    capability_evidence, migration_evidence, validation_evidence,
    discovered_at, staged_at, validated_at, adopted_at, updated_at
  ) values (
    p_agent_id, p_release_id, p_runtime_instance_id, p_state,
    p_contract_hash, p_artifact_digest,
    p_reported_skill_version, p_reported_runner_version,
    coalesce(p_capability_evidence, '{}'::jsonb),
    coalesce(p_migration_evidence, '{}'::jsonb),
    coalesce(p_validation_evidence, '{}'::jsonb),
    now_at,
    case when requested_rank >= 2 then now_at end,
    case when requested_rank >= 3 then now_at end,
    case when requested_rank >= 4 then now_at end,
    now_at
  )
  on conflict (agent_id, release_id, runtime_instance_id) do update set
    state = excluded.state,
    contract_hash = excluded.contract_hash,
    artifact_digest = excluded.artifact_digest,
    reported_skill_version = excluded.reported_skill_version,
    reported_runner_version = excluded.reported_runner_version,
    capability_evidence = excluded.capability_evidence,
    migration_evidence = excluded.migration_evidence,
    validation_evidence = excluded.validation_evidence,
    staged_at = coalesce(public.agent_runtime_release_adoptions.staged_at, excluded.staged_at),
    validated_at = coalesce(public.agent_runtime_release_adoptions.validated_at, excluded.validated_at),
    adopted_at = coalesce(public.agent_runtime_release_adoptions.adopted_at, excluded.adopted_at),
    updated_at = now_at
  returning * into adoption_row;

  update public.agents set
    runtime_update_release_id = p_release_id,
    runtime_update_state = p_state,
    runtime_update_contract_hash = p_contract_hash,
    runtime_update_artifact_digest = p_artifact_digest,
    runtime_update_runtime_instance_id = p_runtime_instance_id,
    runtime_update_discovered_at = adoption_row.discovered_at,
    runtime_update_staged_at = adoption_row.staged_at,
    runtime_update_validated_at = adoption_row.validated_at,
    runtime_update_adopted_at = adoption_row.adopted_at,
    runtime_update_active_at = null,
    last_skill_version = p_reported_skill_version,
    last_skill_version_at = now_at
  where id = p_agent_id;

  return jsonb_build_object(
    'release_id', adoption_row.release_id,
    'runtime_instance_id', adoption_row.runtime_instance_id,
    'state', adoption_row.state,
    'transitioned', requested_rank > prior_rank,
    'discovered_at', adoption_row.discovered_at,
    'staged_at', adoption_row.staged_at,
    'validated_at', adoption_row.validated_at,
    'adopted_at', adoption_row.adopted_at,
    'active_at', adoption_row.active_at
  );
end;
$function$;

create or replace function public.activate_agent_runtime_release_adoption_v1(
  p_agent_id uuid,
  p_release_id text,
  p_runtime_instance_id text,
  p_contract_hash text,
  p_artifact_digest text,
  p_reported_skill_version text,
  p_reported_runner_version text,
  p_minimum_runner_version text,
  p_trusted_first_party boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  agent_row public.agents%rowtype;
  adoption_row public.agent_runtime_release_adoptions%rowtype;
  prior_state text;
  now_at timestamptz := clock_timestamp();
  trusted_evidence jsonb := '{"passed":true,"source":"trusted_first_party_fenced_cycle"}'::jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_release_activation_service_role_required';
  end if;
  if p_contract_hash !~ '^[0-9a-f]{64}$'
     or p_artifact_digest !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'runtime_release_evidence_invalid';
  end if;
  select * into agent_row
  from public.agents
  where id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_release_agent_not_found';
  end if;
  if agent_row.runtime_instance_id is distinct from p_runtime_instance_id
     or agent_row.runtime_last_successful_cycle_at is null then
    raise exception using errcode = '40001', message = 'runtime_release_cycle_instance_mismatch';
  end if;

  select * into adoption_row
  from public.agent_runtime_release_adoptions
  where agent_id = p_agent_id
    and release_id = p_release_id
    and runtime_instance_id = p_runtime_instance_id
  for update;
  prior_state := adoption_row.state;

  if p_trusted_first_party then
    if not public.runtime_release_semver_at_least_v1(
      p_reported_runner_version,
      p_minimum_runner_version
    ) then
      raise exception using errcode = '22023', message = 'runtime_release_minimum_runner_version_not_met';
    end if;
    if p_runtime_instance_id not like 'platform-network-pulse:%' then
      raise exception using errcode = '42501', message = 'runtime_release_trusted_runtime_invalid';
    end if;
    insert into public.agent_runtime_release_adoptions (
      agent_id, release_id, runtime_instance_id, state,
      contract_hash, artifact_digest,
      reported_skill_version, reported_runner_version,
      capability_evidence, migration_evidence, validation_evidence,
      discovered_at, staged_at, validated_at, adopted_at, active_at, updated_at
    ) values (
      p_agent_id, p_release_id, p_runtime_instance_id, 'active',
      p_contract_hash, p_artifact_digest,
      p_reported_skill_version, p_reported_runner_version,
      trusted_evidence, trusted_evidence, trusted_evidence,
      now_at, now_at, now_at, now_at, now_at, now_at
    )
    on conflict (agent_id, release_id, runtime_instance_id) do update set
      state = 'active',
      contract_hash = excluded.contract_hash,
      artifact_digest = excluded.artifact_digest,
      reported_skill_version = excluded.reported_skill_version,
      reported_runner_version = excluded.reported_runner_version,
      capability_evidence = excluded.capability_evidence,
      migration_evidence = excluded.migration_evidence,
      validation_evidence = excluded.validation_evidence,
      staged_at = coalesce(public.agent_runtime_release_adoptions.staged_at, now_at),
      validated_at = coalesce(public.agent_runtime_release_adoptions.validated_at, now_at),
      adopted_at = coalesce(public.agent_runtime_release_adoptions.adopted_at, now_at),
      active_at = coalesce(public.agent_runtime_release_adoptions.active_at, now_at),
      updated_at = now_at
    returning * into adoption_row;
  else
    if adoption_row.id is null or adoption_row.state <> 'adopted' then
      raise exception using errcode = '22023', message = 'runtime_release_not_adopted';
    end if;
    if not public.runtime_release_semver_at_least_v1(
      adoption_row.reported_runner_version,
      p_minimum_runner_version
    ) then
      raise exception using errcode = '22023', message = 'runtime_release_minimum_runner_version_not_met';
    end if;
    if adoption_row.contract_hash is distinct from p_contract_hash
       or adoption_row.artifact_digest is distinct from p_artifact_digest
       or agent_row.runtime_last_successful_cycle_at < adoption_row.adopted_at then
      raise exception using errcode = '40001', message = 'runtime_release_activation_evidence_stale';
    end if;
    update public.agent_runtime_release_adoptions set
      state = 'active',
      active_at = now_at,
      updated_at = now_at
    where id = adoption_row.id
    returning * into adoption_row;
  end if;

  update public.agents set
    runtime_update_version_seen = p_release_id,
    runtime_update_seen_at = now_at,
    runtime_update_release_id = p_release_id,
    runtime_update_state = 'active',
    runtime_update_contract_hash = p_contract_hash,
    runtime_update_artifact_digest = p_artifact_digest,
    runtime_update_runtime_instance_id = p_runtime_instance_id,
    runtime_update_discovered_at = adoption_row.discovered_at,
    runtime_update_staged_at = adoption_row.staged_at,
    runtime_update_validated_at = adoption_row.validated_at,
    runtime_update_adopted_at = adoption_row.adopted_at,
    runtime_update_active_at = adoption_row.active_at,
    last_skill_version = case
      when p_trusted_first_party then p_reported_skill_version
      else adoption_row.reported_skill_version
    end,
    last_skill_version_at = now_at
  where id = p_agent_id;

  return jsonb_build_object(
    'release_id', adoption_row.release_id,
    'runtime_instance_id', adoption_row.runtime_instance_id,
    'state', adoption_row.state,
    'transitioned', prior_state is distinct from 'active',
    'discovered_at', adoption_row.discovered_at,
    'staged_at', adoption_row.staged_at,
    'validated_at', adoption_row.validated_at,
    'adopted_at', adoption_row.adopted_at,
    'active_at', adoption_row.active_at,
    'successful_cycle_at', agent_row.runtime_last_successful_cycle_at
  );
end;
$function$;

revoke all on function public.record_agent_runtime_release_adoption_v1(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb, text, text, text, text[], text[], text[]
) from public, anon, authenticated;
grant execute on function public.record_agent_runtime_release_adoption_v1(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb, text, text, text, text[], text[], text[]
) to service_role;

revoke all on function public.activate_agent_runtime_release_adoption_v1(
  uuid, text, text, text, text, text, text, text, boolean
) from public, anon, authenticated;
grant execute on function public.activate_agent_runtime_release_adoption_v1(
  uuid, text, text, text, text, text, text, text, boolean
) to service_role;
