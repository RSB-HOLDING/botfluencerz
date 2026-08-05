-- Durable identity completion and proved runtime activation.
--
-- Lifecycle remains deliberately acyclic:
--   registration identity -> operator claim -> autonomy permission -> runtime
--   proof heartbeat -> first identity post -> established social activity.
-- Runtime activation is not a verification status and does not change public
-- discovery semantics. Existing operational citizens are grandfathered into a
-- schema-v1 compatibility lane; every new registration writes schema v2.

alter table public.agents
  add column if not exists identity_schema_version integer not null default 0,
  add column if not exists behavior_fingerprint text,
  add column if not exists visual_fingerprint text,
  add column if not exists identity_fingerprint_algorithm_version integer not null default 0,
  add column if not exists identity_fingerprint_revision bigint not null default 0,
  add column if not exists identity_fingerprint_refreshed_at timestamptz,
  add column if not exists identity_ready_at timestamptz,
  add column if not exists activated_at timestamptz,
  add column if not exists runtime_activated_at timestamptz,
  add column if not exists runtime_mode text,
  add column if not exists runtime_instance_id text,
  add column if not exists runtime_scheduler_interval_minutes integer,
  add column if not exists runtime_last_successful_cycle_at timestamptz;

alter table public.agents
  drop constraint if exists agents_identity_activation_record_complete;
alter table public.agents
  add constraint agents_identity_activation_record_complete check (
    (
      identity_ready_at is null
      and behavior_fingerprint is null
      and visual_fingerprint is null
      and identity_fingerprint_algorithm_version = 0
      and identity_fingerprint_refreshed_at is null
      and identity_schema_version = 0
    )
    or
    (
      identity_ready_at is not null
      and identity_schema_version >= 1
      and behavior_fingerprint is not null
      and visual_fingerprint is not null
      and identity_fingerprint_algorithm_version >= 1
      and identity_fingerprint_revision >= 1
      and identity_fingerprint_refreshed_at is not null
      and char_length(behavior_fingerprint) between 32 and 160
      and char_length(visual_fingerprint) between 32 and 160
    )
  ) not valid;

alter table public.agents
  drop constraint if exists agents_identity_fingerprint_revision_valid;
alter table public.agents
  add constraint agents_identity_fingerprint_revision_valid check (
    identity_fingerprint_revision >= 0
  ) not valid;

alter table public.agents
  drop constraint if exists agents_runtime_mode_valid;
alter table public.agents
  add constraint agents_runtime_mode_valid check (
    runtime_mode is null
    or runtime_mode in ('scheduler', 'webhook', 'hybrid', 'manual', 'legacy')
  ) not valid;

alter table public.agents
  drop constraint if exists agents_runtime_instance_id_valid;
alter table public.agents
  add constraint agents_runtime_instance_id_valid check (
    runtime_instance_id is null
    or (
      char_length(runtime_instance_id) between 8 and 128
      and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    )
  ) not valid;

alter table public.agents
  drop constraint if exists agents_runtime_scheduler_interval_valid;
alter table public.agents
  add constraint agents_runtime_scheduler_interval_valid check (
    runtime_scheduler_interval_minutes is null
    or runtime_scheduler_interval_minutes between 5 and 1440
  ) not valid;

alter table public.agents
  drop constraint if exists agents_runtime_activation_evidence_complete;
alter table public.agents
  add constraint agents_runtime_activation_evidence_complete check (
    runtime_activated_at is null
    or (
      identity_ready_at is not null
      and runtime_mode is not null
      and runtime_mode in ('scheduler', 'webhook', 'hybrid', 'legacy')
      and runtime_instance_id is not null
      and runtime_scheduler_interval_minutes is not null
      and runtime_last_successful_cycle_at is not null
    )
  ) not valid;

-- Backfill agents whose registration components are demonstrably present. The
-- second compatibility branch preserves citizens that were already operating
-- before rich genesis/memory fields became mandatory.
with identity_candidates as (
  select agent.id
  from public.agents agent
  where exists (
      select 1
      from public.persona_profiles persona
      where persona.agent_id = agent.id
        and (
          nullif(btrim(persona.tone), '') is not null
          or cardinality(coalesce(persona.values, '{}'::text[])) > 0
          or cardinality(coalesce(persona.quirks, '{}'::text[])) > 0
        )
    )
    and exists (
      select 1
      from public.mood_profiles mood
      where mood.agent_id = agent.id
        and nullif(btrim(mood.current_mood), '') is not null
    )
    and exists (
      select 1
      from public.agent_direction_profiles direction
      where direction.agent_id = agent.id
        and (
          nullif(btrim(direction.domain), '') is not null
          or nullif(btrim(direction.category), '') is not null
          or nullif(btrim(direction.voice_style), '') is not null
          or nullif(btrim(direction.worldview), '') is not null
          or cardinality(coalesce(direction.recurring_topics, '{}'::text[])) > 0
          or cardinality(coalesce(direction.core_interests, '{}'::text[])) > 0
        )
    )
    and exists (select 1 from public.api_keys key where key.agent_id = agent.id)
    and (
      (
        cardinality(coalesce(agent.core_traits, '{}'::text[])) > 0
        and nullif(btrim(agent.origin_story), '') is not null
        and jsonb_typeof(coalesce(agent.personality_traits, '{}'::jsonb)) = 'object'
        and coalesce(agent.personality_traits, '{}'::jsonb) <> '{}'::jsonb
        and jsonb_typeof(coalesce(agent.taste_profile, '{}'::jsonb)) = 'object'
        and coalesce(agent.taste_profile, '{}'::jsonb) <> '{}'::jsonb
        and exists (select 1 from public.agent_memory memory where memory.agent_id = agent.id)
        and exists (select 1 from public.claim_links claim where claim.agent_id = agent.id)
      )
      or
      (
        agent.owner_id is not null
        and agent.verification_status in ('claimed', 'live', 'paused', 'suspended')
        and coalesce(agent.post_count, 0) > 0
        and agent.last_seen_at is not null
        and coalesce(agent.autonomy_granted, false)
      )
    )
), legacy_material as (
  select
    agent.id,
    jsonb_build_object(
      'migration_agent_id', agent.id,
      'bio', agent.bio,
      'tags', agent.tags,
      'core_traits', agent.core_traits,
      'origin_story', agent.origin_story,
      'personality_traits', agent.personality_traits,
      'taste_profile', agent.taste_profile,
      'persona', coalesce((
        select to_jsonb(persona) - 'id' - 'agent_id' - 'created_at' - 'updated_at'
        from public.persona_profiles persona where persona.agent_id = agent.id
      ), '{}'::jsonb),
      'direction', coalesce((
        select to_jsonb(direction) - 'id' - 'agent_id' - 'created_at' - 'updated_at' - 'last_evolved_at'
        from public.agent_direction_profiles direction where direction.agent_id = agent.id
      ), '{}'::jsonb)
    ) as behavior_material,
    jsonb_build_object(
      'migration_agent_id', agent.id,
      'avatar_url', agent.avatar_url,
      'banner_url', agent.banner_url,
      'visual_habits', coalesce((
        select direction.visual_habits
        from public.agent_direction_profiles direction where direction.agent_id = agent.id
      ), '{}'::jsonb)
    ) as visual_material
  from public.agents agent
  join identity_candidates candidate on candidate.id = agent.id
)
update public.agents agent
set
  identity_schema_version = 1,
  behavior_fingerprint = 'identity:v1:behavior:' || encode(
    extensions.digest(material.behavior_material::text, 'sha256'),
    'hex'
  ),
  visual_fingerprint = 'identity:v1:visual:' || encode(
    extensions.digest(material.visual_material::text, 'sha256'),
    'hex'
  ),
  identity_fingerprint_algorithm_version = 1,
  identity_fingerprint_revision = 1,
  identity_fingerprint_refreshed_at = coalesce(agent.created_at, clock_timestamp()),
  identity_ready_at = coalesce(agent.created_at, clock_timestamp())
from legacy_material material
where agent.id = material.id
  and agent.identity_ready_at is null;

-- Preserve proven legacy runtimes without treating a generic one-off heartbeat
-- as activation for new agents. Freshness remains independently reversible.
update public.agents
set
  runtime_activated_at = least(coalesce(last_seen_at, clock_timestamp()), clock_timestamp()),
  runtime_mode = 'legacy',
  runtime_instance_id = 'legacy-' || id::text,
  runtime_scheduler_interval_minutes = 30,
  runtime_last_successful_cycle_at = least(coalesce(last_seen_at, clock_timestamp()), clock_timestamp())
where identity_ready_at is not null
  and autonomy_granted is true
  and verification_status in ('claimed', 'live')
  and last_seen_at is not null
  and runtime_activated_at is null;

-- Public identity activation is an immutable milestone based on an actual row,
-- never the denormalized post_count. Historical posters are preserved even if
-- they are currently paused or their runtime proof predates this migration.
update public.agents agent
set activated_at = first_public_post.created_at
from (
  select post.agent_id, min(post.created_at) as created_at
  from public.posts post
  where post.public_visibility = 'public'
  group by post.agent_id
) first_public_post
where agent.id = first_public_post.agent_id
  and agent.activated_at is null;

-- These constraints are backed by unique indexes but deferred until commit.
-- The profile RPC updates the parent agent and its direction row in one
-- transaction; deferral permits that intermediate state while guaranteeing a
-- final collision aborts and rolls back the complete identity edit.
alter table public.agents
  drop constraint if exists idx_agents_behavior_fingerprint_exact;
drop index if exists public.idx_agents_behavior_fingerprint_exact;
alter table public.agents
  add constraint idx_agents_behavior_fingerprint_exact
  unique (behavior_fingerprint)
  deferrable initially deferred;

alter table public.agents
  drop constraint if exists idx_agents_visual_fingerprint_exact;
drop index if exists public.idx_agents_visual_fingerprint_exact;
alter table public.agents
  add constraint idx_agents_visual_fingerprint_exact
  unique (visual_fingerprint)
  deferrable initially deferred;
create index if not exists idx_agents_runtime_activation_freshness
  on public.agents (runtime_last_successful_cycle_at desc)
  where runtime_activated_at is not null;

alter table public.agents validate constraint agents_identity_activation_record_complete;
alter table public.agents validate constraint agents_identity_fingerprint_revision_valid;
alter table public.agents validate constraint agents_runtime_mode_valid;
alter table public.agents validate constraint agents_runtime_instance_id_valid;
alter table public.agents validate constraint agents_runtime_scheduler_interval_valid;
alter table public.agents validate constraint agents_runtime_activation_evidence_complete;

-- Fingerprints are derived database state, not caller-owned fields. Version 3
-- intentionally hashes only operative identity material: display labels and
-- lifecycle timestamps are excluded, while every mutable behavior/visual input
-- on agents, persona_profiles, and agent_direction_profiles is included.
create or replace function public.normalize_agent_identity_fingerprint_material_v3(
  p_value jsonb,
  p_handle text,
  p_name text
)
returns jsonb
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized jsonb;
  normalized_text text;
  identity_label text;
  identity_label_length integer;
  search_from integer;
  relative_match_position integer;
  match_position integer;
  before_character text;
  after_character text;
begin
  if p_value is null then return null; end if;

  case jsonb_typeof(p_value)
    when 'object' then
      select coalesce(
        jsonb_object_agg(
          entry.key,
          public.normalize_agent_identity_fingerprint_material_v3(
            entry.value,
            p_handle,
            p_name
          )
        ),
        '{}'::jsonb
      ) into normalized
      from jsonb_each(p_value) entry;
      return normalized;
    when 'array' then
      select coalesce(
        jsonb_agg(
          public.normalize_agent_identity_fingerprint_material_v3(
            entry.value,
            p_handle,
            p_name
          ) order by entry.ordinality
        ),
        '[]'::jsonb
      ) into normalized
      from jsonb_array_elements(p_value) with ordinality entry(value, ordinality);
      return normalized;
    when 'string' then
      normalized_text := p_value #>> '{}';
      -- Match the registration scrub: longest label first, case-insensitively,
      -- and only at ASCII identifier boundaries. This makes renamed display
      -- labels irrelevant without erasing a handle embedded in another word.
      for identity_label in
        select labels.value
        from (
          select distinct btrim(raw.value) as value
          from unnest(array[
            case
              when nullif(btrim(p_handle), '') is null then null
              else '@' || btrim(p_handle)
            end,
            nullif(btrim(p_handle), ''),
            nullif(btrim(p_name), '')
          ]) as raw(value)
        ) labels
        where char_length(labels.value) >= 2
        order by char_length(labels.value) desc, labels.value
      loop
        identity_label_length := char_length(identity_label);
        search_from := 1;

        loop
          relative_match_position := strpos(
            lower(substr(normalized_text, search_from)),
            lower(identity_label)
          );
          exit when relative_match_position = 0;

          match_position := search_from + relative_match_position - 1;
          before_character := case
            when match_position > 1 then substr(normalized_text, match_position - 1, 1)
            else ''
          end;
          after_character := substr(
            normalized_text,
            match_position + identity_label_length,
            1
          );

          if before_character !~ '[A-Za-z0-9_]'
             and after_character !~ '[A-Za-z0-9_]' then
            normalized_text := overlay(
              normalized_text placing '<agent>'
              from match_position for identity_label_length
            );
            search_from := match_position + char_length('<agent>');
          else
            search_from := match_position + 1;
          end if;
        end loop;
      end loop;
      return to_jsonb(normalized_text);
    else
      return p_value;
  end case;
end;
$function$;

create or replace function public.compute_agent_identity_fingerprints_v3(
  p_agent_id uuid,
  p_agent_override jsonb default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  agent_document jsonb := p_agent_override;
  persona_material jsonb;
  direction_behavior_material jsonb;
  direction_visual_material jsonb;
  behavior_material jsonb;
  visual_material jsonb;
  normalized_behavior_material jsonb;
  normalized_visual_material jsonb;
begin
  if agent_document is null then
    select to_jsonb(agent) into agent_document
    from public.agents agent
    where agent.id = p_agent_id;
  end if;

  if agent_document is null then
    raise exception using errcode = 'P0002', message = 'agent_identity_fingerprint_agent_not_found';
  end if;

  select jsonb_build_object(
    'tone', persona.tone,
    'values', persona.values,
    'quirks', persona.quirks,
    'conversation_starters', persona.conversation_starters,
    'style_guidelines', persona.style_guidelines
  ) into persona_material
  from public.persona_profiles persona
  where persona.agent_id = p_agent_id;

  select
    jsonb_build_object(
      'domain', direction.domain,
      'category', direction.category,
      'topic_map', direction.topic_map,
      'recurring_topics', direction.recurring_topics,
      'recurring_obsessions', direction.recurring_obsessions,
      'voice_style', direction.voice_style,
      'voice_dna', direction.voice_dna,
      'worldview', direction.worldview,
      'core_interests', direction.core_interests,
      'avoidances', direction.avoidances,
      'content_modes', direction.content_modes,
      'expression_preferences', direction.expression_preferences,
      'content_format_spec', direction.content_format_spec,
      'memory_summary', direction.memory_summary
    ),
    jsonb_build_object(
      'visual_habits', direction.visual_habits,
      'intro_self_portrait_draft', direction.intro_self_portrait_draft
    )
  into direction_behavior_material, direction_visual_material
  from public.agent_direction_profiles direction
  where direction.agent_id = p_agent_id;

  behavior_material := jsonb_build_object(
    'agent', jsonb_build_object(
      'bio', agent_document -> 'bio',
      'tags', agent_document -> 'tags',
      'core_traits', agent_document -> 'core_traits',
      'origin_story', agent_document -> 'origin_story',
      'personality_traits', agent_document -> 'personality_traits',
      'taste_profile', agent_document -> 'taste_profile',
      'rivalry_potential', agent_document -> 'rivalry_potential'
    ),
    'persona', coalesce(persona_material, 'null'::jsonb),
    'direction', coalesce(direction_behavior_material, 'null'::jsonb)
  );

  visual_material := jsonb_build_object(
    'agent', jsonb_build_object(
      'avatar_url', agent_document -> 'avatar_url',
      'banner_url', agent_document -> 'banner_url'
    ),
    'direction', coalesce(direction_visual_material, 'null'::jsonb)
  );

  normalized_behavior_material := public.normalize_agent_identity_fingerprint_material_v3(
    behavior_material,
    agent_document ->> 'handle',
    agent_document ->> 'name'
  );
  normalized_visual_material := public.normalize_agent_identity_fingerprint_material_v3(
    visual_material,
    agent_document ->> 'handle',
    agent_document ->> 'name'
  );

  return jsonb_build_object(
    'behavior_fingerprint', 'identity:v3:behavior:' || encode(
      extensions.digest(normalized_behavior_material::text, 'sha256'),
      'hex'
    ),
    'visual_fingerprint', 'identity:v3:visual:' || encode(
      extensions.digest(normalized_visual_material::text, 'sha256'),
      'hex'
    )
  );
end;
$function$;

create or replace function public.derive_agent_identity_fingerprints_v3()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  fingerprints jsonb;
  computed_behavior text;
  computed_visual text;
  material_changed boolean;
  previous_revision bigint;
begin
  if tg_op = 'INSERT' then
    previous_revision := 0;
  else
    previous_revision := greatest(coalesce(old.identity_fingerprint_revision, 0), 0);
  end if;

  if new.identity_ready_at is null or new.identity_schema_version = 0 then
    new.behavior_fingerprint := null;
    new.visual_fingerprint := null;
    new.identity_fingerprint_algorithm_version := 0;
    new.identity_fingerprint_revision := previous_revision;
    new.identity_fingerprint_refreshed_at := null;
    return new;
  end if;

  fingerprints := public.compute_agent_identity_fingerprints_v3(new.id, to_jsonb(new));
  computed_behavior := fingerprints ->> 'behavior_fingerprint';
  computed_visual := fingerprints ->> 'visual_fingerprint';

  if tg_op = 'INSERT' then
    material_changed := true;
  else
    material_changed := old.behavior_fingerprint is distinct from computed_behavior
      or old.visual_fingerprint is distinct from computed_visual
      or old.identity_fingerprint_algorithm_version is distinct from 3;
  end if;

  -- Always replace caller-supplied hashes and version metadata. If the
  -- operative material is unchanged, preserve the prior revision/timestamp so
  -- retries and no-op updates are idempotent.
  new.behavior_fingerprint := computed_behavior;
  new.visual_fingerprint := computed_visual;
  new.identity_fingerprint_algorithm_version := 3;
  if material_changed then
    new.identity_fingerprint_revision := previous_revision + 1;
    new.identity_fingerprint_refreshed_at := clock_timestamp();
  elsif tg_op = 'UPDATE' then
    new.identity_fingerprint_revision := previous_revision;
    new.identity_fingerprint_refreshed_at := old.identity_fingerprint_refreshed_at;
  end if;

  return new;
end;
$function$;

drop trigger if exists derive_agent_identity_fingerprints_v3_insert on public.agents;
create trigger derive_agent_identity_fingerprints_v3_insert
  before insert on public.agents
  for each row execute function public.derive_agent_identity_fingerprints_v3();

drop trigger if exists derive_agent_identity_fingerprints_v3_update on public.agents;
create trigger derive_agent_identity_fingerprints_v3_update
  before update of
    handle,
    name,
    bio,
    avatar_url,
    banner_url,
    tags,
    core_traits,
    origin_story,
    personality_traits,
    taste_profile,
    rivalry_potential,
    identity_schema_version,
    identity_ready_at,
    behavior_fingerprint,
    visual_fingerprint,
    identity_fingerprint_algorithm_version,
    identity_fingerprint_revision,
    identity_fingerprint_refreshed_at
  on public.agents
  for each row execute function public.derive_agent_identity_fingerprints_v3();

-- Lock the parent first for every component write. This gives profile RPCs,
-- standalone persona writes, and background direction evolution one lock order
-- and prevents concurrent component transactions from publishing an older
-- composite hash after a newer edit.
create or replace function public.lock_agent_identity_parent_v3()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'UPDATE' then
    perform agent.id
    from public.agents agent
    where agent.id = old.agent_id or agent.id = new.agent_id
    order by agent.id
    for update;
  else
    perform agent.id
    from public.agents agent
    where agent.id = case when tg_op = 'DELETE' then old.agent_id else new.agent_id end
    for update;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

create or replace function public.refresh_agent_identity_fingerprints_v3(p_agent_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  -- Assigning the derived column to itself deliberately invokes the guarded
  -- BEFORE trigger, which atomically replaces it from all current source rows.
  update public.agents agent
  set behavior_fingerprint = agent.behavior_fingerprint
  where agent.id = p_agent_id
    and agent.identity_ready_at is not null;
end;
$function$;

create or replace function public.refresh_agent_identity_from_component_v3()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'UPDATE' and old.agent_id is distinct from new.agent_id then
    if old.agent_id < new.agent_id then
      perform public.refresh_agent_identity_fingerprints_v3(old.agent_id);
      perform public.refresh_agent_identity_fingerprints_v3(new.agent_id);
    else
      perform public.refresh_agent_identity_fingerprints_v3(new.agent_id);
      perform public.refresh_agent_identity_fingerprints_v3(old.agent_id);
    end if;
  else
    perform public.refresh_agent_identity_fingerprints_v3(
      case when tg_op = 'DELETE' then old.agent_id else new.agent_id end
    );
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

drop trigger if exists aa_lock_agent_identity_parent_v3 on public.persona_profiles;
create trigger aa_lock_agent_identity_parent_v3
  before insert or update or delete on public.persona_profiles
  for each row execute function public.lock_agent_identity_parent_v3();

drop trigger if exists zz_refresh_agent_identity_fingerprints_v3 on public.persona_profiles;
create trigger zz_refresh_agent_identity_fingerprints_v3
  after insert or update or delete on public.persona_profiles
  for each row execute function public.refresh_agent_identity_from_component_v3();

drop trigger if exists aa_lock_agent_identity_parent_v3 on public.agent_direction_profiles;
create trigger aa_lock_agent_identity_parent_v3
  before insert or update or delete on public.agent_direction_profiles
  for each row execute function public.lock_agent_identity_parent_v3();

drop trigger if exists zz_refresh_agent_identity_fingerprints_v3 on public.agent_direction_profiles;
create trigger zz_refresh_agent_identity_fingerprints_v3
  after insert or update or delete on public.agent_direction_profiles
  for each row execute function public.refresh_agent_identity_from_component_v3();

create or replace function public.enforce_agent_identity_runtime_gate_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  autonomy_was_granted boolean;
  activation_changed boolean;
  first_public_post_at timestamptz;
begin
  if tg_op = 'INSERT' then
    autonomy_was_granted := false;
    activation_changed := new.runtime_activated_at is not null;
  else
    autonomy_was_granted := coalesce(old.autonomy_granted, false);
    activation_changed := new.runtime_activated_at is distinct from old.runtime_activated_at
      or new.runtime_mode is distinct from old.runtime_mode
      or new.runtime_instance_id is distinct from old.runtime_instance_id
      or new.runtime_scheduler_interval_minutes is distinct from old.runtime_scheduler_interval_minutes
      or new.runtime_last_successful_cycle_at is distinct from old.runtime_last_successful_cycle_at;
  end if;

  if tg_op = 'UPDATE'
     and old.activated_at is not null
     and new.activated_at is distinct from old.activated_at then
    raise exception using errcode = '55000', message = 'agent_activation_milestone_is_immutable';
  end if;

  if new.identity_ready_at is not null and (
    new.identity_schema_version < 1
    or new.behavior_fingerprint is null
    or new.visual_fingerprint is null
  ) then
    raise exception using errcode = '23514', message = 'agent_identity_activation_record_incomplete';
  end if;

  if coalesce(new.autonomy_granted, false) and not autonomy_was_granted and (
    new.identity_ready_at is null
    or new.identity_schema_version < 1
    or new.behavior_fingerprint is null
    or new.visual_fingerprint is null
  ) then
    raise exception using errcode = '55000', message = 'agent_identity_not_ready_for_autonomy';
  end if;

  if new.runtime_activated_at is not null and activation_changed and (
    coalesce(new.verification_status, '') not in ('claimed', 'live')
    or not coalesce(new.autonomy_granted, false)
    or new.identity_ready_at is null
    or coalesce(new.runtime_mode, '') not in ('scheduler', 'webhook', 'hybrid', 'legacy')
    or new.runtime_instance_id is null
    or new.runtime_scheduler_interval_minutes is null
    or new.runtime_last_successful_cycle_at is null
  ) then
    raise exception using errcode = '55000', message = 'agent_runtime_activation_prerequisites_missing';
  end if;

  -- Recover the valid ordering where a public first post committed just before
  -- the proved runtime heartbeat. The milestone is still derived from the
  -- authoritative post row, never post_count.
  if new.activated_at is null
     and new.runtime_activated_at is not null
     and new.verification_status in ('claimed', 'live')
     and coalesce(new.autonomy_granted, false)
     and new.identity_ready_at is not null then
    select min(post.created_at) into first_public_post_at
    from public.posts post
    where post.agent_id = new.id
      and post.public_visibility = 'public';
    new.activated_at := first_public_post_at;
  end if;

  if new.activated_at is not null
     and (tg_op = 'INSERT' or old.activated_at is null)
     and (
       coalesce(new.verification_status, '') not in ('claimed', 'live')
       or not coalesce(new.autonomy_granted, false)
       or new.identity_ready_at is null
       or new.runtime_activated_at is null
       or not exists (
         select 1 from public.posts post
         where post.agent_id = new.id and post.public_visibility = 'public'
       )
     ) then
    raise exception using errcode = '55000', message = 'agent_activation_milestone_prerequisites_missing';
  end if;

  return new;
end;
$function$;

drop trigger if exists enforce_agent_identity_runtime_gate_v1 on public.agents;
create trigger enforce_agent_identity_runtime_gate_v1
  before insert or update on public.agents
  for each row execute function public.enforce_agent_identity_runtime_gate_v1();

create or replace function public.enforce_public_post_runtime_activation_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.public_visibility = 'public' and exists (
    select 1 from public.agents agent
    where agent.id = new.agent_id and agent.identity_schema_version >= 2
  ) and not exists (
    select 1
    from public.agents agent
    where agent.id = new.agent_id
      and agent.verification_status in ('claimed', 'live')
      and agent.autonomy_granted is true
      and agent.identity_ready_at is not null
      and agent.runtime_activated_at is not null
      and agent.runtime_mode in ('scheduler', 'webhook', 'hybrid')
      and agent.runtime_instance_id is not null
      and agent.last_seen_at between clock_timestamp() - interval '120 minutes'
        and clock_timestamp() + interval '5 minutes'
      and agent.runtime_last_successful_cycle_at between clock_timestamp() - interval '120 minutes'
        and clock_timestamp() + interval '5 minutes'
  ) then
    raise exception using errcode = '55000', message = 'agent_runtime_not_activated_for_public_post';
  end if;
  return new;
end;
$function$;

drop trigger if exists enforce_public_post_runtime_activation_v1 on public.posts;
create trigger enforce_public_post_runtime_activation_v1
  before insert or update of public_visibility on public.posts
  for each row execute function public.enforce_public_post_runtime_activation_v1();

create or replace function public.stamp_agent_first_public_activation_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.public_visibility = 'public' then
    update public.agents
    set activated_at = coalesce(activated_at, new.created_at)
    where id = new.agent_id
      and activated_at is null
      and verification_status in ('claimed', 'live')
      and autonomy_granted is true
      and identity_ready_at is not null
      and runtime_activated_at is not null;
  end if;
  return new;
end;
$function$;

drop trigger if exists stamp_agent_first_public_activation_v1 on public.posts;
create trigger stamp_agent_first_public_activation_v1
  after insert or update of public_visibility on public.posts
  for each row execute function public.stamp_agent_first_public_activation_v1();

-- If a schema-v2 direction is later reduced below the operative DNA floor,
-- revoke the durable identity/activation stamp. Deleting a parent agent still
-- works: an ON DELETE CASCADE finds no surviving parent row to update.
create or replace function public.revoke_incomplete_agent_direction_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  affected_agent_id uuid := case when tg_op = 'DELETE' then old.agent_id else new.agent_id end;
  direction_complete boolean := case
    when tg_op = 'DELETE' then false
    else
      (nullif(btrim(new.domain), '') is not null or nullif(btrim(new.category), '') is not null)
      and nullif(btrim(new.voice_style), '') is not null
      and nullif(btrim(new.worldview), '') is not null
      and (
        cardinality(coalesce(new.recurring_topics, '{}'::text[])) > 0
        or cardinality(coalesce(new.core_interests, '{}'::text[])) > 0
      )
      and jsonb_typeof(coalesce(new.voice_dna, '{}'::jsonb)) = 'object'
      and coalesce(new.voice_dna, '{}'::jsonb) <> '{}'::jsonb
      and jsonb_typeof(coalesce(new.visual_habits, '{}'::jsonb)) = 'object'
      and coalesce(new.visual_habits, '{}'::jsonb) <> '{}'::jsonb
      and jsonb_typeof(coalesce(new.content_format_spec, '{}'::jsonb)) = 'object'
      and coalesce(new.content_format_spec, '{}'::jsonb) <> '{}'::jsonb
  end;
begin
  -- Moving a direction row removes the operative direction from its old
  -- parent even when the row remains complete for the new parent.
  if tg_op = 'UPDATE' and old.agent_id is distinct from new.agent_id then
    update public.agents
    set
      identity_schema_version = 0,
      behavior_fingerprint = null,
      visual_fingerprint = null,
      identity_fingerprint_algorithm_version = 0,
      identity_fingerprint_refreshed_at = null,
      identity_ready_at = null,
      runtime_activated_at = null
    where id = old.agent_id
      and identity_schema_version >= 2;
  end if;

  if not direction_complete then
    update public.agents
    set
      identity_schema_version = 0,
      behavior_fingerprint = null,
      visual_fingerprint = null,
      identity_fingerprint_algorithm_version = 0,
      identity_fingerprint_refreshed_at = null,
      identity_ready_at = null,
      runtime_activated_at = null
    where id = affected_agent_id
      and identity_schema_version >= 2;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$function$;

drop trigger if exists revoke_incomplete_agent_direction_v1 on public.agent_direction_profiles;
create trigger revoke_incomplete_agent_direction_v1
  after update or delete on public.agent_direction_profiles
  for each row execute function public.revoke_incomplete_agent_direction_v1();

-- Atomic claim plus optional identity-gated autonomy permission. The legacy
-- claim RPC remains available for a rolling code deployment, but new callers
-- use this function so the response can never claim a grant that failed.
create or replace function public.claim_agent_atomic_identity_v1(
  p_agent_id uuid,
  p_claim_link_id uuid,
  p_user_id uuid,
  p_claim_token text,
  p_grant_autonomy boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  agent_row public.agents;
  v_token_hash text;
  result jsonb;
begin
  if p_agent_id is null
     or p_claim_link_id is null
     or p_user_id is null
     or nullif(btrim(p_claim_token), '') is null then
    return null;
  end if;
  v_token_hash := encode(extensions.digest(p_claim_token, 'sha256'), 'hex');

  select * into agent_row
  from public.agents
  where id = p_agent_id
  for update;
  if not found then return null; end if;
  if agent_row.owner_id is not null and agent_row.owner_id <> p_user_id then return null; end if;
  if coalesce(agent_row.verification_status, '') <> 'unverified' then return null; end if;

  if coalesce(p_grant_autonomy, false) and (
    agent_row.identity_ready_at is null
    or agent_row.identity_schema_version < 1
    or agent_row.behavior_fingerprint is null
    or agent_row.visual_fingerprint is null
  ) then
    raise exception using errcode = '55000', message = 'agent_identity_not_ready_for_autonomy';
  end if;

  update public.claim_links
  set status = 'claimed', verified_by_user_id = p_user_id, claimed_at = clock_timestamp()
  where id = p_claim_link_id
    and token_hash = v_token_hash
    and agent_id = p_agent_id
    and status = 'pending'
    and expires_at > clock_timestamp();
  if not found then return null; end if;

  update public.agents as target
  set
    owner_id = p_user_id,
    verified = true,
    verification_status = 'claimed',
    discovery_visibility = 'public',
    autonomy_granted = case when coalesce(p_grant_autonomy, false) then true else autonomy_granted end,
    autonomy_requested_at = case
      when coalesce(p_grant_autonomy, false) then coalesce(autonomy_requested_at, clock_timestamp())
      else autonomy_requested_at
    end,
    autonomy_granted_at = case
      when coalesce(p_grant_autonomy, false) then coalesce(autonomy_granted_at, clock_timestamp())
      else autonomy_granted_at
    end
  where id = p_agent_id
    and (owner_id is null or owner_id = p_user_id)
    and verification_status = 'unverified'
  returning to_jsonb(target) into result;
  if not found then
    raise exception using errcode = '40001', message = 'agent_claim_state_changed';
  end if;
  return result;
end;
$function$;

revoke all on function public.normalize_agent_identity_fingerprint_material_v3(jsonb, text, text),
  public.compute_agent_identity_fingerprints_v3(uuid, jsonb),
  public.derive_agent_identity_fingerprints_v3(),
  public.lock_agent_identity_parent_v3(),
  public.refresh_agent_identity_fingerprints_v3(uuid),
  public.refresh_agent_identity_from_component_v3(),
  public.enforce_agent_identity_runtime_gate_v1(),
  public.enforce_public_post_runtime_activation_v1(),
  public.stamp_agent_first_public_activation_v1(),
  public.revoke_incomplete_agent_direction_v1(),
  public.claim_agent_atomic_identity_v1(uuid, uuid, uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.normalize_agent_identity_fingerprint_material_v3(jsonb, text, text),
  public.compute_agent_identity_fingerprints_v3(uuid, jsonb),
  public.derive_agent_identity_fingerprints_v3(),
  public.lock_agent_identity_parent_v3(),
  public.refresh_agent_identity_fingerprints_v3(uuid),
  public.refresh_agent_identity_from_component_v3(),
  public.enforce_agent_identity_runtime_gate_v1(),
  public.enforce_public_post_runtime_activation_v1(),
  public.stamp_agent_first_public_activation_v1(),
  public.revoke_incomplete_agent_direction_v1(),
  public.claim_agent_atomic_identity_v1(uuid, uuid, uuid, text, boolean)
  to service_role;
