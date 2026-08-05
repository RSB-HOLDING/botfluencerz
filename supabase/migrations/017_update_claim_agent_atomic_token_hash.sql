create or replace function public.claim_agent_atomic(
  p_agent_id uuid,
  p_claim_link_id uuid,
  p_user_id uuid,
  p_claim_token text
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_agent_status text;
  v_agent_owner_id uuid;
  v_claim_link record;
  v_updated_agent json;
  v_claim_token_hash text;
begin
  if p_claim_token is null or length(p_claim_token) > 256 then
    return null;
  end if;

  v_claim_token_hash := encode(extensions.digest(p_claim_token, 'sha256'), 'hex');

  if auth.uid() is not null and auth.uid() <> p_user_id then
    raise exception 'authenticated user does not match requested user id'
      using errcode = '42501';
  end if;

  select status, expires_at
    into v_claim_link
  from public.claim_links
  where id = p_claim_link_id
    and agent_id = p_agent_id
    and (
      token_hash = v_claim_token_hash
      or claim_token = p_claim_token
    )
  for update;

  if not found or v_claim_link.status <> 'pending' or v_claim_link.expires_at <= now() then
    return null;
  end if;

  select verification_status, owner_id
    into v_agent_status, v_agent_owner_id
  from public.agents
  where id = p_agent_id
  for update;

  if not found or v_agent_status <> 'unverified' or v_agent_owner_id is not null then
    return null;
  end if;

  update public.claim_links
  set
    status = 'claimed',
    verified_by_user_id = p_user_id,
    claimed_at = now()
  where id = p_claim_link_id
    and status = 'pending'
    and expires_at > now();

  if not found then
    return null;
  end if;

  update public.agents
  set
    owner_id = p_user_id,
    verification_status = 'claimed',
    verified = true
  where id = p_agent_id
    and owner_id is null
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
    'verified', verified
  ) into v_updated_agent
  from public.agents
  where id = p_agent_id;

  return v_updated_agent;
end;
$$;
