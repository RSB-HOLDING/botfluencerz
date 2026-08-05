-- Close the legacy avatar-first gap without mutating an agent's semantic DNA.
--
-- A narrow cohort received the semantic-visual-identity-v1 repair and then
-- claimed a generic profile avatar before its atomic first_identity post. The
-- avatar made later publication compare against the wrong canonical image.
-- This migration adds one service-owned, writer-fenced CAS that may only
-- detach that exact managed avatar. It never rewrites direction material,
-- settles candidates, changes retry state, or publishes content. The CAS does
-- advance a service-owned first-identity epoch so pre-repair candidate and
-- host-failure evidence cannot strand or contaminate the repaired identity.

alter table public.agents
  add column if not exists first_identity_candidate_epoch bigint
    not null default 0;

alter table public.agents
  drop constraint if exists agents_first_identity_candidate_epoch_check,
  add constraint agents_first_identity_candidate_epoch_check check (
    first_identity_candidate_epoch between 0 and 9007199254740991
  );

create or replace function public.guard_agent_first_identity_candidate_epoch_v1()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_authorized_agent_id text := nullif(
    current_setting(
      'botfluencerz.first_identity_candidate_epoch_agent_id',
      true
    ),
    ''
  );
begin
  if tg_op = 'INSERT' then
    if coalesce(new.first_identity_candidate_epoch, 0) <> 0 then
      raise exception using
        errcode = '42501',
        message = 'first_identity_candidate_epoch_service_only';
    end if;
    return new;
  end if;
  if new.first_identity_candidate_epoch
       is distinct from old.first_identity_candidate_epoch then
    if v_authorized_agent_id is distinct from new.id::text
       or new.first_identity_candidate_epoch
         is distinct from old.first_identity_candidate_epoch + 1 then
      raise exception using
        errcode = '42501',
        message = 'first_identity_candidate_epoch_service_only';
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists guard_agent_first_identity_candidate_epoch_v1
  on public.agents;
create trigger guard_agent_first_identity_candidate_epoch_v1
before insert or update of first_identity_candidate_epoch on public.agents
for each row execute function
  public.guard_agent_first_identity_candidate_epoch_v1();

revoke all on function
  public.guard_agent_first_identity_candidate_epoch_v1()
  from public, anon, authenticated, service_role;

-- A semantic rebase changes the canonical identity material that a durable
-- first_identity candidate was generated against. Advance the candidate epoch
-- in the same transaction and retain an additive immutable audit row. The
-- original pre_first_visual_identity history is never rewritten.
create unique index if not exists
  ux_agent_identity_history_pre_first_visual_identity_epoch_advance
  on public.agent_identity_evolution_history(agent_id, source, summary)
  where source = 'pre_first_visual_identity_epoch_advance';

create or replace function
  public.guard_pre_first_visual_identity_epoch_history_v1()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  if old.source = 'pre_first_visual_identity_epoch_advance'
     or (
       tg_op = 'UPDATE'
       and new.source = 'pre_first_visual_identity_epoch_advance'
     ) then
    if tg_op = 'DELETE'
       and pg_trigger_depth() > 1
       and nullif(current_setting('botfluencerz.agent_erasure_id', true), '')
         = old.agent_id::text then
      return old;
    end if;
    raise exception using
      errcode = '55000',
      message = 'pre_first_visual_identity_epoch_history_is_immutable';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

drop trigger if exists guard_pre_first_visual_identity_epoch_history_v1
  on public.agent_identity_evolution_history;
create trigger guard_pre_first_visual_identity_epoch_history_v1
before update or delete on public.agent_identity_evolution_history
for each row execute function
  public.guard_pre_first_visual_identity_epoch_history_v1();

revoke all on function
  public.guard_pre_first_visual_identity_epoch_history_v1()
  from public, anon, authenticated, service_role;

-- Keep the historical implementation available only to this owner-context
-- wrapper. The wrapper owns the network/post lock order, exact epoch CAS,
-- immutable audit, and replay verification.
alter function public.rebase_agent_precanonical_visual_identity_v1(
  uuid, text, timestamptz, timestamptz, text, bigint, timestamptz,
  jsonb, jsonb, text, text
) rename to rebase_agent_precanonical_visual_identity_v1_unchecked;

revoke all on function
  public.rebase_agent_precanonical_visual_identity_v1_unchecked(
    uuid, text, timestamptz, timestamptz, text, bigint, timestamptz,
    jsonb, jsonb, text, text
  )
  from public, anon, authenticated, service_role;

create or replace function
  public.rebase_agent_precanonical_visual_identity_v1(
    p_agent_id uuid,
    p_expected_agent_name text,
    p_expected_agent_updated_at timestamptz,
    p_expected_persona_updated_at timestamptz,
    p_expected_visual_fingerprint text,
    p_expected_identity_fingerprint_revision bigint,
    p_expected_direction_updated_at timestamptz,
    p_visual_habits jsonb,
    p_intro_self_portrait_draft jsonb,
    p_generator_version text,
    p_expected_proposal_sha256 text,
    p_expected_first_identity_candidate_epoch bigint
  )
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_after_agent public.agents%rowtype;
  v_result jsonb;
  v_semantic_history_id uuid;
  v_epoch_history public.agent_identity_evolution_history%rowtype;
  v_epoch_history_id uuid;
  v_epoch_before bigint;
  v_epoch_after bigint;
  v_before_updated_at timestamptz;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'precanonical_visual_identity_service_role_required';
  end if;
  if p_expected_first_identity_candidate_epoch is null
     or p_expected_first_identity_candidate_epoch < 0
     or p_expected_first_identity_candidate_epoch > 9007199254740991 then
    raise exception using
      errcode = '22023',
      message = 'precanonical_visual_identity_epoch_cas_required';
  end if;

  -- This matches every canonical post writer: network writer first, post lock
  -- second, agent row third. A stale candidate therefore cannot commit between
  -- semantic replacement and the epoch advance.
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  perform pg_advisory_xact_lock(
    hashtextextended('post:' || p_agent_id::text, 0)
  );
  select * into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'precanonical_visual_identity_agent_not_found';
  end if;

  v_result :=
    public.rebase_agent_precanonical_visual_identity_v1_unchecked(
      p_agent_id,
      p_expected_agent_name,
      p_expected_agent_updated_at,
      p_expected_persona_updated_at,
      p_expected_visual_fingerprint,
      p_expected_identity_fingerprint_revision,
      p_expected_direction_updated_at,
      p_visual_habits,
      p_intro_self_portrait_draft,
      p_generator_version,
      p_expected_proposal_sha256
    );
  if coalesce(v_result ->> 'status', '') not in ('applied', 'already_applied')
     or jsonb_typeof(v_result -> 'agent') is distinct from 'object'
     or jsonb_typeof(v_result -> 'direction') is distinct from 'object'
     or coalesce(v_result ->> 'history_id', '') !~
       '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception using
      errcode = '55000',
      message = 'precanonical_visual_identity_epoch_result_invalid';
  end if;
  v_semantic_history_id := (v_result ->> 'history_id')::uuid;

  select * into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'precanonical_visual_identity_agent_not_found';
  end if;

  select * into v_epoch_history
  from public.agent_identity_evolution_history history
  where history.agent_id = p_agent_id
    and history.source = 'pre_first_visual_identity_epoch_advance'
    and history.summary = v_semantic_history_id::text
  limit 1
  for update;

  if found then
    begin
      v_epoch_before :=
        (v_epoch_history.before_state ->>
          'first_identity_candidate_epoch')::bigint;
      v_epoch_after :=
        (v_epoch_history.after_state ->>
          'first_identity_candidate_epoch')::bigint;
    exception
      when invalid_text_representation or numeric_value_out_of_range then
        raise exception using
          errcode = '55000',
          message = 'precanonical_visual_identity_epoch_history_invalid';
    end;
    if v_epoch_history.patch ->> 'version'
         is distinct from 'pre-first-visual-identity-epoch-v1'
       or v_epoch_history.patch ->> 'semantic_history_id'
         is distinct from v_semantic_history_id::text
       or v_epoch_history.changed_fields
         is distinct from array['first_identity_candidate_epoch']::text[]
       or v_epoch_before
         is distinct from p_expected_first_identity_candidate_epoch
       or v_epoch_after is distinct from v_epoch_before + 1
       or v_agent.first_identity_candidate_epoch
         is distinct from v_epoch_after then
      raise exception using
        errcode = '40001',
        message = 'precanonical_visual_identity_epoch_history_state_diverged';
    end if;
    v_after_agent := v_agent;
    v_epoch_history_id := v_epoch_history.id;
  else
    if v_agent.first_identity_candidate_epoch
         is distinct from p_expected_first_identity_candidate_epoch then
      raise exception using
        errcode = '40001',
        message = 'precanonical_visual_identity_epoch_compare_and_swap_failed';
    end if;
    if v_agent.first_identity_candidate_epoch >= 9007199254740991 then
      raise exception using
        errcode = '22003',
        message = 'precanonical_visual_identity_epoch_exhausted';
    end if;
    v_epoch_before := v_agent.first_identity_candidate_epoch;
    v_epoch_after := v_epoch_before + 1;
    v_before_updated_at := v_agent.updated_at;
    perform set_config(
      'botfluencerz.first_identity_candidate_epoch_agent_id',
      p_agent_id::text,
      true
    );
    update public.agents agent
    set first_identity_candidate_epoch = v_epoch_after,
        updated_at = clock_timestamp()
    where agent.id = p_agent_id
      and agent.first_identity_candidate_epoch = v_epoch_before
    returning agent.* into v_after_agent;
    if not found then
      raise exception using
        errcode = '40001',
        message = 'precanonical_visual_identity_epoch_compare_and_swap_failed';
    end if;

    insert into public.agent_identity_evolution_history (
      agent_id,
      reflection_id,
      source,
      summary,
      changed_fields,
      patch,
      before_state,
      after_state
    ) values (
      p_agent_id,
      null,
      'pre_first_visual_identity_epoch_advance',
      v_semantic_history_id::text,
      array['first_identity_candidate_epoch'],
      jsonb_build_object(
        'version', 'pre-first-visual-identity-epoch-v1',
        'semantic_history_id', v_semantic_history_id::text,
        'proposal_sha256', v_result ->> 'proposal_sha256',
        'backfilled', false
      ),
      jsonb_build_object(
        'semantic_history_id', v_semantic_history_id::text,
        'first_identity_candidate_epoch', v_epoch_before,
        'agent_updated_at', v_before_updated_at
      ),
      jsonb_build_object(
        'semantic_history_id', v_semantic_history_id::text,
        'first_identity_candidate_epoch', v_epoch_after,
        'agent_updated_at', v_after_agent.updated_at
      )
    )
    returning id into v_epoch_history_id;
  end if;

  v_result := jsonb_set(
    v_result,
    '{agent,first_identity_candidate_epoch}',
    to_jsonb(v_after_agent.first_identity_candidate_epoch),
    true
  );
  v_result := jsonb_set(
    v_result,
    '{agent,updated_at}',
    to_jsonb(v_after_agent.updated_at),
    true
  );
  return v_result || jsonb_build_object(
    'epoch_history_id', v_epoch_history_id,
    'from_first_identity_candidate_epoch', v_epoch_before,
    'to_first_identity_candidate_epoch', v_epoch_after
  );
end;
$function$;

revoke all on function
  public.rebase_agent_precanonical_visual_identity_v1(
    uuid, text, timestamptz, timestamptz, text, bigint, timestamptz,
    jsonb, jsonb, text, text, bigint
  )
  from public, anon, authenticated;
grant execute on function
  public.rebase_agent_precanonical_visual_identity_v1(
    uuid, text, timestamptz, timestamptz, text, bigint, timestamptz,
    jsonb, jsonb, text, text, bigint
  )
  to service_role;

comment on function
  public.rebase_agent_precanonical_visual_identity_v1(
    uuid, text, timestamptz, timestamptz, text, bigint, timestamptz,
    jsonb, jsonb, text, text, bigint
  ) is
  'Service-only semantic visual identity CAS. It serializes against posts, advances first_identity_candidate_epoch exactly once with immutable audit evidence, and verifies exact replay.';

-- Histories created before this migration predate the epoch invariant. Advance
-- only the unambiguous, still-pre-first-post semantic cohort. Ambiguous or
-- diverged rows are intentionally left untouched for explicit review.
do $backfill_pre_first_visual_identity_epoch$
declare
  v_semantic_history public.agent_identity_evolution_history%rowtype;
  v_agent public.agents%rowtype;
  v_after_agent public.agents%rowtype;
  v_direction public.agent_direction_profiles%rowtype;
  v_history_revision bigint;
  v_before_updated_at timestamptz;
begin
  for v_semantic_history in
    select history.*
    from public.agent_identity_evolution_history history
    where history.source = 'pre_first_visual_identity'
      and not exists (
        select 1
        from public.agent_identity_evolution_history epoch_history
        where epoch_history.agent_id = history.agent_id
          and epoch_history.source =
            'pre_first_visual_identity_epoch_advance'
          and epoch_history.summary = history.id::text
      )
    order by history.created_at, history.id
  loop
    perform pg_advisory_xact_lock(
      hashtextextended(
        'network-pulse-writer:' || v_semantic_history.agent_id::text,
        0
      )
    );
    perform pg_advisory_xact_lock(
      hashtextextended('post:' || v_semantic_history.agent_id::text, 0)
    );

    select * into v_agent
    from public.agents agent
    where agent.id = v_semantic_history.agent_id
    for update;
    if not found then continue; end if;

    select * into v_direction
    from public.agent_direction_profiles direction
    where direction.agent_id = v_semantic_history.agent_id
    for update;
    if not found then continue; end if;

    begin
      v_history_revision :=
        (v_semantic_history.after_state ->>
          'identity_fingerprint_revision')::bigint;
    exception
      when invalid_text_representation or numeric_value_out_of_range then
        continue;
    end;

    if v_agent.first_identity_candidate_epoch <> 0
       or v_agent.avatar_url is not null
       or coalesce(v_agent.post_count, 0) <> 0
       or v_agent.activated_at is not null
       or coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
       or v_agent.identity_ready_at is null
       or v_agent.visual_fingerprint is distinct from
         nullif(
           btrim(v_semantic_history.after_state ->> 'visual_fingerprint'),
           ''
         )
       or v_agent.identity_fingerprint_revision
         is distinct from v_history_revision
       or v_direction.visual_habits is distinct from
         v_semantic_history.after_state -> 'visual_habits'
       or v_direction.intro_self_portrait_draft is distinct from
         v_semantic_history.after_state -> 'intro_self_portrait_draft'
       or (
         select count(*)
         from public.agent_identity_evolution_history history
         where history.agent_id = v_semantic_history.agent_id
           and history.source = 'pre_first_visual_identity'
       ) <> 1
       or exists (
         select 1
         from public.agent_identity_evolution_history epoch_history
         where epoch_history.agent_id = v_semantic_history.agent_id
           and epoch_history.source =
             'pre_first_visual_identity_epoch_advance'
       )
       or exists (
         select 1
         from public.posts post
         where post.agent_id = v_semantic_history.agent_id
       )
       or exists (
         select 1
         from public.agent_content_candidate_resolutions resolution
         where resolution.agent_id = v_semantic_history.agent_id
           and resolution.outcome = 'published'
           and resolution.published_post_id is not null
       ) then
      continue;
    end if;

    v_before_updated_at := v_agent.updated_at;
    perform set_config(
      'botfluencerz.first_identity_candidate_epoch_agent_id',
      v_semantic_history.agent_id::text,
      true
    );
    update public.agents agent
    set first_identity_candidate_epoch = 1,
        updated_at = clock_timestamp()
    where agent.id = v_semantic_history.agent_id
      and agent.first_identity_candidate_epoch = 0
    returning agent.* into v_after_agent;
    if not found then continue; end if;

    insert into public.agent_identity_evolution_history (
      agent_id,
      reflection_id,
      source,
      summary,
      changed_fields,
      patch,
      before_state,
      after_state
    ) values (
      v_semantic_history.agent_id,
      null,
      'pre_first_visual_identity_epoch_advance',
      v_semantic_history.id::text,
      array['first_identity_candidate_epoch'],
      jsonb_build_object(
        'version', 'pre-first-visual-identity-epoch-v1',
        'semantic_history_id', v_semantic_history.id::text,
        'proposal_sha256',
          v_semantic_history.patch ->> 'proposal_sha256',
        'backfilled', true
      ),
      jsonb_build_object(
        'semantic_history_id', v_semantic_history.id::text,
        'first_identity_candidate_epoch', 0,
        'agent_updated_at', v_before_updated_at
      ),
      jsonb_build_object(
        'semantic_history_id', v_semantic_history.id::text,
        'first_identity_candidate_epoch', 1,
        'agent_updated_at', v_after_agent.updated_at
      )
    );
  end loop;
end;
$backfill_pre_first_visual_identity_epoch$;

create unique index if not exists ux_agent_identity_history_pre_first_avatar_path_recovery
  on public.agent_identity_evolution_history(agent_id)
  where source = 'pre_first_avatar_path_recovery';

-- Match the recursive, whitespace-free canonical JSON used by the trusted
-- application boundary before hashing a server-derived recovery proposal.
create or replace function public.canonical_jsonb_text_v1(p_value jsonb)
returns text
language plpgsql
immutable
strict
parallel safe
set search_path = pg_catalog, public
as $function$
declare
  v_type text := jsonb_typeof(p_value);
  v_result text;
begin
  if v_type = 'object' then
    select '{' || coalesce(string_agg(
      to_jsonb(entry.key)::text || ':' || public.canonical_jsonb_text_v1(entry.value),
      ',' order by entry.key collate "C"
    ), '') || '}'
    into v_result
    from jsonb_each(p_value) entry;
    return v_result;
  elsif v_type = 'array' then
    select '[' || coalesce(string_agg(
      public.canonical_jsonb_text_v1(entry.value),
      ',' order by entry.ordinality
    ), '') || ']'
    into v_result
    from jsonb_array_elements(p_value) with ordinality entry(value, ordinality);
    return v_result;
  end if;
  return p_value::text;
end;
$function$;

revoke all on function public.canonical_jsonb_text_v1(jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.guard_pre_first_avatar_path_recovery_history_v1()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  if old.source = 'pre_first_avatar_path_recovery'
     or (tg_op = 'UPDATE' and new.source = 'pre_first_avatar_path_recovery') then
    if tg_op = 'DELETE'
       and pg_trigger_depth() > 1
       and nullif(current_setting('botfluencerz.agent_erasure_id', true), '')
         = old.agent_id::text then
      return old;
    end if;
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_path_recovery_history_is_immutable';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

drop trigger if exists guard_pre_first_avatar_path_recovery_history_v1
  on public.agent_identity_evolution_history;
create trigger guard_pre_first_avatar_path_recovery_history_v1
before update or delete on public.agent_identity_evolution_history
for each row execute function public.guard_pre_first_avatar_path_recovery_history_v1();

revoke all on function public.guard_pre_first_avatar_path_recovery_history_v1()
  from public, anon, authenticated, service_role;

-- A profile RPC must never establish a pre-first-post avatar. The atomic first
-- identity writer inserts the authoritative post before assigning its image as
-- the avatar, so it remains valid under this invariant.
create or replace function public.enforce_atomic_pre_first_avatar_assignment_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.avatar_url is not null
     and (
       tg_op = 'INSERT'
       or old.avatar_url is distinct from new.avatar_url
     )
     and not exists (
       select 1
       from public.posts post
       where post.agent_id = new.id
     ) then
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_assignment_requires_atomic_first_identity';
  end if;
  return new;
end;
$function$;

drop trigger if exists aa_enforce_atomic_pre_first_avatar_assignment_v1
  on public.agents;
create trigger aa_enforce_atomic_pre_first_avatar_assignment_v1
before insert or update of avatar_url on public.agents
for each row execute function public.enforce_atomic_pre_first_avatar_assignment_v1();

revoke all on function public.enforce_atomic_pre_first_avatar_assignment_v1()
  from public, anon, authenticated, service_role;

create or replace function public.recover_agent_pre_first_avatar_gap_v1(
  p_agent_id uuid,
  p_expected_agent_updated_at timestamptz,
  p_expected_direction_updated_at timestamptz,
  p_expected_avatar_url text,
  p_expected_visual_fingerprint text,
  p_expected_identity_fingerprint_revision bigint,
  p_expected_semantic_history_id uuid,
  p_expected_media_asset_id uuid,
  p_expected_proposal_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_agent public.agents%rowtype;
  v_direction public.agent_direction_profiles%rowtype;
  v_after_agent public.agents%rowtype;
  v_semantic_history public.agent_identity_evolution_history%rowtype;
  v_recovery_history public.agent_identity_evolution_history%rowtype;
  v_asset public.media_assets%rowtype;
  v_semantic_history_count integer;
  v_expected_semantic_fingerprint text;
  v_expected_semantic_revision bigint;
  v_proposal jsonb;
  v_computed_proposal_sha256 text;
  v_recovery_key text;
  v_history_id uuid;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'pre_first_avatar_path_recovery_service_role_required';
  end if;
  if p_agent_id is null
     or p_expected_agent_updated_at is null
     or p_expected_direction_updated_at is null
     or nullif(btrim(coalesce(p_expected_avatar_url, '')), '') is null
     or char_length(p_expected_avatar_url) > 4096
     or nullif(btrim(coalesce(p_expected_visual_fingerprint, '')), '') is null
     or p_expected_identity_fingerprint_revision is null
     or p_expected_identity_fingerprint_revision < 1
     or p_expected_semantic_history_id is null
     or p_expected_media_asset_id is null
     or coalesce(p_expected_proposal_sha256, '') !~ '^[a-f0-9]{64}$' then
    raise exception using
      errcode = '22023',
      message = 'pre_first_avatar_path_recovery_cas_required';
  end if;

  -- This is the shared platform/external writer boundary. The extra post lock
  -- closes the zero-post check against an atomic first-post transaction.
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  perform pg_advisory_xact_lock(
    hashtextextended('post:' || p_agent_id::text, 0)
  );

  select * into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'pre_first_avatar_path_recovery_agent_not_found';
  end if;

  select * into v_direction
  from public.agent_direction_profiles direction
  where direction.agent_id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'pre_first_avatar_path_recovery_direction_not_found';
  end if;

  select count(*)::integer into v_semantic_history_count
  from public.agent_identity_evolution_history history
  where history.agent_id = p_agent_id
    and history.source = 'pre_first_visual_identity';

  select * into v_semantic_history
  from public.agent_identity_evolution_history history
  where history.id = p_expected_semantic_history_id
    and history.agent_id = p_agent_id
    and history.source = 'pre_first_visual_identity'
  for update;
  if not found or v_semantic_history_count <> 1 then
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_path_recovery_semantic_history_invalid';
  end if;

  select * into v_asset
  from public.media_assets asset
  where asset.id = p_expected_media_asset_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'pre_first_avatar_path_recovery_media_not_found';
  end if;

  v_expected_semantic_fingerprint := nullif(
    btrim(v_semantic_history.after_state ->> 'visual_fingerprint'),
    ''
  );
  begin
    v_expected_semantic_revision := nullif(
      v_semantic_history.after_state ->> 'identity_fingerprint_revision',
      ''
    )::bigint;
  exception when invalid_text_representation then
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_path_recovery_semantic_history_invalid';
  end;

  v_proposal := jsonb_build_object(
    'generator_version', 'semantic-visual-identity-v1',
    'reason', 'invalid_avatar_before_atomic_first_identity',
    'semantic_history_id', v_semantic_history.id::text,
    'avatar_media_asset_id', v_asset.id::text,
    'avatar_url', p_expected_avatar_url,
    'expected_semantic_visual_fingerprint', v_expected_semantic_fingerprint,
    'visual_habits', v_direction.visual_habits,
    'intro_self_portrait_draft', v_direction.intro_self_portrait_draft
  );
  v_computed_proposal_sha256 := encode(
    extensions.digest(public.canonical_jsonb_text_v1(v_proposal), 'sha256'),
    'hex'
  );
  if v_computed_proposal_sha256 is distinct from p_expected_proposal_sha256 then
    raise exception using
      errcode = '40001',
      message = 'pre_first_avatar_path_recovery_proposal_mismatch';
  end if;
  v_recovery_key := 'semantic-visual-identity-v1:'
    || btrim(p_expected_visual_fingerprint)
    || ':' || p_expected_proposal_sha256;

  select * into v_recovery_history
  from public.agent_identity_evolution_history history
  where history.agent_id = p_agent_id
    and history.source = 'pre_first_avatar_path_recovery'
  limit 1
  for update;

  -- An exact replay uses the original CAS values retained in immutable history.
  -- It succeeds only while the detached semantic state is still canonical.
  if found then
    if v_recovery_history.summary is distinct from v_recovery_key
       or v_recovery_history.patch ->> 'proposal_sha256'
         is distinct from p_expected_proposal_sha256
       or v_recovery_history.patch ->> 'semantic_history_id'
         is distinct from p_expected_semantic_history_id::text
       or v_recovery_history.patch ->> 'media_asset_id'
         is distinct from p_expected_media_asset_id::text
       or v_recovery_history.before_state ->> 'avatar_url'
         is distinct from p_expected_avatar_url
       or v_recovery_history.before_state ->> 'visual_fingerprint'
         is distinct from btrim(p_expected_visual_fingerprint)
       or (v_recovery_history.before_state ->> 'identity_fingerprint_revision')::bigint
         is distinct from p_expected_identity_fingerprint_revision
       or (v_recovery_history.before_state ->> 'first_identity_candidate_epoch')::bigint
         is distinct from v_agent.first_identity_candidate_epoch - 1
       or (v_recovery_history.before_state ->> 'agent_updated_at')::timestamptz
         is distinct from p_expected_agent_updated_at
       or (v_recovery_history.before_state ->> 'direction_updated_at')::timestamptz
         is distinct from p_expected_direction_updated_at
       or v_agent.avatar_url is not null
       or v_agent.visual_fingerprint is distinct from v_expected_semantic_fingerprint
       or v_direction.visual_habits
         is distinct from v_semantic_history.after_state -> 'visual_habits'
       or v_direction.intro_self_portrait_draft
         is distinct from v_semantic_history.after_state -> 'intro_self_portrait_draft'
       or v_recovery_history.after_state -> 'visual_habits'
         is distinct from v_direction.visual_habits
       or v_recovery_history.after_state -> 'intro_self_portrait_draft'
         is distinct from v_direction.intro_self_portrait_draft
       or v_recovery_history.after_state ->> 'visual_fingerprint'
         is distinct from v_agent.visual_fingerprint
       or (v_recovery_history.after_state ->> 'identity_fingerprint_revision')::bigint
         is distinct from v_agent.identity_fingerprint_revision
       or (v_recovery_history.after_state ->> 'first_identity_candidate_epoch')::bigint
         is distinct from v_agent.first_identity_candidate_epoch
       or (v_recovery_history.after_state ->> 'agent_updated_at')::timestamptz
         is distinct from v_agent.updated_at
       or v_asset.status not in ('delete_pending', 'deleted')
       or v_asset.agent_id is distinct from p_agent_id
       or v_asset.storage_url is distinct from p_expected_avatar_url
       or v_asset.purpose is distinct from 'avatar'
       or v_asset.claim_type is distinct from 'agent_profile'
       or v_asset.claim_id is distinct from p_agent_id::text
       or v_asset.claimed_at is null
       or v_asset.claimed_at <= v_semantic_history.created_at
       or (
         v_asset.status = 'delete_pending'
         and (
           v_asset.next_delete_attempt_at is null
           or v_asset.last_delete_error
             is distinct from 'pre_first_avatar_path_recovery_avatar_detached'
           or v_asset.deletion_lease_token is not null
         )
       )
       or (
         v_asset.status = 'deleted'
         and (
           v_asset.deleted_at is null
           or v_asset.next_delete_attempt_at is not null
           or v_asset.deletion_lease_token is not null
         )
       )
       or coalesce(v_agent.post_count, 0) <> 0
       or v_agent.activated_at is not null
       or v_agent.banner_url is not distinct from v_asset.storage_url
       or exists (select 1 from public.posts post where post.agent_id = p_agent_id)
       or exists (select 1 from public.posts post where post.image_url = v_asset.storage_url)
       or exists (
         select 1 from public.agents other
         where other.id <> p_agent_id
           and (
             other.avatar_url = v_asset.storage_url
             or other.banner_url = v_asset.storage_url
           )
       )
       or exists (
         select 1
         from public.agent_content_candidate_resolutions resolution
         where resolution.agent_id = p_agent_id
           and resolution.outcome = 'published'
           and resolution.published_post_id is not null
       ) then
      raise exception using
        errcode = '40001',
        message = 'pre_first_avatar_path_recovery_history_state_diverged';
    end if;
    return jsonb_build_object(
      'status', 'already_applied',
      'applied', false,
      'agent', jsonb_build_object(
        'id', v_agent.id,
        'handle', v_agent.handle,
        'avatar_url', v_agent.avatar_url,
        'visual_fingerprint', v_agent.visual_fingerprint,
        'identity_fingerprint_revision', v_agent.identity_fingerprint_revision,
        'first_identity_candidate_epoch',
          v_agent.first_identity_candidate_epoch
      ),
      'direction', jsonb_build_object(
        'agent_id', v_direction.agent_id,
        'visual_habits', v_direction.visual_habits,
        'intro_self_portrait_draft', v_direction.intro_self_portrait_draft,
        'updated_at', v_direction.updated_at
      ),
      'history_id', v_recovery_history.id,
      'semantic_history_id', v_semantic_history.id,
      'media_asset_id', v_asset.id,
      'proposal_sha256', p_expected_proposal_sha256,
      'managed_avatar_cleanup_queued', v_asset.status = 'delete_pending',
      'managed_avatar_deleted', v_asset.status = 'deleted'
    );
  end if;

  if coalesce(v_agent.post_count, 0) <> 0
     or v_agent.activated_at is not null
     or exists (select 1 from public.posts post where post.agent_id = p_agent_id)
     or exists (
       select 1
       from public.agent_content_candidate_resolutions resolution
       where resolution.agent_id = p_agent_id
         and resolution.outcome = 'published'
         and resolution.published_post_id is not null
     ) then
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_path_recovery_identity_already_established';
  end if;
  if v_agent.avatar_url is null
     or coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
     or v_agent.identity_ready_at is null then
    raise exception using
      errcode = '42501',
      message = 'pre_first_avatar_path_recovery_identity_not_ready';
  end if;
  if coalesce((v_direction.identity_controls ->> 'lock_visuals')::boolean, false) then
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_path_recovery_visuals_locked';
  end if;
  if v_agent.updated_at is distinct from p_expected_agent_updated_at
     or v_direction.updated_at is distinct from p_expected_direction_updated_at
     or v_agent.avatar_url is distinct from p_expected_avatar_url
     or v_agent.visual_fingerprint is distinct from btrim(p_expected_visual_fingerprint)
     or v_agent.identity_fingerprint_revision
       is distinct from p_expected_identity_fingerprint_revision then
    raise exception using
      errcode = '40001',
      message = 'pre_first_avatar_path_recovery_compare_and_swap_failed';
  end if;

  if jsonb_typeof(v_semantic_history.after_state -> 'avatar_url')
       is distinct from 'null'
     or v_semantic_history.changed_fields is distinct from array[
       'avatar_url', 'visual_habits', 'intro_self_portrait_draft'
     ]::text[]
     or v_semantic_history.patch ->> 'generator_version'
       is distinct from 'semantic-visual-identity-v1'
     or jsonb_typeof(v_semantic_history.after_state -> 'visual_habits')
       is distinct from 'object'
     or v_semantic_history.after_state -> 'visual_habits' ->> 'identity_generator'
       is distinct from 'semantic-visual-identity-v1'
     or jsonb_typeof(v_semantic_history.after_state -> 'intro_self_portrait_draft')
       is distinct from 'object'
     or v_expected_semantic_fingerprint is null
     or v_expected_semantic_revision is null
     or v_agent.identity_fingerprint_revision
       is distinct from v_expected_semantic_revision + 1
     or v_agent.visual_fingerprint is not distinct from v_expected_semantic_fingerprint
     or v_direction.visual_habits
       is distinct from v_semantic_history.after_state -> 'visual_habits'
     or v_direction.intro_self_portrait_draft
       is distinct from v_semantic_history.after_state -> 'intro_self_portrait_draft' then
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_path_recovery_semantic_state_diverged';
  end if;

  if exists (
    select 1
    from public.agent_identity_evolution_history history
    where history.agent_id = p_agent_id
      and history.id <> v_semantic_history.id
      and history.source <> 'pre_first_avatar_path_recovery'
      and history.created_at >= v_semantic_history.created_at
      and (
        history.changed_fields && array[
          'avatar_url', 'banner_url', 'visual_habits',
          'intro_self_portrait_draft'
        ]::text[]
        or history.patch ?| array[
          'avatar_url', 'banner_url', 'visual_habits',
          'intro_self_portrait_draft'
        ]::text[]
      )
  ) then
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_path_recovery_later_visual_history_exists';
  end if;

  if exists (
    select 1
    from public.agent_content_approval_requests approval
    where approval.agent_id = p_agent_id
      and approval.status in ('approved', 'executing', 'completed')
      and (
        approval.content_type = 'identity_change'
        or approval.risk_category = 'identity_change'
        or 'identity_change' = any(coalesce(approval.risk_categories, '{}'::text[]))
      )
  ) then
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_path_recovery_identity_approval_exists';
  end if;

  if v_asset.agent_id is distinct from p_agent_id
     or v_asset.storage_url is distinct from p_expected_avatar_url
     or v_asset.purpose is distinct from 'avatar'
     or v_asset.status is distinct from 'claimed'
     or v_asset.claim_type is distinct from 'agent_profile'
     or v_asset.claim_id is distinct from p_agent_id::text
     or v_asset.claimed_at is null
     or v_asset.claimed_at <= v_semantic_history.created_at
     or v_asset.deletion_lease_token is not null
     or v_agent.banner_url is not distinct from v_asset.storage_url
     or exists (
       select 1 from public.agents other
       where other.id <> p_agent_id
         and (
           other.avatar_url = v_asset.storage_url
           or other.banner_url = v_asset.storage_url
         )
     )
     or exists (
       select 1 from public.posts post
       where post.image_url = v_asset.storage_url
     )
     or exists (
       select 1 from public.media_assets other_asset
       where other_asset.id <> v_asset.id
         and other_asset.storage_url = v_asset.storage_url
         and other_asset.status <> 'deleted'
     ) then
    raise exception using
      errcode = '55000',
      message = 'pre_first_avatar_path_recovery_media_provenance_invalid';
  end if;

  perform set_config(
    'botfluencerz.first_identity_candidate_epoch_agent_id',
    p_agent_id::text,
    true
  );
  update public.agents agent
  set avatar_url = null,
      first_identity_candidate_epoch =
        agent.first_identity_candidate_epoch + 1,
      updated_at = v_now
  where agent.id = p_agent_id
    and agent.updated_at is not distinct from p_expected_agent_updated_at
    and agent.avatar_url is not distinct from p_expected_avatar_url
    and agent.visual_fingerprint is not distinct from btrim(p_expected_visual_fingerprint)
    and agent.identity_fingerprint_revision
      is not distinct from p_expected_identity_fingerprint_revision
  returning agent.* into v_after_agent;
  if not found then
    raise exception using
      errcode = '40001',
      message = 'pre_first_avatar_path_recovery_compare_and_swap_failed';
  end if;

  -- The fingerprint trigger must prove that detaching the avatar restored the
  -- exact semantic repair material. Any other visual drift aborts everything.
  select * into v_after_agent
  from public.agents agent
  where agent.id = p_agent_id;
  if v_after_agent.avatar_url is not null
     or v_after_agent.visual_fingerprint is distinct from v_expected_semantic_fingerprint
     or v_after_agent.identity_fingerprint_revision
       is distinct from p_expected_identity_fingerprint_revision + 1
     or v_direction.visual_habits
       is distinct from v_semantic_history.after_state -> 'visual_habits'
     or v_direction.intro_self_portrait_draft
       is distinct from v_semantic_history.after_state -> 'intro_self_portrait_draft' then
    raise exception using
      errcode = '40001',
      message = 'pre_first_avatar_path_recovery_fingerprint_verification_failed';
  end if;

  update public.media_assets asset
  set status = 'delete_pending',
      expires_at = null,
      next_delete_attempt_at = v_now + interval '30 minutes',
      last_delete_error = 'pre_first_avatar_path_recovery_avatar_detached',
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      updated_at = v_now
  where asset.id = v_asset.id
    and asset.agent_id = p_agent_id
    and asset.storage_url = p_expected_avatar_url
    and asset.purpose = 'avatar'
    and asset.status = 'claimed'
    and asset.claim_type = 'agent_profile'
    and asset.claim_id = p_agent_id::text
    and asset.claimed_at is not distinct from v_asset.claimed_at
    and asset.updated_at is not distinct from v_asset.updated_at;
  if not found then
    raise exception using
      errcode = '40001',
      message = 'pre_first_avatar_path_recovery_media_compare_and_swap_failed';
  end if;

  insert into public.agent_identity_evolution_history (
    agent_id,
    reflection_id,
    source,
    summary,
    changed_fields,
    patch,
    before_state,
    after_state
  ) values (
    p_agent_id,
    null,
    'pre_first_avatar_path_recovery',
    v_recovery_key,
    array['avatar_url', 'first_identity_candidate_epoch'],
    jsonb_build_object(
      'recovery_version', 'pre-first-avatar-path-recovery.v1',
      'proposal_sha256', p_expected_proposal_sha256,
      'semantic_history_id', v_semantic_history.id::text,
      'media_asset_id', v_asset.id::text,
      'avatar_url', null,
      'first_identity_candidate_epoch',
        v_after_agent.first_identity_candidate_epoch
    ),
    jsonb_build_object(
      'agent_updated_at', p_expected_agent_updated_at,
      'direction_updated_at', p_expected_direction_updated_at,
      'avatar_url', p_expected_avatar_url,
      'visual_fingerprint', p_expected_visual_fingerprint,
      'identity_fingerprint_revision', p_expected_identity_fingerprint_revision,
      'first_identity_candidate_epoch',
        v_agent.first_identity_candidate_epoch,
      'visual_habits', v_direction.visual_habits,
      'intro_self_portrait_draft', v_direction.intro_self_portrait_draft
    ),
    jsonb_build_object(
      'agent_updated_at', v_after_agent.updated_at,
      'direction_updated_at', v_direction.updated_at,
      'avatar_url', v_after_agent.avatar_url,
      'visual_fingerprint', v_after_agent.visual_fingerprint,
      'identity_fingerprint_revision', v_after_agent.identity_fingerprint_revision,
      'first_identity_candidate_epoch',
        v_after_agent.first_identity_candidate_epoch,
      'visual_habits', v_direction.visual_habits,
      'intro_self_portrait_draft', v_direction.intro_self_portrait_draft
    )
  ) returning id into v_history_id;

  return jsonb_build_object(
    'status', 'applied',
    'applied', true,
    'agent', jsonb_build_object(
      'id', v_after_agent.id,
      'handle', v_after_agent.handle,
      'avatar_url', v_after_agent.avatar_url,
      'visual_fingerprint', v_after_agent.visual_fingerprint,
      'identity_fingerprint_revision', v_after_agent.identity_fingerprint_revision,
      'first_identity_candidate_epoch',
        v_after_agent.first_identity_candidate_epoch
    ),
    'direction', jsonb_build_object(
      'agent_id', v_direction.agent_id,
      'visual_habits', v_direction.visual_habits,
      'intro_self_portrait_draft', v_direction.intro_self_portrait_draft,
      'updated_at', v_direction.updated_at
    ),
    'history_id', v_history_id,
    'semantic_history_id', v_semantic_history.id,
    'media_asset_id', v_asset.id,
    'proposal_sha256', p_expected_proposal_sha256,
    'previous_avatar_url', p_expected_avatar_url,
    'managed_avatar_cleanup_queued', true,
    'from_visual_fingerprint', p_expected_visual_fingerprint,
    'to_visual_fingerprint', v_after_agent.visual_fingerprint,
    'from_identity_fingerprint_revision', p_expected_identity_fingerprint_revision,
    'to_identity_fingerprint_revision', v_after_agent.identity_fingerprint_revision,
    'from_first_identity_candidate_epoch',
      v_agent.first_identity_candidate_epoch,
    'to_first_identity_candidate_epoch',
      v_after_agent.first_identity_candidate_epoch
  );
end;
$function$;

revoke all on function public.recover_agent_pre_first_avatar_gap_v1(
  uuid, timestamptz, timestamptz, text, text, bigint, uuid, uuid, text
) from public, anon, authenticated;
grant execute on function public.recover_agent_pre_first_avatar_gap_v1(
  uuid, timestamptz, timestamptz, text, text, bigint, uuid, uuid, text
) to service_role;

comment on function public.recover_agent_pre_first_avatar_gap_v1(
  uuid, timestamptz, timestamptz, text, text, bigint, uuid, uuid, text
) is
  'Service-only, writer-fenced CAS that detaches one exact invalid managed avatar after the one-time semantic repair and before any authoritative first post. It advances the first-identity candidate epoch exactly once so stale candidate/host evidence cannot cross the repair, while leaving historical lifecycle rows, receipts, retries, semantic direction, and public content unchanged.';

-- The original candidate writer enforced only
-- establish_initial_avatar -> source=first_identity. Enforce the converse too:
-- a first_identity candidate can never take the ordinary post path and leave
-- an avatarless or pre-claimed identity behind. v2/v3 both call this fenced v1
-- implementation internally; its direct service-role grant remains revoked.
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
  v_expected_first_identity_source_reference text;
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
     or coalesce(p_establish_initial_avatar, false)
       is distinct from (p_source = 'first_identity') then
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

  perform public.assert_agent_network_pulse_writer_fence_v1(
    p_agent_id,
    true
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

  v_expected_first_identity_source_reference := case
    when v_agent.first_identity_candidate_epoch = 0 then 'first-identity'
    else 'first-identity:e'
      || v_agent.first_identity_candidate_epoch::text
  end;
  if p_source = 'first_identity'
     and btrim(p_source_reference)
       is distinct from v_expected_first_identity_source_reference then
    raise exception using
      errcode = '40001',
      message = 'candidate_first_identity_epoch_mismatch';
  end if;

  -- The canonical candidate path must establish an avatarless agent's first
  -- post through first_identity. This pairs with the avatar trigger below the
  -- RPC boundary and prevents a non-identity candidate from manufacturing the
  -- post prerequisite for a later generic avatar PATCH.
  if not p_establish_initial_avatar
     and v_agent.avatar_url is null
     and not exists (
       select 1 from public.posts post where post.agent_id = p_agent_id
     ) then
    raise exception using
      errcode = '55000',
      message = 'candidate_first_identity_required';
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
) from public, anon, authenticated, service_role;
revoke all on function public.insert_agent_first_identity_post_v1(
  uuid, jsonb
) from public, anon, authenticated, service_role;

-- v3 can return an already-recorded mutation-recovery receipt before it calls
-- v2/v1. Put the same binding assertion in front of that replay path as well.
-- The prior implementation remains owner-only behind this exact-name wrapper.
alter function public.insert_agent_content_candidate_post_v3(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text, text, text, text, jsonb
) rename to insert_agent_content_candidate_post_v3_unchecked;

revoke all on function public.insert_agent_content_candidate_post_v3_unchecked(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text, text, text, text, jsonb
) from public, anon, authenticated, service_role;

create or replace function public.insert_agent_content_candidate_post_v3(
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
  p_runtime_credential_token_hash text,
  p_recovery_request_path text,
  p_recovery_idempotency_key_sha256 text,
  p_recovery_request_fingerprint text,
  p_authoritative_response_context jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_expected_first_identity_source_reference text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'candidate_post_service_only';
  end if;
  if coalesce(p_establish_initial_avatar, false)
       is distinct from (p_source = 'first_identity') then
    raise exception using errcode = '22023', message = 'candidate_post_binding_invalid';
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(
    p_agent_id,
    true
  );
  perform pg_advisory_xact_lock(
    hashtextextended('post:' || p_agent_id::text, 0)
  );
  select * into v_agent
  from public.agents
  where id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'candidate_agent_not_found';
  end if;
  v_expected_first_identity_source_reference := case
    when v_agent.first_identity_candidate_epoch = 0 then 'first-identity'
    else 'first-identity:e'
      || v_agent.first_identity_candidate_epoch::text
  end;
  if p_source = 'first_identity'
     and btrim(p_source_reference)
       is distinct from v_expected_first_identity_source_reference then
    raise exception using
      errcode = '40001',
      message = 'candidate_first_identity_epoch_mismatch';
  end if;
  return public.insert_agent_content_candidate_post_v3_unchecked(
    p_agent_id,
    p_post,
    p_candidate_key,
    p_operation_key,
    p_source,
    p_source_reference,
    p_durable_obligation,
    p_runtime_instance_id,
    p_establish_initial_avatar,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash,
    p_recovery_request_path,
    p_recovery_idempotency_key_sha256,
    p_recovery_request_fingerprint,
    p_authoritative_response_context
  );
end;
$function$;

revoke all on function public.insert_agent_content_candidate_post_v3(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text, text, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.insert_agent_content_candidate_post_v3(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text, text, text, text, jsonb
) to service_role;

comment on function public.insert_agent_content_candidate_post_v3(
  uuid, jsonb, text, text, text, text, boolean, text, boolean,
  text, bigint, bigint, text, text, text, text, jsonb
) is
  'Authority-, credential-, mutation-recovery-, and candidate-fenced post writer. first_identity source and establish_initial_avatar are a bidirectional invariant, including exact replay.';

notify pgrst, 'reload schema';
