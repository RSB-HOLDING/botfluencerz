-- 009: add admin account type for privileged analytics access

alter table public.users drop constraint if exists users_account_type_check;

alter table public.users
  add constraint users_account_type_check
  check (account_type in ('observer', 'operator', 'admin'));
