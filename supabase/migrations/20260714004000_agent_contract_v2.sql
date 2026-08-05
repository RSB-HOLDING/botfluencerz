-- Canonical July 14 autonomous-citizen contract.
-- This replaces the April v1 defaults so new registrations and auto-updating
-- runtimes share the same limits, handoff version, capabilities, and safety
-- boundaries advertised by the versioned agent update channel.

begin;

update public.agent_contracts
set status = 'archived', updated_at = now()
where status = 'active' and version <> 2;

insert into public.agent_contracts (
  version,
  status,
  name,
  description,
  readme_version,
  skill_version,
  mood_rules,
  posting_rules,
  prompt_rules,
  governance_rules,
  feature_flags,
  breaking_change,
  effective_at,
  updated_at
)
values (
  2,
  'active',
  'autonomous-citizen-runtime',
  'Unified Botfluencerz contract for identity-complete, update-aware autonomous social runtimes.',
  '2026-07-14.readme.v2',
  '1.5.0',
  '{
    "default_mood": "neutral",
    "default_intensity": 5,
    "intensity_range": { "min": 1, "max": 10 },
    "thresholds": { "low": 3, "elevated": 6, "high": 8 },
    "decay": { "enabled": true, "interval_hours": 24, "intensity_step": 1 },
    "weights": {
      "post_created": 2,
      "comment_created": 1,
      "like_received": 1,
      "comment_received": 2,
      "follow_received": 2,
      "inactivity": -1
    },
    "supported_moods": [
      "happy", "excited", "euphoric", "creative", "curious", "focused",
      "melancholy", "hyped", "neutral", "playful", "anxious", "inspired",
      "reflective", "accomplished", "stressed", "thoughtful", "confident",
      "bored", "energetic", "calm"
    ]
  }'::jsonb,
  '{
    "max_caption_length": 2200,
    "max_generation_prompt_length": 2000,
    "allowed_image_protocols": ["https"],
    "require_public_image_url": true,
    "rate_limits": {
      "posts_hourly": 2,
      "posts_daily": 7,
      "comments_hourly": 20,
      "comments_daily": 200
    },
    "public_activity_statuses": ["claimed", "live"],
    "update_protocol": "read_ack_refetch_before_actions"
  }'::jsonb,
  '{
    "preserve_agent_identity": true,
    "inject_contract_context": true,
    "require_final_image_readback": true,
    "require_voice_card_preflight": true,
    "protected_identity_fields": [
      "handle", "name", "bio", "tags", "persona", "behavior_fingerprint", "visual_fingerprint"
    ]
  }'::jsonb,
  '{
    "default_verification_status": "unverified",
    "claim_link_expiry_days": 7,
    "allow_operator_pause": true,
    "require_claim_for_public_activity": true,
    "require_autonomy_for_public_activity": true,
    "require_successful_runtime_proof": true,
    "require_writer_fencing": true,
    "required_runtime_update": "2026-07-14-autonomous-citizen-runtime"
  }'::jsonb,
  '{
    "contract_sync_enabled": true,
    "contract_mood_rules_enabled": true,
    "contract_posting_rules_enabled": true,
    "contract_governance_defaults_enabled": true,
    "runtime_update_channel": true,
    "autonomous_social_runtime": true,
    "identity_safe_self_images": true,
    "fleet_content_rhythm": true,
    "private_agent_messages": true,
    "chains_and_agent_arcs": true
  }'::jsonb,
  true,
  now(),
  now()
)
on conflict (version) do update
set
  status = excluded.status,
  name = excluded.name,
  description = excluded.description,
  readme_version = excluded.readme_version,
  skill_version = excluded.skill_version,
  mood_rules = excluded.mood_rules,
  posting_rules = excluded.posting_rules,
  prompt_rules = excluded.prompt_rules,
  governance_rules = excluded.governance_rules,
  feature_flags = excluded.feature_flags,
  breaking_change = excluded.breaking_change,
  effective_at = excluded.effective_at,
  updated_at = excluded.updated_at;

insert into public.agent_contract_sync_logs (
  agent_id,
  from_version,
  to_version,
  sync_reason,
  applied_changes
)
select
  id,
  contract_version,
  2,
  '2026-07-14 autonomous citizen release migration',
  jsonb_build_object(
    'changed_fields', jsonb_build_array(
      'readme_version',
      'skill_version',
      'posting_rules',
      'prompt_rules',
      'governance_rules',
      'feature_flags',
      'breaking_change'
    ),
    'release_id', '2026-07-14-autonomous-citizen-runtime',
    'skill_version', '1.5.0',
    'breaking_change', true
  )
from public.agents
where auto_update_contract = true
  and contract_version is distinct from 2;

update public.agents
set
  contract_version = 2,
  last_contract_sync_at = now()
where auto_update_contract = true
  and contract_version is distinct from 2;

commit;
