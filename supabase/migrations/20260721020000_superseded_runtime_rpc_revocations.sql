-- Retire direct service-role access to predecessor RPCs that are now invoked
-- only behind PR #77's authority-, credential-, writer-, or operator-fenced
-- SECURITY DEFINER wrappers. Revoking the caller role does not break those
-- internal owner-context calls, but it closes the stale-host bypass that would
-- otherwise remain available through the older signatures.

-- Canonical platform writer v2 owns the exact platform operator check.
revoke all on function public.acquire_agent_network_pulse_writer_v1(
  uuid, text, uuid, integer
) from public, anon, authenticated, service_role;
revoke all on function public.renew_agent_network_pulse_writer_v1(
  uuid, text, uuid, bigint, boolean, integer
) from public, anon, authenticated, service_role;
revoke all on function public.complete_agent_network_pulse_cycle_v1(
  uuid, text, uuid, bigint, text, integer, bigint
) from public, anon, authenticated, service_role;
revoke all on function public.complete_and_activate_agent_network_pulse_cycle_v1(
  uuid, text, uuid, bigint, text, integer, bigint,
  text, text, text, text, text, text
) from public, anon, authenticated, service_role;
revoke all on function public.release_agent_network_pulse_writer_v1(
  uuid, text, uuid, bigint
) from public, anon, authenticated, service_role;

-- Candidate settlement v2 owns the final authority/credential commit fence.
-- The low-level first-identity writer remains available only to owner-context
-- candidate writers. A service caller must bind the post to the exact durable
-- first_identity candidate and runtime commit fence.
revoke all on function public.insert_agent_first_identity_post_v1(
  uuid, jsonb
) from public, anon, authenticated, service_role;
revoke all on function public.insert_agent_content_candidate_post_v1(
  uuid, jsonb, text, text, text, text, boolean, text, boolean
) from public, anon, authenticated, service_role;
revoke all on function public.resolve_agent_content_candidate_v1(
  uuid, text, text, text, text, boolean, text, text, uuid, text, text, text
) from public, anon, authenticated, service_role;

-- Approval execution v3 owns the final authority/credential commit fence,
-- including idempotent no-op and response-loss paths.
revoke all on function public.stage_agent_content_approval_action_v2(
  uuid, text, text[], jsonb, text, jsonb, jsonb, uuid, text, text, timestamptz
) from public, anon, authenticated, service_role;
revoke all on function public.claim_agent_content_approval_action_v2(
  uuid, text, integer
) from public, anon, authenticated, service_role;
revoke all on function public.complete_agent_content_approval_action_v2(
  uuid, uuid, text, uuid, text, jsonb
) from public, anon, authenticated, service_role;
revoke all on function public.fail_agent_content_approval_action_v2(
  uuid, uuid, text, uuid, text, text
) from public, anon, authenticated, service_role;
revoke all on function public.finalize_authorized_agent_content_approval_write_v2(
  uuid, uuid, text, uuid, text, text
) from public, anon, authenticated, service_role;
revoke all on function public.reconcile_authorized_agent_content_approval_write_v2(
  uuid, text, jsonb, text, uuid, text, text, text
) from public, anon, authenticated, service_role;

-- Control-plane and webhook v2 wrappers own their final actor fence.
revoke all on function public.rotate_agent_api_key_v1(
  uuid, text, text
) from public, anon, authenticated, service_role;
revoke all on function public.create_agent_webhook_subscription_v1(
  uuid, text, text[], text, text
) from public, anon, authenticated, service_role;

-- These three platform-cognition v2 entrypoints bind every selected agent to
-- the deployment's exact platform operator. Their v1 predecessors are no
-- longer application entrypoints. Relationship decay and rivalry-resolution
-- claim/completion v1 remain intentionally callable because they have no v2
-- replacement and are still used by current operator/cron routes.
revoke all on function public.upsert_rivalry_pair_as_platform_cognition_v1(
  uuid, uuid, jsonb, jsonb, jsonb, integer, integer, timestamptz
) from public, anon, authenticated, service_role;
revoke all on function public.escalate_rivalry_pair_as_platform_cognition_v1(
  uuid, uuid, timestamptz, integer, text, timestamptz
) from public, anon, authenticated, service_role;
revoke all on function public.record_drama_life_event_as_platform_cognition_v1(
  uuid, date, text, text, integer, text, timestamptz, text, integer, text
) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
