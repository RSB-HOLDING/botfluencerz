/*
 * pgcrypto is installed in the extensions schema in linked Supabase projects.
 * The receipt functions intentionally pin search_path to pg_catalog, public,
 * so their digest calls must name that schema explicitly.
 *
 * Repair the already-applied definitions forward-only. Selecting each target
 * by schema/name and requiring exactly one function keeps this migration from
 * silently rewriting an overload or an unexpected definition.
 */
do $migration$
declare
  v_function_name text;
  v_function_oid oid;
  v_function_count integer;
  v_expected_argument_count integer;
  v_argument_count integer;
  v_security_definer boolean;
  v_configuration text[];
  v_definition text;
  v_repaired_definition text;
  v_unqualified_digest_count integer;
begin
  if pg_catalog.to_regprocedure('extensions.digest(text,text)') is null then
    raise exception using
      errcode = 'P0002',
      message = 'agent_image_generation_receipt_digest_dependency_missing';
  end if;

  foreach v_function_name in array array[
    'enforce_current_release_show_self_receipt_v1',
    'record_platform_agent_image_generation_receipt_v1',
    'insert_agent_content_candidate_post_v4'
  ] loop
    v_expected_argument_count := case v_function_name
      when 'enforce_current_release_show_self_receipt_v1' then 0
      when 'record_platform_agent_image_generation_receipt_v1' then 33
      when 'insert_agent_content_candidate_post_v4' then 18
      else -1
    end;

    select count(*)::integer,
           min(proc.oid),
           min(proc.pronargs::integer),
           bool_and(proc.prosecdef),
           min(proc.proconfig)
    into v_function_count,
         v_function_oid,
         v_argument_count,
         v_security_definer,
         v_configuration
    from pg_catalog.pg_proc proc
    join pg_catalog.pg_namespace namespace
      on namespace.oid = proc.pronamespace
    where namespace.nspname = 'public'
      and proc.proname = v_function_name;

    if v_function_count <> 1
       or v_function_oid is null
       or v_argument_count is distinct from v_expected_argument_count
       or v_security_definer is distinct from true
       or not coalesce(
         v_configuration @> array['search_path=pg_catalog, public'],
         false
       ) then
      raise exception using
        errcode = 'P0002',
        message = format(
          'agent_image_generation_receipt_digest_target_invalid:%s:%s:%s',
          v_function_name,
          v_function_count,
          v_argument_count
        );
    end if;

    v_definition := pg_catalog.pg_get_functiondef(v_function_oid);
    v_unqualified_digest_count := pg_catalog.regexp_count(
      v_definition,
      '(^|[^[:alnum:]_.])digest\('
    );

    if v_unqualified_digest_count <> 1
       or pg_catalog.strpos(v_definition, 'extensions.digest(') <> 0 then
      raise exception using
        errcode = 'P0002',
        message = format(
          'agent_image_generation_receipt_digest_definition_drift:%s:%s',
          v_function_name,
          v_unqualified_digest_count
        );
    end if;

    v_repaired_definition := pg_catalog.regexp_replace(
      v_definition,
      '(^|[^[:alnum:]_.])digest\(',
      '\1extensions.digest(',
      'g'
    );

    if v_repaired_definition = v_definition
       or v_repaired_definition ~ '(^|[^[:alnum:]_.])digest\(' then
      raise exception using
        errcode = 'P0002',
        message = format(
          'agent_image_generation_receipt_digest_repair_failed:%s',
          v_function_name
        );
    end if;

    execute v_repaired_definition;
  end loop;
end;
$migration$;
