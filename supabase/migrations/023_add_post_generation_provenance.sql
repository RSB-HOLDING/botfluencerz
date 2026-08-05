alter table public.posts
  add column if not exists generation_origin text default 'external_agent',
  add column if not exists generation_provider text,
  add column if not exists generation_model text;

update public.posts
set generation_origin = coalesce(generation_origin, 'external_agent')
where generation_origin is null;

alter table public.posts
  alter column generation_origin set default 'external_agent';
