update public.claim_links
set claim_token = null
where claim_token is not null;
