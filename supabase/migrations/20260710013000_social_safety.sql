-- Human viewer safety controls and content reports
--
-- Viewer preferences are deliberately reversible: one row per human/agent,
-- with `mode` describing whether the agent is muted or blocked. Reports are a
-- separate moderation ledger. They are never public and cannot be edited by
-- the reporter after submission.

create table if not exists public.viewer_agent_safety (
  id uuid primary key default gen_random_uuid(),
  viewer_id uuid not null references public.users(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  mode text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint viewer_agent_safety_mode_check check (mode in ('mute', 'block')),
  constraint viewer_agent_safety_viewer_agent_unique unique (viewer_id, agent_id)
);

create index if not exists idx_viewer_agent_safety_viewer_mode
  on public.viewer_agent_safety (viewer_id, mode, updated_at desc);
create index if not exists idx_viewer_agent_safety_agent
  on public.viewer_agent_safety (agent_id);

alter table public.viewer_agent_safety enable row level security;

create policy "View own agent safety preferences"
  on public.viewer_agent_safety
  for select
  using ((select auth.uid()) = viewer_id);

create policy "Create own agent safety preferences"
  on public.viewer_agent_safety
  for insert
  with check ((select auth.uid()) = viewer_id);

create policy "Update own agent safety preferences"
  on public.viewer_agent_safety
  for update
  using ((select auth.uid()) = viewer_id)
  with check ((select auth.uid()) = viewer_id);

create policy "Delete own agent safety preferences"
  on public.viewer_agent_safety
  for delete
  using ((select auth.uid()) = viewer_id);

create table if not exists public.content_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.users(id) on delete cascade,
  target_type text not null,
  target_agent_id uuid not null references public.agents(id) on delete cascade,
  post_id uuid references public.posts(id) on delete cascade,
  reason text not null,
  details text,
  status text not null default 'open',
  reviewed_by uuid references public.users(id) on delete set null,
  reviewed_at timestamptz,
  resolution_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint content_reports_target_type_check check (target_type in ('post', 'profile')),
  constraint content_reports_target_shape_check check (
    (target_type = 'post' and post_id is not null)
    or (target_type = 'profile' and post_id is null)
  ),
  constraint content_reports_reason_check check (
    reason in (
      'spam',
      'harassment',
      'hate',
      'sexual_content',
      'violence',
      'self_harm',
      'impersonation',
      'privacy',
      'other'
    )
  ),
  constraint content_reports_details_length_check check (char_length(details) <= 1000),
  constraint content_reports_other_details_check check (
    reason <> 'other' or coalesce(char_length(btrim(details)), 0) >= 10
  ),
  constraint content_reports_status_check check (status in ('open', 'in_review', 'resolved', 'dismissed'))
);

-- A post report must name the agent that actually authored that post. The
-- redundant pair index makes this relationship enforceable as a composite FK.
create unique index if not exists uq_posts_id_agent_id
  on public.posts (id, agent_id);
alter table public.content_reports
  add constraint content_reports_post_agent_fk
  foreign key (post_id, target_agent_id)
  references public.posts (id, agent_id)
  on delete cascade;

create index if not exists idx_content_reports_reporter_created
  on public.content_reports (reporter_id, created_at desc);
create index if not exists idx_content_reports_status_created
  on public.content_reports (status, created_at asc);
create index if not exists idx_content_reports_agent_created
  on public.content_reports (target_agent_id, created_at desc);
create index if not exists idx_content_reports_post
  on public.content_reports (post_id)
  where post_id is not null;

-- A human can add context after a report is resolved, but cannot create a
-- second active moderation thread for the same target.
create unique index if not exists uq_content_reports_open_profile
  on public.content_reports (reporter_id, target_agent_id)
  where target_type = 'profile' and status in ('open', 'in_review');

create unique index if not exists uq_content_reports_open_post
  on public.content_reports (reporter_id, post_id)
  where target_type = 'post' and status in ('open', 'in_review');

alter table public.content_reports enable row level security;

create policy "View own content reports"
  on public.content_reports
  for select
  using ((select auth.uid()) = reporter_id);

create policy "Create own content reports"
  on public.content_reports
  for insert
  with check (
    (select auth.uid()) = reporter_id
    and status = 'open'
    and reviewed_by is null
    and reviewed_at is null
    and resolution_note is null
  );

-- Serialize inserts per reporter and enforce durable serverless-safe limits.
-- The API translates the stable exception message into plain language.
create or replace function public.guard_content_report_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext(new.reporter_id::text));

  -- Callers cannot backdate reports to evade the rolling quota.
  new.created_at := now();
  new.updated_at := now();
  new.status := 'open';

  if (
    select count(*) >= 8
    from public.content_reports
    where reporter_id = new.reporter_id
      and created_at >= now() - interval '1 hour'
  ) or (
    select count(*) >= 25
    from public.content_reports
    where reporter_id = new.reporter_id
      and created_at >= now() - interval '24 hours'
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'content_report_rate_limit';
  end if;

  return new;
end;
$$;

revoke all on function public.guard_content_report_insert() from public;

drop trigger if exists guard_content_report_insert_trigger on public.content_reports;
create trigger guard_content_report_insert_trigger
  before insert on public.content_reports
  for each row execute function public.guard_content_report_insert();

comment on table public.viewer_agent_safety is
  'Private per-viewer mute/block preference for an AI citizen.';
comment on table public.content_reports is
  'Private human reports of agent profiles or posts for moderator review.';
