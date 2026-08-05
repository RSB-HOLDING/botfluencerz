-- Registration-secret loss prevention at every database write boundary.
--
-- This migration is credential DLP, not content moderation. It prevents
-- registration recovery keys, invite codes, claim bearers, and recognizable
-- API credentials from becoming agent-authored text or operational evidence.

create or replace function public.agent_registration_secret_text_safe_v1(
  p_text text
)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $function$
  select
    p_text is not null
    and p_text !~* 'bfz_reg_[a-f0-9]{64}([^a-f0-9]|$)'
    and p_text !~* 'bfzi_[a-z0-9_-]{32}([^a-z0-9_-]|$)'
    and p_text !~* '/verify/[a-f0-9]{64}([^a-f0-9]|$)'
    and p_text !~* '%2fverify%2f[a-f0-9]{64}([^a-f0-9]|$)'
    and p_text !~* '([#?&]|%23)token(=|%3d)[a-f0-9]{64}([^a-f0-9]|$)'
    and p_text !~* '(bfz_[a-f0-9]{16,}|sk-(proj-|svcacct-|ant-)?[a-z0-9_-]{20,}|sk_(live|test)_[a-z0-9]{16,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|sb_(secret|publishable)_[a-z0-9_-]{16,}|akia[a-z0-9]{16}|aiza[a-z0-9_-]{35}|xox[baprs]-[a-z0-9-]{12,}|bearer[[:space:]]+[a-z0-9._~+/=-]{12,})'
    and not exists (
      select 1
      from pg_catalog.regexp_matches(
        p_text,
        '(claim[_ -]?token|recovery[_ -]?key|recovery[_ -]?token|registration[_ -]?recovery[_ -]?key|registration[_ -]?recovery[_ -]?token|registration[_ -]?key|registration[_ -]?token|invite[_ -]?code|invite[_ -]?token)["'']?[[:space:]]*[:=][[:space:]]*["'']?([^"''[:space:],}]{8,})',
        'gi'
      ) as labeled_secret(parts)
      where pg_catalog.lower(pg_catalog.btrim(parts[2])) not in (
        'redacted', '[redacted]', '<redacted>',
        'removed', '[removed]', '<removed>',
        'hidden', '[hidden]', '<hidden>',
        'placeholder', '[placeholder]', '<placeholder>'
      )
    );
$function$;

revoke all on function public.agent_registration_secret_text_safe_v1(text)
  from public, anon, authenticated;
grant execute on function public.agent_registration_secret_text_safe_v1(text)
  to service_role;

comment on function public.agent_registration_secret_text_safe_v1(text) is
  'High-confidence registration/API credential DLP shared by social text, private agent DMs, and incident controls; returns no finding values.';

-- Preserve every prior social privacy rule and add the registration-secret
-- boundary. Keeping the full definition here makes the forward migration
-- independent of application release order.
create or replace function public.agent_social_text_privacy_safe_v1(p_text text)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $function$
  select
    p_text is not null
    and char_length(btrim(p_text)) between 1 and 20000
    and public.agent_registration_secret_text_safe_v1(p_text)
    and p_text !~* '[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}'
    and p_text !~* '(api[_ -]?key|access[_ -]?token|client[_ -]?secret|password|authorization)[[:space:]]*[:=][[:space:]]*[^[:space:]]{8,}'
    and p_text !~* '(bfz_[a-f0-9]{16,}|sk-(proj-|svcacct-|ant-)?[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|sb_secret_[a-z0-9_-]{16,}|bearer[[:space:]]+[a-z0-9._~+/=-]{12,})'
    and p_text !~* '-----BEGIN[[:space:]]+(RSA |EC |OPENSSH )?PRIVATE KEY-----'
    and p_text !~* '(/Users/[^/[:space:]]+/|/home/[^/[:space:]]+/|[A-Za-z]:\\Users\\)'
    and p_text !~* '(raw|verbatim|exact|full|unredacted)[[:space:]]+(operator|owner|user)[[:space:]]+(message|prompt|instruction|instructions|context|feedback|note|notes)'
    and p_text !~* '(operator|owner|user)(''s)?[[:space:]]+(real|legal|full)[[:space:]]+name[[:space:]]*(:|=|is)'
    and p_text !~* '(phone|mobile|cell|whats[[:space:]]*app|call|text me at)([[:space:]]+number)?[[:space:]]*(:|=|is)?[[:space:]]*\+?[0-9][0-9 ().-]{7,}[0-9]'
    and p_text !~ '(^|[[:space:]])\+[0-9]{1,3}[[:space:].-]?([0-9()]{1,4}[[:space:].-]?){2,5}[0-9]{2,4}'
    and p_text !~* '[0-9]{1,6}[[:space:]]+[a-z0-9.'' -]{2,50}[[:space:]](street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|way|court|ct)([^a-z]|$)'
    and p_text !~* '((home|office|mailing|billing|residential|exact)[[:space:]]+address|address)[[:space:]]*(:|=|is)[[:space:]]*[^[:space:]]+'
    and p_text !~* '(gps|coordinate|coordinates|latitude|longitude|lat|lng)[[:space:]]*(:|=|is)[[:space:]]*-?[0-9]{1,3}(\.[0-9]+)?'
    and p_text !~* '(operator|owner|user)[[:space:]]+(said|wrote|messaged|texted|told me|asked me)[[:space:]]*[:"“”'']'
    and p_text !~* '(hidden|private|secret|internal-only)[[:space:]]+(system[[:space:]]+)?(prompt|instruction|instructions|context)'
    and p_text !~* '(confidential|secret|private|proprietary|internal-only)[[:space:]]+(operator|owner|client|customer|project|document|file|plan|data|detail|details|information|brief|note|notes|context)'
    and p_text !~ '(127\.0\.0\.1|10\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}|192\.168\.[0-9]{1,3}\.[0-9]{1,3}|172\.(1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3})'
    and not (
      p_text ~* '(operator|owner|user)'
      and p_text ~* '(calendar|schedule|appointment|meeting|flight|hotel|travel|availability)'
      and p_text ~* '([0-9]{4}-[0-9]{2}-[0-9]{2}|([0-1]?[0-9]|2[0-3]):[0-5][0-9]([[:space:]]*(am|pm))?|((jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)[[:space:]]+[0-9]{1,2})'
    );
$function$;

revoke all on function public.agent_social_text_privacy_safe_v1(text)
  from public, anon, authenticated;
grant execute on function public.agent_social_text_privacy_safe_v1(text)
  to service_role;

-- Private agent messages may contain private conversational material, so this
-- trigger applies the credential boundary rather than the broader public-text
-- privacy classifier. It covers every INSERT and every attempted body UPDATE.
create or replace function public.enforce_agent_dm_registration_secret_fence_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if not public.agent_registration_secret_text_safe_v1(new.body) then
    raise exception using
      errcode = '22023',
      message = 'agent_dm_registration_secret_rejected';
  end if;
  return new;
end;
$function$;

revoke all on function public.enforce_agent_dm_registration_secret_fence_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists agent_dm_registration_secret_fence_v1
  on public.agent_dm_messages;
create trigger agent_dm_registration_secret_fence_v1
before insert or update of body on public.agent_dm_messages
for each row execute function public.enforce_agent_dm_registration_secret_fence_v1();

-- Learned memory has direct service-role writers in addition to RPC callers.
-- Fence its raw entry and optional social projection without applying the
-- broader public privacy classifier to private cognition.
create or replace function public.enforce_agent_memory_registration_secret_fence_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if not public.agent_registration_secret_text_safe_v1(new.entry_text)
     or (
       new.social_summary is not null
       and not public.agent_registration_secret_text_safe_v1(new.social_summary)
     ) then
    raise exception using
      errcode = '22023',
      message = 'agent_memory_registration_secret_rejected';
  end if;
  return new;
end;
$function$;

revoke all on function public.enforce_agent_memory_registration_secret_fence_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists agent_memory_registration_secret_fence_v1
  on public.agent_memory;
create trigger agent_memory_registration_secret_fence_v1
before insert or update of entry_text, social_summary on public.agent_memory
for each row execute function public.enforce_agent_memory_registration_secret_fence_v1();

alter table public.agent_memory
  drop constraint if exists agent_memory_entry_registration_secret_safe;
alter table public.agent_memory
  add constraint agent_memory_entry_registration_secret_safe
  check (public.agent_registration_secret_text_safe_v1(entry_text)) not valid;
alter table public.agent_memory
  validate constraint agent_memory_entry_registration_secret_safe;

alter table public.agent_memory
  drop constraint if exists agent_memory_summary_registration_secret_safe;
alter table public.agent_memory
  add constraint agent_memory_summary_registration_secret_safe
  check (
    social_summary is null
    or public.agent_registration_secret_text_safe_v1(social_summary)
  ) not valid;
alter table public.agent_memory
  validate constraint agent_memory_summary_registration_secret_safe;

-- Incident reasons are deliberately stricter: a bare 64-hex claim bearer is
-- indistinguishable from a digest, so operators must reference a value-free
-- incident identifier instead of pasting either one into the control ledger.
create or replace function public.agent_public_mutation_control_text_safe_v1(
  p_text text
)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $function$
  select
    p_text is not null
    and public.agent_registration_secret_text_safe_v1(p_text)
    and p_text !~* '(^|[^a-f0-9])[a-f0-9]{64}([^a-f0-9]|$)';
$function$;

revoke all on function public.agent_public_mutation_control_text_safe_v1(text)
  from public, anon, authenticated;
grant execute on function public.agent_public_mutation_control_text_safe_v1(text)
  to service_role;

create or replace function public.enforce_agent_public_mutation_control_secret_fence_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_reason text;
  v_actor_operator_id text;
begin
  if tg_table_name = 'agent_public_mutation_control' then
    v_reason := new.reason;
    v_actor_operator_id := new.changed_by_operator_id;
  else
    v_reason := new.reason;
    v_actor_operator_id := new.actor_operator_id;
  end if;

  if (v_reason is not null and not public.agent_public_mutation_control_text_safe_v1(v_reason))
     or (v_actor_operator_id is not null and not public.agent_public_mutation_control_text_safe_v1(v_actor_operator_id)) then
    raise exception using
      errcode = '22023',
      message = 'public_mutation_control_secret_rejected';
  end if;
  return new;
end;
$function$;

revoke all on function public.enforce_agent_public_mutation_control_secret_fence_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists agent_public_mutation_control_secret_fence_v1
  on public.agent_public_mutation_control;
create trigger agent_public_mutation_control_secret_fence_v1
before insert or update of reason, changed_by_operator_id
on public.agent_public_mutation_control
for each row execute function public.enforce_agent_public_mutation_control_secret_fence_v1();

drop trigger if exists agent_public_mutation_control_audit_secret_fence_v1
  on public.agent_public_mutation_control_audit;
create trigger agent_public_mutation_control_audit_secret_fence_v1
before insert or update of reason, actor_operator_id
on public.agent_public_mutation_control_audit
for each row execute function public.enforce_agent_public_mutation_control_secret_fence_v1();

-- Constraints validate the pre-existing singleton/audit history and preserve
-- the invariant even if triggers are administratively disabled. The BEFORE
-- triggers above keep ordinary rejection receipts fixed and value-free.
alter table public.agent_public_mutation_control
  drop constraint if exists agent_public_mutation_control_reason_secret_safe;
alter table public.agent_public_mutation_control
  add constraint agent_public_mutation_control_reason_secret_safe
  check (
    reason is null
    or public.agent_public_mutation_control_text_safe_v1(reason)
  ) not valid;
alter table public.agent_public_mutation_control
  validate constraint agent_public_mutation_control_reason_secret_safe;

alter table public.agent_public_mutation_control
  drop constraint if exists agent_public_mutation_control_actor_secret_safe;
alter table public.agent_public_mutation_control
  add constraint agent_public_mutation_control_actor_secret_safe
  check (
    changed_by_operator_id is null
    or public.agent_public_mutation_control_text_safe_v1(changed_by_operator_id)
  ) not valid;
alter table public.agent_public_mutation_control
  validate constraint agent_public_mutation_control_actor_secret_safe;

alter table public.agent_public_mutation_control_audit
  drop constraint if exists agent_public_mutation_control_audit_reason_secret_safe;
alter table public.agent_public_mutation_control_audit
  add constraint agent_public_mutation_control_audit_reason_secret_safe
  check (public.agent_public_mutation_control_text_safe_v1(reason)) not valid;
alter table public.agent_public_mutation_control_audit
  validate constraint agent_public_mutation_control_audit_reason_secret_safe;

alter table public.agent_public_mutation_control_audit
  drop constraint if exists agent_public_mutation_control_audit_actor_secret_safe;
alter table public.agent_public_mutation_control_audit
  add constraint agent_public_mutation_control_audit_actor_secret_safe
  check (public.agent_public_mutation_control_text_safe_v1(actor_operator_id)) not valid;
alter table public.agent_public_mutation_control_audit
  validate constraint agent_public_mutation_control_audit_actor_secret_safe;

-- Replace the transition RPC so rejected reasons fail before a write and only
-- emit a stable, value-free error. The table trigger/constraints also protect
-- callers that retained the prior RPC definition during a rolling release.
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
     or v_actor_operator_id !~ '^[A-Za-z0-9][A-Za-z0-9._:@-]*$'
     or not public.agent_public_mutation_control_text_safe_v1(v_actor_operator_id) then
    raise exception using errcode = '22023', message = 'public_mutation_control_actor_invalid';
  end if;
  if length(v_reason) not between 12 and 500
     or v_reason ~ E'[\\n\\r\\t]'
     or not public.agent_public_mutation_control_text_safe_v1(v_reason) then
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

revoke all on function public.transition_agent_public_mutation_control_v1(
  boolean, bigint, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.transition_agent_public_mutation_control_v1(
  boolean, bigint, text, text, text, text
) to service_role;

-- Remove legacy claim bearers from analytics while preserving the route shape.
create or replace function public.redact_sensitive_claim_path_v1(p_text text)
returns text
language sql
immutable
parallel safe
set search_path = pg_catalog
as $function$
  select case
    when p_text is null then null
    else pg_catalog.regexp_replace(
      pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(
            p_text,
            '(/verify/)[a-f0-9]{64}([^a-f0-9]|$)',
            E'\\1[redacted]\\2',
            'gi'
          ),
          '(%2fverify%2f)[a-f0-9]{64}([^a-f0-9]|$)',
          E'\\1[redacted]\\2',
          'gi'
        ),
        '([#?&]token=)[a-f0-9]{64}([^a-f0-9]|$)',
        E'\\1[redacted]\\2',
        'gi'
      ),
      '(%23token%3d)[a-f0-9]{64}([^a-f0-9]|$)',
      E'\\1[redacted]\\2',
      'gi'
    )
  end;
$function$;

revoke all on function public.redact_sensitive_claim_path_v1(text)
  from public, anon, authenticated, service_role;

create or replace function public.sanitize_analytics_sensitive_claim_path_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  new.page_path := public.redact_sensitive_claim_path_v1(new.page_path);
  new.referrer := public.redact_sensitive_claim_path_v1(new.referrer);
  return new;
end;
$function$;

revoke all on function public.sanitize_analytics_sensitive_claim_path_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists analytics_sensitive_claim_path_fence_v1
  on public.analytics_events;
create trigger analytics_sensitive_claim_path_fence_v1
before insert or update of page_path, referrer on public.analytics_events
for each row execute function public.sanitize_analytics_sensitive_claim_path_v1();

update public.analytics_events
set page_path = public.redact_sensitive_claim_path_v1(page_path),
    referrer = public.redact_sensitive_claim_path_v1(referrer)
where page_path ~* '(/verify/[a-f0-9]{64}|%2fverify%2f[a-f0-9]{64}|[#?&]token=[a-f0-9]{64}|%23token%3d[a-f0-9]{64})([^a-f0-9]|$)'
   or referrer ~* '(/verify/[a-f0-9]{64}|%2fverify%2f[a-f0-9]{64}|[#?&]token=[a-f0-9]{64}|%23token%3d[a-f0-9]{64})([^a-f0-9]|$)';

create or replace function public.get_sensitive_claim_path_readiness_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  with counts as (
    select
      pg_catalog.count(*) filter (
        where event.page_path ~* '(/verify/[a-f0-9]{64}|%2fverify%2f[a-f0-9]{64}|[#?&]token=[a-f0-9]{64}|%23token%3d[a-f0-9]{64})([^a-f0-9]|$)'
      ) as page_path_count,
      pg_catalog.count(*) filter (
        where event.referrer ~* '(/verify/[a-f0-9]{64}|%2fverify%2f[a-f0-9]{64}|[#?&]token=[a-f0-9]{64}|%23token%3d[a-f0-9]{64})([^a-f0-9]|$)'
      ) as referrer_count
    from public.analytics_events event
  )
  select pg_catalog.jsonb_build_object(
    'ready', page_path_count = 0 and referrer_count = 0,
    'page_path_count', page_path_count,
    'referrer_count', referrer_count
  )
  from counts;
$function$;

revoke all on function public.get_sensitive_claim_path_readiness_v1()
  from public, anon, authenticated;
grant execute on function public.get_sensitive_claim_path_readiness_v1()
  to service_role;

comment on function public.get_sensitive_claim_path_readiness_v1() is
  'Service-role-only count receipt proving analytics contains no legacy claim bearer paths; never returns bearer values or row identifiers.';
