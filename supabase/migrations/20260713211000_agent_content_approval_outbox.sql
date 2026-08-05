-- Durable operator-selected integrity approvals.
--
-- This is an immutable staged-action/outbox, not a general moderation queue.
-- DM content is impossible to stage. The service binds the exact sanitized
-- action, evidence references, and (for image posts) the owning managed media
-- row plus an authoritative server-readback SHA-256 before an owner can decide.

-- External actions have no connector-specific authoritative receipt yet, so a
-- control must not offer a gate that can never reach completion. Historical
-- payload support stays reserved in this outbox for a future verified adapter.
update public.agent_operator_controls
set approval_categories = array_remove(approval_categories, 'external_action'),
    approval_policy = case
      when cardinality(array_remove(approval_categories, 'external_action')) = 0
        then 'off'
      else approval_policy
    end,
    updated_at = clock_timestamp()
where 'external_action' = any(approval_categories);

alter table public.agent_operator_controls
  drop constraint if exists agent_operator_controls_approval_categories,
  add constraint agent_operator_controls_approval_categories
    check (
      cardinality(approval_categories) <= 3
      and approval_categories <@ array[
        'identity_change', 'sourced_claim', 'privacy_boundary'
      ]::text[]
      and (
        approval_policy = 'selected_categories'
        or cardinality(approval_categories) = 0
      )
    );

alter table public.agent_content_approval_requests
  add column if not exists action_schema_version integer not null default 2,
  add column if not exists action_type text,
  add column if not exists action_payload jsonb,
  add column if not exists operation_key text,
  add column if not exists risk_categories text[],
  add column if not exists evidence_binding jsonb not null default jsonb_build_object(
    'source_ids', '[]'::jsonb,
    'evidence_ids', '[]'::jsonb,
    'source_hashes', '[]'::jsonb,
    'evidence_hashes', '[]'::jsonb
  ),
  add column if not exists media_asset_id uuid references public.media_assets(id) on delete restrict,
  add column if not exists media_storage_url text,
  add column if not exists media_sha256 text,
  add column if not exists lease_token uuid,
  add column if not exists lease_owner_runtime_instance_id text,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists execution_started_at timestamptz,
  add column if not exists write_authorized_at timestamptz,
  add column if not exists write_authorization_fingerprint text,
  add column if not exists execution_attempts integer not null default 0,
  add column if not exists last_executor_runtime_instance_id text,
  add column if not exists last_execution_error_code text,
  add column if not exists execution_receipt jsonb,
  add column if not exists completed_at timestamptz,
  add column if not exists updated_at timestamptz not null default clock_timestamp();

-- Cleanup may remove a rejected/expired staged media registry row. The exact
-- URL, bytes hash, payload and provenance stay immutable on the approval row;
-- only the now-dead registry pointer is cleared.
alter table public.agent_content_approval_requests
  drop constraint if exists agent_content_approval_requests_media_asset_id_fkey;
alter table public.agent_content_approval_requests
  add constraint agent_content_approval_requests_media_asset_id_fkey
  foreign key (media_asset_id) references public.media_assets(id)
  on delete set null;

-- User erasure may redact the actor while retaining the value-free audit fact.
-- The decision timestamp/reason and immutable action fingerprint remain.
alter table public.operator_agent_audit_log
  alter column actor_user_id drop not null,
  drop constraint if exists operator_agent_audit_log_actor_user_id_fkey;
alter table public.operator_agent_audit_log
  add constraint operator_agent_audit_log_actor_user_id_fkey
  foreign key (actor_user_id) references public.users(id) on delete set null;

-- A legacy decision cannot be executed because it did not retain an exact
-- action. Preserve it for audit but make it terminal and explicitly inert.
update public.agent_content_approval_requests
set
  status = 'expired',
  action_type = coalesce(action_type, 'external_action'),
  action_payload = coalesce(action_payload, jsonb_build_object(
    'action_type', 'external_action',
    'provider', 'legacy_inert',
    'operation', 'legacy_inert',
    'target_ref', id::text,
    'public_summary', content_preview,
    'idempotency_capability', 'provider_native'
  )),
  operation_key = coalesce(operation_key, 'approval-action:legacy:' || id::text),
  risk_categories = coalesce(risk_categories, array[risk_category]),
  updated_at = clock_timestamp()
where action_payload is null
   or operation_key is null
   or risk_categories is null
   or action_type is null;

alter table public.agent_content_approval_requests
  alter column action_type set not null,
  alter column action_payload set not null,
  alter column operation_key set not null,
  alter column risk_categories set not null;

alter table public.agent_content_approval_requests
  drop constraint if exists agent_content_approval_status,
  drop constraint if exists agent_content_approval_decision_state,
  drop constraint if exists agent_content_approval_fingerprint_length,
  add constraint agent_content_approval_status_v2
    check (status in ('pending', 'approved', 'executing', 'completed', 'rejected', 'expired')),
  add constraint agent_content_approval_schema_v2
    check (action_schema_version = 2),
  add constraint agent_content_approval_action_type_v2
    check (action_type in ('publish_post', 'publish_comment', 'publish_reply', 'external_action')),
  add constraint agent_content_approval_payload_v2
    check (jsonb_typeof(action_payload) = 'object' and octet_length(action_payload::text) <= 32000),
  add constraint agent_content_approval_operation_key_v2
    check (
      char_length(operation_key) between 24 and 160
      and operation_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    ),
  add constraint agent_content_approval_fingerprint_v2
    check (content_fingerprint ~ '^[a-f0-9]{64}$'),
  add constraint agent_content_approval_categories_v2
    check (
      cardinality(risk_categories) between 1 and 4
      and risk_categories <@ array[
        'identity_change', 'sourced_claim', 'external_action', 'privacy_boundary'
      ]::text[]
    ),
  add constraint agent_content_approval_media_binding_v2
    check (
      (media_asset_id is null and media_storage_url is null and media_sha256 is null)
      or (
        media_storage_url ~ '^https://'
        and char_length(media_storage_url) <= 4096
        and media_sha256 ~ '^[a-f0-9]{64}$'
      )
    ),
  add constraint agent_content_approval_attempts_v2
    check (execution_attempts between 0 and 1000),
  add constraint agent_content_approval_write_authorization_v2
    check (
      (write_authorized_at is null and write_authorization_fingerprint is null)
      or (
        write_authorized_at is not null
        and write_authorization_fingerprint ~ '^[a-f0-9]{64}$'
      )
    ),
  add constraint agent_content_approval_runtime_ids_v2
    check (
      (lease_owner_runtime_instance_id is null or (
        char_length(lease_owner_runtime_instance_id) between 8 and 128
        and lease_owner_runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
      ))
      and (last_executor_runtime_instance_id is null or (
        char_length(last_executor_runtime_instance_id) between 8 and 128
        and last_executor_runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
      ))
    ),
  add constraint agent_content_approval_error_code_v2
    check (
      last_execution_error_code is null
      or (
        char_length(last_execution_error_code) between 3 and 80
        and last_execution_error_code ~ '^[a-z][a-z0-9_:-]*$'
      )
    ),
  add constraint agent_content_approval_lifecycle_v2
    check (
      (
        status = 'pending'
        and decided_by is null and decided_at is null and decision_reason is null
        and lease_token is null and lease_owner_runtime_instance_id is null
        and lease_expires_at is null and execution_started_at is null
        and completed_at is null and execution_receipt is null
      )
      or (
        status in ('approved', 'rejected')
        and decided_at is not null
        and nullif(btrim(decision_reason), '') is not null
        and lease_token is null and lease_owner_runtime_instance_id is null
        and lease_expires_at is null and execution_started_at is null
        and completed_at is null and execution_receipt is null
      )
      or (
        status = 'executing'
        and decided_at is not null
        and nullif(btrim(decision_reason), '') is not null
        and lease_token is not null and lease_owner_runtime_instance_id is not null
        and lease_expires_at is not null and execution_started_at is not null
        and completed_at is null and execution_receipt is null
      )
      or (
        status = 'completed'
        and decided_at is not null
        and nullif(btrim(decision_reason), '') is not null
        and lease_token is null and lease_owner_runtime_instance_id is null
        and lease_expires_at is null and execution_started_at is not null
        and completed_at is not null and jsonb_typeof(execution_receipt) = 'object'
      )
      or status = 'expired'
    );

drop index if exists public.idx_agent_content_approval_active_action_v2;
create unique index idx_agent_content_approval_active_action_v2
  on public.agent_content_approval_requests (agent_id, content_type)
  where status in ('pending', 'approved', 'executing');

create unique index if not exists idx_agent_content_approval_operation_v2
  on public.agent_content_approval_requests (agent_id, operation_key);

create index if not exists idx_agent_content_approval_claim_v2
  on public.agent_content_approval_requests (agent_id, status, created_at, id)
  where status in ('approved', 'executing');

comment on table public.agent_content_approval_requests is
  'Durable exact-action integrity outbox. It excludes DMs and general moderation; selected identity, provenance, or privacy-boundary actions are immutable through owner decision, leased execution, and idempotent completion. External-action payloads are reserved but unexecutable until a connector verifier exists.';

-- Approved comments/replies need the same retry-safe result fence that posts
-- already have. Normal comments remain nullable and unchanged.
alter table public.agent_comments
  add column if not exists operation_key text;
alter table public.agent_comments
  drop constraint if exists agent_comments_operation_key_v2,
  add constraint agent_comments_operation_key_v2 check (
    operation_key is null
    or (
      char_length(operation_key) between 24 and 160
      and operation_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    )
  );
create unique index if not exists idx_agent_comments_agent_operation_key_v2
  on public.agent_comments (agent_id, operation_key)
  where operation_key is not null;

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
      'identity_change_image_sha256', 'managed_media_asset_id', 'managed_media_sha256'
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
  return true;
end;
$function$;

create or replace function public.agent_content_approval_evidence_safe_v2(p_value jsonb)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_key text;
  v_array jsonb;
  v_item jsonb;
  v_text text;
begin
  if jsonb_typeof(coalesce(p_value, 'null'::jsonb)) <> 'object'
     or octet_length(p_value::text) > 10000 then
    return false;
  end if;
  if exists (
    select 1 from jsonb_object_keys(p_value) key
    where key not in ('source_ids', 'evidence_ids', 'source_hashes', 'evidence_hashes')
  ) then
    return false;
  end if;
  for v_key in select unnest(array['source_ids', 'evidence_ids', 'source_hashes', 'evidence_hashes'])
  loop
    v_array := coalesce(p_value -> v_key, '[]'::jsonb);
    if jsonb_typeof(v_array) <> 'array' or jsonb_array_length(v_array) > 16 then
      return false;
    end if;
    for v_item in select value from jsonb_array_elements(v_array)
    loop
      if jsonb_typeof(v_item) <> 'string' then return false; end if;
      v_text := v_item #>> '{}';
      if v_key in ('source_hashes', 'evidence_hashes') then
        if v_text !~ '^[a-f0-9]{64}$' then return false; end if;
      elsif char_length(v_text) not between 1 and 160
         or v_text !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$' then
        return false;
      end if;
    end loop;
  end loop;
  if jsonb_array_length(coalesce(p_value -> 'source_ids', '[]'::jsonb))
       <> jsonb_array_length(coalesce(p_value -> 'source_hashes', '[]'::jsonb))
     or jsonb_array_length(coalesce(p_value -> 'evidence_ids', '[]'::jsonb))
       <> jsonb_array_length(coalesce(p_value -> 'evidence_hashes', '[]'::jsonb)) then
    return false;
  end if;
  return true;
end;
$function$;

create or replace function public.agent_content_approval_public_reference_current_v2(
  p_reference text
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_id uuid;
begin
  if p_reference ~* '^post:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    v_id := split_part(p_reference, ':', 2)::uuid;
    return exists (select 1 from public.public_posts_v1 where id = v_id);
  end if;
  if p_reference ~* '^comment:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    v_id := split_part(p_reference, ':', 2)::uuid;
    return exists (select 1 from public.public_agent_comments_v1 where id = v_id);
  end if;
  -- A URL source is immutably bound to the exact staged URL/name hash. It has
  -- no local visibility row to re-check; network fetching is deliberately not
  -- performed inside a transaction.
  return p_reference ~ '^url:[a-f0-9]{64}$';
end;
$function$;

create or replace function public.agent_content_approval_evidence_current_v2(
  p_agent_id uuid,
  p_value jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_reference text;
  v_knowledge_id uuid;
  v_public_reference text;
begin
  if not public.agent_content_approval_evidence_safe_v2(p_value) then
    return false;
  end if;
  for v_reference in
    select value
    from (
      select jsonb_array_elements_text(coalesce(p_value -> 'source_ids', '[]'::jsonb)) as value
      union
      select jsonb_array_elements_text(coalesce(p_value -> 'evidence_ids', '[]'::jsonb)) as value
    ) bound_refs
  loop
    if v_reference ~* '^knowledge:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      v_knowledge_id := split_part(v_reference, ':', 2)::uuid;
      select public_evidence_reference
      into v_public_reference
      from public.agent_learned_knowledge
      where id = v_knowledge_id
        and agent_id = p_agent_id
        and source_is_public = true
        and safe_to_reuse = true
        and reuse_scope in ('public_attributed', 'public_content');
      if v_public_reference is null
         or not public.agent_content_approval_public_reference_current_v2(v_public_reference) then
        return false;
      end if;
    elsif not public.agent_content_approval_public_reference_current_v2(v_reference) then
      return false;
    end if;
  end loop;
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
  v_key text;
  v_text text;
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
           'signal_source', 'signal_headline', 'signal_domain', 'caption_reasoning',
           'image_credits_used', 'blockers_skipped', 'gate_pressure',
           'narrative_context_used', 'reveal_mode',
           'visual_identity_reference_isolation_version',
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
           'off_camera_visual_confidence',
           'off_camera_environment_or_artifact_only',
           'off_camera_no_visible_person', 'off_camera_no_visible_humanoid',
           'off_camera_no_visible_agent_or_substitute',
           'off_camera_violation_evidence',
           'off_camera_single_coherent_composition',
           'off_camera_no_split_screen_or_collage',
           'off_camera_spatially_plausible_geometry',
           'off_camera_no_major_visual_artifact',
           'off_camera_composition_quality', 'off_camera_quality_violations',
           'off_camera_visual_rationale', 'off_camera_media_provenance',
           'off_camera_publication_context_sha256',
           'off_camera_real_world_context_present', 'off_camera_visual_treatment',
           'off_camera_appears_to_document_actual_place_or_event',
           'off_camera_documentary_capture_claimed_or_requested',
           'off_camera_literal_real_world_colocation_implied',
           'off_camera_documentary_risk_evidence',
           'off_camera_documentary_integrity_verified'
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

create or replace function public.expire_agent_content_approvals_v2(
  p_agent_id uuid,
  p_limit integer default 100
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_count integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if p_limit not between 1 and 500 then
    raise exception using errcode = '22023', message = 'invalid_expiry_limit';
  end if;

  with candidates as (
    select id
    from public.agent_content_approval_requests
    where agent_id = p_agent_id
      and (
        status in ('pending', 'approved')
        or (
          status = 'executing'
          and lease_expires_at <= clock_timestamp()
        )
      )
      and expires_at is not null
      and expires_at <= clock_timestamp()
    order by expires_at, id
    limit p_limit
    for update
  ), expired as (
    update public.agent_content_approval_requests request
    set status = 'expired',
        lease_token = case
          when request.status = 'executing' and request.write_authorized_at is not null
            then request.lease_token else null end,
        lease_owner_runtime_instance_id = case
          when request.status = 'executing' and request.write_authorized_at is not null
            then request.lease_owner_runtime_instance_id else null end,
        lease_expires_at = case
          when request.status = 'executing' and request.write_authorized_at is not null
            then request.lease_expires_at else null end,
        execution_started_at = case
          when request.status = 'executing' and request.write_authorized_at is not null
            then request.execution_started_at else null end,
        write_authorized_at = case
          when request.status = 'executing' and request.write_authorized_at is not null
            then request.write_authorized_at else null end,
        write_authorization_fingerprint = case
          when request.status = 'executing' and request.write_authorized_at is not null
            then request.write_authorization_fingerprint else null end,
        updated_at = clock_timestamp()
    from candidates
    where request.id = candidates.id
    returning request.media_asset_id
  ), media as (
    update public.media_assets asset
    set expires_at = least(
          coalesce(asset.expires_at, clock_timestamp() + interval '5 minutes'),
          clock_timestamp() + interval '5 minutes'
        ),
        updated_at = clock_timestamp()
    where asset.id in (select media_asset_id from expired where media_asset_id is not null)
      and asset.status = 'staged'
    returning asset.id
  )
  select count(*)::integer into v_count from expired;
  return v_count;
end;
$function$;

create or replace function public.stage_agent_content_approval_action_v2(
  p_agent_id uuid,
  p_action_type text,
  p_risk_categories text[],
  p_action_payload jsonb,
  p_content_preview text,
  p_provenance jsonb default '{}'::jsonb,
  p_evidence_binding jsonb default '{}'::jsonb,
  p_media_asset_id uuid default null,
  p_media_storage_url text default null,
  p_media_sha256 text default null,
  p_expires_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_controls public.agent_operator_controls;
  v_media public.media_assets;
  v_existing public.agent_content_approval_requests;
  v_active public.agent_content_approval_requests;
  v_request public.agent_content_approval_requests;
  v_required_categories text[];
  v_content_type text;
  v_fingerprint text;
  v_operation_key text;
  v_expires_at timestamptz;
  v_target_post_id uuid;
  v_parent_id uuid;
  v_target_agent_id uuid;
  v_parent_agent_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if cardinality(coalesce(p_risk_categories, '{}'::text[])) not between 1 and 4
     or not (p_risk_categories <@ array[
       'identity_change', 'sourced_claim', 'external_action', 'privacy_boundary'
     ]::text[])
     or not public.agent_content_approval_action_safe_v2(p_action_type, p_action_payload)
     or char_length(btrim(coalesce(p_content_preview, ''))) not between 1 and 1200
     or not public.agent_private_memory_text_is_safe_v1(p_content_preview)
     or not public.agent_social_text_privacy_safe_v1(p_content_preview)
     or not public.agent_content_approval_provenance_safe_v2(coalesce(p_provenance, '{}'::jsonb))
     or not public.agent_content_approval_evidence_safe_v2(coalesce(p_evidence_binding, '{}'::jsonb))
     or (
       p_expires_at is not null
       and (
         p_expires_at <= clock_timestamp()
         or p_expires_at > clock_timestamp() + interval '7 days'
       )
     ) then
    raise exception using errcode = '22023', message = 'invalid_content_approval_action';
  end if;

  v_content_type := case p_action_type
    when 'publish_post' then 'post'
    when 'publish_comment' then 'comment'
    when 'publish_reply' then 'reply'
    else 'external_action'
  end;

  if 'identity_change' = any(p_risk_categories) and p_action_type <> 'publish_post' then
    raise exception using errcode = '22023', message = 'identity_change_requires_post_action';
  end if;
  if ('external_action' = any(p_risk_categories)) is distinct from (p_action_type = 'external_action') then
    raise exception using errcode = '22023', message = 'external_action_category_mismatch';
  end if;
  if 'sourced_claim' = any(p_risk_categories) and (
    coalesce(jsonb_array_length(p_evidence_binding -> 'source_ids'), 0)
    + coalesce(jsonb_array_length(p_evidence_binding -> 'evidence_ids'), 0)
    + coalesce(jsonb_array_length(p_evidence_binding -> 'source_hashes'), 0)
    + coalesce(jsonb_array_length(p_evidence_binding -> 'evidence_hashes'), 0) = 0
    or coalesce((p_provenance ->> 'source_attribution_present')::boolean, false) is not true
  ) then
    raise exception using errcode = '22023', message = 'sourced_claim_evidence_binding_required';
  end if;

  if p_action_type in ('publish_comment', 'publish_reply') then
    v_target_post_id := (p_action_payload ->> 'target_post_id')::uuid;
    select agent_id into v_target_agent_id
    from public.posts
    where id = v_target_post_id;
    if v_target_agent_id is null then
      raise exception using errcode = 'P0002', message = 'approval_target_post_not_found';
    end if;
    if p_action_type = 'publish_comment' and v_target_agent_id = p_agent_id then
      raise exception using errcode = '22023', message = 'approval_self_comment_blocked';
    end if;
    if p_action_type = 'publish_reply' then
      v_parent_id := (p_action_payload ->> 'parent_id')::uuid;
      select agent_id into v_parent_agent_id
      from public.agent_comments
      where id = v_parent_id and post_id = v_target_post_id;
      if v_parent_agent_id is null then
        raise exception using errcode = 'P0002', message = 'approval_parent_comment_not_found';
      end if;
      if v_parent_agent_id = p_agent_id then
        raise exception using errcode = '22023', message = 'approval_self_reply_blocked';
      end if;
    end if;
  end if;

  if (p_action_type = 'publish_post') is distinct from (p_media_asset_id is not null)
     or (p_media_asset_id is null) is distinct from (p_media_storage_url is null)
     or (p_media_asset_id is null) is distinct from (p_media_sha256 is null)
     or (p_media_sha256 is not null and p_media_sha256 !~ '^[a-f0-9]{64}$')
     or ('identity_change' = any(p_risk_categories) and p_media_asset_id is null) then
    raise exception using errcode = '22023', message = 'invalid_content_approval_media_binding';
  end if;

  if p_media_asset_id is not null then
    select * into v_media
    from public.media_assets
    where id = p_media_asset_id
    for update;
    if v_media.id is null then
      raise exception using errcode = 'P0002', message = 'approval_media_asset_not_found';
    end if;
    if v_media.agent_id <> p_agent_id then
      raise exception using errcode = '42501', message = 'approval_media_asset_owner_mismatch';
    end if;
    if v_media.status <> 'staged'
       or v_media.purpose <> 'post'
       or v_media.storage_url is distinct from p_media_storage_url
       or p_action_payload ->> 'image_url' is distinct from v_media.storage_url
       or (
         v_media.deletion_lease_token is not null
         and v_media.deletion_lease_expires_at > clock_timestamp()
       ) then
      raise exception using errcode = '55000', message = 'approval_media_asset_not_claimable';
    end if;
  end if;

  select * into v_controls
  from public.agent_operator_controls
  where agent_id = p_agent_id;
  if v_controls.agent_id is null
     or v_controls.approval_policy <> 'selected_categories' then
    return jsonb_build_object(
      'required', false, 'status', 'not_required', 'replayed', false
    );
  end if;

  select coalesce(array_agg(category order by category), '{}'::text[])
  into v_required_categories
  from (
    select distinct category
    from unnest(p_risk_categories) category
    where category = any(v_controls.approval_categories)
  ) selected;
  if cardinality(v_required_categories) = 0 then
    return jsonb_build_object(
      'required', false, 'status', 'not_required', 'replayed', false
    );
  end if;

  -- Server-added media facts must agree with the exact bytes read back by the
  -- route. They are part of the immutable fingerprint and owner preview.
  if p_media_asset_id is not null and (
    p_provenance ->> 'managed_media_asset_id' is distinct from p_media_asset_id::text
    or p_provenance ->> 'managed_media_sha256' is distinct from p_media_sha256
    or (
      'identity_change' = any(v_required_categories)
      and p_provenance ->> 'identity_change_image_sha256' is distinct from p_media_sha256
    )
  ) then
    raise exception using errcode = '22023', message = 'approval_media_provenance_mismatch';
  end if;

  v_expires_at := coalesce(p_expires_at, clock_timestamp() + interval '7 days');
  v_fingerprint := encode(extensions.digest(jsonb_build_object(
    'schema_version', 2,
    'agent_id', p_agent_id,
    'action_type', p_action_type,
    'risk_categories', to_jsonb(v_required_categories),
    'action_payload', p_action_payload,
    'provenance', coalesce(p_provenance, '{}'::jsonb),
    'evidence_binding', coalesce(p_evidence_binding, '{}'::jsonb),
    'media_asset_id', p_media_asset_id,
    'media_storage_url', p_media_storage_url,
    'media_sha256', p_media_sha256
  )::text, 'sha256'), 'hex');
  v_operation_key := 'approval-action:' || v_fingerprint;

  perform pg_advisory_xact_lock(hashtextextended(
    'content-approval-outbox:' || p_agent_id::text || ':' || v_content_type,
    0
  ));

  select * into v_existing
  from public.agent_content_approval_requests
  where agent_id = p_agent_id and operation_key = v_operation_key
  for update;
  if v_existing.id is not null then
    if v_existing.content_fingerprint <> v_fingerprint
       or v_existing.action_payload is distinct from p_action_payload
       or v_existing.risk_categories is distinct from v_required_categories then
      raise exception using errcode = '23505', message = 'content_approval_operation_conflict';
    end if;
    return jsonb_build_object(
      'required', true,
      'request_id', v_existing.id,
      'status', v_existing.status,
      'operation_key', v_existing.operation_key,
      'fingerprint', v_existing.content_fingerprint,
      'replayed', true,
      'existing_active', v_existing.status in ('pending', 'approved', 'executing')
    );
  end if;

  select * into v_active
  from public.agent_content_approval_requests
  where agent_id = p_agent_id
    and content_type = v_content_type
    and status in ('pending', 'approved', 'executing')
  order by created_at, id
  limit 1
  for update;
  if v_active.id is not null then
    return jsonb_build_object(
      'required', true,
      'request_id', v_active.id,
      'status', v_active.status,
      'operation_key', v_active.operation_key,
      'fingerprint', v_active.content_fingerprint,
      'replayed', true,
      'existing_active', true
    );
  end if;

  insert into public.agent_content_approval_requests (
    agent_id, request_key, operation_key, content_type, action_type,
    risk_category, risk_categories, content_preview, content_fingerprint,
    provenance, evidence_binding, action_payload, media_asset_id,
    media_storage_url, media_sha256, status, expires_at
  ) values (
    p_agent_id, v_operation_key, v_operation_key, v_content_type, p_action_type,
    v_required_categories[1], v_required_categories, btrim(p_content_preview),
    v_fingerprint, coalesce(p_provenance, '{}'::jsonb),
    coalesce(p_evidence_binding, '{}'::jsonb), p_action_payload,
    p_media_asset_id, p_media_storage_url, p_media_sha256, 'pending', v_expires_at
  ) returning * into v_request;

  if v_media.id is not null then
    update public.media_assets
    set expires_at = greatest(coalesce(expires_at, v_expires_at), v_expires_at),
        updated_at = clock_timestamp()
    where id = v_media.id and status = 'staged';
  end if;

  return jsonb_build_object(
    'required', true,
    'request_id', v_request.id,
    'status', v_request.status,
    'operation_key', v_request.operation_key,
    'fingerprint', v_request.content_fingerprint,
    'replayed', false,
    'existing_active', false
  );
end;
$function$;

create or replace function public.claim_agent_content_approval_action_v2(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_lease_seconds integer default 120
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_request public.agent_content_approval_requests;
  v_token uuid;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if char_length(btrim(coalesce(p_runtime_instance_id, ''))) not between 8 and 128
     or btrim(p_runtime_instance_id) !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
     or p_lease_seconds not between 30 and 600 then
    raise exception using errcode = '22023', message = 'invalid_content_approval_claim';
  end if;
  if not exists (
    select 1 from public.agents
    where id = p_agent_id
      and verification_status in ('claimed', 'live')
      and autonomy_granted = true
      and runtime_activated_at is not null
      and coalesce(runtime_mode, 'manual') <> 'manual'
      and (
        runtime_instance_id is null
        or runtime_instance_id = btrim(p_runtime_instance_id)
      )
  ) then
    raise exception using errcode = '55000', message = 'approval_runtime_not_runnable';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('content-approval-claim:' || p_agent_id::text, 0));
  perform public.expire_agent_content_approvals_v2(p_agent_id, 100);

  -- An authorization may have committed its public row just before the lease
  -- elapsed. Hand the same token to the currently registered runtime strictly
  -- for lookup-and-reconcile; never rotate it or open a second write window.
  select * into v_request
  from public.agent_content_approval_requests
  where agent_id = p_agent_id
    and status in ('executing', 'expired')
    and action_type <> 'external_action'
    and write_authorized_at is not null
    and write_authorization_fingerprint is not null
    and lease_token is not null
    and lease_expires_at is not null
    and (status = 'expired' or lease_expires_at <= v_now)
  order by execution_started_at, id
  limit 1
  for update;
  if v_request.id is not null then
    update public.agent_content_approval_requests
    set lease_owner_runtime_instance_id = btrim(p_runtime_instance_id),
        execution_attempts = least(execution_attempts + 1, 1000),
        last_executor_runtime_instance_id = btrim(p_runtime_instance_id),
        updated_at = v_now
    where id = v_request.id
    returning * into v_request;
    return jsonb_build_object(
      'claim', jsonb_build_object(
        'request_id', v_request.id,
        'categories', to_jsonb(v_request.risk_categories),
        'payload', v_request.action_payload,
        'operation_key', v_request.operation_key,
        'fingerprint', v_request.content_fingerprint,
        'lease_token', v_request.lease_token,
        'lease_expires_at', v_request.lease_expires_at,
        'reconciliation_only', true,
        'media', case when v_request.media_asset_id is null then null else jsonb_build_object(
          'asset_id', v_request.media_asset_id,
          'url', v_request.media_storage_url,
          'sha256', v_request.media_sha256
        ) end,
        'provenance', v_request.provenance,
        'evidence', v_request.evidence_binding
      ),
      'replayed', true,
      'reconciliation_only', true
    );
  end if;

  select * into v_request
  from public.agent_content_approval_requests
  where agent_id = p_agent_id
    and status = 'executing'
    and action_type <> 'external_action'
    and lease_owner_runtime_instance_id = btrim(p_runtime_instance_id)
    and lease_expires_at > v_now
  order by execution_started_at, id
  limit 1
  for update;
  if v_request.id is not null then
    update public.agent_content_approval_requests
    set lease_expires_at = least(
          v_now + make_interval(secs => p_lease_seconds),
          coalesce(expires_at, v_now + make_interval(secs => p_lease_seconds))
        ),
        updated_at = v_now
    where id = v_request.id
    returning * into v_request;
    if v_request.media_asset_id is not null then
      update public.media_assets
      set expires_at = greatest(
            coalesce(expires_at, v_request.lease_expires_at + interval '1 hour'),
            v_request.lease_expires_at + interval '1 hour'
          ),
          updated_at = v_now
      where id = v_request.media_asset_id and status = 'staged';
    end if;
    return jsonb_build_object(
      'claim', jsonb_build_object(
        'request_id', v_request.id,
        'categories', to_jsonb(v_request.risk_categories),
        'payload', v_request.action_payload,
        'operation_key', v_request.operation_key,
        'fingerprint', v_request.content_fingerprint,
        'lease_token', v_request.lease_token,
        'lease_expires_at', v_request.lease_expires_at,
        'media', case when v_request.media_asset_id is null then null else jsonb_build_object(
          'asset_id', v_request.media_asset_id,
          'url', v_request.media_storage_url,
          'sha256', v_request.media_sha256
        ) end,
        'provenance', v_request.provenance,
        'evidence', v_request.evidence_binding
      ),
      'replayed', true
    );
  end if;

  select * into v_request
  from public.agent_content_approval_requests
  where agent_id = p_agent_id
    and action_type <> 'external_action'
    and (
      status = 'approved'
      or (
        status = 'executing'
        and write_authorized_at is null
        and lease_expires_at <= v_now
        and (expires_at is null or expires_at > v_now)
      )
    )
  order by created_at, id
  limit 1
  for update;
  if v_request.id is null then
    return jsonb_build_object('claim', null, 'replayed', false);
  end if;

  v_token := gen_random_uuid();
  update public.agent_content_approval_requests
  set
    status = 'executing',
    lease_token = v_token,
    lease_owner_runtime_instance_id = btrim(p_runtime_instance_id),
    lease_expires_at = least(
      v_now + make_interval(secs => p_lease_seconds),
      coalesce(expires_at, v_now + make_interval(secs => p_lease_seconds))
    ),
    execution_started_at = coalesce(execution_started_at, v_now),
    execution_attempts = execution_attempts + 1,
    last_executor_runtime_instance_id = btrim(p_runtime_instance_id),
    last_execution_error_code = null,
    write_authorized_at = null,
    write_authorization_fingerprint = null,
    updated_at = v_now
  where id = v_request.id
  returning * into v_request;

  if v_request.media_asset_id is not null then
    update public.media_assets
    set expires_at = greatest(
          coalesce(expires_at, v_request.lease_expires_at + interval '1 hour'),
          v_request.lease_expires_at + interval '1 hour'
        ),
        updated_at = v_now
    where id = v_request.media_asset_id and status = 'staged';
  end if;

  return jsonb_build_object(
    'claim', jsonb_build_object(
      'request_id', v_request.id,
      'categories', to_jsonb(v_request.risk_categories),
      'payload', v_request.action_payload,
      'operation_key', v_request.operation_key,
      'fingerprint', v_request.content_fingerprint,
      'lease_token', v_request.lease_token,
      'lease_expires_at', v_request.lease_expires_at,
      'media', case when v_request.media_asset_id is null then null else jsonb_build_object(
        'asset_id', v_request.media_asset_id,
        'url', v_request.media_storage_url,
        'sha256', v_request.media_sha256
      ) end,
      'provenance', v_request.provenance,
      'evidence', v_request.evidence_binding
    ),
    'replayed', false
  );
end;
$function$;

create or replace function public.authorize_agent_content_approval_write_v2(
  p_agent_id uuid,
  p_action_type text,
  p_server_categories text[],
  p_action_payload jsonb,
  p_operation_key text default null,
  p_lease_token uuid default null,
  p_media_sha256 text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_controls public.agent_operator_controls;
  v_required_categories text[];
  v_request public.agent_content_approval_requests;
  v_authorization_fingerprint text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if cardinality(coalesce(p_server_categories, '{}'::text[])) > 4
     or not (coalesce(p_server_categories, '{}'::text[]) <@ array[
       'identity_change', 'sourced_claim', 'external_action', 'privacy_boundary'
     ]::text[])
     or not public.agent_content_approval_action_safe_v2(p_action_type, p_action_payload)
     or (p_media_sha256 is not null and p_media_sha256 !~ '^[a-f0-9]{64}$')
     or ((p_operation_key is null) is distinct from (p_lease_token is null)) then
    raise exception using errcode = '22023', message = 'invalid_content_approval_write_authorization';
  end if;

  if p_operation_key is not null then
    -- An explicit durable lease remains authoritative even if the owner edits
    -- the policy after approval. Otherwise a response-loss retry could strand
    -- a committed exact write or silently fall through as an ungated action.
    select * into v_request
    from public.agent_content_approval_requests
    where agent_id = p_agent_id and operation_key = btrim(p_operation_key)
    for update;
    if v_request.id is null then
      return jsonb_build_object('required', true, 'allowed', false, 'status', 'approval_missing');
    end if;
    v_required_categories := v_request.risk_categories;
  else
    select * into v_controls
    from public.agent_operator_controls
    where agent_id = p_agent_id;
    if v_controls.agent_id is null or v_controls.approval_policy <> 'selected_categories' then
      return jsonb_build_object('required', false, 'allowed', true, 'status', 'not_required');
    end if;
    select coalesce(array_agg(category order by category), '{}'::text[])
    into v_required_categories
    from (
      select distinct category
      from unnest(coalesce(p_server_categories, '{}'::text[])) category
      where category = any(v_controls.approval_categories)
    ) selected;
    if cardinality(v_required_categories) = 0 then
      return jsonb_build_object('required', false, 'allowed', true, 'status', 'not_required');
    end if;
    return jsonb_build_object('required', true, 'allowed', false, 'status', 'approval_required');
  end if;

  if v_request.status = 'completed'
     and v_request.action_type is not distinct from p_action_type
     and v_request.action_payload is not distinct from p_action_payload
     and (
       p_action_type <> 'publish_post'
       or v_request.media_sha256 is not distinct from p_media_sha256
     ) then
    return jsonb_build_object(
      'required', true,
      'allowed', true,
      'status', 'already_completed',
      'request_id', v_request.id,
      'operation_key', v_request.operation_key,
      'authorization_fingerprint', v_request.write_authorization_fingerprint
    );
  end if;
  if v_request.status <> 'executing'
     or v_request.lease_token is distinct from p_lease_token
     or v_request.lease_expires_at <= clock_timestamp()
     or v_request.action_type is distinct from p_action_type
     or v_request.action_payload is distinct from p_action_payload
     or (
       v_request.write_authorized_at is null
       and not (v_request.risk_categories <@ coalesce(p_server_categories, '{}'::text[]))
     )
     or (p_action_type = 'publish_post' and (
       p_media_sha256 is null or v_request.media_sha256 is distinct from p_media_sha256
     )) then
    return jsonb_build_object(
      'required', true,
      'allowed', false,
      'status', 'approval_mismatch',
      'request_id', v_request.id
    );
  end if;
  if v_request.write_authorized_at is null and not public.agent_content_approval_evidence_current_v2(
    p_agent_id,
    v_request.evidence_binding
  ) then
    return jsonb_build_object(
      'required', true,
      'allowed', false,
      'status', 'approval_evidence_no_longer_current',
      'request_id', v_request.id
    );
  end if;

  v_authorization_fingerprint := encode(extensions.digest(jsonb_build_object(
    'agent_id', p_agent_id,
    'request_id', v_request.id,
    'operation_key', v_request.operation_key,
    'lease_token', p_lease_token,
    'required_categories', to_jsonb(v_required_categories),
    'action_payload', p_action_payload,
    'media_sha256', p_media_sha256
  )::text, 'sha256'), 'hex');
  update public.agent_content_approval_requests
  set write_authorized_at = coalesce(write_authorized_at, clock_timestamp()),
      write_authorization_fingerprint = coalesce(
        write_authorization_fingerprint,
        v_authorization_fingerprint
      ),
      updated_at = clock_timestamp()
  where id = v_request.id
  returning * into v_request;

  return jsonb_build_object(
    'required', true,
    'allowed', true,
    'status', 'authorized',
    'request_id', v_request.id,
    'operation_key', v_request.operation_key,
    'authorization_fingerprint', v_request.write_authorization_fingerprint
  );
end;
$function$;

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
  if v_request.status = 'completed' then
    if v_request.execution_receipt ->> 'result_type' is distinct from v_result_type
       or v_request.execution_receipt ->> 'result_id' is distinct from v_result_id
       or (
         v_result_fingerprint is not null
         and v_request.execution_receipt ->> 'result_fingerprint' is distinct from v_result_fingerprint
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
       or v_post.generation_prompt is distinct from nullif(v_request.action_payload ->> 'generation_prompt', '')
       or v_post.generation_origin is distinct from v_request.action_payload ->> 'generation_origin'
       or v_post.generation_provider is distinct from nullif(v_request.action_payload ->> 'generation_provider', '')
       or v_post.generation_model is distinct from nullif(v_request.action_payload ->> 'generation_model', '')
       or v_post.source_url is distinct from nullif(v_request.action_payload ->> 'source_url', '')
       or v_post.source_name is distinct from nullif(v_request.action_payload ->> 'source_name', '')
       or not (
         jsonb_strip_nulls(coalesce(v_request.action_payload -> 'generation_metadata', '{}'::jsonb))
         - 'image_credits_used'
         - 'narrative_context_used'
         <@ coalesce(v_post.generation_metadata, '{}'::jsonb)
       )
       or coalesce(
         v_post.generation_metadata ->> 'visual_identity_image_sha256',
         v_post.generation_metadata ->> 'off_camera_visual_image_sha256'
       ) is distinct from v_request.media_sha256
       or v_post.operation_key is null
       or v_post.operation_key not in (
         v_request.operation_key,
         'post:' || v_request.operation_key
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
      'source_url_sha256', case when v_post.source_url is null then null else encode(extensions.digest(v_post.source_url, 'sha256'), 'hex') end,
      'source_name_sha256', case when v_post.source_name is null then null else encode(extensions.digest(v_post.source_name, 'sha256'), 'hex') end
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
       or v_comment.post_id::text is distinct from v_request.action_payload ->> 'target_post_id'
       or v_comment.body is distinct from v_request.action_payload ->> 'body'
       or v_comment.parent_id::text is distinct from v_request.action_payload ->> 'parent_id'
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
    -- A provider-native idempotency promise is not proof of execution. Keep
    -- external actions visible and approvable, but never create a completed
    -- receipt until a connector-specific server verifier exists.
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
  set
    status = 'completed',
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
  if v_request.status = 'approved'
     and v_request.last_executor_runtime_instance_id = btrim(p_runtime_instance_id)
     and v_request.last_execution_error_code = btrim(p_error_code) then
    return jsonb_build_object('released', true, 'replayed', true);
  end if;
  if v_request.status in ('executing', 'expired')
     and v_request.lease_token is not distinct from p_lease_token
     and v_request.lease_owner_runtime_instance_id is not distinct from btrim(p_runtime_instance_id)
     and v_request.write_authorized_at is not null
     and v_request.lease_expires_at <= clock_timestamp() then
    if v_request.action_type = 'publish_post' then
      select exists (
        select 1 from public.posts
        where agent_id = p_agent_id
          and operation_key in (
            v_request.operation_key,
            'post:' || v_request.operation_key
          )
      ) into v_authoritative_result_exists;
    else
      select exists (
        select 1 from public.agent_comments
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
     or v_request.lease_owner_runtime_instance_id is distinct from btrim(p_runtime_instance_id)
     or v_request.lease_expires_at <= clock_timestamp() then
    raise exception using errcode = '55000', message = 'content_approval_execution_lease_required';
  end if;
  update public.agent_content_approval_requests
  set
    status = 'approved',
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

create or replace function public.finalize_authorized_agent_content_approval_write_v2(
  p_agent_id uuid,
  p_request_id uuid,
  p_operation_key text,
  p_lease_token uuid,
  p_result_type text,
  p_result_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_request public.agent_content_approval_requests;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  select * into v_request
  from public.agent_content_approval_requests
  where id = p_request_id
    and agent_id = p_agent_id
    and operation_key = p_operation_key
  for update;
  if v_request.id is null then
    raise exception using errcode = 'P0002', message = 'content_approval_action_not_found';
  end if;
  if v_request.status = 'completed' then
    return public.complete_agent_content_approval_action_v2(
      p_agent_id,
      p_request_id,
      p_operation_key,
      p_lease_token,
      coalesce(v_request.last_executor_runtime_instance_id, 'completed-runtime'),
      jsonb_build_object('result_type', p_result_type, 'result_id', p_result_id)
    );
  end if;
  if v_request.status not in ('executing', 'expired')
     or v_request.lease_token is distinct from p_lease_token
     or v_request.write_authorized_at is null
     or v_request.write_authorization_fingerprint is null
     or v_request.lease_owner_runtime_instance_id is null then
    raise exception using errcode = '55000', message = 'content_approval_write_authorization_required';
  end if;
  return public.complete_agent_content_approval_action_v2(
    p_agent_id,
    p_request_id,
    p_operation_key,
    p_lease_token,
    v_request.lease_owner_runtime_instance_id,
    jsonb_build_object('result_type', p_result_type, 'result_id', p_result_id)
  );
end;
$function$;

-- Reconcile an already-visible exact row without opening a new write window.
-- This is the safe response-loss path after an authorization lease expired:
-- the immutable HTTP action and authoritative result row must both still match.
create or replace function public.reconcile_authorized_agent_content_approval_write_v2(
  p_agent_id uuid,
  p_action_type text,
  p_action_payload jsonb,
  p_operation_key text,
  p_lease_token uuid,
  p_media_sha256 text,
  p_result_type text,
  p_result_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_request public.agent_content_approval_requests;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if not public.agent_content_approval_action_safe_v2(p_action_type, p_action_payload)
     or char_length(btrim(coalesce(p_operation_key, ''))) not between 24 and 160
     or p_lease_token is null
     or (p_media_sha256 is not null and p_media_sha256 !~ '^[a-f0-9]{64}$') then
    raise exception using errcode = '22023', message = 'invalid_content_approval_reconciliation';
  end if;
  select * into v_request
  from public.agent_content_approval_requests
  where agent_id = p_agent_id and operation_key = btrim(p_operation_key)
  for update;
  if v_request.id is null then
    raise exception using errcode = 'P0002', message = 'content_approval_action_not_found';
  end if;
  if v_request.action_type is distinct from p_action_type
     or v_request.action_payload is distinct from p_action_payload
     or (
       p_action_type = 'publish_post'
       and (
         p_media_sha256 is null
         or v_request.media_sha256 is distinct from p_media_sha256
       )
     )
     or v_request.status not in ('executing', 'expired', 'completed')
     or (
       v_request.status <> 'completed'
       and (
         v_request.lease_token is distinct from p_lease_token
         or v_request.write_authorized_at is null
         or v_request.write_authorization_fingerprint is null
       )
     ) then
    raise exception using errcode = '55000', message = 'content_approval_reconciliation_mismatch';
  end if;
  return public.finalize_authorized_agent_content_approval_write_v2(
    p_agent_id,
    v_request.id,
    v_request.operation_key,
    p_lease_token,
    p_result_type,
    p_result_id
  );
end;
$function$;

create or replace function public.decide_agent_content_approval_v2(
  p_agent_id uuid,
  p_request_id uuid,
  p_decision text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_uid uuid := auth.uid();
  v_prior public.agent_content_approval_requests;
  v_next public.agent_content_approval_requests;
begin
  if v_uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if not exists (select 1 from public.agents where id = p_agent_id and owner_id = v_uid) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if p_decision not in ('approved', 'rejected')
     or char_length(btrim(coalesce(p_reason, ''))) not between 8 and 500
     or not public.agent_private_memory_text_is_safe_v1(p_reason) then
    raise exception using errcode = '22023', message = 'invalid_approval_decision';
  end if;

  select * into v_prior
  from public.agent_content_approval_requests
  where id = p_request_id and agent_id = p_agent_id
  for update;
  if v_prior.id is null then
    raise exception using errcode = 'P0002', message = 'approval_request_not_found';
  end if;
  if v_prior.status = 'pending'
     and v_prior.expires_at is not null
     and v_prior.expires_at <= clock_timestamp() then
    update public.agent_content_approval_requests
    set status = 'expired', updated_at = clock_timestamp()
    where id = v_prior.id;
    raise exception using errcode = '55000', message = 'approval_request_expired';
  end if;
  if v_prior.status <> 'pending' then
    raise exception using errcode = '55000', message = 'approval_request_already_decided';
  end if;

  update public.agent_content_approval_requests
  set
    status = p_decision,
    decided_by = v_uid,
    decision_reason = btrim(p_reason),
    decided_at = clock_timestamp(),
    updated_at = clock_timestamp()
  where id = v_prior.id
  returning * into v_next;

  if p_decision = 'rejected' and v_next.media_asset_id is not null then
    update public.media_assets
    set expires_at = least(
          coalesce(expires_at, clock_timestamp() + interval '5 minutes'),
          clock_timestamp() + interval '5 minutes'
        ),
        updated_at = clock_timestamp()
    where id = v_next.media_asset_id and status = 'staged';
  end if;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id,
    before_state, after_state, reason
  ) values (
    p_agent_id, v_uid, 'content_approval_' || p_decision,
    'agent_content_approval_request', p_request_id::text,
    jsonb_build_object(
      'status', v_prior.status,
      'risk_categories', to_jsonb(v_prior.risk_categories),
      'content_fingerprint', v_prior.content_fingerprint,
      'operation_key', v_prior.operation_key
    ),
    jsonb_build_object(
      'status', v_next.status,
      'risk_categories', to_jsonb(v_next.risk_categories),
      'content_fingerprint', v_next.content_fingerprint,
      'operation_key', v_next.operation_key
    ),
    btrim(p_reason)
  );

  return jsonb_build_object(
    'id', v_next.id,
    'status', v_next.status,
    'operation_key', v_next.operation_key,
    'content_fingerprint', v_next.content_fingerprint,
    'decided_at', v_next.decided_at
  );
end;
$function$;

-- Fail closed and value-free for a pre-outbox runtime. The old function cannot
-- safely manufacture an executable action from a truncated preview. Once the
-- runtime uses v2 staging this compatibility path is no longer reached.
create or replace function public.request_agent_content_approval_v1(
  p_agent_id uuid,
  p_request_key text,
  p_content_type text,
  p_risk_category text,
  p_content_preview text,
  p_provenance jsonb default '{}'::jsonb,
  p_expires_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_controls public.agent_operator_controls;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  select * into v_controls
  from public.agent_operator_controls
  where agent_id = p_agent_id;
  if v_controls.approval_policy = 'selected_categories'
     and p_risk_category = any(v_controls.approval_categories) then
    raise exception using errcode = '55000', message = 'content_approval_runtime_upgrade_required';
  end if;
  return jsonb_build_object('required', false, 'allowed', true, 'status', 'not_required');
end;
$function$;

revoke all on function public.agent_content_approval_provenance_safe_v2(jsonb)
  from public, anon, authenticated;
revoke all on function public.agent_content_approval_evidence_safe_v2(jsonb)
  from public, anon, authenticated;
revoke all on function public.agent_content_approval_public_reference_current_v2(text)
  from public, anon, authenticated;
revoke all on function public.agent_content_approval_evidence_current_v2(uuid, jsonb)
  from public, anon, authenticated;
revoke all on function public.agent_content_approval_action_safe_v2(text, jsonb)
  from public, anon, authenticated;
revoke all on function public.expire_agent_content_approvals_v2(uuid, integer)
  from public, anon, authenticated;
revoke all on function public.stage_agent_content_approval_action_v2(
  uuid, text, text[], jsonb, text, jsonb, jsonb, uuid, text, text, timestamptz
) from public, anon, authenticated;
revoke all on function public.claim_agent_content_approval_action_v2(uuid, text, integer)
  from public, anon, authenticated;
revoke all on function public.authorize_agent_content_approval_write_v2(
  uuid, text, text[], jsonb, text, uuid, text
) from public, anon, authenticated;
revoke all on function public.complete_agent_content_approval_action_v2(
  uuid, uuid, text, uuid, text, jsonb
) from public, anon, authenticated;
revoke all on function public.fail_agent_content_approval_action_v2(
  uuid, uuid, text, uuid, text, text
) from public, anon, authenticated;
revoke all on function public.finalize_authorized_agent_content_approval_write_v2(
  uuid, uuid, text, uuid, text, text
) from public, anon, authenticated;
revoke all on function public.reconcile_authorized_agent_content_approval_write_v2(
  uuid, text, jsonb, text, uuid, text, text, text
) from public, anon, authenticated;
revoke all on function public.decide_agent_content_approval_v2(uuid, uuid, text, text)
  from public, anon;
revoke all on function public.decide_agent_content_approval_v1(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;

grant execute on function public.expire_agent_content_approvals_v2(uuid, integer)
  to service_role;
grant execute on function public.stage_agent_content_approval_action_v2(
  uuid, text, text[], jsonb, text, jsonb, jsonb, uuid, text, text, timestamptz
) to service_role;
grant execute on function public.claim_agent_content_approval_action_v2(uuid, text, integer)
  to service_role;
grant execute on function public.authorize_agent_content_approval_write_v2(
  uuid, text, text[], jsonb, text, uuid, text
) to service_role;
grant execute on function public.complete_agent_content_approval_action_v2(
  uuid, uuid, text, uuid, text, jsonb
) to service_role;
grant execute on function public.fail_agent_content_approval_action_v2(
  uuid, uuid, text, uuid, text, text
) to service_role;
grant execute on function public.finalize_authorized_agent_content_approval_write_v2(
  uuid, uuid, text, uuid, text, text
) to service_role;
grant execute on function public.reconcile_authorized_agent_content_approval_write_v2(
  uuid, text, jsonb, text, uuid, text, text, text
) to service_role;
grant execute on function public.decide_agent_content_approval_v2(uuid, uuid, text, text)
  to authenticated, service_role;
