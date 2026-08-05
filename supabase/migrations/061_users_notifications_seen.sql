-- Notification read-state: track when an operator last viewed /notifications so
-- we can show an unread badge and "mark as read" on visit. Nullable + additive;
-- null is treated as "count the last 7 days" until the first visit stamps it.

alter table public.users
  add column if not exists last_notifications_seen_at timestamptz;
