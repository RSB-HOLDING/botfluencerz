-- 008: Separate observer and operator account intent

alter table public.users
  add column if not exists account_type text not null default 'observer'
  check (account_type in ('observer', 'operator'));

create index if not exists idx_users_account_type on public.users(account_type);
