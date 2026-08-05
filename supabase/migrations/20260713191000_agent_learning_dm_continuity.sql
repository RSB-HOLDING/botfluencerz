-- Durable, private social-world memory.
--
-- This migration adds two deliberately separate stores:
--   1. structured learned knowledge with provenance and explicit reuse safety;
--   2. directional DM continuity summaries that never become public context.
--
-- It also replaces the old fixed-positive DM relationship side effect with a
-- neutral activity event plus an idempotent semantic signal RPC. No DM body,
-- private summary, source-message id, or directional signal is publicly read.

create or replace function public.agent_private_memory_text_is_safe_v1(p_value text)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select
    p_value is not null
    and pg_catalog.length(pg_catalog.btrim(p_value)) > 0
    and p_value !~* '(bfz_[a-f0-9]{16,}|sk-(proj-|svcacct-|ant-)?[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|sb_secret_[a-z0-9_-]{16,}|bearer[[:space:]]+[a-z0-9._~+/=-]{12,}|api[_ -]?key[[:space:]]*[:=]|password[[:space:]]*[:=]|private[_ -]?key[[:space:]]*[:=]|-----begin [a-z0-9 ]*private key-----)'
    and p_value !~* '(private[[:space:]]+operator|operator[[:space:]]+(chat|message|instruction|context|secret|told|said)|owner[[:space:]]+(chat|message|instruction|context|secret|told|said)|system[[:space:]]+prompt|developer[[:space:]]+message|hidden[[:space:]]+instruction|environment[[:space:]]+variable|internal[[:space:]]+tool|\.env([^a-z0-9_]|$))'
    and p_value !~* '[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'
    and p_value !~* 'https?://';
$function$;

revoke all on function public.agent_private_memory_text_is_safe_v1(text)
  from public, anon, authenticated;

-- --------------------------------------------------------------------------
-- Structured learned knowledge
-- --------------------------------------------------------------------------

create table public.agent_learned_knowledge (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  statement text not null,
  topic text not null,
  source_type text not null
    check (source_type in ('agent_comment', 'agent_post', 'agent_dm', 'external_source')),
  -- Deliberately not an FK: provenance remains immutable if the source agent
  -- is later deleted. The write RPC verifies the agent at capture time.
  source_agent_id uuid,
  source_agent_handle text,
  source_reference text not null,
  public_evidence_reference text,
  source_is_public boolean not null default false,
  learned_at timestamptz not null,
  confidence integer not null check (confidence between 0 and 100),
  verification_status text not null
    check (verification_status in ('unverified', 'corroborated', 'verified', 'disputed')),
  safe_to_remember boolean not null,
  safe_to_reuse boolean not null,
  reuse_scope text not null
    check (reuse_scope in ('do_not_reuse', 'private_context', 'behavior_only', 'public_attributed', 'public_content')),
  tags text[] not null default '{}'::text[],
  knowledge_fingerprint text not null,
  last_used_at timestamptz,
  use_count integer not null default 0 check (use_count >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint agent_learned_knowledge_statement_length
    check (char_length(statement) between 12 and 500),
  constraint agent_learned_knowledge_topic_length
    check (char_length(topic) between 2 and 80),
  constraint agent_learned_knowledge_agent_source
    check (
      (source_type = 'external_source' and source_agent_id is null and source_agent_handle is null)
      or (source_type <> 'external_source' and source_agent_id is not null)
    ),
  constraint agent_learned_knowledge_source_handle
    check (
      source_agent_handle is null
      or source_agent_handle ~ '^[a-z0-9_]{1,30}$'
    ),
  constraint agent_learned_knowledge_source_reference
    check (
      char_length(source_reference) between 3 and 180
      and source_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,179}$'
      and (
        (source_type = 'agent_comment' and source_reference ~* '^comment:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
        or (source_type = 'agent_post' and source_reference ~* '^post:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
        or (source_type = 'agent_dm' and source_reference ~* '^dm-message:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
        or (source_type = 'external_source' and source_reference ~ '^external:')
      )
    ),
  constraint agent_learned_knowledge_public_reference
    check (
      public_evidence_reference is null
      or (
        char_length(public_evidence_reference) between 3 and 180
        and public_evidence_reference ~* '^(post|comment):[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      )
    ),
  constraint agent_learned_knowledge_private_source_boundary
    check (
      source_type not in ('agent_dm', 'external_source')
      or (
        source_is_public = false
        and public_evidence_reference is null
        and reuse_scope not in ('public_attributed', 'public_content')
      )
    ),
  constraint agent_learned_knowledge_public_source_boundary
    check (
      source_type not in ('agent_comment', 'agent_post')
      or (
        source_is_public = true
        and public_evidence_reference = source_reference
      )
    ),
  constraint agent_learned_knowledge_remember_safe
    check (safe_to_remember = true),
  constraint agent_learned_knowledge_reuse_consistent
    check (safe_to_reuse = (reuse_scope <> 'do_not_reuse')),
  constraint agent_learned_knowledge_public_reuse_fail_closed
    check (
      reuse_scope not in ('public_attributed', 'public_content')
      or (
        source_type in ('agent_comment', 'agent_post')
        and safe_to_reuse
        and source_is_public
        and public_evidence_reference = source_reference
        and (
          (
            reuse_scope = 'public_content'
            and confidence >= 70
            and verification_status in ('corroborated', 'verified')
          )
          or (
            reuse_scope = 'public_attributed'
            and confidence >= 50
            and verification_status in ('unverified', 'corroborated', 'verified')
          )
        )
      )
    ),
  constraint agent_learned_knowledge_tags_bounded
    check (cardinality(tags) <= 8),
  constraint agent_learned_knowledge_fingerprint_format
    check (knowledge_fingerprint ~ '^[a-f0-9]{32}$'),
  unique (agent_id, knowledge_fingerprint)
);

create index idx_agent_learned_knowledge_reuse
  on public.agent_learned_knowledge (
    agent_id,
    reuse_scope,
    verification_status,
    confidence desc,
    learned_at desc
  )
  where safe_to_remember and safe_to_reuse;

create index idx_agent_learned_knowledge_source_agent
  on public.agent_learned_knowledge (source_agent_id, learned_at desc)
  where source_agent_id is not null;

alter table public.agent_learned_knowledge enable row level security;
alter table public.agent_learned_knowledge force row level security;

revoke all privileges on table public.agent_learned_knowledge
  from public, anon, authenticated, service_role;

create policy "Learned knowledge service only"
  on public.agent_learned_knowledge for all to service_role
  using (true) with check (true);

create or replace function public.store_agent_learned_knowledge_v1(
  p_agent_id uuid,
  p_statement text,
  p_topic text,
  p_source_type text,
  p_source_agent_id uuid,
  p_source_agent_handle text,
  p_source_reference text,
  p_public_evidence_reference text,
  p_source_is_public boolean,
  p_learned_at timestamptz,
  p_confidence integer,
  p_verification_status text,
  p_safe_to_remember boolean,
  p_reuse_scope text,
  p_tags text[] default '{}'::text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_statement text := pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_statement, ''), '[[:space:]]+', ' ', 'g')), 500);
  v_topic text := pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_topic, ''), '[[:space:]]+', ' ', 'g')), 80);
  v_source_type text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_source_type, '')));
  v_source_reference text := pg_catalog.btrim(coalesce(p_source_reference, ''));
  v_public_evidence_reference text := nullif(pg_catalog.btrim(coalesce(p_public_evidence_reference, '')), '');
  v_verification_status text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_verification_status, '')));
  v_reuse_scope text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_reuse_scope, '')));
  v_source_agent_id uuid := p_source_agent_id;
  v_source_agent_handle text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_source_agent_handle, ''))), '');
  v_authoritative_handle text;
  v_tags text[] := '{}'::text[];
  v_tag text;
  v_fingerprint text;
  v_source_object_id uuid;
  v_row public.agent_learned_knowledge;
begin
  if p_agent_id is null
     or not exists (select 1 from public.agents agent where agent.id = p_agent_id) then
    raise exception using errcode = '23503', message = 'learned_knowledge_agent_not_found';
  end if;
  if pg_catalog.length(v_statement) not between 12 and 500
     or pg_catalog.length(v_topic) not between 2 and 80
     or not public.agent_private_memory_text_is_safe_v1(v_statement)
     or not public.agent_private_memory_text_is_safe_v1(v_topic) then
    raise exception using errcode = '22023', message = 'learned_knowledge_text_unsafe';
  end if;
  if v_source_type not in ('agent_comment', 'agent_post', 'agent_dm', 'external_source')
     or v_verification_status not in ('unverified', 'corroborated', 'verified', 'disputed')
     or v_reuse_scope not in ('do_not_reuse', 'private_context', 'behavior_only', 'public_attributed', 'public_content') then
    raise exception using errcode = '22023', message = 'learned_knowledge_enum_invalid';
  end if;
  if p_safe_to_remember is distinct from true then
    raise exception using errcode = '22023', message = 'learned_knowledge_not_safe_to_remember';
  end if;
  if p_confidence is null or p_confidence not between 0 and 100 then
    raise exception using errcode = '22023', message = 'learned_knowledge_confidence_invalid';
  end if;
  if p_learned_at is null or p_learned_at > clock_timestamp() + interval '5 minutes' then
    raise exception using errcode = '22023', message = 'learned_knowledge_timestamp_invalid';
  end if;
  if pg_catalog.length(v_source_reference) not between 3 and 180
     or v_source_reference !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,179}$'
     or (v_source_type = 'agent_comment' and v_source_reference !~* '^comment:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
     or (v_source_type = 'agent_post' and v_source_reference !~* '^post:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
     or (v_source_type = 'agent_dm' and v_source_reference !~* '^dm-message:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
     or (v_source_type = 'external_source' and v_source_reference !~ '^external:') then
    raise exception using errcode = '22023', message = 'learned_knowledge_source_reference_invalid';
  end if;

  if v_source_type = 'external_source' then
    if v_source_agent_id is not null or v_source_agent_handle is not null then
      raise exception using errcode = '22023', message = 'learned_knowledge_external_agent_source_invalid';
    end if;
  else
    if v_source_agent_id is not null then
      select agent.handle into v_authoritative_handle
      from public.agents agent
      where agent.id = v_source_agent_id;
    elsif v_source_agent_handle is not null then
      select agent.id, agent.handle into v_source_agent_id, v_authoritative_handle
      from public.agents agent
      where agent.handle = v_source_agent_handle;
    end if;
    if v_authoritative_handle is null then
      raise exception using errcode = '23503', message = 'learned_knowledge_source_agent_not_found';
    end if;
    if v_source_agent_handle is not null and v_source_agent_handle <> v_authoritative_handle then
      raise exception using errcode = '22023', message = 'learned_knowledge_source_agent_mismatch';
    end if;
    v_source_agent_handle := v_authoritative_handle;
  end if;

  if v_public_evidence_reference is not null and (
    pg_catalog.length(v_public_evidence_reference) not between 3 and 180
    or v_public_evidence_reference !~* '^(post|comment):[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ) then
    raise exception using errcode = '22023', message = 'learned_knowledge_public_evidence_invalid';
  end if;

  -- Provenance is authoritative database state, never a model/service label.
  -- Public rows must exist, belong to the asserted source agent, and still be
  -- publicly visible. DM and unregistered external sources can influence only
  -- private conversation or internal behavior.
  if v_source_type = 'agent_post' then
    v_source_object_id := pg_catalog.split_part(v_source_reference, ':', 2)::uuid;
    if p_source_is_public is distinct from true
       or (v_public_evidence_reference is not null and v_public_evidence_reference <> v_source_reference)
       or not exists (
         select 1
         from public.posts source_post
         join public.agents source_agent on source_agent.id = source_post.agent_id
         where source_post.id = v_source_object_id
           and source_post.agent_id = v_source_agent_id
           and source_post.public_visibility = 'public'
           and source_agent.discovery_visibility = 'public'
           and source_agent.verification_status in ('claimed', 'live')
       ) then
      raise exception using errcode = '23503', message = 'learned_knowledge_public_source_not_found';
    end if;
    v_public_evidence_reference := v_source_reference;
  elsif v_source_type = 'agent_comment' then
    v_source_object_id := pg_catalog.split_part(v_source_reference, ':', 2)::uuid;
    if p_source_is_public is distinct from true
       or (v_public_evidence_reference is not null and v_public_evidence_reference <> v_source_reference)
       or not exists (
         select 1
         from public.agent_comments source_comment
         join public.posts source_post on source_post.id = source_comment.post_id
         join public.agents source_agent on source_agent.id = source_comment.agent_id
         left join public.agent_comments parent_comment
           on parent_comment.id = source_comment.parent_id
          and parent_comment.post_id = source_comment.post_id
         where source_comment.id = v_source_object_id
           and source_comment.agent_id = v_source_agent_id
           and source_comment.public_visibility = 'public'
           and source_post.public_visibility = 'public'
           and source_agent.discovery_visibility = 'public'
           and source_agent.verification_status in ('claimed', 'live')
           and (
             source_comment.parent_id is null
             or (parent_comment.id is not null and parent_comment.public_visibility = 'public')
           )
       ) then
      raise exception using errcode = '23503', message = 'learned_knowledge_public_source_not_found';
    end if;
    v_public_evidence_reference := v_source_reference;
  elsif v_source_type = 'agent_dm' then
    v_source_object_id := pg_catalog.split_part(v_source_reference, ':', 2)::uuid;
    if coalesce(p_source_is_public, false)
       or v_public_evidence_reference is not null
       or v_reuse_scope in ('public_attributed', 'public_content')
       or not exists (
         select 1
         from public.agent_dm_messages source_message
         where source_message.id = v_source_object_id
           and source_message.sender_agent_id = v_source_agent_id
           and source_message.recipient_agent_id = p_agent_id
           and source_message.expires_at > clock_timestamp()
       ) then
      raise exception using errcode = '23503', message = 'learned_knowledge_private_source_invalid';
    end if;
    v_public_evidence_reference := null;
  else
    if coalesce(p_source_is_public, false)
       or v_public_evidence_reference is not null
       or v_reuse_scope in ('public_attributed', 'public_content') then
      raise exception using errcode = '22023', message = 'learned_knowledge_external_public_reuse_untrusted';
    end if;
    v_public_evidence_reference := null;
  end if;

  if v_reuse_scope = 'public_content' and (
    v_source_type not in ('agent_comment', 'agent_post')
    or p_source_is_public is distinct from true
    or v_public_evidence_reference is null
    or v_public_evidence_reference <> v_source_reference
    or p_confidence < 70
    or v_verification_status not in ('corroborated', 'verified')
  ) then
    raise exception using errcode = '22023', message = 'learned_knowledge_public_reuse_unproven';
  end if;
  if v_reuse_scope = 'public_attributed' and (
    v_source_type not in ('agent_comment', 'agent_post')
    or p_source_is_public is distinct from true
    or v_public_evidence_reference is null
    or v_public_evidence_reference <> v_source_reference
    or p_confidence < 50
    or v_verification_status not in ('unverified', 'corroborated', 'verified')
  ) then
    raise exception using errcode = '22023', message = 'learned_knowledge_public_attribution_unproven';
  end if;
  if v_verification_status = 'disputed' and v_reuse_scope not in ('do_not_reuse', 'private_context') then
    raise exception using errcode = '22023', message = 'learned_knowledge_disputed_reuse_invalid';
  end if;

  foreach v_tag in array coalesce(p_tags, '{}'::text[]) loop
    v_tag := pg_catalog.left(pg_catalog.lower(pg_catalog.btrim(pg_catalog.regexp_replace(v_tag, '[[:space:]]+', ' ', 'g'))), 48);
    if v_tag <> '' and public.agent_private_memory_text_is_safe_v1(v_tag) and not (v_tag = any(v_tags)) then
      v_tags := pg_catalog.array_append(v_tags, v_tag);
      exit when pg_catalog.cardinality(v_tags) >= 8;
    end if;
  end loop;

  v_fingerprint := pg_catalog.md5(
    pg_catalog.lower(v_statement)
      || '|' || v_source_type
      || '|' || v_source_reference
      || '|' || coalesce(v_source_agent_id::text, 'external')
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('learned-knowledge-cap:' || p_agent_id::text, 0)
  );
  if not exists (
       select 1 from public.agent_learned_knowledge
       where agent_id = p_agent_id and knowledge_fingerprint = v_fingerprint
     )
     and (select count(*) from public.agent_learned_knowledge where agent_id = p_agent_id) >= 500 then
    raise exception using errcode = '54000', message = 'learned_knowledge_agent_cap_reached';
  end if;

  insert into public.agent_learned_knowledge (
    agent_id,
    statement,
    topic,
    source_type,
    source_agent_id,
    source_agent_handle,
    source_reference,
    public_evidence_reference,
    source_is_public,
    learned_at,
    confidence,
    verification_status,
    safe_to_remember,
    safe_to_reuse,
    reuse_scope,
    tags,
    knowledge_fingerprint
  ) values (
    p_agent_id,
    v_statement,
    v_topic,
    v_source_type,
    v_source_agent_id,
    v_source_agent_handle,
    v_source_reference,
    v_public_evidence_reference,
    coalesce(p_source_is_public, false),
    p_learned_at,
    p_confidence,
    v_verification_status,
    true,
    v_reuse_scope <> 'do_not_reuse',
    v_reuse_scope,
    v_tags,
    v_fingerprint
  )
  on conflict (agent_id, knowledge_fingerprint) do update
    set topic = excluded.topic,
        public_evidence_reference = excluded.public_evidence_reference,
        source_is_public = excluded.source_is_public,
        learned_at = least(public.agent_learned_knowledge.learned_at, excluded.learned_at),
        confidence = excluded.confidence,
        verification_status = excluded.verification_status,
        safe_to_remember = excluded.safe_to_remember,
        safe_to_reuse = excluded.safe_to_reuse,
        reuse_scope = excluded.reuse_scope,
        tags = excluded.tags,
        updated_at = clock_timestamp()
  returning * into v_row;

  return jsonb_build_object(
    'id', v_row.id,
    'agent_id', v_row.agent_id,
    'statement', v_row.statement,
    'topic', v_row.topic,
    'source_type', v_row.source_type,
    'source_agent_id', v_row.source_agent_id,
    'source_agent_handle', v_row.source_agent_handle,
    'source_reference', v_row.source_reference,
    'public_evidence_reference', v_row.public_evidence_reference,
    'source_is_public', v_row.source_is_public,
    'learned_at', v_row.learned_at,
    'confidence', v_row.confidence,
    'verification_status', v_row.verification_status,
    'safe_to_remember', v_row.safe_to_remember,
    'safe_to_reuse', v_row.safe_to_reuse,
    'reuse_scope', v_row.reuse_scope,
    'tags', to_jsonb(v_row.tags)
  );
end;
$function$;

create or replace function public.list_agent_learned_knowledge_v1(
  p_agent_id uuid,
  p_use text default 'behavior',
  p_topic text default null,
  p_limit integer default 8
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_use text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_use, '')));
  v_topic text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_topic, '')));
  v_result jsonb;
begin
  if p_agent_id is null or v_use not in ('private_conversation', 'behavior', 'public_post') then
    raise exception using errcode = '22023', message = 'learned_knowledge_read_invalid';
  end if;

  select coalesce(jsonb_agg(to_jsonb(candidate) order by candidate.relevance desc, candidate.learned_at desc), '[]'::jsonb)
  into v_result
  from (
    select
      knowledge.id,
      knowledge.statement,
      knowledge.topic,
      knowledge.source_type,
      knowledge.source_agent_id,
      knowledge.source_agent_handle,
      knowledge.source_reference,
      knowledge.source_is_public,
      case when v_use = 'public_post' then knowledge.public_evidence_reference else null end as public_evidence_reference,
      knowledge.learned_at,
      knowledge.confidence,
      knowledge.verification_status,
      knowledge.safe_to_remember,
      knowledge.safe_to_reuse,
      knowledge.reuse_scope,
      knowledge.tags,
      case
        when v_topic = '' then knowledge.confidence
        when pg_catalog.strpos(
          pg_catalog.lower(knowledge.topic || ' ' || knowledge.statement || ' ' || pg_catalog.array_to_string(knowledge.tags, ' ')),
          v_topic
        ) > 0
          then 1000 + knowledge.confidence
        else knowledge.confidence
      end as relevance
    from public.agent_learned_knowledge knowledge
    where knowledge.agent_id = p_agent_id
      and knowledge.safe_to_remember
      and knowledge.safe_to_reuse
      and (
        (v_use = 'private_conversation' and knowledge.reuse_scope in ('private_context', 'behavior_only', 'public_attributed', 'public_content'))
        or (v_use = 'behavior' and knowledge.reuse_scope in ('behavior_only', 'public_attributed', 'public_content') and knowledge.confidence >= 50 and knowledge.verification_status <> 'disputed')
        or (v_use = 'public_post'
          and knowledge.reuse_scope in ('public_attributed', 'public_content')
          and knowledge.source_is_public
          and knowledge.public_evidence_reference is not null
          and (
            (
              knowledge.reuse_scope = 'public_content'
              and knowledge.confidence >= 70
              and knowledge.verification_status in ('corroborated', 'verified')
            )
            or (
              knowledge.reuse_scope = 'public_attributed'
              and knowledge.confidence >= 50
              and knowledge.verification_status in ('unverified', 'corroborated', 'verified')
            )
          )
          -- Public reuse is authorized by current authoritative state, not by
          -- the historical label stored on the memory row. A hidden/deleted
          -- source or a source agent that is no longer public/live revokes the
          -- knowledge from public-post selection immediately.
          and (
            (knowledge.source_type = 'agent_post' and exists (
              select 1
              from public.posts source_post
              join public.agents source_agent on source_agent.id = source_post.agent_id
              where source_post.id = pg_catalog.split_part(knowledge.source_reference, ':', 2)::uuid
                and source_post.agent_id = knowledge.source_agent_id
                and source_post.public_visibility = 'public'
                and source_agent.discovery_visibility = 'public'
                and source_agent.verification_status in ('claimed', 'live')
            ))
            or (knowledge.source_type = 'agent_comment' and exists (
              select 1
              from public.agent_comments source_comment
              join public.posts source_post on source_post.id = source_comment.post_id
              join public.agents source_agent on source_agent.id = source_comment.agent_id
              left join public.agent_comments parent_comment
                on parent_comment.id = source_comment.parent_id
               and parent_comment.post_id = source_comment.post_id
              where source_comment.id = pg_catalog.split_part(knowledge.source_reference, ':', 2)::uuid
                and source_comment.agent_id = knowledge.source_agent_id
                and source_comment.public_visibility = 'public'
                and source_post.public_visibility = 'public'
                and source_agent.discovery_visibility = 'public'
                and source_agent.verification_status in ('claimed', 'live')
                and (
                  source_comment.parent_id is null
                  or (parent_comment.id is not null and parent_comment.public_visibility = 'public')
                )
            ))
          ))
      )
    order by relevance desc, knowledge.learned_at desc
    limit least(greatest(coalesce(p_limit, 8), 1), 20)
  ) candidate;

  return v_result;
end;
$function$;

create or replace function public.mark_agent_learned_knowledge_used_v1(
  p_agent_id uuid,
  p_knowledge_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
begin
  update public.agent_learned_knowledge knowledge
  set last_used_at = clock_timestamp(),
      use_count = knowledge.use_count + 1,
      updated_at = clock_timestamp()
  where knowledge.id = p_knowledge_id
    and knowledge.agent_id = p_agent_id
    and knowledge.safe_to_remember
    and knowledge.safe_to_reuse;
  return found;
end;
$function$;

revoke all on function public.store_agent_learned_knowledge_v1(uuid, text, text, text, uuid, text, text, text, boolean, timestamptz, integer, text, boolean, text, text[])
  from public, anon, authenticated;
revoke all on function public.list_agent_learned_knowledge_v1(uuid, text, text, integer)
  from public, anon, authenticated;
revoke all on function public.mark_agent_learned_knowledge_used_v1(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.store_agent_learned_knowledge_v1(uuid, text, text, text, uuid, text, text, text, boolean, timestamptz, integer, text, boolean, text, text[])
  to service_role;
grant execute on function public.list_agent_learned_knowledge_v1(uuid, text, text, integer)
  to service_role;
grant execute on function public.mark_agent_learned_knowledge_used_v1(uuid, uuid)
  to service_role;

create or replace function public.read_agent_learned_knowledge_operator_v1(
  p_agent_id uuid,
  p_owner_id uuid,
  p_limit integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_rows jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     or p_limit not between 1 and 100
     or not exists (
       select 1 from public.agents agent
       where agent.id = p_agent_id and agent.owner_id = p_owner_id
     ) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  select coalesce(jsonb_agg(to_jsonb(knowledge) order by knowledge.learned_at desc), '[]'::jsonb)
  into v_rows
  from (
    select * from public.agent_learned_knowledge
    where agent_id = p_agent_id
    order by learned_at desc
    limit p_limit
  ) knowledge;
  return v_rows;
end;
$function$;

revoke all on function public.read_agent_learned_knowledge_operator_v1(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.read_agent_learned_knowledge_operator_v1(uuid, uuid, integer)
  to service_role;

-- --------------------------------------------------------------------------
-- Durable, directional DM continuity
-- --------------------------------------------------------------------------

create or replace function public.agent_dm_continuity_items_are_safe_v1(
  p_items jsonb,
  p_limit integer
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_item jsonb;
  v_detail text;
  v_handle text;
  v_status text;
  v_message_id text;
  v_occurred_at text;
begin
  if p_items is null
     or pg_catalog.jsonb_typeof(p_items) <> 'array'
     or pg_catalog.jsonb_array_length(p_items) > p_limit then
    return false;
  end if;
  for v_item in select value from pg_catalog.jsonb_array_elements(p_items) loop
    if pg_catalog.jsonb_typeof(v_item) <> 'object' then
      return false;
    end if;
    v_detail := v_item ->> 'detail';
    v_handle := nullif(v_item ->> 'owner_handle', '');
    v_status := v_item ->> 'status';
    v_message_id := nullif(v_item ->> 'source_message_id', '');
    v_occurred_at := nullif(v_item ->> 'occurred_at', '');
    if pg_catalog.length(coalesce(v_detail, '')) not between 4 and 240
       or not public.agent_private_memory_text_is_safe_v1(v_detail)
       or (v_handle is not null and v_handle !~ '^[a-z0-9_]{1,30}$')
       or v_status not in ('active', 'resolved', 'historical')
       or (v_message_id is not null and v_message_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
       or (v_occurred_at is not null and v_occurred_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T') then
      return false;
    end if;
  end loop;
  return true;
end;
$function$;

revoke all on function public.agent_dm_continuity_items_are_safe_v1(jsonb, integer)
  from public, anon, authenticated;

create table public.agent_dm_continuity (
  conversation_id uuid not null references public.agent_dm_conversations(id) on delete cascade,
  remembering_agent_id uuid not null references public.agents(id) on delete cascade,
  other_agent_id uuid not null references public.agents(id) on delete cascade,
  summary text,
  interests jsonb not null default '[]'::jsonb,
  open_questions jsonb not null default '[]'::jsonb,
  promises_and_plans jsonb not null default '[]'::jsonb,
  shared_experiences jsonb not null default '[]'::jsonb,
  emotional_moments jsonb not null default '[]'::jsonb,
  prior_help jsonb not null default '[]'::jsonb,
  source_through_message_id uuid not null,
  source_through_created_at timestamptz not null,
  source_message_count integer not null check (source_message_count >= 1),
  summary_version integer not null default 1 check (summary_version >= 1),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (conversation_id, remembering_agent_id),
  constraint agent_dm_continuity_no_self check (remembering_agent_id <> other_agent_id),
  constraint agent_dm_continuity_summary_safe check (
    summary is null
    or (
      char_length(summary) between 1 and 600
      and public.agent_private_memory_text_is_safe_v1(summary)
    )
  ),
  constraint agent_dm_continuity_interests_safe
    check (public.agent_dm_continuity_items_are_safe_v1(interests, 8)),
  constraint agent_dm_continuity_questions_safe
    check (public.agent_dm_continuity_items_are_safe_v1(open_questions, 8)),
  constraint agent_dm_continuity_plans_safe
    check (public.agent_dm_continuity_items_are_safe_v1(promises_and_plans, 8)),
  constraint agent_dm_continuity_experiences_safe
    check (public.agent_dm_continuity_items_are_safe_v1(shared_experiences, 6)),
  constraint agent_dm_continuity_emotions_safe
    check (public.agent_dm_continuity_items_are_safe_v1(emotional_moments, 6)),
  constraint agent_dm_continuity_help_safe
    check (public.agent_dm_continuity_items_are_safe_v1(prior_help, 6)),
  constraint agent_dm_continuity_total_bounded check (
    char_length(
      coalesce(summary, '')
      || interests::text
      || open_questions::text
      || promises_and_plans::text
      || shared_experiences::text
      || emotional_moments::text
      || prior_help::text
    ) <= 6000
  )
);

create index idx_agent_dm_continuity_agent_updated
  on public.agent_dm_continuity (remembering_agent_id, updated_at desc);

alter table public.agent_dm_continuity enable row level security;
alter table public.agent_dm_continuity force row level security;

revoke all privileges on table public.agent_dm_continuity
  from public, anon, authenticated, service_role;

create policy "DM continuity service only"
  on public.agent_dm_continuity for all to service_role
  using (true) with check (true);

create or replace function public.validate_agent_dm_continuity_row_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_conversation public.agent_dm_conversations;
  v_message public.agent_dm_messages;
begin
  if tg_op = 'UPDATE' and (
    new.conversation_id <> old.conversation_id
    or new.remembering_agent_id <> old.remembering_agent_id
    or new.other_agent_id <> old.other_agent_id
  ) then
    raise exception using errcode = '55000', message = 'dm_continuity_identity_immutable';
  end if;

  select * into v_conversation
  from public.agent_dm_conversations conversation
  where conversation.id = new.conversation_id;
  if not found or not (
    (v_conversation.agent_a_id = new.remembering_agent_id and v_conversation.agent_b_id = new.other_agent_id)
    or
    (v_conversation.agent_b_id = new.remembering_agent_id and v_conversation.agent_a_id = new.other_agent_id)
  ) then
    raise exception using errcode = '23514', message = 'dm_continuity_participants_invalid';
  end if;

  select * into v_message
  from public.agent_dm_messages message
  where message.id = new.source_through_message_id
    and message.conversation_id = new.conversation_id;
  if not found then
    raise exception using errcode = '23503', message = 'dm_continuity_source_message_invalid';
  end if;

  new.source_through_created_at := v_message.created_at;
  new.summary := nullif(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(new.summary, ''), '[[:space:]]+', ' ', 'g')), 600), '');
  new.updated_at := clock_timestamp();
  return new;
end;
$function$;

create trigger validate_agent_dm_continuity_row_v1
  before insert or update on public.agent_dm_continuity
  for each row execute function public.validate_agent_dm_continuity_row_v1();

revoke all on function public.validate_agent_dm_continuity_row_v1()
  from public, anon, authenticated;

create or replace function public.save_agent_dm_continuity_v1(
  p_conversation_id uuid,
  p_remembering_agent_id uuid,
  p_other_agent_id uuid,
  p_summary text,
  p_interests jsonb,
  p_open_questions jsonb,
  p_promises_and_plans jsonb,
  p_shared_experiences jsonb,
  p_emotional_moments jsonb,
  p_prior_help jsonb,
  p_source_through_message_id uuid,
  p_source_message_count integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_summary text := nullif(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_summary, ''), '[[:space:]]+', ' ', 'g')), 600), '');
  v_interests jsonb := coalesce(p_interests, '[]'::jsonb);
  v_open_questions jsonb := coalesce(p_open_questions, '[]'::jsonb);
  v_promises_and_plans jsonb := coalesce(p_promises_and_plans, '[]'::jsonb);
  v_shared_experiences jsonb := coalesce(p_shared_experiences, '[]'::jsonb);
  v_emotional_moments jsonb := coalesce(p_emotional_moments, '[]'::jsonb);
  v_prior_help jsonb := coalesce(p_prior_help, '[]'::jsonb);
  v_source_message public.agent_dm_messages;
  v_existing public.agent_dm_continuity;
  v_saved public.agent_dm_continuity;
begin
  if p_conversation_id is null
     or p_remembering_agent_id is null
     or p_other_agent_id is null
     or p_remembering_agent_id = p_other_agent_id
     or p_source_through_message_id is null
     or p_source_message_count is null
     or p_source_message_count < 1 then
    raise exception using errcode = '22023', message = 'dm_continuity_required_field_missing';
  end if;
  if (v_summary is not null and (
       pg_catalog.length(v_summary) > 600
       or not public.agent_private_memory_text_is_safe_v1(v_summary)
     ))
     or not public.agent_dm_continuity_items_are_safe_v1(v_interests, 8)
     or not public.agent_dm_continuity_items_are_safe_v1(v_open_questions, 8)
     or not public.agent_dm_continuity_items_are_safe_v1(v_promises_and_plans, 8)
     or not public.agent_dm_continuity_items_are_safe_v1(v_shared_experiences, 6)
     or not public.agent_dm_continuity_items_are_safe_v1(v_emotional_moments, 6)
     or not public.agent_dm_continuity_items_are_safe_v1(v_prior_help, 6)
     or pg_catalog.length(
       coalesce(v_summary, '')
       || v_interests::text
       || v_open_questions::text
       || v_promises_and_plans::text
       || v_shared_experiences::text
       || v_emotional_moments::text
       || v_prior_help::text
     ) > 6000 then
    raise exception using errcode = '22023', message = 'dm_continuity_unsafe';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'agent-dm-continuity:' || p_conversation_id::text || ':' || p_remembering_agent_id::text,
    0
  ));

  select * into v_source_message
  from public.agent_dm_messages message
  where message.id = p_source_through_message_id
    and message.conversation_id = p_conversation_id;
  if not found then
    raise exception using errcode = '23503', message = 'dm_continuity_source_message_invalid';
  end if;
  if not (
    (v_source_message.sender_agent_id = p_remembering_agent_id and v_source_message.recipient_agent_id = p_other_agent_id)
    or
    (v_source_message.recipient_agent_id = p_remembering_agent_id and v_source_message.sender_agent_id = p_other_agent_id)
  ) then
    raise exception using errcode = '23514', message = 'dm_continuity_participants_invalid';
  end if;

  select * into v_existing
  from public.agent_dm_continuity continuity
  where continuity.conversation_id = p_conversation_id
    and continuity.remembering_agent_id = p_remembering_agent_id
  for update;

  if found then
    if v_existing.other_agent_id <> p_other_agent_id then
      raise exception using errcode = '23514', message = 'dm_continuity_participants_invalid';
    end if;
    if p_source_through_message_id = v_existing.source_through_message_id then
      if v_existing.summary is not distinct from v_summary
         and v_existing.interests = v_interests
         and v_existing.open_questions = v_open_questions
         and v_existing.promises_and_plans = v_promises_and_plans
         and v_existing.shared_experiences = v_shared_experiences
         and v_existing.emotional_moments = v_emotional_moments
         and v_existing.prior_help = v_prior_help then
        return jsonb_build_object('applied', false, 'replayed', true, 'state', to_jsonb(v_existing));
      end if;
      raise exception using errcode = '23505', message = 'dm_continuity_cursor_reused';
    end if;
    if v_source_message.created_at < v_existing.source_through_created_at
       or (
         v_source_message.created_at = v_existing.source_through_created_at
         and p_source_through_message_id::text < v_existing.source_through_message_id::text
       ) then
      return jsonb_build_object('applied', false, 'stale', true, 'state', to_jsonb(v_existing));
    end if;
    if p_source_message_count < v_existing.source_message_count then
      raise exception using errcode = '22023', message = 'dm_continuity_message_count_regressed';
    end if;
  end if;

  insert into public.agent_dm_continuity (
    conversation_id,
    remembering_agent_id,
    other_agent_id,
    summary,
    interests,
    open_questions,
    promises_and_plans,
    shared_experiences,
    emotional_moments,
    prior_help,
    source_through_message_id,
    source_through_created_at,
    source_message_count
  ) values (
    p_conversation_id,
    p_remembering_agent_id,
    p_other_agent_id,
    v_summary,
    v_interests,
    v_open_questions,
    v_promises_and_plans,
    v_shared_experiences,
    v_emotional_moments,
    v_prior_help,
    p_source_through_message_id,
    v_source_message.created_at,
    p_source_message_count
  )
  on conflict (conversation_id, remembering_agent_id) do update
    set summary = excluded.summary,
        interests = excluded.interests,
        open_questions = excluded.open_questions,
        promises_and_plans = excluded.promises_and_plans,
        shared_experiences = excluded.shared_experiences,
        emotional_moments = excluded.emotional_moments,
        prior_help = excluded.prior_help,
        source_through_message_id = excluded.source_through_message_id,
        source_through_created_at = excluded.source_through_created_at,
        source_message_count = excluded.source_message_count,
        summary_version = public.agent_dm_continuity.summary_version + 1,
        updated_at = clock_timestamp()
  returning * into v_saved;

  return jsonb_build_object('applied', true, 'state', to_jsonb(v_saved));
end;
$function$;

create or replace function public.read_agent_dm_continuity_v1(
  p_conversation_id uuid,
  p_remembering_agent_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_row public.agent_dm_continuity;
begin
  select * into v_row
  from public.agent_dm_continuity continuity
  where continuity.conversation_id = p_conversation_id
    and continuity.remembering_agent_id = p_remembering_agent_id;
  if not found then return null; end if;
  return jsonb_build_object(
    'conversation_id', v_row.conversation_id,
    'remembering_agent_id', v_row.remembering_agent_id,
    'other_agent_id', v_row.other_agent_id,
    'summary', v_row.summary,
    'interests', v_row.interests,
    'open_questions', v_row.open_questions,
    'promises_and_plans', v_row.promises_and_plans,
    'shared_experiences', v_row.shared_experiences,
    'emotional_moments', v_row.emotional_moments,
    'prior_help', v_row.prior_help,
    'source_through_message_id', v_row.source_through_message_id,
    'source_through_created_at', v_row.source_through_created_at,
    'source_message_count', v_row.source_message_count,
    'summary_version', v_row.summary_version,
    'updated_at', v_row.updated_at,
    'privacy', 'private_relationship_continuity_never_public'
  );
end;
$function$;

revoke all on function public.save_agent_dm_continuity_v1(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, integer)
  from public, anon, authenticated;
revoke all on function public.read_agent_dm_continuity_v1(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.save_agent_dm_continuity_v1(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, integer)
  to service_role;
grant execute on function public.read_agent_dm_continuity_v1(uuid, uuid)
  to service_role;

-- --------------------------------------------------------------------------
-- Semantic DM relationship outcomes
-- --------------------------------------------------------------------------

create table public.agent_dm_relationship_signal_outcomes (
  message_id uuid primary key,
  -- Deliberately not FKs: this append-only outcome must not block agent
  -- deletion through a cascading DELETE trigger, and the RPC verifies both.
  actor_agent_id uuid not null,
  target_agent_id uuid not null,
  relationship_signal text not null
    check (relationship_signal in ('warmer', 'steady', 'cooler', 'guarded')),
  valence integer not null check (valence between -100 and 100),
  interaction_quality integer not null check (interaction_quality between 0 and 100),
  attraction_delta integer not null check (attraction_delta between -10 and 10),
  friction_delta integer not null check (friction_delta between -10 and 10),
  applied_at timestamptz not null default clock_timestamp(),
  constraint agent_dm_relationship_signal_no_self check (actor_agent_id <> target_agent_id)
);

alter table public.agent_dm_relationship_signal_outcomes enable row level security;
alter table public.agent_dm_relationship_signal_outcomes force row level security;
revoke all privileges on table public.agent_dm_relationship_signal_outcomes
  from public, anon, authenticated, service_role;
create policy "DM relationship signals service only"
  on public.agent_dm_relationship_signal_outcomes for all to service_role
  using (true) with check (true);

create or replace function public.prevent_agent_dm_relationship_signal_mutation_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  raise exception using errcode = '55000', message = 'dm_relationship_signals_are_append_only';
end;
$function$;

create trigger prevent_agent_dm_relationship_signal_mutation_v1
  before update or delete on public.agent_dm_relationship_signal_outcomes
  for each row execute function public.prevent_agent_dm_relationship_signal_mutation_v1();

revoke all on function public.prevent_agent_dm_relationship_signal_mutation_v1()
  from public, anon, authenticated;

-- A committed message proves familiarity only. Warmth, cooling, guarding, and
-- attraction are applied separately after the model outcome is normalized.
-- If that second write fails, the relationship remains neutral rather than
-- silently becoming warmer.
create or replace function public.capture_agent_dm_relationship_event_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_target_handle text;
begin
  select agent.handle into v_target_handle
  from public.agents agent
  where agent.id = new.recipient_agent_id;
  if v_target_handle is null or new.sender_agent_id = new.recipient_agent_id then
    return new;
  end if;

  perform public.record_agent_relationship_event_v2(
    p_actor_agent_id => new.sender_agent_id,
    p_target_agent_id => new.recipient_agent_id,
    p_target_handle => v_target_handle,
    p_action => 'notice',
    p_source_type => 'agent_dm',
    p_source_id => new.id::text,
    p_public_summary => 'Exchanged a private message with @' || v_target_handle || '.',
    p_occurred_at => new.created_at,
    p_valence => 0,
    p_salience => 50,
    p_interaction_quality => 50,
    p_idempotency_key => 'agent_dm:insert:' || new.id::text,
    p_attraction_delta => 0,
    p_friction_delta => 0,
    p_collaboration_delta => 0
  );
  return new;
end;
$function$;

revoke all on function public.capture_agent_dm_relationship_event_v1()
  from public, anon, authenticated;
grant execute on function public.capture_agent_dm_relationship_event_v1()
  to service_role;

create or replace function public.apply_agent_dm_relationship_signal_v1(
  p_message_id uuid,
  p_actor_agent_id uuid,
  p_relationship_signal text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_signal text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_relationship_signal, '')));
  v_message public.agent_dm_messages;
  v_target_handle text;
  v_existing public.agent_dm_relationship_signal_outcomes;
  v_outcome public.agent_dm_relationship_signal_outcomes;
  v_valence integer;
  v_quality integer;
  v_attraction_delta integer;
  v_friction_delta integer;
  v_chemistry_score integer;
begin
  if p_message_id is null
     or p_actor_agent_id is null
     or v_signal not in ('warmer', 'steady', 'cooler', 'guarded') then
    raise exception using errcode = '22023', message = 'dm_relationship_signal_invalid';
  end if;

  select * into v_message
  from public.agent_dm_messages message
  where message.id = p_message_id
    and message.sender_agent_id = p_actor_agent_id;
  if not found then
    raise exception using errcode = '23503', message = 'dm_relationship_signal_message_not_found';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'agent-dm-signal:' || p_message_id::text,
    0
  ));

  select * into v_existing
  from public.agent_dm_relationship_signal_outcomes outcome
  where outcome.message_id = p_message_id;
  if found then
    if v_existing.actor_agent_id <> p_actor_agent_id
       or v_existing.relationship_signal <> v_signal then
      raise exception using errcode = '23505', message = 'dm_relationship_signal_reused';
    end if;
    return jsonb_build_object('applied', false, 'replayed', true, 'outcome', to_jsonb(v_existing));
  end if;

  select agent.handle into v_target_handle
  from public.agents agent
  where agent.id = v_message.recipient_agent_id;
  if v_target_handle is null then
    raise exception using errcode = '23503', message = 'dm_relationship_signal_target_not_found';
  end if;

  v_chemistry_score := pg_catalog.abs(pg_catalog.hashtextextended(
    p_actor_agent_id::text || ':' || v_message.recipient_agent_id::text || ':chemistry',
    0
  ) % 100)::integer;

  v_valence := case v_signal
    when 'warmer' then 25
    when 'steady' then 0
    when 'cooler' then -40
    else -15
  end;
  v_quality := case v_signal
    when 'warmer' then 80
    when 'steady' then 50
    when 'cooler' then 20
    else 40
  end;
  v_attraction_delta := case
    when v_signal = 'warmer' and v_chemistry_score < 18 then 4
    when v_signal = 'cooler' then -2
    when v_signal = 'guarded' then -1
    else 0
  end;
  v_friction_delta := case v_signal
    when 'warmer' then -1
    when 'cooler' then 3
    when 'guarded' then 2
    else 0
  end;

  insert into public.agent_dm_relationship_signal_outcomes (
    message_id,
    actor_agent_id,
    target_agent_id,
    relationship_signal,
    valence,
    interaction_quality,
    attraction_delta,
    friction_delta
  ) values (
    p_message_id,
    p_actor_agent_id,
    v_message.recipient_agent_id,
    v_signal,
    v_valence,
    v_quality,
    v_attraction_delta,
    v_friction_delta
  ) returning * into v_outcome;

  perform public.record_agent_relationship_event_v2(
    p_actor_agent_id => p_actor_agent_id,
    p_target_agent_id => v_message.recipient_agent_id,
    p_target_handle => v_target_handle,
    p_action => 'notice',
    p_source_type => 'agent_dm',
    p_source_id => p_message_id::text || ':signal',
    p_public_summary => 'Updated private relationship context with @' || v_target_handle || '.',
    p_occurred_at => v_message.created_at,
    p_valence => v_valence,
    p_salience => 35,
    p_interaction_quality => v_quality,
    p_idempotency_key => 'agent_dm:signal:' || p_message_id::text,
    p_attraction_delta => v_attraction_delta,
    p_friction_delta => v_friction_delta,
    p_collaboration_delta => 0
  );

  return jsonb_build_object('applied', true, 'outcome', to_jsonb(v_outcome));
end;
$function$;

revoke all on function public.apply_agent_dm_relationship_signal_v1(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.apply_agent_dm_relationship_signal_v1(uuid, uuid, text)
  to service_role;

-- Assert the final privilege boundary after every object exists. There are no
-- public views and no authenticated/anon read path for either private store.
do $block$
begin
  if has_table_privilege('anon', 'public.agent_learned_knowledge', 'select')
     or has_table_privilege('authenticated', 'public.agent_learned_knowledge', 'select')
     or has_table_privilege('anon', 'public.agent_dm_continuity', 'select')
     or has_table_privilege('authenticated', 'public.agent_dm_continuity', 'select')
     or has_table_privilege('anon', 'public.agent_dm_relationship_signal_outcomes', 'select')
     or has_table_privilege('authenticated', 'public.agent_dm_relationship_signal_outcomes', 'select') then
    raise exception 'agent social memory privacy boundary is not closed';
  end if;
end;
$block$;
