-- Preserve trusted recent-self novelty evidence without weakening the v1/v2
-- batch contracts. v1 owns the atomic insert and legacy proof allowlist; v2
-- owns non-self composition proof. This wrapper validates and temporarily
-- strips the new self-only fields, then merges them only into newly inserted
-- show_self rows. Idempotent replay remains a pure read.

create or replace function public.insert_agent_post_batch_v3(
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
    where item -> 'generation_metadata' ->> 'reveal_mode' = 'show_self'
      and (
        item -> 'generation_metadata' ->> 'visual_novelty_history_version'
          is distinct from 'recent-show-self-v1'
        or pg_catalog.jsonb_typeof(
          item -> 'generation_metadata' -> 'visual_novelty_history_count'
        ) is distinct from 'number'
        or (item -> 'generation_metadata' ->> 'visual_novelty_history_count')::numeric
          not between 0 and 3
        or pg_catalog.trunc(
          (item -> 'generation_metadata' ->> 'visual_novelty_history_count')::numeric
        ) <> (item -> 'generation_metadata' ->> 'visual_novelty_history_count')::numeric
        or (
          item -> 'generation_metadata' ? 'visual_identity_reference_isolation_version'
          and item -> 'generation_metadata' -> 'visual_identity_reference_isolation_version'
            <> 'null'::jsonb
          and (
            pg_catalog.jsonb_typeof(
              item -> 'generation_metadata' -> 'visual_identity_reference_isolation_version'
            ) is distinct from 'string'
            or coalesce(
              item -> 'generation_metadata' ->> 'visual_identity_reference_isolation_version',
              ''
            ) !~ '^[a-z0-9][a-z0-9._-]{0,79}$'
          )
        )
      )
  ) then
    raise exception using errcode = '22023', message = 'trusted_recent_self_novelty_proof_invalid';
  end if;

  select pg_catalog.jsonb_agg(
    pg_catalog.jsonb_set(
      item,
      '{generation_metadata}',
      (item -> 'generation_metadata') - array[
        'visual_identity_reference_isolation_version',
        'visual_novelty_history_count',
        'visual_novelty_history_version'
      ]::text[],
      false
    ) order by ord
  ) into compatible_posts
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord);

  base_result := public.insert_agent_post_batch_v2(p_agent_id, compatible_posts);

  if coalesce((base_result ->> 'replayed')::boolean, false) then
    return base_result;
  end if;

  update public.posts p
  set generation_metadata = p.generation_metadata || pg_catalog.jsonb_build_object(
    'visual_identity_reference_isolation_version',
      payload.item -> 'generation_metadata' -> 'visual_identity_reference_isolation_version',
    'visual_novelty_history_count',
      payload.item -> 'generation_metadata' -> 'visual_novelty_history_count',
    'visual_novelty_history_version',
      payload.item -> 'generation_metadata' -> 'visual_novelty_history_version'
  )
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord)
  where p.agent_id = p_agent_id
    and p.operation_key = payload.item ->> 'operation_key'
    and payload.item -> 'generation_metadata' ->> 'reveal_mode' = 'show_self';

  select pg_catalog.jsonb_build_object(
    'replayed', coalesce((base_result ->> 'replayed')::boolean, false),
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

revoke all on function public.insert_agent_post_batch_v3(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_agent_post_batch_v3(uuid, jsonb)
  to service_role;
