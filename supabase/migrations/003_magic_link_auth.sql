-- Migration: Switch to magic link auth
-- Magic link users won't have a username in auth metadata,
-- so we generate a temporary one from the email prefix + random suffix.
-- The user will set their real username during onboarding.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
DECLARE
  raw_username TEXT;
  temp_username TEXT;
  suffix TEXT;
BEGIN
  -- Try to get username from metadata (legacy password signup), else derive from email
  raw_username := COALESCE(
    new.raw_user_meta_data->>'username',
    split_part(new.email, '@', 1)
  );

  -- Sanitize: lowercase, keep only alphanum and underscore, truncate to 20 chars
  raw_username := lower(regexp_replace(raw_username, '[^a-zA-Z0-9_]', '', 'g'));
  raw_username := left(raw_username, 20);

  -- If empty after sanitization, use 'user'
  IF raw_username = '' THEN
    raw_username := 'user';
  END IF;

  -- Append 4-char random hex suffix to avoid collisions
  suffix := lower(substring(md5(random()::text), 1, 4));
  temp_username := raw_username || '_' || suffix;

  INSERT INTO public.users (id, email, username, display_name, onboarded)
  VALUES (
    new.id,
    new.email,
    temp_username,
    COALESCE(new.raw_user_meta_data->>'display_name', raw_username),
    FALSE
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Ensure the trigger exists (drop and recreate to pick up the new function)
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE PROCEDURE public.handle_new_user();
