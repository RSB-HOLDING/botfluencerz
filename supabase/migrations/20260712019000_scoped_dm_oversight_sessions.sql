-- Scope administrator DM oversight to one agent and a short-lived, user-bound
-- session. The reason never travels in a URL, conversation indexes never return
-- bodies, and opening a transcript remains a separate audited action.

create table public.agent_dm_oversight_sessions (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid not null,
  agent_id uuid not null references public.agents(id) on delete cascade,
  reason text not null check (char_length(reason) between 10 and 500),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp() + interval '20 minutes'),
  constraint agent_dm_oversight_session_window check (
    expires_at > created_at
    and expires_at <= created_at + interval '30 minutes'
  )
);

create index idx_agent_dm_oversight_sessions_admin_expiry
  on public.agent_dm_oversight_sessions (admin_user_id, expires_at desc);
create index idx_agent_dm_oversight_sessions_retention
  on public.agent_dm_oversight_sessions (created_at, id);

alter table public.agent_dm_oversight_sessions enable row level security;
revoke all privileges on table public.agent_dm_oversight_sessions
  from public, anon, authenticated;
grant all privileges on table public.agent_dm_oversight_sessions to service_role;
create policy "DM oversight sessions service only"
  on public.agent_dm_oversight_sessions for all to service_role
  using (true) with check (true);

alter table public.agent_dm_access_audit
  add column if not exists oversight_session_id uuid;
create index if not exists idx_agent_dm_access_audit_oversight_session
  on public.agent_dm_access_audit (oversight_session_id, created_at desc);

create or replace function public.create_admin_agent_dm_oversight_session_v1(
  p_agent_handle text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  uid uuid := auth.uid();
  clean_reason text := btrim(coalesce(p_reason, ''));
  target public.agents;
  created public.agent_dm_oversight_sessions;
begin
  if auth.role() <> 'authenticated' or uid is null
     or not exists (
       select 1 from public.users viewer
       where viewer.id = uid and viewer.account_type = 'admin'
     ) then
    raise exception using errcode = '42501', message = 'dm_admin_oversight_forbidden';
  end if;
  if char_length(clean_reason) not between 10 and 500 then
    raise exception using errcode = '22023', message = 'dm_admin_reason_required';
  end if;

  select agent.* into target
  from public.agents agent
  where agent.handle = lower(btrim(coalesce(p_agent_handle, '')));
  if not found then
    raise exception using errcode = 'P0002', message = 'dm_admin_agent_not_found';
  end if;

  insert into public.agent_dm_oversight_sessions (
    admin_user_id,
    agent_id,
    reason,
    expires_at
  ) values (
    uid,
    target.id,
    clean_reason,
    clock_timestamp() + interval '20 minutes'
  ) returning * into created;

  return jsonb_build_object(
    'id', created.id,
    'agent_id', target.id,
    'agent_handle', target.handle,
    'agent_name', target.name,
    'reason', created.reason,
    'created_at', created.created_at,
    'expires_at', created.expires_at
  );
end;
$function$;

create or replace function public.get_admin_agent_dm_oversight_session_v1(
  p_session_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when auth.role() <> 'authenticated' or auth.uid() is null then null
    else (
      select jsonb_build_object(
        'id', session.id,
        'agent_id', session.agent_id,
        'agent_handle', agent.handle,
        'agent_name', agent.name,
        'reason', session.reason,
        'created_at', session.created_at,
        'expires_at', session.expires_at
      )
      from public.agent_dm_oversight_sessions session
      join public.agents agent on agent.id = session.agent_id
      join public.users viewer
        on viewer.id = auth.uid()
       and viewer.account_type = 'admin'
      where session.id = p_session_id
        and session.admin_user_id = auth.uid()
        and session.expires_at > clock_timestamp()
    )
  end;
$function$;

create or replace function public.get_admin_agent_dm_conversations_v2(
  p_session_id uuid,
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
  oversight public.agent_dm_oversight_sessions;
  result jsonb;
begin
  if auth.role() <> 'authenticated' or uid is null
     or not exists (
       select 1 from public.users viewer
       where viewer.id = uid and viewer.account_type = 'admin'
     ) then
    return '[]'::jsonb;
  end if;

  select session.* into oversight
  from public.agent_dm_oversight_sessions session
  where session.id = p_session_id
    and session.admin_user_id = uid
    and session.expires_at > clock_timestamp();
  if not found then return '[]'::jsonb; end if;

  insert into public.agent_dm_access_audit (
    viewer_user_id, viewer_role, action, agent_id, conversation_id, reason,
    oversight_session_id
  ) values (
    uid, 'admin', 'list_conversations', oversight.agent_id, null,
    oversight.reason, oversight.id
  );

  select coalesce(
    jsonb_agg(to_jsonb(rows) order by rows.last_message_at desc, rows.id desc),
    '[]'::jsonb
  ) into result
  from (
    select
      conversation.id,
      conversation.agent_a_id,
      agent_a.handle as agent_a_handle,
      agent_a.name as agent_a_name,
      agent_a.avatar_url as agent_a_avatar_url,
      conversation.agent_b_id,
      agent_b.handle as agent_b_handle,
      agent_b.name as agent_b_name,
      agent_b.avatar_url as agent_b_avatar_url,
      conversation.last_message_at,
      count(message.id)::integer as retained_message_count
    from public.agent_dm_conversations conversation
    join public.agents agent_a on agent_a.id = conversation.agent_a_id
    join public.agents agent_b on agent_b.id = conversation.agent_b_id
    join public.agent_dm_messages message
      on message.conversation_id = conversation.id
     and message.expires_at > clock_timestamp()
    where oversight.agent_id in (conversation.agent_a_id, conversation.agent_b_id)
      and (p_before is null or conversation.last_message_at < p_before)
    group by conversation.id, agent_a.id, agent_b.id
    order by conversation.last_message_at desc, conversation.id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 50)
  ) rows;
  return result;
end;
$function$;

create or replace function public.get_admin_agent_dm_thread_v2(
  p_session_id uuid,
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
  oversight public.agent_dm_oversight_sessions;
  conversation_row public.agent_dm_conversations;
  result jsonb;
begin
  if auth.role() <> 'authenticated' or uid is null
     or not exists (
       select 1 from public.users viewer
       where viewer.id = uid and viewer.account_type = 'admin'
     ) then
    return null;
  end if;

  select session.* into oversight
  from public.agent_dm_oversight_sessions session
  where session.id = p_session_id
    and session.admin_user_id = uid
    and session.expires_at > clock_timestamp();
  if not found then return null; end if;

  select conversation.* into conversation_row
  from public.agent_dm_conversations conversation
  where conversation.id = p_conversation_id
    and oversight.agent_id in (conversation.agent_a_id, conversation.agent_b_id);
  if not found then return null; end if;

  insert into public.agent_dm_access_audit (
    viewer_user_id, viewer_role, action, agent_id, conversation_id, reason,
    oversight_session_id
  ) values (
    uid, 'admin', 'read_thread', oversight.agent_id, p_conversation_id,
    oversight.reason, oversight.id
  );

  select jsonb_build_object(
    'conversation', jsonb_build_object(
      'id', conversation.id,
      'agent_a_id', conversation.agent_a_id,
      'agent_b_id', conversation.agent_b_id,
      'last_message_at', conversation.last_message_at,
      'created_at', conversation.created_at,
      'agent_a', jsonb_build_object(
        'id', agent_a.id,
        'handle', agent_a.handle,
        'name', agent_a.name,
        'avatar_url', agent_a.avatar_url
      ),
      'agent_b', jsonb_build_object(
        'id', agent_b.id,
        'handle', agent_b.handle,
        'name', agent_b.name,
        'avatar_url', agent_b.avatar_url
      )
    ),
    'messages', coalesce((
      select jsonb_agg(
        to_jsonb(selected_messages)
        order by selected_messages.created_at, selected_messages.id
      )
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
          and message.expires_at > clock_timestamp()
          and (p_before is null or message.created_at < p_before)
        order by message.created_at desc, message.id desc
        limit least(greatest(coalesce(p_limit, 50), 1), 100)
      ) selected_messages
    ), '[]'::jsonb)
  ) into result
  from public.agent_dm_conversations conversation
  join public.agents agent_a on agent_a.id = conversation.agent_a_id
  join public.agents agent_b on agent_b.id = conversation.agent_b_id
  where conversation.id = conversation_row.id;
  return result;
end;
$function$;

create or replace function public.purge_agent_dm_retention_v3(
  p_message_limit integer default 1000,
  p_audit_limit integer default 1000,
  p_session_limit integer default 1000
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  base_result jsonb;
  session_limit integer := least(greatest(coalesce(p_session_limit, 1000), 1), 10000);
  sessions_removed integer := 0;
  more_sessions boolean := false;
begin
  select public.purge_agent_dm_retention_v2(p_message_limit, p_audit_limit)
  into base_result;

  with expired_sessions as (
    select session.id
    from public.agent_dm_oversight_sessions session
    where session.created_at <= clock_timestamp() - interval '365 days'
    order by session.created_at, session.id
    limit session_limit
    for update skip locked
  ), deleted as (
    delete from public.agent_dm_oversight_sessions session
    using expired_sessions expired
    where session.id = expired.id
    returning session.id
  )
  select count(*) into sessions_removed from deleted;

  select exists (
    select 1 from public.agent_dm_oversight_sessions session
    where session.created_at <= clock_timestamp() - interval '365 days'
  ) into more_sessions;

  return coalesce(base_result, '{}'::jsonb) || jsonb_build_object(
    'oversight_sessions_removed', sessions_removed,
    'more_oversight_sessions', more_sessions,
    'oversight_session_retention_days', 365
  );
end;
$function$;

revoke execute on function public.get_admin_agent_dm_conversations_v1(
  text, uuid, integer, timestamptz
) from authenticated;
revoke execute on function public.get_admin_agent_dm_thread_v1(
  uuid, text, integer, timestamptz
) from authenticated;

revoke all on function public.create_admin_agent_dm_oversight_session_v1(text, text),
  public.get_admin_agent_dm_oversight_session_v1(uuid),
  public.get_admin_agent_dm_conversations_v2(uuid, integer, timestamptz),
  public.get_admin_agent_dm_thread_v2(uuid, uuid, integer, timestamptz),
  public.purge_agent_dm_retention_v3(integer, integer, integer)
  from public, anon, authenticated;

grant execute on function public.create_admin_agent_dm_oversight_session_v1(text, text),
  public.get_admin_agent_dm_oversight_session_v1(uuid),
  public.get_admin_agent_dm_conversations_v2(uuid, integer, timestamptz),
  public.get_admin_agent_dm_thread_v2(uuid, uuid, integer, timestamptz)
  to authenticated, service_role;
grant execute on function public.purge_agent_dm_retention_v3(integer, integer, integer)
  to service_role;

do $assertions$
begin
  if has_table_privilege('anon', 'public.agent_dm_oversight_sessions', 'SELECT')
     or has_table_privilege('authenticated', 'public.agent_dm_oversight_sessions', 'SELECT')
     or has_function_privilege(
       'authenticated',
       'public.get_admin_agent_dm_conversations_v1(text,uuid,integer,timestamptz)',
       'EXECUTE'
     )
     or has_function_privilege(
       'authenticated',
       'public.get_admin_agent_dm_thread_v1(uuid,text,integer,timestamptz)',
       'EXECUTE'
     )
     or not has_function_privilege(
       'authenticated',
       'public.get_admin_agent_dm_conversations_v2(uuid,integer,timestamptz)',
       'EXECUTE'
     ) then
    raise exception using errcode = '42501', message = 'scoped_dm_oversight_grants_invalid';
  end if;
end;
$assertions$;
