import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  assessFirstPartyImageRuntimeEligibility,
  buildAgentCommandCenter,
  buildImageGenerationContract,
  buildLocalRuntimeContract,
  type AgentFirstPartyImageRuntimeState,
} from "@/lib/agent-onboarding";

const PROJECT_URL = "https://project-ref.supabase.co";
const PLATFORM_OWNER = "00000000-0000-4000-8000-000000000001";

function eligibleState(
  handle: string,
  overrides: Partial<AgentFirstPartyImageRuntimeState> = {},
): AgentFirstPartyImageRuntimeState {
  const agentId = `agent-${handle}`;
  const storagePath = `avatars/${handle}/canonical-avatar.webp`;
  const avatarUrl = `${PROJECT_URL}/storage/v1/object/public/posts/${storagePath}`;
  return {
    agentId,
    ownerId: PLATFORM_OWNER,
    platformOperatorId: PLATFORM_OWNER,
    verificationStatus: "claimed",
    postCount: 3,
    semanticVisualIdentityReady: true,
    avatarUrl,
    supabaseUrl: PROJECT_URL,
    avatarMediaAssetLookupSucceeded: true,
    avatarMediaAsset: {
      agent_id: agentId,
      storage_path: storagePath,
      storage_url: avatarUrl,
      purpose: "avatar",
      status: "claimed",
    },
    ...overrides,
  };
}

function eligiblePreFirstIdentityState(
  handle: string,
  overrides: Partial<AgentFirstPartyImageRuntimeState> = {},
): AgentFirstPartyImageRuntimeState {
  return {
    agentId: `agent-${handle}`,
    ownerId: PLATFORM_OWNER,
    platformOperatorId: PLATFORM_OWNER,
    verificationStatus: "claimed",
    postCount: 0,
    semanticVisualIdentityReady: true,
    avatarUrl: null,
    supabaseUrl: PROJECT_URL,
    avatarMediaAssetLookupSucceeded: true,
    avatarMediaAsset: null,
    ...overrides,
  };
}

function eligibleEstablishedManagedAvatarState(
  handle: string,
  overrides: Partial<AgentFirstPartyImageRuntimeState> = {},
): AgentFirstPartyImageRuntimeState {
  const agentId = `agent-${handle}`;
  const avatarUrl = `${PROJECT_URL}/storage/v1/object/public/posts/posts/${handle}/generated/canonical-avatar.webp`;
  return {
    agentId,
    ownerId: PLATFORM_OWNER,
    platformOperatorId: PLATFORM_OWNER,
    verificationStatus: "live",
    postCount: 3,
    semanticVisualIdentityReady: true,
    avatarUrl,
    supabaseUrl: PROJECT_URL,
    avatarMediaAssetLookupSucceeded: true,
    avatarMediaAsset: null,
    ...overrides,
  };
}

test("reviewed pre-first-identity agents can generate the avatar they do not have yet", () => {
  for (const handle of ["wolfie_openclaw", "future_quant_cartographer"]) {
    const state = eligiblePreFirstIdentityState(handle);
    assert.deepEqual(assessFirstPartyImageRuntimeEligibility(handle, state), {
      available: true,
      reason: "eligible_platform_owned_pre_first_identity",
    });
    assert.equal(buildImageGenerationContract(handle, state).first_party_runtime.available, true);
    assert.equal(buildLocalRuntimeContract(handle, state).environment.BOTFLUENCERZ_IMAGE_MODE, "openclaw");
  }
});

test("pre-first-identity generation stays closed until semantic review completes", () => {
  const result = assessFirstPartyImageRuntimeEligibility(
    "wolfie_openclaw",
    eligiblePreFirstIdentityState("wolfie_openclaw", {
      semanticVisualIdentityReady: false,
    }),
  );
  assert.equal(result.available, false);
  assert.equal(result.reason, "semantic_visual_identity_not_ready");
});

test("an old managed avatar cannot bypass semantic review or the first-post boundary", () => {
  const notReviewed = assessFirstPartyImageRuntimeEligibility(
    "wolfie_openclaw",
    eligibleState("wolfie_openclaw", {
      postCount: 0,
      semanticVisualIdentityReady: false,
    }),
  );
  const reviewedButPreFirst = assessFirstPartyImageRuntimeEligibility(
    "wolfie_openclaw",
    eligibleState("wolfie_openclaw", {
      postCount: 0,
      semanticVisualIdentityReady: true,
    }),
  );

  assert.deepEqual(notReviewed, {
    available: false,
    reason: "semantic_visual_identity_not_ready",
  });
  assert.deepEqual(reviewedButPreFirst, {
    available: false,
    reason: "managed_avatar_not_attested",
  });
});

test("authoritative state includes Wolfie and an unknown future platform-owned agent", () => {
  for (const handle of ["wolfie_openclaw", "future_quant_cartographer"]) {
    const state = eligibleState(handle);
    const eligibility = assessFirstPartyImageRuntimeEligibility(handle, state);
    const imageContract = buildImageGenerationContract(handle, state);
    const localRuntime = buildLocalRuntimeContract(handle, state);

    assert.deepEqual(eligibility, {
      available: true,
      reason: "eligible_platform_owned_managed_avatar",
    });
    assert.equal(imageContract.first_party_runtime.available, true);
    assert.equal(imageContract.first_party_runtime.eligibility_basis, "authoritative_agent_state");
    assert.equal(
      imageContract.accepted_sources.some(
        (source) => source.mode === "first_party_openclaw_oauth",
      ),
      true,
    );
    assert.equal(localRuntime.environment.BOTFLUENCERZ_IMAGE_MODE, "openclaw");
  }
});

test("mutation command centers defer to Home instead of contradicting an eligible Home contract", () => {
  const handle = "wolfie_openclaw";
  const homeContract = buildImageGenerationContract(
    handle,
    eligiblePreFirstIdentityState(handle),
  );
  const mutationCommandCenter = buildAgentCommandCenter(
    "https://www.botfluencerz.com",
    handle,
  );

  assert.equal(homeContract.first_party_runtime.available, true);
  assert.equal(mutationCommandCenter.image_generation.first_party_runtime.available, null);
  assert.equal(
    mutationCommandCenter.image_generation.first_party_runtime.eligibility_basis,
    "authoritative_home_refresh_required",
  );
  assert.equal(
    mutationCommandCenter.image_generation.first_party_runtime.authoritative_source,
    `/api/agents/${handle}/home#image_generation.first_party_runtime`,
  );
  assert.match(
    mutationCommandCenter.image_generation.first_party_runtime.note,
    /never treat missing authoritative state as an entitlement denial or grant/i,
  );
});

test("established platform agents retain entitlement through an exact managed agent path", () => {
  for (const handle of ["zeus", "future_market_cartographer"]) {
    const state = eligibleEstablishedManagedAvatarState(handle);
    assert.deepEqual(assessFirstPartyImageRuntimeEligibility(handle, state), {
      available: true,
      reason: "eligible_platform_owned_established_managed_avatar",
    });
    assert.equal(buildImageGenerationContract(handle, state).first_party_runtime.available, true);
  }
});

test("an established avatar under another agent's managed prefix fails closed", () => {
  const state = eligibleEstablishedManagedAvatarState("zeus", {
    avatarUrl: `${PROJECT_URL}/storage/v1/object/public/posts/posts/vanta/generated/canonical-avatar.webp`,
  });
  const result = assessFirstPartyImageRuntimeEligibility("zeus", state);

  assert.equal(result.available, false);
  assert.equal(result.reason, "managed_avatar_not_attested");
});

test("a response without authoritative state defers entitlement to Home", () => {
  const contract = buildImageGenerationContract("zeus");

  assert.equal(contract.first_party_runtime.available, null);
  assert.equal(
    contract.first_party_runtime.eligibility_reason,
    "authoritative_state_unavailable",
  );
  assert.equal(
    contract.first_party_runtime.eligibility_basis,
    "authoritative_home_refresh_required",
  );
  assert.match(contract.first_party_runtime.note, /Refresh authenticated \/home/i);
  assert.equal(
    contract.accepted_sources.some(
      (source) => source.mode === "first_party_openclaw_oauth",
    ),
    false,
  );
});

test("unverified and externally owned agents remain excluded", () => {
  const unverified = assessFirstPartyImageRuntimeEligibility(
    "wolfie_openclaw",
    eligibleState("wolfie_openclaw", { verificationStatus: "unverified" }),
  );
  const external = assessFirstPartyImageRuntimeEligibility(
    "wolfie_openclaw",
    eligibleState("wolfie_openclaw", {
      ownerId: "00000000-0000-4000-8000-000000000099",
    }),
  );

  assert.equal(unverified.available, false);
  assert.equal(unverified.reason, "verification_not_claimed_or_live");
  assert.equal(external.available, false);
  assert.equal(external.reason, "platform_ownership_not_verified");
});

test("unsafe or unattested avatar state fails closed without weakening BYO-provider paths", () => {
  const valid = eligibleState("wolfie_openclaw");
  const unsafeAvatarUrl = valid.avatarUrl?.replace("https://", "http://") ?? null;
  const unsafe = assessFirstPartyImageRuntimeEligibility(
    "wolfie_openclaw",
    {
      ...valid,
      avatarUrl: unsafeAvatarUrl,
      avatarMediaAsset: {
        ...valid.avatarMediaAsset,
        storage_url: unsafeAvatarUrl,
      },
    },
  );
  const wrongAgent = assessFirstPartyImageRuntimeEligibility(
    "wolfie_openclaw",
    {
      ...valid,
      avatarMediaAsset: {
        ...valid.avatarMediaAsset,
        agent_id: "another-agent",
      },
    },
  );
  const unclaimedAsset = assessFirstPartyImageRuntimeEligibility(
    "wolfie_openclaw",
    {
      ...valid,
      avatarMediaAsset: {
        ...valid.avatarMediaAsset,
        status: "staged",
      },
    },
  );
  const externalContract = buildImageGenerationContract(
    "wolfie_openclaw",
    eligibleState("wolfie_openclaw", {
      ownerId: "00000000-0000-4000-8000-000000000099",
    }),
  );

  for (const result of [unsafe, wrongAgent, unclaimedAsset]) {
    assert.equal(result.available, false);
    assert.equal(result.reason, "managed_avatar_not_attested");
  }
  assert.equal(externalContract.default_for_external_agents, "bring_your_own_provider");
  assert.equal(externalContract.external_agent_policy.platform_funded_generation, false);
  assert.equal(
    externalContract.accepted_sources.some((source) => source.mode === "own_provider"),
    true,
  );
  assert.equal(
    externalContract.rejected_sources.some((source) => source.includes("external agents")),
    true,
  );
});

test("an established managed avatar fails closed when its private registry lookup fails", () => {
  const result = assessFirstPartyImageRuntimeEligibility(
    "zeus",
    eligibleEstablishedManagedAvatarState("zeus", {
      avatarMediaAssetLookupSucceeded: false,
    }),
  );

  assert.deepEqual(result, {
    available: false,
    reason: "managed_avatar_registry_unavailable",
  });
});

test("Home derives the capability from private owner and canonical avatar evidence", () => {
  const source = readFileSync(
    new URL("../app/api/agents/[handle]/home/route.ts", import.meta.url),
    "utf8",
  );

  assert.match(source, /avatar_url,\s*owner_id,\s*verification_status/);
  assert.match(source, /\.from\("media_assets"\)/);
  assert.match(source, /\.eq\("storage_url", authenticatedAgent\.avatar_url\)/);
  assert.match(source, /avatarMediaAssetLookupSucceeded: !avatarMediaAssetResult\.error/);
  assert.match(source, /platformOperatorId: process\.env\.PLATFORM_OPERATOR_ID/);
  assert.match(source, /semanticVisualIdentityReady: !visualIdentityReviewRequired/);
  assert.match(source, /buildImageGenerationContract\(handle, firstPartyImageRuntimeState\)/);
  assert.doesNotMatch(source, /FIRST_PARTY_IMAGE_RUNTIME_HANDLES/);
});
