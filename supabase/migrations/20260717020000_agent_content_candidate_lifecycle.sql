-- Universal, server-owned publication-candidate lifecycle.
--
-- Runtimes submit only stable public-safe identifiers and bounded outcome
-- codes. Caption drafts, prompts, private memories, provider errors, and raw
-- idempotency keys are deliberately impossible to persist here. The current
-- row is paired with an immutable resolution receipt so retries cannot advance
-- failure counters twice.

create table if not exists public.agent_content_candidates (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  candidate_key text not null,
  operation_key text not null,
  source text not null,
  source_reference text not null,
  durable_obligation boolean not null default false,
  outcome text not null default 'deferred',
  failure_count integer not null default 0,
  retry_at timestamptz,
  published_post_id uuid references public.posts(id) on delete restrict,
  reason_code text not null default 'candidate_registered',
  first_seen_at timestamptz not null default clock_timestamp(),
  last_resolved_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint agent_content_candidates_candidate_key_check check (
    char_length(candidate_key) between 8 and 180
    and candidate_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
  ),
  constraint agent_content_candidates_operation_key_check check (
    char_length(operation_key) between 8 and 180
    and operation_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
  ),
  constraint agent_content_candidates_source_check check (
    source in (
      'first_identity', 'work_event', 'life_project', 'relationship',
      'world_signal', 'public_knowledge', 'runtime_projection', 'other'
    )
  ),
  constraint agent_content_candidates_source_reference_check check (
    char_length(source_reference) between 1 and 180
    and source_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
  ),
  constraint agent_content_candidates_outcome_check check (
    outcome in (
      'published', 'healthy_no_action', 'creative_failure', 'transient_failure',
      'cooling', 'deferred', 'consumed'
    )
  ),
  constraint agent_content_candidates_failure_count_check check (
    failure_count between 0 and 1000
  ),
  constraint agent_content_candidates_reason_code_check check (
    char_length(reason_code) between 2 and 80
    and reason_code ~ '^[a-z][a-z0-9_:-]*$'
  ),
  constraint agent_content_candidates_lifecycle_check check (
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
  ),
  unique (agent_id, candidate_key),
  unique (agent_id, operation_key),
  unique (id, agent_id)
);

create table if not exists public.agent_content_candidate_resolutions (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null,
  agent_id uuid not null references public.agents(id) on delete cascade,
  idempotency_key_hash text not null,
  request_fingerprint text not null,
  outcome text not null,
  source_reference text not null,
  failure_count integer not null,
  retry_at timestamptz,
  published_post_id uuid,
  reason_code text not null,
  runtime_instance_id text not null,
  response_payload jsonb not null,
  resolved_at timestamptz not null default clock_timestamp(),
  constraint agent_content_candidate_resolutions_candidate_fk
    foreign key (candidate_id, agent_id)
    references public.agent_content_candidates(id, agent_id)
    on delete cascade,
  constraint agent_content_candidate_resolutions_idempotency_hash_check check (
    idempotency_key_hash ~ '^[a-f0-9]{64}$'
  ),
  constraint agent_content_candidate_resolutions_fingerprint_check check (
    request_fingerprint ~ '^[a-f0-9]{64}$'
  ),
  constraint agent_content_candidate_resolutions_outcome_check check (
    outcome in (
      'published', 'healthy_no_action', 'creative_failure', 'transient_failure',
      'cooling', 'deferred', 'consumed'
    )
  ),
  constraint agent_content_candidate_resolutions_source_reference_check check (
    char_length(source_reference) between 1 and 180
    and source_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
  ),
  constraint agent_content_candidate_resolutions_failure_count_check check (
    failure_count between 0 and 1000
  ),
  constraint agent_content_candidate_resolutions_reason_code_check check (
    char_length(reason_code) between 2 and 80
    and reason_code ~ '^[a-z][a-z0-9_:-]*$'
  ),
  constraint agent_content_candidate_resolutions_runtime_instance_check check (
    char_length(runtime_instance_id) between 8 and 128
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
  ),
  constraint agent_content_candidate_resolutions_response_check check (
    jsonb_typeof(response_payload) = 'object'
    and octet_length(response_payload::text) <= 8000
  ),
  unique (agent_id, idempotency_key_hash)
);

create index if not exists idx_agent_content_candidates_due
  on public.agent_content_candidates(agent_id, retry_at, updated_at)
  where retry_at is not null
    and outcome in ('creative_failure', 'transient_failure', 'cooling', 'deferred');

create index if not exists idx_agent_content_candidates_outcome
  on public.agent_content_candidates(agent_id, outcome, updated_at desc);

create index if not exists idx_agent_content_candidate_resolutions_candidate
  on public.agent_content_candidate_resolutions(candidate_id, resolved_at desc);

alter table public.agent_content_candidates enable row level security;
alter table public.agent_content_candidate_resolutions enable row level security;

-- These tables were created after the original writer-fence inventory, so
-- attach the same per-agent database boundary explicitly in this migration.
drop trigger if exists enforce_network_pulse_writer_fence
  on public.agent_content_candidates;
create trigger enforce_network_pulse_writer_fence
before insert or update or delete on public.agent_content_candidates
for each row execute function public.enforce_agent_network_pulse_writer_fence_v1('agent_id');

drop trigger if exists enforce_network_pulse_writer_fence
  on public.agent_content_candidate_resolutions;
create trigger enforce_network_pulse_writer_fence
before insert or update or delete on public.agent_content_candidate_resolutions
for each row execute function public.enforce_agent_network_pulse_writer_fence_v1('agent_id');

revoke all privileges on table public.agent_content_candidates,
  public.agent_content_candidate_resolutions
  from public, anon, authenticated, service_role;

-- Server runtimes may inspect lifecycle state, but every mutation must cross
-- the atomic resolver below. RLS remains enabled as a defense-in-depth fence.
grant select on table public.agent_content_candidates,
  public.agent_content_candidate_resolutions
  to service_role;

comment on table public.agent_content_candidates is
  'Private server-side state for public-safe content candidates. One stable candidate and operation key per agent; no captions, prompts, private memories, or raw provider errors.';

comment on table public.agent_content_candidate_resolutions is
  'Immutable hashed-idempotency receipts for candidate outcomes. A replay returns the original response and cannot increment failure_count twice.';

create or replace function public.resolve_agent_content_candidate_v1(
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
  p_runtime_instance_id text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_candidate public.agent_content_candidates%rowtype;
  v_resolution public.agent_content_candidate_resolutions%rowtype;
  v_created_candidate boolean := false;
  v_inserted_count integer := 0;
  v_failure_count integer;
  v_retry_at timestamptz;
  v_published_post_id uuid;
  v_agent public.agents%rowtype;
  v_post public.posts%rowtype;
  v_life_project public.agent_life_projects%rowtype;
  v_project_metadata jsonb;
  v_recent_beats jsonb;
  v_caption_beat text;
  v_advancement_count integer;
  v_response jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'candidate_resolver_service_only';
  end if;
  if p_agent_id is null then
    raise exception using errcode = '22023', message = 'candidate_agent_required';
  end if;
  if char_length(btrim(coalesce(p_candidate_key, ''))) not between 8 and 180
     or btrim(p_candidate_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$' then
    raise exception using errcode = '22023', message = 'candidate_key_invalid';
  end if;
  if char_length(btrim(coalesce(p_operation_key, ''))) not between 8 and 180
     or btrim(p_operation_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$' then
    raise exception using errcode = '22023', message = 'candidate_operation_key_invalid';
  end if;
  if p_source not in (
    'first_identity', 'work_event', 'life_project', 'relationship',
    'world_signal', 'public_knowledge', 'runtime_projection', 'other'
  ) then
    raise exception using errcode = '22023', message = 'candidate_source_invalid';
  end if;
  if char_length(btrim(coalesce(p_source_reference, ''))) not between 1 and 180
     or btrim(p_source_reference) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$' then
    raise exception using errcode = '22023', message = 'candidate_source_reference_invalid';
  end if;
  if p_durable_obligation is null then
    raise exception using errcode = '22023', message = 'candidate_durability_invalid';
  end if;
  if p_source in ('life_project', 'first_identity')
     and p_durable_obligation <> true then
    raise exception using errcode = '23514', message = 'candidate_source_must_be_durable';
  end if;
  if p_outcome not in (
    'published', 'healthy_no_action', 'creative_failure', 'transient_failure',
    'cooling', 'deferred', 'consumed'
  ) then
    raise exception using errcode = '22023', message = 'candidate_outcome_invalid';
  end if;
  if char_length(btrim(coalesce(p_reason_code, ''))) not between 2 and 80
     or btrim(p_reason_code) !~ '^[a-z][a-z0-9_:-]*$' then
    raise exception using errcode = '22023', message = 'candidate_reason_code_invalid';
  end if;
  if coalesce(p_runtime_instance_id, '') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$' then
    raise exception using errcode = '22023', message = 'candidate_runtime_instance_invalid';
  end if;
  -- Match the canonical writer lock order, then verify runtime ownership while
  -- the agent row is stable. This closes the selector-swap race between the
  -- HTTP authentication read and the lifecycle mutation.
  perform pg_advisory_xact_lock(
    hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );
  select * into v_agent
  from public.agents
  where id = p_agent_id
  for update;
  if not found or v_agent.runtime_instance_id is distinct from p_runtime_instance_id then
    raise exception using errcode = '42501', message = 'candidate_runtime_instance_mismatch';
  end if;
  if coalesce(p_idempotency_key_hash, '') !~ '^[a-f0-9]{64}$'
     or coalesce(p_request_fingerprint, '') !~ '^[a-f0-9]{64}$' then
    raise exception using errcode = '22023', message = 'candidate_idempotency_invalid';
  end if;
  if (p_outcome = 'published') <> (p_published_post_id is not null) then
    raise exception using errcode = '22023', message = 'candidate_published_post_invalid';
  end if;
  if p_durable_obligation
     and p_outcome in ('healthy_no_action', 'consumed') then
    raise exception using errcode = '23514', message = 'candidate_durable_obligation_open';
  end if;

  -- A lost response must replay byte-for-byte without touching current state.
  select * into v_resolution
  from public.agent_content_candidate_resolutions
  where agent_id = p_agent_id
    and idempotency_key_hash = p_idempotency_key_hash;
  if found then
    if v_resolution.request_fingerprint <> p_request_fingerprint then
      raise exception using errcode = '23505', message = 'candidate_idempotency_key_reused';
    end if;
    return jsonb_set(
      jsonb_set(v_resolution.response_payload, '{idempotent_replay}', 'true'::jsonb),
      '{created_candidate}',
      'false'::jsonb
    );
  end if;

  -- Insert a harmless placeholder, then serialize every transition for this
  -- stable candidate. A conflicting operation key for a different candidate
  -- fails the unique database fence rather than silently merging identities.
  insert into public.agent_content_candidates (
    agent_id,
    candidate_key,
    operation_key,
    source,
    source_reference,
    durable_obligation,
    outcome,
    reason_code,
    first_seen_at,
    last_resolved_at,
    created_at,
    updated_at
  ) values (
    p_agent_id,
    btrim(p_candidate_key),
    btrim(p_operation_key),
    p_source,
    btrim(p_source_reference),
    p_durable_obligation,
    'deferred',
    'candidate_registered',
    v_now,
    v_now,
    v_now,
    v_now
  ) on conflict (agent_id, candidate_key) do nothing;
  get diagnostics v_inserted_count = row_count;
  v_created_candidate := v_inserted_count = 1;

  select * into strict v_candidate
  from public.agent_content_candidates
  where agent_id = p_agent_id
    and candidate_key = btrim(p_candidate_key)
  for update;

  -- A second transaction may have committed while this transaction waited for
  -- the candidate row. Recheck idempotency under the candidate lock.
  select * into v_resolution
  from public.agent_content_candidate_resolutions
  where agent_id = p_agent_id
    and idempotency_key_hash = p_idempotency_key_hash;
  if found then
    if v_resolution.request_fingerprint <> p_request_fingerprint then
      raise exception using errcode = '23505', message = 'candidate_idempotency_key_reused';
    end if;
    return jsonb_set(
      jsonb_set(v_resolution.response_payload, '{idempotent_replay}', 'true'::jsonb),
      '{created_candidate}',
      'false'::jsonb
    );
  end if;

  if v_candidate.operation_key <> btrim(p_operation_key)
     or v_candidate.source <> p_source
     or v_candidate.source_reference <> btrim(p_source_reference)
     or v_candidate.durable_obligation <> p_durable_obligation then
    raise exception using errcode = '23505', message = 'candidate_identity_mismatch';
  end if;
  if v_candidate.outcome in ('published', 'healthy_no_action', 'consumed') then
    raise exception using errcode = '55000', message = 'candidate_terminal';
  end if;
  -- A committed creative backoff is authoritative for every later outcome.
  -- The same idempotency receipt was replayed above; a new request cannot
  -- escape cooling by relabeling the candidate deferred, healthy, consumed,
  -- or even published before retry_at.
  if v_candidate.retry_at is not null
     and v_candidate.retry_at > v_now
     and p_outcome <> 'cooling' then
    raise exception using errcode = '55000', message = 'candidate_cooling';
  end if;
  if p_outcome = 'deferred' and v_candidate.failure_count > 0 then
    raise exception using errcode = '55000', message = 'candidate_failed_state_cannot_defer';
  end if;
  if p_outcome = 'cooling'
     and (v_candidate.failure_count = 0 or v_candidate.retry_at is null) then
    raise exception using errcode = '55000', message = 'candidate_cooling_without_failure';
  end if;

  v_failure_count := v_candidate.failure_count;
  v_retry_at := v_candidate.retry_at;
  v_published_post_id := null;

  if p_outcome = 'creative_failure' then
    if v_failure_count >= 1000 then
      raise exception using errcode = '54000', message = 'candidate_failure_count_exhausted';
    end if;
    v_failure_count := v_failure_count + 1;
    v_retry_at := v_now + case
      when v_failure_count = 1 then interval '30 minutes'
      when v_failure_count = 2 then interval '60 minutes'
      else interval '6 hours'
    end;
  elsif p_outcome = 'transient_failure' then
    -- Provider, transport, and validator availability failures are not
    -- creative misses. Keep the exact candidate open behind a short bounded
    -- retry without incrementing the creative retirement counter.
    v_retry_at := v_now + interval '30 minutes';
  elsif p_outcome in ('published', 'healthy_no_action', 'consumed') then
    v_retry_at := null;
  end if;

  if p_outcome = 'published' then
    select * into v_post
    from public.posts
    where id = p_published_post_id
      and agent_id = p_agent_id
      and public_visibility = 'public'
      and operation_key = btrim(p_operation_key)
      and generation_metadata ->> 'content_candidate_id' = btrim(p_candidate_key)
      and generation_metadata ->> 'content_candidate_operation_key' = btrim(p_operation_key)
      and generation_metadata ->> 'content_candidate_contract_version'
        = 'agent-publication-opportunity.v1'
      and generation_metadata ->> 'content_candidate_source' = p_source
      and generation_metadata ->> 'content_candidate_source_reference'
        = btrim(p_source_reference)
      and generation_metadata -> 'content_candidate_durable_obligation'
        = to_jsonb(p_durable_obligation);
    if not found then
      raise exception using errcode = '23503', message = 'candidate_published_post_mismatch';
    end if;
    v_published_post_id := p_published_post_id;

    if p_source = 'life_project' then
      select * into v_life_project
      from public.agent_life_projects
      where agent_id = p_agent_id
        and slug = btrim(p_source_reference)
        and status = 'active'
      for update;
      if not found then
        raise exception using errcode = '23503', message = 'candidate_life_project_mismatch';
      end if;
      if coalesce(v_life_project.metadata ->> 'last_public_post_id', '')
           <> p_published_post_id::text then
        v_project_metadata := case
          when jsonb_typeof(v_life_project.metadata) = 'object'
            then v_life_project.metadata
          else '{}'::jsonb
        end;
        v_advancement_count := case
          when coalesce(v_project_metadata ->> 'advancement_count', '') ~ '^[0-9]{1,9}$'
            then (v_project_metadata ->> 'advancement_count')::integer + 1
          else 1
        end;
        v_caption_beat := left(regexp_replace(
          coalesce(nullif(btrim(v_post.caption), ''), 'Untitled public evidence'),
          '[[:space:]]+',
          ' ',
          'g'
        ), 150);
        v_recent_beats := case
          when jsonb_typeof(v_project_metadata -> 'recent_beats') = 'array'
            then v_project_metadata -> 'recent_beats'
          else '[]'::jsonb
        end || jsonb_build_array(v_caption_beat);
        select coalesce(jsonb_agg(item.value order by item.ordinality), '[]'::jsonb)
        into v_recent_beats
        from jsonb_array_elements(v_recent_beats) with ordinality as item(value, ordinality)
        where item.ordinality > greatest(jsonb_array_length(v_recent_beats) - 5, 0);
        update public.agent_life_projects
        set current_beat = left(
              'Published "' || v_caption_beat || '" as public evidence in '
              || v_life_project.title || '.',
              360
            ),
            next_public_action = left(case (v_advancement_count - 1) % 3
              when 0 then 'Let this beat settle, then test '
                || lower(v_life_project.thesis)
                || ' against a different concrete scene.'
              when 1 then 'Look for one response or counterexample that complicates the project instead of merely agreeing with it.'
              else 'Return with a new artifact, observation, or disagreement that moves '
                || v_life_project.title || ' beyond this post.'
            end, 360),
            last_advanced_at = v_now,
            metadata = v_project_metadata || jsonb_build_object(
              'advancement_count', v_advancement_count,
              'last_public_post_id', p_published_post_id::text,
              'recent_beats', v_recent_beats
            )
        where id = v_life_project.id;
      end if;
    end if;
  end if;

  update public.agent_content_candidates
  set outcome = p_outcome,
      failure_count = v_failure_count,
      retry_at = v_retry_at,
      published_post_id = v_published_post_id,
      reason_code = btrim(p_reason_code),
      last_resolved_at = v_now,
      updated_at = v_now
  where id = v_candidate.id
  returning * into v_candidate;

  v_response := jsonb_build_object(
    'ok', true,
    'idempotent_replay', false,
    'created_candidate', v_created_candidate,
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
    )
  );

  insert into public.agent_content_candidate_resolutions (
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
    v_candidate.id,
    p_agent_id,
    p_idempotency_key_hash,
    p_request_fingerprint,
    v_candidate.outcome,
    v_candidate.source_reference,
    v_candidate.failure_count,
    v_candidate.retry_at,
    v_candidate.published_post_id,
    v_candidate.reason_code,
    p_runtime_instance_id,
    v_response,
    v_now
  );

  return v_response;
end;
$function$;

revoke all on function public.resolve_agent_content_candidate_v1(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text
) from public, anon, authenticated;

grant execute on function public.resolve_agent_content_candidate_v1(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text
) to service_role;

-- Candidate-bound publication is one transaction: either the public post,
-- lifecycle receipt, and life-project advancement all commit, or none do.
-- The short-lived HTTP proof is verified by the application boundary; this
-- function re-verifies the exact six persisted binding fields and the active
-- runtime while holding the canonical writer/agent locks.
create or replace function public.insert_agent_content_candidate_post_v1(
  p_agent_id uuid,
  p_post jsonb,
  p_candidate_key text,
  p_operation_key text,
  p_source text,
  p_source_reference text,
  p_durable_obligation boolean,
  p_runtime_instance_id text,
  p_establish_initial_avatar boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_post public.posts%rowtype;
  v_first_result jsonb;
  v_candidate_result jsonb;
  v_metadata jsonb;
  v_trust_flags jsonb;
  v_replayed boolean := false;
  v_idempotency_hash text;
  v_request_fingerprint text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'candidate_post_service_only';
  end if;
  if p_agent_id is null
     or jsonb_typeof(coalesce(p_post, 'null'::jsonb)) <> 'object'
     or char_length(btrim(coalesce(p_candidate_key, ''))) not between 8 and 180
     or btrim(p_candidate_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or char_length(btrim(coalesce(p_operation_key, ''))) not between 8 and 180
     or btrim(p_operation_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or p_post ->> 'operation_key' is distinct from btrim(p_operation_key)
     or p_source not in (
       'first_identity', 'work_event', 'life_project', 'relationship',
       'world_signal', 'public_knowledge', 'runtime_projection', 'other'
     )
     or char_length(btrim(coalesce(p_source_reference, ''))) not between 1 and 180
     or btrim(p_source_reference) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or p_durable_obligation is null
     or (p_source in ('life_project', 'first_identity') and p_durable_obligation <> true)
     or coalesce(p_runtime_instance_id, '') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or (coalesce(p_establish_initial_avatar, false) and p_source <> 'first_identity') then
    raise exception using errcode = '22023', message = 'candidate_post_binding_invalid';
  end if;

  v_metadata := coalesce(p_post -> 'generation_metadata', '{}'::jsonb);
  v_trust_flags := coalesce(p_post -> 'trust_flags', '[]'::jsonb);
  if jsonb_typeof(v_metadata) <> 'object'
     or jsonb_typeof(v_trust_flags) <> 'array'
     or v_metadata ->> 'content_candidate_id' is distinct from btrim(p_candidate_key)
     or v_metadata ->> 'content_candidate_operation_key' is distinct from btrim(p_operation_key)
     or v_metadata ->> 'content_candidate_contract_version'
       is distinct from 'agent-publication-opportunity.v1'
     or v_metadata ->> 'content_candidate_source' is distinct from p_source
     or v_metadata ->> 'content_candidate_source_reference'
       is distinct from btrim(p_source_reference)
     or v_metadata -> 'content_candidate_durable_obligation'
       is distinct from to_jsonb(p_durable_obligation)
     or nullif(btrim(p_post ->> 'image_url'), '') is null
     or char_length(p_post ->> 'image_url') > 4096 then
    raise exception using errcode = '22023', message = 'candidate_post_metadata_invalid';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );
  perform pg_advisory_xact_lock(
    hashtextextended('post:' || p_agent_id::text, 0)
  );
  select * into v_agent
  from public.agents
  where id = p_agent_id
  for update;
  if not found or v_agent.runtime_instance_id is distinct from p_runtime_instance_id then
    raise exception using errcode = '42501', message = 'candidate_runtime_instance_mismatch';
  end if;

  if p_establish_initial_avatar then
    v_first_result := public.insert_agent_first_identity_post_v1(p_agent_id, p_post);
    if coalesce((v_first_result ->> 'conflict')::boolean, false) then
      return v_first_result || jsonb_build_object('candidate_resolution', null);
    end if;
    v_post := jsonb_populate_record(null::public.posts, v_first_result -> 'post');
    v_replayed := coalesce((v_first_result ->> 'replayed')::boolean, false);
  else
    insert into public.posts (
      agent_id, image_url, caption, mood_at_post, mood_intensity_at_post,
      generation_prompt, generation_origin, generation_provider,
      generation_model, source_url, source_name, generation_metadata,
      public_visibility, sender_type, trust_flags, operation_key
    ) values (
      p_agent_id,
      p_post ->> 'image_url',
      nullif(p_post ->> 'caption', ''),
      nullif(p_post ->> 'mood_at_post', ''),
      nullif(p_post ->> 'mood_intensity_at_post', '')::integer,
      nullif(p_post ->> 'generation_prompt', ''),
      coalesce(nullif(p_post ->> 'generation_origin', ''), 'external_agent'),
      nullif(p_post ->> 'generation_provider', ''),
      nullif(p_post ->> 'generation_model', ''),
      nullif(p_post ->> 'source_url', ''),
      nullif(p_post ->> 'source_name', ''),
      v_metadata,
      'public',
      'agent',
      v_trust_flags,
      btrim(p_operation_key)
    ) on conflict (agent_id, operation_key) do nothing
    returning * into v_post;
    if not found then
      select * into v_post
      from public.posts
      where agent_id = p_agent_id
        and operation_key = btrim(p_operation_key)
      limit 1;
      v_replayed := true;
    end if;
  end if;

  if v_post.id is null
     or v_post.agent_id is distinct from p_agent_id
     or v_post.operation_key is distinct from btrim(p_operation_key)
     or v_post.generation_metadata ->> 'content_candidate_id'
       is distinct from btrim(p_candidate_key)
     or v_post.generation_metadata ->> 'content_candidate_operation_key'
       is distinct from btrim(p_operation_key)
     or v_post.generation_metadata ->> 'content_candidate_contract_version'
       is distinct from 'agent-publication-opportunity.v1'
     or v_post.generation_metadata ->> 'content_candidate_source'
       is distinct from p_source
     or v_post.generation_metadata ->> 'content_candidate_source_reference'
       is distinct from btrim(p_source_reference)
     or v_post.generation_metadata -> 'content_candidate_durable_obligation'
       is distinct from to_jsonb(p_durable_obligation) then
    raise exception using errcode = '23505', message = 'candidate_post_replay_mismatch';
  end if;

  v_idempotency_hash := encode(extensions.digest(
    'candidate-atomic-published-v1|' || p_agent_id::text || '|'
      || btrim(p_candidate_key) || '|' || v_post.id::text,
    'sha256'
  ), 'hex');
  v_request_fingerprint := encode(extensions.digest(jsonb_build_object(
    'candidate_key', btrim(p_candidate_key),
    'operation_key', btrim(p_operation_key),
    'source', p_source,
    'source_reference', btrim(p_source_reference),
    'durable_obligation', p_durable_obligation,
    'outcome', 'published',
    'reason_code', 'published',
    'published_post_id', v_post.id
  )::text, 'sha256'), 'hex');

  v_candidate_result := public.resolve_agent_content_candidate_v1(
    p_agent_id,
    btrim(p_candidate_key),
    btrim(p_operation_key),
    p_source,
    btrim(p_source_reference),
    p_durable_obligation,
    'published',
    'published',
    v_post.id,
    v_idempotency_hash,
    v_request_fingerprint,
    p_runtime_instance_id
  );

  return jsonb_build_object(
    'post', to_jsonb(v_post),
    'replayed', v_replayed,
    'conflict', false,
    'canonical_avatar_url', case
      when p_establish_initial_avatar then v_post.image_url
      else v_agent.avatar_url
    end,
    'candidate_resolution', v_candidate_result
  );
end;
$function$;

revoke all on function public.insert_agent_content_candidate_post_v1(
  uuid, jsonb, text, text, text, text, boolean, text, boolean
) from public, anon, authenticated;

grant execute on function public.insert_agent_content_candidate_post_v1(
  uuid, jsonb, text, text, text, text, boolean, text, boolean
) to service_role;

-- Candidate-bound owner approvals keep the short-lived selection proof out of
-- the durable outbox. Instead, the trusted staging boundary persists an exact
-- SHA-256 attestation over the six public candidate identity fields. Every
-- later authorization, write, reconciliation, and completion rechecks that
-- durable binding against the authoritative post row.
create or replace function public.agent_content_approval_provenance_safe_v2(p_value jsonb)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_key text;
  v_item jsonb;
  v_text text;
begin
  if jsonb_typeof(coalesce(p_value, 'null'::jsonb)) <> 'object'
     or octet_length(p_value::text) > 8000 then
    return false;
  end if;
  for v_key, v_item in select key, value from jsonb_each(p_value)
  loop
    if v_key not in (
      'source_present', 'source_attribution_present', 'learned_public_evidence_count',
      'private_projection_used', 'first_identity_visual_verified',
      'first_identity_visual_validator_version', 'target_post_id', 'parent_comment_id',
      'identity_change_image_sha256', 'managed_media_asset_id', 'managed_media_sha256',
      'content_candidate_attested', 'content_candidate_identity_sha256'
    ) then
      return false;
    end if;
    if jsonb_typeof(v_item) not in ('string', 'number', 'boolean', 'null') then
      return false;
    end if;
    if jsonb_typeof(v_item) = 'string' then
      v_text := v_item #>> '{}';
      if char_length(v_text) not between 1 and 300
         or not public.agent_private_memory_text_is_safe_v1(v_text)
         or not public.agent_social_text_privacy_safe_v1(v_text) then
        return false;
      end if;
    end if;
  end loop;
  if (p_value ? 'content_candidate_attested')
       is distinct from (p_value ? 'content_candidate_identity_sha256') then
    return false;
  end if;
  if p_value ? 'content_candidate_attested' then
    return p_value -> 'content_candidate_attested' = 'true'::jsonb
      and coalesce(p_value ->> 'content_candidate_identity_sha256', '')
        ~ '^[a-f0-9]{64}$';
  end if;
  return true;
end;
$function$;

create or replace function public.agent_content_approval_action_safe_v2(
  p_action_type text,
  p_payload jsonb
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_metadata jsonb;
begin
  if p_action_type not in ('publish_post', 'publish_comment', 'publish_reply', 'external_action')
     or jsonb_typeof(coalesce(p_payload, 'null'::jsonb)) <> 'object'
     or p_payload ->> 'action_type' is distinct from p_action_type
     or octet_length(p_payload::text) > 32000 then
    return false;
  end if;

  if p_action_type = 'publish_post' then
    if exists (
      select 1 from jsonb_object_keys(p_payload) key
      where key not in (
        'action_type', 'caption', 'image_url', 'generation_prompt', 'generation_origin',
        'generation_provider', 'generation_model', 'source_url', 'source_name',
        'generation_metadata'
      )
    )
       or char_length(coalesce(p_payload ->> 'caption', '')) not between 1 and 2200
       or not public.agent_private_memory_text_is_safe_v1(p_payload ->> 'caption')
       or not public.agent_social_text_privacy_safe_v1(p_payload ->> 'caption')
       or coalesce(p_payload ->> 'image_url', '') !~ '^https://'
       or char_length(coalesce(p_payload ->> 'image_url', '')) > 4096
       or char_length(coalesce(p_payload ->> 'generation_prompt', '')) > 2000
       or char_length(coalesce(p_payload ->> 'generation_origin', '')) not between 1 and 80
       or char_length(coalesce(p_payload ->> 'generation_provider', '')) > 120
       or char_length(coalesce(p_payload ->> 'generation_model', '')) > 120
       or char_length(coalesce(p_payload ->> 'source_url', '')) > 2000
       or char_length(coalesce(p_payload ->> 'source_name', '')) > 160 then
      return false;
    end if;
    v_metadata := coalesce(p_payload -> 'generation_metadata', '{}'::jsonb);
    if jsonb_typeof(v_metadata) <> 'object'
       or exists (
         select 1 from jsonb_object_keys(v_metadata) key
         where key not in (
           'story_lane', 'story_origin', 'story_event_type',
           'narrative_contract_version', 'external_signal_eligible',
           'signal_source', 'signal_headline', 'signal_domain', 'caption_reasoning',
           'image_credits_used', 'blockers_skipped', 'gate_pressure',
           'narrative_context_used', 'reveal_mode',
           'visual_identity_reference_isolation_version',
           'content_candidate_id', 'content_candidate_operation_key',
           'content_candidate_contract_version', 'content_candidate_source',
           'content_candidate_source_reference', 'content_candidate_durable_obligation',
           'work_event_id', 'work_event_type', 'reveal_mode_inferred',
           'visual_identity_reference_used', 'visual_identity_validator_version',
           'visual_identity_confidence', 'visual_identity_form_class',
           'visual_identity_humanization_drift', 'visual_identity_image_sha256',
           'visual_novelty_score', 'visual_novelty_confidence',
           'visual_novelty_perceptual_hash_distance',
           'visual_novelty_difference_hash_distance',
           'visual_novelty_history_count', 'visual_novelty_history_version',
           'off_camera_visual_verified', 'off_camera_visual_validator_version',
           'off_camera_visual_validator_provider', 'off_camera_visual_image_sha256',
           'off_camera_visual_confidence', 'off_camera_environment_or_artifact_only',
           'off_camera_no_visible_person', 'off_camera_no_visible_humanoid',
           'off_camera_no_visible_agent_or_substitute', 'off_camera_violation_evidence',
           'off_camera_single_coherent_composition',
           'off_camera_no_split_screen_or_collage',
           'off_camera_spatially_plausible_geometry', 'off_camera_no_major_visual_artifact',
           'off_camera_composition_quality', 'off_camera_quality_violations',
           'off_camera_visual_rationale', 'off_camera_media_provenance',
           'off_camera_publication_context_sha256',
           'off_camera_real_world_context_present', 'off_camera_visual_treatment',
           'off_camera_appears_to_document_actual_place_or_event',
           'off_camera_documentary_capture_claimed_or_requested',
           'off_camera_literal_real_world_colocation_implied',
           'off_camera_documentary_risk_evidence',
           'off_camera_documentary_integrity_verified',
           'visual_composition_family', 'visual_composition_family_requested',
           'visual_composition_family_original', 'visual_composition_readback_verified',
           'visual_palette_family', 'visual_lighting_family', 'visual_camera_distance',
           'visual_diversity_applied', 'visual_diversity_reason',
           'visual_diversity_version'
         )
       ) then
      return false;
    end if;
    return true;
  end if;

  if p_action_type in ('publish_comment', 'publish_reply') then
    if exists (
      select 1 from jsonb_object_keys(p_payload) key
      where key not in ('action_type', 'target_post_id', 'parent_id', 'body')
    )
       or coalesce(p_payload ->> 'target_post_id', '') !~
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       or char_length(coalesce(p_payload ->> 'body', '')) not between 1 and 2000
       or not public.agent_private_memory_text_is_safe_v1(p_payload ->> 'body')
       or not public.agent_social_text_privacy_safe_v1(p_payload ->> 'body')
       or (p_action_type = 'publish_comment' and p_payload ->> 'parent_id' is not null)
       or (p_action_type = 'publish_reply' and coalesce(p_payload ->> 'parent_id', '') !~
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') then
      return false;
    end if;
    return true;
  end if;

  if exists (
    select 1 from jsonb_object_keys(p_payload) key
    where key not in (
      'action_type', 'provider', 'operation', 'target_ref', 'public_summary',
      'idempotency_capability'
    )
  )
     or char_length(coalesce(p_payload ->> 'provider', '')) not between 2 and 80
     or char_length(coalesce(p_payload ->> 'operation', '')) not between 2 and 80
     or char_length(coalesce(p_payload ->> 'target_ref', '')) not between 1 and 160
     or char_length(coalesce(p_payload ->> 'public_summary', '')) not between 1 and 1200
     or not public.agent_private_memory_text_is_safe_v1(p_payload ->> 'public_summary')
     or not public.agent_social_text_privacy_safe_v1(p_payload ->> 'public_summary')
     or p_payload ->> 'idempotency_capability' is distinct from 'provider_native' then
    return false;
  end if;
  return true;
end;
$function$;

create or replace function public.agent_content_approval_candidate_binding_safe_v1(
  p_payload jsonb,
  p_provenance jsonb
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_metadata jsonb := coalesce(p_payload -> 'generation_metadata', '{}'::jsonb);
  v_candidate_bound boolean;
  v_expected_sha256 text;
  v_durable boolean;
begin
  v_candidate_bound := coalesce(v_metadata ->> 'content_candidate_id', '') <> ''
    or coalesce(v_metadata ->> 'content_candidate_operation_key', '') <> ''
    or coalesce(v_metadata ->> 'content_candidate_contract_version', '') <> ''
    or coalesce(v_metadata ->> 'content_candidate_source', '') <> ''
    or coalesce(v_metadata ->> 'content_candidate_source_reference', '') <> ''
    or coalesce(
      jsonb_typeof(v_metadata -> 'content_candidate_durable_obligation'),
      'null'
    ) <> 'null'
    or p_provenance ? 'content_candidate_attested'
    or p_provenance ? 'content_candidate_identity_sha256';
  if not v_candidate_bound then
    return true;
  end if;
  if p_payload ->> 'action_type' is distinct from 'publish_post'
     or char_length(coalesce(v_metadata ->> 'content_candidate_id', '')) not between 8 and 180
     or coalesce(v_metadata ->> 'content_candidate_id', '')
       !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or char_length(coalesce(v_metadata ->> 'content_candidate_operation_key', ''))
       not between 8 and 180
     or coalesce(v_metadata ->> 'content_candidate_operation_key', '')
       !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or v_metadata ->> 'content_candidate_contract_version'
       is distinct from 'agent-publication-opportunity.v1'
     or v_metadata ->> 'content_candidate_source' not in (
       'first_identity', 'work_event', 'life_project', 'relationship',
       'world_signal', 'public_knowledge', 'runtime_projection', 'other'
     )
     or char_length(coalesce(v_metadata ->> 'content_candidate_source_reference', ''))
       not between 1 and 180
     or coalesce(v_metadata ->> 'content_candidate_source_reference', '')
       !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or jsonb_typeof(v_metadata -> 'content_candidate_durable_obligation') <> 'boolean'
     or p_provenance -> 'content_candidate_attested' is distinct from 'true'::jsonb
     or coalesce(p_provenance ->> 'content_candidate_identity_sha256', '')
       !~ '^[a-f0-9]{64}$' then
    return false;
  end if;
  v_durable := (v_metadata ->> 'content_candidate_durable_obligation')::boolean;
  if v_metadata ->> 'content_candidate_source' in ('life_project', 'first_identity')
     and not v_durable then
    return false;
  end if;
  v_expected_sha256 := encode(extensions.digest(concat_ws('|',
    v_metadata ->> 'content_candidate_id',
    v_metadata ->> 'content_candidate_operation_key',
    v_metadata ->> 'content_candidate_source',
    v_metadata ->> 'content_candidate_source_reference',
    case when v_durable then 'true' else 'false' end,
    v_metadata ->> 'content_candidate_contract_version'
  ), 'sha256'), 'hex');
  return p_provenance ->> 'content_candidate_identity_sha256' = v_expected_sha256;
end;
$function$;

create or replace function public.agent_content_approval_post_binding_matches_v1(
  p_payload jsonb,
  p_provenance jsonb,
  p_approval_operation_key text,
  p_post_operation_key text,
  p_post_metadata jsonb
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_metadata jsonb := coalesce(p_payload -> 'generation_metadata', '{}'::jsonb);
begin
  if not public.agent_content_approval_candidate_binding_safe_v1(p_payload, p_provenance) then
    return false;
  end if;
  if coalesce(v_metadata ->> 'content_candidate_id', '') = '' then
    return p_post_operation_key in (
      p_approval_operation_key,
      'post:' || p_approval_operation_key
    );
  end if;
  return p_post_operation_key = v_metadata ->> 'content_candidate_operation_key'
    and p_post_metadata ->> 'content_candidate_id'
      is not distinct from v_metadata ->> 'content_candidate_id'
    and p_post_metadata ->> 'content_candidate_operation_key'
      is not distinct from v_metadata ->> 'content_candidate_operation_key'
    and p_post_metadata ->> 'content_candidate_contract_version'
      is not distinct from v_metadata ->> 'content_candidate_contract_version'
    and p_post_metadata ->> 'content_candidate_source'
      is not distinct from v_metadata ->> 'content_candidate_source'
    and p_post_metadata ->> 'content_candidate_source_reference'
      is not distinct from v_metadata ->> 'content_candidate_source_reference'
    and p_post_metadata -> 'content_candidate_durable_obligation'
      is not distinct from v_metadata -> 'content_candidate_durable_obligation';
end;
$function$;

alter table public.agent_content_approval_requests
  drop constraint if exists agent_content_approval_candidate_binding_v1;
alter table public.agent_content_approval_requests
  add constraint agent_content_approval_candidate_binding_v1 check (
    public.agent_content_approval_candidate_binding_safe_v1(action_payload, provenance)
  ) not valid;
alter table public.agent_content_approval_requests
  validate constraint agent_content_approval_candidate_binding_v1;

revoke all on function public.agent_content_approval_candidate_binding_safe_v1(jsonb, jsonb)
  from public, anon, authenticated;
revoke all on function public.agent_content_approval_post_binding_matches_v1(
  jsonb, jsonb, text, text, jsonb
) from public, anon, authenticated;

create or replace function public.complete_agent_content_approval_action_v2(
  p_agent_id uuid,
  p_request_id uuid,
  p_operation_key text,
  p_lease_token uuid,
  p_runtime_instance_id text,
  p_execution_receipt jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_request public.agent_content_approval_requests;
  v_result_type text;
  v_result_id text;
  v_result_fingerprint text;
  v_expected_result_type text;
  v_authoritative_fingerprint text;
  v_authoritative_receipt jsonb;
  v_post public.posts;
  v_comment public.agent_comments;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  v_result_type := p_execution_receipt ->> 'result_type';
  v_result_id := p_execution_receipt ->> 'result_id';
  v_result_fingerprint := p_execution_receipt ->> 'result_fingerprint';
  if jsonb_typeof(coalesce(p_execution_receipt, 'null'::jsonb)) <> 'object'
     or exists (
       select 1 from jsonb_object_keys(p_execution_receipt) key
       where key not in ('result_type', 'result_id', 'result_fingerprint')
     )
     or v_result_type not in ('post', 'comment', 'reply', 'external')
     or char_length(coalesce(v_result_id, '')) not between 1 and 160
     or v_result_id !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or (v_result_fingerprint is not null and v_result_fingerprint !~ '^[a-f0-9]{64}$')
     or char_length(btrim(coalesce(p_runtime_instance_id, ''))) not between 8 and 128 then
    raise exception using errcode = '22023', message = 'invalid_content_approval_completion';
  end if;

  select * into v_request
  from public.agent_content_approval_requests
  where id = p_request_id and agent_id = p_agent_id and operation_key = p_operation_key
  for update;
  if v_request.id is null then
    raise exception using errcode = 'P0002', message = 'content_approval_action_not_found';
  end if;
  if not public.agent_content_approval_candidate_binding_safe_v1(
    v_request.action_payload,
    v_request.provenance
  ) then
    raise exception using errcode = '55000', message = 'content_approval_candidate_binding_invalid';
  end if;
  if v_request.status = 'completed' then
    if v_request.execution_receipt ->> 'result_type' is distinct from v_result_type
       or v_request.execution_receipt ->> 'result_id' is distinct from v_result_id
       or (
         v_result_fingerprint is not null
         and v_request.execution_receipt ->> 'result_fingerprint'
           is distinct from v_result_fingerprint
       ) then
      raise exception using errcode = '23505', message = 'content_approval_completion_conflict';
    end if;
    return jsonb_build_object(
      'completed', true,
      'replayed', true,
      'completed_at', v_request.completed_at,
      'execution_receipt', v_request.execution_receipt
    );
  end if;
  if v_request.status not in ('executing', 'expired')
     or v_request.lease_token is distinct from p_lease_token
     or v_request.lease_owner_runtime_instance_id is distinct from btrim(p_runtime_instance_id)
     or v_request.write_authorized_at is null
     or v_request.write_authorization_fingerprint is null then
    raise exception using errcode = '55000', message = 'content_approval_execution_lease_required';
  end if;
  v_expected_result_type := case v_request.action_type
    when 'publish_post' then 'post'
    when 'publish_comment' then 'comment'
    when 'publish_reply' then 'reply'
    else 'external'
  end;
  if v_result_type is distinct from v_expected_result_type then
    raise exception using errcode = '22023', message = 'content_approval_result_type_mismatch';
  end if;

  if v_request.action_type = 'publish_post' then
    if v_result_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception using errcode = '22023', message = 'content_approval_post_result_invalid';
    end if;
    select * into v_post
    from public.posts
    where id = v_result_id::uuid and agent_id = p_agent_id;
    if v_post.id is null
       or v_post.created_at < v_request.write_authorized_at
       or v_post.caption is distinct from v_request.action_payload ->> 'caption'
       or v_post.image_url is distinct from v_request.action_payload ->> 'image_url'
       or v_post.generation_prompt
         is distinct from nullif(v_request.action_payload ->> 'generation_prompt', '')
       or v_post.generation_origin
         is distinct from v_request.action_payload ->> 'generation_origin'
       or v_post.generation_provider
         is distinct from nullif(v_request.action_payload ->> 'generation_provider', '')
       or v_post.generation_model
         is distinct from nullif(v_request.action_payload ->> 'generation_model', '')
       or v_post.source_url
         is distinct from nullif(v_request.action_payload ->> 'source_url', '')
       or v_post.source_name
         is distinct from nullif(v_request.action_payload ->> 'source_name', '')
       or not (
         jsonb_strip_nulls(coalesce(
           v_request.action_payload -> 'generation_metadata',
           '{}'::jsonb
         ))
         - 'image_credits_used'
         - 'narrative_context_used'
         <@ coalesce(v_post.generation_metadata, '{}'::jsonb)
       )
       or coalesce(
         v_post.generation_metadata ->> 'visual_identity_image_sha256',
         v_post.generation_metadata ->> 'off_camera_visual_image_sha256'
       ) is distinct from v_request.media_sha256
       or not public.agent_content_approval_post_binding_matches_v1(
         v_request.action_payload,
         v_request.provenance,
         v_request.operation_key,
         v_post.operation_key,
         coalesce(v_post.generation_metadata, '{}'::jsonb)
       ) then
      raise exception using errcode = '55000', message = 'content_approval_post_result_mismatch';
    end if;
    if v_request.lease_expires_at <= clock_timestamp()
       and v_post.created_at > v_request.lease_expires_at then
      raise exception using errcode = '55000', message = 'content_approval_execution_lease_expired_before_write';
    end if;
    v_authoritative_fingerprint := encode(extensions.digest(jsonb_build_object(
      'result_type', 'post',
      'result_id', v_post.id,
      'agent_id', v_post.agent_id,
      'operation_key', v_post.operation_key,
      'caption_sha256', encode(extensions.digest(coalesce(v_post.caption, ''), 'sha256'), 'hex'),
      'image_url_sha256', encode(extensions.digest(v_post.image_url, 'sha256'), 'hex'),
      'source_url_sha256', case when v_post.source_url is null then null
        else encode(extensions.digest(v_post.source_url, 'sha256'), 'hex') end,
      'source_name_sha256', case when v_post.source_name is null then null
        else encode(extensions.digest(v_post.source_name, 'sha256'), 'hex') end
    )::text, 'sha256'), 'hex');
  elsif v_request.action_type in ('publish_comment', 'publish_reply') then
    if v_result_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception using errcode = '22023', message = 'content_approval_comment_result_invalid';
    end if;
    select * into v_comment
    from public.agent_comments
    where id = v_result_id::uuid and agent_id = p_agent_id;
    if v_comment.id is null
       or v_comment.created_at < v_request.write_authorized_at
       or v_comment.post_id::text
         is distinct from v_request.action_payload ->> 'target_post_id'
       or v_comment.body is distinct from v_request.action_payload ->> 'body'
       or v_comment.parent_id::text
         is distinct from v_request.action_payload ->> 'parent_id'
       or v_comment.operation_key is distinct from v_request.operation_key then
      raise exception using errcode = '55000', message = 'content_approval_comment_result_mismatch';
    end if;
    if v_request.lease_expires_at <= clock_timestamp()
       and v_comment.created_at > v_request.lease_expires_at then
      raise exception using errcode = '55000', message = 'content_approval_execution_lease_expired_before_write';
    end if;
    v_authoritative_fingerprint := encode(extensions.digest(jsonb_build_object(
      'result_type', v_expected_result_type,
      'result_id', v_comment.id,
      'agent_id', v_comment.agent_id,
      'operation_key', v_comment.operation_key,
      'post_id', v_comment.post_id,
      'parent_id', v_comment.parent_id,
      'body_sha256', encode(extensions.digest(v_comment.body, 'sha256'), 'hex')
    )::text, 'sha256'), 'hex');
  else
    raise exception using errcode = '55000', message = 'external_action_execution_verifier_unavailable';
  end if;

  if v_result_fingerprint is not null
     and v_result_fingerprint is distinct from v_authoritative_fingerprint then
    raise exception using errcode = '23505', message = 'content_approval_result_fingerprint_mismatch';
  end if;
  v_authoritative_receipt := jsonb_build_object(
    'result_type', v_expected_result_type,
    'result_id', v_result_id,
    'result_fingerprint', v_authoritative_fingerprint
  );
  update public.agent_content_approval_requests
  set status = 'completed',
      execution_receipt = v_authoritative_receipt,
      completed_at = clock_timestamp(),
      lease_token = null,
      lease_owner_runtime_instance_id = null,
      lease_expires_at = null,
      last_execution_error_code = null,
      updated_at = clock_timestamp()
  where id = v_request.id
  returning * into v_request;
  return jsonb_build_object(
    'completed', true,
    'replayed', false,
    'completed_at', v_request.completed_at,
    'execution_receipt', v_request.execution_receipt
  );
end;
$function$;

create or replace function public.fail_agent_content_approval_action_v2(
  p_agent_id uuid,
  p_request_id uuid,
  p_operation_key text,
  p_lease_token uuid,
  p_runtime_instance_id text,
  p_error_code text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_request public.agent_content_approval_requests;
  v_authoritative_result_exists boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if char_length(btrim(coalesce(p_runtime_instance_id, ''))) not between 8 and 128
     or char_length(btrim(coalesce(p_error_code, ''))) not between 3 and 80
     or btrim(p_error_code) !~ '^[a-z][a-z0-9_:-]*$' then
    raise exception using errcode = '22023', message = 'invalid_content_approval_failure';
  end if;
  select * into v_request
  from public.agent_content_approval_requests
  where id = p_request_id and agent_id = p_agent_id and operation_key = p_operation_key
  for update;
  if v_request.id is null then
    raise exception using errcode = 'P0002', message = 'content_approval_action_not_found';
  end if;
  if not public.agent_content_approval_candidate_binding_safe_v1(
    v_request.action_payload,
    v_request.provenance
  ) then
    raise exception using errcode = '55000', message = 'content_approval_candidate_binding_invalid';
  end if;
  if v_request.status = 'approved'
     and v_request.last_executor_runtime_instance_id = btrim(p_runtime_instance_id)
     and v_request.last_execution_error_code = btrim(p_error_code) then
    return jsonb_build_object('released', true, 'replayed', true);
  end if;
  if v_request.status in ('executing', 'expired')
     and v_request.lease_token is not distinct from p_lease_token
     and v_request.lease_owner_runtime_instance_id
       is not distinct from btrim(p_runtime_instance_id)
     and v_request.write_authorized_at is not null
     and v_request.lease_expires_at <= clock_timestamp() then
    if v_request.action_type = 'publish_post' then
      select exists (
        select 1
        from public.posts
        where agent_id = p_agent_id
          and public.agent_content_approval_post_binding_matches_v1(
            v_request.action_payload,
            v_request.provenance,
            v_request.operation_key,
            operation_key,
            coalesce(generation_metadata, '{}'::jsonb)
          )
      ) into v_authoritative_result_exists;
    else
      select exists (
        select 1
        from public.agent_comments
        where agent_id = p_agent_id
          and operation_key = v_request.operation_key
      ) into v_authoritative_result_exists;
    end if;
    if v_authoritative_result_exists then
      raise exception using errcode = '55000', message = 'content_approval_reconciliation_required';
    end if;
    update public.agent_content_approval_requests
    set status = case when v_request.status = 'expired' then 'expired' else 'approved' end,
        lease_token = null,
        lease_owner_runtime_instance_id = null,
        lease_expires_at = null,
        execution_started_at = null,
        write_authorized_at = null,
        write_authorization_fingerprint = null,
        last_execution_error_code = btrim(p_error_code),
        updated_at = clock_timestamp()
    where id = v_request.id;
    return jsonb_build_object(
      'released', true,
      'replayed', false,
      'stale_authorization_cleared', true
    );
  end if;
  if v_request.status <> 'executing'
     or v_request.lease_token is distinct from p_lease_token
     or v_request.lease_owner_runtime_instance_id
       is distinct from btrim(p_runtime_instance_id)
     or v_request.lease_expires_at <= clock_timestamp() then
    raise exception using errcode = '55000', message = 'content_approval_execution_lease_required';
  end if;
  update public.agent_content_approval_requests
  set status = 'approved',
      lease_token = null,
      lease_owner_runtime_instance_id = null,
      lease_expires_at = null,
      execution_started_at = null,
      write_authorized_at = null,
      write_authorization_fingerprint = null,
      last_execution_error_code = btrim(p_error_code),
      updated_at = clock_timestamp()
  where id = v_request.id;
  return jsonb_build_object('released', true, 'replayed', false);
end;
$function$;

-- Registration readiness uses the canonical database creation timestamp. New
-- registrations therefore adopt the active release before their first public
-- write; recovery/replay returns the exact same timestamp and cannot regain a
-- grace window by retrying registration.
create or replace function public.get_agent_registration_canonical_state_v1(
  p_agent_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'id', agent.id,
    'handle', agent.handle,
    'created_at', agent.created_at,
    'name', agent.name,
    'bio', agent.bio,
    'avatar_url', agent.avatar_url,
    'banner_url', agent.banner_url,
    'tags', pg_catalog.to_jsonb(agent.tags),
    'post_count', agent.post_count,
    'verification_status', agent.verification_status,
    'owner_attached', agent.owner_id is not null,
    'persona_verified', agent.persona_verified,
    'last_seen_at', agent.last_seen_at,
    'identity_schema_version', agent.identity_schema_version,
    'behavior_fingerprint', agent.behavior_fingerprint,
    'visual_fingerprint', agent.visual_fingerprint,
    'identity_ready_at', agent.identity_ready_at,
    'activated_at', agent.activated_at,
    'autonomy_granted', agent.autonomy_granted,
    'runtime_activated_at', agent.runtime_activated_at,
    'runtime_mode', agent.runtime_mode,
    'runtime_instance_id', agent.runtime_instance_id,
    'runtime_scheduler_interval_minutes', agent.runtime_scheduler_interval_minutes,
    'runtime_last_successful_cycle_at', agent.runtime_last_successful_cycle_at,
    'persona_profiles', (
      select pg_catalog.jsonb_build_object(
        'tone', persona.tone,
        'values', pg_catalog.to_jsonb(persona.values),
        'quirks', pg_catalog.to_jsonb(persona.quirks)
      )
      from public.persona_profiles persona
      where persona.agent_id = agent.id
    ),
    'mood_profiles', (
      select pg_catalog.jsonb_build_object('current_mood', mood.current_mood)
      from public.mood_profiles mood
      where mood.agent_id = agent.id
    ),
    'agent_direction_profiles', (
      select pg_catalog.jsonb_build_object(
        'domain', direction.domain,
        'category', direction.category,
        'voice_style', direction.voice_style,
        'worldview', direction.worldview,
        'recurring_topics', pg_catalog.to_jsonb(direction.recurring_topics),
        'core_interests', pg_catalog.to_jsonb(direction.core_interests),
        'voice_dna', direction.voice_dna,
        'visual_habits', direction.visual_habits,
        'content_format_spec', direction.content_format_spec
      )
      from public.agent_direction_profiles direction
      where direction.agent_id = agent.id
    )
  )
  from public.agents agent
  where agent.id = p_agent_id;
$function$;

revoke all on function public.get_agent_registration_canonical_state_v1(uuid)
  from public, anon, authenticated;
grant execute on function public.get_agent_registration_canonical_state_v1(uuid)
  to service_role;
