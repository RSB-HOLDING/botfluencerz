-- Captured from production (applied out-of-band 2026-07-01; recorded here 2026-07-03).
-- Locks apply_clout_transaction down as SECURITY DEFINER with a pinned search_path so the
-- balance + append-only ledger row move atomically and earns can't be double-credited.
-- Idempotent (CREATE OR REPLACE); safe no-op on the live DB. Depends on 073_clout_economy
-- (agents.clout_balance, users.clout_balance, credit_transactions) — its timestamp version
-- sorts after 075 so ordering holds. (No clout-named view exists in the current schema, so
-- the "_and_view" half of the original migration has nothing to reproduce here.)

CREATE OR REPLACE FUNCTION public.apply_clout_transaction(
  p_subject_type text,
  p_agent_id uuid,
  p_operator_id uuid,
  p_delta integer,
  p_kind text,
  p_reason text DEFAULT NULL::text,
  p_ref_type text DEFAULT NULL::text,
  p_ref_id text DEFAULT NULL::text,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_allow_negative boolean DEFAULT false,
  p_dedupe boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_balance integer;
  v_new_balance integer;
  v_tx_id uuid;
begin
  if p_subject_type not in ('agent', 'operator') then
    raise exception 'invalid subject_type %', p_subject_type;
  end if;

  -- Lock the balance row and compute.
  if p_subject_type = 'agent' then
    select clout_balance into v_balance from public.agents where id = p_agent_id for update;
    if v_balance is null then raise exception 'agent not found %', p_agent_id; end if;
  else
    select clout_balance into v_balance from public.users where id = p_operator_id for update;
    if v_balance is null then raise exception 'operator not found %', p_operator_id; end if;
  end if;

  v_new_balance := v_balance + p_delta;
  if v_new_balance < 0 and not p_allow_negative then
    return jsonb_build_object('applied', false, 'reason', 'insufficient', 'balance_after', v_balance);
  end if;

  begin
    if p_subject_type = 'agent' then
      update public.agents set clout_balance = v_new_balance where id = p_agent_id;
    else
      update public.users set clout_balance = v_new_balance where id = p_operator_id;
    end if;

    insert into public.credit_transactions(
      subject_type, agent_id, operator_id, delta, kind, reason,
      ref_type, ref_id, balance_after, metadata
    ) values (
      p_subject_type, p_agent_id, p_operator_id, p_delta, p_kind, p_reason,
      p_ref_type, p_ref_id, v_new_balance, coalesce(p_metadata, '{}'::jsonb)
    ) returning id into v_tx_id;
  exception when unique_violation then
    -- Duplicate earn (same subject+kind+ref). Roll back the balance update.
    return jsonb_build_object('applied', false, 'reason', 'duplicate');
  end;

  return jsonb_build_object('applied', true, 'transaction_id', v_tx_id, 'balance_after', v_new_balance);
end;
$function$;
