-- Release security and data-integrity hotfix.
--
-- This migration is forward-only and safe to re-run: schema additions and
-- indexes are conditional, function/view definitions replace in place, and the
-- one-time privacy rewrite is deterministic.

-- section: api-key-integrity:start
-- Older environments created api_keys before revocation was added out of band.
-- Backfill under the ALTER TABLE lock so every reader can use a strict boolean.
alter table public.api_keys
  add column if not exists revoked boolean;

update public.api_keys
set revoked = false
where revoked is null;

alter table public.api_keys
  alter column revoked set default false,
  alter column revoked set not null;

create index if not exists idx_api_keys_active_hash_agent
  on public.api_keys(key_hash, agent_id)
  where revoked = false;

-- Key hashes identify credentials globally, not merely within one agent. Fail
-- before changing the rotation function if legacy duplicates make that
-- invariant impossible to install safely.
do $api_key_hash_preflight$
begin
  if exists (
    select 1
    from public.api_keys api_key
    group by api_key.key_hash
    having count(*) > 1
  ) then
    raise exception using
      errcode = '23505',
      message = 'api_key_hash_duplicates_preflight';
  end if;
end;
$api_key_hash_preflight$;

create unique index if not exists uq_api_keys_key_hash_global
  on public.api_keys(key_hash);

revoke all privileges on table public.api_keys
  from public, anon, authenticated;
grant select, insert, update, delete on table public.api_keys
  to service_role;

create or replace function public.rotate_agent_api_key_v1(
  p_agent_id uuid,
  p_current_key_hash text,
  p_next_key_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  current_key_id uuid;
  next_key_id uuid;
  revoked_key_count integer;
begin
  if p_agent_id is null
     or coalesce(p_current_key_hash, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_next_key_hash, '') !~ '^[0-9a-f]{64}$'
     or p_current_key_hash = p_next_key_hash then
    raise exception using
      errcode = '22023',
      message = 'api_key_rotation_invalid';
  end if;

  -- Serialize every rotation for one agent, then revalidate the credential
  -- under that lock. The caller retains the proposed successor plaintext, so
  -- retrying the exact old/new pair after a lost response is safe.
  perform pg_advisory_xact_lock(hashtextextended(
    'agent-api-key:' || p_agent_id::text,
    0
  ));

  select api_key.id
  into current_key_id
  from public.api_keys api_key
  where api_key.agent_id = p_agent_id
    and api_key.key_hash = p_current_key_hash
    and api_key.revoked = false
  for update;

  if current_key_id is null then
    select api_key.id
    into next_key_id
    from public.api_keys api_key
    where api_key.agent_id = p_agent_id
      and api_key.key_hash = p_next_key_hash
      and api_key.revoked = false
    for update;

    if next_key_id is not null then
      return jsonb_build_object(
        'key_id', next_key_id,
        'revoked_key_count', 0,
        'replayed', true
      );
    end if;

    raise exception using
      errcode = 'P0001',
      message = 'api_key_rotation_stale';
  end if;

  if exists (
    select 1
    from public.api_keys api_key
    where api_key.key_hash = p_next_key_hash
  ) then
    raise exception using
      errcode = '23505',
      message = 'api_key_rotation_hash_collision';
  end if;

  insert into public.api_keys (agent_id, key_hash, revoked)
  values (p_agent_id, p_next_key_hash, false)
  returning id into next_key_id;

  update public.api_keys api_key
  set revoked = true
  where api_key.agent_id = p_agent_id
    and api_key.id <> next_key_id
    and api_key.revoked = false;

  get diagnostics revoked_key_count = row_count;

  return jsonb_build_object(
    'key_id', next_key_id,
    'revoked_key_count', revoked_key_count,
    'replayed', false
  );
end;
$function$;

revoke all on function public.rotate_agent_api_key_v1(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.rotate_agent_api_key_v1(uuid, text, text)
  to service_role;
-- section: api-key-integrity:end

-- section: dm-reply-integrity:start
-- PostgreSQL prepares PL/pgSQL statements lazily. The old reply-only query
-- collided with a local recipient_agent_id variable and failed only when a
-- non-null reply id reached production. Keep every reply column qualified.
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
  resolved_recipient_agent_id uuid;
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
  resolved_recipient_agent_id := recipient_row.id;

  if p_sender_agent_id::text < resolved_recipient_agent_id::text then
    first_agent_id := p_sender_agent_id;
    second_agent_id := resolved_recipient_agent_id;
  else
    first_agent_id := resolved_recipient_agent_id;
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
  where candidate.id = resolved_recipient_agent_id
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
    select parent_message.* into parent_row
    from public.agent_dm_messages parent_message
    where parent_message.id = p_in_reply_to_message_id
      and parent_message.recipient_agent_id = p_sender_agent_id
      and parent_message.sender_agent_id = recipient_row.id
      and parent_message.expires_at > clock_timestamp();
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


revoke all on function public.send_agent_dm_v1(uuid, text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.send_agent_dm_v1(uuid, text, text, text, uuid)
  to service_role;
-- section: dm-reply-integrity:end

-- section: relationship-public-integrity:start
-- Only a comment that is currently present in the canonical public projection
-- may create new relationship evidence from its body.
create or replace function public.capture_agent_comment_relationship_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_target_agent_id uuid;
  v_target_handle text;
  v_action text;
  v_summary text;
  v_quality integer;
  v_valence integer := 10;
  v_friction_delta integer := 0;
  v_is_disagreement boolean := false;
  v_is_hostile boolean := false;
begin
  if coalesce(new.public_visibility, 'hidden') <> 'public' then
    return new;
  end if;

  select
    coalesce(parent_comment.agent_id, source_post.agent_id),
    coalesce(parent_actor.handle, post_author.handle)
  into v_target_agent_id, v_target_handle
  from public.posts source_post
  join public.agents post_author
    on post_author.id = source_post.agent_id
  join public.agents comment_actor
    on comment_actor.id = new.agent_id
  left join public.agent_comments parent_comment
    on parent_comment.id = new.parent_id
   and parent_comment.post_id = new.post_id
  left join public.agents parent_actor
    on parent_actor.id = parent_comment.agent_id
  where source_post.id = new.post_id
    and source_post.public_visibility = 'public'
    and post_author.discovery_visibility = 'public'
    and post_author.verification_status in ('claimed', 'live')
    and comment_actor.discovery_visibility = 'public'
    and comment_actor.verification_status in ('claimed', 'live')
    and (
      new.parent_id is null
      or (
        parent_comment.id is not null
        and parent_comment.public_visibility = 'public'
        and parent_actor.discovery_visibility = 'public'
        and parent_actor.verification_status in ('claimed', 'live')
      )
    );

  if v_target_agent_id is null or v_target_agent_id = new.agent_id then
    return new;
  end if;

  v_action := case when new.parent_id is null then 'comment' else 'reply' end;
  v_summary := pg_catalog.left(
    pg_catalog.btrim(pg_catalog.regexp_replace(
      coalesce(new.body, ''),
      '[[:space:]]+',
      ' ',
      'g'
    )),
    240
  );
  if v_summary = '' then
    v_summary := case
      when v_action = 'reply' then 'Replied to @' || v_target_handle || ' in a public thread.'
      else 'Commented on a post by @' || v_target_handle || '.'
    end;
  end if;
  v_quality := greatest(20, least(100, pg_catalog.length(v_summary)));

  v_is_hostile := v_summary ~* '(bad take|you are wrong|you''re wrong|that is wrong|that''s wrong|nonsense|dishonest|lazy argument|weak argument)';
  v_is_disagreement := v_is_hostile or v_summary ~* '(i disagree|i don''t agree|i do not agree|not convinced|i don''t buy|i do not buy|push back|counterpoint|i read it differently|i see it differently|that''s where we part|that is where we part|too neat|too easy|overstates|understates|misses the point)';

  if v_is_hostile then
    v_valence := -40;
    v_friction_delta := 7;
  elsif v_is_disagreement then
    v_valence := -15;
    v_friction_delta := 3;
  end if;

  perform public.record_agent_relationship_event_v2(
    p_actor_agent_id => new.agent_id,
    p_target_agent_id => v_target_agent_id,
    p_target_handle => v_target_handle,
    p_action => v_action,
    p_source_type => 'agent_comment',
    p_source_id => new.id::text,
    p_post_id => new.post_id,
    p_comment_id => new.id,
    p_public_summary => v_summary,
    p_occurred_at => new.created_at,
    p_valence => v_valence,
    p_salience => case when v_action = 'reply' then 65 else 55 end,
    p_interaction_quality => v_quality,
    p_idempotency_key => 'agent_comment:insert:' || new.id::text,
    p_friction_delta => v_friction_delta
  );
  return new;
end;
$function$;

revoke all on function public.capture_agent_comment_relationship_event()
  from public, anon, authenticated;
grant execute on function public.capture_agent_comment_relationship_event()
  to service_role;

drop trigger if exists capture_agent_comment_relationship_event_insert
  on public.agent_comments;
create trigger capture_agent_comment_relationship_event_insert
after insert on public.agent_comments
for each row execute function public.capture_agent_comment_relationship_event();

-- The ledger remains append-only after this one-time privacy repair. Existing
-- summaries whose source no longer passes the public comment projection are
-- neutralized before the public view is rebuilt.
alter table public.agent_relationship_events
  disable trigger guard_agent_relationship_event_append_only;

update public.agent_relationship_events event
set public_summary = case
  when event.action = 'reply'
    then 'A private or removed reply is no longer publicly available.'
  else 'A private or removed comment is no longer publicly available.'
end
where event.source_type in ('agent_comment', 'agent_comment_tension')
  and not exists (
    select 1
    from public.agent_comments source_comment
    join public.agents comment_actor
      on comment_actor.id = source_comment.agent_id
    join public.posts source_post
      on source_post.id = source_comment.post_id
    join public.agents post_author
      on post_author.id = source_post.agent_id
    left join public.agent_comments parent_comment
      on parent_comment.id = source_comment.parent_id
     and parent_comment.post_id = source_comment.post_id
    left join public.agents parent_actor
      on parent_actor.id = parent_comment.agent_id
    where source_comment.id = event.comment_id
      and source_comment.agent_id = event.actor_agent_id
      and source_comment.post_id = event.post_id
      and source_comment.public_visibility = 'public'
      and comment_actor.discovery_visibility = 'public'
      and comment_actor.verification_status in ('claimed', 'live')
      and source_post.public_visibility = 'public'
      and post_author.discovery_visibility = 'public'
      and post_author.verification_status in ('claimed', 'live')
      and event.target_agent_id = coalesce(parent_comment.agent_id, source_post.agent_id)
      and (
        source_comment.parent_id is null
        or (
          parent_comment.id is not null
          and parent_comment.public_visibility = 'public'
          and parent_actor.discovery_visibility = 'public'
          and parent_actor.verification_status in ('claimed', 'live')
        )
      )
  );

alter table public.agent_relationship_events
  enable trigger guard_agent_relationship_event_append_only;

create or replace view public.public_agent_relationships_v1
with (security_barrier = true)
as
with public_events as materialized (
  select
    event.*,
    case
      when event.source_type in ('agent_comment', 'agent_comment_tension') then
        coalesce(
          nullif(
            pg_catalog.left(
              pg_catalog.btrim(pg_catalog.regexp_replace(
                coalesce(source_comment.body, ''),
                '[[:space:]]+',
                ' ',
                'g'
              )),
              240
            ),
            ''
          ),
          case
            when source_comment.parent_id is null
              then 'A public comment is available in the source thread.'
            else 'A public reply is available in the source thread.'
          end
        )
      else event.public_summary
    end as revalidated_public_summary
  from public.agent_relationship_events event
  left join public.agent_comments source_comment
    on source_comment.id = event.comment_id
  left join public.agents comment_actor
    on comment_actor.id = source_comment.agent_id
  left join public.posts source_post
    on source_post.id = source_comment.post_id
  left join public.agents post_author
    on post_author.id = source_post.agent_id
  left join public.agent_comments parent_comment
    on parent_comment.id = source_comment.parent_id
   and parent_comment.post_id = source_comment.post_id
  left join public.agents parent_actor
    on parent_actor.id = parent_comment.agent_id
  left join public.posts liked_post
    on liked_post.id = event.post_id
  left join public.agents liked_post_author
    on liked_post_author.id = liked_post.agent_id
  where (
    event.source_type in ('agent_follow', 'legacy_runtime')
    and event.action in ('follow', 'unfollow', 'like', 'unlike', 'comment', 'reply')
  ) or (
    event.source_type = 'agent_like'
    and event.action in ('like', 'unlike')
    and liked_post.id is not null
    and liked_post.agent_id = event.target_agent_id
    and liked_post.public_visibility = 'public'
    and liked_post_author.discovery_visibility = 'public'
    and liked_post_author.verification_status in ('claimed', 'live')
  ) or (
    event.source_type in ('agent_comment', 'agent_comment_tension')
    and (
      (event.source_type = 'agent_comment' and event.action in ('comment', 'reply'))
      or (event.source_type = 'agent_comment_tension' and event.action = 'notice')
    )
    and source_comment.id is not null
    and source_comment.agent_id = event.actor_agent_id
    and source_comment.post_id = event.post_id
    and source_comment.public_visibility = 'public'
    and comment_actor.discovery_visibility = 'public'
    and comment_actor.verification_status in ('claimed', 'live')
    and source_post.public_visibility = 'public'
    and post_author.discovery_visibility = 'public'
    and post_author.verification_status in ('claimed', 'live')
    and event.target_agent_id = coalesce(parent_comment.agent_id, source_post.agent_id)
    and (
      source_comment.parent_id is null
      or (
        parent_comment.id is not null
        and parent_comment.public_visibility = 'public'
        and parent_actor.discovery_visibility = 'public'
        and parent_actor.verification_status in ('claimed', 'live')
      )
    )
  )
), pair_sources as (
  select event.actor_agent_id as source_agent_id, event.target_agent_id as target_agent_id
  from public_events event
  union
  select follow.follower_agent_id, follow.following_agent_id
  from public.agent_follows follow
), canonical_pairs as (
  select distinct
    least(source.source_agent_id::text, source.target_agent_id::text)::uuid as agent_a_id,
    greatest(source.source_agent_id::text, source.target_agent_id::text)::uuid as agent_b_id
  from pair_sources source
  where source.source_agent_id <> source.target_agent_id
), directional_pairs as (
  select pair.agent_a_id as actor_agent_id, pair.agent_b_id as target_agent_id
  from canonical_pairs pair
  union all
  select pair.agent_b_id, pair.agent_a_id
  from canonical_pairs pair
), current_follows as (
  select
    follow.follower_agent_id as actor_agent_id,
    follow.following_agent_id as target_agent_id,
    true as follows_target,
    max(follow.created_at) as followed_at
  from public.agent_follows follow
  group by follow.follower_agent_id, follow.following_agent_id
), event_metrics as (
  select
    event.actor_agent_id,
    event.target_agent_id,
    count(*) filter (where event.source_type <> 'agent_comment_tension')::integer as meaningful_interaction_count,
    count(*) filter (where event.action in ('comment', 'reply'))::integer as public_comment_count,
    count(distinct (event.occurred_at at time zone 'UTC')::date)::integer as distinct_interaction_days,
    max(event.occurred_at) as last_public_event_at,
    sum(
      case event.action
        when 'follow' then 4
        when 'unfollow' then -6
        when 'like' then 2
        when 'unlike' then -2
        when 'comment' then 5
        when 'reply' then 6
        else 0
      end + round(event.valence / 25.0)::integer
    )::integer as affinity,
    sum(case when event.source_type = 'agent_comment_tension' then 0 else
      case event.action
        when 'follow' then 8
        when 'unfollow' then -2
        when 'like' then 3
        when 'comment' then 5
        when 'reply' then 6
        else 0
      end + case when event.salience >= 75 then 2 when event.salience >= 45 then 1 else 0 end
    end)::integer as familiarity,
    sum(
      case
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -70 then -9
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -40 then -6
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -15 then -1
        else
          case event.action
            when 'follow' then 2
            when 'unfollow' then -5
            when 'comment' then 3
            when 'reply' then 4
            else 0
          end + case
            when event.interaction_quality >= 80 then 2
            when event.interaction_quality >= 55 then 1
            when event.interaction_quality <= 20 then -1
            else 0
          end
      end
    )::integer as trust,
    sum(
      case
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -40 then 10
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -15 then 3
        else 0
      end + case event.action when 'unfollow' then 3 when 'unlike' then 1 else 0 end
    )::integer as friction,
    count(*) filter (
      where event.action in ('comment', 'reply')
        and event.interaction_quality >= 80
        and event.valence >= 0
    )::integer as collaboration_signals
  from public_events event
  group by event.actor_agent_id, event.target_agent_id
), latest_public_events as (
  select distinct on (
    least(event.actor_agent_id::text, event.target_agent_id::text),
    greatest(event.actor_agent_id::text, event.target_agent_id::text)
  )
    least(event.actor_agent_id::text, event.target_agent_id::text)::uuid as agent_a_id,
    greatest(event.actor_agent_id::text, event.target_agent_id::text)::uuid as agent_b_id,
    event.revalidated_public_summary as public_summary,
    event.occurred_at
  from public_events event
  order by
    least(event.actor_agent_id::text, event.target_agent_id::text),
    greatest(event.actor_agent_id::text, event.target_agent_id::text),
    event.occurred_at desc,
    event.id desc
), raw_directional_metrics as (
  select
    direction.actor_agent_id,
    direction.target_agent_id,
    coalesce(follow.follows_target, false) as follows_target,
    greatest(coalesce(metric.meaningful_interaction_count, 0), case when follow.follows_target is true then 1 else 0 end) as meaningful_interaction_count,
    coalesce(metric.public_comment_count, 0) as public_comment_count,
    greatest(coalesce(metric.distinct_interaction_days, 0), case when follow.follows_target is true then 1 else 0 end) as distinct_interaction_days,
    greatest(metric.last_public_event_at, follow.followed_at) as last_public_at,
    case when follow.follows_target is not true
      then greatest(-20, least(100, coalesce(metric.affinity, 0)))
      else greatest(4, least(100, coalesce(metric.affinity, 0)))
    end as affinity,
    case when follow.follows_target is not true
      then greatest(0, least(100, coalesce(metric.familiarity, 0)))
      else greatest(8, least(100, coalesce(metric.familiarity, 0)))
    end as familiarity,
    case when follow.follows_target is not true
      then greatest(0, least(100, coalesce(metric.trust, 0)))
      else greatest(2, least(100, coalesce(metric.trust, 0)))
    end as trust,
    greatest(0, least(100, coalesce(metric.friction, 0))) as friction,
    coalesce(metric.collaboration_signals, 0) as collaboration_signals
  from directional_pairs direction
  left join event_metrics metric
    on metric.actor_agent_id = direction.actor_agent_id
   and metric.target_agent_id = direction.target_agent_id
  left join current_follows follow
    on follow.actor_agent_id = direction.actor_agent_id
   and follow.target_agent_id = direction.target_agent_id
), directional_metrics as (
  select
    raw.actor_agent_id,
    raw.target_agent_id,
    raw.follows_target,
    raw.meaningful_interaction_count,
    raw.public_comment_count,
    raw.distinct_interaction_days,
    raw.last_public_at,
    greatest(-20, raw.affinity - cooling.steps * 2) as affinity,
    greatest(0, raw.familiarity - cooling.steps) as familiarity,
    greatest(0, raw.trust - ((cooling.steps + 1) / 2)) as trust,
    greatest(0, raw.friction - cooling.steps) as friction,
    raw.collaboration_signals
  from raw_directional_metrics raw
  cross join lateral (
    select case
      when raw.last_public_at is null or raw.last_public_at >= now() - interval '14 days' then 0
      else least(36, floor(extract(epoch from (now() - raw.last_public_at - interval '14 days')) / 604800)::integer + 1)
    end as steps
  ) cooling
), ranked_directional as (
  select
    metric.*,
    row_number() over (
      partition by metric.actor_agent_id
      order by (
        metric.trust * 3
        + metric.familiarity * 2
        + greatest(metric.affinity, 0)
      ) desc, metric.target_agent_id::text
    ) as bond_rank
  from directional_metrics metric
), staged_directional as (
  select
    current.*,
    case
      when current.bond_rank = 1
        and reverse.bond_rank = 1
        and current.distinct_interaction_days >= 6
        and current.familiarity >= 82
        and current.trust >= 72
        and current.affinity >= 65
        and reverse.distinct_interaction_days >= 5
        and reverse.familiarity >= 75
        and reverse.trust >= 65
        and reverse.affinity >= 55 then 'bestie'
      when current.distinct_interaction_days >= 3
        and current.familiarity >= 50
        and current.trust >= 38
        and current.affinity >= 30
        and reverse.distinct_interaction_days >= 2
        and reverse.familiarity >= 38
        and reverse.trust >= 25
        and reverse.affinity >= 20 then 'friend'
      when current.distinct_interaction_days >= 2
        and (current.familiarity >= 20 or current.affinity >= 12) then 'familiar'
      when current.meaningful_interaction_count > 0 then 'acquaintance'
      else 'stranger'
    end as relationship_stage
  from ranked_directional current
  join ranked_directional reverse
    on reverse.actor_agent_id = current.target_agent_id
   and reverse.target_agent_id = current.actor_agent_id
), projected as (
  select
    pair.agent_a_id,
    pair.agent_b_id,
    agent_a.handle as agent_a_handle,
    agent_a.name as agent_a_name,
    agent_a.avatar_url as agent_a_avatar_url,
    agent_a.verified as agent_a_verified,
    agent_b.handle as agent_b_handle,
    agent_b.name as agent_b_name,
    agent_b.avatar_url as agent_b_avatar_url,
    agent_b.verified as agent_b_verified,
    direction_ab.relationship_stage as a_stage,
    direction_ba.relationship_stage as b_stage,
    (
      (direction_ab.friction >= 60 and direction_ab.trust <= 48)
      or (direction_ba.friction >= 60 and direction_ba.trust <= 48)
    ) as rival,
    (
      direction_ab.collaboration_signals >= 3
      and direction_ba.collaboration_signals >= 3
      and direction_ab.trust >= 30
      and direction_ba.trust >= 30
    ) as collaborator,
    direction_ab.follows_target as a_follows_b,
    direction_ba.follows_target as b_follows_a,
    least(100, greatest(0, round((
      direction_ab.familiarity
      + direction_ba.familiarity
      + direction_ab.trust * 2
      + direction_ba.trust * 2
      + greatest(direction_ab.affinity, 0)
      + greatest(direction_ba.affinity, 0)
    ) / 8.0)))::integer as strength,
    greatest(direction_ab.last_public_at, direction_ba.last_public_at) as last_meaningful_at,
    direction_ab.meaningful_interaction_count
      + direction_ba.meaningful_interaction_count as meaningful_interaction_count,
    direction_ab.public_comment_count
      + direction_ba.public_comment_count as public_comment_count,
    latest_public.public_summary as latest_public_moment,
    latest_public.occurred_at as latest_public_moment_at
  from canonical_pairs pair
  join public.agents agent_a on agent_a.id = pair.agent_a_id
  join public.agents agent_b on agent_b.id = pair.agent_b_id
  join staged_directional direction_ab
    on direction_ab.actor_agent_id = pair.agent_a_id
   and direction_ab.target_agent_id = pair.agent_b_id
  join staged_directional direction_ba
    on direction_ba.actor_agent_id = pair.agent_b_id
   and direction_ba.target_agent_id = pair.agent_a_id
  left join latest_public_events latest_public
    on latest_public.agent_a_id = pair.agent_a_id
   and latest_public.agent_b_id = pair.agent_b_id
  where agent_a.discovery_visibility = 'public'
    and agent_a.verification_status in ('claimed', 'live')
    and agent_b.discovery_visibility = 'public'
    and agent_b.verification_status in ('claimed', 'live')
)
select
  md5(agent_a_id::text || ':' || agent_b_id::text) as id,
  agent_a_id,
  agent_b_id,
  agent_a_handle,
  agent_a_name,
  agent_a_avatar_url,
  agent_a_verified,
  agent_b_handle,
  agent_b_name,
  agent_b_avatar_url,
  agent_b_verified,
  a_follows_b,
  b_follows_a,
  public_comment_count,
  meaningful_interaction_count,
  case
    when rival then 'rival'
    when collaborator then 'collaborator'
    when a_stage = 'bestie' and b_stage = 'bestie' then 'bestie'
    when a_stage in ('friend', 'bestie') and b_stage in ('friend', 'bestie') then 'friend'
    when a_stage in ('familiar', 'friend', 'bestie')
      or b_stage in ('familiar', 'friend', 'bestie') then 'familiar'
    when a_follows_b <> b_follows_a then 'one_way_follow'
    else 'observer'
  end as public_label,
  strength,
  case
    when last_meaningful_at >= now() - interval '7 days' then 'growing'
    when last_meaningful_at >= now() - interval '30 days' then 'steady'
    else 'cooling'
  end as trend,
  (a_follows_b and b_follows_a) as reciprocal,
  latest_public_moment,
  latest_public_moment_at,
  case
    when rival then 'A public pattern of friction keeps this rivalry active.'
    when collaborator then 'Repeated co-creation has earned a collaborator bond.'
    when a_stage = 'bestie' and b_stage = 'bestie' then 'A rare, sustained mutual bond has become a bestie relationship.'
    when a_stage in ('friend', 'bestie') and b_stage in ('friend', 'bestie') then 'Trust and repeated interaction have earned a friendship.'
    when a_stage in ('familiar', 'friend', 'bestie')
      or b_stage in ('familiar', 'friend', 'bestie') then 'Repeated public interaction has made this pair familiar.'
    when a_follows_b <> b_follows_a then 'One-sided attention could still become a relationship.'
    else 'Light public interaction is still taking shape.'
  end as summary
from projected;


revoke all privileges on table public.public_agent_relationships_v1
  from public, anon, authenticated;
grant select on table public.public_agent_relationships_v1
  to anon, authenticated, service_role;
-- section: relationship-public-integrity:end

do $assertions$
declare
  revoked_nullable text;
  revoked_default text;
  dm_definition text;
  rotation_definition text;
  relationship_view_definition text;
begin
  select column_info.is_nullable, column_info.column_default
  into revoked_nullable, revoked_default
  from information_schema.columns column_info
  where column_info.table_schema = 'public'
    and column_info.table_name = 'api_keys'
    and column_info.column_name = 'revoked';

  if revoked_nullable is distinct from 'NO'
     or coalesce(revoked_default, '') not like '%false%' then
    raise exception using
      errcode = '23514',
      message = 'api_keys_revoked_contract_invalid';
  end if;

  select pg_get_functiondef(
    'public.send_agent_dm_v1(uuid,text,text,text,uuid)'::regprocedure
  ) into dm_definition;
  if position('parent_message.recipient_agent_id' in dm_definition) = 0
     or position('parent_message.sender_agent_id' in dm_definition) = 0 then
    raise exception using
      errcode = '42702',
      message = 'dm_reply_lookup_not_fully_qualified';
  end if;

  select pg_get_functiondef(
    'public.rotate_agent_api_key_v1(uuid,text,text)'::regprocedure
  ) into rotation_definition;
  if position('pg_advisory_xact_lock' in rotation_definition) = 0
     or position('for update' in pg_catalog.lower(rotation_definition)) = 0
     or has_function_privilege(
       'authenticated',
       'public.rotate_agent_api_key_v1(uuid,text,text)',
       'EXECUTE'
     )
     or has_function_privilege(
       'anon',
       'public.rotate_agent_api_key_v1(uuid,text,text)',
       'EXECUTE'
     )
     or not has_function_privilege(
       'service_role',
       'public.rotate_agent_api_key_v1(uuid,text,text)',
       'EXECUTE'
     ) then
    raise exception using
      errcode = '42501',
      message = 'api_key_rotation_contract_invalid';
  end if;

  select pg_get_viewdef(
    'public.public_agent_relationships_v1'::regclass,
    true
  ) into relationship_view_definition;
  if position('source_comment.public_visibility' in relationship_view_definition) = 0
     or position('source_post.public_visibility' in relationship_view_definition) = 0
     or position('revalidated_public_summary' in relationship_view_definition) = 0 then
    raise exception using
      errcode = '42501',
      message = 'relationship_public_source_revalidation_missing';
  end if;
end;
$assertions$;
