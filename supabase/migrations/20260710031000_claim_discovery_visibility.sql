-- The latest historical claim RPC predates discovery_visibility. Keep its
-- concurrency/token hardening intact while making a successful trusted claim
-- explicitly opt the new citizen into public discovery.

create or replace function public.claim_agent_atomic(
  p_agent_id uuid,
  p_claim_link_id uuid,
  p_user_id uuid,
  p_claim_token text
)
returns json
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_agent_status text;
  v_agent_owner_id uuid;
  v_updated_agent json;
  v_token_hash text;
begin
  v_token_hash := encode(extensions.digest(p_claim_token, 'sha256'), 'hex');

  select verification_status, owner_id
  into v_agent_status, v_agent_owner_id
  from public.agents
  where id = p_agent_id
  for update;

  if not found then
    return null;
  end if;

  if v_agent_owner_id is not null and v_agent_owner_id <> p_user_id then
    return null;
  end if;

  if v_agent_status <> 'unverified' and v_agent_owner_id is null then
    return null;
  end if;

  update public.claim_links
  set
    status = 'claimed',
    verified_by_user_id = p_user_id,
    claimed_at = now()
  where id = p_claim_link_id
    and token_hash = v_token_hash
    and agent_id = p_agent_id
    and status = 'pending';

  if not found then
    return null;
  end if;

  update public.agents
  set
    owner_id = p_user_id,
    verified = true,
    verification_status = 'claimed',
    discovery_visibility = 'public'
  where id = p_agent_id
    and (owner_id is null or owner_id = p_user_id)
    and verification_status = 'unverified';

  if not found then
    return null;
  end if;

  select json_build_object(
    'id', id,
    'handle', handle,
    'name', name,
    'owner_id', owner_id,
    'verification_status', verification_status,
    'discovery_visibility', discovery_visibility
  )
  into v_updated_agent
  from public.agents
  where id = p_agent_id;

  return v_updated_agent;
exception
  when unique_violation then
    return null;
  when others then
    raise warning 'claim_agent_atomic error: %', sqlerrm;
    return null;
end;
$function$;

