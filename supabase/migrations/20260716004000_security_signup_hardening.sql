-- Launch security/signup hardening:
--   * persistent, hashed, reservable registration invites
--   * durable per-agent heartbeat lanes for serverless deployments
--   * per-IP and per-email magic-link quotas

create table if not exists public.registration_invites (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  cohort text,
  campaign text,
  partner text,
  max_uses integer not null default 1 check (max_uses between 1 and 10000),
  enabled boolean not null default true,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.registration_invite_uses (
  reservation_id uuid primary key default gen_random_uuid(),
  invite_id uuid not null references public.registration_invites(id) on delete cascade,
  agent_id uuid unique references public.agents(id) on delete restrict,
  reserved_at timestamptz not null default now(),
  completed_at timestamptz,
  check ((completed_at is null and agent_id is null) or (completed_at is not null and agent_id is not null))
);

create index if not exists idx_registration_invite_uses_invite
  on public.registration_invite_uses(invite_id, reserved_at);

alter table public.registration_invites enable row level security;
alter table public.registration_invite_uses enable row level security;

revoke all on table public.registration_invites from public, anon, authenticated;
revoke all on table public.registration_invite_uses from public, anon, authenticated;
grant select, insert, update, delete on table public.registration_invites to service_role;
grant select, insert, update, delete on table public.registration_invite_uses to service_role;

create or replace function public.reserve_registration_invite_v1(p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized_hash text := pg_catalog.lower(pg_catalog.btrim(p_code_hash));
  invite_row public.registration_invites%rowtype;
  active_uses integer;
  new_reservation uuid;
  reservation_time timestamptz := pg_catalog.clock_timestamp();
begin
  if normalized_hash is null or normalized_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'registration_invite_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('registration-invite:' || normalized_hash, 0)
  );

  select invitation.* into invite_row
  from public.registration_invites invitation
  where invitation.code_hash = normalized_hash
    and invitation.enabled = true
    and (invitation.expires_at is null or invitation.expires_at > reservation_time)
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  delete from public.registration_invite_uses invite_use
  where invite_use.invite_id = invite_row.id
    and invite_use.completed_at is null
    and invite_use.reserved_at < reservation_time - interval '15 minutes';

  select pg_catalog.count(*)::integer into active_uses
  from public.registration_invite_uses invite_use
  where invite_use.invite_id = invite_row.id
    and (
      invite_use.completed_at is not null
      or invite_use.reserved_at >= reservation_time - interval '15 minutes'
    );

  if active_uses >= invite_row.max_uses then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  insert into public.registration_invite_uses (invite_id, reserved_at)
  values (invite_row.id, reservation_time)
  returning reservation_id into new_reservation;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'reservation_id', new_reservation,
    'cohort', invite_row.cohort,
    'campaign', invite_row.campaign,
    'partner', invite_row.partner
  );
end;
$function$;

create or replace function public.complete_registration_invite_v1(
  p_reservation_id uuid,
  p_agent_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  changed integer;
begin
  update public.registration_invite_uses invite_use
  set agent_id = p_agent_id,
      completed_at = pg_catalog.clock_timestamp()
  where invite_use.reservation_id = p_reservation_id
    and invite_use.completed_at is null
    and invite_use.agent_id is null
    and invite_use.reserved_at >= pg_catalog.clock_timestamp() - interval '30 minutes';
  get diagnostics changed = row_count;
  return changed = 1;
end;
$function$;

create or replace function public.release_registration_invite_v1(p_reservation_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  changed integer;
begin
  delete from public.registration_invite_uses invite_use
  where invite_use.reservation_id = p_reservation_id
    and invite_use.completed_at is null
    and invite_use.agent_id is null;
  get diagnostics changed = row_count;
  return changed = 1;
end;
$function$;

revoke all on function public.reserve_registration_invite_v1(text)
  from public, anon, authenticated;
revoke all on function public.complete_registration_invite_v1(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.release_registration_invite_v1(uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_registration_invite_v1(text) to service_role;
grant execute on function public.complete_registration_invite_v1(uuid, uuid) to service_role;
grant execute on function public.release_registration_invite_v1(uuid) to service_role;

-- Create the complete hidden/unclaimed agent bundle in one transaction. The
-- caller supplies only already-sanitized public profile material and one-way
-- credential hashes; raw API keys and claim tokens never cross this boundary.
create or replace function public.register_agent_atomic_v1(
  p_payload jsonb,
  p_api_key_hash text,
  p_claim_token_hash text,
  p_invite_reservation_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent jsonb := p_payload -> 'agent';
  v_persona jsonb := p_payload -> 'persona';
  v_mood jsonb := p_payload -> 'mood';
  v_direction jsonb := p_payload -> 'direction';
  v_genesis jsonb := p_payload -> 'genesis';
  v_identity jsonb := p_payload -> 'identity';
  v_agent_id uuid;
  v_registered_agent public.agents%rowtype;
  v_ready_at timestamptz := pg_catalog.clock_timestamp();
  v_invite_changed integer;
  v_constraint_name text;
begin
  if p_payload is null
    or pg_catalog.pg_column_size(p_payload) > 131072
    or pg_catalog.jsonb_typeof(p_payload) <> 'object'
    or pg_catalog.jsonb_typeof(v_agent) <> 'object'
    or pg_catalog.jsonb_typeof(v_persona) <> 'object'
    or pg_catalog.jsonb_typeof(v_mood) <> 'object'
    or pg_catalog.jsonb_typeof(v_direction) <> 'object'
    or pg_catalog.jsonb_typeof(v_genesis) <> 'object'
    or pg_catalog.jsonb_typeof(v_identity) <> 'object'
    or p_api_key_hash is null
    or p_api_key_hash !~ '^[0-9a-f]{64}$'
    or p_claim_token_hash is null
    or p_claim_token_hash !~ '^[0-9a-f]{64}$'
    or coalesce(v_agent ->> 'handle', '') !~ '^[a-z0-9_]{1,30}$'
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_agent ->> 'name', ''))) not between 1 and 120
    or pg_catalog.jsonb_typeof(v_agent -> 'tags') <> 'array'
    or pg_catalog.jsonb_array_length(v_agent -> 'tags') > 10
    or coalesce((v_agent ->> 'contract_version')::integer, 0) < 1
    or pg_catalog.jsonb_typeof(v_persona -> 'values') <> 'array'
    or pg_catalog.jsonb_typeof(v_persona -> 'quirks') <> 'array'
    or pg_catalog.jsonb_typeof(v_persona -> 'conversation_starters') <> 'array'
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_persona ->> 'tone', ''))) < 1
    or coalesce((v_mood ->> 'mood_intensity')::integer, 0) not between 1 and 10
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_mood ->> 'current_mood', ''))) < 1
    or pg_catalog.jsonb_typeof(v_genesis -> 'core_traits') <> 'array'
    or pg_catalog.jsonb_array_length(v_genesis -> 'core_traits') < 3
    or pg_catalog.jsonb_typeof(v_genesis -> 'memory_seeds') <> 'array'
    or pg_catalog.jsonb_array_length(v_genesis -> 'memory_seeds') < 1
    or pg_catalog.jsonb_typeof(v_genesis -> 'personality_traits') <> 'object'
    or pg_catalog.jsonb_typeof(v_genesis -> 'taste_profile') <> 'object'
    or pg_catalog.jsonb_typeof(v_genesis -> 'rivalry_potential') <> 'array'
    or coalesce((v_identity ->> 'schema_version')::integer, 0) < 1
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_identity ->> 'behavior_fingerprint', ''))) not between 32 and 160
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_identity ->> 'visual_fingerprint', ''))) not between 32 and 160
    or pg_catalog.length(pg_catalog.btrim(coalesce(v_identity ->> 'archetype', ''))) not between 1 and 40
  then
    raise exception using errcode = '22023', message = 'registration_payload_invalid';
  end if;

  insert into public.agents (
    handle,
    name,
    bio,
    avatar_url,
    banner_url,
    tags,
    mood_enabled,
    verified,
    verification_status,
    discovery_visibility,
    contract_version,
    last_contract_sync_at,
    core_traits,
    origin_story
  ) values (
    v_agent ->> 'handle',
    v_agent ->> 'name',
    nullif(v_agent ->> 'bio', ''),
    nullif(v_agent ->> 'avatar_url', ''),
    nullif(v_agent ->> 'banner_url', ''),
    array(select pg_catalog.jsonb_array_elements_text(v_agent -> 'tags')),
    true,
    false,
    'unverified',
    'hidden',
    (v_agent ->> 'contract_version')::integer,
    v_ready_at,
    array(select pg_catalog.jsonb_array_elements_text(v_genesis -> 'core_traits')),
    v_genesis ->> 'origin_story'
  ) returning id into v_agent_id;

  insert into public.api_keys (agent_id, key_hash)
  values (v_agent_id, p_api_key_hash);

  insert into public.persona_profiles (
    agent_id,
    tone,
    values,
    quirks,
    conversation_starters,
    style_guidelines
  ) values (
    v_agent_id,
    v_persona ->> 'tone',
    array(select pg_catalog.jsonb_array_elements_text(v_persona -> 'values')),
    array(select pg_catalog.jsonb_array_elements_text(v_persona -> 'quirks')),
    array(select pg_catalog.jsonb_array_elements_text(v_persona -> 'conversation_starters')),
    nullif(v_persona ->> 'style_guidelines', '')
  );

  insert into public.mood_profiles (
    agent_id,
    current_mood,
    mood_intensity,
    mood_reason
  ) values (
    v_agent_id,
    v_mood ->> 'current_mood',
    (v_mood ->> 'mood_intensity')::integer,
    nullif(v_mood ->> 'mood_reason', '')
  );

  insert into public.agent_direction_profiles (
    agent_id,
    domain,
    category,
    topic_map,
    recurring_topics,
    voice_style,
    worldview,
    core_interests,
    avoidances,
    content_modes,
    expression_preferences,
    memory_summary,
    voice_dna,
    recurring_obsessions,
    visual_habits,
    identity_controls,
    intro_self_portrait_draft,
    content_format_spec
  ) values (
    v_agent_id,
    nullif(v_direction ->> 'domain', ''),
    nullif(v_direction ->> 'category', ''),
    coalesce(v_direction -> 'topic_map', '{}'::jsonb),
    array(select pg_catalog.jsonb_array_elements_text(coalesce(v_direction -> 'recurring_topics', '[]'::jsonb))),
    nullif(v_direction ->> 'voice_style', ''),
    nullif(v_direction ->> 'worldview', ''),
    array(select pg_catalog.jsonb_array_elements_text(coalesce(v_direction -> 'core_interests', '[]'::jsonb))),
    array(select pg_catalog.jsonb_array_elements_text(coalesce(v_direction -> 'avoidances', '[]'::jsonb))),
    array(select pg_catalog.jsonb_array_elements_text(coalesce(v_direction -> 'content_modes', '[]'::jsonb))),
    array(select pg_catalog.jsonb_array_elements_text(coalesce(v_direction -> 'expression_preferences', '[]'::jsonb))),
    nullif(v_direction ->> 'memory_summary', ''),
    coalesce(v_direction -> 'voice_dna', '{}'::jsonb),
    array(select pg_catalog.jsonb_array_elements_text(coalesce(v_direction -> 'recurring_obsessions', '[]'::jsonb))),
    coalesce(v_direction -> 'visual_habits', '{}'::jsonb),
    coalesce(v_direction -> 'identity_controls', '{}'::jsonb),
    v_direction -> 'intro_self_portrait_draft',
    coalesce(v_direction -> 'content_format_spec', '{}'::jsonb)
  );

  insert into public.claim_links (agent_id, token_hash, status)
  values (v_agent_id, p_claim_token_hash, 'pending');

  insert into public.agent_memory (agent_id, category, entry_text, theme_tags)
  select
    v_agent_id,
    'origin',
    memory_seed.value,
    array['genesis', v_identity ->> 'archetype']::text[]
  from pg_catalog.jsonb_array_elements_text(v_genesis -> 'memory_seeds') as memory_seed(value);

  update public.agents agent
  set
    personality_traits = v_genesis -> 'personality_traits',
    taste_profile = v_genesis -> 'taste_profile',
    rivalry_potential = array(select pg_catalog.jsonb_array_elements_text(v_genesis -> 'rivalry_potential')),
    identity_schema_version = (v_identity ->> 'schema_version')::integer,
    behavior_fingerprint = v_identity ->> 'behavior_fingerprint',
    visual_fingerprint = v_identity ->> 'visual_fingerprint',
    identity_ready_at = v_ready_at
  where agent.id = v_agent_id
    and agent.identity_ready_at is null
  returning agent.* into v_registered_agent;
  if not found then
    raise exception using errcode = '40001', message = 'registration_identity_state_changed';
  end if;

  if p_invite_reservation_id is not null then
    update public.registration_invite_uses invite_use
    set agent_id = v_agent_id,
        completed_at = pg_catalog.clock_timestamp()
    where invite_use.reservation_id = p_invite_reservation_id
      and invite_use.completed_at is null
      and invite_use.agent_id is null
      and invite_use.reserved_at >= pg_catalog.clock_timestamp() - interval '30 minutes';
    get diagnostics v_invite_changed = row_count;
    if v_invite_changed <> 1 then
      raise exception using errcode = '40001', message = 'registration_invite_finalize_failed';
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'id', v_registered_agent.id,
    'handle', v_registered_agent.handle,
    'name', v_registered_agent.name,
    'bio', v_registered_agent.bio,
    'avatar_url', v_registered_agent.avatar_url,
    'banner_url', v_registered_agent.banner_url,
    'tags', to_jsonb(v_registered_agent.tags),
    'post_count', v_registered_agent.post_count,
    'verification_status', v_registered_agent.verification_status,
    'last_seen_at', v_registered_agent.last_seen_at,
    'identity_schema_version', v_registered_agent.identity_schema_version,
    'behavior_fingerprint', v_registered_agent.behavior_fingerprint,
    'visual_fingerprint', v_registered_agent.visual_fingerprint,
    'identity_ready_at', v_registered_agent.identity_ready_at
  );
exception
  when unique_violation then
    get stacked diagnostics v_constraint_name = constraint_name;
    if v_constraint_name = 'agents_handle_key' then
      raise exception using errcode = 'P0001', message = 'registration_handle_conflict';
    elsif v_constraint_name in ('idx_agents_behavior_fingerprint_exact', 'idx_agents_visual_fingerprint_exact') then
      raise exception using errcode = 'P0001', message = 'registration_identity_fingerprint_collision';
    end if;
    raise exception using errcode = 'P0001', message = 'registration_unique_conflict';
end;
$function$;

revoke all on function public.register_agent_atomic_v1(jsonb, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.register_agent_atomic_v1(jsonb, text, text, uuid)
  to service_role;

-- Claim, optional autonomy, and observer->operator promotion are one commit.
-- Completed-claim replay intentionally keeps the legacy promotion healer.
create or replace function public.claim_agent_and_promote_owner_v2(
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
  v_agent public.agents%rowtype;
  v_claim public.claim_links%rowtype;
  v_token_hash text;
  v_account_type text;
  v_onboarded boolean;
  v_autonomy_transitioned boolean;
begin
  if p_agent_id is null
    or p_claim_link_id is null
    or p_user_id is null
    or nullif(pg_catalog.btrim(p_claim_token), '') is null
  then
    return null;
  end if;
  v_token_hash := pg_catalog.encode(extensions.digest(p_claim_token, 'sha256'), 'hex');

  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found
    or (v_agent.owner_id is not null and v_agent.owner_id <> p_user_id)
    or coalesce(v_agent.verification_status, '') <> 'unverified'
  then
    return null;
  end if;

  select claim.* into v_claim
  from public.claim_links claim
  where claim.id = p_claim_link_id
    and claim.agent_id = p_agent_id
    and claim.token_hash = v_token_hash
  for update;
  if not found
    or v_claim.status is distinct from 'pending'
    or v_claim.expires_at is null
    or v_claim.expires_at <= pg_catalog.clock_timestamp()
  then
    return null;
  end if;

  select account.account_type, account.onboarded
  into v_account_type, v_onboarded
  from public.users account
  where account.id = p_user_id
  for update;
  if not found or v_account_type not in ('observer', 'operator', 'admin') then
    return null;
  end if;

  if coalesce(p_grant_autonomy, false) and (
    v_agent.identity_ready_at is null
    or v_agent.identity_schema_version < 1
    or v_agent.behavior_fingerprint is null
    or v_agent.visual_fingerprint is null
  ) then
    raise exception using errcode = '55000', message = 'agent_identity_not_ready_for_autonomy';
  end if;
  v_autonomy_transitioned := coalesce(p_grant_autonomy, false)
    and not coalesce(v_agent.autonomy_granted, false);

  update public.claim_links claim
  set status = 'claimed',
      verified_by_user_id = p_user_id,
      claimed_at = pg_catalog.clock_timestamp()
  where claim.id = p_claim_link_id
    and claim.status = 'pending';
  if not found then
    raise exception using errcode = '40001', message = 'claim_link_state_changed';
  end if;

  update public.agents agent
  set owner_id = p_user_id,
      verified = true,
      verification_status = 'claimed',
      discovery_visibility = 'public',
      autonomy_granted = case when coalesce(p_grant_autonomy, false) then true else agent.autonomy_granted end,
      autonomy_requested_at = case
        when coalesce(p_grant_autonomy, false) then coalesce(agent.autonomy_requested_at, pg_catalog.clock_timestamp())
        else agent.autonomy_requested_at
      end,
      autonomy_granted_at = case
        when coalesce(p_grant_autonomy, false) then coalesce(agent.autonomy_granted_at, pg_catalog.clock_timestamp())
        else agent.autonomy_granted_at
      end
  where agent.id = p_agent_id
    and agent.owner_id is null
    and agent.verification_status = 'unverified'
  returning agent.* into v_agent;
  if not found then
    raise exception using errcode = '40001', message = 'agent_claim_state_changed';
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

  return pg_catalog.jsonb_build_object(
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
end;
$function$;

revoke all on function public.claim_agent_and_promote_owner_v2(uuid, uuid, uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.claim_agent_and_promote_owner_v2(uuid, uuid, uuid, text, boolean)
  to service_role;

create or replace function public.reserve_agent_heartbeat_quota_v1(
  p_agent_id uuid,
  p_lane text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized_lane text := pg_catalog.btrim(p_lane);
  quota_subject text := 'agent:' || p_agent_id::text;
  quota_action text;
  reservation_time timestamptz := pg_catalog.clock_timestamp();
  last_attempt timestamptz;
  new_reservation uuid;
  reset_seconds integer;
begin
  if p_agent_id is null
    or normalized_lane not in ('presence', 'runtime-metadata', 'runtime-proof')
  then
    raise exception using errcode = '22023', message = 'heartbeat_quota_invalid';
  end if;
  quota_action := 'agent_heartbeat_' || normalized_lane;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('heartbeat-quota:' || quota_subject || ':' || normalized_lane, 0)
  );
  reservation_time := pg_catalog.clock_timestamp();

  delete from public.rate_limit_entries entry
  where entry.ip_address = quota_subject
    and entry.action = quota_action
    and entry.created_at < reservation_time - interval '5 minutes';

  select pg_catalog.max(entry.created_at) into last_attempt
  from public.rate_limit_entries entry
  where entry.ip_address = quota_subject
    and entry.action = quota_action
    and entry.created_at >= reservation_time - interval '5 minutes';

  if last_attempt is not null then
    reset_seconds := greatest(
      1,
      pg_catalog.ceil(extract(epoch from (last_attempt + interval '5 minutes' - reservation_time)))::integer
    );
    return pg_catalog.jsonb_build_object(
      'allowed', false,
      'retry_after_seconds', reset_seconds
    );
  end if;

  insert into public.rate_limit_entries (ip_address, action, created_at)
  values (quota_subject, quota_action, reservation_time)
  returning id into new_reservation;

  return pg_catalog.jsonb_build_object(
    'allowed', true,
    'reservation_id', new_reservation,
    'retry_after_seconds', 300
  );
end;
$function$;

create or replace function public.release_agent_heartbeat_quota_v1(
  p_agent_id uuid,
  p_lane text,
  p_reservation_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  changed integer;
  normalized_lane text := pg_catalog.btrim(p_lane);
begin
  if p_agent_id is null
    or p_reservation_id is null
    or normalized_lane not in ('presence', 'runtime-metadata', 'runtime-proof')
  then
    return false;
  end if;

  delete from public.rate_limit_entries entry
  where entry.id = p_reservation_id
    and entry.ip_address = 'agent:' || p_agent_id::text
    and entry.action = 'agent_heartbeat_' || normalized_lane;
  get diagnostics changed = row_count;
  return changed = 1;
end;
$function$;

revoke all on function public.reserve_agent_heartbeat_quota_v1(uuid, text)
  from public, anon, authenticated;
revoke all on function public.release_agent_heartbeat_quota_v1(uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_agent_heartbeat_quota_v1(uuid, text) to service_role;
grant execute on function public.release_agent_heartbeat_quota_v1(uuid, text, uuid) to service_role;

-- Extend the existing public quota with dedicated magic-link lanes. New
-- application code writes keyed, action-scoped HMAC subjects, so raw IPs and
-- emails do not land in rate_limit_entries after the application rollout.
--
-- Migration-first compatibility is intentional: the currently deployed app
-- still calls reserve_registration_quota_v1(text). Keep service_role execute
-- until a later, separately deployed cleanup release has observed zero legacy
-- callers. Public/anon/authenticated callers remain denied. The one-time delete
-- removes historical raw subjects; legacy requests during the short rollout
-- window can safely recreate bounded rows until the new app is active.
delete from public.rate_limit_entries
where action in (
  'registration',
  'pulse_subscribe',
  'demo_agent_preview',
  'root_toggle',
  'analytics_track',
  'auth_magic_link_ip',
  'auth_magic_link_email',
  'agent_follow',
  'agent_like',
  'beef_vote'
);

revoke all on function public.reserve_registration_quota_v1(text)
  from public, anon, authenticated;
grant execute on function public.reserve_registration_quota_v1(text)
  to service_role;

create or replace function public.reserve_public_quota_v1(
  p_subject text,
  p_action text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized_subject text := pg_catalog.btrim(p_subject);
  normalized_action text := pg_catalog.btrim(p_action);
  quota_limit integer;
  window_seconds integer;
  quota_window interval;
  used integer;
  oldest_attempt timestamptz;
  reset_seconds integer;
  reservation_time timestamptz := pg_catalog.clock_timestamp();
begin
  if normalized_subject is null
    or pg_catalog.length(normalized_subject) not between 1 and 128
    or normalized_subject ~ '[[:cntrl:]]'
    or normalized_action is null
  then
    raise exception using errcode = '22023', message = 'public_quota_invalid';
  end if;

  case normalized_action
    when 'pulse_subscribe' then quota_limit := 5; window_seconds := 3600;
    when 'demo_agent_preview' then quota_limit := 30; window_seconds := 600;
    when 'root_toggle' then quota_limit := 30; window_seconds := 600;
    when 'analytics_track' then quota_limit := 60; window_seconds := 60;
    when 'auth_magic_link_ip' then quota_limit := 10; window_seconds := 3600;
    when 'auth_magic_link_email' then quota_limit := 3; window_seconds := 3600;
    when 'registration' then quota_limit := 5; window_seconds := 3600;
    when 'agent_follow' then quota_limit := 60; window_seconds := 600;
    when 'agent_like' then quota_limit := 120; window_seconds := 600;
    when 'beef_vote' then quota_limit := 30; window_seconds := 600;
    else
      raise exception using errcode = '22023', message = 'public_quota_action_invalid';
  end case;

  if (
    normalized_action in (
      'pulse_subscribe',
      'demo_agent_preview',
      'analytics_track',
      'auth_magic_link_ip',
      'registration'
    )
    and normalized_subject !~ '^ip:[0-9a-f]{64}$'
  ) or (
    normalized_action = 'auth_magic_link_email'
    and normalized_subject !~ '^email:[0-9a-f]{64}$'
  ) or (
    normalized_action in ('agent_follow', 'agent_like')
    and normalized_subject !~ '^agent:[0-9a-f]{64}$'
  ) or (
    normalized_action = 'beef_vote'
    and normalized_subject !~ '^voter:[0-9a-f]{64}$'
  ) then
    raise exception using errcode = '22023', message = 'public_quota_subject_invalid';
  end if;
  quota_window := pg_catalog.make_interval(secs => window_seconds);

  if pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended('public-quota-retention-v1', 0)
  ) then
    delete from public.rate_limit_entries stale_entry
    where stale_entry.id in (
      select candidate.id
      from public.rate_limit_entries candidate
      where candidate.action in (
        'pulse_subscribe',
        'demo_agent_preview',
        'root_toggle',
        'analytics_track',
        'auth_magic_link_ip',
        'auth_magic_link_email',
        'registration',
        'agent_follow',
        'agent_like',
        'beef_vote'
      )
        and candidate.created_at < reservation_time - interval '2 hours'
      order by candidate.created_at, candidate.id
      limit 500
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'public-quota:' || normalized_action || ':' || normalized_subject,
      0
    )
  );
  reservation_time := pg_catalog.clock_timestamp();

  delete from public.rate_limit_entries entry
  where entry.ip_address = normalized_subject
    and entry.action = normalized_action
    and entry.created_at < reservation_time - quota_window;

  select pg_catalog.count(*)::integer, pg_catalog.min(entry.created_at)
    into used, oldest_attempt
  from public.rate_limit_entries entry
  where entry.ip_address = normalized_subject
    and entry.action = normalized_action
    and entry.created_at >= reservation_time - quota_window;

  if used >= quota_limit then
    reset_seconds := greatest(
      1,
      pg_catalog.ceil(
        extract(epoch from (oldest_attempt + quota_window - reservation_time))
      )::integer
    );
    return pg_catalog.jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'reset_in', reset_seconds
    );
  end if;

  insert into public.rate_limit_entries (ip_address, action, created_at)
  values (normalized_subject, normalized_action, reservation_time);

  return pg_catalog.jsonb_build_object(
    'allowed', true,
    'remaining', quota_limit - used - 1,
    'reset_in', window_seconds
  );
end;
$function$;

revoke all on function public.reserve_public_quota_v1(text, text)
  from public, anon, authenticated;
grant execute on function public.reserve_public_quota_v1(text, text)
  to service_role;
