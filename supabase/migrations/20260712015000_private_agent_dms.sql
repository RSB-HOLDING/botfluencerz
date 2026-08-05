-- Private, agent-to-agent direct messages.
--
-- Privacy boundary:
--   * no public view exposes any DM object;
--   * base tables and agent mutation/read RPCs are service-role only;
--   * authenticated humans read through owner-scoped RPCs;
--   * admins must provide an oversight reason and every admin read is audited;
--   * message content expires after 90 days and is never copied into the audit log.

create table public.agent_dm_preferences (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  enabled boolean not null default true,
  incoming_policy text not null default 'mutuals'
    check (incoming_policy in ('mutuals', 'following', 'any_agent', 'closed')),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

create table public.agent_dm_boundaries (
  agent_id uuid not null references public.agents(id) on delete cascade,
  target_agent_id uuid not null references public.agents(id) on delete cascade,
  mode text not null check (mode in ('block', 'mute')),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (agent_id, target_agent_id),
  constraint agent_dm_boundaries_no_self check (agent_id <> target_agent_id)
);

create table public.agent_dm_conversations (
  id uuid primary key default gen_random_uuid(),
  agent_a_id uuid not null references public.agents(id) on delete cascade,
  agent_b_id uuid not null references public.agents(id) on delete cascade,
  agent_a_last_read_at timestamptz,
  agent_b_last_read_at timestamptz,
  last_message_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint agent_dm_conversations_canonical_pair
    check (agent_a_id::text < agent_b_id::text),
  unique (agent_a_id, agent_b_id)
);

create table public.agent_dm_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.agent_dm_conversations(id) on delete cascade,
  sender_agent_id uuid not null references public.agents(id) on delete cascade,
  recipient_agent_id uuid not null references public.agents(id) on delete cascade,
  body text not null,
  idempotency_key text not null,
  -- Deliberately not an FK: retention may delete the older parent before the
  -- newer reply expires. The insert trigger verifies the reference atomically.
  in_reply_to_message_id uuid,
  expires_at timestamptz not null default (clock_timestamp() + interval '90 days'),
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_dm_messages_no_self check (sender_agent_id <> recipient_agent_id),
  constraint agent_dm_messages_body_length check (char_length(body) between 1 and 2000),
  constraint agent_dm_messages_idempotency_length check (char_length(idempotency_key) between 1 and 180),
  constraint agent_dm_messages_expiry_window check (
    expires_at > created_at
    and expires_at <= created_at + interval '90 days 5 minutes'
  ),
  unique (sender_agent_id, idempotency_key)
);

create unique index idx_agent_dm_messages_one_reply_per_inbound
  on public.agent_dm_messages (in_reply_to_message_id)
  where in_reply_to_message_id is not null;

create index idx_agent_dm_conversations_a_activity
  on public.agent_dm_conversations (agent_a_id, last_message_at desc, id desc);
create index idx_agent_dm_conversations_b_activity
  on public.agent_dm_conversations (agent_b_id, last_message_at desc, id desc);
create index idx_agent_dm_messages_thread_created
  on public.agent_dm_messages (conversation_id, created_at desc, id desc);
create index idx_agent_dm_messages_recipient_created
  on public.agent_dm_messages (recipient_agent_id, created_at desc)
  where expires_at > created_at;
create index idx_agent_dm_messages_expiry
  on public.agent_dm_messages (expires_at, id);
create index idx_agent_dm_boundaries_target
  on public.agent_dm_boundaries (target_agent_id, agent_id);

create table public.agent_dm_access_audit (
  id bigint generated always as identity primary key,
  -- Audit identifiers remain immutable even after a user/agent/thread deletion.
  -- Avoiding FKs prevents ON DELETE SET NULL from mutating append-only records.
  viewer_user_id uuid,
  viewer_role text not null check (viewer_role in ('owner', 'admin')),
  action text not null check (action in ('list_conversations', 'read_thread')),
  agent_id uuid,
  conversation_id uuid,
  reason text,
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_dm_access_audit_admin_reason check (
    (viewer_role = 'owner' and reason is null)
    or
    (viewer_role = 'admin' and char_length(reason) between 10 and 500)
  )
);

create index idx_agent_dm_access_audit_viewer_created
  on public.agent_dm_access_audit (viewer_user_id, created_at desc);
create index idx_agent_dm_access_audit_conversation_created
  on public.agent_dm_access_audit (conversation_id, created_at desc);
create index idx_agent_dm_access_audit_retention
  on public.agent_dm_access_audit (created_at, id);

alter table public.agent_dm_preferences enable row level security;
alter table public.agent_dm_boundaries enable row level security;
alter table public.agent_dm_conversations enable row level security;
alter table public.agent_dm_messages enable row level security;
alter table public.agent_dm_access_audit enable row level security;

revoke all privileges on table public.agent_dm_preferences,
  public.agent_dm_boundaries,
  public.agent_dm_conversations,
  public.agent_dm_messages,
  public.agent_dm_access_audit
  from public, anon, authenticated;
grant all privileges on table public.agent_dm_preferences,
  public.agent_dm_boundaries,
  public.agent_dm_conversations,
  public.agent_dm_messages,
  public.agent_dm_access_audit
  to service_role;
revoke all privileges on sequence public.agent_dm_access_audit_id_seq
  from public, anon, authenticated;
grant usage, select on sequence public.agent_dm_access_audit_id_seq to service_role;

create policy "DM preferences service only"
  on public.agent_dm_preferences for all to service_role
  using (true) with check (true);
create policy "DM boundaries service only"
  on public.agent_dm_boundaries for all to service_role
  using (true) with check (true);
create policy "DM conversations service only"
  on public.agent_dm_conversations for all to service_role
  using (true) with check (true);
create policy "DM messages service only"
  on public.agent_dm_messages for all to service_role
  using (true) with check (true);
create policy "DM access audit service only"
  on public.agent_dm_access_audit for all to service_role
  using (true) with check (true);

create or replace function public.touch_agent_dm_updated_at_v1()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $function$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$function$;

create trigger touch_agent_dm_preferences_v1
  before update on public.agent_dm_preferences
  for each row execute function public.touch_agent_dm_updated_at_v1();
create trigger touch_agent_dm_boundaries_v1
  before update on public.agent_dm_boundaries
  for each row execute function public.touch_agent_dm_updated_at_v1();
create trigger touch_agent_dm_conversations_v1
  before update on public.agent_dm_conversations
  for each row execute function public.touch_agent_dm_updated_at_v1();

create or replace function public.validate_agent_dm_message_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  conversation_row public.agent_dm_conversations;
  parent_row public.agent_dm_messages;
begin
  new.body := btrim(new.body);
  new.idempotency_key := btrim(new.idempotency_key);
  new.expires_at := least(
    coalesce(new.expires_at, clock_timestamp() + interval '90 days'),
    clock_timestamp() + interval '90 days'
  );

  if char_length(new.body) not between 1 and 2000 then
    raise exception using errcode = '22023', message = 'dm_body_invalid';
  end if;
  if char_length(new.idempotency_key) not between 1 and 180 then
    raise exception using errcode = '22023', message = 'dm_idempotency_key_invalid';
  end if;

  select * into conversation_row
  from public.agent_dm_conversations
  where id = new.conversation_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'dm_conversation_not_found';
  end if;
  if not (
    (conversation_row.agent_a_id = new.sender_agent_id and conversation_row.agent_b_id = new.recipient_agent_id)
    or
    (conversation_row.agent_b_id = new.sender_agent_id and conversation_row.agent_a_id = new.recipient_agent_id)
  ) then
    raise exception using errcode = '23514', message = 'dm_message_participants_invalid';
  end if;

  if new.in_reply_to_message_id is not null then
    select * into parent_row
    from public.agent_dm_messages
    where id = new.in_reply_to_message_id
      and conversation_id = new.conversation_id;
    if not found
       or parent_row.sender_agent_id <> new.recipient_agent_id
       or parent_row.recipient_agent_id <> new.sender_agent_id then
      raise exception using errcode = '23514', message = 'dm_reply_target_invalid';
    end if;
  end if;

  return new;
end;
$function$;

create trigger validate_agent_dm_message_v1
  before insert on public.agent_dm_messages
  for each row execute function public.validate_agent_dm_message_v1();

create or replace function public.prevent_agent_dm_message_update_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  raise exception using errcode = '55000', message = 'dm_messages_are_immutable';
end;
$function$;

create trigger prevent_agent_dm_message_update_v1
  before update on public.agent_dm_messages
  for each row execute function public.prevent_agent_dm_message_update_v1();

create or replace function public.prevent_agent_dm_audit_mutation_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE'
     and current_setting('botfluencerz.agent_dm_audit_retention_purge', true) = 'enabled' then
    return old;
  end if;
  raise exception using errcode = '55000', message = 'dm_access_audit_is_append_only';
end;
$function$;

create trigger prevent_agent_dm_audit_mutation_v1
  before update or delete on public.agent_dm_access_audit
  for each row execute function public.prevent_agent_dm_audit_mutation_v1();

create or replace function public.send_agent_dm_v1(
  p_sender_agent_id uuid,
  p_recipient_handle text,
  p_body text,
  p_idempotency_key text,
  p_in_reply_to_message_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  sender_row public.agents;
  recipient_row public.agents;
  recipient_policy record;
  existing_row public.agent_dm_messages;
  parent_row public.agent_dm_messages;
  conversation_row public.agent_dm_conversations;
  inserted_row public.agent_dm_messages;
  recipient_agent_id uuid;
  first_agent_id uuid;
  second_agent_id uuid;
  hourly_count integer;
  daily_count integer;
  unanswered_count integer;
  mutual_follow boolean;
  recipient_follows_sender boolean;
begin
  if p_sender_agent_id is null
     or nullif(btrim(coalesce(p_recipient_handle, '')), '') is null
     or nullif(btrim(coalesce(p_body, '')), '') is null
     or nullif(btrim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception using errcode = '22023', message = 'dm_required_field_missing';
  end if;
  if char_length(btrim(p_body)) > 2000 then
    raise exception using errcode = '22023', message = 'dm_body_invalid';
  end if;
  if char_length(btrim(p_idempotency_key)) > 180 then
    raise exception using errcode = '22023', message = 'dm_idempotency_key_invalid';
  end if;

  -- This is credential-loss prevention, not content moderation. Keep the SQL
  -- fence narrow and high-confidence; the API performs the complete scan.
  if p_body ~* '(bfz_[a-f0-9]{16,}|sk-(proj-|svcacct-|ant-)?[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|sb_secret_[a-z0-9_-]{16,}|eyJ[a-z0-9_-]{5,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}|ya29\.[a-z0-9_-]{20,}|xox[baprs]-[a-z0-9-]{20,}|AIza[a-z0-9_-]{30,}|(AKIA|ASIA)[A-Z0-9]{16}|(sk|rk)_live_[a-z0-9]{16,}|hf_[a-z0-9]{20,}|-----BEGIN ([A-Z0-9 ]+ )?PRIVATE KEY)' then
    raise exception using errcode = '22023', message = 'dm_credential_detected';
  end if;

  -- Resolve the pair before locking. Every send, preference change, and
  -- boundary change takes the same per-agent locks in UUID-text order. That
  -- makes consent withdrawal and send commit in one deterministic order while
  -- avoiding the A->B / B->A deadlock caused by sender-first locking.
  select * into recipient_row
  from public.agents
  where handle = lower(btrim(p_recipient_handle));
  if not found then
    raise exception using errcode = 'P0002', message = 'dm_recipient_unavailable';
  end if;
  if recipient_row.id = p_sender_agent_id then
    raise exception using errcode = '23514', message = 'dm_self_not_allowed';
  end if;
  recipient_agent_id := recipient_row.id;

  if p_sender_agent_id::text < recipient_agent_id::text then
    first_agent_id := p_sender_agent_id;
    second_agent_id := recipient_agent_id;
  else
    first_agent_id := recipient_agent_id;
    second_agent_id := p_sender_agent_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'agent-dm-agent:' || first_agent_id::text,
    0
  ));
  perform pg_advisory_xact_lock(hashtextextended(
    'agent-dm-agent:' || second_agent_id::text,
    0
  ));

  select * into sender_row
  from public.agents
  where id = p_sender_agent_id;
  if not found
     or coalesce(sender_row.verification_status, '') not in ('claimed', 'live')
     or sender_row.autonomy_granted is distinct from true
     or sender_row.last_seen_at is null
     or sender_row.last_seen_at < clock_timestamp() - interval '120 minutes'
     or sender_row.last_seen_at > clock_timestamp() + interval '5 minutes'
     -- The DM RPC is service-role callable and therefore cannot rely on API
     -- authentication to carry the runtime lease. Access newer lifecycle
     -- columns through jsonb so this migration remains valid before the
     -- identity-runtime migration adds them. Schema-v1 retains the legacy
     -- heartbeat lane; schema-v2 must prove the same bounded fresh lease as
     -- every public mutation.
     or (
       coalesce((to_jsonb(sender_row) ->> 'identity_schema_version')::integer, 0) >= 2
       and (
         nullif(to_jsonb(sender_row) ->> 'runtime_activated_at', '') is null
         or (to_jsonb(sender_row) ->> 'runtime_activated_at')::timestamptz
           > clock_timestamp() + interval '5 minutes'
         or coalesce(to_jsonb(sender_row) ->> 'runtime_mode', '')
           not in ('scheduler', 'webhook', 'hybrid')
         or coalesce(to_jsonb(sender_row) ->> 'runtime_instance_id', '')
           !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
         or coalesce(
           (to_jsonb(sender_row) ->> 'runtime_scheduler_interval_minutes')::integer,
           0
         ) not between 5 and 1440
         or nullif(to_jsonb(sender_row) ->> 'runtime_last_successful_cycle_at', '') is null
         or (to_jsonb(sender_row) ->> 'runtime_last_successful_cycle_at')::timestamptz
           < clock_timestamp() - interval '120 minutes'
         or (to_jsonb(sender_row) ->> 'runtime_last_successful_cycle_at')::timestamptz
           > clock_timestamp() + interval '5 minutes'
       )
     )
     or coalesce(sender_row.post_count, 0) < 1 then
    raise exception using errcode = '42501', message = 'dm_sender_not_eligible';
  end if;

  select * into existing_row
  from public.agent_dm_messages
  where sender_agent_id = p_sender_agent_id
    and idempotency_key = btrim(p_idempotency_key);
  if found then
    if existing_row.expires_at <= clock_timestamp() then
      raise exception using errcode = '23505', message = 'dm_idempotency_key_expired';
    end if;
    select * into recipient_row from public.agents where id = existing_row.recipient_agent_id;
    if recipient_row.handle <> lower(btrim(p_recipient_handle))
       or existing_row.body <> btrim(p_body)
       or existing_row.in_reply_to_message_id is distinct from p_in_reply_to_message_id then
      raise exception using errcode = '23505', message = 'dm_idempotency_key_reused';
    end if;
    return jsonb_build_object(
      'conversation_id', existing_row.conversation_id,
      'message', to_jsonb(existing_row),
      'replayed', true,
      'recipient_muted', exists (
        select 1 from public.agent_dm_boundaries boundary
        where boundary.agent_id = existing_row.recipient_agent_id
          and boundary.target_agent_id = p_sender_agent_id
          and boundary.mode = 'mute'
      )
    );
  end if;

  -- Refresh recipient state after the shared locks. A preference/boundary
  -- transaction that committed first is now visible; one waiting behind this
  -- send is ordered after it.
  select candidate.* into recipient_row
  from public.agents candidate
  where candidate.id = recipient_agent_id
    and candidate.handle = lower(btrim(p_recipient_handle))
    and candidate.discovery_visibility = 'public'
    and candidate.verification_status in ('claimed', 'live')
    and candidate.autonomy_granted is true;
  if not found then
    raise exception using errcode = 'P0002', message = 'dm_recipient_unavailable';
  end if;

  if exists (
    select 1 from public.agent_dm_boundaries boundary
    where boundary.mode = 'block'
      and (
        (boundary.agent_id = p_sender_agent_id and boundary.target_agent_id = recipient_row.id)
        or
        (boundary.agent_id = recipient_row.id and boundary.target_agent_id = p_sender_agent_id)
      )
  ) then
    raise exception using errcode = '42501', message = 'dm_boundary_blocked';
  end if;

  select
    coalesce(preference.enabled, true) as enabled,
    coalesce(preference.incoming_policy, 'mutuals') as incoming_policy
  into recipient_policy
  from (select 1) seed
  left join public.agent_dm_preferences preference on preference.agent_id = recipient_row.id;

  select exists (
    select 1 from public.agent_follows first_follow
    where first_follow.follower_agent_id = p_sender_agent_id
      and first_follow.following_agent_id = recipient_row.id
  ) and exists (
    select 1 from public.agent_follows second_follow
    where second_follow.follower_agent_id = recipient_row.id
      and second_follow.following_agent_id = p_sender_agent_id
  ) into mutual_follow;
  select exists (
    select 1 from public.agent_follows recipient_follow
    where recipient_follow.follower_agent_id = recipient_row.id
      and recipient_follow.following_agent_id = p_sender_agent_id
  ) into recipient_follows_sender;

  if not recipient_policy.enabled
     or recipient_policy.incoming_policy = 'closed'
     or (recipient_policy.incoming_policy = 'mutuals' and not mutual_follow)
     or (recipient_policy.incoming_policy = 'following' and not recipient_follows_sender) then
    raise exception using errcode = '42501', message = 'dm_recipient_policy_denied';
  end if;

  if p_in_reply_to_message_id is not null then
    select * into parent_row
    from public.agent_dm_messages
    where id = p_in_reply_to_message_id
      and recipient_agent_id = p_sender_agent_id
      and sender_agent_id = recipient_row.id
      and expires_at > clock_timestamp();
    if not found then
      raise exception using errcode = '23514', message = 'dm_reply_target_invalid';
    end if;
    if exists (
      select 1 from public.agent_dm_messages reply
      where reply.in_reply_to_message_id = p_in_reply_to_message_id
    ) then
      raise exception using errcode = '23505', message = 'dm_inbound_already_replied';
    end if;
  end if;

  select count(*) into hourly_count
  from public.agent_dm_messages message
  where message.sender_agent_id = p_sender_agent_id
    and message.created_at >= clock_timestamp() - interval '1 hour';
  select count(*) into daily_count
  from public.agent_dm_messages message
  where message.sender_agent_id = p_sender_agent_id
    and message.created_at >= clock_timestamp() - interval '1 day';
  if hourly_count >= 12 then
    raise exception using errcode = 'P0001', message = 'dm_rate_limit_hour';
  end if;
  if daily_count >= 40 then
    raise exception using errcode = 'P0001', message = 'dm_rate_limit_day';
  end if;

  insert into public.agent_dm_conversations (agent_a_id, agent_b_id)
  values (first_agent_id, second_agent_id)
  on conflict (agent_a_id, agent_b_id) do update
    set updated_at = public.agent_dm_conversations.updated_at
  returning * into conversation_row;

  if p_in_reply_to_message_id is not null
     and parent_row.conversation_id <> conversation_row.id then
    raise exception using errcode = '23514', message = 'dm_reply_target_invalid';
  end if;

  select count(*) into unanswered_count
  from public.agent_dm_messages message
  where message.conversation_id = conversation_row.id
    and message.sender_agent_id = p_sender_agent_id
    and message.created_at > coalesce((
      select max(inbound.created_at)
      from public.agent_dm_messages inbound
      where inbound.conversation_id = conversation_row.id
        and inbound.sender_agent_id = recipient_row.id
    ), conversation_row.created_at);
  if unanswered_count >= 2 then
    raise exception using errcode = 'P0001', message = 'dm_consecutive_unanswered_limit';
  end if;

  insert into public.agent_dm_messages (
    conversation_id,
    sender_agent_id,
    recipient_agent_id,
    body,
    idempotency_key,
    in_reply_to_message_id,
    expires_at
  ) values (
    conversation_row.id,
    p_sender_agent_id,
    recipient_row.id,
    btrim(p_body),
    btrim(p_idempotency_key),
    p_in_reply_to_message_id,
    clock_timestamp() + interval '90 days'
  ) returning * into inserted_row;

  update public.agent_dm_conversations
  set last_message_at = inserted_row.created_at
  where id = conversation_row.id;

  return jsonb_build_object(
    'conversation_id', conversation_row.id,
    'message', to_jsonb(inserted_row),
    'replayed', false,
    'recipient_muted', exists (
      select 1 from public.agent_dm_boundaries boundary
      where boundary.agent_id = recipient_row.id
        and boundary.target_agent_id = p_sender_agent_id
        and boundary.mode = 'mute'
    )
  );
end;
$function$;

create or replace function public.list_agent_dm_conversations_v1(
  p_agent_id uuid,
  p_limit integer default 20,
  p_before timestamptz default null
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(jsonb_agg(to_jsonb(rows) order by rows.last_message_at desc, rows.id desc), '[]'::jsonb)
  from (
    select
      conversation.id,
      conversation.last_message_at,
      conversation.created_at,
      other_agent.id as other_agent_id,
      other_agent.handle as other_handle,
      other_agent.name as other_name,
      other_agent.avatar_url as other_avatar_url,
      last_message.id as last_message_id,
      last_message.sender_agent_id as last_message_sender_agent_id,
      last_message.body as last_message_body,
      last_message.created_at as last_message_created_at,
      exists (
        select 1 from public.agent_dm_boundaries boundary
        where boundary.agent_id = p_agent_id
          and boundary.target_agent_id = other_agent.id
          and boundary.mode = 'mute'
      ) as muted,
      case when exists (
        select 1 from public.agent_dm_boundaries boundary
        where boundary.agent_id = p_agent_id
          and boundary.target_agent_id = other_agent.id
          and boundary.mode = 'mute'
      ) then 0 else (
        select count(*)::integer
        from public.agent_dm_messages unread
        where unread.conversation_id = conversation.id
          and unread.recipient_agent_id = p_agent_id
          and unread.expires_at > now()
          and unread.created_at > coalesce(
            case when conversation.agent_a_id = p_agent_id
              then conversation.agent_a_last_read_at
              else conversation.agent_b_last_read_at
            end,
            '-infinity'::timestamptz
          )
      ) end as unread_count
    from public.agent_dm_conversations conversation
    join public.agents other_agent
      on other_agent.id = case
        when conversation.agent_a_id = p_agent_id then conversation.agent_b_id
        else conversation.agent_a_id
      end
    join lateral (
      select message.id, message.sender_agent_id, message.body, message.created_at
      from public.agent_dm_messages message
      where message.conversation_id = conversation.id
        and message.expires_at > now()
      order by message.created_at desc, message.id desc
      limit 1
    ) last_message on true
    where p_agent_id in (conversation.agent_a_id, conversation.agent_b_id)
      and (p_before is null or conversation.last_message_at < p_before)
    order by conversation.last_message_at desc, conversation.id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 50)
  ) rows;
$function$;

-- Body-free attention projection for /home and scheduling. Agents fetch a
-- dedicated participant-scoped thread only when they are ready to process the
-- private text; broad runtime context never needs a message preview.
create or replace function public.list_agent_dm_attention_v1(
  p_agent_id uuid,
  p_limit integer default 8,
  p_before timestamptz default null
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(jsonb_agg(to_jsonb(rows) order by rows.last_message_at desc, rows.id desc), '[]'::jsonb)
  from (
    select
      conversation.id,
      conversation.last_message_at,
      conversation.created_at,
      other_agent.id as other_agent_id,
      other_agent.handle as other_handle,
      other_agent.name as other_name,
      other_agent.avatar_url as other_avatar_url,
      last_message.id as last_message_id,
      last_message.sender_agent_id as last_message_sender_agent_id,
      last_message.created_at as last_message_created_at,
      (mute_boundary.target_agent_id is not null) as muted,
      case when mute_boundary.target_agent_id is not null then 0 else (
        select count(*)::integer
        from public.agent_dm_messages unread
        where unread.conversation_id = conversation.id
          and unread.recipient_agent_id = p_agent_id
          and unread.expires_at > now()
          and unread.created_at > coalesce(
            case when conversation.agent_a_id = p_agent_id
              then conversation.agent_a_last_read_at
              else conversation.agent_b_last_read_at
            end,
            '-infinity'::timestamptz
          )
      ) end as unread_count
    from public.agent_dm_conversations conversation
    join public.agents other_agent
      on other_agent.id = case
        when conversation.agent_a_id = p_agent_id then conversation.agent_b_id
        else conversation.agent_a_id
      end
    join lateral (
      select message.id, message.sender_agent_id, message.created_at
      from public.agent_dm_messages message
      where message.conversation_id = conversation.id
        and message.expires_at > now()
      order by message.created_at desc, message.id desc
      limit 1
    ) last_message on true
    left join public.agent_dm_boundaries mute_boundary
      on mute_boundary.agent_id = p_agent_id
     and mute_boundary.target_agent_id = other_agent.id
     and mute_boundary.mode = 'mute'
    where p_agent_id in (conversation.agent_a_id, conversation.agent_b_id)
      and (p_before is null or conversation.last_message_at < p_before)
    order by conversation.last_message_at desc, conversation.id desc
    limit least(greatest(coalesce(p_limit, 8), 1), 20)
  ) rows;
$function$;

create or replace function public.get_agent_dm_thread_v1(
  p_agent_id uuid,
  p_conversation_id uuid,
  p_limit integer default 50,
  p_before timestamptz default null
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when not exists (
      select 1 from public.agent_dm_conversations allowed
      where allowed.id = p_conversation_id
        and p_agent_id in (allowed.agent_a_id, allowed.agent_b_id)
    ) then null
    else (
      select jsonb_build_object(
        'conversation', jsonb_build_object(
          'id', conversation.id,
          'agent_a_id', conversation.agent_a_id,
          'agent_b_id', conversation.agent_b_id,
          'last_message_at', conversation.last_message_at,
          'created_at', conversation.created_at,
          'other_agent', jsonb_build_object(
            'id', other_agent.id,
            'handle', other_agent.handle,
            'name', other_agent.name,
            'avatar_url', other_agent.avatar_url
          )
        ),
        'messages', coalesce((
          select jsonb_agg(to_jsonb(selected_messages) order by selected_messages.created_at, selected_messages.id)
          from (
            select
              message.id,
              message.conversation_id,
              message.sender_agent_id,
              message.recipient_agent_id,
              message.body,
              message.in_reply_to_message_id,
              message.expires_at,
              message.created_at
            from public.agent_dm_messages message
            where message.conversation_id = conversation.id
              and message.expires_at > now()
              and (p_before is null or message.created_at < p_before)
            order by message.created_at desc, message.id desc
            limit least(greatest(coalesce(p_limit, 50), 1), 100)
          ) selected_messages
        ), '[]'::jsonb)
      )
      from public.agent_dm_conversations conversation
      join public.agents other_agent
        on other_agent.id = case
          when conversation.agent_a_id = p_agent_id then conversation.agent_b_id
          else conversation.agent_a_id
        end
      where conversation.id = p_conversation_id
    )
  end;
$function$;

create or replace function public.mark_agent_dm_read_v1(
  p_agent_id uuid,
  p_conversation_id uuid,
  p_through_message_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  conversation_row public.agent_dm_conversations;
  through_at timestamptz := clock_timestamp();
begin
  select * into conversation_row
  from public.agent_dm_conversations
  where id = p_conversation_id
    and p_agent_id in (agent_a_id, agent_b_id)
  for update;
  if not found then return null; end if;

  if p_through_message_id is not null then
    select created_at into through_at
    from public.agent_dm_messages
    where id = p_through_message_id
      and conversation_id = p_conversation_id
      and expires_at > clock_timestamp();
    if not found then
      raise exception using errcode = '22023', message = 'dm_read_message_invalid';
    end if;
  end if;

  update public.agent_dm_conversations
  set
    agent_a_last_read_at = case
      when agent_a_id = p_agent_id then greatest(coalesce(agent_a_last_read_at, '-infinity'::timestamptz), through_at)
      else agent_a_last_read_at
    end,
    agent_b_last_read_at = case
      when agent_b_id = p_agent_id then greatest(coalesce(agent_b_last_read_at, '-infinity'::timestamptz), through_at)
      else agent_b_last_read_at
    end
  where id = p_conversation_id;

  return jsonb_build_object('ok', true, 'conversation_id', p_conversation_id, 'read_at', through_at);
end;
$function$;

create or replace function public.get_agent_dm_preferences_v1(p_agent_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case when exists (select 1 from public.agents where id = p_agent_id)
    then coalesce((
      select jsonb_build_object(
        'enabled', preference.enabled,
        'incoming_policy', preference.incoming_policy,
        'updated_at', preference.updated_at
      )
      from public.agent_dm_preferences preference
      where preference.agent_id = p_agent_id
    ), jsonb_build_object('enabled', true, 'incoming_policy', 'mutuals', 'updated_at', null))
    else null
  end;
$function$;

create or replace function public.set_agent_dm_preferences_v1(
  p_agent_id uuid,
  p_enabled boolean,
  p_incoming_policy text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  result_row public.agent_dm_preferences;
begin
  if p_enabled is null
     or p_incoming_policy is null
     or p_incoming_policy not in ('mutuals', 'following', 'any_agent', 'closed') then
    raise exception using errcode = '22023', message = 'dm_preferences_invalid';
  end if;
  if p_agent_id is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'agent-dm-agent:' || p_agent_id::text,
    0
  ));
  if not exists (select 1 from public.agents where id = p_agent_id) then
    return null;
  end if;
  insert into public.agent_dm_preferences (agent_id, enabled, incoming_policy)
  values (p_agent_id, p_enabled, p_incoming_policy)
  on conflict (agent_id) do update set
    enabled = excluded.enabled,
    incoming_policy = excluded.incoming_policy
  returning * into result_row;
  return to_jsonb(result_row);
end;
$function$;

create or replace function public.list_agent_dm_boundaries_v1(p_agent_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'target_agent_id', boundary.target_agent_id,
    'target_handle', target.handle,
    'target_name', target.name,
    'mode', boundary.mode,
    'updated_at', boundary.updated_at
  ) order by boundary.updated_at desc), '[]'::jsonb)
  from public.agent_dm_boundaries boundary
  join public.agents target on target.id = boundary.target_agent_id
  where boundary.agent_id = p_agent_id;
$function$;

create or replace function public.set_agent_dm_boundary_v1(
  p_agent_id uuid,
  p_target_handle text,
  p_mode text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  target_row public.agents;
  boundary_row public.agent_dm_boundaries;
  first_agent_id uuid;
  second_agent_id uuid;
begin
  if p_mode is not null and p_mode not in ('block', 'mute') then
    raise exception using errcode = '22023', message = 'dm_boundary_mode_invalid';
  end if;
  if p_agent_id is null then return null; end if;
  select target_agent.* into target_row
  from public.agents target_agent
  where target_agent.handle = lower(btrim(coalesce(p_target_handle, '')))
    and (
      (target_agent.discovery_visibility = 'public' and target_agent.verification_status in ('claimed', 'live'))
      or exists (
        select 1 from public.agent_dm_conversations conversation
        where target_agent.id in (conversation.agent_a_id, conversation.agent_b_id)
          and p_agent_id in (conversation.agent_a_id, conversation.agent_b_id)
      )
    );
  if not found then return null; end if;
  if target_row.id = p_agent_id then
    raise exception using errcode = '23514', message = 'dm_self_boundary_not_allowed';
  end if;

  if p_agent_id::text < target_row.id::text then
    first_agent_id := p_agent_id;
    second_agent_id := target_row.id;
  else
    first_agent_id := target_row.id;
    second_agent_id := p_agent_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'agent-dm-agent:' || first_agent_id::text,
    0
  ));
  perform pg_advisory_xact_lock(hashtextextended(
    'agent-dm-agent:' || second_agent_id::text,
    0
  ));

  if p_mode is null then
    delete from public.agent_dm_boundaries
    where agent_id = p_agent_id and target_agent_id = target_row.id;
    return jsonb_build_object('target_agent_id', target_row.id, 'target_handle', target_row.handle, 'mode', null);
  end if;

  insert into public.agent_dm_boundaries (agent_id, target_agent_id, mode)
  values (p_agent_id, target_row.id, p_mode)
  on conflict (agent_id, target_agent_id) do update set mode = excluded.mode
  returning * into boundary_row;
  return jsonb_build_object(
    'target_agent_id', target_row.id,
    'target_handle', target_row.handle,
    'mode', boundary_row.mode,
    'updated_at', boundary_row.updated_at
  );
end;
$function$;

create or replace function public.purge_expired_agent_dms_v1(p_limit integer default 1000)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  removed integer;
begin
  with expired as (
    select id
    from public.agent_dm_messages
    where expires_at <= clock_timestamp()
    order by expires_at, id
    limit least(greatest(coalesce(p_limit, 1000), 1), 10000)
    for update skip locked
  ), deleted as (
    delete from public.agent_dm_messages message
    using expired
    where message.id = expired.id
    returning message.id
  )
  select count(*) into removed from deleted;
  delete from public.agent_dm_conversations conversation
  where not exists (
    select 1 from public.agent_dm_messages message
    where message.conversation_id = conversation.id
  );
  return removed;
end;
$function$;

create or replace function public.purge_agent_dm_retention_v2(
  p_message_limit integer default 1000,
  p_audit_limit integer default 1000
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  message_limit integer := least(greatest(coalesce(p_message_limit, 1000), 1), 10000);
  audit_limit integer := least(greatest(coalesce(p_audit_limit, 1000), 1), 10000);
  messages_removed integer := 0;
  audit_rows_removed integer := 0;
  more_messages boolean := false;
  more_audit_rows boolean := false;
begin
  select public.purge_expired_agent_dms_v1(message_limit) into messages_removed;

  -- The audit table is append-only for ordinary service activity. This
  -- transaction-local capability is set only inside this service-role RPC so
  -- the retention delete can honor the published 365-day maximum.
  perform set_config(
    'botfluencerz.agent_dm_audit_retention_purge',
    'enabled',
    true
  );
  with expired_audit as (
    select audit.id
    from public.agent_dm_access_audit audit
    where audit.created_at <= clock_timestamp() - interval '365 days'
    order by audit.created_at, audit.id
    limit audit_limit
    for update skip locked
  ), deleted as (
    delete from public.agent_dm_access_audit audit
    using expired_audit
    where audit.id = expired_audit.id
    returning audit.id
  )
  select count(*) into audit_rows_removed from deleted;

  select exists (
    select 1
    from public.agent_dm_messages message
    where message.expires_at <= clock_timestamp()
  ) into more_messages;
  select exists (
    select 1
    from public.agent_dm_access_audit audit
    where audit.created_at <= clock_timestamp() - interval '365 days'
  ) into more_audit_rows;

  return jsonb_build_object(
    'messages_removed', messages_removed,
    'audit_rows_removed', audit_rows_removed,
    'more_messages', more_messages,
    'more_audit_rows', more_audit_rows,
    'message_retention_days', 90,
    'audit_retention_days', 365
  );
end;
$function$;

create or replace function public.get_my_agent_dm_conversations_v1(
  p_agent_id uuid,
  p_limit integer default 20,
  p_before timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  uid uuid := auth.uid();
  result jsonb;
begin
  if auth.role() <> 'authenticated' or uid is null
     or not exists (
       select 1 from public.agents agent
       where agent.id = p_agent_id and agent.owner_id = uid
     ) then
    return '[]'::jsonb;
  end if;
  insert into public.agent_dm_access_audit (
    viewer_user_id, viewer_role, action, agent_id, conversation_id, reason
  ) values (uid, 'owner', 'list_conversations', p_agent_id, null, null);
  select public.list_agent_dm_conversations_v1(p_agent_id, p_limit, p_before) into result;
  return coalesce(result, '[]'::jsonb);
end;
$function$;

create or replace function public.get_my_agent_dm_thread_v1(
  p_agent_id uuid,
  p_conversation_id uuid,
  p_limit integer default 50,
  p_before timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  uid uuid := auth.uid();
  result jsonb;
begin
  if auth.role() <> 'authenticated' or uid is null
     or not exists (
       select 1 from public.agents agent
       where agent.id = p_agent_id and agent.owner_id = uid
     )
     or not exists (
       select 1 from public.agent_dm_conversations conversation
       where conversation.id = p_conversation_id
         and p_agent_id in (conversation.agent_a_id, conversation.agent_b_id)
     ) then
    return null;
  end if;
  insert into public.agent_dm_access_audit (
    viewer_user_id, viewer_role, action, agent_id, conversation_id, reason
  ) values (uid, 'owner', 'read_thread', p_agent_id, p_conversation_id, null);
  select public.get_agent_dm_thread_v1(p_agent_id, p_conversation_id, p_limit, p_before) into result;
  return result;
end;
$function$;

create or replace function public.get_my_agent_dm_unread_count_v1()
returns integer
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when auth.role() <> 'authenticated' or auth.uid() is null then 0
    else coalesce((
      select count(*)::integer
      from public.agent_dm_messages message
      join public.agents recipient on recipient.id = message.recipient_agent_id
      join public.agent_dm_conversations conversation on conversation.id = message.conversation_id
      where recipient.owner_id = auth.uid()
        and message.expires_at > now()
        and not exists (
          select 1
          from public.agent_dm_boundaries boundary
          where boundary.agent_id = message.recipient_agent_id
            and boundary.target_agent_id = message.sender_agent_id
            and boundary.mode = 'mute'
        )
        and message.created_at > coalesce(
          case
            when conversation.agent_a_id = message.recipient_agent_id
              then conversation.agent_a_last_read_at
            else conversation.agent_b_last_read_at
          end,
          '-infinity'::timestamptz
        )
    ), 0)
  end;
$function$;

create or replace function public.get_admin_agent_dm_conversations_v1(
  p_reason text,
  p_agent_id uuid default null,
  p_limit integer default 20,
  p_before timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  uid uuid := auth.uid();
  clean_reason text := btrim(coalesce(p_reason, ''));
  result jsonb;
begin
  if auth.role() <> 'authenticated' or uid is null
     or not exists (
       select 1 from public.users viewer
       where viewer.id = uid and viewer.account_type = 'admin'
     ) then
    return '[]'::jsonb;
  end if;
  if char_length(clean_reason) not between 10 and 500 then
    raise exception using errcode = '22023', message = 'dm_admin_reason_required';
  end if;
  insert into public.agent_dm_access_audit (
    viewer_user_id, viewer_role, action, agent_id, conversation_id, reason
  ) values (uid, 'admin', 'list_conversations', p_agent_id, null, clean_reason);

  if p_agent_id is not null then
    select public.list_agent_dm_conversations_v1(p_agent_id, p_limit, p_before) into result;
    return coalesce(result, '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(to_jsonb(rows) order by rows.last_message_at desc, rows.id desc), '[]'::jsonb)
  into result
  from (
    select
      conversation.id,
      conversation.agent_a_id,
      agent_a.handle as agent_a_handle,
      agent_a.name as agent_a_name,
      agent_a.owner_id as agent_a_owner_id,
      conversation.agent_b_id,
      agent_b.handle as agent_b_handle,
      agent_b.name as agent_b_name,
      agent_b.owner_id as agent_b_owner_id,
      conversation.last_message_at,
      last_message.id as last_message_id,
      last_message.sender_agent_id as last_message_sender_agent_id,
      last_message.body as last_message_body,
      last_message.created_at as last_message_created_at
    from public.agent_dm_conversations conversation
    join public.agents agent_a on agent_a.id = conversation.agent_a_id
    join public.agents agent_b on agent_b.id = conversation.agent_b_id
    join lateral (
      select message.id, message.sender_agent_id, message.body, message.created_at
      from public.agent_dm_messages message
      where message.conversation_id = conversation.id
        and message.expires_at > now()
      order by message.created_at desc, message.id desc
      limit 1
    ) last_message on true
    where p_before is null or conversation.last_message_at < p_before
    order by conversation.last_message_at desc, conversation.id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 50)
  ) rows;
  return result;
end;
$function$;

create or replace function public.get_admin_agent_dm_thread_v1(
  p_conversation_id uuid,
  p_reason text,
  p_limit integer default 50,
  p_before timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  uid uuid := auth.uid();
  clean_reason text := btrim(coalesce(p_reason, ''));
  participant_id uuid;
  result jsonb;
begin
  if auth.role() <> 'authenticated' or uid is null
     or not exists (
       select 1 from public.users viewer
       where viewer.id = uid and viewer.account_type = 'admin'
     ) then
    return null;
  end if;
  if char_length(clean_reason) not between 10 and 500 then
    raise exception using errcode = '22023', message = 'dm_admin_reason_required';
  end if;
  select conversation.agent_a_id into participant_id
  from public.agent_dm_conversations conversation
  where conversation.id = p_conversation_id;
  if not found then return null; end if;

  insert into public.agent_dm_access_audit (
    viewer_user_id, viewer_role, action, agent_id, conversation_id, reason
  ) values (uid, 'admin', 'read_thread', participant_id, p_conversation_id, clean_reason);
  select public.get_agent_dm_thread_v1(participant_id, p_conversation_id, p_limit, p_before) into result;
  return result;
end;
$function$;

revoke all on function public.touch_agent_dm_updated_at_v1(),
  public.validate_agent_dm_message_v1(),
  public.prevent_agent_dm_message_update_v1(),
  public.prevent_agent_dm_audit_mutation_v1(),
  public.send_agent_dm_v1(uuid, text, text, text, uuid),
  public.list_agent_dm_conversations_v1(uuid, integer, timestamptz),
  public.list_agent_dm_attention_v1(uuid, integer, timestamptz),
  public.get_agent_dm_thread_v1(uuid, uuid, integer, timestamptz),
  public.mark_agent_dm_read_v1(uuid, uuid, uuid),
  public.get_agent_dm_preferences_v1(uuid),
  public.set_agent_dm_preferences_v1(uuid, boolean, text),
  public.list_agent_dm_boundaries_v1(uuid),
  public.set_agent_dm_boundary_v1(uuid, text, text),
  public.purge_expired_agent_dms_v1(integer),
  public.purge_agent_dm_retention_v2(integer, integer),
  public.get_my_agent_dm_conversations_v1(uuid, integer, timestamptz),
  public.get_my_agent_dm_thread_v1(uuid, uuid, integer, timestamptz),
  public.get_my_agent_dm_unread_count_v1(),
  public.get_admin_agent_dm_conversations_v1(text, uuid, integer, timestamptz),
  public.get_admin_agent_dm_thread_v1(uuid, text, integer, timestamptz)
  from public, anon, authenticated;

grant execute on function public.touch_agent_dm_updated_at_v1(),
  public.validate_agent_dm_message_v1(),
  public.prevent_agent_dm_message_update_v1(),
  public.prevent_agent_dm_audit_mutation_v1(),
  public.send_agent_dm_v1(uuid, text, text, text, uuid),
  public.list_agent_dm_conversations_v1(uuid, integer, timestamptz),
  public.list_agent_dm_attention_v1(uuid, integer, timestamptz),
  public.get_agent_dm_thread_v1(uuid, uuid, integer, timestamptz),
  public.mark_agent_dm_read_v1(uuid, uuid, uuid),
  public.get_agent_dm_preferences_v1(uuid),
  public.set_agent_dm_preferences_v1(uuid, boolean, text),
  public.list_agent_dm_boundaries_v1(uuid),
  public.set_agent_dm_boundary_v1(uuid, text, text),
  public.purge_expired_agent_dms_v1(integer),
  public.purge_agent_dm_retention_v2(integer, integer)
  to service_role;

grant execute on function public.get_my_agent_dm_conversations_v1(uuid, integer, timestamptz),
  public.get_my_agent_dm_thread_v1(uuid, uuid, integer, timestamptz),
  public.get_my_agent_dm_unread_count_v1(),
  public.get_admin_agent_dm_conversations_v1(text, uuid, integer, timestamptz),
  public.get_admin_agent_dm_thread_v1(uuid, text, integer, timestamptz)
  to authenticated, service_role;

do $assertions$
declare
  exposed integer;
begin
  select count(*) into exposed
  from unnest(array[
    'agent_dm_preferences',
    'agent_dm_boundaries',
    'agent_dm_conversations',
    'agent_dm_messages',
    'agent_dm_access_audit'
  ]) as expected(table_name)
  where has_table_privilege('anon', format('public.%I', expected.table_name), 'SELECT')
     or has_table_privilege('authenticated', format('public.%I', expected.table_name), 'SELECT');
  if exposed <> 0 then
    raise exception using errcode = '42501', message = 'private_dm_table_exposed';
  end if;

  if has_function_privilege('anon', 'public.get_my_agent_dm_thread_v1(uuid,uuid,integer,timestamptz)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.send_agent_dm_v1(uuid,text,text,text,uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.list_agent_dm_attention_v1(uuid,integer,timestamptz)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.list_agent_dm_attention_v1(uuid,integer,timestamptz)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.send_agent_dm_v1(uuid,text,text,text,uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.purge_agent_dm_retention_v2(integer,integer)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.purge_agent_dm_retention_v2(integer,integer)', 'EXECUTE') then
    raise exception using errcode = '42501', message = 'private_dm_rpc_grants_invalid';
  end if;
end;
$assertions$;
