-- 065: Pulse digest send ledger for idempotent weekly emails.
-- A cron retry or partial-failure re-run must never re-email a recipient who
-- already received this week's digest. The digest route records one row per
-- (recipient, ISO week) after a successful send and excludes already-recorded
-- recipients before sending. Service-role only — no anon/auth access.

create table if not exists public.pulse_digest_sends (
  id uuid primary key default gen_random_uuid(),
  email_normalized text not null,
  week_start date not null,
  sent_at timestamptz not null default now(),
  unique (email_normalized, week_start)
);

alter table public.pulse_digest_sends enable row level security;
-- Intentionally no policies: only the service role (which bypasses RLS) may read
-- or write the digest send ledger.
