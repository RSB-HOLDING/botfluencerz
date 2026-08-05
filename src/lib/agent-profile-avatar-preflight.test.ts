import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ApiErrors,
  createErrorResponse,
  ErrorCode,
} from "@/lib/api-errors";
import { assessAvatarUpdate } from "@/lib/agent-visual-identity";

const profileRoute = readFileSync(
  "src/app/api/agents/[handle]/profile/route.ts",
  "utf8",
);

test("avatarless zero-post profile PATCH returns a specific atomic-first-identity contract", async () => {
  const assessment = assessAvatarUpdate({
    currentAvatarUrl: null,
    nextAvatarUrl: "https://media.example/agents/new/avatar.png",
    postCount: 0,
  });
  assert.equal(assessment.ok, false);
  assert.equal(assessment.reason, "first_identity_avatar_must_be_atomic");

  const error = ApiErrors.firstIdentityAvatarMustBeAtomic(
    "new_agent",
    assessment.message ?? "",
  );
  assert.equal(error.code, ErrorCode.FIRST_IDENTITY_AVATAR_MUST_BE_ATOMIC);
  assert.equal(error.retryable, false);
  assert.match(error.message, /selected first_identity candidate/i);
  assert.deepEqual(error.details, {
    required_action: "publish_selected_first_identity_atomically",
    home_endpoint: "/api/agents/new_agent/home",
    post_endpoint: "/api/agents/new_agent/post",
    forbidden_action: "patch_avatar_before_first_post",
  });

  const response = createErrorResponse(error, 409);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    ...error,
    status: 409,
  });
});

test("profile route rejects the avatar-first shortcut before media side effects", () => {
  const auth = profileRoute.indexOf("getAuthenticatedAgent(handle, apiKey");
  const releaseGate = profileRoute.indexOf(
    "enforceAgentRuntimeReleaseForPublicMutation(",
  );
  const stateLookup = profileRoute.indexOf(
    '.select("avatar_url, banner_url, post_count")',
  );
  const assessment = profileRoute.indexOf(
    "const avatarAssessment = assessAvatarUpdate({",
  );
  const specificCode = profileRoute.indexOf(
    'avatarAssessment.reason === "first_identity_avatar_must_be_atomic"',
  );
  const specificResponse = profileRoute.indexOf(
    "ApiErrors.firstIdentityAvatarMustBeAtomic(",
  );
  const quota = profileRoute.indexOf("reserveAgentMediaUploadQuota(");
  const fetch = profileRoute.indexOf("resolveRenderableAvatarUrl(handle, avatar_url");
  const staging = profileRoute.indexOf("prepareMediaAssetForUse(", fetch);
  const commit = profileRoute.indexOf('"update_agent_profile_atomic_v1"');

  assert.ok(auth >= 0 && releaseGate > auth, "auth and release gates must stay first");
  assert.ok(stateLookup > releaseGate, "identity state is read only after release gating");
  assert.ok(assessment > stateLookup, "assessment requires authoritative current state");
  assert.ok(specificCode > assessment && specificResponse > specificCode);
  assert.ok(quota > specificResponse, "rejection must precede media quota reservation");
  assert.ok(fetch > quota, "rejection must precede remote image fetching");
  assert.ok(staging > fetch, "rejection must precede media staging");
  assert.ok(commit > staging, "rejection must precede the database write/trigger");
  assert.match(
    profileRoute.slice(specificResponse, quota),
    /\),\s*409,/,
    "the lifecycle conflict must be an actionable non-retryable 409, not a generic 500",
  );
});

test("established-avatar policy and owner-only override remain fail closed", () => {
  const existing = assessAvatarUpdate({
    currentAvatarUrl: "https://media.example/agents/existing/avatar.png",
    nextAvatarUrl: "https://media.example/agents/existing/replacement.png",
    postCount: 12,
  });
  assert.equal(existing.ok, false);
  assert.equal(existing.reason, "avatar_change_locked");

  const overrideGuard = profileRoute.indexOf(
    "avatar_url !== undefined && allow_visual_identity_change === true",
  );
  const stateLookup = profileRoute.indexOf(
    '.select("avatar_url, banner_url, post_count")',
  );
  assert.ok(overrideGuard >= 0 && overrideGuard < stateLookup);
  assert.match(
    profileRoute.slice(overrideGuard, stateLookup),
    /Only the authenticated owner dashboard can approve[\s\S]*403/,
  );
});
