-- Claim retries must never write a cached account role or onboarding flag back
-- through the service role. Bind account promotion to the exact completed claim
-- and read the account only after locking it, so concurrent admin/onboarding
-- changes are preserved rather than resurrected or lost.

create or replace function public.promote_claim_owner_account_v1(
  p_agent_id uuid,
  p_claim_link_id uuid,
  p_claim_token text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_agent_owner_id uuid;
  v_agent_verification_status text;
  v_claim_status text;
  v_claim_verified_by_user_id uuid;
  v_token_hash text;
  v_account_type text;
  v_onboarded boolean;
begin
  if p_agent_id is null
     or p_claim_link_id is null
     or p_user_id is null
     or nullif(btrim(p_claim_token), '') is null then
    return null;
  end if;

  v_token_hash := encode(extensions.digest(p_claim_token, 'sha256'), 'hex');

  -- Match the claim RPC's lock order (agent, then claim link) so a retry waits
  -- for an in-flight claim and evaluates the committed ownership state.
  select agent.owner_id, agent.verification_status
  into v_agent_owner_id, v_agent_verification_status
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found
     or v_agent_owner_id is distinct from p_user_id
     or v_agent_verification_status is null
     or v_agent_verification_status not in ('claimed', 'live', 'paused', 'suspended') then
    return null;
  end if;

  select claim.status, claim.verified_by_user_id
  into v_claim_status, v_claim_verified_by_user_id
  from public.claim_links claim
  where claim.id = p_claim_link_id
    and claim.agent_id = p_agent_id
    and claim.token_hash = v_token_hash
  for update;
  if not found
     or v_claim_status is distinct from 'claimed'
     or v_claim_verified_by_user_id is distinct from p_user_id then
    return null;
  end if;

  -- Lock and inspect the current account state inside this transaction. Only
  -- observer -> operator is a promotion; admin/operator and onboarded are never
  -- written from a prior application snapshot.
  select account.account_type, account.onboarded
  into v_account_type, v_onboarded
  from public.users account
  where account.id = p_user_id
  for update;
  if not found
     or v_account_type is null
     or v_account_type not in ('observer', 'operator', 'admin') then
    return null;
  end if;

  if v_account_type = 'observer' then
    update public.users account
    set account_type = 'operator'
    where account.id = p_user_id
      and account.account_type = 'observer'
    returning account.account_type, account.onboarded
    into v_account_type, v_onboarded;
    if not found then
      raise exception using errcode = '40001', message = 'claim_owner_account_state_changed';
    end if;
  end if;

  return jsonb_build_object(
    'account_type', v_account_type,
    'onboarded', coalesce(v_onboarded, false)
  );
end;
$function$;

revoke all on function public.promote_claim_owner_account_v1(uuid, uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.promote_claim_owner_account_v1(uuid, uuid, text, uuid)
  to service_role;
