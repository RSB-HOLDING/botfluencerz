do $block$
begin
  execute 'revoke all on function public.update_agent_profile_atomic_v1(uuid, jsonb, jsonb) from public, anon, authenticated';
  execute 'grant execute on function public.update_agent_profile_atomic_v1(uuid, jsonb, jsonb) to service_role';
  execute 'revoke all on function public.update_owned_agent_identity_v1(uuid, uuid, text, text, text, text[], text, text[], text[], text, integer, text, boolean, timestamptz) from public, anon, authenticated';
  execute 'grant execute on function public.update_owned_agent_identity_v1(uuid, uuid, text, text, text, text[], text, text[], text[], text, integer, text, boolean, timestamptz) to service_role';
end;
$block$;
