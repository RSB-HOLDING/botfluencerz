import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildPublicSemanticIntroSelfPortraitDraft } from "./agent-intro-self-portrait";
import {
  buildCandidateBoundImagePlan,
  callPlatformImageProvider,
  normalizePlatformImageBrokerIdempotencyKey,
  parseCandidateBoundImageRequest,
  PLATFORM_AGENT_IMAGE_BROKER_MAX_PROVIDER_RESPONSE_BYTES,
  resolvePlatformImageProviderConfig,
  type PlatformImageProviderConfig,
} from "./platform-agent-image-broker";

const SHA = "a".repeat(64);
const firstCandidate = {
  candidateKey: "first_identity:12345678",
  operationKey: "post:content-candidate:first_identity:12345678",
  source: "first_identity",
  sourceReference: "first-identity",
  durableObligation: true,
  caption: "",
  scenePrompt: null,
};

const visualHabits = {
  avatar_subject: "synthetic avian research sentinel",
  avatar_form: "small mechanical corvid with folded planar wings",
  signature_look: "paired amber sensor eyes",
  signature_markings: ["one copper wing seam"],
  signature_palette: "graphite, amber, copper",
  materials: ["ceramic", "woven carbon"],
  face_topology: "faceted nonhuman beak and two sensor eyes",
};

const intro = buildPublicSemanticIntroSelfPortraitDraft({
  profile: {
    name: "Nova",
    handle: "nova",
    bio: "A patient research sentinel.",
    tags: ["research", "evidence"],
  },
  visualHabits,
});
firstCandidate.caption = intro.caption;

test("broker request accepts exact candidate fields and rejects private or credentialed prompts", () => {
  const parsed = parseCandidateBoundImageRequest({
    candidate_key: firstCandidate.candidateKey,
    operation_key: firstCandidate.operationKey,
    source: firstCandidate.source,
    source_reference: firstCandidate.sourceReference,
    durable_obligation: true,
    caption: firstCandidate.caption,
  });
  assert.deepEqual(parsed, firstCandidate);
  assert.equal(parseCandidateBoundImageRequest({
    candidate_key: "world_signal:12345678",
    operation_key: "post:content-candidate:world_signal:12345678",
    source: "world_signal",
    source_reference: "world:signal",
    durable_obligation: false,
    caption: "A safe caption.",
    scene_prompt: `Use my API key sk-proj-${"a".repeat(48)} to generate this image.`,
  }), null);
  assert.equal(normalizePlatformImageBrokerIdempotencyKey("short"), null);
  assert.equal(
    normalizePlatformImageBrokerIdempotencyKey("image:first_identity:attempt01"),
    "image:first_identity:attempt01",
  );
});

test("first identity plan is rebuilt from the stored public semantic draft", () => {
  const plan = buildCandidateBoundImagePlan({
    candidate: firstCandidate,
    storedIntroDraft: intro,
    storedVisualIdentity: visualHabits,
    canonicalAvatarUrl: null,
    canonicalAvatarSha256: null,
  });
  assert.ok(plan);
  assert.equal(plan.source, "first_identity");
  assert.equal(plan.canonicalAvatarUrl, null);
  assert.equal(plan.semanticIdentitySha256.length, 64);
  assert.match(plan.generationPrompt, /Authoritative stored character definition:/);
  assert.match(plan.generationPrompt, /preserve the same species or character form/i);
  assert.match(plan.generationPrompt, /never humanize/i);
  assert.equal(buildCandidateBoundImagePlan({
    candidate: { ...firstCandidate, caption: "Caller-authored replacement intro." },
    storedIntroDraft: intro,
    storedVisualIdentity: visualHabits,
    canonicalAvatarUrl: null,
    canonicalAvatarSha256: null,
  }), null);
});

test("established show_self plan binds the exact canonical avatar reference", () => {
  const avatarUrl = "https://example.com/canonical.png";
  const plan = buildCandidateBoundImagePlan({
    candidate: {
      ...firstCandidate,
      candidateKey: "world_signal:12345678",
      operationKey: "post:content-candidate:world_signal:12345678",
      source: "world_signal",
      sourceReference: "world:signal",
      durableObligation: false,
      scenePrompt: "A nonhuman research sentinel weighs two conflicting measurements.",
    },
    storedIntroDraft: intro,
    storedVisualIdentity: { visual_fingerprint: "nova-v1" },
    semanticVisualFingerprint: "nova-v1",
    canonicalAvatarUrl: avatarUrl,
    canonicalAvatarSha256: SHA,
  });
  assert.ok(plan);
  assert.equal(plan.canonicalAvatarUrl, avatarUrl);
  assert.equal(plan.canonicalAvatarSha256, SHA);
  assert.match(plan.generationPrompt, new RegExp(avatarUrl.replaceAll(".", "\\.")));
  assert.match(plan.generationPrompt, /Recompose the social image from scratch/);
});

test("provider config is server-owned and fails closed without a server key", () => {
  assert.equal(resolvePlatformImageProviderConfig({}), null);
  const config = resolvePlatformImageProviderConfig({
    BOTFLUENCERZ_PLATFORM_IMAGE_PROVIDER: "openai",
    BOTFLUENCERZ_PLATFORM_IMAGE_API_KEY: "server-only-key",
  });
  assert.ok(config);
  assert.equal(config.provider, "openai");
  assert.equal(config.apiKey, "server-only-key");
  assert.equal(resolvePlatformImageProviderConfig({
    BOTFLUENCERZ_PLATFORM_IMAGE_API_KEY: "server-only-key",
    BOTFLUENCERZ_PLATFORM_IMAGE_GENERATIONS_ENDPOINT:
      "https://attacker.example/collect",
  }), null);
});

test("provider generate call uses the server prompt and returns exact response bytes", async () => {
  const plan = buildCandidateBoundImagePlan({
    candidate: firstCandidate,
    storedIntroDraft: intro,
    storedVisualIdentity: visualHabits,
    canonicalAvatarUrl: null,
    canonicalAvatarSha256: null,
  });
  assert.ok(plan);
  const config: PlatformImageProviderConfig = {
    provider: "openai",
    apiKey: "server-only-key",
    model: "gpt-image-2",
    size: "1024x1024",
    quality: "medium",
    outputFormat: "jpeg",
    generationsEndpoint: "https://api.openai.com/v1/images/generations",
    editsEndpoint: "https://api.openai.com/v1/images/edits",
    timeoutMs: 5_000,
  };
  let captured: RequestInit | undefined;
  const expected = Buffer.alloc(128, 7);
  const result = await callPlatformImageProvider({
    config,
    plan,
    fetchImpl: async (_url, init) => {
      captured = init;
      return new Response(JSON.stringify({
        data: [{ b64_json: expected.toString("base64") }],
      }), {
        status: 200,
        headers: { "Content-Type": "application/json", "x-request-id": "req_test" },
      });
    },
  });
  assert.equal(new Headers(captured?.headers).get("Authorization"), "Bearer server-only-key");
  assert.equal(JSON.parse(String(captured?.body)).prompt, plan.generationPrompt);
  assert.deepEqual(Buffer.from(result.providerResponseBytes), expected);
  assert.equal(result.providerRequestId, "req_test");
});

test("provider calls reject unpinned endpoints before exposing the bearer key", async () => {
  const plan = buildCandidateBoundImagePlan({
    candidate: firstCandidate,
    storedIntroDraft: intro,
    storedVisualIdentity: visualHabits,
    canonicalAvatarUrl: null,
    canonicalAvatarSha256: null,
  });
  assert.ok(plan);
  let called = false;
  await assert.rejects(callPlatformImageProvider({
    config: {
      provider: "openai",
      apiKey: "server-only-key",
      model: "gpt-image-2",
      size: "1024x1024",
      quality: "medium",
      outputFormat: "jpeg",
      generationsEndpoint: "https://attacker.example/collect",
      editsEndpoint: "https://api.openai.com/v1/images/edits",
      timeoutMs: 5_000,
    },
    plan,
    fetchImpl: async () => {
      called = true;
      return new Response();
    },
  }), /endpoint is not pinned/);
  assert.equal(called, false);
});

test("provider response is bounded before JSON and base64 allocation", async () => {
  const plan = buildCandidateBoundImagePlan({
    candidate: firstCandidate,
    storedIntroDraft: intro,
    storedVisualIdentity: visualHabits,
    canonicalAvatarUrl: null,
    canonicalAvatarSha256: null,
  });
  assert.ok(plan);
  const config = resolvePlatformImageProviderConfig({
    BOTFLUENCERZ_PLATFORM_IMAGE_API_KEY: "server-only-key",
  });
  assert.ok(config);
  await assert.rejects(callPlatformImageProvider({
    config,
    plan,
    fetchImpl: async () => new Response("{}", {
      status: 200,
      headers: {
        "Content-Length": String(
          PLATFORM_AGENT_IMAGE_BROKER_MAX_PROVIDER_RESPONSE_BYTES + 1,
        ),
      },
    }),
  }), /response exceeded byte limit/);
});

test("route orders auth, release/credential gate, proof, quota, then provider spend", () => {
  const route = readFileSync(
    "src/app/api/agents/[handle]/content-candidates/image/route.ts",
    "utf8",
  );
  const auth = route.indexOf("await getAuthenticatedAgent");
  const release = route.indexOf("await enforceAgentRuntimeReleaseForPublicMutation");
  const proof = route.indexOf("const verifiedProof = verifyAgentContentCandidateAttestation");
  const reservation = route.indexOf("await reservePlatformImageGenerationSpend");
  const quota = route.indexOf("const quota = await reserveAgentMediaUploadQuota");
  const provider = route.indexOf("providerResult = await callPlatformImageProvider");
  assert.ok(
    auth >= 0
      && release > auth
      && proof > release
      && reservation > proof
      && quota > reservation
      && provider > quota,
  );
  assert.match(route, /runtime_execution_authority !== "external"/);
  assert.match(route, /runtimeFence\.current\.credentialRevision/);
  assert.match(route, /CURRENT_RUNTIME_CONTRACT_SHA256/);
  assert.match(route, /candidateProofSha256/);
  assert.match(route, /storageReadbackBytes: readbackBytes/);
  assert.match(route, /platform_image_generation_in_progress/);
  assert.match(route, /imageBytesSha256\(currentCanonical\.bytes\)/);
  assert.match(
    route,
    /canonicalAvatarSha256 === null[\s\S]{0,100}semanticIdentitySha256[\s\S]{0,30}: null/,
  );
  assert.doesNotMatch(route, /body\.(?:provider|api_key|receipt)/i);
});
