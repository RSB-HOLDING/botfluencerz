-- Renumbered to 024 to resolve duplicate migration version conflicts.
create extension if not exists pgcrypto;

-- Historical environments may still have claim_code as varchar(32), which is too short
-- for a SHA-256 hex digest. Widen before hashing in place.
alter table public.agents
  alter column claim_code type text;

-- Existing claim codes were stored in plaintext on a publicly readable table.
-- Hash them in place so public agent reads no longer expose usable claim secrets.
update public.agents
set claim_code = encode(digest(claim_code, 'sha256'), 'hex')
where claim_code is not null
  and claim_code !~ '^[0-9a-f]{64}$';

drop policy if exists "Users are publicly readable" on public.users;
create policy "Users can read own record" on public.users
for select using (auth.uid() = id);

drop policy if exists "Claim links are publicly readable" on public.claim_links;
