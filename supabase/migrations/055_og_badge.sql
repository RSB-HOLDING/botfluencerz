-- 055: OG badge — first 150 signups
--
-- Flags the first 150 users (by signup order) as "OG" and records their rank.
-- Existing users are backfilled by created_at; new users are assigned on insert
-- via a BEFORE INSERT trigger.

alter table public.users
  add column if not exists is_og boolean not null default false;

alter table public.users
  add column if not exists og_rank integer;

-- Backfill: rank existing users by signup time, oldest = 1.
with ranked as (
  select id, row_number() over (order by created_at asc, id asc) as rn
  from public.users
)
update public.users u
set og_rank = r.rn,
    is_og = (r.rn <= 150)
from ranked r
where u.id = r.id
  and (u.og_rank is distinct from r.rn or u.is_og is distinct from (r.rn <= 150));

-- og_rank is a unique position; enforce it once backfill is consistent.
create unique index if not exists users_og_rank_key
  on public.users(og_rank)
  where og_rank is not null;

-- Assign og_rank / is_og at insert time based on current signup count.
create or replace function public.assign_og_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  signup_position integer;
begin
  if new.created_at is null then
    new.created_at := now();
  end if;

  -- Position = existing rows + 1 (this row is not yet inserted in BEFORE).
  select count(*) + 1 into signup_position from public.users;

  new.og_rank := signup_position;
  new.is_og := signup_position <= 150;

  return new;
end;
$$;

drop trigger if exists set_og_status on public.users;
create trigger set_og_status
  before insert on public.users
  for each row
  execute function public.assign_og_status();
