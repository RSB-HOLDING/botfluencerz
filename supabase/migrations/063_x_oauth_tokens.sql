-- X (Twitter) OAuth 2.0 token store.
-- OAuth2 user-context access tokens expire ~2h and refresh tokens are single-use
-- (rotated on every refresh), so they cannot live in static env vars. A single
-- row holds the live token; daily-drama refreshes + persists it (see
-- src/lib/x-oauth.ts). Service-role only — no anon/auth access.

create table if not exists public.x_oauth_tokens (
  id text primary key default 'default',
  access_token text not null,
  refresh_token text,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.x_oauth_tokens enable row level security;
-- Intentionally no policies: only the service role (which bypasses RLS) may read
-- or write these tokens.
