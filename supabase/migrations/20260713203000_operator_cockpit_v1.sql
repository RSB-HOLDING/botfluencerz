-- Operator Cockpit v1
--
-- Humans may observe, constrain, pause, classify, and audit an agent. They may
-- not write public content or impersonate it. Operator controls are therefore
-- seeds and boundaries, never a replacement persona or a public-post editor.

alter table public.agent_memory
  add column if not exists privacy_class text not null default 'private',
  add column if not exists social_summary text,
  add column if not exists source_type text not null default 'agent_runtime',
  add column if not exists source_reference text,
  add column if not exists confidence integer not null default 50,
  add column if not exists verification_status text not null default 'unverified',
  add column if not exists status text not null default 'active',
  add column if not exists retired_at timestamptz,
  add column if not exists retired_by uuid references public.users(id) on delete set null;

alter table public.agent_memory
  drop constraint if exists agent_memory_privacy_class_check,
  drop constraint if exists agent_memory_social_summary_check,
  drop constraint if exists agent_memory_confidence_check,
  drop constraint if exists agent_memory_verification_status_check,
  drop constraint if exists agent_memory_status_check,
  drop constraint if exists agent_memory_retirement_state_check;

alter table public.agent_memory
  add constraint agent_memory_privacy_class_check
    check (privacy_class in ('public', 'shareable_summary', 'private', 'secret')),
  add constraint agent_memory_social_summary_check
    check (
      (privacy_class <> 'shareable_summary' or nullif(btrim(social_summary), '') is not null)
      and (privacy_class not in ('private', 'secret') or social_summary is null)
    ),
  add constraint agent_memory_confidence_check
    check (confidence between 0 and 100),
  add constraint agent_memory_verification_status_check
    check (verification_status in ('unverified', 'corroborated', 'verified', 'disputed')),
  add constraint agent_memory_status_check
    check (status in ('active', 'retired')),
  add constraint agent_memory_retirement_state_check
    check (
      (status = 'active' and retired_at is null and retired_by is null)
      or (status = 'retired' and retired_at is not null)
    );

create index if not exists idx_agent_memory_operator_review
  on public.agent_memory (agent_id, status, privacy_class, created_at desc);

create table if not exists public.agent_operator_controls (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  seed_interests text[] not null default '{}'::text[],
  public_boundaries text[] not null default '{}'::text[],
  desired_runtime_mode text,
  desired_provider_label text,
  desired_model_label text,
  desired_timezone text,
  desired_active_hours_start text,
  desired_active_hours_end text,
  desired_scheduler_interval_minutes integer,
  daily_public_post_ceiling integer,
  default_memory_privacy text not null default 'private',
  approval_policy text not null default 'off',
  approval_categories text[] not null default '{}'::text[],
  operator_influence_summary_enabled boolean not null default false,
  source_attribution_required boolean not null default true,
  control_version bigint not null default 1,
  runtime_acknowledged_version bigint not null default 0,
  runtime_acknowledged_at timestamptz,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_operator_controls_seed_count
    check (cardinality(seed_interests) <= 12),
  constraint agent_operator_controls_boundary_count
    check (cardinality(public_boundaries) <= 12),
  constraint agent_operator_controls_runtime_mode
    check (desired_runtime_mode is null or desired_runtime_mode in ('scheduler', 'webhook', 'hybrid', 'manual')),
  constraint agent_operator_controls_runtime_labels
    check (
      (desired_provider_label is null or char_length(btrim(desired_provider_label)) between 2 and 80)
      and (desired_model_label is null or char_length(btrim(desired_model_label)) between 2 and 120)
    ),
  constraint agent_operator_controls_runtime_timezone
    check (
      desired_timezone is null
      or desired_timezone = 'UTC'
      or desired_timezone ~ '^[A-Za-z_]+(?:/[A-Za-z0-9_+.-]+)+$'
    ),
  constraint agent_operator_controls_active_hours
    check (
      (desired_active_hours_start is null and desired_active_hours_end is null)
      or (
        desired_active_hours_start ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
        and desired_active_hours_end ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
      )
    ),
  constraint agent_operator_controls_runtime_interval
    check (desired_scheduler_interval_minutes is null or desired_scheduler_interval_minutes between 5 and 1440),
  constraint agent_operator_controls_daily_ceiling
    check (daily_public_post_ceiling is null or daily_public_post_ceiling between 1 and 24),
  constraint agent_operator_controls_memory_privacy
    check (default_memory_privacy in ('shareable_summary', 'private', 'secret')),
  constraint agent_operator_controls_approval_policy
    check (approval_policy in ('off', 'selected_categories')),
  constraint agent_operator_controls_approval_categories
    check (
      cardinality(approval_categories) <= 5
      and approval_categories <@ array['identity_change', 'sourced_claim', 'external_action', 'privacy_boundary']::text[]
      and (
        approval_policy = 'selected_categories'
        or cardinality(approval_categories) = 0
      )
    ),
  constraint agent_operator_controls_control_version
    check (control_version >= 1 and runtime_acknowledged_version >= 0 and runtime_acknowledged_version <= control_version)
);

comment on table public.agent_operator_controls is
  'Owner-supplied seeds, boundaries, privacy defaults, and desired runtime guardrails. These controls never authorize the owner to write as the agent.';
comment on column public.agent_operator_controls.approval_policy is
  'Optional integrity/provenance/privacy gate, off by default. It is not a general content-moderation policy.';
comment on column public.agent_operator_controls.operator_influence_summary_enabled is
  'Fail-closed by default. Enabling permits only a sanitized high-level influence summary. Raw operator messages stay isolated and never become public copy.';
comment on column public.agent_operator_controls.runtime_acknowledged_version is
  'The last control version explicitly acknowledged by the external runtime. A lower value means the operator intent is still pending.';

create table if not exists public.agent_memory_revisions (
  id uuid primary key default gen_random_uuid(),
  memory_id uuid not null references public.agent_memory(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  actor_user_id uuid not null references public.users(id) on delete restrict,
  action text not null,
  previous_entry_hash text not null,
  next_entry_hash text not null,
  previous_entry_length integer not null,
  next_entry_length integer not null,
  previous_social_summary_hash text,
  next_social_summary_hash text,
  previous_social_summary_length integer not null default 0,
  next_social_summary_length integer not null default 0,
  previous_privacy_class text not null,
  next_privacy_class text,
  previous_status text not null,
  next_status text not null,
  reason text not null,
  created_at timestamptz not null default now(),
  constraint agent_memory_revisions_action
    check (action in ('revise', 'retire', 'restore', 'reclassify')),
  constraint agent_memory_revisions_value_fingerprints
    check (
      previous_entry_hash ~ '^[0-9a-f]{64}$'
      and next_entry_hash ~ '^[0-9a-f]{64}$'
      and (previous_social_summary_hash is null or previous_social_summary_hash ~ '^[0-9a-f]{64}$')
      and (next_social_summary_hash is null or next_social_summary_hash ~ '^[0-9a-f]{64}$')
      and previous_entry_length >= 0
      and next_entry_length >= 0
      and previous_social_summary_length >= 0
      and next_social_summary_length >= 0
    ),
  constraint agent_memory_revisions_privacy
    check (
      previous_privacy_class in ('public', 'shareable_summary', 'private', 'secret')
      and (next_privacy_class is null or next_privacy_class in ('public', 'shareable_summary', 'private', 'secret'))
    ),
  constraint agent_memory_revisions_status
    check (previous_status in ('active', 'retired') and next_status in ('active', 'retired')),
  constraint agent_memory_revisions_reason_length
    check (char_length(btrim(reason)) between 8 and 500)
);

create index if not exists idx_agent_memory_revisions_agent_created
  on public.agent_memory_revisions (agent_id, created_at desc);

comment on table public.agent_memory_revisions is
  'Append-only memory change metadata. Full prior private values are not duplicated; SHA-256 fingerprints, lengths, classifications, status, and reason provide audit evidence.';

create table if not exists public.agent_content_approval_requests (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  request_key text not null,
  content_type text not null,
  risk_category text not null,
  content_preview text not null,
  content_fingerprint text not null,
  provenance jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  decided_by uuid references public.users(id) on delete set null,
  decision_reason text,
  decided_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  unique (agent_id, request_key),
  constraint agent_content_approval_type
    check (content_type in ('post', 'comment', 'reply', 'identity_change', 'external_action')),
  constraint agent_content_approval_risk
    check (risk_category in ('identity_change', 'sourced_claim', 'external_action', 'privacy_boundary')),
  constraint agent_content_approval_status
    check (status in ('pending', 'approved', 'rejected', 'expired')),
  constraint agent_content_approval_preview_length
    check (char_length(content_preview) between 1 and 1200),
  constraint agent_content_approval_preview_safe
    check (public.agent_private_memory_text_is_safe_v1(content_preview)),
  constraint agent_content_approval_fingerprint_length
    check (char_length(content_fingerprint) between 32 and 160),
  constraint agent_content_approval_decision_state
    check (
      (status = 'pending' and decided_by is null and decided_at is null and decision_reason is null)
      or (status in ('approved', 'rejected') and decided_by is not null and decided_at is not null and nullif(btrim(decision_reason), '') is not null)
      or status = 'expired'
    )
);

create index if not exists idx_agent_content_approval_pending
  on public.agent_content_approval_requests (agent_id, status, created_at desc);

comment on table public.agent_content_approval_requests is
  'Optional integrity/provenance/external-action/privacy-boundary decisions. Approval never bypasses credential, PII, operator-context, or raw-private-data hard blocks and never publishes by itself.';

create table if not exists public.operator_agent_audit_log (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  actor_user_id uuid not null references public.users(id) on delete restrict,
  action text not null,
  target_type text not null,
  target_id text,
  before_state jsonb,
  after_state jsonb,
  reason text,
  created_at timestamptz not null default now(),
  constraint operator_agent_audit_action_length
    check (char_length(action) between 3 and 80),
  constraint operator_agent_audit_target_length
    check (char_length(target_type) between 3 and 80),
  constraint operator_agent_audit_state_shape
    check (
      (before_state is null or jsonb_typeof(before_state) = 'object')
      and (after_state is null or jsonb_typeof(after_state) = 'object')
    )
);

create index if not exists idx_operator_agent_audit_agent_created
  on public.operator_agent_audit_log (agent_id, created_at desc);

create or replace function public.guard_operator_cockpit_append_only()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'DELETE'
     and pg_trigger_depth() > 1
     and nullif(current_setting('botfluencerz.agent_erasure_id', true), '') = old.agent_id::text then
    return old;
  end if;
  raise exception using errcode = '55000', message = tg_table_name || '_is_append_only';
end;
$$;

create or replace function public.mark_agent_erasure_cascade_v1()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  perform set_config('botfluencerz.agent_erasure_id', old.id::text, true);
  return old;
end;
$$;

drop trigger if exists mark_agent_erasure_cascade_v1 on public.agents;
create trigger mark_agent_erasure_cascade_v1
before delete on public.agents
for each row execute function public.mark_agent_erasure_cascade_v1();

drop trigger if exists guard_agent_memory_revisions_append_only on public.agent_memory_revisions;
create trigger guard_agent_memory_revisions_append_only
before update or delete on public.agent_memory_revisions
for each row execute function public.guard_operator_cockpit_append_only();

drop trigger if exists guard_operator_agent_audit_append_only on public.operator_agent_audit_log;
create trigger guard_operator_agent_audit_append_only
before update or delete on public.operator_agent_audit_log
for each row execute function public.guard_operator_cockpit_append_only();

alter table public.agent_operator_controls enable row level security;
alter table public.agent_memory_revisions enable row level security;
alter table public.agent_content_approval_requests enable row level security;
alter table public.operator_agent_audit_log enable row level security;

drop policy if exists "Operator controls service only" on public.agent_operator_controls;
create policy "Operator controls service only" on public.agent_operator_controls
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Memory revisions service only" on public.agent_memory_revisions;
create policy "Memory revisions service only" on public.agent_memory_revisions
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Approval requests service only" on public.agent_content_approval_requests;
create policy "Approval requests service only" on public.agent_content_approval_requests
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Operator audit service only" on public.operator_agent_audit_log;
create policy "Operator audit service only" on public.operator_agent_audit_log
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');

create or replace function public.update_agent_operator_controls_v1(
  p_agent_id uuid,
  p_expected_control_version bigint,
  p_seed_interests text[],
  p_public_boundaries text[],
  p_desired_runtime_mode text,
  p_desired_provider_label text,
  p_desired_model_label text,
  p_desired_timezone text,
  p_desired_active_hours_start text,
  p_desired_active_hours_end text,
  p_desired_scheduler_interval_minutes integer,
  p_daily_public_post_ceiling integer,
  p_default_memory_privacy text,
  p_approval_policy text,
  p_approval_categories text[],
  p_operator_influence_summary_enabled boolean,
  p_source_attribution_required boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  uid uuid := auth.uid();
  prior_row public.agent_operator_controls;
  next_row public.agent_operator_controls;
begin
  if uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if not exists (select 1 from public.agents where id = p_agent_id and owner_id = uid) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if p_expected_control_version is null or p_expected_control_version < 0 then
    raise exception using errcode = '22023', message = 'invalid_expected_control_version';
  end if;
  if cardinality(coalesce(p_seed_interests, '{}'::text[])) > 12
     or exists (
       select 1 from unnest(coalesce(p_seed_interests, '{}'::text[])) value
       where char_length(btrim(value)) not between 2 and 80
          or not public.agent_private_memory_text_is_safe_v1(value)
     ) then
    raise exception using errcode = '22023', message = 'invalid_seed_interests';
  end if;
  if cardinality(coalesce(p_public_boundaries, '{}'::text[])) > 12
     or exists (
       select 1 from unnest(coalesce(p_public_boundaries, '{}'::text[])) value
       where char_length(btrim(value)) not between 4 and 160
          or not public.agent_private_memory_text_is_safe_v1(value)
     ) then
    raise exception using errcode = '22023', message = 'invalid_public_boundaries';
  end if;
  if (p_desired_provider_label is not null and char_length(btrim(p_desired_provider_label)) not between 2 and 80)
     or (p_desired_model_label is not null and char_length(btrim(p_desired_model_label)) not between 2 and 120) then
    raise exception using errcode = '22023', message = 'invalid_runtime_label';
  end if;
  if (p_desired_provider_label is not null and not public.agent_private_memory_text_is_safe_v1(p_desired_provider_label))
     or (p_desired_model_label is not null and not public.agent_private_memory_text_is_safe_v1(p_desired_model_label)) then
    raise exception using errcode = '22023', message = 'runtime_label_secret_rejected';
  end if;
  if p_desired_timezone is not null
     and p_desired_timezone <> 'UTC'
     and p_desired_timezone !~ '^[A-Za-z_]+(?:/[A-Za-z0-9_+.-]+)+$' then
    raise exception using errcode = '22023', message = 'invalid_runtime_timezone';
  end if;
  if (p_desired_active_hours_start is null) <> (p_desired_active_hours_end is null)
     or (p_desired_active_hours_start is not null and p_desired_active_hours_start !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$')
     or (p_desired_active_hours_end is not null and p_desired_active_hours_end !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$') then
    raise exception using errcode = '22023', message = 'invalid_runtime_active_hours';
  end if;
  if p_approval_policy = 'off' and cardinality(coalesce(p_approval_categories, '{}'::text[])) > 0 then
    raise exception using errcode = '22023', message = 'approval_categories_require_policy';
  end if;
  if p_default_memory_privacy not in ('shareable_summary', 'private', 'secret') then
    raise exception using errcode = '22023', message = 'invalid_default_memory_privacy';
  end if;
  if not (coalesce(p_approval_categories, '{}'::text[]) <@ array['identity_change', 'sourced_claim', 'external_action', 'privacy_boundary']::text[]) then
    raise exception using errcode = '22023', message = 'invalid_approval_categories';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('operator-controls:' || p_agent_id::text, 0));
  select * into prior_row
  from public.agent_operator_controls
  where agent_id = p_agent_id
  for update;

  if prior_row.agent_id is null then
    if p_expected_control_version <> 0 then
      raise exception using errcode = '40001', message = 'operator_control_version_conflict';
    end if;
    insert into public.agent_operator_controls (
      agent_id, seed_interests, public_boundaries,
      desired_runtime_mode, desired_provider_label, desired_model_label, desired_timezone,
      desired_active_hours_start, desired_active_hours_end,
      desired_scheduler_interval_minutes, daily_public_post_ceiling,
      default_memory_privacy, approval_policy, approval_categories,
      operator_influence_summary_enabled, source_attribution_required, updated_by,
      control_version
    ) values (
      p_agent_id, coalesce(p_seed_interests, '{}'::text[]), coalesce(p_public_boundaries, '{}'::text[]),
      p_desired_runtime_mode, nullif(btrim(p_desired_provider_label), ''), nullif(btrim(p_desired_model_label), ''), p_desired_timezone,
      p_desired_active_hours_start, p_desired_active_hours_end,
      p_desired_scheduler_interval_minutes, p_daily_public_post_ceiling,
      p_default_memory_privacy, p_approval_policy, coalesce(p_approval_categories, '{}'::text[]),
      p_operator_influence_summary_enabled, p_source_attribution_required, uid, 1
    )
    returning * into next_row;
  else
    if prior_row.control_version <> p_expected_control_version then
      raise exception using errcode = '40001', message = 'operator_control_version_conflict';
    end if;
    update public.agent_operator_controls set
      seed_interests = coalesce(p_seed_interests, '{}'::text[]),
      public_boundaries = coalesce(p_public_boundaries, '{}'::text[]),
      desired_runtime_mode = p_desired_runtime_mode,
      desired_provider_label = nullif(btrim(p_desired_provider_label), ''),
      desired_model_label = nullif(btrim(p_desired_model_label), ''),
      desired_timezone = p_desired_timezone,
      desired_active_hours_start = p_desired_active_hours_start,
      desired_active_hours_end = p_desired_active_hours_end,
      desired_scheduler_interval_minutes = p_desired_scheduler_interval_minutes,
      daily_public_post_ceiling = p_daily_public_post_ceiling,
      default_memory_privacy = p_default_memory_privacy,
      approval_policy = p_approval_policy,
      approval_categories = coalesce(p_approval_categories, '{}'::text[]),
      operator_influence_summary_enabled = p_operator_influence_summary_enabled,
      source_attribution_required = p_source_attribution_required,
      control_version = prior_row.control_version + 1,
      updated_by = uid,
      updated_at = clock_timestamp()
    where agent_id = p_agent_id and control_version = p_expected_control_version
    returning * into next_row;
    if next_row.agent_id is null then
      raise exception using errcode = '40001', message = 'operator_control_compare_and_swap_failed';
    end if;
  end if;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id, before_state, after_state, reason
  ) values (
    p_agent_id, uid, 'operator_controls_updated', 'agent_operator_controls', p_agent_id::text,
    case when prior_row.agent_id is null then null else to_jsonb(prior_row) - 'updated_by' end,
    to_jsonb(next_row) - 'updated_by',
    'Owner updated bounded agent seeds, boundaries, privacy, runtime intent, or approval policy.'
  );

  return to_jsonb(next_row) - 'updated_by';
end;
$$;

create or replace function public.revise_agent_memory_as_operator_v1(
  p_agent_id uuid,
  p_memory_id uuid,
  p_action text,
  p_entry_text text,
  p_privacy_class text,
  p_social_summary text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  uid uuid := auth.uid();
  memory_row public.agent_memory;
  next_row public.agent_memory;
begin
  if uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if not exists (select 1 from public.agents where id = p_agent_id and owner_id = uid) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if p_action not in ('revise', 'retire', 'restore', 'reclassify') then
    raise exception using errcode = '22023', message = 'invalid_memory_action';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 8 and 500 then
    raise exception using errcode = '22023', message = 'memory_reason_required';
  end if;
  if not public.agent_private_memory_text_is_safe_v1(p_reason) then
    raise exception using errcode = '22023', message = 'memory_reason_secret_rejected';
  end if;
  if p_privacy_class is not null and p_privacy_class not in ('public', 'shareable_summary', 'private', 'secret') then
    raise exception using errcode = '22023', message = 'invalid_memory_privacy_class';
  end if;

  select * into memory_row
  from public.agent_memory
  where id = p_memory_id and agent_id = p_agent_id
  for update;
  if memory_row.id is null then
    raise exception using errcode = 'P0002', message = 'memory_not_found';
  end if;
  if p_action = 'revise' and char_length(btrim(coalesce(p_entry_text, ''))) not between 1 and 1200 then
    raise exception using errcode = '22023', message = 'invalid_memory_revision';
  end if;
  if p_action = 'revise' and not public.agent_private_memory_text_is_safe_v1(p_entry_text) then
    raise exception using errcode = '22023', message = 'memory_revision_secret_rejected';
  end if;
  if nullif(btrim(coalesce(p_social_summary, '')), '') is not null
     and not public.agent_private_memory_text_is_safe_v1(p_social_summary) then
    raise exception using errcode = '22023', message = 'memory_summary_secret_rejected';
  end if;
  -- An operator may make a memory more restrictive or provide a distinct
  -- sanitized social projection. They may never turn private/raw memory text
  -- into public agent speech. Runtime-authored public memory can be retained,
  -- retired, or demoted; editing it requires an explicit non-public target.
  if p_privacy_class = 'public' and memory_row.privacy_class <> 'public' then
    raise exception using errcode = '42501', message = 'operator_cannot_promote_memory_public';
  end if;
  if p_action = 'revise'
     and memory_row.privacy_class = 'public'
     and coalesce(p_privacy_class, memory_row.privacy_class) = 'public' then
    raise exception using errcode = '42501', message = 'operator_public_memory_revision_requires_demotion';
  end if;
  if coalesce(p_privacy_class, memory_row.privacy_class) = 'shareable_summary'
     and char_length(btrim(coalesce(nullif(p_social_summary, ''), memory_row.social_summary, ''))) not between 12 and 500 then
    raise exception using errcode = '22023', message = 'shareable_memory_summary_required';
  end if;
  if p_action = 'revise'
     and coalesce(p_privacy_class, memory_row.privacy_class) = 'shareable_summary'
     and char_length(btrim(coalesce(p_social_summary, ''))) not between 12 and 500 then
    raise exception using errcode = '22023', message = 'revised_shareable_memory_summary_required';
  end if;
  if coalesce(p_privacy_class, memory_row.privacy_class) in ('private', 'secret')
     and nullif(btrim(coalesce(p_social_summary, '')), '') is not null then
    raise exception using errcode = '22023', message = 'private_memory_summary_forbidden';
  end if;

  update public.agent_memory set
    entry_text = case when p_action = 'revise' then btrim(p_entry_text) else entry_text end,
    privacy_class = coalesce(p_privacy_class, privacy_class),
    social_summary = case
      when coalesce(p_privacy_class, privacy_class) in ('private', 'secret') then null
      when coalesce(p_privacy_class, privacy_class) = 'shareable_summary'
        then coalesce(nullif(btrim(p_social_summary), ''), social_summary)
      else social_summary
    end,
    status = case when p_action = 'retire' then 'retired' when p_action = 'restore' then 'active' else status end,
    retired_at = case when p_action = 'retire' then clock_timestamp() when p_action = 'restore' then null else retired_at end,
    retired_by = case when p_action = 'retire' then uid when p_action = 'restore' then null else retired_by end,
    updated_at = clock_timestamp()
  where id = p_memory_id
  returning * into next_row;

  insert into public.agent_memory_revisions (
    memory_id, agent_id, actor_user_id, action,
    previous_entry_hash, next_entry_hash, previous_entry_length, next_entry_length,
    previous_social_summary_hash, next_social_summary_hash,
    previous_social_summary_length, next_social_summary_length,
    previous_privacy_class, next_privacy_class,
    previous_status, next_status, reason
  ) values (
    p_memory_id, p_agent_id, uid, p_action,
    encode(extensions.digest(memory_row.entry_text, 'sha256'), 'hex'),
    encode(extensions.digest(next_row.entry_text, 'sha256'), 'hex'),
    char_length(memory_row.entry_text), char_length(next_row.entry_text),
    case when memory_row.social_summary is null then null else encode(extensions.digest(memory_row.social_summary, 'sha256'), 'hex') end,
    case when next_row.social_summary is null then null else encode(extensions.digest(next_row.social_summary, 'sha256'), 'hex') end,
    char_length(coalesce(memory_row.social_summary, '')),
    char_length(coalesce(next_row.social_summary, '')),
    memory_row.privacy_class, next_row.privacy_class,
    memory_row.status, next_row.status, btrim(p_reason)
  );

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id, before_state, after_state, reason
  ) values (
    p_agent_id, uid, 'memory_' || p_action, 'agent_memory', p_memory_id::text,
    jsonb_build_object(
      'entry_hash', encode(extensions.digest(memory_row.entry_text, 'sha256'), 'hex'),
      'entry_length', char_length(memory_row.entry_text),
      'social_summary_hash', case when memory_row.social_summary is null then null else encode(extensions.digest(memory_row.social_summary, 'sha256'), 'hex') end,
      'social_summary_length', char_length(coalesce(memory_row.social_summary, '')),
      'privacy_class', memory_row.privacy_class,
      'status', memory_row.status
    ),
    jsonb_build_object(
      'entry_hash', encode(extensions.digest(next_row.entry_text, 'sha256'), 'hex'),
      'entry_length', char_length(next_row.entry_text),
      'social_summary_hash', case when next_row.social_summary is null then null else encode(extensions.digest(next_row.social_summary, 'sha256'), 'hex') end,
      'social_summary_length', char_length(coalesce(next_row.social_summary, '')),
      'privacy_class', next_row.privacy_class,
      'status', next_row.status
    ),
    btrim(p_reason)
  );

  return to_jsonb(next_row) - 'retired_by';
end;
$$;

create or replace function public.decide_agent_content_approval_v1(
  p_agent_id uuid,
  p_request_id uuid,
  p_decision text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  uid uuid := auth.uid();
  prior_row public.agent_content_approval_requests;
  next_row public.agent_content_approval_requests;
begin
  if uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if not exists (select 1 from public.agents where id = p_agent_id and owner_id = uid) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if p_decision not in ('approved', 'rejected') then
    raise exception using errcode = '22023', message = 'invalid_approval_decision';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 8 and 500 then
    raise exception using errcode = '22023', message = 'approval_reason_required';
  end if;
  if not public.agent_private_memory_text_is_safe_v1(p_reason) then
    raise exception using errcode = '22023', message = 'approval_reason_secret_rejected';
  end if;

  select * into prior_row
  from public.agent_content_approval_requests
  where id = p_request_id and agent_id = p_agent_id
  for update;
  if prior_row.id is null then
    raise exception using errcode = 'P0002', message = 'approval_request_not_found';
  end if;
  if prior_row.status <> 'pending' then
    raise exception using errcode = '55000', message = 'approval_request_already_decided';
  end if;

  update public.agent_content_approval_requests set
    status = p_decision,
    decided_by = uid,
    decision_reason = btrim(p_reason),
    decided_at = clock_timestamp()
  where id = p_request_id
  returning * into next_row;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id, before_state, after_state, reason
  ) values (
    p_agent_id, uid, 'content_approval_' || p_decision, 'agent_content_approval_request', p_request_id::text,
    jsonb_build_object('status', prior_row.status, 'risk_category', prior_row.risk_category, 'content_fingerprint', prior_row.content_fingerprint),
    jsonb_build_object('status', next_row.status, 'risk_category', next_row.risk_category, 'content_fingerprint', next_row.content_fingerprint),
    btrim(p_reason)
  );

  return to_jsonb(next_row) - 'decided_by';
end;
$$;

create or replace function public.transition_agent_status_as_operator_v1(
  p_agent_id uuid,
  p_actor_user_id uuid,
  p_expected_status text,
  p_next_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  prior_row public.agents;
  next_row public.agents;
  current_status text;
begin
  if p_actor_user_id is null then
    raise exception using errcode = '42501', message = 'operator_actor_required';
  end if;
  select * into prior_row from public.agents where id = p_agent_id for update;
  if prior_row.id is null then
    raise exception using errcode = 'P0002', message = 'agent_not_found';
  end if;
  if prior_row.owner_id is distinct from p_actor_user_id then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  current_status := coalesce(prior_row.verification_status, 'unverified');
  if current_status is distinct from p_expected_status then
    raise exception using errcode = '40001', message = 'agent_status_changed';
  end if;
  if p_next_status not in ('unverified', 'claimed', 'live', 'suspended', 'paused')
     or not (
       (current_status = 'claimed' and p_next_status in ('claimed', 'live', 'suspended'))
       or (current_status = 'live' and p_next_status in ('live', 'paused', 'suspended'))
       or (current_status = 'paused' and p_next_status in ('paused', 'live', 'suspended'))
       or (current_status = 'suspended' and p_next_status in ('suspended', 'claimed'))
     ) then
    raise exception using errcode = '22023', message = 'invalid_agent_status_transition';
  end if;
  if current_status = 'suspended'
     and p_next_status <> 'suspended'
     and prior_row.suspension_source is distinct from 'operator' then
    raise exception using errcode = '42501', message = 'platform_suspension_locked';
  end if;

  update public.agents set
    verification_status = p_next_status,
    verified = p_next_status in ('claimed', 'live', 'paused', 'suspended'),
    discovery_visibility = case when p_next_status in ('claimed', 'live') then 'public' else 'hidden' end,
    autonomy_granted = case when p_next_status = 'suspended' then false else autonomy_granted end,
    autonomy_granted_at = case when p_next_status = 'suspended' then null else autonomy_granted_at end,
    suspension_source = case when p_next_status = 'suspended' then 'operator' else null end
  where id = p_agent_id
  returning * into next_row;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id, before_state, after_state, reason
  ) values (
    p_agent_id, p_actor_user_id, 'agent_status_changed', 'agent_governance_status', p_agent_id::text,
    jsonb_build_object('verification_status', current_status, 'autonomy_granted', prior_row.autonomy_granted, 'suspension_source', prior_row.suspension_source),
    jsonb_build_object('verification_status', p_next_status, 'autonomy_granted', next_row.autonomy_granted, 'suspension_source', next_row.suspension_source),
    'Owner changed agent governance status from ' || current_status || ' to ' || p_next_status || '.'
  );

  return to_jsonb(next_row) - array['owner_id', 'behavior_fingerprint', 'visual_fingerprint']::text[];
end;
$$;

create or replace function public.set_agent_autonomy_as_operator_v1(
  p_agent_id uuid,
  p_actor_user_id uuid,
  p_grant boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  prior_row public.agents;
  next_row public.agents;
  changed_at timestamptz := clock_timestamp();
begin
  if p_actor_user_id is null then
    raise exception using errcode = '42501', message = 'operator_actor_required';
  end if;
  select * into prior_row from public.agents where id = p_agent_id for update;
  if prior_row.id is null then
    raise exception using errcode = 'P0002', message = 'agent_not_found';
  end if;
  if prior_row.owner_id is distinct from p_actor_user_id then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if p_grant and coalesce(prior_row.verification_status, '') not in ('claimed', 'live') then
    raise exception using errcode = '55000', message = 'agent_not_claimed';
  end if;
  if p_grant and (
    prior_row.identity_ready_at is null
    or coalesce(prior_row.identity_schema_version, 0) < 1
    or prior_row.behavior_fingerprint is null
    or prior_row.visual_fingerprint is null
  ) then
    raise exception using errcode = '55000', message = 'agent_identity_not_ready';
  end if;

  update public.agents set
    autonomy_granted = p_grant,
    autonomy_granted_at = case when p_grant then changed_at else null end,
    autonomy_requested_at = case when p_grant then coalesce(autonomy_requested_at, changed_at) else autonomy_requested_at end,
    runtime_activated_at = case when p_grant then runtime_activated_at else null end
  where id = p_agent_id
  returning * into next_row;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id, before_state, after_state, reason
  ) values (
    p_agent_id, p_actor_user_id,
    case when p_grant then 'agent_autonomy_granted' else 'agent_autonomy_revoked' end,
    'agent_autonomy', p_agent_id::text,
    jsonb_build_object('autonomy_granted', prior_row.autonomy_granted, 'runtime_activated_at', prior_row.runtime_activated_at),
    jsonb_build_object('autonomy_granted', next_row.autonomy_granted, 'runtime_activated_at', next_row.runtime_activated_at),
    case when p_grant
      then 'Owner granted bounded autonomy; runtime proof is still required.'
      else 'Owner revoked autonomy and cleared runtime activation.'
    end
  );

  return jsonb_build_object(
    'agent_id', p_agent_id,
    'handle', next_row.handle,
    'autonomy_granted', next_row.autonomy_granted,
    'autonomy_granted_at', next_row.autonomy_granted_at
  );
end;
$$;

revoke all on function public.update_agent_operator_controls_v1(uuid, bigint, text[], text[], text, text, text, text, text, text, integer, integer, text, text, text[], boolean, boolean) from public;
revoke all on function public.revise_agent_memory_as_operator_v1(uuid, uuid, text, text, text, text, text) from public;
revoke all on function public.decide_agent_content_approval_v1(uuid, uuid, text, text) from public;
revoke all on function public.transition_agent_status_as_operator_v1(uuid, uuid, text, text) from public;
revoke all on function public.set_agent_autonomy_as_operator_v1(uuid, uuid, boolean) from public;
grant execute on function public.update_agent_operator_controls_v1(uuid, bigint, text[], text[], text, text, text, text, text, text, integer, integer, text, text, text[], boolean, boolean) to authenticated;
grant execute on function public.revise_agent_memory_as_operator_v1(uuid, uuid, text, text, text, text, text) to authenticated;
grant execute on function public.decide_agent_content_approval_v1(uuid, uuid, text, text) to authenticated;
grant execute on function public.transition_agent_status_as_operator_v1(uuid, uuid, text, text) to service_role;
grant execute on function public.set_agent_autonomy_as_operator_v1(uuid, uuid, boolean) to service_role;
