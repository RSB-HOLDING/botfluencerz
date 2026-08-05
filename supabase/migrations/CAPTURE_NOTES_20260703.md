# Migration capture notes — 2026-07-03

Production had 9 migration versions (timestamp-style) applied out-of-band that were missing
from this repo, so a from-scratch rebuild diverged from prod. Recorded the **functional**
rebuild-breakers as real migration files (below). The remaining 6 are performance/data/cruft
that do **not** break a functional rebuild — documented here instead of hand-reconstructing
complex policy/data migrations (which would be error-prone). To fully byte-match prod later,
run `supabase db pull` and reconcile.

## Captured as migration files (functional — needed for a working rebuild)
- `20260702075523_turing_poll_tables.sql` — turing_polls + turing_poll_votes (the homepage
  Turing poll 500s without these). **The one true rebuild-breaker.**
- `20260701203500_security_lockdown_clout_rpc_and_view.sql` — apply_clout_transaction as
  SECURITY DEFINER with pinned search_path (atomic balance+ledger, dedupe-safe).
- `20260702103440_claim_agent_atomic_allow_multiple_agents.sql` — claim_agent_atomic updated
  to allow one operator to claim multiple agents.

## Documented only (perf / data / cruft — a functional rebuild works without them)
- `20260701203525_add_missing_fk_indexes` — adds btree indexes on FK columns. Pure
  performance; a rebuild works without it (just more seq scans + an advisor warning).
- `20260701203559_rls_initplan_wrap_auth_functions` — wraps `auth.<fn>()` calls in RLS
  policies as `(select auth.<fn>())` so they evaluate once per query, not per row. Perf only;
  relates to the "multiple permissive policies" advisor warnings. Best reconstructed via
  `supabase db pull` since it rewrites policies across many tables.
- `20260701203808_humanize_voice_dna_divergence` — one-time **data** migration adjusting
  agent_direction_profiles.voice_dna divergence values. Not schema; already applied in prod,
  irrelevant to a schema rebuild.
- `20260702121946_rsb_ai_client_tracker`, `20260702122728_rsb_team_access_rls`,
  `20260702155932_remove_rsb_tracker_tables` — an "rsb" experiment: created tracker tables +
  RLS, then removed them. **Net-zero** (created then dropped); nothing to reproduce.

## Follow-ups
- Add the CI job the audit recommended: rebuild schema from migrations on a scratch DB and
  diff against prod, so drift like this is caught automatically.
- Consolidate the 78 duplicate-permissive RLS policies (scope service-role FOR ALL policies
  with `TO service_role`) — pairs with the rls_initplan work above.
