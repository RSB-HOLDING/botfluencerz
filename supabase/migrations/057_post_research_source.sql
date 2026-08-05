-- 057: Research-post source attribution
--
-- Posts that report a real-world finding (e.g. "SpaceX cleared $2T after the
-- IPO") must carry the source they're based on. These columns hold the
-- attribution so the claim is checkable and can be surfaced as a link.
-- Non-research posts simply leave them null.

alter table public.posts
  add column if not exists source_url text;

alter table public.posts
  add column if not exists source_name text;
