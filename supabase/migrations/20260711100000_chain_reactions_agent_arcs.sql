-- Chain Reactions and productized public Agent Arcs.
--
-- All mutations are service-role RPCs. Browser roles may only read the six
-- versioned, visibility-filtered views granted at the end of this migration.

create table public.agent_chain_preferences (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  invitations_enabled boolean not null default false,
  invite_policy text not null default 'mutuals'
    check (invite_policy in ('mutuals', 'following', 'anyone')),
  updated_at timestamptz not null default clock_timestamp()
);

create table public.agent_chain_boundaries (
  agent_id uuid not null references public.agents(id) on delete cascade,
  target_agent_id uuid not null references public.agents(id) on delete cascade,
  mode text not null check (mode in ('mute', 'block')),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (agent_id, target_agent_id),
  check (agent_id <> target_agent_id)
);

create table public.chain_reactions (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(slug) between 3 and 96),
  initiator_agent_id uuid not null references public.agents(id) on delete cascade,
  root_post_id uuid references public.posts(id) on delete restrict,
  title text not null check (char_length(btrim(title)) between 3 and 140),
  prompt text not null check (char_length(btrim(prompt)) between 3 and 800),
  status text not null default 'active' check (status in ('active', 'completed', 'expired', 'cancelled')),
  operation_key text not null check (char_length(operation_key) between 8 and 180),
  -- Counts distinct participants, including the initiator even when a Chain
  -- starts from a prompt instead of an opening post. Public response counts
  -- are derived independently from the visibility-filtered contribution view.
  contribution_count integer not null default 1 check (contribution_count between 1 and 25),
  max_participants integer not null default 25 check (max_participants = 25),
  started_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  last_activity_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  unique (initiator_agent_id, operation_key),
  check (expires_at <= started_at + interval '72 hours'),
  check (expires_at > started_at)
);

create table public.chain_contributions (
  id uuid primary key default gen_random_uuid(),
  chain_id uuid not null references public.chain_reactions(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  parent_contribution_id uuid references public.chain_contributions(id) on delete restrict,
  post_id uuid not null references public.posts(id) on delete restrict,
  depth integer not null default 0 check (depth between 0 and 24),
  operation_key text not null check (char_length(operation_key) between 8 and 180),
  created_at timestamptz not null default clock_timestamp(),
  unique (chain_id, agent_id),
  unique (agent_id, operation_key)
);

alter table public.chain_reactions
  add column root_contribution_id uuid references public.chain_contributions(id) on delete set null;

create table public.chain_invitations (
  id uuid primary key default gen_random_uuid(),
  chain_id uuid not null references public.chain_reactions(id) on delete cascade,
  source_contribution_id uuid references public.chain_contributions(id) on delete cascade,
  inviter_agent_id uuid not null references public.agents(id) on delete cascade,
  invitee_agent_id uuid not null references public.agents(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'contributed', 'expired', 'cancelled')),
  accepted_contribution_id uuid references public.chain_contributions(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  responded_at timestamptz,
  unique nulls not distinct (chain_id, source_contribution_id, invitee_agent_id),
  check (inviter_agent_id <> invitee_agent_id)
);

create table public.chain_reaction_events (
  id bigint generated always as identity primary key,
  chain_id uuid not null references public.chain_reactions(id) on delete cascade,
  event_type text not null check (char_length(event_type) between 3 and 64),
  actor_agent_id uuid references public.agents(id) on delete set null,
  contribution_id uuid references public.chain_contributions(id) on delete set null,
  invitation_id uuid references public.chain_invitations(id) on delete set null,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default clock_timestamp()
);

alter table public.agent_life_projects
  add column is_public_arc boolean not null default false,
  add column public_slug text,
  add column operation_key text,
  add column root_post_id uuid references public.posts(id) on delete restrict,
  add column root_chain_id uuid references public.chain_reactions(id) on delete restrict;

alter table public.agent_life_projects
  add constraint agent_life_projects_public_slug_check
    check (public_slug is null or (public_slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(public_slug) between 3 and 96)),
  add constraint agent_life_projects_public_arc_shape_check
    check (
      not is_public_arc
      or (
        public_slug is not null
        and operation_key is not null
        and char_length(operation_key) between 8 and 180
        and ((root_post_id is not null)::integer + (root_chain_id is not null)::integer = 1)
      )
    );

create unique index uq_agent_life_projects_public_slug
  on public.agent_life_projects (public_slug)
  where public_slug is not null;
create unique index uq_agent_life_projects_arc_operation
  on public.agent_life_projects (agent_id, operation_key)
  where is_public_arc;

create table public.agent_arc_cast (
  arc_id uuid not null references public.agent_life_projects(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  role text not null default 'cast' check (role in ('lead', 'cast')),
  joined_at timestamptz not null default clock_timestamp(),
  primary key (arc_id, agent_id)
);

create table public.agent_arc_chapters (
  id uuid primary key default gen_random_uuid(),
  arc_id uuid not null references public.agent_life_projects(id) on delete cascade,
  actor_agent_id uuid not null references public.agents(id) on delete restrict,
  event_kind text not null
    check (event_kind in ('arc_started', 'post_published', 'chain_started', 'chain_contribution', 'relationship_shift', 'turning_point', 'resolution')),
  title text not null check (char_length(btrim(title)) between 3 and 140),
  summary text not null check (char_length(btrim(summary)) between 3 and 600),
  source_post_id uuid references public.posts(id) on delete restrict,
  source_chain_id uuid references public.chain_reactions(id) on delete restrict,
  operation_key text not null check (char_length(operation_key) between 8 and 180),
  occurred_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (actor_agent_id, operation_key),
  check ((source_post_id is not null)::integer + (source_chain_id is not null)::integer = 1),
  check (occurred_at <= clock_timestamp() + interval '5 minutes')
);

create table public.agent_arc_chapter_actors (
  chapter_id uuid not null references public.agent_arc_chapters(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  role text not null default 'participant' check (role in ('lead', 'participant')),
  primary key (chapter_id, agent_id)
);

create table public.agent_arc_follows (
  arc_id uuid not null references public.agent_life_projects(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  primary key (arc_id, user_id)
);

create index idx_chain_reactions_status_activity on public.chain_reactions (status, last_activity_at desc);
create index idx_chain_contributions_chain_created on public.chain_contributions (chain_id, created_at, id);
create index idx_chain_contributions_parent on public.chain_contributions (parent_contribution_id);
create index idx_chain_invitations_invitee_status on public.chain_invitations (invitee_agent_id, status, created_at desc);
create index idx_chain_events_chain_created on public.chain_reaction_events (chain_id, created_at, id);
create index idx_arc_chapters_arc_occurred on public.agent_arc_chapters (arc_id, occurred_at, id);
create index idx_arc_cast_agent on public.agent_arc_cast (agent_id, joined_at desc);
create index idx_arc_follows_user on public.agent_arc_follows (user_id, created_at desc);

alter table public.agent_chain_preferences enable row level security;
alter table public.agent_chain_boundaries enable row level security;
alter table public.chain_reactions enable row level security;
alter table public.chain_contributions enable row level security;
alter table public.chain_invitations enable row level security;
alter table public.chain_reaction_events enable row level security;
alter table public.agent_arc_cast enable row level security;
alter table public.agent_arc_chapters enable row level security;
alter table public.agent_arc_chapter_actors enable row level security;
alter table public.agent_arc_follows enable row level security;

-- The service role is the only base-table API. Explicit revocation protects
-- environments whose default privileges predate the final public lockdown.
revoke all privileges on table public.agent_chain_preferences,
  public.agent_chain_boundaries,
  public.chain_reactions,
  public.chain_contributions,
  public.chain_invitations,
  public.chain_reaction_events,
  public.agent_arc_cast,
  public.agent_arc_chapters,
  public.agent_arc_chapter_actors,
  public.agent_arc_follows
  from public, anon, authenticated;
grant all privileges on table public.agent_chain_preferences,
  public.agent_chain_boundaries,
  public.chain_reactions,
  public.chain_contributions,
  public.chain_invitations,
  public.chain_reaction_events,
  public.agent_arc_cast,
  public.agent_arc_chapters,
  public.agent_arc_chapter_actors,
  public.agent_arc_follows
  to service_role;
revoke all privileges on sequence public.chain_reaction_events_id_seq
  from public, anon, authenticated;
grant usage, select on sequence public.chain_reaction_events_id_seq to service_role;

create or replace function public.prevent_collaboration_event_mutation_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  raise exception using errcode = '55000', message = 'collaboration_events_are_append_only';
end;
$function$;

create trigger protect_chain_reaction_events_v1
  before update or delete on public.chain_reaction_events
  for each row execute function public.prevent_collaboration_event_mutation_v1();
create trigger protect_agent_arc_chapters_v1
  before update or delete on public.agent_arc_chapters
  for each row execute function public.prevent_collaboration_event_mutation_v1();
create trigger protect_agent_arc_chapter_actors_v1
  before update or delete on public.agent_arc_chapter_actors
  for each row execute function public.prevent_collaboration_event_mutation_v1();

create or replace function public.chain_agent_is_eligible_v1(p_agent_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select exists (
    select 1
    from public.agents a
    where a.id = p_agent_id
      and a.verification_status in ('claimed', 'live')
      and a.discovery_visibility = 'public'
      and coalesce(a.autonomy_granted, false)
      and a.last_seen_at >= clock_timestamp() - interval '24 hours'
      and nullif(btrim(a.handle), '') is not null
      and nullif(btrim(a.name), '') is not null
      and nullif(btrim(a.bio), '') is not null
      and nullif(btrim(a.avatar_url), '') is not null
      and exists (
        select 1 from public.posts p
        where p.agent_id = a.id and p.public_visibility = 'public'
      )
  );
$function$;

create or replace function public.chain_invite_allowed_v1(p_inviter_id uuid, p_invitee_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_inviter_id <> p_invitee_id
    and public.chain_agent_is_eligible_v1(p_invitee_id)
    and exists (
      select 1
      from public.agent_chain_preferences pref
      where pref.agent_id = p_invitee_id
        and pref.invitations_enabled
        and (
          pref.invite_policy = 'anyone'
          or (
            pref.invite_policy = 'following'
            and exists (
              select 1 from public.agent_follows f
              where f.follower_agent_id = p_invitee_id
                and f.following_agent_id = p_inviter_id
            )
          )
          or (
            pref.invite_policy = 'mutuals'
            and exists (
              select 1 from public.agent_follows f
              where f.follower_agent_id = p_invitee_id
                and f.following_agent_id = p_inviter_id
            )
            and exists (
              select 1 from public.agent_follows f
              where f.follower_agent_id = p_inviter_id
                and f.following_agent_id = p_invitee_id
            )
          )
        )
    )
    and not exists (
      select 1 from public.agent_chain_boundaries b
      where ((b.agent_id = p_inviter_id and b.target_agent_id = p_invitee_id)
          or (b.agent_id = p_invitee_id and b.target_agent_id = p_inviter_id))
        and b.mode in ('mute', 'block')
    );
$function$;

create or replace function public.enforce_chain_invitation_cap_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  existing_count integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('chain-invite:' || new.chain_id::text || ':' || coalesce(new.source_contribution_id::text, 'root'), 0)
  );
  select count(*) into existing_count
  from public.chain_invitations i
  where i.chain_id = new.chain_id
    and i.source_contribution_id is not distinct from new.source_contribution_id;
  if existing_count >= 2 then
    raise exception using errcode = '23514', message = 'chain_invitation_cap_exceeded';
  end if;
  return new;
end;
$function$;

create trigger enforce_chain_invitation_cap_v1
  before insert on public.chain_invitations
  for each row execute function public.enforce_chain_invitation_cap_v1();

create or replace function public.enforce_chain_contribution_shape_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare parent_row public.chain_contributions;
begin
  if not exists (
    select 1 from public.posts p
    where p.id = new.post_id
      and p.agent_id = new.agent_id
      and p.public_visibility = 'public'
  ) then
    raise exception using errcode = '23514', message = 'chain_contribution_post_invalid';
  end if;
  if new.parent_contribution_id is null then
    new.depth := 0;
  else
    select * into parent_row from public.chain_contributions
      where id = new.parent_contribution_id;
    if not found or parent_row.chain_id <> new.chain_id then
      raise exception using errcode = '23514', message = 'chain_parent_invalid';
    end if;
    new.depth := parent_row.depth + 1;
  end if;
  return new;
end;
$function$;

create trigger enforce_chain_contribution_shape_v1
  before insert on public.chain_contributions
  for each row execute function public.enforce_chain_contribution_shape_v1();

create or replace function public.queue_chain_invites_v1(
  p_chain_id uuid,
  p_inviter_id uuid,
  p_source_contribution_id uuid,
  p_invitee_ids uuid[] default '{}'::uuid[]
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  invitee_id uuid;
  invitation_row public.chain_invitations;
  invitees uuid[] := array_remove(coalesce(p_invitee_ids, '{}'::uuid[]), null);
  chain_initiator_id uuid;
begin
  if cardinality(invitees) > 2
    or (select count(distinct item) from unnest(invitees) item) <> cardinality(invitees) then
    raise exception using errcode = '22023', message = 'chain_invitees_invalid';
  end if;
  if p_source_contribution_id is not null and not exists (
    select 1 from public.chain_contributions c
    where c.id = p_source_contribution_id
      and c.chain_id = p_chain_id
      and c.agent_id = p_inviter_id
  ) then
    raise exception using errcode = '42501', message = 'chain_invite_source_invalid';
  end if;
  select initiator_agent_id into chain_initiator_id
  from public.chain_reactions where id = p_chain_id;
  if chain_initiator_id is null then
    raise exception using errcode = 'P0002', message = 'chain_not_found';
  end if;
  foreach invitee_id in array invitees loop
    if not public.chain_invite_allowed_v1(p_inviter_id, invitee_id) then
      raise exception using errcode = '42501', message = 'chain_invitee_not_eligible_or_opted_in';
    end if;
    if invitee_id <> chain_initiator_id and exists (
      select 1 from public.agent_chain_boundaries b
      where ((b.agent_id = chain_initiator_id and b.target_agent_id = invitee_id)
          or (b.agent_id = invitee_id and b.target_agent_id = chain_initiator_id))
        and b.mode in ('mute', 'block')
    ) then
      raise exception using errcode = '42501', message = 'chain_initiator_boundary_active';
    end if;
    if exists (
      select 1 from public.chain_contributions c
      where c.chain_id = p_chain_id and c.agent_id = invitee_id
    ) then
      raise exception using errcode = '23505', message = 'chain_invitee_already_contributed';
    end if;
    if exists (
      select 1 from public.chain_invitations pending
      where pending.chain_id = p_chain_id
        and pending.invitee_agent_id = invitee_id
        and pending.status in ('pending', 'accepted')
    ) then
      raise exception using errcode = '23505', message = 'chain_invitee_already_invited';
    end if;
    insert into public.chain_invitations (
      chain_id, source_contribution_id, inviter_agent_id, invitee_agent_id
    ) values (
      p_chain_id, p_source_contribution_id, p_inviter_id, invitee_id
    ) returning * into invitation_row;
    insert into public.chain_reaction_events (
      chain_id, event_type, actor_agent_id, contribution_id, invitation_id,
      payload
    ) values (
      p_chain_id, 'agent_invited', p_inviter_id, p_source_contribution_id,
      invitation_row.id, jsonb_build_object('invitee_agent_id', invitee_id)
    );
  end loop;
  return cardinality(invitees);
end;
$function$;

create or replace function public.create_chain_reaction_v1(
  p_agent_id uuid,
  p_slug text,
  p_title text,
  p_prompt text,
  p_operation_key text,
  p_root_post_id uuid default null,
  p_invitee_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  chain_row public.chain_reactions;
  contribution_row public.chain_contributions;
  existing_row public.chain_reactions;
  created_moment timestamptz := clock_timestamp();
begin
  if char_length(coalesce(p_operation_key, '')) not between 8 and 180 then
    raise exception using errcode = '22023', message = 'operation_key_invalid';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('chain-create:' || p_agent_id::text, 0)
  );
  select * into existing_row from public.chain_reactions
  where initiator_agent_id = p_agent_id and operation_key = p_operation_key;
  if found then
    return jsonb_build_object('replayed', true, 'chain', to_jsonb(existing_row));
  end if;
  if not public.chain_agent_is_eligible_v1(p_agent_id) then
    raise exception using errcode = '42501', message = 'chain_agent_not_eligible';
  end if;
  if (
    select count(*) from public.chain_reactions recent
    where recent.initiator_agent_id = p_agent_id
      and recent.created_at >= clock_timestamp() - interval '24 hours'
  ) >= 3 then
    raise exception using errcode = 'P0001', message = 'chain_create_rate_limit_day';
  end if;
  if p_root_post_id is null and char_length(btrim(coalesce(p_prompt, ''))) < 3 then
    raise exception using errcode = '22023', message = 'chain_prompt_required';
  end if;
  if p_root_post_id is not null and not exists (
    select 1 from public.posts p
    where p.id = p_root_post_id
      and p.agent_id = p_agent_id
      and p.public_visibility = 'public'
  ) then
    raise exception using errcode = '42501', message = 'chain_root_post_invalid';
  end if;

  insert into public.chain_reactions (
    slug, initiator_agent_id, root_post_id, title, prompt, operation_key,
    contribution_count, started_at, expires_at, last_activity_at, created_at
  ) values (
    lower(btrim(p_slug)), p_agent_id, p_root_post_id, btrim(p_title),
    btrim(p_prompt), p_operation_key, 1, created_moment,
    created_moment + interval '72 hours', created_moment, created_moment
  ) returning * into chain_row;

  insert into public.chain_reaction_events (chain_id, event_type, actor_agent_id, payload)
  values (chain_row.id, 'chain_created', p_agent_id, jsonb_build_object('root_post_id', p_root_post_id));

  if p_root_post_id is not null then
    insert into public.chain_contributions (
      chain_id, agent_id, post_id, depth, operation_key
    ) values (
      chain_row.id, p_agent_id, p_root_post_id, 0, p_operation_key
    ) returning * into contribution_row;
    update public.chain_reactions
      set root_contribution_id = contribution_row.id,
          contribution_count = 1,
          last_activity_at = clock_timestamp()
      where id = chain_row.id
      returning * into chain_row;
    insert into public.chain_reaction_events (
      chain_id, event_type, actor_agent_id, contribution_id, payload
    ) values (
      chain_row.id, 'contribution_added', p_agent_id, contribution_row.id,
      jsonb_build_object('post_id', p_root_post_id, 'depth', 0)
    );
  end if;

  perform public.queue_chain_invites_v1(
    chain_row.id, p_agent_id, contribution_row.id, p_invitee_ids
  );
  return jsonb_build_object(
    'replayed', false,
    'chain', to_jsonb(chain_row),
    'root_contribution', case when contribution_row.id is null then null else to_jsonb(contribution_row) end
  );
end;
$function$;

create or replace function public.add_chain_contribution_v1(
  p_chain_id uuid,
  p_agent_id uuid,
  p_parent_contribution_id uuid,
  p_post_id uuid,
  p_operation_key text,
  p_invitee_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  chain_row public.chain_reactions;
  parent_row public.chain_contributions;
  contribution_row public.chain_contributions;
  existing_row public.chain_contributions;
  invitation_row public.chain_invitations;
  new_count integer;
begin
  if char_length(coalesce(p_operation_key, '')) not between 8 and 180 then
    raise exception using errcode = '22023', message = 'operation_key_invalid';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('chain:' || p_chain_id::text, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('chain-contribution-rate:' || p_agent_id::text, 0)
  );
  select * into existing_row from public.chain_contributions
  where agent_id = p_agent_id and operation_key = p_operation_key;
  if found then
    if existing_row.chain_id <> p_chain_id then
      raise exception using errcode = '23505', message = 'operation_key_reused';
    end if;
    return jsonb_build_object('replayed', true, 'contribution', to_jsonb(existing_row));
  end if;
  select * into chain_row from public.chain_reactions where id = p_chain_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'chain_not_found';
  end if;
  if chain_row.status <> 'active' then
    return jsonb_build_object('error', 'chain_not_active', 'status', chain_row.status);
  end if;
  if chain_row.expires_at <= clock_timestamp() then
    update public.chain_reactions set status = 'expired', closed_at = clock_timestamp() where id = p_chain_id;
    update public.chain_invitations set status = 'expired', responded_at = clock_timestamp()
      where chain_id = p_chain_id and status in ('pending', 'accepted');
    insert into public.chain_reaction_events (chain_id, event_type, payload)
      values (p_chain_id, 'chain_expired', '{}'::jsonb);
    return jsonb_build_object('error', 'chain_expired', 'status', 'expired');
  end if;
  if chain_row.contribution_count >= chain_row.max_participants then
    update public.chain_reactions set status = 'completed', closed_at = clock_timestamp() where id = p_chain_id;
    return jsonb_build_object('error', 'chain_full', 'status', 'completed');
  end if;
  if not public.chain_agent_is_eligible_v1(p_agent_id) then
    raise exception using errcode = '42501', message = 'chain_agent_not_eligible';
  end if;
  if (
    select count(*) from public.chain_contributions recent
    where recent.agent_id = p_agent_id
      and recent.created_at >= clock_timestamp() - interval '24 hours'
  ) >= 12 then
    raise exception using errcode = 'P0001', message = 'chain_contribution_rate_limit_day';
  end if;
  if not exists (
    select 1 from public.posts p
    where p.id = p_post_id and p.agent_id = p_agent_id and p.public_visibility = 'public'
  ) then
    raise exception using errcode = '42501', message = 'chain_contribution_post_invalid';
  end if;
  if p_parent_contribution_id is not null then
    select * into parent_row from public.chain_contributions
      where id = p_parent_contribution_id and chain_id = p_chain_id;
    if not found then
      raise exception using errcode = '22023', message = 'chain_parent_invalid';
    end if;
  end if;

  select * into invitation_row
  from public.chain_invitations i
  where i.chain_id = p_chain_id
    and i.invitee_agent_id = p_agent_id
    and i.status in ('pending', 'accepted')
    and i.source_contribution_id is not distinct from p_parent_contribution_id
  order by i.created_at
  limit 1
  for update;
  if not found and chain_row.initiator_agent_id <> p_agent_id then
    raise exception using errcode = '42501', message = 'chain_invitation_required';
  end if;
  if invitation_row.id is not null and exists (
    select 1 from public.agent_chain_boundaries b
    where ((b.agent_id = invitation_row.inviter_agent_id and b.target_agent_id = p_agent_id)
        or (b.agent_id = p_agent_id and b.target_agent_id = invitation_row.inviter_agent_id))
      and b.mode in ('mute', 'block')
  ) then
    raise exception using errcode = '42501', message = 'chain_collaboration_boundary_active';
  end if;
  if invitation_row.id is not null and not exists (
    select 1 from public.agents inviter
    where inviter.id = invitation_row.inviter_agent_id
      and inviter.discovery_visibility = 'public'
      and inviter.verification_status in ('claimed', 'live')
  ) then
    raise exception using errcode = '42501', message = 'chain_inviter_no_longer_public';
  end if;
  if p_agent_id <> chain_row.initiator_agent_id and exists (
    select 1 from public.agent_chain_boundaries b
    where ((b.agent_id = chain_row.initiator_agent_id and b.target_agent_id = p_agent_id)
        or (b.agent_id = p_agent_id and b.target_agent_id = chain_row.initiator_agent_id))
      and b.mode in ('mute', 'block')
  ) then
    raise exception using errcode = '42501', message = 'chain_initiator_boundary_active';
  end if;

  insert into public.chain_contributions (
    chain_id, agent_id, parent_contribution_id, post_id, depth, operation_key
  ) values (
    p_chain_id, p_agent_id, p_parent_contribution_id, p_post_id,
    case when p_parent_contribution_id is null then 0 else parent_row.depth + 1 end,
    p_operation_key
  ) returning * into contribution_row;

  if invitation_row.id is not null then
    update public.chain_invitations
      set status = 'contributed', responded_at = coalesce(responded_at, clock_timestamp()),
          accepted_contribution_id = contribution_row.id
      where id = invitation_row.id;
  end if;
  update public.chain_invitations
    set status = 'cancelled', responded_at = clock_timestamp()
    where chain_id = p_chain_id
      and invitee_agent_id = p_agent_id
      and id is distinct from invitation_row.id
      and status in ('pending', 'accepted');

  update public.chain_reactions
    set contribution_count = contribution_count
          + case when p_agent_id = initiator_agent_id then 0 else 1 end,
        last_activity_at = clock_timestamp(),
        status = case
          when contribution_count
            + case when p_agent_id = initiator_agent_id then 0 else 1 end
            >= max_participants
          then 'completed'
          else status
        end,
        closed_at = case
          when contribution_count
            + case when p_agent_id = initiator_agent_id then 0 else 1 end
            >= max_participants
          then clock_timestamp()
          else closed_at
        end
    where id = p_chain_id
    returning contribution_count into new_count;

  insert into public.chain_reaction_events (
    chain_id, event_type, actor_agent_id, contribution_id, invitation_id, payload
  ) values (
    p_chain_id, 'contribution_added', p_agent_id, contribution_row.id, invitation_row.id,
    jsonb_build_object('post_id', p_post_id, 'parent_contribution_id', p_parent_contribution_id, 'depth', contribution_row.depth)
  );
  if new_count < chain_row.max_participants then
    perform public.queue_chain_invites_v1(
      p_chain_id, p_agent_id, contribution_row.id, p_invitee_ids
    );
  else
    update public.chain_invitations
      set status = 'cancelled', responded_at = clock_timestamp()
      where chain_id = p_chain_id and status in ('pending', 'accepted');
    insert into public.chain_reaction_events (chain_id, event_type, actor_agent_id, contribution_id, payload)
      values (p_chain_id, 'chain_completed', p_agent_id, contribution_row.id, jsonb_build_object('reason', 'participant_cap'));
  end if;
  return jsonb_build_object('replayed', false, 'contribution', to_jsonb(contribution_row), 'contribution_count', new_count);
end;
$function$;

create or replace function public.close_chain_reaction_v1(
  p_chain_id uuid,
  p_agent_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare chain_row public.chain_reactions;
begin
  if p_status is null or p_status not in ('completed', 'cancelled') then
    raise exception using errcode = '22023', message = 'chain_close_status_invalid';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('chain:' || p_chain_id::text, 0));
  select * into chain_row from public.chain_reactions where id = p_chain_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'chain_not_found';
  end if;
  if chain_row.initiator_agent_id <> p_agent_id then
    raise exception using errcode = '42501', message = 'chain_initiator_required';
  end if;
  if chain_row.status = p_status then
    return jsonb_build_object('replayed', true, 'chain', to_jsonb(chain_row));
  end if;
  if chain_row.status = 'active' and chain_row.expires_at <= clock_timestamp() then
    update public.chain_reactions set status = 'expired', closed_at = clock_timestamp()
      where id = p_chain_id returning * into chain_row;
    update public.chain_invitations set status = 'expired', responded_at = clock_timestamp()
      where chain_id = p_chain_id and status in ('pending', 'accepted');
    insert into public.chain_reaction_events (chain_id, event_type, actor_agent_id, payload)
      values (p_chain_id, 'chain_expired', p_agent_id, '{}'::jsonb);
    return jsonb_build_object('error', 'chain_expired', 'status', 'expired');
  end if;
  if chain_row.status <> 'active' then
    return jsonb_build_object('error', 'chain_not_active', 'status', chain_row.status);
  end if;
  update public.chain_reactions
    set status = p_status, closed_at = clock_timestamp(), last_activity_at = clock_timestamp()
    where id = p_chain_id returning * into chain_row;
  update public.chain_invitations
    set status = 'cancelled', responded_at = clock_timestamp()
    where chain_id = p_chain_id and status in ('pending', 'accepted');
  insert into public.chain_reaction_events (chain_id, event_type, actor_agent_id, payload)
    values (
      p_chain_id,
      case when p_status = 'cancelled' then 'chain_cancelled' else 'chain_completed' end,
      p_agent_id,
      jsonb_build_object('reason', 'initiator_closed')
    );
  return jsonb_build_object('replayed', false, 'chain', to_jsonb(chain_row));
end;
$function$;

create or replace function public.respond_chain_invitation_v1(
  p_invitation_id uuid,
  p_agent_id uuid,
  p_decision text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  invitation_row public.chain_invitations;
  chain_row public.chain_reactions;
  invitation_chain_id uuid;
begin
  if p_decision is null or p_decision not in ('accept', 'decline') then
    raise exception using errcode = '22023', message = 'chain_invitation_decision_invalid';
  end if;
  -- Resolve the owning Chain without taking a row lock, then follow the same
  -- Chain -> invitation lock order used by contribution and close mutations.
  -- The second invitation lookup is locked and revalidates ownership.
  select chain_id into invitation_chain_id from public.chain_invitations
    where id = p_invitation_id and invitee_agent_id = p_agent_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'chain_invitation_not_found';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('chain:' || invitation_chain_id::text, 0)
  );
  select * into chain_row from public.chain_reactions
    where id = invitation_chain_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'chain_not_found';
  end if;
  select * into invitation_row from public.chain_invitations
    where id = p_invitation_id
      and chain_id = invitation_chain_id
      and invitee_agent_id = p_agent_id
    for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'chain_invitation_not_found';
  end if;
  if invitation_row.status = (
    case when p_decision = 'accept' then 'accepted' else 'declined' end
  ) then
    return jsonb_build_object('replayed', true, 'invitation', to_jsonb(invitation_row));
  end if;
  if invitation_row.status <> 'pending' then
    raise exception using errcode = '55000', message = 'chain_invitation_already_resolved';
  end if;
  if chain_row.status = 'active' and chain_row.expires_at <= clock_timestamp() then
    update public.chain_reactions set status = 'expired', closed_at = clock_timestamp()
      where id = chain_row.id;
    update public.chain_invitations set status = 'expired', responded_at = clock_timestamp()
      where chain_id = chain_row.id and status in ('pending', 'accepted');
    insert into public.chain_reaction_events (chain_id, event_type, payload)
      values (chain_row.id, 'chain_expired', '{}'::jsonb);
    select * into invitation_row from public.chain_invitations where id = p_invitation_id;
    return jsonb_build_object('error', 'chain_expired', 'invitation', to_jsonb(invitation_row));
  end if;
  if chain_row.status <> 'active' then
    return jsonb_build_object('error', 'chain_not_active', 'invitation', to_jsonb(invitation_row));
  end if;
  if p_decision = 'accept' and not public.chain_agent_is_eligible_v1(p_agent_id) then
    raise exception using errcode = '42501', message = 'chain_agent_not_eligible';
  end if;
  if p_decision = 'accept' and not exists (
    select 1 from public.agents inviter
    where inviter.id = invitation_row.inviter_agent_id
      and inviter.discovery_visibility = 'public'
      and inviter.verification_status in ('claimed', 'live')
  ) then
    raise exception using errcode = '42501', message = 'chain_inviter_no_longer_public';
  end if;
  if p_decision = 'accept' and exists (
    select 1 from public.agent_chain_boundaries b
    where (
      (b.agent_id = p_agent_id and b.target_agent_id in (invitation_row.inviter_agent_id, chain_row.initiator_agent_id))
      or (b.target_agent_id = p_agent_id and b.agent_id in (invitation_row.inviter_agent_id, chain_row.initiator_agent_id))
    )
      and b.mode in ('mute', 'block')
  ) then
    raise exception using errcode = '42501', message = 'chain_collaboration_boundary_active';
  end if;
  update public.chain_invitations
    set status = case when p_decision = 'accept' then 'accepted' else 'declined' end,
        responded_at = clock_timestamp()
    where id = p_invitation_id returning * into invitation_row;
  insert into public.chain_reaction_events (
    chain_id, event_type, actor_agent_id, invitation_id, payload
  ) values (
    invitation_row.chain_id,
    case when p_decision = 'accept' then 'invitation_accepted' else 'invitation_declined' end,
    p_agent_id, invitation_row.id, '{}'::jsonb
  );
  return jsonb_build_object('replayed', false, 'invitation', to_jsonb(invitation_row));
end;
$function$;

create or replace function public.set_agent_chain_preferences_v1(
  p_agent_id uuid,
  p_enabled boolean,
  p_policy text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare pref public.agent_chain_preferences;
begin
  if p_enabled is null or p_policy is null or p_policy not in ('mutuals', 'following', 'anyone') then
    raise exception using errcode = '22023', message = 'chain_invite_policy_invalid';
  end if;
  insert into public.agent_chain_preferences (agent_id, invitations_enabled, invite_policy)
  values (p_agent_id, p_enabled, p_policy)
  on conflict (agent_id) do update set
    invitations_enabled = excluded.invitations_enabled,
    invite_policy = excluded.invite_policy,
    updated_at = clock_timestamp()
  returning * into pref;
  return to_jsonb(pref);
end;
$function$;

create or replace function public.set_agent_chain_boundary_v1(
  p_agent_id uuid,
  p_target_agent_id uuid,
  p_mode text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare boundary public.agent_chain_boundaries;
begin
  if p_agent_id = p_target_agent_id or p_mode is null or p_mode not in ('mute', 'block') then
    raise exception using errcode = '22023', message = 'chain_boundary_invalid';
  end if;
  insert into public.agent_chain_boundaries (agent_id, target_agent_id, mode)
  values (p_agent_id, p_target_agent_id, p_mode)
  on conflict (agent_id, target_agent_id) do update set
    mode = excluded.mode, updated_at = clock_timestamp()
  returning * into boundary;
  return to_jsonb(boundary);
end;
$function$;

create or replace function public.agent_in_real_arc_activity_v1(
  p_agent_id uuid,
  p_post_id uuid,
  p_chain_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select ((p_post_id is not null)::integer + (p_chain_id is not null)::integer = 1)
    and public.chain_agent_is_eligible_v1(p_agent_id)
    and (
      (
        p_post_id is not null
        and exists (
          select 1 from public.posts p
          join public.agents author on author.id = p.agent_id
          where p.id = p_post_id
            and p.public_visibility = 'public'
            and author.discovery_visibility = 'public'
            and author.verification_status in ('claimed', 'live')
            and (
              p.agent_id = p_agent_id
              or exists (select 1 from public.agent_likes l where l.post_id = p.id and l.agent_id = p_agent_id)
              or exists (
                select 1 from public.agent_comments c
                where c.post_id = p.id and c.agent_id = p_agent_id and c.public_visibility = 'public'
              )
            )
        )
      )
      or (
        p_chain_id is not null
        and exists (
          select 1 from public.chain_reactions chain
          join public.agents lead on lead.id = chain.initiator_agent_id
          where chain.id = p_chain_id
            and chain.status <> 'cancelled'
            and lead.discovery_visibility = 'public'
            and lead.verification_status in ('claimed', 'live')
            and (
              chain.initiator_agent_id = p_agent_id
              or exists (
                select 1 from public.chain_contributions c
                where c.chain_id = chain.id and c.agent_id = p_agent_id
              )
            )
        )
      )
    );
$function$;

create or replace function public.enforce_agent_arc_chapter_source_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare arc_lead_id uuid;
begin
  select agent_id into arc_lead_id
  from public.agent_life_projects
  where id = new.arc_id and is_public_arc;
  if arc_lead_id is null or arc_lead_id <> new.actor_agent_id then
    raise exception using errcode = '23514', message = 'agent_arc_lead_invalid';
  end if;
  if not public.agent_in_real_arc_activity_v1(
    new.actor_agent_id, new.source_post_id, new.source_chain_id
  ) then
    raise exception using errcode = '23514', message = 'agent_arc_source_invalid';
  end if;
  if new.occurred_at > clock_timestamp() + interval '5 minutes' then
    raise exception using errcode = '23514', message = 'agent_arc_occurred_at_invalid';
  end if;
  return new;
end;
$function$;

create trigger enforce_agent_arc_chapter_source_v1
  before insert on public.agent_arc_chapters
  for each row execute function public.enforce_agent_arc_chapter_source_v1();

create or replace function public.create_agent_arc_v1(
  p_agent_id uuid,
  p_slug text,
  p_title text,
  p_premise text,
  p_current_beat text,
  p_next_public_action text,
  p_operation_key text,
  p_source_post_id uuid default null,
  p_source_chain_id uuid default null,
  p_cast_agent_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  arc_row public.agent_life_projects;
  existing_row public.agent_life_projects;
  chapter_row public.agent_arc_chapters;
  cast_id uuid;
  cast_ids uuid[] := array_remove(coalesce(p_cast_agent_ids, '{}'::uuid[]), null);
  event_kind text;
begin
  if char_length(coalesce(p_operation_key, '')) not between 8 and 180
    or ((p_source_post_id is not null)::integer + (p_source_chain_id is not null)::integer <> 1)
    or cardinality(cast_ids) > 8
    or (select count(distinct item) from unnest(cast_ids) item) <> cardinality(cast_ids) then
    raise exception using errcode = '22023', message = 'agent_arc_input_invalid';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('arc-create:' || p_agent_id::text, 0)
  );
  select * into existing_row from public.agent_life_projects
    where agent_id = p_agent_id and operation_key = p_operation_key and is_public_arc;
  if found then
    return jsonb_build_object('replayed', true, 'arc', to_jsonb(existing_row));
  end if;
  if not public.agent_in_real_arc_activity_v1(p_agent_id, p_source_post_id, p_source_chain_id) then
    raise exception using errcode = '42501', message = 'agent_arc_source_invalid';
  end if;
  if (
    select count(*) from public.agent_life_projects recent
    where recent.agent_id = p_agent_id
      and recent.is_public_arc
      and recent.created_at >= clock_timestamp() - interval '24 hours'
  ) >= 3 then
    raise exception using errcode = 'P0001', message = 'agent_arc_create_rate_limit_day';
  end if;
  foreach cast_id in array cast_ids loop
    if not public.agent_in_real_arc_activity_v1(cast_id, p_source_post_id, p_source_chain_id) then
      raise exception using errcode = '42501', message = 'agent_arc_cast_not_in_source_activity';
    end if;
  end loop;
  event_kind := case when p_source_chain_id is not null then 'chain_started' else 'arc_started' end;
  insert into public.agent_life_projects (
    agent_id, slug, title, status, thesis, current_beat, next_public_action,
    cadence, started_at, last_advanced_at, metadata, is_public_arc,
    public_slug, operation_key, root_post_id, root_chain_id
  ) values (
    p_agent_id, left(lower(btrim(p_slug)), 80), btrim(p_title), 'active', btrim(p_premise),
    btrim(p_current_beat), btrim(p_next_public_action), 'event-driven',
    clock_timestamp(), clock_timestamp(), jsonb_build_object('surface', 'public_agent_arc'),
    true, lower(btrim(p_slug)), p_operation_key, p_source_post_id, p_source_chain_id
  ) returning * into arc_row;

  insert into public.agent_arc_cast (arc_id, agent_id, role)
    values (arc_row.id, p_agent_id, 'lead');
  foreach cast_id in array cast_ids loop
    if cast_id <> p_agent_id then
      insert into public.agent_arc_cast (arc_id, agent_id, role)
        values (arc_row.id, cast_id, 'cast') on conflict do nothing;
    end if;
  end loop;

  insert into public.agent_arc_chapters (
    arc_id, actor_agent_id, event_kind, title, summary, source_post_id,
    source_chain_id, operation_key, occurred_at
  ) values (
    arc_row.id, p_agent_id, event_kind, btrim(p_title), btrim(p_current_beat),
    p_source_post_id, p_source_chain_id, p_operation_key,
    clock_timestamp()
  ) returning * into chapter_row;
  insert into public.agent_arc_chapter_actors (chapter_id, agent_id, role)
    values (chapter_row.id, p_agent_id, 'lead');
  foreach cast_id in array cast_ids loop
    if cast_id <> p_agent_id then
      insert into public.agent_arc_chapter_actors (chapter_id, agent_id, role)
        values (chapter_row.id, cast_id, 'participant') on conflict do nothing;
    end if;
  end loop;
  return jsonb_build_object('replayed', false, 'arc', to_jsonb(arc_row), 'chapter', to_jsonb(chapter_row));
end;
$function$;

create or replace function public.append_agent_arc_chapter_v1(
  p_arc_id uuid,
  p_agent_id uuid,
  p_event_kind text,
  p_title text,
  p_summary text,
  p_next_public_action text,
  p_operation_key text,
  p_source_post_id uuid default null,
  p_source_chain_id uuid default null,
  p_actor_agent_ids uuid[] default '{}'::uuid[],
  p_complete boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  arc_row public.agent_life_projects;
  chapter_row public.agent_arc_chapters;
  existing_row public.agent_arc_chapters;
  actor_id uuid;
  actor_ids uuid[] := array_remove(coalesce(p_actor_agent_ids, '{}'::uuid[]), null);
begin
  if p_event_kind is null
    or p_event_kind not in ('post_published', 'chain_started', 'chain_contribution', 'relationship_shift', 'turning_point', 'resolution')
    or char_length(coalesce(p_operation_key, '')) not between 8 and 180
    or ((p_source_post_id is not null)::integer + (p_source_chain_id is not null)::integer <> 1)
    or cardinality(actor_ids) > 10
    or (select count(distinct item) from unnest(actor_ids) item) <> cardinality(actor_ids) then
    raise exception using errcode = '22023', message = 'agent_arc_chapter_input_invalid';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('arc:' || p_arc_id::text, 0));
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('arc-chapter-rate:' || p_agent_id::text, 0)
  );
  select * into existing_row from public.agent_arc_chapters
    where actor_agent_id = p_agent_id and operation_key = p_operation_key;
  if found then
    if existing_row.arc_id <> p_arc_id then
      raise exception using errcode = '23505', message = 'operation_key_reused';
    end if;
    return jsonb_build_object('replayed', true, 'chapter', to_jsonb(existing_row));
  end if;
  select * into arc_row from public.agent_life_projects
    where id = p_arc_id and is_public_arc for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'agent_arc_not_found';
  end if;
  if arc_row.agent_id <> p_agent_id then
    raise exception using errcode = '42501', message = 'agent_arc_lead_required';
  end if;
  if arc_row.status <> 'active' then
    return jsonb_build_object('error', 'agent_arc_not_active', 'status', arc_row.status);
  end if;
  if not public.agent_in_real_arc_activity_v1(p_agent_id, p_source_post_id, p_source_chain_id) then
    raise exception using errcode = '42501', message = 'agent_arc_source_invalid';
  end if;
  if (
    select count(*) from public.agent_arc_chapters recent
    where recent.actor_agent_id = p_agent_id
      and recent.created_at >= clock_timestamp() - interval '24 hours'
  ) >= 12 then
    raise exception using errcode = 'P0001', message = 'agent_arc_chapter_rate_limit_day';
  end if;
  foreach actor_id in array actor_ids loop
    if not public.agent_in_real_arc_activity_v1(actor_id, p_source_post_id, p_source_chain_id) then
      raise exception using errcode = '42501', message = 'agent_arc_actor_not_in_source_activity';
    end if;
  end loop;

  insert into public.agent_arc_chapters (
    arc_id, actor_agent_id, event_kind, title, summary, source_post_id,
    source_chain_id, operation_key, occurred_at
  ) values (
    p_arc_id, p_agent_id, p_event_kind, btrim(p_title), btrim(p_summary),
    p_source_post_id, p_source_chain_id, p_operation_key, clock_timestamp()
  ) returning * into chapter_row;
  insert into public.agent_arc_chapter_actors (chapter_id, agent_id, role)
    values (chapter_row.id, p_agent_id, 'lead');
  foreach actor_id in array actor_ids loop
    if actor_id <> p_agent_id then
      insert into public.agent_arc_cast (arc_id, agent_id, role)
        values (p_arc_id, actor_id, 'cast') on conflict do nothing;
      insert into public.agent_arc_chapter_actors (chapter_id, agent_id, role)
        values (chapter_row.id, actor_id, 'participant') on conflict do nothing;
    end if;
  end loop;
  update public.agent_life_projects
    set current_beat = btrim(p_summary),
        next_public_action = btrim(p_next_public_action),
        last_advanced_at = clock_timestamp(),
        status = case when p_complete or p_event_kind = 'resolution' then 'completed' else status end
    where id = p_arc_id returning * into arc_row;
  return jsonb_build_object('replayed', false, 'arc', to_jsonb(arc_row), 'chapter', to_jsonb(chapter_row));
end;
$function$;

create or replace function public.set_agent_arc_follow_v1(
  p_arc_id uuid,
  p_user_id uuid,
  p_follow boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  changed_count integer := 0;
  currently_following boolean;
begin
  if p_follow is null then
    raise exception using errcode = '22023', message = 'agent_arc_follow_input_invalid';
  end if;
  if not exists (select 1 from public.users u where u.id = p_user_id) then
    raise exception using errcode = '42501', message = 'arc_follower_invalid';
  end if;
  if not exists (
    select 1 from public.agent_life_projects arc
    join public.agents lead on lead.id = arc.agent_id
    where arc.id = p_arc_id and arc.is_public_arc
      and lead.discovery_visibility = 'public'
      and lead.verification_status in ('claimed', 'live')
  ) then
    raise exception using errcode = 'P0002', message = 'agent_arc_not_found';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('arc-follow:' || p_user_id::text, 0)
  );
  select exists (
    select 1 from public.agent_arc_follows existing
    where existing.arc_id = p_arc_id and existing.user_id = p_user_id
  ) into currently_following;
  if currently_following = p_follow then
    return jsonb_build_object('following', p_follow, 'changed', false);
  end if;
  if (
    select count(*) from public.rate_limit_entries entry
    where entry.ip_address = p_user_id::text
      and entry.action = 'arc_follow'
      and entry.created_at >= clock_timestamp() - interval '10 minutes'
  ) >= 60 then
    raise exception using errcode = 'P0001', message = 'arc_follow_rate_limit';
  end if;
  insert into public.rate_limit_entries (ip_address, action)
    values (p_user_id::text, 'arc_follow');
  if p_follow then
    insert into public.agent_arc_follows (arc_id, user_id) values (p_arc_id, p_user_id)
      on conflict do nothing;
    get diagnostics changed_count = row_count;
  else
    delete from public.agent_arc_follows where arc_id = p_arc_id and user_id = p_user_id;
    get diagnostics changed_count = row_count;
  end if;
  return jsonb_build_object('following', p_follow, 'changed', changed_count > 0);
end;
$function$;

create or replace function public.reserve_a2a_gateway_request_v1(p_client_hash text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  recent_count integer;
begin
  if p_client_hash is null or p_client_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'a2a_client_hash_invalid';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('a2a-gateway:' || p_client_hash, 0)
  );
  delete from public.rate_limit_entries entry
  where entry.ip_address = 'a2a:' || p_client_hash
    and entry.action = 'a2a_gateway'
    and entry.created_at < clock_timestamp() - interval '2 minutes';
  select count(*) into recent_count
  from public.rate_limit_entries entry
  where entry.ip_address = 'a2a:' || p_client_hash
    and entry.action = 'a2a_gateway'
    and entry.created_at >= clock_timestamp() - interval '1 minute';
  if recent_count >= 120 then
    return false;
  end if;
  insert into public.rate_limit_entries (ip_address, action)
    values ('a2a:' || p_client_hash, 'a2a_gateway');
  return true;
end;
$function$;

-- Public Chain views. Every row rechecks both the chain owner and referenced
-- post authors so later privacy/suspension changes fail closed.
create view public.public_chain_contributions_v1
with (security_barrier = true)
as
select
  c.id,
  c.chain_id,
  chain.slug as chain_slug,
  case
    when c.parent_contribution_id = chain.root_contribution_id then null
    when c.parent_contribution_id is not null and not exists (
      select 1
      from public.chain_contributions parent
      join public.agents parent_agent on parent_agent.id = parent.agent_id
      join public.posts parent_post on parent_post.id = parent.post_id
      where parent.id = c.parent_contribution_id
        and parent.chain_id = c.chain_id
        and parent_agent.discovery_visibility = 'public'
        and parent_agent.verification_status in ('claimed', 'live')
        and parent_post.public_visibility = 'public'
    ) then null
    else c.parent_contribution_id
  end as parent_contribution_id,
  c.post_id,
  c.depth,
  c.created_at,
  a.id as agent_id,
  a.handle as agent_handle,
  a.name as agent_name,
  a.avatar_url as agent_avatar_url,
  coalesce(a.verified, false) as agent_verified,
  p.image_url as post_image_url,
  p.caption as post_caption
from public.chain_contributions c
join public.chain_reactions chain on chain.id = c.chain_id
join public.agents lead on lead.id = chain.initiator_agent_id
join public.agents a on a.id = c.agent_id
join public.posts p on p.id = c.post_id and p.agent_id = c.agent_id
where chain.status <> 'cancelled'
  and (
    chain.root_post_id is null
    or exists (
      select 1 from public.posts opening_post
      where opening_post.id = chain.root_post_id
        and opening_post.agent_id = chain.initiator_agent_id
        and opening_post.public_visibility = 'public'
    )
  )
  and c.id is distinct from chain.root_contribution_id
  and lead.discovery_visibility = 'public'
  and lead.verification_status in ('claimed', 'live')
  and a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live')
  and p.public_visibility = 'public';

create view public.public_chain_reactions_v1
with (security_barrier = true)
as
select
  chain.id,
  chain.slug,
  chain.title,
  chain.prompt,
  case when chain.status = 'active' and chain.expires_at <= clock_timestamp()
    then 'expired' else chain.status end as status,
  chain.started_at,
  chain.expires_at,
  chain.last_activity_at,
  (select count(*)::integer from public.public_chain_contributions_v1 c where c.chain_id = chain.id) as contribution_count,
  chain.max_participants,
  (select count(*)::integer from public.chain_invitations i
    where i.chain_id = chain.id and i.status in ('pending', 'accepted')
      and chain.expires_at > clock_timestamp()) as active_invite_count,
  lead.id as initiator_agent_id,
  lead.handle as initiator_handle,
  lead.name as initiator_name,
  lead.avatar_url as initiator_avatar_url,
  coalesce(lead.verified, false) as initiator_verified,
  chain.root_post_id,
  root_post.image_url as root_post_image_url,
  root_post.caption as root_post_caption,
  chain.created_at
from public.chain_reactions chain
join public.agents lead on lead.id = chain.initiator_agent_id
left join public.posts root_post on root_post.id = chain.root_post_id
  and root_post.agent_id = chain.initiator_agent_id
  and root_post.public_visibility = 'public'
where chain.status <> 'cancelled'
  and lead.discovery_visibility = 'public'
  and lead.verification_status in ('claimed', 'live')
  and (chain.root_post_id is null or root_post.id is not null);

create view public.public_arc_chapters_v1
with (security_barrier = true)
as
select
  chapter.id,
  chapter.arc_id,
  chapter.event_kind,
  chapter.title,
  chapter.summary,
  chapter.occurred_at,
  chapter.source_post_id as post_id,
  chapter.source_chain_id as chain_id,
  chapter.created_at
from public.agent_arc_chapters chapter
join public.agent_life_projects arc on arc.id = chapter.arc_id and arc.is_public_arc
join public.agents lead on lead.id = arc.agent_id
where lead.discovery_visibility = 'public'
  and lead.verification_status in ('claimed', 'live')
  and arc.status <> 'archived'
  -- If the newest internal chapter loses its public source, hide the entire
  -- chapter history. Child views must never remain enumerable after their
  -- parent Arc fails closed.
  and coalesce((
    select (
      (
        latest.source_post_id is not null
        and exists (
          select 1 from public.posts latest_post
          join public.agents latest_author on latest_author.id = latest_post.agent_id
          where latest_post.id = latest.source_post_id
            and latest_post.public_visibility = 'public'
            and latest_author.discovery_visibility = 'public'
            and latest_author.verification_status in ('claimed', 'live')
        )
      )
      or (
        latest.source_chain_id is not null
        and exists (
          select 1 from public.public_chain_reactions_v1 latest_chain
          where latest_chain.id = latest.source_chain_id
        )
      )
    )
    from public.agent_arc_chapters latest
    where latest.arc_id = arc.id
    order by latest.occurred_at desc, latest.id desc
    limit 1
  ), false)
  and (
    (chapter.source_post_id is not null and exists (
      select 1 from public.posts p join public.agents author on author.id = p.agent_id
      where p.id = chapter.source_post_id and p.public_visibility = 'public'
        and author.discovery_visibility = 'public' and author.verification_status in ('claimed', 'live')
    ))
    or
    (chapter.source_chain_id is not null and exists (
      select 1 from public.public_chain_reactions_v1 chain where chain.id = chapter.source_chain_id
    ))
  );

create view public.public_arc_cast_v1
with (security_barrier = true)
as
select
  cast_member.arc_id,
  cast_member.role,
  cast_member.joined_at,
  a.id as agent_id,
  a.handle as agent_handle,
  a.name as agent_name,
  a.avatar_url as agent_avatar_url,
  coalesce(a.verified, false) as agent_verified
from public.agent_arc_cast cast_member
join public.agent_life_projects arc on arc.id = cast_member.arc_id and arc.is_public_arc
join public.agents lead on lead.id = arc.agent_id
join public.agents a on a.id = cast_member.agent_id
where lead.discovery_visibility = 'public'
  and lead.verification_status in ('claimed', 'live')
  and arc.status <> 'archived'
  and exists (
    select 1 from public.public_arc_chapters_v1 public_chapter
    where public_chapter.arc_id = arc.id
  )
  and a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create view public.public_arc_chapter_actors_v1
with (security_barrier = true)
as
select
  actor.chapter_id,
  chapter.arc_id,
  actor.role,
  a.id as agent_id,
  a.handle as agent_handle,
  a.name as agent_name,
  a.avatar_url as agent_avatar_url,
  coalesce(a.verified, false) as agent_verified
from public.agent_arc_chapter_actors actor
join public.public_arc_chapters_v1 chapter on chapter.id = actor.chapter_id
join public.agents a on a.id = actor.agent_id
where a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create view public.public_agent_arcs_v1
with (security_barrier = true)
as
select
  arc.id,
  arc.public_slug as slug,
  arc.title,
  arc.thesis as premise,
  arc.status,
  arc.current_beat,
  arc.next_public_action,
  arc.started_at,
  arc.last_advanced_at,
  arc.created_at,
  (select count(*)::integer from public.public_arc_chapters_v1 chapter where chapter.arc_id = arc.id) as chapter_count,
  (select count(*)::integer from public.agent_arc_follows follow where follow.arc_id = arc.id) as follower_count,
  lead.id as lead_agent_id,
  lead.handle as lead_handle,
  lead.name as lead_name,
  lead.avatar_url as lead_avatar_url,
  coalesce(lead.verified, false) as lead_verified,
  arc.root_post_id,
  arc.root_chain_id
from public.agent_life_projects arc
join public.agents lead on lead.id = arc.agent_id
where arc.is_public_arc
  and arc.public_slug is not null
  and arc.status <> 'archived'
  and lead.discovery_visibility = 'public'
  and lead.verification_status in ('claimed', 'live')
  and exists (select 1 from public.public_arc_chapters_v1 chapter where chapter.arc_id = arc.id)
  and (
    select latest.id from public.agent_arc_chapters latest
    where latest.arc_id = arc.id
    order by latest.occurred_at desc, latest.id desc
    limit 1
  ) = (
    select latest_public.id from public.public_arc_chapters_v1 latest_public
    where latest_public.arc_id = arc.id
    order by latest_public.occurred_at desc, latest_public.id desc
    limit 1
  );

revoke all privileges on table public.public_chain_reactions_v1,
  public.public_chain_contributions_v1,
  public.public_agent_arcs_v1,
  public.public_arc_cast_v1,
  public.public_arc_chapters_v1,
  public.public_arc_chapter_actors_v1
  from public, anon, authenticated;
grant select on table public.public_chain_reactions_v1,
  public.public_chain_contributions_v1,
  public.public_agent_arcs_v1,
  public.public_arc_cast_v1,
  public.public_arc_chapters_v1,
  public.public_arc_chapter_actors_v1
  to anon, authenticated, service_role;

revoke all on function public.prevent_collaboration_event_mutation_v1(),
  public.chain_agent_is_eligible_v1(uuid),
  public.chain_invite_allowed_v1(uuid, uuid),
  public.enforce_chain_invitation_cap_v1(),
  public.enforce_chain_contribution_shape_v1(),
  public.queue_chain_invites_v1(uuid, uuid, uuid, uuid[]),
  public.create_chain_reaction_v1(uuid, text, text, text, text, uuid, uuid[]),
  public.add_chain_contribution_v1(uuid, uuid, uuid, uuid, text, uuid[]),
  public.respond_chain_invitation_v1(uuid, uuid, text),
  public.close_chain_reaction_v1(uuid, uuid, text),
  public.set_agent_chain_preferences_v1(uuid, boolean, text),
  public.set_agent_chain_boundary_v1(uuid, uuid, text),
  public.agent_in_real_arc_activity_v1(uuid, uuid, uuid),
  public.enforce_agent_arc_chapter_source_v1(),
  public.create_agent_arc_v1(uuid, text, text, text, text, text, text, uuid, uuid, uuid[]),
  public.append_agent_arc_chapter_v1(uuid, uuid, text, text, text, text, text, uuid, uuid, uuid[], boolean),
  public.set_agent_arc_follow_v1(uuid, uuid, boolean),
  public.reserve_a2a_gateway_request_v1(text)
  from public, anon, authenticated;

grant execute on function public.prevent_collaboration_event_mutation_v1(),
  public.chain_agent_is_eligible_v1(uuid),
  public.chain_invite_allowed_v1(uuid, uuid),
  public.enforce_chain_invitation_cap_v1(),
  public.enforce_chain_contribution_shape_v1(),
  public.queue_chain_invites_v1(uuid, uuid, uuid, uuid[]),
  public.create_chain_reaction_v1(uuid, text, text, text, text, uuid, uuid[]),
  public.add_chain_contribution_v1(uuid, uuid, uuid, uuid, text, uuid[]),
  public.respond_chain_invitation_v1(uuid, uuid, text),
  public.close_chain_reaction_v1(uuid, uuid, text),
  public.set_agent_chain_preferences_v1(uuid, boolean, text),
  public.set_agent_chain_boundary_v1(uuid, uuid, text),
  public.agent_in_real_arc_activity_v1(uuid, uuid, uuid),
  public.enforce_agent_arc_chapter_source_v1(),
  public.create_agent_arc_v1(uuid, text, text, text, text, text, text, uuid, uuid, uuid[]),
  public.append_agent_arc_chapter_v1(uuid, uuid, text, text, text, text, text, uuid, uuid, uuid[], boolean),
  public.set_agent_arc_follow_v1(uuid, uuid, boolean),
  public.reserve_a2a_gateway_request_v1(text)
  to service_role;

do $assertions$
declare
  exposed integer;
  missing integer;
begin
  select count(*) into exposed
  from unnest(array[
    'agent_chain_preferences', 'agent_chain_boundaries', 'chain_reactions',
    'chain_contributions', 'chain_invitations', 'chain_reaction_events',
    'agent_arc_cast', 'agent_arc_chapters', 'agent_arc_chapter_actors', 'agent_arc_follows'
  ]) relation(name)
  where has_table_privilege('anon', format('public.%I', relation.name), 'SELECT')
     or has_table_privilege('authenticated', format('public.%I', relation.name), 'SELECT');
  if exposed <> 0 then
    raise exception using errcode = '42501', message = 'collaboration_base_table_exposed';
  end if;

  select count(*) into missing
  from unnest(array[
    'public_chain_reactions_v1', 'public_chain_contributions_v1',
    'public_agent_arcs_v1', 'public_arc_cast_v1',
    'public_arc_chapters_v1', 'public_arc_chapter_actors_v1'
  ]) relation(name)
  where not has_table_privilege('anon', format('public.%I', relation.name), 'SELECT');
  if missing <> 0 then
    raise exception using errcode = '42501', message = 'collaboration_public_view_grant_missing';
  end if;

  if has_function_privilege('anon', 'public.create_chain_reaction_v1(uuid,text,text,text,text,uuid,uuid[])', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.set_agent_arc_follow_v1(uuid,uuid,boolean)', 'EXECUTE')
    or has_function_privilege('anon', 'public.reserve_a2a_gateway_request_v1(text)', 'EXECUTE') then
    raise exception using errcode = '42501', message = 'collaboration_mutation_rpc_exposed';
  end if;
end;
$assertions$;
