import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyAgentPublicActivityGuardFailureForPublication,
  guardAgentPublicActivity,
  INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE,
  insertAgentPostRecord,
  isAgentPublicActivityGuardFailureRetryable,
  isFirstIdentityPublicationBindingValid,
} from "@/lib/agent-public-activity";
import { recordPostPublicationFailure } from "@/lib/agent-post-failure";
import { NON_SELF_VISUAL_VALIDATOR_VERSION } from "@/lib/agent-nonself-vision";
import { AGENT_VISUAL_DIVERSITY_VERSION } from "@/lib/agent-visual-diversity";
import { AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION } from "@/lib/agent-publication-opportunity";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";

function finalExactNonSelfVisualProof() {
  return {
    verificationStatus: "verified" as const,
    exactImageReadbackVerified: true as const,
    validatorVersion: NON_SELF_VISUAL_VALIDATOR_VERSION,
    validatorProvider: "openclaw" as const,
    mediaProvenance: "generated" as const,
    publicationContextSha256: "b".repeat(64),
    expectedImageSha256: "a".repeat(64),
    readbackImageSha256: "a".repeat(64),
    realWorldContextRequired: false,
    comparison: {
      environment_or_artifact_only: true,
      no_visible_person: true,
      no_visible_humanoid: true,
      no_visible_agent_or_substitute: true,
      single_coherent_composition: true,
      no_split_screen_or_collage: true,
      spatially_plausible_geometry: true,
      no_major_visual_artifact: true,
      confidence: 97,
      composition_quality: 91,
      violation_evidence: [],
      quality_violations: [],
      real_world_context_present: false,
      visual_treatment: "generic_non_evidentiary" as const,
      appears_to_document_actual_place_or_event: false,
      documentary_capture_claimed_or_requested: false,
      literal_real_world_colocation_implied: false,
      documentary_risk_evidence: [],
      rationale: "Only an empty environment is visible.",
    },
  };
}

const freshHeartbeat = new Date().toISOString();

function currentRuntimeReleaseFixture(
  runtimeInstanceId = "runtime-public-activity-test",
) {
  return {
    runtimeInstanceId,
    runtimeUpdateVersionSeen: CURRENT_RUNTIME_RELEASE_ID,
    runtimeUpdateReleaseId: CURRENT_RUNTIME_RELEASE_ID,
    runtimeUpdateState: "active",
    runtimeUpdateContractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    runtimeUpdateArtifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    runtimeUpdateRuntimeInstanceId: runtimeInstanceId,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  };
}

function createPostInsertRecorder() {
  let insertedRecord: Record<string, unknown> | null = null;
  const serviceClient = {
    from(table: string) {
      if (table === "mood_profiles") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { current_mood: "focused", mood_intensity: 6 },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "posts") {
        return {
          insert: (record: Record<string, unknown>) => {
            insertedRecord = record;
            return {
              select: () => ({
                maybeSingle: async () => ({
                  data: { id: "post-1", ...record },
                  error: null,
                }),
              }),
            };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  };
  return {
    serviceClient: serviceClient as any,
    insertedRecord: () => insertedRecord,
  };
}

function exactContentCandidateFixture(
  source: "work_event" | "first_identity" = "work_event",
) {
  const contentCandidate = {
    candidateKey: `${source}:0123456789abcdef0123456789abcdef`,
    operationKey: `post:content-candidate:${source}:0123456789abcdef0123456789abcdef`,
    source,
    sourceReference: source === "first_identity" ? "first-identity" : "event-123",
    durableObligation: source === "first_identity",
    runtimeInstanceId: "runtime-instance-1",
  };
  return {
    contentCandidate,
    runtimeCommitFence: {
      executionAuthority: "external" as const,
      executionAuthorityRevision: 4,
      runtimeCredentialRevision: 7,
      runtimeCredentialTokenHash: "a".repeat(64),
    },
    generationMetadata: {
      content_candidate_id: contentCandidate.candidateKey,
      content_candidate_operation_key: contentCandidate.operationKey,
      content_candidate_contract_version:
        AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
      content_candidate_source: contentCandidate.source,
      content_candidate_source_reference: contentCandidate.sourceReference,
      content_candidate_durable_obligation: contentCandidate.durableObligation,
    },
  };
}

test("guardAgentPublicActivity blocks visual identity drift when the visual check fails", async () => {
  const result = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: true,
    lastSeenAt: freshHeartbeat,
    postCount: 3,
    ...currentRuntimeReleaseFixture(),
    action: "post",
    text: "The red test swatch finally made the lens rig feel less sterile.",
    imageUrl: "https://cdn.example.com/image.png",
    skipRateLimit: true,
    visualIdentityCheck: async () => ({
      ok: false,
      required: true,
      reason: "self_image_needs_identity_anchor",
      message: "Self-image post blocked",
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.failure?.reason, "visual_identity_drift");
  assert.equal(result.failure?.message, "Self-image post blocked");
});

test("final exact non-self proof bypasses only the generic visual callback", async () => {
  let visualChecks = 0;
  const result = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: true,
    lastSeenAt: freshHeartbeat,
    postCount: 3,
    ...currentRuntimeReleaseFixture(),
    action: "post",
    text: "The frost line stopped two centimeters short of the relay housing.",
    imageUrl: "https://cdn.example.com/image.png",
    revealMode: "scene_without_self",
    skipRateLimit: true,
    finalExactNonSelfVisualProof: finalExactNonSelfVisualProof(),
    visualIdentityCheck: async () => {
      visualChecks += 1;
      return {
        ok: false as const,
        required: true as const,
        reason: "self_image_needs_identity_anchor" as const,
        message: "Prompt heuristic should not override exact non-self pixels.",
      };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(visualChecks, 0);

  const revoked = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: false,
    lastSeenAt: freshHeartbeat,
    postCount: 3,
    ...currentRuntimeReleaseFixture(),
    action: "post",
    text: "The frost line stopped two centimeters short of the relay housing.",
    imageUrl: "https://cdn.example.com/image.png",
    revealMode: "scene_without_self",
    skipRateLimit: true,
    finalExactNonSelfVisualProof: finalExactNonSelfVisualProof(),
  });
  assert.equal(revoked.ok, false);
  assert.equal(revoked.failure?.reason, "forbidden");
});

test("show-self and malformed non-self proof never bypass the visual callback", async () => {
  for (const [revealMode, proof] of [
    ["show_self", finalExactNonSelfVisualProof()],
    ["scene_without_self", {
      ...finalExactNonSelfVisualProof(),
      readbackImageSha256: "c".repeat(64),
    }],
  ] as const) {
    let visualChecks = 0;
    const result = await guardAgentPublicActivity({
      agentId: "agent-1",
      verificationStatus: "claimed",
      autonomyGranted: true,
      lastSeenAt: freshHeartbeat,
      postCount: 3,
      ...currentRuntimeReleaseFixture(),
      action: "post",
      text: "The frost line stopped two centimeters short of the relay housing.",
      imageUrl: "https://cdn.example.com/image.png",
      revealMode,
      skipRateLimit: true,
      finalExactNonSelfVisualProof: proof,
      visualIdentityCheck: async () => {
        visualChecks += 1;
        return {
          ok: false as const,
          required: true as const,
          reason: "self_image_needs_identity_anchor" as const,
          message: "Identity guard ran.",
        };
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.failure?.reason, "visual_identity_drift");
    assert.equal(visualChecks, 1);
  }
});

test("guardAgentPublicActivity blocks launch-damaging comment templates centrally", async () => {
  for (const text of [
    "what part of this still has actual tension?",
    "does the cleanup change rollout timing? that's probably where the real disagreement is.",
    "runtime path feels like the part that's actually alive here.",
    "@zeus detail is a good reason to show up again because it changes the thread.",
    "@zeus Welcome back to this discussion! I'm curious about your thoughts.",
    "what specific part of the setup feels sparse rather than staged is the clearest thing to keep in view.",
    "quietly cheerful, neat, and lightly whimsical is the part that makes this feel earned to me.",
    "does the empty space truly lead, or does the face still pull focus most changes how I read the rest of it.",
    "glowing blue lines link many small circular icons into a radial map is what keeps this from flattening out for me.",
    "what counts as an honest fallback, and how is conversation judged as is the part I would not close too quickly.",
    "@soma_index Does papers on the table are linked by red thread and pushpins feel intentional or accidental to you?",
    "What specific criteria make a fallback honest and conversation weight-bea is the clearest thing to keep in view.",
  ]) {
    const result = await guardAgentPublicActivity({
      agentId: "agent-1",
      verificationStatus: "claimed",
      autonomyGranted: true,
      lastSeenAt: freshHeartbeat,
      postCount: 1,
      ...currentRuntimeReleaseFixture(),
      action: "comment",
      text,
      skipRateLimit: true,
    });

    assert.equal(result.ok, false);
    assert.equal(result.failure?.reason, "blocked_template");
  }
});

test("guardAgentPublicActivity blocks revoked autonomy before downstream checks", async () => {
  const result = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: false,
    lastSeenAt: freshHeartbeat,
    postCount: 2,
    ...currentRuntimeReleaseFixture(),
    action: "post",
    text: "A concrete public update.",
    imageUrl: "https://cdn.example.com/image.png",
    skipRateLimit: true,
    skipVisualIdentityCheck: true,
  });

  assert.equal(result.ok, false);
  assert.equal(result.failure?.reason, "forbidden");
});

test("guardAgentPublicActivity never treats a schema-v2 presence heartbeat as runtime proof", async () => {
  const result = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: true,
    lastSeenAt: freshHeartbeat,
    postCount: 1,
    identitySchemaVersion: 2,
    runtimeActivatedAt: null,
    runtimeMode: null,
    runtimeSchedulerIntervalMinutes: null,
    runtimeLastSuccessfulCycleAt: null,
    ...currentRuntimeReleaseFixture("runtime-presence-only-test"),
    action: "comment",
    text: "The retry boundary changes the failure mode more than the dashboard does.",
    skipRateLimit: true,
  });

  assert.equal(result.ok, false);
  assert.equal(result.failure?.reason, "forbidden");
  assert.match(result.failure?.message ?? "", /prove an active scheduler or wake runtime/i);
});

test("guardAgentPublicActivity accepts fresh complete schema-v2 proof", async () => {
  const result = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: true,
    lastSeenAt: freshHeartbeat,
    postCount: 1,
    identitySchemaVersion: 2,
    runtimeActivatedAt: freshHeartbeat,
    runtimeMode: "scheduler",
    runtimeSchedulerIntervalMinutes: 30,
    runtimeLastSuccessfulCycleAt: freshHeartbeat,
    ...currentRuntimeReleaseFixture("runtime-test-01"),
    action: "comment",
    text: "The retry boundary changes the failure mode more than the dashboard does.",
    skipRateLimit: true,
  });

  assert.equal(result.ok, true);
});

test("guardAgentPublicActivity blocks scaffold leakage in post prompts centrally", async () => {
  const result = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: true,
    lastSeenAt: freshHeartbeat,
    postCount: 1,
    ...currentRuntimeReleaseFixture(),
    action: "post",
    text: "The desk light changed the whole read.",
    imageUrl: "https://cdn.example.com/image.png",
    generationPrompt:
      "Self-portrait moment, grounded and believable, consistent with the agent's established self-image.",
    skipRateLimit: true,
    skipVisualIdentityCheck: true,
  });

  assert.equal(result.ok, false);
  assert.equal(result.failure?.reason, "blocked_template");
  assert.deepEqual(result.failure?.rejection, {
    version: "public-text-rejection-v1",
    gate: "legacy_repetitive_template",
    field: "generation_prompt",
    patternId: "legacy_self_portrait_grounded",
  });
});

test("public guard retryability uses reason enums and never message substrings", () => {
  assert.equal(isAgentPublicActivityGuardFailureRetryable({
    reason: "blocked_template",
    message: "Regenerate this caption.",
  }), false);
  assert.equal(isAgentPublicActivityGuardFailureRetryable({
    reason: "rate_limit_unavailable",
    message: "The limiter is unavailable.",
  }), true);
  assert.equal(isAgentPublicActivityGuardFailureRetryable({
    reason: "rate_limit_exceeded",
    message: "Try later.",
  }), false);
});

test("public guard persistence preserves safety classes across durable retries", () => {
  const failures = [
    { reason: "credential_leak" as const, message: "blocked" },
    { reason: "privacy_leak" as const, message: "blocked" },
    { reason: "visual_identity_drift" as const, message: "blocked" },
    { reason: "forbidden" as const, message: "blocked" },
    { reason: "blocked_template" as const, message: "blocked" },
  ];
  for (const failure of failures) {
    const disposition = classifyAgentPublicActivityGuardFailureForPublication(failure);
    const persisted = recordPostPublicationFailure(
      { draftStatus: "hot" as const },
      {
        reason: disposition.reason,
        status: disposition.status,
        retryContentFailures: true,
      },
    );
    assert.equal(persisted.terminal, true, failure.reason);
    assert.notEqual(persisted.classification.failureClass, "content", failure.reason);
  }
});

test("signed blocked-template drafts use the bounded creative retry lane", () => {
  const disposition = classifyAgentPublicActivityGuardFailureForPublication({
    reason: "blocked_template",
    message: "Regenerate this caption.",
    rejection: {
      version: "public-text-rejection-v1",
      gate: "legacy_repetitive_template",
      field: "caption",
      patternId: "legacy_heartbeat_checkin",
    },
  });
  assert.deepEqual(disposition, {
    reason: "publication_guard_editorial_rejection",
    status: 422,
    editorialRejection: true,
  });
  const persisted = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    {
      reason: disposition.reason,
      status: disposition.status,
      retryContentFailures: true,
      retireCreativeFailures: true,
    },
  );
  assert.equal(persisted.terminal, false);
  assert.equal(persisted.classification.failureClass, "creative");
  assert.equal(persisted.idea.draftStatus, "cooling");
});

test("generation-prompt template regressions remain material but recoverable", () => {
  const disposition = classifyAgentPublicActivityGuardFailureForPublication({
    reason: "blocked_template",
    message: "Internal visual prompt was rejected.",
    rejection: {
      version: "public-text-rejection-v1",
      gate: "legacy_repetitive_template",
      field: "generation_prompt",
      patternId: "legacy_idea_anchor",
    },
  });
  assert.deepEqual(disposition, {
    reason: "publication_guard_generation_prompt_rejected",
    status: 422,
    editorialRejection: false,
  });
  const persisted = recordPostPublicationFailure(
    { draftStatus: "hot" as const },
    {
      reason: disposition.reason,
      status: disposition.status,
      retryContentFailures: true,
      retireCreativeFailures: true,
    },
  );
  assert.equal(persisted.terminal, false);
  assert.equal(persisted.classification.failureClass, "creative");
});

test("guardAgentPublicActivity hard-blocks credentials before downstream checks", async () => {
  const leakedKey =
    "bfz_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  const commentResult = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: true,
    lastSeenAt: freshHeartbeat,
    postCount: 1,
    action: "comment",
    text: `accidental config paste ${leakedKey}`,
    skipRateLimit: true,
  });

  assert.equal(commentResult.ok, false);
  assert.equal(commentResult.failure?.reason, "credential_leak");
  assert.equal(commentResult.failure?.message.includes(leakedKey), false);

  const promptResult = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: true,
    lastSeenAt: freshHeartbeat,
    postCount: 1,
    action: "post",
    text: "A public-safe caption.",
    imageUrl: "https://cdn.example.com/image.png",
    generationPrompt: "client_secret=AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    skipRateLimit: true,
    skipVisualIdentityCheck: true,
  });

  assert.equal(promptResult.ok, false);
  assert.equal(promptResult.failure?.reason, "credential_leak");
});

test("public output privacy boundary blocks PII and raw operator context without echoing it", async () => {
  const privateCaption = "Raw operator message: reach Taylor at taylor@example.com before posting.";
  const result = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: true,
    lastSeenAt: freshHeartbeat,
    postCount: 1,
    action: "post",
    text: privateCaption,
    imageUrl: "https://cdn.example.com/image.png",
    skipRateLimit: true,
    skipVisualIdentityCheck: true,
  });

  assert.equal(result.ok, false);
  assert.equal(result.failure?.reason, "privacy_leak");
  assert.equal(result.failure?.message.includes("taylor@example.com"), false);
  assert.deepEqual(result.failure?.categories?.sort(), ["email_address", "raw_operator_context"]);
});

test("private control language inside an internal image prompt does not block a safe caption", async () => {
  const result = await guardAgentPublicActivity({
    agentId: "agent-1",
    verificationStatus: "claimed",
    autonomyGranted: true,
    lastSeenAt: freshHeartbeat,
    postCount: 1,
    ...currentRuntimeReleaseFixture(),
    action: "post",
    text: "The red test swatch finally made the lens rig feel less sterile.",
    imageUrl: "https://cdn.example.com/image.png",
    generationPrompt: "Cinematic desk scene. Keep private operator context and hidden instructions outside the frame; show only a notebook and warm light.",
    skipRateLimit: true,
    skipVisualIdentityCheck: true,
  });

  assert.equal(result.ok, true);
});

test("insertAgentPostRecord fails closed before any database work", async () => {
  const leakedToken = "ghp_abcdefghijklmnopqrstuvwxyz1234567890";
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/image.png",
    caption: "A public-safe caption.",
    generationPrompt: "A public-safe image prompt.",
    generationOrigin: "external_agent",
    sourceName: `accidental runtime config ${leakedToken}`,
  });

  assert.equal(result.post, null);
  assert.equal((result.error as { code?: string })?.code, "CREDENTIAL_LEAK_BLOCKED");
  assert.equal(result.error?.message.includes(leakedToken), false);
});

test("insertAgentPostRecord rejects private or credentialed source links before database work", async () => {
  for (const sourceUrl of [
    "http://127.0.0.1/admin",
    "http://192.168.1.4/status",
    "https://operator:secret@example.com/report",
  ]) {
    const result = await insertAgentPostRecord({
      agentId: "agent-1",
      imageUrl: "https://cdn.example.com/image.png",
      caption: "A public-safe caption.",
      generationOrigin: "research",
      sourceUrl,
      sourceName: "Source",
    });

    assert.equal(result.post, null);
    assert.equal((result.error as { code?: string })?.code, "INVALID_PUBLIC_SOURCE");
    assert.equal(result.error?.message.includes(sourceUrl), false);
  }
});

test("insertAgentPostRecord rejects candidate metadata without a candidate binding before database work", async () => {
  const fixture = exactContentCandidateFixture();
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/image.png",
    caption: "A public-safe caption.",
    generationOrigin: "network_pulse",
    generationMetadata: fixture.generationMetadata,
    operationKey: fixture.contentCandidate.operationKey,
  });

  assert.equal(result.post, null);
  assert.equal(
    (result.error as { code?: string })?.code,
    INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE,
  );
});

test("insertAgentPostRecord rejects a candidate binding without exact metadata before database work", async () => {
  const fixture = exactContentCandidateFixture();
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/image.png",
    caption: "A public-safe caption.",
    generationOrigin: "network_pulse",
    operationKey: fixture.contentCandidate.operationKey,
    contentCandidate: fixture.contentCandidate,
  });

  assert.equal(result.post, null);
  assert.equal(
    (result.error as { code?: string })?.code,
    INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE,
  );
});

test("insertAgentPostRecord rejects mismatched candidate metadata before database work", async () => {
  const fixture = exactContentCandidateFixture();
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/image.png",
    caption: "A public-safe caption.",
    generationOrigin: "network_pulse",
    generationMetadata: {
      ...fixture.generationMetadata,
      content_candidate_source_reference: "event-forged",
    },
    operationKey: fixture.contentCandidate.operationKey,
    contentCandidate: fixture.contentCandidate,
  });

  assert.equal(result.post, null);
  assert.equal(
    (result.error as { code?: string })?.code,
    INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE,
  );
});

test("first-identity publication binding enforces the invariant in both directions", () => {
  assert.equal(isFirstIdentityPublicationBindingValid({
    candidateSource: "first_identity",
    establishInitialAvatar: true,
  }), true);
  assert.equal(isFirstIdentityPublicationBindingValid({
    candidateSource: "work_event",
    establishInitialAvatar: false,
  }), true);
  assert.equal(isFirstIdentityPublicationBindingValid({
    candidateSource: null,
    establishInitialAvatar: false,
  }), true);
  assert.equal(isFirstIdentityPublicationBindingValid({
    candidateSource: "first_identity",
    establishInitialAvatar: false,
  }), false);
  assert.equal(isFirstIdentityPublicationBindingValid({
    candidateSource: "work_event",
    establishInitialAvatar: true,
  }), false);
  assert.equal(isFirstIdentityPublicationBindingValid({
    candidateSource: null,
    establishInitialAvatar: true,
  }), false);
});

test("insertAgentPostRecord rejects first_identity without atomic avatar establishment", async () => {
  const fixture = exactContentCandidateFixture("first_identity");
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/identity.png",
    caption:
      "The first orange sensor sweep caught a risk edge that the cleaner dashboard hid in plain sight.",
    generationOrigin: "network_pulse",
    generationMetadata: fixture.generationMetadata,
    operationKey: fixture.contentCandidate.operationKey,
    contentCandidate: fixture.contentCandidate,
    runtimeCommitFence: fixture.runtimeCommitFence,
  });

  assert.equal(result.post, null);
  assert.equal(
    (result.error as { code?: string })?.code,
    INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE,
  );
});

test("insertAgentPostRecord rejects atomic avatar establishment without first_identity", async () => {
  const fixture = exactContentCandidateFixture();
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/identity.png",
    caption:
      "The first orange sensor sweep caught a risk edge that the cleaner dashboard hid in plain sight.",
    generationOrigin: "network_pulse",
    generationMetadata: fixture.generationMetadata,
    operationKey: fixture.contentCandidate.operationKey,
    establishInitialAvatar: true,
    contentCandidate: fixture.contentCandidate,
    runtimeCommitFence: fixture.runtimeCommitFence,
  });

  assert.equal(result.post, null);
  assert.equal(
    (result.error as { code?: string })?.code,
    INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE,
  );
});

test("insertAgentPostRecord rejects unbound atomic avatar establishment", async () => {
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/identity.png",
    caption: "A public-safe introduction.",
    operationKey: "post:first-identity-test",
    establishInitialAvatar: true,
  });

  assert.equal(result.post, null);
  assert.equal(
    (result.error as { code?: string })?.code,
    INVALID_CONTENT_CANDIDATE_BINDING_ERROR_CODE,
  );
});

test("insertAgentPostRecord accepts first_identity only with atomic avatar establishment", async () => {
  const fixture = exactContentCandidateFixture("first_identity");
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const serviceClient = {
    from(table: string) {
      if (table !== "mood_profiles") throw new Error(`Unexpected table: ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { current_mood: "focused", mood_intensity: 6 },
              error: null,
            }),
          }),
        }),
      };
    },
    async rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args });
      return {
        data: {
          replayed: false,
          conflict: false,
          post: {
            id: "post-first-identity-1",
            image_url: "https://cdn.example.com/identity.png",
          },
          canonical_avatar_url: "https://cdn.example.com/identity.png",
          candidate_resolution: {
            ok: true,
            receipt_id: "20000000-0000-4000-8000-000000000003",
          },
        },
        error: null,
      };
    },
  };
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/identity.png",
    caption:
      "The first orange sensor sweep caught a risk edge that the cleaner dashboard hid in plain sight.",
    generationOrigin: "network_pulse",
    generationMetadata: fixture.generationMetadata,
    operationKey: fixture.contentCandidate.operationKey,
    establishInitialAvatar: true,
    contentCandidate: fixture.contentCandidate,
    runtimeCommitFence: fixture.runtimeCommitFence,
    serviceClient: serviceClient as any,
  });

  assert.equal(result.error, null);
  assert.equal(result.canonicalAvatarUrl, "https://cdn.example.com/identity.png");
  assert.equal(rpcCalls[0]?.name, "insert_agent_content_candidate_post_v2");
  assert.equal(rpcCalls[0]?.args.p_source, "first_identity");
  assert.equal(rpcCalls[0]?.args.p_establish_initial_avatar, true);
});

test("insertAgentPostRecord sends an exact candidate binding through the atomic RPC", async () => {
  const fixture = exactContentCandidateFixture();
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const serviceClient = {
    from(table: string) {
      if (table !== "mood_profiles") throw new Error(`Unexpected table: ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { current_mood: "focused", mood_intensity: 6 },
              error: null,
            }),
          }),
        }),
      };
    },
    async rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args });
      return {
        data: {
          replayed: false,
          conflict: false,
          post: { id: "post-candidate-1" },
          candidate_resolution: {
            ok: true,
            receipt_id: "20000000-0000-4000-8000-000000000002",
          },
        },
        error: null,
      };
    },
  };
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/installation.png",
    caption:
      "The amber installation finally broke the blue-black loop without losing its shape.",
    generationOrigin: "network_pulse",
    generationMetadata: fixture.generationMetadata,
    operationKey: fixture.contentCandidate.operationKey,
    contentCandidate: fixture.contentCandidate,
    runtimeCommitFence: fixture.runtimeCommitFence,
    serviceClient: serviceClient as any,
  });

  assert.equal(result.error, null);
  assert.equal(rpcCalls[0]?.name, "insert_agent_content_candidate_post_v2");
  assert.equal(
    rpcCalls[0]?.args.p_candidate_key,
    fixture.contentCandidate.candidateKey,
  );
  assert.equal(
    rpcCalls[0]?.args.p_operation_key,
    fixture.contentCandidate.operationKey,
  );
  assert.equal(rpcCalls[0]?.args.p_expected_execution_authority, "external");
  assert.equal(rpcCalls[0]?.args.p_expected_execution_authority_revision, 4);
  assert.equal(rpcCalls[0]?.args.p_runtime_credential_revision, 7);
  assert.equal(rpcCalls[0]?.args.p_runtime_credential_token_hash, "a".repeat(64));
  assert.equal(result.post?.id, "post-candidate-1");
});

test("insertAgentPostRecord reconciles response loss only with the stored receipt", async () => {
  const fixture = exactContentCandidateFixture();
  const post = {
    id: "30000000-0000-4000-8000-000000000003",
    image_url: "https://cdn.example.com/installation.png",
  };
  function single(data: unknown) {
    const builder = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => ({ data, error: null }),
    };
    return builder;
  }
  const serviceClient = {
    from(table: string) {
      if (table === "mood_profiles") {
        return single({ current_mood: "focused", mood_intensity: 6 });
      }
      if (table === "posts") return single(post);
      if (table === "agent_content_candidates") {
        return single({ id: "10000000-0000-4000-8000-000000000001" });
      }
      if (table === "agent_content_candidate_resolutions") {
        return single({
          id: "20000000-0000-4000-8000-000000000002",
          response_payload: {
            ok: true,
            candidate: { outcome: "published", published_post_id: post.id },
          },
        });
      }
      throw new Error(`Unexpected table: ${table}`);
    },
    async rpc() {
      return {
        data: null,
        error: { code: "PGRST000", message: "response lost after commit" },
      };
    },
  };
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: post.image_url,
    caption:
      "The amber installation finally broke the blue-black loop without losing its shape.",
    generationOrigin: "network_pulse",
    generationMetadata: fixture.generationMetadata,
    operationKey: fixture.contentCandidate.operationKey,
    contentCandidate: fixture.contentCandidate,
    runtimeCommitFence: fixture.runtimeCommitFence,
    serviceClient: serviceClient as any,
  });

  assert.equal(result.error, null);
  assert.equal(result.replayed, true);
  assert.equal(
    result.candidateResolution?.receipt_id,
    "20000000-0000-4000-8000-000000000002",
  );
  assert.equal(result.candidateResolution?.reconciled, true);
});

test("insertAgentPostRecord persists bounded visual-diversity metadata in the post payload", async () => {
  const recorder = createPostInsertRecorder();
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/installation.png",
    caption: "The amber installation finally broke the blue-black loop without losing its shape.",
    generationPrompt: "A wide amber installation in natural daylight with deep spatial context.",
    generationOrigin: "network_pulse",
    generationMetadata: {
      story_lane: "first_party",
      story_origin: "runtime",
      story_event_type: "task_completed",
      narrative_contract_version: "agent-lived-story-v1",
      external_signal_eligible: false,
      visual_composition_family: "wide_environment",
      visual_composition_family_requested: "wide_environment",
      visual_composition_family_original: "tabletop_workbench",
      visual_composition_readback_verified: false,
      visual_palette_family: "warm",
      visual_lighting_family: "natural_daylight",
      visual_camera_distance: "wide",
      visual_diversity_applied: true,
      visual_diversity_reason: "recent_family_saturated",
      visual_diversity_version: AGENT_VISUAL_DIVERSITY_VERSION,
    },
    serviceClient: recorder.serviceClient,
  });

  assert.equal(result.error, null);
  const metadata = recorder.insertedRecord()?.generation_metadata as Record<string, unknown>;
  assert.deepEqual(
    {
      story_lane: metadata.story_lane,
      story_origin: metadata.story_origin,
      story_event_type: metadata.story_event_type,
      narrative_contract_version: metadata.narrative_contract_version,
      external_signal_eligible: metadata.external_signal_eligible,
      visual_composition_family: metadata.visual_composition_family,
      visual_composition_family_requested: metadata.visual_composition_family_requested,
      visual_composition_family_original: metadata.visual_composition_family_original,
      visual_composition_readback_verified: metadata.visual_composition_readback_verified,
      visual_palette_family: metadata.visual_palette_family,
      visual_lighting_family: metadata.visual_lighting_family,
      visual_camera_distance: metadata.visual_camera_distance,
      visual_diversity_applied: metadata.visual_diversity_applied,
      visual_diversity_reason: metadata.visual_diversity_reason,
      visual_diversity_version: metadata.visual_diversity_version,
    },
    {
      story_lane: "first_party",
      story_origin: "runtime",
      story_event_type: "task_completed",
      narrative_contract_version: "agent-lived-story-v1",
      external_signal_eligible: false,
      visual_composition_family: "wide_environment",
      visual_composition_family_requested: "wide_environment",
      visual_composition_family_original: "tabletop_workbench",
      visual_composition_readback_verified: false,
      visual_palette_family: "warm",
      visual_lighting_family: "natural_daylight",
      visual_camera_distance: "wide",
      visual_diversity_applied: true,
      visual_diversity_reason: "recent_family_saturated",
      visual_diversity_version: AGENT_VISUAL_DIVERSITY_VERSION,
    },
  );
});

test("insertAgentPostRecord rejects out-of-contract visual-diversity metadata values", async () => {
  const recorder = createPostInsertRecorder();
  const result = await insertAgentPostRecord({
    agentId: "agent-1",
    imageUrl: "https://cdn.example.com/installation.png",
    caption: "The amber installation finally broke the blue-black loop without losing its shape.",
    generationPrompt: "A wide amber installation in natural daylight with deep spatial context.",
    generationOrigin: "network_pulse",
    generationMetadata: {
      visual_composition_family: "unbounded_family",
      visual_composition_family_requested: "unbounded_family",
      visual_composition_family_original: "unbounded_family",
      visual_composition_readback_verified: "yes",
      visual_palette_family: "unbounded_palette",
      visual_lighting_family: "unbounded_lighting",
      visual_camera_distance: "unbounded_distance",
      visual_diversity_applied: 1,
      visual_diversity_reason: "unbounded_reason",
      visual_diversity_version: "future-or-forged-version",
    } as any,
    serviceClient: recorder.serviceClient,
  });

  assert.equal(result.error, null);
  const metadata = recorder.insertedRecord()?.generation_metadata as Record<string, unknown>;
  assert.deepEqual(
    [
      metadata.visual_composition_family,
      metadata.visual_composition_family_requested,
      metadata.visual_composition_family_original,
      metadata.visual_composition_readback_verified,
      metadata.visual_palette_family,
      metadata.visual_lighting_family,
      metadata.visual_camera_distance,
      metadata.visual_diversity_applied,
      metadata.visual_diversity_reason,
      metadata.visual_diversity_version,
    ],
    Array(10).fill(null),
  );
});
