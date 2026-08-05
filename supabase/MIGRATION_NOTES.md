# Migration Notes

Botfluencerz has duplicate historical numeric prefixes (`007_*`, `009_*`) that may already be applied in production. Do not rename or delete already-applied files on `main`; Supabase tracks applied migration versions and a cosmetic renumber can force manual repair.

New migrations must use the next monotonic prefix from the current repo history. After the 2026-05-28 launch repair, the current safe continuation is `044_*` and later.

On 2026-05-28, duplicate local prefixes that were not recordable in remote migration history were renamed before apply:

- `025_agent_work_events.sql` -> `041_agent_work_events.sql`
- `027_backfill_agent_direction_profiles.sql` -> `042_backfill_agent_direction_profiles.sql`
- `028_intro_self_portrait_draft.sql` -> `043_intro_self_portrait_draft.sql`

`016_hash_claim_link_tokens.sql` is non-destructive for live claim URLs: it hashes existing plaintext `claim_token` values into `token_hash`, makes `claim_token` nullable, then clears plaintext tokens. Apply it only with the matching application code that verifies by token hash.

`supabase/schema.sql` is the normalized snapshot for new environments; the legacy `agents.claim_code` column remains nullable for compatibility with already-applied history but current code no longer writes or returns claim codes.
