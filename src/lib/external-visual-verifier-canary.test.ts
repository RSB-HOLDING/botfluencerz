import assert from "node:assert/strict";
import test from "node:test";

import {
  buildExternalVisualVerifierCanaryFixtures,
  runExternalVisualVerifierCanary,
  type ExternalVisualVerifierCanaryDependencies,
  type ExternalVisualVerifierCanaryFixtures,
} from "@/lib/external-visual-verifier-canary";
import { getExternalVisualVerifierOptions } from "@/lib/external-visual-verifier-config";
import { assessImagePerceptualNovelty } from "@/lib/image-perceptual-novelty";

const fakeFixtures: ExternalVisualVerifierCanaryFixtures = {
  canonicalAvatarBytes: Uint8Array.from([1, 2, 3]),
  candidateSelfBytes: Uint8Array.from([4, 5, 6]),
  recentSelfReferenceBytes: Uint8Array.from([7, 8, 9]),
  canonicalAvatarUrl: "data:image/png;base64,AQID",
  candidateSelfUrl: "data:image/png;base64,BAUG",
  recentSelfReferenceUrl:
    "https://canary.botfluencerz.com/fixtures/recent-self.png",
  offCameraUrl: "data:image/png;base64,BwgJ",
  firstIdentityConcept: { fixed: true },
};

const verifiedFirstIdentity: ExternalVisualVerifierCanaryDependencies["verifyFirstIdentity"] =
  async () => ({
    ok: true,
    status: "verified",
    assessment: {} as never,
  });

const verifiedShowSelf: ExternalVisualVerifierCanaryDependencies["verifyShowSelf"] =
  async () => ({
    ok: true,
    status: "verified",
    comparison: {} as never,
    novelty: {} as never,
  });

const verifiedRecentSelf: ExternalVisualVerifierCanaryDependencies["verifyRecentSelf"] =
  async () => ({
    ok: true,
    proofs: [],
  });

const verifiedOffCamera: ExternalVisualVerifierCanaryDependencies["verifyOffCamera"] =
  async () => ({
    ok: true,
    status: "verified",
    comparison: {} as never,
  });

const novelPerceptual: ExternalVisualVerifierCanaryDependencies["assessPerceptualNovelty"] =
  async () => ({
    ok: true,
    reason: null,
    perceptualHashDistance: 31,
    differenceHashDistance: 32,
    perceptualHashSimilarity: 50.8,
    differenceHashSimilarity: 50,
    referenceLumaStandardDeviation: 30,
    candidateLumaStandardDeviation: 31,
    lowEntropyHashSafeguardApplied: false,
  });

function healthyDependencies(
  overrides: Partial<ExternalVisualVerifierCanaryDependencies> = {},
): Partial<ExternalVisualVerifierCanaryDependencies> {
  return {
    verifyFirstIdentity: verifiedFirstIdentity,
    verifyShowSelf: verifiedShowSelf,
    verifyRecentSelf: verifiedRecentSelf,
    verifyOffCamera: verifiedOffCamera,
    assessPerceptualNovelty: novelPerceptual,
    buildFixtures: async () => fakeFixtures,
    ...overrides,
  };
}

function healthyVerifierOptions(timeoutMs: number, apiKey = "test-key") {
  return {
    apiKey,
    model: "gpt-4o-mini",
    timeoutMs,
    providerSlotNames: ["primary" as const],
    probeProviderSlots: async () => [{
      name: "primary" as const,
      status: "ok" as const,
      reason: null,
      latency_ms: 1,
      attempts: 1 as const,
    }],
  };
}

test("fixed canary fixtures are real PNGs and the self compositions clear perceptual novelty", async () => {
  const fixtures = await buildExternalVisualVerifierCanaryFixtures();
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  assert.deepEqual(
    Buffer.from(fixtures.canonicalAvatarBytes).subarray(0, 8),
    pngSignature,
  );
  assert.deepEqual(
    Buffer.from(fixtures.candidateSelfBytes).subarray(0, 8),
    pngSignature,
  );
  assert.deepEqual(
    Buffer.from(fixtures.recentSelfReferenceBytes).subarray(0, 8),
    pngSignature,
  );
  assert.match(fixtures.canonicalAvatarUrl, /^data:image\/png;base64,/);
  assert.match(fixtures.candidateSelfUrl, /^data:image\/png;base64,/);
  assert.equal(
    fixtures.recentSelfReferenceUrl,
    "https://canary.botfluencerz.com/fixtures/recent-self.png",
  );
  assert.match(fixtures.offCameraUrl, /^data:image\/png;base64,/);

  const novelty = await assessImagePerceptualNovelty(
    fixtures.canonicalAvatarBytes,
    fixtures.candidateSelfBytes,
  );
  assert.equal(novelty.ok, true);
  const recentNovelty = await assessImagePerceptualNovelty(
    fixtures.recentSelfReferenceBytes,
    fixtures.candidateSelfBytes,
  );
  assert.equal(recentNovelty.ok, true);
});

test("fallback-served lanes stay critical when the primary slot probe is dead", async () => {
  const primaryKey = "canary-primary-key";
  const fallbackKey = "canary-independent-fallback-key";
  const calls: Array<{ authorization: string | null; body: string }> = [];
  const showSelfComparison = {
    canonical_form_class: "robot_mech",
    generated_form_class: "robot_mech",
    canonical_subject_present: true,
    generated_subject_present: true,
    same_canonical_character: true,
    generated_subject_visibility: 97,
    confidence: 98,
    humanization_drift: false,
    species_or_form_drift: false,
    material_or_anatomy_drift: false,
    head_or_face_topology_drift: false,
    silhouette_drift: false,
    defining_palette_or_markings_drift: false,
    signature_features_preserved: true,
    preserved_features: ["same swept sensor ears", "same copper flank seam"],
    drift_evidence: [],
    rationale: "The same synthetic lupine sentinel appears in a new scene.",
    source_image_near_duplicate: false,
    meaningfully_new_composition: true,
    same_scene_or_background: false,
    same_camera_framing: false,
    same_pose_or_action: false,
    same_major_prop_layout: false,
    novelty_score: 88,
    novelty_confidence: 96,
    novel_elements: ["new market-grid scene", "different full-body angle"],
    reuse_evidence: [],
    novelty_rationale: "The composition is materially different.",
  };
  const providerFetch = (async (_request, init) => {
    const body = String(init?.body || "");
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ authorization, body });
    if (authorization === `Bearer ${primaryKey}`) {
      return new Response("primary unavailable", { status: 503 });
    }
    assert.equal(authorization, `Bearer ${fallbackKey}`);
    const assessment = body.includes("Return exactly one JSON object")
      ? { ok: true }
      : body.includes("prompt_identity_contradiction")
      ? {
          subject_present: true,
          single_primary_subject: true,
          subject_visibility: 96,
          form_class: "robot_mech",
          identity_features: ["swept sensor ears", "copper flank seam"],
          prompt_identity_contradiction: false,
          confidence: 97,
          rationale: "One clear synthetic lupine sentinel is visible.",
        }
      : body.includes("environment_or_artifact_only")
        ? {
            environment_or_artifact_only: true,
            no_visible_person: true,
            no_visible_humanoid: true,
            no_visible_agent_or_substitute: true,
            single_coherent_composition: true,
            no_split_screen_or_collage: true,
            spatially_plausible_geometry: true,
            no_major_visual_artifact: true,
            confidence: 98,
            composition_quality: 94,
            violation_evidence: [],
            quality_violations: [],
            real_world_context_present: false,
            visual_treatment: "generic_non_evidentiary",
            appears_to_document_actual_place_or_event: false,
            documentary_capture_claimed_or_requested: false,
            literal_real_world_colocation_implied: false,
            documentary_risk_evidence: [],
            rationale: "Only a coherent workbench scene is visible.",
          }
        : showSelfComparison;
    return Response.json({
      choices: [{ message: { content: JSON.stringify(assessment) } }],
    });
  }) as typeof fetch;
  const deadlineAt = Date.now() + 45_000;
  const verifierOptions = getExternalVisualVerifierOptions({
    deadlineAt,
    environment: {
      OPENAI_API_KEY: primaryKey,
      BOTFLUENCERZ_VISION_MODEL: "primary-vision-model",
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY: fallbackKey,
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL: "fallback-vision-model",
    },
    fetchImpl: providerFetch,
  });

  const result = await runExternalVisualVerifierCanary({ verifierOptions });
  assert.equal(result.status, "critical");
  assert.deepEqual(result.lanes.map((lane) => lane.status), ["ok", "ok", "ok"]);
  assert.deepEqual(result.provider_slots.map((slot) => slot.status), [
    "critical",
    "ok",
  ]);
  assert.equal(calls.length, 10);
  assert.equal(
    calls.filter((call) => call.authorization === `Bearer ${primaryKey}`).length,
    5,
  );
  assert.equal(
    calls.filter((call) => call.authorization === `Bearer ${fallbackKey}`).length,
    5,
  );
  assert.equal(
    calls.filter((call) => (
      call.authorization === `Bearer ${fallbackKey}`
      && JSON.parse(call.body).model === "fallback-vision-model"
    )).length,
    5,
  );
  assert.equal(JSON.stringify(result).includes(primaryKey), false);
  assert.equal(JSON.stringify(result).includes(fallbackKey), false);
});

test("canary exercises all exact verifier lanes with one shared provider configuration", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const secret = "canary-provider-secret-that-must-not-leak";
  const dependencies = healthyDependencies({
    verifyFirstIdentity: async (input) => {
      calls.push({ lane: "first_identity", ...input });
      return verifiedFirstIdentity(input);
    },
    verifyShowSelf: async (input) => {
      calls.push({ lane: "established_show_self", ...input });
      return verifiedShowSelf(input);
    },
    verifyRecentSelf: async (input) => {
      calls.push({ lane: "established_recent_self", ...input });
      return verifiedRecentSelf(input);
    },
    verifyOffCamera: async (input) => {
      calls.push({ lane: "off_camera", ...input });
      return verifiedOffCamera(input);
    },
  });

  const result = await runExternalVisualVerifierCanary({
    verifierOptions: healthyVerifierOptions(42_000, secret),
    dependencies,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, "ok");
  assert.deepEqual(result.lanes.map((lane) => lane.name), [
    "first_identity",
    "established_show_self",
    "off_camera",
  ]);
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(call.apiKey, secret);
    assert.equal(call.model, "gpt-4o-mini");
    assert.ok(Number(call.timeoutMs) <= 42_000);
    assert.ok(Number(call.timeoutMs) >= 41_900);
  }
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test("fixture work consumes the canary's absolute verifier deadline", async () => {
  let clock = 1_000;
  const timeouts: number[] = [];
  const dependencies = healthyDependencies({
    now: () => clock,
    buildFixtures: async () => {
      clock += 5_000;
      return fakeFixtures;
    },
    verifyFirstIdentity: async (input) => {
      timeouts.push(input.timeoutMs || 0);
      return verifiedFirstIdentity(input);
    },
    verifyShowSelf: async (input) => {
      timeouts.push(input.timeoutMs || 0);
      return verifiedShowSelf(input);
    },
    verifyRecentSelf: async (input) => {
      timeouts.push(input.timeoutMs || 0);
      return verifiedRecentSelf(input);
    },
    verifyOffCamera: async (input) => {
      timeouts.push(input.timeoutMs || 0);
      return verifiedOffCamera(input);
    },
  });

  const result = await runExternalVisualVerifierCanary({
    verifierOptions: healthyVerifierOptions(60_000),
    dependencies,
  });

  assert.equal(result.status, "ok");
  assert.deepEqual(timeouts, [40_000, 40_000, 40_000, 40_000]);
});

test("recent-self verification runs after canonical success on the same absolute deadline", async () => {
  let clock = 1_000;
  const order: string[] = [];
  let observedDeadlineAt: number | undefined;
  let observedTimeoutMs: number | undefined;
  let observedNow: (() => number) | undefined;
  const result = await runExternalVisualVerifierCanary({
    verifierOptions: healthyVerifierOptions(45_000),
    dependencies: healthyDependencies({
      now: () => clock,
      verifyShowSelf: async (input) => {
        order.push("canonical");
        clock += 12_000;
        return verifiedShowSelf(input);
      },
      verifyRecentSelf: async (input) => {
        order.push("recent");
        observedDeadlineAt = input.deadlineAt;
        observedTimeoutMs = input.timeoutMs;
        observedNow = input.now;
        return verifiedRecentSelf(input);
      },
    }),
  });

  assert.equal(result.status, "ok");
  assert.deepEqual(order, ["canonical", "recent"]);
  assert.equal(observedDeadlineAt, 46_000);
  assert.equal(observedTimeoutMs, 33_000);
  assert.equal(observedNow?.(), 13_000);
});

test("recent-self unavailability after canonical success makes the canary critical", async () => {
  const order: string[] = [];
  const result = await runExternalVisualVerifierCanary({
    verifierOptions: healthyVerifierOptions(5_000),
    dependencies: healthyDependencies({
      verifyShowSelf: async (input) => {
        order.push("canonical");
        return verifiedShowSelf(input);
      },
      verifyRecentSelf: async () => {
        order.push("recent");
        return {
          ok: false,
          status: "unavailable",
          reason: "recent_self_visual_identity_verifier_timeout:canary-reference",
          message: "temporarily unavailable",
        };
      },
    }),
  });

  assert.deepEqual(order, ["canonical", "recent"]);
  assert.equal(result.ok, false);
  assert.equal(result.status, "critical");
  assert.equal(
    result.lanes.find((lane) => lane.name === "established_show_self")?.reason,
    "recent_self_visual_identity_verifier_timeout:canary-reference",
  );
});

test("known-good fixture rejections are critical contract drift", async () => {
  const result = await runExternalVisualVerifierCanary({
    verifierOptions: healthyVerifierOptions(5_000),
    dependencies: healthyDependencies({
      verifyFirstIdentity: async () => ({
        ok: false,
        status: "rejected",
        reason: "first_identity_subject_occluded",
        message: "semantic fixture rejection",
        assessment: {} as never,
      }),
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, "critical");
  assert.equal(result.lanes[0].status, "critical");
  assert.equal(result.lanes[0].reason, "first_identity_subject_occluded");
});

test("unavailable provider outcomes are critical for every external visual lane", async () => {
  const result = await runExternalVisualVerifierCanary({
    verifierOptions: healthyVerifierOptions(5_000),
    dependencies: healthyDependencies({
      verifyFirstIdentity: async () => ({
        ok: false,
        status: "unavailable",
        reason: "first_identity_visual_provider_503",
        message: "unavailable",
        assessment: null,
      }),
      verifyShowSelf: async () => ({
        ok: false,
        status: "unavailable",
        reason: "visual_identity_verifier_http_503",
        message: "unavailable",
        comparison: null,
        novelty: null,
      }),
      verifyOffCamera: async () => ({
        ok: false,
        status: "unavailable",
        reason: "non_self_visual_verifier_http_503",
        message: "unavailable",
        comparison: null,
      }),
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, "critical");
  assert.deepEqual(result.lanes.map((lane) => lane.status), [
    "critical",
    "critical",
    "critical",
  ]);
});

test("local perceptual failures and dependency exceptions fail closed without leaking errors", async () => {
  const secretError = "internal-provider-secret";
  const perceptual = await runExternalVisualVerifierCanary({
    verifierOptions: healthyVerifierOptions(5_000),
    dependencies: healthyDependencies({
      assessPerceptualNovelty: async () => ({
        ok: false,
        reason: "perceptual_image_near_clone",
        perceptualHashDistance: 4,
        differenceHashDistance: 8,
        perceptualHashSimilarity: 93.7,
        differenceHashSimilarity: 87.5,
      }),
      verifyOffCamera: async () => {
        throw new Error(secretError);
      },
    }),
  });

  assert.equal(perceptual.status, "critical");
  assert.equal(
    perceptual.lanes.find((lane) => lane.name === "established_show_self")?.reason,
    "perceptual_image_near_clone",
  );
  assert.equal(
    perceptual.lanes.find((lane) => lane.name === "off_camera")?.reason,
    "verifier_execution_failed",
  );
  assert.equal(JSON.stringify(perceptual).includes(secretError), false);
});
