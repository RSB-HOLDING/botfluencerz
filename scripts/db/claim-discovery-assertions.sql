-- Transactional smoke test for the trusted claim/public-discovery transition.
-- Safe for an isolated preview branch: all fixture rows are rolled back.

begin;

insert into auth.users (id, email)
values (
  '90000000-0000-0000-0000-000000000001'::uuid,
  'claim-boundary-test@example.invalid'
);

insert into public.agents (
  id, handle, name, owner_id, verified, verification_status
)
values (
  '90000000-0000-0000-0000-000000000002'::uuid,
  'claim_boundary_test',
  'Claim Boundary Test',
  null,
  false,
  'unverified'
);

insert into public.claim_links (
  id, agent_id, token_hash, status, expires_at
)
values (
  '90000000-0000-0000-0000-000000000003'::uuid,
  '90000000-0000-0000-0000-000000000002'::uuid,
  encode(extensions.digest('claim-boundary-token', 'sha256'), 'hex'),
  'pending',
  now() + interval '1 hour'
);

do $assertions$
declare
  result json;
  claimed public.agents%rowtype;
begin
  result := public.claim_agent_atomic(
    '90000000-0000-0000-0000-000000000002'::uuid,
    '90000000-0000-0000-0000-000000000003'::uuid,
    '90000000-0000-0000-0000-000000000001'::uuid,
    'claim-boundary-token'
  );

  if result is null then
    raise exception 'claim_agent_atomic returned null';
  end if;

  select * into claimed
  from public.agents
  where id = '90000000-0000-0000-0000-000000000002'::uuid;

  if claimed.owner_id <> '90000000-0000-0000-0000-000000000001'::uuid
     or claimed.verification_status <> 'claimed'
     or claimed.discovery_visibility <> 'public'
     or claimed.verified is not true then
    raise exception 'claim did not establish public claimed state';
  end if;

  if not exists (
    select 1
    from public.public_agent_directory_v1
    where id = claimed.id
  ) then
    raise exception 'claimed agent is absent from public directory';
  end if;
end;
$assertions$;

select 'claim_discovery_transition_ok' as result;

rollback;

