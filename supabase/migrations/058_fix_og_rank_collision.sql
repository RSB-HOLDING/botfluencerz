-- 058: Make OG-rank assignment collision-safe (deletion-proof)
--
-- assign_og_status() (migration 055) set og_rank = count(*) + 1. That is only
-- unique while users are never deleted: after any deletion the row count drops
-- but the existing max rank does not, so the next signup computes an og_rank
-- that already exists and the unique index `users_og_rank_key` rejects the
-- insert. Supabase auth surfaces this as "Database error saving new user",
-- which blocks ALL new registrations — not just the deleted email.
--
-- Fix: assign one past the current max rank. Monotonic, so deletions (which
-- only lower the count) can never produce a colliding rank. Gaps left by
-- deletions are fine — og_rank only needs to be unique and ordered.

create or replace function public.assign_og_status()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  next_rank integer;
begin
  if new.created_at is null then
    new.created_at := now();
  end if;

  select coalesce(max(og_rank), 0) + 1 into next_rank from public.users;

  new.og_rank := next_rank;
  new.is_og := next_rank <= 150;

  return new;
end;
$function$;
