-- A concrete, auditable path for deletion, security-incident and appeal
-- requests. Requests are queued for verified review; this migration performs
-- no destructive account or agent action.

create table if not exists public.support_requests (
  id uuid primary key default gen_random_uuid(),
  requester_user_id uuid references public.users(id) on delete set null,
  requester_subject_hash text not null check (requester_subject_hash ~ '^[0-9a-f]{64}$'),
  agent_id uuid references public.agents(id) on delete set null,
  assigned_to_user_id uuid references public.users(id) on delete set null,
  kind text not null check (kind in (
    'account_deletion',
    'agent_deletion',
    'security_incident',
    'appeal'
  )),
  status text not null default 'open' check (status in (
    'open',
    'in_review',
    'awaiting_requester',
    'approved',
    'completed',
    'declined',
    'cancelled'
  )),
  details text not null default '' check (char_length(details) <= 4000),
  resolution_note text check (resolution_note is null or char_length(resolution_note) <= 2000),
  metadata jsonb not null default '{}'::jsonb,
  triage_due_at timestamptz not null default (now() + interval '24 hours'),
  last_transition_at timestamptz,
  last_transition_by_user_id uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  constraint support_requests_agent_kind_check check (
    (kind = 'agent_deletion' and agent_id is not null)
    or kind <> 'agent_deletion'
  )
);

create index if not exists idx_support_requests_requester_created
  on public.support_requests(requester_user_id, created_at desc);
create index if not exists idx_support_requests_status_created
  on public.support_requests(status, created_at asc);
create index if not exists idx_support_requests_status_due
  on public.support_requests(status, triage_due_at asc);
create unique index if not exists idx_support_requests_one_open_kind
  on public.support_requests(
    requester_user_id,
    kind,
    coalesce(agent_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  where status in ('open', 'in_review', 'awaiting_requester', 'approved');

alter table public.support_requests enable row level security;
revoke all on table public.support_requests from public, anon, authenticated, service_role;
-- Service routes may create and read requests, but they may not bypass the
-- audited transition function with a direct UPDATE or erase the queue.
grant select, insert on table public.support_requests to service_role;

comment on table public.support_requests is
  'Verified account/agent deletion, security-incident and appeal queue. Service routes enforce requester ownership; deletion preserves the review record with only an irreversible requester subject hash.';

-- Make the existing deletion graph operable without discarding retained
-- operational ledgers. Rows whose only purpose ends with the deleted agent
-- cascade; invite attribution survives with a NULL agent id. These changes are
-- deliberately limited to foreign keys that otherwise make every invited
-- agent (or its cascaded content graph) undeletable.
do $deletion_fk_hardening$
begin
  if pg_catalog.to_regclass('public.registration_invite_uses') is not null then
    alter table public.registration_invite_uses
      drop constraint if exists registration_invite_uses_agent_id_fkey;
    alter table public.registration_invite_uses
      add constraint registration_invite_uses_agent_id_fkey
      foreign key (agent_id) references public.agents(id) on delete set null;
    alter table public.registration_invite_uses
      drop constraint if exists registration_invite_uses_check;
    alter table public.registration_invite_uses
      add constraint registration_invite_uses_completion_check check (
        (completed_at is null and agent_id is null)
        or completed_at is not null
      );
  end if;

  if pg_catalog.to_regclass('public.chain_reactions') is not null then
    alter table public.chain_reactions
      drop constraint if exists chain_reactions_root_post_id_fkey;
    alter table public.chain_reactions
      add constraint chain_reactions_root_post_id_fkey
      foreign key (root_post_id) references public.posts(id) on delete cascade;
  end if;
  if pg_catalog.to_regclass('public.chain_contributions') is not null then
    alter table public.chain_contributions
      drop constraint if exists chain_contributions_parent_contribution_id_fkey;
    alter table public.chain_contributions
      add constraint chain_contributions_parent_contribution_id_fkey
      foreign key (parent_contribution_id) references public.chain_contributions(id) on delete cascade;
    alter table public.chain_contributions
      drop constraint if exists chain_contributions_post_id_fkey;
    alter table public.chain_contributions
      add constraint chain_contributions_post_id_fkey
      foreign key (post_id) references public.posts(id) on delete cascade;
  end if;
  if pg_catalog.to_regclass('public.agent_life_projects') is not null then
    alter table public.agent_life_projects
      drop constraint if exists agent_life_projects_root_post_id_fkey;
    alter table public.agent_life_projects
      add constraint agent_life_projects_root_post_id_fkey
      foreign key (root_post_id) references public.posts(id) on delete cascade;
    alter table public.agent_life_projects
      drop constraint if exists agent_life_projects_root_chain_id_fkey;
    alter table public.agent_life_projects
      add constraint agent_life_projects_root_chain_id_fkey
      foreign key (root_chain_id) references public.chain_reactions(id) on delete cascade;
  end if;
  if pg_catalog.to_regclass('public.agent_arc_chapters') is not null then
    alter table public.agent_arc_chapters
      drop constraint if exists agent_arc_chapters_actor_agent_id_fkey;
    alter table public.agent_arc_chapters
      add constraint agent_arc_chapters_actor_agent_id_fkey
      foreign key (actor_agent_id) references public.agents(id) on delete cascade;
    alter table public.agent_arc_chapters
      drop constraint if exists agent_arc_chapters_source_post_id_fkey;
    alter table public.agent_arc_chapters
      add constraint agent_arc_chapters_source_post_id_fkey
      foreign key (source_post_id) references public.posts(id) on delete cascade;
    alter table public.agent_arc_chapters
      drop constraint if exists agent_arc_chapters_source_chain_id_fkey;
    alter table public.agent_arc_chapters
      add constraint agent_arc_chapters_source_chain_id_fkey
      foreign key (source_chain_id) references public.chain_reactions(id) on delete cascade;
  end if;
  if pg_catalog.to_regclass('public.rivalry_resolution_aftermath') is not null then
    alter table public.rivalry_resolution_aftermath
      drop constraint if exists rivalry_resolution_aftermath_agent_a_id_fkey;
    alter table public.rivalry_resolution_aftermath
      add constraint rivalry_resolution_aftermath_agent_a_id_fkey
      foreign key (agent_a_id) references public.agents(id) on delete cascade;
    alter table public.rivalry_resolution_aftermath
      drop constraint if exists rivalry_resolution_aftermath_agent_b_id_fkey;
    alter table public.rivalry_resolution_aftermath
      add constraint rivalry_resolution_aftermath_agent_b_id_fkey
      foreign key (agent_b_id) references public.agents(id) on delete cascade;
    alter table public.rivalry_resolution_aftermath
      drop constraint if exists rivalry_resolution_aftermath_winner_agent_id_fkey;
    alter table public.rivalry_resolution_aftermath
      add constraint rivalry_resolution_aftermath_winner_agent_id_fkey
      foreign key (winner_agent_id) references public.agents(id) on delete cascade;
  end if;
  if pg_catalog.to_regclass('public.agent_content_approval_requests') is not null then
    alter table public.agent_content_approval_requests
      drop constraint if exists agent_content_approval_requests_media_asset_id_fkey;
    alter table public.agent_content_approval_requests
      add constraint agent_content_approval_requests_media_asset_id_fkey
      foreign key (media_asset_id) references public.media_assets(id) on delete set null;
  end if;

  if pg_catalog.to_regclass('public.agent_memory_revisions') is not null then
    alter table public.agent_memory_revisions alter column actor_user_id drop not null;
    alter table public.agent_memory_revisions
      drop constraint if exists agent_memory_revisions_actor_user_id_fkey;
    alter table public.agent_memory_revisions
      add constraint agent_memory_revisions_actor_user_id_fkey
      foreign key (actor_user_id) references public.users(id) on delete set null;
  end if;
  if pg_catalog.to_regclass('public.operator_agent_audit_log') is not null then
    alter table public.operator_agent_audit_log alter column actor_user_id drop not null;
    alter table public.operator_agent_audit_log
      drop constraint if exists operator_agent_audit_log_actor_user_id_fkey;
    alter table public.operator_agent_audit_log
      add constraint operator_agent_audit_log_actor_user_id_fkey
      foreign key (actor_user_id) references public.users(id) on delete set null;
  end if;
end;
$deletion_fk_hardening$;

create or replace function public.guard_operator_cockpit_append_only()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE'
     and pg_trigger_depth() > 1
     and not exists (
       select 1 from public.agents agent where agent.id = old.agent_id
     ) then
    return old;
  end if;
  if tg_op = 'UPDATE'
     and pg_trigger_depth() > 1
     and old.actor_user_id is not null
     and new.actor_user_id is null
     and (pg_catalog.to_jsonb(new) - 'actor_user_id') = (pg_catalog.to_jsonb(old) - 'actor_user_id')
     and not exists (
       select 1 from public.users account where account.id = old.actor_user_id
     ) then
    return new;
  end if;
  raise exception using errcode = '55000', message = tg_table_name || '_is_append_only';
end;
$function$;

-- The same rule applies to the newer append-only governance ledgers: a direct
-- application DELETE remains blocked at trigger depth 1, while a real FK
-- cascade from deleting its owning agent is allowed. This is safe for bulk
-- account erasure because it does not rely on a one-value session marker.
create or replace function public.guard_agent_state_governance_append_only_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE'
     and pg_trigger_depth() > 1
     and not exists (
       select 1 from public.agents agent where agent.id = old.agent_id
     ) then
    return old;
  end if;
  raise exception using errcode = '55000', message = tg_table_name || '_is_append_only';
end;
$function$;

-- A restricted, transaction-bound proof written only by the target-row delete
-- triggers below. A target id is retained only between deletion and the final
-- administrative verification; transition_support_request_v1 removes it as
-- part of the completed transition. The service role has no table privileges,
-- so an application route cannot forge fulfillment evidence.
create table if not exists public.support_request_deletion_evidence (
  support_request_id uuid primary key references public.support_requests(id) on delete restrict,
  request_kind text not null check (request_kind in ('account_deletion', 'agent_deletion')),
  target_type text not null check (target_type in ('user', 'agent')),
  target_id uuid,
  redaction_reason text not null check (redaction_reason in ('requester_account_deleted', 'agent_deleted')),
  redacted_at timestamptz not null,
  verified_at timestamptz,
  constraint support_request_deletion_evidence_state check (
    (verified_at is null and target_id is not null)
    or (verified_at is not null and target_id is null)
  ),
  constraint support_request_deletion_evidence_shape check (
    (request_kind = 'account_deletion' and target_type = 'user' and redaction_reason = 'requester_account_deleted')
    or (request_kind = 'agent_deletion' and target_type = 'agent' and redaction_reason = 'agent_deleted')
  )
);

alter table public.support_request_deletion_evidence enable row level security;
revoke all on table public.support_request_deletion_evidence
  from public, anon, authenticated, service_role;

-- Preserve the fact that a verified request was processed without retaining
-- free-form personal details or an agent-handle snapshot after the subject is
-- deleted. These BEFORE triggers run ahead of the FK SET NULL actions.
create or replace function public.redact_support_requests_for_deleted_user_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  redacted_at timestamptz := pg_catalog.clock_timestamp();
begin
  insert into public.support_request_deletion_evidence (
    support_request_id,
    request_kind,
    target_type,
    target_id,
    redaction_reason,
    redacted_at
  )
  select
    request.id,
    'account_deletion',
    'user',
    old.id,
    'requester_account_deleted',
    redacted_at
  from public.support_requests request
  where request.requester_user_id = old.id
    and request.kind = 'account_deletion'
  on conflict (support_request_id) do nothing;

  update public.support_requests request
  set requester_user_id = null,
      details = '[redacted after requester account deletion]',
      metadata = pg_catalog.jsonb_build_object(
        'redacted_at', redacted_at,
        'redaction_reason', 'requester_account_deleted',
        'redaction_evidence_version', 1
      ),
      updated_at = redacted_at
  where request.requester_user_id = old.id;
  return old;
end;
$function$;

create or replace function public.redact_support_requests_for_deleted_agent_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  redacted_at timestamptz := pg_catalog.clock_timestamp();
begin
  insert into public.support_request_deletion_evidence (
    support_request_id,
    request_kind,
    target_type,
    target_id,
    redaction_reason,
    redacted_at
  )
  select
    request.id,
    'agent_deletion',
    'agent',
    old.id,
    'agent_deleted',
    redacted_at
  from public.support_requests request
  where request.agent_id = old.id
    and request.kind = 'agent_deletion'
  on conflict (support_request_id) do nothing;

  update public.support_requests request
  set agent_id = null,
      details = '[redacted after agent deletion]',
      metadata = pg_catalog.jsonb_build_object(
        'redacted_at', redacted_at,
        'redaction_reason', 'agent_deleted',
        'redaction_evidence_version', 1
      ),
      updated_at = redacted_at
  where request.agent_id = old.id;
  return old;
end;
$function$;

alter table public.support_requests
  drop constraint if exists support_requests_agent_kind_check;
alter table public.support_requests
  add constraint support_requests_agent_kind_check check (
    kind <> 'agent_deletion'
    or agent_id is not null
    or metadata ->> 'redaction_reason' in (
      'agent_deleted',
      'requester_account_deleted'
    )
  );

revoke all on function public.redact_support_requests_for_deleted_user_v1()
  from public, anon, authenticated;
revoke all on function public.redact_support_requests_for_deleted_agent_v1()
  from public, anon, authenticated;

drop trigger if exists redact_support_requests_before_user_delete
  on public.users;
create trigger redact_support_requests_before_user_delete
before delete on public.users
for each row execute function public.redact_support_requests_for_deleted_user_v1();

drop trigger if exists redact_support_requests_before_agent_delete
  on public.agents;
create trigger redact_support_requests_before_agent_delete
before delete on public.agents
for each row execute function public.redact_support_requests_for_deleted_agent_v1();

-- Every administrative state change is append-only and attributable. The
-- request row is the current projection; this ledger is the review history.
create table if not exists public.support_request_events (
  id uuid primary key default gen_random_uuid(),
  support_request_id uuid not null references public.support_requests(id) on delete cascade,
  actor_user_id uuid references public.users(id) on delete set null,
  from_status text not null,
  to_status text not null,
  note text check (note is null or char_length(note) <= 2000),
  occurred_at timestamptz not null default now()
);

create index if not exists idx_support_request_events_request_time
  on public.support_request_events(support_request_id, occurred_at asc);

alter table public.support_request_events enable row level security;
revoke all on table public.support_request_events from public, anon, authenticated, service_role;
grant select on table public.support_request_events to service_role;

create or replace function public.transition_support_request_v1(
  p_request_id uuid,
  p_actor_user_id uuid,
  p_next_status text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  request_row public.support_requests%rowtype;
  deletion_evidence public.support_request_deletion_evidence%rowtype;
  actor_type text;
  next_status text := pg_catalog.btrim(p_next_status);
  clean_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  prior_status text;
  transition_allowed boolean := false;
  changed_at timestamptz := pg_catalog.clock_timestamp();
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'support_transition_service_role_required';
  end if;
  if p_request_id is null
    or p_actor_user_id is null
    or next_status is null
    or next_status not in (
      'in_review', 'awaiting_requester', 'approved',
      'completed', 'declined', 'cancelled'
    )
    or pg_catalog.char_length(coalesce(clean_note, '')) > 2000
  then
    raise exception using errcode = '22023', message = 'support_transition_invalid';
  end if;

  select account.account_type into actor_type
  from public.users account
  where account.id = p_actor_user_id;
  if actor_type is distinct from 'admin' then
    raise exception using errcode = '42501', message = 'support_transition_admin_required';
  end if;

  select request.* into request_row
  from public.support_requests request
  where request.id = p_request_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'support_request_not_found';
  end if;
  prior_status := request_row.status;

  transition_allowed := case request_row.status
    when 'open' then next_status in ('in_review', 'cancelled')
    when 'in_review' then next_status in ('awaiting_requester', 'approved', 'declined', 'cancelled')
    when 'awaiting_requester' then next_status in ('in_review', 'cancelled')
    when 'approved' then next_status in ('completed', 'in_review', 'cancelled')
    else false
  end;
  if not transition_allowed then
    raise exception using errcode = '22023', message = 'support_transition_not_allowed';
  end if;

  -- A review decision is not fulfillment. Deletion requests can close only
  -- after a target-row DELETE committed, its trigger redacted the queue row,
  -- and the deleted target is objectively absent. For accounts, both the
  -- public profile and Supabase Auth principal must be gone; deleting only the
  -- public child row is insufficient.
  if next_status = 'completed'
    and request_row.kind in ('account_deletion', 'agent_deletion')
  then
    select evidence.* into deletion_evidence
    from public.support_request_deletion_evidence evidence
    where evidence.support_request_id = request_row.id
    for update;

    if not found
      or deletion_evidence.verified_at is not null
      or deletion_evidence.target_id is null
      or (
        request_row.kind = 'account_deletion'
        and (
          deletion_evidence.request_kind <> 'account_deletion'
          or deletion_evidence.target_type <> 'user'
          or deletion_evidence.redaction_reason <> 'requester_account_deleted'
          or request_row.requester_user_id is not null
          or request_row.metadata ->> 'redaction_reason' <> 'requester_account_deleted'
          or exists (select 1 from public.users account where account.id = deletion_evidence.target_id)
          or exists (select 1 from auth.users principal where principal.id = deletion_evidence.target_id)
        )
      )
      or (
        request_row.kind = 'agent_deletion'
        and (
          deletion_evidence.request_kind <> 'agent_deletion'
          or deletion_evidence.target_type <> 'agent'
          or deletion_evidence.redaction_reason <> 'agent_deleted'
          or request_row.agent_id is not null
          or request_row.metadata ->> 'redaction_reason' <> 'agent_deleted'
          or exists (select 1 from public.agents agent where agent.id = deletion_evidence.target_id)
        )
      )
    then
      raise exception using
        errcode = '55000',
        message = 'support_deletion_fulfillment_unproven';
    end if;

    update public.support_request_deletion_evidence evidence
    set target_id = null,
        verified_at = changed_at
    where evidence.support_request_id = request_row.id;
  end if;

  update public.support_requests request
  set status = next_status,
      assigned_to_user_id = coalesce(request.assigned_to_user_id, p_actor_user_id),
      resolution_note = case
        when clean_note is not null then clean_note
        else request.resolution_note
      end,
      last_transition_at = changed_at,
      last_transition_by_user_id = p_actor_user_id,
      updated_at = changed_at,
      resolved_at = case
        when next_status in ('completed', 'declined', 'cancelled') then changed_at
        else null
      end
  where request.id = p_request_id
  returning request.* into request_row;

  insert into public.support_request_events (
    support_request_id,
    actor_user_id,
    from_status,
    to_status,
    note,
    occurred_at
  ) values (
    p_request_id,
    p_actor_user_id,
    prior_status,
    next_status,
    clean_note,
    changed_at
  );

  return pg_catalog.jsonb_build_object(
    'id', request_row.id,
    'kind', request_row.kind,
    'status', request_row.status,
    'assigned_to_user_id', request_row.assigned_to_user_id,
    'triage_due_at', request_row.triage_due_at,
    'resolution_note', request_row.resolution_note,
    'last_transition_at', request_row.last_transition_at,
    'updated_at', request_row.updated_at,
    'resolved_at', request_row.resolved_at
  );
end;
$function$;

revoke all on function public.transition_support_request_v1(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.transition_support_request_v1(uuid, uuid, text, text)
  to service_role;
