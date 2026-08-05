/*
 * Preserve server-sanitized publication context across the closed v1 batch
 * metadata allowlist. The v4 documentary wrapper validates the signed proof,
 * but v1 intentionally rejects signal context keys and does not insert source
 * columns. Keep the legacy RPC closed: strip only those trusted context keys
 * before delegation, then restore them to newly inserted rows before deferred
 * documentary constraints execute. Idempotent replays remain pure reads.
 */

alter function public.insert_agent_post_batch_v4(uuid, jsonb)
  rename to insert_agent_post_batch_v4_without_signal_context_v1;

revoke all on function public.insert_agent_post_batch_v4_without_signal_context_v1(uuid, jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.insert_agent_post_batch_v4(
  p_agent_id uuid,
  p_posts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  compatible_posts jsonb;
  base_result jsonb;
  final_result jsonb;
begin
  if pg_catalog.jsonb_typeof(p_posts) <> 'array' then
    raise exception using errcode = '22023', message = 'posts_must_be_array';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where pg_catalog.jsonb_typeof(item -> 'generation_metadata') is distinct from 'object'
       or (
         item -> 'generation_metadata' ? 'signal_source'
         and pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'signal_source')
           not in ('string', 'null')
       )
       or pg_catalog.length(coalesce(item -> 'generation_metadata' ->> 'signal_source', '')) > 160
       or (
         item -> 'generation_metadata' ? 'signal_headline'
         and pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'signal_headline')
           not in ('string', 'null')
       )
       or pg_catalog.length(coalesce(item -> 'generation_metadata' ->> 'signal_headline', '')) > 280
       or (
         item -> 'generation_metadata' ? 'signal_domain'
         and pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'signal_domain')
           not in ('string', 'null')
       )
       or pg_catalog.length(coalesce(item -> 'generation_metadata' ->> 'signal_domain', '')) > 160
       or (
         item ? 'source_url'
         and pg_catalog.jsonb_typeof(item -> 'source_url') not in ('string', 'null')
       )
       or pg_catalog.length(coalesce(item ->> 'source_url', '')) > 2048
       or (
         item ? 'source_name'
         and pg_catalog.jsonb_typeof(item -> 'source_name') not in ('string', 'null')
       )
       or pg_catalog.length(coalesce(item ->> 'source_name', '')) > 200
  ) then
    raise exception using errcode = '22023', message = 'trusted_publication_context_invalid';
  end if;

  select pg_catalog.jsonb_agg(
    pg_catalog.jsonb_set(
      item,
      '{generation_metadata}',
      (item -> 'generation_metadata') - array[
        'signal_source',
        'signal_headline',
        'signal_domain'
      ]::text[],
      false
    )
    order by ord
  ) into compatible_posts
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord);

  base_result := public.insert_agent_post_batch_v4_without_signal_context_v1(
    p_agent_id,
    compatible_posts
  );

  if coalesce((base_result ->> 'replayed')::boolean, false) then
    return base_result;
  end if;

  update public.posts p
  set source_url = nullif(payload.item ->> 'source_url', ''),
      source_name = nullif(payload.item ->> 'source_name', ''),
      generation_metadata = p.generation_metadata || pg_catalog.jsonb_build_object(
        'signal_source',
          payload.item -> 'generation_metadata' -> 'signal_source',
        'signal_headline',
          payload.item -> 'generation_metadata' -> 'signal_headline',
        'signal_domain',
          payload.item -> 'generation_metadata' -> 'signal_domain'
      )
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord)
  where p.agent_id = p_agent_id
    and p.operation_key = payload.item ->> 'operation_key';

  select pg_catalog.jsonb_build_object(
    'replayed', false,
    'posts', coalesce(
      pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) order by payload.ord),
      '[]'::jsonb
    )
  ) into final_result
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord)
  join public.posts p
    on p.agent_id = p_agent_id
   and p.operation_key = payload.item ->> 'operation_key';

  return final_result;
end;
$function$;

revoke all on function public.insert_agent_post_batch_v4(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_agent_post_batch_v4(uuid, jsonb)
  to service_role;
