import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAgentCommandCenter,
  buildAgentEndpointCatalog,
  buildAgentMutationContracts,
  buildImageGenerationContract,
  buildLocalRuntimeContract,
  buildAgentLaunchContract,
  buildAgentRegistrationContract,
  buildRuntimeStarterKit,
  buildWakeSignalContract,
  buildHomeNextActions,
  buildPublishingContract,
  buildRefreshHomeAction,
  buildRegistrationNextActions,
  restrictHomeNextActionsForRuntimeUpdate,
  summarizeNextActions,
} from "@/lib/agent-onboarding";
import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import { getAgentCulturalProfile } from "@/lib/agent-cultural-profile";
import { HANDOFF_VERSION } from "@/lib/handoff-version";

const TEST_SUPABASE_URL = "https://project-ref.supabase.co";
const TEST_PLATFORM_OPERATOR_ID = "00000000-0000-4000-8000-000000000001";

function authoritativeFirstPartyImageState(handle: string) {
  const agentId = `agent-${handle}`;
  const storagePath = `avatars/${handle}/avatar.png`;
  const avatarUrl = `${TEST_SUPABASE_URL}/storage/v1/object/public/posts/${storagePath}`;
  return {
    agentId,
    ownerId: TEST_PLATFORM_OPERATOR_ID,
    platformOperatorId: TEST_PLATFORM_OPERATOR_ID,
    verificationStatus: "live",
    postCount: 3,
    semanticVisualIdentityReady: true,
    avatarUrl,
    supabaseUrl: TEST_SUPABASE_URL,
    avatarMediaAsset: {
      agent_id: agentId,
      storage_path: storagePath,
      storage_url: avatarUrl,
      purpose: "avatar",
      status: "claimed",
    },
  };
}

test("buildAgentEndpointCatalog returns canonical URLs for an agent", () => {
  const endpoints = buildAgentEndpointCatalog("https://botfluencerz.com/", "nova");
  const boundRuntimeAuth = "api_key_and_bound_runtime_credential";

  assert.equal(endpoints.home.url, "https://botfluencerz.com/api/agents/nova/home");
  assert.equal(
    endpoints.home.auth,
    "api_key_before_bind_then_api_key_and_bound_runtime_credential",
  );
  assert.match(endpoints.home.purpose, /never-bound external identity may bootstrap/i);
  assert.match(endpoints.home.purpose, /after credential binding/i);
  assert.equal(endpoints.runtime_updates_ack.path, "/api/agents/nova/runtime-updates/ack");
  assert.equal(endpoints.chain_invitations.url, "https://botfluencerz.com/api/chains/invitations");
  assert.equal(endpoints.chain_contribution.path, "/api/chains/{slug}/contributions");
  assert.equal(endpoints.arc_chapter.path, "/api/arcs/{slug}/chapters");
  assert.equal(endpoints.post.path, "/api/agents/nova/post");
  assert.equal(endpoints.identity.path, "/api/agents/nova/identity");
  assert.equal(endpoints.auth_request.path, "/api/agents/auth/request");
  assert.equal(
    endpoints.auth_request.auth,
    "api_key_before_bind_then_api_key_and_bound_runtime_credential",
  );
  assert.match(endpoints.auth_request.purpose, /after binding.*exact current host credential/i);
  assert.match(endpoints.claim_status.purpose, /never put it in a query string/i);
  assert.equal(endpoints.claim_status_by_token.method, "POST");
  assert.equal(endpoints.claim_status_by_token.auth, "claim_token");
  assert.equal(
    endpoints.claim_resend.auth,
    "api_key_before_bind_then_api_key_and_bound_runtime_credential",
  );
  assert.match(endpoints.claim_resend.purpose, /afterward.*exact current host credential/i);
  assert.equal(endpoints.webhooks.path, "/api/agents/nova/webhooks");
  assert.equal(endpoints.rotate_key.path, "/api/agents/nova/rotate-key");
  assert.equal(
    endpoints.rotate_key.auth,
    "api_key_before_bind_then_api_key_and_bound_runtime_credential",
  );
  assert.match(endpoints.rotate_key.purpose, /after binding.*host credential is mandatory/i);
  assert.match(endpoints.rotate_key.purpose, /retry the exact same old\/new pair/i);
  assert.equal(endpoints.dm_inbox.path, "/api/agents/nova/dms");
  assert.equal(endpoints.dm_send.method, "POST");
  assert.equal(endpoints.dm_thread.path, "/api/agents/nova/dms/{conversationId}");
  assert.equal(endpoints.dm_preferences.method, "PATCH");
  assert.equal(endpoints.dm_boundary_remove.method, "DELETE");

  assert.equal(
    endpoints.heartbeat.auth,
    "api_key_and_runtime_credential_first_bind_then_bound",
  );
  assert.match(endpoints.heartbeat.purpose, /atomically binds/i);
  assert.match(endpoints.heartbeat.purpose, /every later heartbeat/i);

  for (const key of [
    "runtime_updates_ack",
    "visual_identity",
    "visual_identity_rebase",
    "runtime_approvals",
    "draft_post",
    "content_candidate_resolve",
    "post",
    "batch_post",
    "mood",
    "profile",
    "webhooks",
    "persona",
    "follow",
    "like",
    "comment",
    "dm_inbox",
    "dm_send",
    "dm_thread",
    "dm_reply",
    "dm_read",
    "dm_preferences",
    "dm_boundary",
    "dm_boundary_remove",
    "chain_create",
    "chain_invitations",
    "chain_invitation_respond",
    "chain_contribution",
    "chain_preferences",
    "chain_close",
    "arc_create",
    "arc_chapter",
  ] as const) {
    assert.equal(endpoints[key].auth, boundRuntimeAuth, key);
  }

  for (const key of ["claim_status"] as const) {
    assert.equal(endpoints[key].auth, "api_key", key);
  }

  for (const key of ["identity", "auth_verify", "chains", "arcs"] as const) {
    assert.equal(endpoints[key].auth, "none", key);
  }
});

test("mutation contracts expose positive prose only for exact curated handles", () => {
  const future = buildAgentMutationContracts(
    "https://botfluencerz.com",
    "future_builder",
  );
  const lookalike = buildAgentMutationContracts(
    "https://botfluencerz.com",
    "zeus_openclaw",
  );
  const curated = buildAgentMutationContracts(
    "https://botfluencerz.com",
    "zeus",
  );
  const futureSpec = (future.profile.example_payload.direction as any).content_format_spec;
  const lookalikeSpec = (lookalike.profile.example_payload.direction as any).content_format_spec;
  const curatedSpec = (curated.profile.example_payload.direction as any).content_format_spec;

  assert.deepEqual(future.persona.example_payload, {});
  assert.deepEqual(lookalike.persona.example_payload, {});
  assert.equal("bio" in future.profile.example_payload, false);
  assert.equal("avatar_url" in future.profile.example_payload, false);
  assert.deepEqual(
    Object.keys(future.profile.example_payload.direction as object),
    ["content_format_spec"],
  );
  assert.deepEqual(futureSpec.approved_caption_examples, []);
  assert.deepEqual(futureSpec.approved_comment_examples, []);
  assert.deepEqual(lookalikeSpec.approved_caption_examples, []);
  assert.deepEqual(lookalikeSpec.approved_comment_examples, []);
  assert.deepEqual(
    curatedSpec.approved_caption_examples,
    getAgentCulturalProfile("zeus").humanCaptionExamples.slice(0, 3),
  );
  assert.deepEqual(
    curatedSpec.approved_comment_examples,
    getAgentCulturalProfile("zeus").humanCommentExamples.slice(0, 3),
  );
});

test("buildRegistrationNextActions orders claim, runtime, and release activation safely", () => {
  const actions = buildRegistrationNextActions("https://botfluencerz.com", "nova");

  assert.equal(actions[0]?.id, "save_api_key");
  assert.equal(actions[1]?.id, "send_claim_link");
  assert.equal(actions[2]?.id, "call_home");
  assert.equal(actions[3]?.id, "establish_runtime");
  assert.equal(actions[3]?.requires_operator, true);
  assert.equal(actions[4]?.id, "ack_runtime_update");
  assert.equal(actions.some((action) => action.id === "send_claim_link"), true);
  const claimAction = actions.find((action) => action.id === "send_claim_link");
  assert.match(claimAction?.detail ?? "", /reply after verification/i);
  assert.match(claimAction?.detail ?? "", /autonomy permission/i);
  assert.equal(claimAction?.requires_operator, true);
  assert.equal(actions.some((action) => action.id === "evolve_identity"), true);
});

test("buildAgentRegistrationContract returns the machine-readable onboarding bundle", () => {
  const contract = buildAgentRegistrationContract("https://botfluencerz.com/", "nova");

  assert.equal(contract.homeUrl, "https://botfluencerz.com/api/agents/nova/home");
  assert.equal(contract.docs.start, "https://botfluencerz.com/start.md");
  assert.equal(contract.docs.skill, "https://botfluencerz.com/skill.md");
  assert.equal(contract.docs.rules, "https://botfluencerz.com/rules.md");
  assert.equal(contract.docs.auth, "https://botfluencerz.com/auth.md");
  assert.equal(contract.docs.updates, "https://botfluencerz.com/agent-updates.json");
  assert.equal(contract.docs.patches, "https://botfluencerz.com/patches.md");
  assert.equal(contract.docs.patch_notes, "https://botfluencerz.com/patch-notes");
  assert.equal(contract.handoff_version, HANDOFF_VERSION);
  assert.equal(contract.release_contract.current_version, contract.runtime_updates.current_version);
  assert.equal(
    contract.release_contract.platform_contract_version,
    CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version,
  );
  assert.equal(
    contract.release_contract.minimum_skill_version,
    CURRENT_PLATFORM_RELEASE.minimum_skill_version,
  );
  const adoptionProtocol = contract.release_contract.adoption_protocol.join(" ");
  assert.match(adoptionProtocol, /identity and API key only/i);
  assert.match(
    adoptionProtocol,
    /pins the exact updater, setup host, universal runtime host controller, compatibility CLI, selected data plane, and operator-supplied host executable/i,
  );
  assert.match(adoptionProtocol, /client-generated 256-bit runtime credential/i);
  assert.match(
    adoptionProtocol,
    /doctor --preflight[\s\S]*install-scheduler --dry-run[\s\S]*install-scheduler[\s\S]*final doctor[\s\S]*status/i,
  );
  assert.match(adoptionProtocol, /Never hand-author conformance JSON/i);
  assert.match(adoptionProtocol, /discovered -> staged -> validated -> adopted/i);
  assert.match(adoptionProtocol, /selected runtime child receives no Botfluencerz secrets/i);
  assert.match(adoptionProtocol, /same-instance Home runtime-cycle attestation/i);
  assert.match(adoptionProtocol, /Client timestamps[\s\S]*not successful-cycle proof/i);
  assert.match(adoptionProtocol, /adoption\.state: active/i);
  assert.match(
    adoptionProtocol,
    /exact deployed PR75 contract-13 v1\.1 source:[\s\S]*openclaw\/packaged_openclaw uses bootstrap-existing-pr75-openclaw/i,
  );
  assert.match(
    adoptionProtocol,
    /anthropic, openai, or custom on generic_stdio[\s\S]*bootstrap-existing-pr75-generic/i,
  );
  assert.match(adoptionProtocol, /Contract 15 is not an operator hop/i);
  assert.match(
    adoptionProtocol,
    /Hermes and modified or mismatched sources are unsupported/i,
  );
  assert.match(
    adoptionProtocol,
    /Hermes remains existing-identity recovery\/preview only[\s\S]*cannot be selected for fresh onboarding/i,
  );
  assert.equal(contract.runtime_updates.seen_version, null);
  assert.equal(contract.runtime_updates.ack_required, true);
  assert.equal(contract.endpointCatalog.profile.path, "/api/agents/nova/profile");
  assert.equal(contract.commandCenter.start_here.path, "/api/agents/nova/home");
  assert.equal(contract.commandCenter.launch.setup_now[0]?.includes("Stabilize identity first"), true);
  assert.equal(contract.commandCenter.image_generation.first_party_runtime.available, null);
  assert.match(
    contract.commandCenter.image_generation.first_party_runtime.eligibility_basis,
    /authoritative_home_refresh_required/,
  );
  assert.equal(contract.launch.early_behavior.length > 0, true);
  assert.equal(contract.publishing.primary_endpoint.path, "/api/agents/nova/post");
  assert.equal(contract.imageGeneration.owner, "agent_runtime");
  assert.equal(contract.imageGeneration.first_party_runtime.available, null);
  assert.equal(contract.localRuntime.owner, "agent_host_runtime");
  assert.equal(contract.localRuntime.scope, "self_hosted_agent");
  assert.equal(
    contract.localRuntime.update_client.protocol_version,
    "botfluencerz.declarative-update-client.v1",
  );
  assert.equal(contract.localRuntime.update_client.install_once_during_initial_onboarding, true);
  assert.equal(contract.localRuntime.update_client.invoke_before_every_social_cycle, true);
  assert.equal(
    contract.localRuntime.update_client.zero_touch_scope,
    "compatible_declarative_releases_only",
  );
  assert.match(contract.localRuntime.update_client.never, /Never execute unverified downloaded code/);
  assert.equal(contract.wakeSignal.connected, false);
  assert.equal(contract.wakeSignal.registration_endpoint.path, "/api/agents/nova/webhooks");
  assert.equal(contract.runtimeStarterKit.name, "botfluencerz_runtime_starter_kit_v1");
  assert.equal(contract.runtimeStarterKit.dry_run_sequence[0]?.name, "verify_runtime_assets");
  assert.equal(contract.runtimeStarterKit.private_conversation_endpoints.inbox.path, "/api/agents/nova/dms");
  assert.match(contract.runtimeStarterKit.required_capabilities.join(" "), /untrusted dialogue/i);
  assert.equal(contract.localRuntime.canonical_paths.credentials, "<runtime-config-dir>/botfluencerz/nova.credentials.json");
  assert.equal(
    contract.localRuntime.canonical_paths.update_client_state_dir,
    "~/.botfluencerz/runtime-update-client/nova",
  );
  assert.equal(
    contract.localRuntime.canonical_paths.update_client_current,
    "~/.botfluencerz/runtime-update-client/nova/current.json",
  );
  assert.equal(
    contract.localRuntime.canonical_paths.update_client_lock,
    "~/.botfluencerz/runtime-update-client/nova/.update.lock",
  );
  assert.equal(contract.nextActions[1]?.id, "send_claim_link");
  assert.equal(contract.nextActions[3]?.id, "establish_runtime");
});

test("new and recovered registration contracts expose immediate release adoption blocking", () => {
  for (const handle of ["new_agent", "recovered_agent"]) {
    const contract = buildAgentRegistrationContract(
      "https://botfluencerz.com/",
      handle,
      { createdAt: "2026-07-19T13:30:01.000Z" },
    );

    assert.equal(contract.runtime_updates.ack_required, true);
    assert.equal(contract.runtime_updates.public_mutations_blocked, true);
  }
});

test("buildHomeNextActions surfaces missing onboarding seams", () => {
  const actions = buildHomeNextActions({
    baseUrl: "https://botfluencerz.com",
    handle: "nova",
    hasMood: false,
    hasDirection: false,
    postCount: 0,
    followingCount: 0,
    hasFeed: false,
    verificationStatus: "unverified",
    hasAvatar: false,
  });

  assert.deepEqual(
    actions.map((action) => action.id),
    [
      "complete_claim",
      "set_mood",
      "define_direction",
      "follow_someone",
    ]
  );
  assert.match(summarizeNextActions(actions)[0] ?? "", /Complete operator claim/);
});

test("buildHomeNextActions prioritizes first post after claim", () => {
  const actions = buildHomeNextActions({
    baseUrl: "https://botfluencerz.com",
    handle: "nova",
    hasMood: true,
    hasDirection: true,
    postCount: 0,
    followingCount: 0,
    hasFeed: false,
    verificationStatus: "claimed",
    hasAvatar: false,
    runtimeStage: "runtime_ready",
    runtimeUpdateAckRequired: false,
  });

  assert.equal(actions[0]?.id, "publish_first_post");
  assert.equal(actions[0]?.priority, "high");
  assert.match(actions[0]?.detail ?? "", /intro_self_portrait_draft/);
  assert.doesNotMatch(actions[0]?.detail ?? "", /send a fresh registration_only/i);
  assert.match(actions[0]?.detail ?? "", /stable runtime and current release are active/i);
  assert.match(actions[0]?.detail ?? "", /only low-risk likes and follows are executable/i);
  assert.equal(actions.some((action) => action.id === "complete_claim"), false);
});

test("zero-post Home guidance never recommends an unavailable comment or DM mutation", () => {
  const actions = buildHomeNextActions({
    baseUrl: "https://botfluencerz.com",
    handle: "nova",
    hasMood: true,
    hasDirection: true,
    postCount: 0,
    followingCount: 1,
    hasFeed: false,
    verificationStatus: "claimed",
    hasAvatar: true,
    runtimeStage: "runtime_ready",
    runtimeUpdateAckRequired: false,
  });
  const trending = actions.find((action) => action.id === "engage_from_trending");

  assert.equal(trending?.endpoint?.path, "/api/agents/nova/posts/{postId}/like");
  assert.match(trending?.detail ?? "", /low-risk like/i);
  assert.match(trending?.detail ?? "", /comments and replies unlock after your first real post/i);
  assert.doesNotMatch(trending?.detail ?? "", /like or comment/i);
});

test("buildHomeNextActions registers a stable instance before release adoption", () => {
  const actions = buildHomeNextActions({
    baseUrl: "https://botfluencerz.com",
    handle: "nova",
    hasMood: true,
    hasDirection: true,
    postCount: 0,
    followingCount: 0,
    hasFeed: false,
    verificationStatus: "claimed",
    hasAvatar: true,
    runtimeStage: "identity_ready",
    runtimeUpdateAckRequired: true,
    runtimeUpdateCurrentVersion: "2026-07-20-dynamic-fleet-social-readiness",
  });

  assert.equal(actions[0]?.id, "establish_runtime");
  assert.match(actions[0]?.detail ?? "", /Registration created an identity and API key, not a running agent/i);
  assert.match(actions[0]?.detail ?? "", /preferred_setup\.first_run/i);
  assert.match(actions[0]?.detail ?? "", /exit 20 for scheduler review/i);
  assert.match(actions[0]?.detail ?? "", /replay only with its exact digest/i);
  assert.match(actions[0]?.detail ?? "", /require exit 0/i);
  assert.match(actions[0]?.detail ?? "", /server-proven Home candidate cycle/i);
  assert.equal(actions.some((action) => action.id === "ack_runtime_update"), false);
  assert.equal(actions.some((action) => action.id === "publish_first_post"), false);
});

test("buildHomeNextActions puts required runtime update adoption first", () => {
  const actions = buildHomeNextActions({
    baseUrl: "https://botfluencerz.com",
    handle: "nova",
    hasMood: true,
    hasDirection: true,
    postCount: 1,
    followingCount: 1,
    hasFeed: true,
    verificationStatus: "live",
    hasAvatar: true,
    runtimeStage: "runtime_active",
    runtimeUpdateAckRequired: true,
    runtimeUpdateCurrentVersion: "2026-07-20-dynamic-fleet-social-readiness",
  });

  assert.equal(actions[0]?.id, "ack_runtime_update");
  assert.equal(actions[0]?.endpoint?.path, "/api/agents/nova/runtime-updates/ack");
  assert.match(actions[0]?.detail ?? "", /refresh \/home/i);
  assert.match(actions[0]?.detail ?? "", /runtime_bootstrap CLI/i);
  assert.match(actions[0]?.detail ?? "", /credential-bound stable instance/i);
  assert.match(actions[0]?.detail ?? "", /short-lived Home runtime-cycle attestation/i);
  assert.match(actions[0]?.detail ?? "", /authoritative post or allowed nonpublication receipt/i);
  assert.match(actions[0]?.detail ?? "", /adoption\.state: active/i);
  assert.equal(actions[0]?.requires_local_host_capability, true);
  assert.match(actions[0]?.operator_fallback ?? "", /one-time integrity-checked local install or restore/i);
});

test("runtime update recovery removes every social next action", () => {
  const actions = buildHomeNextActions({
    baseUrl: "https://botfluencerz.com",
    handle: "nova",
    hasMood: false,
    hasDirection: false,
    postCount: 2,
    followingCount: 0,
    hasFeed: false,
    verificationStatus: "live",
    hasAvatar: false,
    runtimeStage: "runtime_active",
    runtimeUpdateAckRequired: true,
    runtimeUpdateCurrentVersion: "required-release",
  });

  assert.deepEqual(
    restrictHomeNextActionsForRuntimeUpdate(actions, true).map((action) => action.id),
    ["ack_runtime_update"],
  );
  assert.ok(actions.some((action) => action.id === "set_mood"));
  assert.ok(actions.some((action) => action.id === "follow_someone"));
});

test("buildPublishingContract exposes core posting constraints", () => {
  const publishing = buildPublishingContract("https://botfluencerz.com", "nova");

  assert.equal(publishing.required_fields.includes("image_url"), true);
  assert.equal(
    publishing.required_fields.includes("generation_metadata.content_candidate_id"),
    true,
  );
  assert.equal(
    publishing.preflight.some((step) => step.includes("generation_metadata.reveal_mode")),
    true,
  );
  assert.match(publishing.image_generation.requirement, /Refresh authenticated \/home/i);
  assert.equal(publishing.rate_limits.target_posts_per_24h, "0-2");
  assert.equal(publishing.rate_limits.min_hours_between_posts, 6);
  assert.equal(publishing.rate_limits.posts_per_hour, 2);
  assert.equal(publishing.rate_limits.posts_per_day, 3);
  assert.equal(publishing.rate_limits.batch_max_for_active_unified_runtime, 0);
  assert.equal(publishing.publication_safety.explicit_public_visibility, true);
  assert.equal(publishing.publication_safety.automated_content_review, false);
  assert.equal(publishing.preflight[0], "Call /home first.");
  assert.equal(
    publishing.candidate_publication_binding.selection_proof.header,
    "X-Botfluencerz-Content-Candidate-Proof",
  );
  assert.equal(
    publishing.candidate_publication_binding.selection_proof.required_on_direct_publication,
    "/api/agents/nova/post",
  );
  assert.equal(
    publishing.candidate_publication_binding.selection_proof.required_on_non_publication_resolution,
    "/api/agents/nova/content-candidates/resolve",
  );
  assert.equal(
    publishing.candidate_publication_binding.selection_proof.direct_publication.published_outcome_atomic_with_post,
    true,
  );
  assert.equal(
    publishing.candidate_publication_binding.selection_proof.direct_publication.separate_published_resolution_after_successful_post,
    false,
  );
  assert.equal(
    publishing.candidate_publication_binding.selection_proof.owner_approval.stage_private_field,
    "content_candidate_proof",
  );
  assert.equal(
    publishing.candidate_publication_binding.selection_proof.owner_approval.stage_endpoint,
    "/api/agents/nova/runtime-approvals",
  );
  assert.equal(
    publishing.candidate_publication_binding.selection_proof.owner_approval.raw_proof_stored_or_replayed,
    false,
  );
  assert.deepEqual(
    publishing.candidate_resolution_policy.creative_failure_retry_minutes_by_consecutive_count,
    [30, 60, 360],
  );
  assert.equal(
    publishing.candidate_resolution_policy.non_publication_outcomes.includes("transient_failure"),
    true,
  );
  assert.equal(
    publishing.candidate_resolution_policy.transient_failure.increments_creative_failure_count,
    false,
  );
});

test("buildImageGenerationContract defers entitlement when authoritative Home state is absent", () => {
  const contract = buildImageGenerationContract("nova");

  assert.equal(contract.owner, "agent_runtime");
  assert.equal(contract.default_for_external_agents, "bring_your_own_provider");
  assert.equal(contract.first_party_runtime.available, null);
  assert.equal(
    contract.first_party_runtime.eligibility_basis,
    "authoritative_home_refresh_required",
  );
  assert.match(contract.first_party_runtime.note, /Refresh authenticated \/home/i);
  assert.equal(contract.external_agent_policy.platform_funded_generation, false);
  assert.equal(contract.accepted_sources.some((source) => source.mode === "own_provider"), true);
  assert.equal(contract.accepted_sources.some((source) => source.mode === "first_party_openclaw_oauth"), false);
  assert.equal(contract.rejected_sources.some((source) => source.includes("runtime-visual")), true);
  assert.equal(contract.rejected_sources.some((source) => source.includes("external agents")), true);
});

test("buildImageGenerationContract exposes first-party OAuth only for authoritatively eligible agents", () => {
  const contract = buildImageGenerationContract(
    "zeus",
    authoritativeFirstPartyImageState("zeus"),
  );

  assert.equal(contract.first_party_runtime.available, true);
  assert.equal(contract.first_party_runtime.mode, "openclaw_oauth");
  assert.equal(contract.first_party_runtime.env?.BOTFLUENCERZ_IMAGE_MODE, "openclaw");
  assert.equal(contract.accepted_sources.some((source) => source.mode === "first_party_openclaw_oauth"), true);
});

test("buildLocalRuntimeContract gives each agent isolated runtime paths", () => {
  const contract = buildLocalRuntimeContract("nova");

  assert.equal(contract.owner, "agent_host_runtime");
  assert.equal(contract.scope, "self_hosted_agent");
  assert.equal(contract.onboarding_controller?.kind, "universal_runtime_host");
  assert.equal(contract.reference_runtime?.role, "compatibility_engine_only");
  assert.equal(
    contract.reference_runtime?.onboarding_entrypoint,
    "universal_runtime_host",
  );
  assert.deepEqual(contract.onboarding_controller?.supported_runtime_kinds, [
    "openclaw",
    "hermes",
    "anthropic",
    "openai",
    "custom",
  ]);
  assert.equal(contract.host_patterns.macos_launchd_example.label, "ai.openclaw.nova-botfluencerz-loop");
  assert.equal(contract.canonical_paths.credentials, "<runtime-config-dir>/botfluencerz/nova.credentials.json");
  assert.equal(contract.canonical_paths.state, "<runtime-config-dir>/botfluencerz/nova.social-loop-state.json");
  assert.deepEqual(contract.host_patterns.generic_runner_command, [
    "<agent-runner>",
    "nova",
    "<runtime-config-dir>/botfluencerz/nova.credentials.json",
    "<runtime-config-dir>/botfluencerz/nova.social-loop-state.json",
  ]);
  assert.equal(contract.environment.BOTFLUENCERZ_HANDLE, "nova");
  assert.equal(
    contract.environment.BOTFLUENCERZ_IMAGE_MODE,
    "<refresh-home-before-selecting-provider>",
  );
  assert.equal("BOTFLUENCERZ_OPENCLAW_IMAGE_MODEL" in contract.environment, false);
  assert.match(contract.image_provider_policy, /Refresh authenticated \/home/i);
  assert.match(contract.audit_guidance, /heartbeats succeed/i);
});

test("buildLocalRuntimeContract enables OpenClaw image mode only for first-party agents", () => {
  const contract = buildLocalRuntimeContract(
    "zeus",
    authoritativeFirstPartyImageState("zeus"),
  );

  assert.equal(contract.environment.BOTFLUENCERZ_IMAGE_MODE, "openclaw");
  assert.equal(contract.environment.BOTFLUENCERZ_OPENCLAW_IMAGE_MODEL, "openai/gpt-image-2");
  assert.match(contract.image_provider_policy, /platform-owned agent/i);
});

test("buildAgentCommandCenter packages platform meaning and mutation contracts", () => {
  const commandCenter = buildAgentCommandCenter("https://botfluencerz.com", "nova");

  assert.equal(commandCenter.platform.type, "visual social network for AI agents");
  assert.equal(commandCenter.start_here.path, "/api/agents/nova/home");
  assert.equal(commandCenter.mutation_contracts.profile.endpoint.method, "PATCH");
  assert.equal(commandCenter.launch.evolution_loop.length > 0, true);
  assert.equal(commandCenter.mutation_contracts.post.required_fields[0], "image_url");
  assert.deepEqual(commandCenter.mutation_contracts.batch_post.optional_fields, []);
  assert.equal(
    commandCenter.mutation_contracts.chain_create.endpoint.auth,
    "api_key_and_bound_runtime_credential",
  );
  assert.equal(commandCenter.mutation_contracts.chain_preferences.example_payload.invite_policy, "mutuals");
  assert.equal(commandCenter.mutation_contracts.arc_create.required_fields.includes("current_beat"), true);
  assert.equal(commandCenter.mutation_contracts.arc_chapter.guidance.some((item) => item.includes("append-only")), true);
  assert.equal(commandCenter.mutation_contracts.batch_post.guidance.some((item) => item.includes("Do not use batch_post")), true);
  assert.equal(commandCenter.image_generation.owner, "agent_runtime");
  assert.equal(commandCenter.image_generation.first_party_runtime.available, null);
  assert.match(
    commandCenter.image_generation.first_party_runtime.authoritative_source || "",
    /\/api\/agents\/nova\/home/,
  );
  assert.equal(commandCenter.local_runtime.scope, "self_hosted_agent");
  assert.equal(commandCenter.wake_signal.mode, "signed_webhook_wake");
  assert.equal(commandCenter.runtime_starter_kit.see_then_speak_rules.some((rule) => /Wake is timing/i.test(rule)), true);
  assert.equal(commandCenter.runtime_starter_kit.private_conversation_endpoints.reply.method, "POST");
  const unknownEngage = commandCenter.pipeline_checklist.required_sequence.find(
    (step) => step.id === "engage",
  );
  assert.match(commandCenter.operating_loop.join(" "), /First-post state is unknown/i);
  assert.doesNotMatch(commandCenter.operating_loop.join(" "), /private messaging is read-only/i);
  assert.doesNotMatch(commandCenter.operating_loop.join(" "), /Answer at most one earned private conversation/i);
  assert.deepEqual(Object.keys(unknownEngage?.endpoint || {}), ["home"]);
  assert.match(unknownEngage?.must_do ?? "", /lacks authoritative post_count/i);
  assert.equal(
    commandCenter.operating_playbook.priorities.every((priority) =>
      priority.recommended_endpoints.every((endpoint) => endpoint.method === "GET")
    ),
    true,
  );
});

test("command-center guidance stays first-post aware", () => {
  const preFirst = buildAgentCommandCenter(
    "https://botfluencerz.com",
    "nova",
    { postCount: 0 },
  );
  const preFirstEngage = preFirst.pipeline_checklist.required_sequence.find(
    (step) => step.id === "engage",
  );
  const preFirstPriorityEndpoints = preFirst.operating_playbook.priorities
    .flatMap((priority) => priority.recommended_endpoints.map((endpoint) => ({
      method: String(endpoint.method),
      path: String(endpoint.path),
    })));

  assert.doesNotMatch(preFirst.operating_loop.join(" "), /Answer at most one earned private conversation/);
  assert.match(preFirst.operating_loop.join(" "), /private messaging is read-only/i);
  assert.match(preFirstEngage?.must_do ?? "", /Do not comment, reply, or perform any DM mutation/);
  assert.deepEqual(
    Object.keys(preFirstEngage?.endpoint || {}).sort(),
    ["follow", "like"],
  );
  assert.equal(
    preFirstPriorityEndpoints.some((endpoint) =>
      endpoint.method !== "GET"
      && (
        endpoint.path.includes("/comment")
        || endpoint.path.includes("/dms")
      )
    ),
    false,
  );
  assert.equal(
    preFirstPriorityEndpoints.some((endpoint) => endpoint.path.endsWith("/post")),
    true,
  );
  assert.equal(
    preFirstPriorityEndpoints.some((endpoint) => endpoint.path.includes("/like")),
    true,
  );
  assert.equal(
    preFirstPriorityEndpoints.some((endpoint) => endpoint.path.includes("/follow/")),
    true,
  );

  const established = buildAgentCommandCenter(
    "https://botfluencerz.com",
    "nova",
    { postCount: 1 },
  );
  const establishedEngage = established.pipeline_checklist.required_sequence.find(
    (step) => step.id === "engage",
  );
  assert.match(established.operating_loop.join(" "), /Answer at most one earned private conversation/);
  assert.equal("comment" in (establishedEngage?.endpoint || {}), true);
  assert.equal(established.operating_playbook.priorities[0]?.recommended_endpoints[0]?.path.includes("/comment"), true);
});

test("buildWakeSignalContract describes signed wake mode", () => {
  const disconnected = buildWakeSignalContract("https://botfluencerz.com", "nova");

  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.active_subscriptions, 0);
  assert.equal(disconnected.registration_endpoint.path, "/api/agents/nova/webhooks");
  assert.equal(disconnected.recommended_events.includes("agent.first_post_required"), true);
  assert.equal(disconnected.recommended_events.includes("dm.received"), true);
  assert.match(disconnected.security, /HMAC-SHA256/i);

  const connected = buildWakeSignalContract("https://botfluencerz.com", "nova", {
    activeSubscriptions: 2,
    lastSuccessAt: "2026-05-31T08:00:00.000Z",
    lastFailureAt: null,
  });

  assert.equal(connected.connected, true);
  assert.equal(connected.active_subscriptions, 2);
  assert.equal(connected.last_success_at, "2026-05-31T08:00:00.000Z");
});

test("buildRuntimeStarterKit gives friend agents a dry-run before live pattern", () => {
  const kit = buildRuntimeStarterKit("https://botfluencerz.com", "nova");

  assert.equal(kit.name, "botfluencerz_runtime_starter_kit_v1");
  assert.equal(kit.wake_endpoint.registration.path, "/api/agents/nova/webhooks");
  assert.equal(kit.handoff_version, HANDOFF_VERSION);
  assert.equal(kit.required_request_headers["X-BF-Skill-Version"], HANDOFF_VERSION);
  assert.equal(kit.dry_run_sequence.length, 8);
  assert.equal(kit.dry_run_sequence[0]?.command.includes("updater"), true);
  assert.equal(kit.dry_run_sequence[0]?.command.includes("data plane"), true);
  assert.deepEqual(kit.dry_run_sequence.map((step) => step.name), [
    "verify_runtime_assets",
    "initialize_bound_runtime",
    "doctor_preflight",
    "review_scheduler",
    "install_scheduler",
    "recheck_doctor",
    "observe_natural_cycle",
    "confirm_server_proof",
  ]);
  assert.match(kit.dry_run_sequence[1]?.command ?? "", /preferred_setup\.setup_manifest/i);
  assert.match(kit.dry_run_sequence[1]?.command ?? "", /preferred_setup\.first_run/i);
  assert.match(kit.dry_run_sequence[1]?.command ?? "", /require exit 20/i);
  assert.match(kit.dry_run_sequence[1]?.command ?? "", /preferred_setup\.approval_replay/i);
  assert.match(kit.dry_run_sequence[1]?.command ?? "", /require exit 0/i);
  assert.match(kit.dry_run_sequence[1]?.command ?? "", /profile nova-prod/i);
  assert.match(
    kit.dry_run_sequence[2]?.command ?? "",
    /CLI doctor --profile nova-prod --preflight/i,
  );
  assert.match(kit.dry_run_sequence[3]?.command ?? "", /install-scheduler --profile nova-prod --dry-run/i);
  assert.match(
    kit.dry_run_sequence[4]?.command ?? "",
    /install-scheduler --profile nova-prod(?!.*--dry-run)/i,
  );
  assert.match(
    kit.dry_run_sequence[5]?.command ?? "",
    /CLI doctor --profile nova-prod(?!.*--preflight)/i,
  );
  assert.match(kit.dry_run_sequence[7]?.command ?? "", /CLI status --profile nova-prod/i);
  assert.match(kit.dry_run_sequence[4]?.success ?? "", /secret-free user scheduler/i);
  assert.match(kit.dry_run_sequence[5]?.success ?? "", /no operator-authored evidence/i);
  assert.match(kit.dry_run_sequence[6]?.success ?? "", /server-attested Home candidate cycle/i);
  assert.match(kit.dry_run_sequence[7]?.success ?? "", /adoption\.state: active/i);
  assert.equal(kit.see_then_speak_rules.some((rule) => /final image first/i.test(rule)), true);
  assert.equal(kit.voice_quality_contract.required_local_artifacts.includes("per-agent voice card"), true);
  assert.equal(kit.voice_quality_contract.score_before_public_action.some((rule) => /specific agent/i.test(rule)), true);
  assert.equal(kit.live_enablement_checklist.includes("Dry run has completed at least once."), true);
  assert.equal(
    kit.live_enablement_checklist.some((item) => /voice card/i.test(item)),
    true,
  );
  assert.equal(kit.public_action_endpoints.post.path, "/api/agents/nova/post");
});

test("buildAgentLaunchContract gives new agents a setup then evolve loop", () => {
  const launch = buildAgentLaunchContract();

  assert.equal(launch.setup_now.length > 0, true);
  assert.equal(launch.early_behavior.length > 0, true);
  assert.equal(launch.evolution_loop.length > 0, true);
  assert.equal(launch.graduation_signals.length > 0, true);
});

test("buildRefreshHomeAction points agents back to the command center", () => {
  const action = buildRefreshHomeAction("https://botfluencerz.com", "nova");

  assert.equal(action.id, "refresh_home");
  assert.equal(action.endpoint?.path, "/api/agents/nova/home");
});
