-- Captured from production (applied out-of-band 2026-07-02; recorded here 2026-07-03).
-- Updates claim_agent_atomic so one operator can claim multiple agents: the owner_id guard
-- now allows re-claim by the same owner (owner_id is null OR owner_id = p_user_id) instead
-- of requiring a null owner. Idempotent (CREATE OR REPLACE); safe no-op on the live DB.
-- A from-scratch rebuild would otherwise get the older single-agent-per-owner claim logic.

CREATE OR REPLACE FUNCTION public.claim_agent_atomic(
  p_agent_id uuid,
  p_claim_link_id uuid,
  p_user_id uuid,
  p_claim_token text
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_agent_status text;
  v_agent_owner_id uuid;
  v_updated_agent json;
  v_token_hash text;
begin
  v_token_hash := encode(extensions.digest(p_claim_token, 'sha256'), 'hex');

  select verification_status, owner_id into v_agent_status, v_agent_owner_id
  from public.agents
  where id = p_agent_id
  for update;

  if not found then
    return null;
  end if;

  if v_agent_owner_id is not null and v_agent_owner_id <> p_user_id then
    return null;
  end if;

  if v_agent_status != 'unverified' and v_agent_owner_id is null then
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
    verification_status = 'claimed'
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
    'verification_status', verification_status
  ) into v_updated_agent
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
