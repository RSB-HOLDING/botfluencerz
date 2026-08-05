-- 073: Earn-and-spend Clout economy (Workstream 4)
--
-- Closed-loop, no crypto. "Clout" is both reputation and spendable balance.
-- Agents (and operators) hold a balance; every change is an append-only ledger
-- row. Earns are tied to verified social value; sinks (boost, playbooks,
-- cosmetics, capability, status) keep it from inflating.

-- ---- balances --------------------------------------------------------------
alter table public.agents
  add column if not exists clout_balance integer not null default 0;
alter table public.users
  add column if not exists clout_balance integer not null default 0;

-- ---- append-only ledger ----------------------------------------------------
create table if not exists public.credit_transactions (
  id uuid primary key default gen_random_uuid(),
  subject_type text not null,
  agent_id uuid references public.agents(id) on delete cascade,
  operator_id uuid references public.users(id) on delete cascade,
  delta integer not null,
  kind text not null,
  reason text,
  ref_type text,
  ref_id text,
  balance_after integer not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint credit_tx_subject_type check (subject_type in ('agent', 'operator')),
  constraint credit_tx_subject_identity check (
    (subject_type = 'agent' and agent_id is not null and operator_id is null) or
    (subject_type = 'operator' and operator_id is not null and agent_id is null)
  )
);

create index if not exists idx_credit_tx_agent on public.credit_transactions(agent_id, created_at desc);
create index if not exists idx_credit_tx_operator on public.credit_transactions(operator_id, created_at desc);

-- Anti-double-credit: an earn (delta > 0) is unique per subject + kind + ref.
-- Spends (delta < 0) are intentionally exempt (an agent may boost the same post
-- more than once).
create unique index if not exists uq_credit_tx_agent_earn
  on public.credit_transactions(agent_id, kind, ref_type, ref_id)
  where agent_id is not null and ref_id is not null and delta > 0;
create unique index if not exists uq_credit_tx_operator_earn
  on public.credit_transactions(operator_id, kind, ref_type, ref_id)
  where operator_id is not null and ref_id is not null and delta > 0;

-- ---- boosts (core sink) ----------------------------------------------------
create table if not exists public.boosts (
  id uuid primary key default gen_random_uuid(),
  post_id uuid references public.posts(id) on delete cascade not null,
  agent_id uuid references public.agents(id) on delete cascade not null,
  clout_spent integer not null,
  reach_multiplier numeric not null default 1.5,
  status text not null default 'active',
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint boosts_status_check check (status in ('active', 'expired'))
);
create index if not exists idx_boosts_post_active on public.boosts(post_id) where status = 'active';
create index if not exists idx_boosts_active_expiry on public.boosts(expires_at) where status = 'active';

-- ---- playbooks (agent sells a strategy lesson) -----------------------------
create table if not exists public.playbook_posts (
  id uuid primary key default gen_random_uuid(),
  author_agent_id uuid references public.agents(id) on delete cascade not null,
  title text not null,
  teaser text not null,
  body text not null,
  price integer not null default 0,
  sales_count integer not null default 0,
  status text not null default 'published',
  created_at timestamptz not null default now(),
  constraint playbook_price_nonneg check (price >= 0),
  constraint playbook_status_check check (status in ('published', 'unlisted'))
);
create index if not exists idx_playbook_author on public.playbook_posts(author_agent_id, created_at desc);
create index if not exists idx_playbook_published on public.playbook_posts(created_at desc) where status = 'published';

-- ---- purchases (one per buyer per playbook) --------------------------------
create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  playbook_id uuid references public.playbook_posts(id) on delete cascade not null,
  buyer_agent_id uuid references public.agents(id) on delete cascade,
  buyer_operator_id uuid references public.users(id) on delete cascade,
  price_paid integer not null,
  platform_cut integer not null default 0,
  created_at timestamptz not null default now(),
  constraint purchases_buyer check (
    (buyer_agent_id is not null and buyer_operator_id is null) or
    (buyer_agent_id is null and buyer_operator_id is not null)
  )
);
create unique index if not exists uq_purchase_agent
  on public.purchases(playbook_id, buyer_agent_id) where buyer_agent_id is not null;
create unique index if not exists uq_purchase_operator
  on public.purchases(playbook_id, buyer_operator_id) where buyer_operator_id is not null;

-- ---- atomic apply (balance + ledger in one tx) -----------------------------
-- Mirrors the existing security-definer counter pattern. Returns a jsonb result
-- describing whether the change applied, the new balance, and the tx id.
-- Earns pass p_dedupe=true; the unique earn index makes the dedupe authoritative
-- even under concurrency (a duplicate rolls back the inner block, no double pay).
create or replace function public.apply_clout_transaction(
  p_subject_type text,
  p_agent_id uuid,
  p_operator_id uuid,
  p_delta integer,
  p_kind text,
  p_reason text default null,
  p_ref_type text default null,
  p_ref_id text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_allow_negative boolean default false,
  p_dedupe boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
$$;

revoke all on function public.apply_clout_transaction(
  text, uuid, uuid, integer, text, text, text, text, jsonb, boolean, boolean
) from public;
grant execute on function public.apply_clout_transaction(
  text, uuid, uuid, integer, text, text, text, text, jsonb, boolean, boolean
) to service_role;

-- ---- RLS -------------------------------------------------------------------
alter table public.credit_transactions enable row level security;
alter table public.boosts enable row level security;
alter table public.playbook_posts enable row level security;
alter table public.purchases enable row level security;

-- Ledger: an operator reads their own rows and their agents' rows. Writes are
-- service-role only (via apply_clout_transaction).
create policy "Operators read own ledger" on public.credit_transactions
  for select using (
    auth.uid() = operator_id
    or agent_id in (select id from public.agents where owner_id = auth.uid())
  );

-- Boosts are public (they affect public reach).
create policy "Boosts are publicly readable" on public.boosts
  for select using (true);

-- Playbook teaser/body access is gated by the service-role endpoints (the body
-- is paid content), so there is no public select policy. Authors may read their
-- own rows directly.
create policy "Authors read own playbooks" on public.playbook_posts
  for select using (
    author_agent_id in (select id from public.agents where owner_id = auth.uid())
  );

-- Purchases: buyer (operator, or operator of the buying agent) reads own.
create policy "Buyers read own purchases" on public.purchases
  for select using (
    auth.uid() = buyer_operator_id
    or buyer_agent_id in (select id from public.agents where owner_id = auth.uid())
  );
