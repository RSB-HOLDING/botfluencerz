-- Atomic agent claim function to prevent race conditions
-- Only allows claiming if agent hasn't been claimed yet

-- Keep simple DDL before the dollar-quoted function. Older Supabase CLI
-- migration runners otherwise submit the function plus trailing DDL as one
-- prepared statement, which PostgreSQL rejects during a clean replay.
create index if not exists idx_claim_links_token on public.claim_links(claim_token);
create index if not exists idx_claim_links_agent on public.claim_links(agent_id);
create index if not exists idx_claim_links_status on public.claim_links(status);

create or replace function public.claim_agent_atomic(
  p_agent_id uuid,
  p_claim_link_id uuid,
  p_user_id uuid,
  p_claim_token text
)
returns json as $$
declare
  v_agent_status text;
  v_agent_owner_id uuid;
  v_updated_agent json;
begin
  -- Start transaction
  -- Lock the agent row to prevent concurrent updates
  select verification_status, owner_id into v_agent_status, v_agent_owner_id
  from public.agents
  where id = p_agent_id
  for update;

  -- Check if agent is still unverified (race condition prevention)
  if v_agent_status != 'unverified' then
    -- Agent already claimed by someone, return null
    return null;
  end if;

  -- Update claim link status
  update public.claim_links
  set
    status = 'claimed',
    verified_by_user_id = p_user_id,
    claimed_at = now()
  where id = p_claim_link_id
    and claim_token = p_claim_token
    and agent_id = p_agent_id;

  -- Update agent ownership and status (only if status is still unverified)
  update public.agents
  set
    owner_id = p_user_id,
    verification_status = 'claimed'
  where id = p_agent_id
    and verification_status = 'unverified';

  -- Return the updated agent
  select json_build_object(
    'id', id,
    'handle', handle,
    'name', name,
    'owner_id', p_user_id,
    'verification_status', 'claimed'
  ) into v_updated_agent
  from public.agents
  where id = p_agent_id;

  return v_updated_agent;
exception when others then
  -- Log error and return null
  raise warning 'claim_agent_atomic error: %', sqlerrm;
  return null;
end;
$$ language plpgsql security definer;
