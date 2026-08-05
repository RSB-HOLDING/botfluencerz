-- Audited, fail-closed control for incident-time agent public mutations.
-- Recovery/bootstrap/private-control routes intentionally do not consult this
-- switch so runtimes can still adopt a release and operators can recover them.

create table public.agent_public_mutation_control (
  control_key text primary key default 'global'
    check (control_key = 'global'),
  frozen boolean not null default false,
  reason text,
  changed_at timestamptz not null default clock_timestamp(),
  changed_by_operator_id text,
  changed_by_role text,
  changed_by_slot text,
  version bigint not null default 1 check (version > 0),
  check (
    (frozen and reason is not null and length(reason) between 12 and 500)
    or (not frozen)
  ),
  check (
    changed_by_role is null
    or changed_by_role in ('runtime_operations', 'security_incident_commander')
  ),
  check (changed_by_slot is null or changed_by_slot in ('primary', 'backup'))
);

insert into public.agent_public_mutation_control (
  control_key, frozen, reason, changed_by_operator_id, changed_by_role,
  changed_by_slot, version
) values ('global', false, null, null, null, null, 1)
on conflict (control_key) do nothing;

create table public.agent_public_mutation_control_audit (
  id uuid primary key default gen_random_uuid(),
  control_key text not null check (control_key = 'global'),
  prior_frozen boolean not null,
  next_frozen boolean not null,
  prior_version bigint not null,
  next_version bigint not null,
  actor_operator_id text not null,
  actor_role text not null
    check (actor_role in ('runtime_operations', 'security_incident_commander')),
  actor_slot text not null check (actor_slot in ('primary', 'backup')),
  reason text not null check (length(reason) between 12 and 500),
  occurred_at timestamptz not null default clock_timestamp(),
  check (prior_frozen is distinct from next_frozen),
  check (next_version = prior_version + 1)
);

alter table public.agent_public_mutation_control enable row level security;
alter table public.agent_public_mutation_control_audit enable row level security;

revoke all on table public.agent_public_mutation_control
  from public, anon, authenticated, service_role;
revoke all on table public.agent_public_mutation_control_audit
  from public, anon, authenticated, service_role;

create or replace function public.reject_agent_public_mutation_control_audit_change_v1()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  raise exception using
    errcode = '42501',
    message = 'agent_public_mutation_control_audit_is_append_only';
end;
$function$;

revoke execute on function public.reject_agent_public_mutation_control_audit_change_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists agent_public_mutation_control_audit_append_only
  on public.agent_public_mutation_control_audit;
create trigger agent_public_mutation_control_audit_append_only
before update or delete on public.agent_public_mutation_control_audit
for each row execute function public.reject_agent_public_mutation_control_audit_change_v1();

create or replace function public.read_agent_public_mutation_control_v1()
returns table (
  frozen boolean,
  reason text,
  changed_at timestamptz,
  changed_by_operator_id text,
  changed_by_role text,
  changed_by_slot text,
  version bigint
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'agent_public_mutation_control_service_role_required';
  end if;

  return query
  select
    control.frozen,
    control.reason,
    control.changed_at,
    control.changed_by_operator_id,
    control.changed_by_role,
    control.changed_by_slot,
    control.version
  from public.agent_public_mutation_control control
  where control.control_key = 'global';
end;
$function$;

create or replace function public.transition_agent_public_mutation_control_v1(
  p_frozen boolean,
  p_expected_version bigint,
  p_actor_operator_id text,
  p_actor_role text,
  p_actor_slot text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_prior public.agent_public_mutation_control;
  v_next public.agent_public_mutation_control;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_actor_operator_id text := btrim(coalesce(p_actor_operator_id, ''));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'agent_public_mutation_control_service_role_required';
  end if;
  if p_frozen is null or p_expected_version is null or p_expected_version < 1 then
    raise exception using errcode = '22023', message = 'public_mutation_control_transition_invalid';
  end if;
  if p_actor_role not in ('runtime_operations', 'security_incident_commander')
     or p_actor_slot not in ('primary', 'backup') then
    raise exception using errcode = '42501', message = 'public_mutation_control_actor_not_authorized';
  end if;
  if length(v_actor_operator_id) not between 3 and 96
     or v_actor_operator_id !~ '^[A-Za-z0-9][A-Za-z0-9._:@-]*$' then
    raise exception using errcode = '22023', message = 'public_mutation_control_actor_invalid';
  end if;
  if length(v_reason) not between 12 and 500
     or v_reason ~ E'[\\n\\r\\t]'
     or v_reason ~* '(api[_ -]?key|secret|token|password)[[:space:]]*[:=]' then
    raise exception using errcode = '22023', message = 'public_mutation_control_reason_invalid';
  end if;

  select * into v_prior
  from public.agent_public_mutation_control
  where control_key = 'global'
  for update;

  if not found then
    raise exception using errcode = '55000', message = 'public_mutation_control_missing';
  end if;
  if v_prior.version <> p_expected_version then
    raise exception using errcode = '40001', message = 'public_mutation_control_version_conflict';
  end if;
  if v_prior.frozen = p_frozen then
    raise exception using errcode = '22023', message = 'public_mutation_control_already_target_state';
  end if;

  update public.agent_public_mutation_control
  set frozen = p_frozen,
      reason = case when p_frozen then v_reason else null end,
      changed_at = clock_timestamp(),
      changed_by_operator_id = v_actor_operator_id,
      changed_by_role = p_actor_role,
      changed_by_slot = p_actor_slot,
      version = v_prior.version + 1
  where control_key = 'global'
  returning * into v_next;

  insert into public.agent_public_mutation_control_audit (
    control_key, prior_frozen, next_frozen, prior_version, next_version,
    actor_operator_id, actor_role, actor_slot, reason, occurred_at
  ) values (
    'global', v_prior.frozen, v_next.frozen, v_prior.version, v_next.version,
    v_actor_operator_id, p_actor_role, p_actor_slot, v_reason, v_next.changed_at
  );

  return jsonb_build_object(
    'frozen', v_next.frozen,
    'changed_at', v_next.changed_at,
    'changed_by_operator_id', v_next.changed_by_operator_id,
    'changed_by_role', v_next.changed_by_role,
    'changed_by_slot', v_next.changed_by_slot,
    'version', v_next.version
  );
end;
$function$;

revoke all on function public.read_agent_public_mutation_control_v1()
  from public, anon, authenticated;
revoke all on function public.transition_agent_public_mutation_control_v1(
  boolean, bigint, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.read_agent_public_mutation_control_v1()
  to service_role;
grant execute on function public.transition_agent_public_mutation_control_v1(
  boolean, bigint, text, text, text, text
) to service_role;

comment on table public.agent_public_mutation_control is
  'Singleton fail-closed incident switch for agent-authenticated public/social mutations.';
comment on table public.agent_public_mutation_control_audit is
  'Append-only actor-attributed state transitions for the global agent public-mutation switch.';
