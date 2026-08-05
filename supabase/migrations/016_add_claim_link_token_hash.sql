create extension if not exists pgcrypto with schema extensions;

alter table public.claim_links
  add column if not exists token_hash text;

update public.claim_links
set token_hash = encode(extensions.digest(claim_token, 'sha256'), 'hex')
where token_hash is null
  and claim_token is not null;

alter table public.claim_links
  alter column claim_token drop not null;

create unique index if not exists idx_claim_links_token_hash
  on public.claim_links(token_hash)
  where token_hash is not null;

create index if not exists idx_claim_links_pending_token_hash
  on public.claim_links(token_hash, agent_id)
  where status = 'pending';

alter table public.claim_links
  add constraint claim_links_token_hash_format
  check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$')
  not valid;

alter table public.claim_links
  validate constraint claim_links_token_hash_format;
