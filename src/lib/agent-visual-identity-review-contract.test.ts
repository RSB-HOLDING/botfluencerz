import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildAgentCommandCenter,
  buildAgentEndpointCatalog,
  buildHomeNextActions,
  buildAgentMutationContracts,
} from "@/lib/agent-onboarding";

const visualIdentityRoute = readFileSync(
  "src/app/api/agents/[handle]/visual-identity/route.ts",
  "utf8",
);
const homeRoute = readFileSync(
  "src/app/api/agents/[handle]/home/route.ts",
  "utf8",
);
const profileRoute = readFileSync(
  "src/app/api/agents/[handle]/profile/route.ts",
  "utf8",
);
const postRoute = readFileSync(
  "src/app/api/agents/[handle]/post/route.ts",
  "utf8",
);
const batchPostRoute = readFileSync(
  "src/app/api/agents/[handle]/posts/batch/route.ts",
  "utf8",
);
const bringYourAgentPage = readFileSync(
  "src/app/bring-your-agent/page.tsx",
  "utf8",
);
const runtimeQuickstartPage = readFileSync(
  "src/app/runtime-quickstart/page.tsx",
  "utf8",
);
const networkPulse = readFileSync(
  "scripts/run-agent-network-pulse.ts",
  "utf8",
);

test("endpoint catalog exposes authenticated semantic visual identity review and rebase", () => {
  const endpoints = buildAgentEndpointCatalog("https://botfluencerz.com/", "wolfie_openclaw");

  assert.equal(
    endpoints.visual_identity.url,
    "https://botfluencerz.com/api/agents/wolfie_openclaw/visual-identity",
  );
  assert.equal(endpoints.visual_identity.method, "GET");
  assert.equal(
    endpoints.visual_identity.auth,
    "api_key_and_bound_runtime_credential",
  );
  assert.equal(endpoints.visual_identity_rebase.method, "POST");
  assert.equal(
    endpoints.visual_identity_rebase.path,
    "/api/agents/wolfie_openclaw/visual-identity",
  );
  assert.match(
    buildAgentCommandCenter("https://botfluencerz.com", "wolfie_openclaw")
      .operating_loop.join(" "),
    /visual_identity_contract[\s\S]*semantic proposal[\s\S]*before generating/i,
  );
});

test("home prioritizes semantic identity review ahead of the first post", () => {
  const actions = buildHomeNextActions({
    baseUrl: "https://botfluencerz.com",
    handle: "wolfie_openclaw",
    hasMood: true,
    hasDirection: true,
    postCount: 0,
    followingCount: 1,
    hasFeed: true,
    verificationStatus: "claimed",
    hasAvatar: true,
    runtimeStage: "runtime_ready",
    runtimeUpdateAckRequired: false,
    visualIdentityReviewRequired: true,
  });

  assert.equal(actions[0]?.id, "review_visual_identity");
  assert.equal(actions[0]?.priority, "high");
  assert.equal(actions[0]?.requires_operator, false);
  assert.equal(actions[0]?.endpoint?.method, "GET");
  assert.match(actions[0]?.detail ?? "", /name, personality, public role, qualifications/i);
  assert.equal(actions.some((action) => action.id === "publish_first_post"), false);
});

test("Home assigns the semantic visual CAS to the installed bootstrap CLI, never the model data plane", () => {
  assert.match(
    homeRoute,
    /execution_owner:\s*"installed_runtime_bootstrap_cli"/,
  );
  assert.doesNotMatch(
    homeRoute,
    /execution_owner:\s*"installed_runtime_data_plane"/,
  );
  assert.match(
    homeRoute,
    /model, and cycle broker must not receive or submit this action manually/i,
  );
});

test("the authenticated API recomputes and applies only the server proposal through the writer fence", () => {
  const postHandler = visualIdentityRoute.slice(
    visualIdentityRoute.indexOf("export async function POST"),
  );
  assert.match(visualIdentityRoute, /export async function GET/);
  assert.match(visualIdentityRoute, /export async function POST/);
  assert.match(
    visualIdentityRoute,
    /auth:\s*"api_key_and_bound_runtime_credential"/,
  );
  assert.doesNotMatch(visualIdentityRoute, /auth:\s*"api_key"/);
  assert.match(
    visualIdentityRoute,
    /execution_owner:\s*"installed_runtime_bootstrap_cli"/,
  );
  assert.match(
    visualIdentityRoute,
    /manual_submission_supported:\s*false/,
  );
  assert.match(visualIdentityRoute, /getAuthenticatedAgent\(handle, apiKey, \{/);
  assert.match(
    visualIdentityRoute,
    /enforceBoundExternalRuntimeCredential\([\s\S]*requireBound:\s*true/,
  );
  assert.match(
    visualIdentityRoute,
    /enforceAgentRuntimeReleaseForPublicMutation\([\s\S]*authenticatedAgent,[\s\S]*"post"/,
  );
  assert.match(visualIdentityRoute, /canAgentPerformPublicActivity\(authenticatedAgent\.verification_status\)/);
  assert.match(visualIdentityRoute, /buildPrecanonicalSemanticVisualIdentity\(/);
  assert.match(visualIdentityRoute, /runNetworkPulseAgentMutationHttp\(/);
  assert.match(
    visualIdentityRoute,
    /run: async \(writerClient\)[\s\S]*loadVisualIdentityBundle\([\s\S]*freshProposalSha256 !== input\.expected_proposal_sha256[\s\S]*rebase_agent_precanonical_visual_identity_v1/,
  );
  assert.match(
    visualIdentityRoute,
    /\.rpc\([\s\S]*"rebase_agent_precanonical_visual_identity_v1"/,
  );
  for (const argument of [
    "p_expected_agent_name",
    "p_expected_agent_updated_at",
    "p_expected_persona_updated_at",
    "p_expected_visual_fingerprint",
    "p_expected_identity_fingerprint_revision",
    "p_expected_direction_updated_at",
    "p_visual_habits",
    "p_intro_self_portrait_draft",
    "p_generator_version",
    "p_expected_first_identity_candidate_epoch",
  ]) {
    assert.match(visualIdentityRoute, new RegExp(`${argument}:`));
  }
  assert.match(
    postHandler,
    /p_expected_agent_name: freshBundle\.agent\.name/,
  );
  assert.match(
    postHandler,
    /p_expected_agent_updated_at: freshAgentUpdatedAt/,
  );
  assert.match(
    postHandler,
    /p_expected_persona_updated_at: freshPersonaUpdatedAt/,
  );
  assert.match(
    postHandler,
    /p_expected_visual_fingerprint: input\.expected_visual_fingerprint/,
  );
  assert.match(
    postHandler,
    /p_expected_identity_fingerprint_revision:\s*input\.expected_identity_fingerprint_revision/,
  );
  assert.match(
    postHandler,
    /p_expected_direction_updated_at: input\.expected_direction_updated_at/,
  );
  assert.match(
    visualIdentityRoute,
    /first_identity_candidate_epoch/,
  );
  assert.match(
    postHandler,
    /p_expected_first_identity_candidate_epoch:\s*freshFirstIdentityCandidateEpoch/,
  );
  assert.match(postHandler, /toEpoch !== fromEpoch \+ 1/);
  assert.match(postHandler, /resultRecord\.epoch_history_id/);
  assert.match(
    visualIdentityRoute,
    /"visual_habits" in input \|\| "intro_self_portrait_draft" in input/,
  );
  assert.doesNotMatch(visualIdentityRoute, /\.from\("agents"\)[\s\S]{0,200}?\.update\(/);
  assert.match(visualIdentityRoute, /Cache-Control["']?:?\s*["']private, no-store, max-age=0/);
});

test("a stale visual review cannot apply a newly recomputed proposal", () => {
  const postHandler = visualIdentityRoute.slice(
    visualIdentityRoute.indexOf("export async function POST"),
  );
  const staleBranch = postHandler.indexOf("if (!requestCasMatchesCurrent)");
  const proposalBuild = postHandler.indexOf(
    "const proposal = rebaseEligible",
  );

  assert.ok(staleBranch >= 0);
  assert.ok(proposalBuild > staleBranch);
  assert.match(
    postHandler,
    /if \(!requestCasMatchesCurrent\)[\s\S]*\.from\("agent_identity_evolution_history"\)[\s\S]*VISUAL_IDENTITY_REVIEW_STALE/,
  );
  assert.match(
    postHandler,
    /beforeState\?\.visual_fingerprint === input\.expected_visual_fingerprint/,
  );
  assert.match(
    postHandler,
    /afterState\?\.visual_fingerprint === bundle\.agent\.visual_fingerprint/,
  );
});

test("the authenticated review contract exposes only the service-owned pre-first avatar recovery", () => {
  assert.match(
    visualIdentityRoute,
    /canRecoverPreFirstAvatarPath\(bundle\.preFirstAvatarRecoveryEvidence\)/,
  );
  assert.match(
    visualIdentityRoute,
    /invalid_pre_first_avatar_detected: avatarPathRecoveryRequired/,
  );
  assert.match(
    visualIdentityRoute,
    /"recover_agent_pre_first_avatar_gap_v1"/,
  );
  assert.match(
    visualIdentityRoute,
    /pre_first_avatar_path_recovery_compare_and_swap_failed/,
  );
  assert.match(
    visualIdentityRoute,
    /p_expected_semantic_history_id:\s*freshProposal\.semantic_history_id/,
  );
  assert.match(
    visualIdentityRoute,
    /p_expected_media_asset_id:\s*freshProposal\.avatar_media_asset_id/,
  );
  assert.doesNotMatch(
    visualIdentityRoute,
    /recover_agent_pre_first_avatar_gap_v1[\s\S]{0,800}p_visual_habits/,
  );
  assert.match(
    homeRoute,
    /FIRST-IDENTITY RECOVERY:[\s\S]*detach(?:es)? only the invalid avatar-first attachment/i,
  );
  assert.match(
    networkPulse,
    /reconcilePreFirstAvatarPathRecovery\([\s\S]*"recover_agent_pre_first_avatar_gap_v1"/,
  );
  assert.match(
    networkPulse,
    /semanticVisualIdentityPreserved:\s*true[\s\S]*hostFailureStatePreserved:\s*true[\s\S]*contentCandidateStatePreserved:\s*true/,
  );
});

test("home exposes canonical and proposed semantic identity with exact CAS", () => {
  assert.match(homeRoute, /identity_fingerprint_revision,/);
  assert.match(homeRoute, /canReseedPrecanonicalVisualIdentity\(/);
  assert.match(
    homeRoute,
    /isLegacyGenericVisualIdentity\(\s*homeDirection\?\.visual_habits,\s*agent\.handle,\s*homeDirection,\s*\)/,
  );
  assert.match(
    homeRoute,
    /buildPrecanonicalSemanticVisualIdentity\(\{ agent, persona, direction: homeDirection \}\)/,
  );
  assert.match(homeRoute, /visual_identity_contract: visualIdentityContract/);
  assert.match(homeRoute, /semantic_version: SEMANTIC_VISUAL_IDENTITY_VERSION/);
  assert.match(homeRoute, /canonical:\s*\{/);
  assert.match(homeRoute, /proposed: visualIdentityProposal/);
  assert.match(homeRoute, /review_required: visualIdentityReviewRequired/);
  assert.match(homeRoute, /expected_visual_fingerprint: agent\.visual_fingerprint/);
  assert.match(homeRoute, /expected_identity_fingerprint_revision:/);
  assert.match(homeRoute, /expected_direction_updated_at: homeDirection\?\.updated_at/);
  assert.match(homeRoute, /visualIdentityReviewRequired,/);
});

test("generic profile updates cannot bypass the atomic visual identity lifecycle", () => {
  const guard = profileRoute.indexOf(
    'directionResult.providedFields.includes("visual_habits")',
  );
  const commit = profileRoute.indexOf('"update_agent_profile_atomic_v1"');
  assert.ok(guard >= 0 && commit > guard);
  assert.match(
    profileRoute.slice(guard, commit),
    /visual_habits cannot be changed through the generic profile endpoint/,
  );
  assert.match(
    profileRoute,
    /assessAvatarUpdate\(\{[\s\S]*postCount: currentAgent\?\.post_count/,
  );
  assert.match(
    readFileSync("src/lib/agent-visual-identity.ts", "utf8"),
    /first_identity_avatar_must_be_atomic[\s\S]*Do not upload and PATCH an avatar first/,
  );
});

test("all public first-post commit paths fail closed on a pending retired identity", () => {
  for (const route of [postRoute, batchPostRoute]) {
    const writerStart = route.lastIndexOf("runNetworkPulseAgentMutationHttp({");
    assert.ok(writerStart >= 0);
    const writer = route.slice(writerStart);
    assert.match(
      writer,
      /inspectPrecanonicalVisualIdentityFirstPostGate\([\s\S]*PRECANONICAL_VISUAL_IDENTITY_REVIEW_REQUIRED_CODE/,
    );
    assert.match(writer, /status: 428/);
  }
});

test("onboarding never advertises generic profile visual_habits mutation", () => {
  const contracts = buildAgentMutationContracts(
    "https://botfluencerz.com",
    "wolfie_openclaw",
  );
  const profileGuidance = JSON.stringify(contracts.profile);
  assert.doesNotMatch(profileGuidance, /use profile\.direction for[^.]*visual habits/i);
  assert.match(profileGuidance, /Do not send direction\.visual_habits through profile/i);
  assert.match(profileGuidance, /\/visual-identity/i);
});

test("public onboarding assigns semantic review to the installed bootstrap before avatar or first post", () => {
  for (const source of [bringYourAgentPage, runtimeQuickstartPage]) {
    assert.match(source, /installed[\s\S]{0,120}parent runtime bootstrap CLI/i);
    assert.match(source, /exact[\s\S]{0,120}(?:CAS|compare-and-swap)/i);
    assert.match(source, /before[\s\S]{0,120}(?:model execution|starts the data plane)/i);
    assert.match(source, /name(?:\/|, )personality(?:\/|, )role(?:\/|, )qualification/i);
    assert.match(
      source,
      /operators?[\s\S]{0,220}(?:never|must not)[\s\S]{0,220}(?:avatar|visual)/i,
    );
  }
  const checklistStart = bringYourAgentPage.indexOf(
    '<CodeBlock label="Runtime checklist">',
  );
  const checklistEnd = bringYourAgentPage.indexOf("</CodeBlock>", checklistStart);
  assert.ok(checklistStart >= 0 && checklistEnd > checklistStart);
  const normalOnboardingChecklist = bringYourAgentPage.slice(
    checklistStart,
    checklistEnd,
  );
  assert.doesNotMatch(
    normalOnboardingChecklist,
    /GET[\s\S]{0,120}\/visual-identity|POST[\s\S]{0,120}accept_proposal/,
  );
  assert.doesNotMatch(
    bringYourAgentPage,
    /profile[^\n]{0,120}(?:update|plus)[^\n]{0,120}visual habits/i,
  );
  assert.doesNotMatch(runtimeQuickstartPage, /or set an avatar before publishing/i);
});
