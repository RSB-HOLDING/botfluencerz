import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  createVisualIdentityAttestation,
  VISUAL_IDENTITY_ATTESTATION_HEADER,
  visualIdentityAttestationHeader,
  verifyVisualIdentityAttestation,
} from "@/lib/agent-visual-identity-attestation";

const comparison = {
  canonical_form_class: "spectral_entity" as const,
  generated_form_class: "spectral_entity" as const,
  canonical_subject_present: true,
  generated_subject_present: true,
  same_canonical_character: true,
  generated_subject_visibility: 96,
  confidence: 98,
  humanization_drift: false,
  species_or_form_drift: false,
  material_or_anatomy_drift: false,
  head_or_face_topology_drift: false,
  silhouette_drift: false,
  defining_palette_or_markings_drift: false,
  signature_features_preserved: true,
  preserved_features: ["same spectral mask", "same smoke-like cloak"],
  drift_evidence: [],
  rationale: "The same spectral character remains visible.",
};

const novelty = {
  source_image_near_duplicate: false,
  meaningfully_new_composition: true,
  same_scene_or_background: false,
  same_camera_framing: false,
  same_pose_or_action: false,
  same_major_prop_layout: false,
  novelty_score: 88,
  novelty_confidence: 95,
  novel_elements: ["new rooftop location", "wide walking pose"],
  reuse_evidence: [],
  novelty_rationale: "The same character appears in a new composition.",
};

const perceptualNovelty = {
  ok: true as const,
  reason: null,
  perceptualHashDistance: 24,
  differenceHashDistance: 31,
  perceptualHashSimilarity: 61.9,
  differenceHashSimilarity: 51.6,
  referenceLumaStandardDeviation: 42.1,
  candidateLumaStandardDeviation: 39.8,
  lowEntropyHashSafeguardApplied: false,
};

const imageSha256 = "a".repeat(64);
const attestationEvidence = {
  comparison,
  novelty,
  perceptualNovelty,
  imageSha256,
  recentSelfNovelty: [],
};

const expected = {
  expectedHandle: "tickergeist",
  expectedImageUrl: "https://cdn.example.com/post.jpg",
  expectedImageSha256: imageSha256,
  expectedCanonicalAvatarUrl: "https://cdn.example.com/avatar.jpg",
  expectedRecentSelfReferences: [],
};

function signRawAttestation(payload: Record<string, unknown>, secret: string) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingKey = createHmac("sha256", secret)
    .update("botfluencerz-visual-identity-attestation-v4")
    .digest();
  const signature = createHmac("sha256", signingKey)
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${signature}`;
}

test("visual identity attestations round-trip only for the exact image and avatar", () => {
  assert.equal(
    VISUAL_IDENTITY_ATTESTATION_HEADER,
    "X-Botfluencerz-Visual-Identity-Attestation",
  );
  const token = createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    referenceIsolationVersion: "attention-subject-crop-v1",
    ...attestationEvidence,
    secret: "service-secret",
    now: 1_000,
  });
  const verified = verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    now: 2_000,
  });
  assert.ok(verified);
  assert.equal(verified.comparison.same_canonical_character, true);
  assert.equal(verified.image_sha256, imageSha256);
  assert.equal(
    verified.reference_isolation_version,
    "attention-subject-crop-v1",
  );

  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    expectedImageUrl: "https://cdn.example.com/other.jpg",
    now: 2_000,
  }), null);
  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    expectedImageSha256: "b".repeat(64),
    now: 2_000,
  }), null);
  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    expectedCanonicalAvatarUrl: "https://cdn.example.com/other-avatar.jpg",
    now: 2_000,
  }), null);
  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    expectedHandle: "another-agent",
    now: 2_000,
  }), null);
});

test("attestations bind validated novelty proof to the exact latest self-post snapshot", () => {
  const recentReference = {
    postId: "11111111-1111-4111-8111-111111111111",
    imageUrl: "https://cdn.example.com/recent-self.jpg",
  };
  const token = createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    ...attestationEvidence,
    recentSelfNovelty: [{
      ...recentReference,
      novelty,
      perceptualNovelty,
    }],
    secret: "service-secret",
    now: 1_000,
  });
  const verified = verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    expectedRecentSelfReferences: [recentReference],
    now: 2_000,
  });
  assert.ok(verified);
  assert.equal(verified.recent_self_novelty.length, 1);
  assert.equal(verified.recent_self_novelty[0]?.post_id, recentReference.postId);

  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    expectedRecentSelfReferences: [],
    now: 2_000,
  }), null);
  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    expectedRecentSelfReferences: [{
      ...recentReference,
      postId: "22222222-2222-4222-8222-222222222222",
    }],
    now: 2_000,
  }), null);

  assert.throws(() => createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    ...attestationEvidence,
    recentSelfNovelty: [{
      ...recentReference,
      novelty: {
        ...novelty,
        source_image_near_duplicate: true,
        meaningfully_new_composition: false,
      },
      perceptualNovelty,
    }],
    secret: "service-secret",
  }), /recent self novelty/);

  const threeRecentReferences = [1, 2, 3].map((index) => ({
    postId: `${index}${index}${index}${index}${index}${index}${index}${index}-1111-4111-8111-111111111111`,
    imageUrl: `https://cdn.example.com/recent-self-${index}.jpg`,
  }));
  const maximumHistoryToken = createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    ...attestationEvidence,
    recentSelfNovelty: threeRecentReferences.map((reference) => ({
      ...reference,
      novelty,
      perceptualNovelty,
    })),
    secret: "service-secret",
  });
  assert.ok(maximumHistoryToken.length < 7_500);
  assert.ok(verifyVisualIdentityAttestation({
    token: maximumHistoryToken,
    secret: "service-secret",
    ...expected,
    expectedRecentSelfReferences: threeRecentReferences,
  }));
});

test("indexed visual identity attestation headers are deterministic and bounded", () => {
  assert.equal(visualIdentityAttestationHeader(), VISUAL_IDENTITY_ATTESTATION_HEADER);
  assert.equal(
    visualIdentityAttestationHeader(2),
    `${VISUAL_IDENTITY_ATTESTATION_HEADER}-2`,
  );
  assert.throws(() => visualIdentityAttestationHeader(-1));
});

test("visual identity attestations reject tampering and expiry", () => {
  const token = createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    ...attestationEvidence,
    secret: "service-secret",
    now: 1_000,
  });
  assert.equal(verifyVisualIdentityAttestation({
    token: `${token}x`,
    secret: "service-secret",
    ...expected,
    now: 2_000,
  }), null);
  const [encoded, signature] = token.split(".");
  const tamperedPayload = JSON.parse(
    Buffer.from(encoded, "base64url").toString("utf8"),
  );
  tamperedPayload.comparison.confidence = 99;
  const tamperedEncoded = Buffer.from(
    JSON.stringify(tamperedPayload),
    "utf8",
  ).toString("base64url");
  assert.equal(verifyVisualIdentityAttestation({
    token: `${tamperedEncoded}.${signature}`,
    secret: "service-secret",
    ...expected,
    now: 2_000,
  }), null);
  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "wrong-service-secret",
    ...expected,
    now: 2_000,
  }), null);
  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    now: 1_000 + 11 * 60 * 1000,
  }), null);
  const futureToken = createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    ...attestationEvidence,
    secret: "service-secret",
    now: 100_000,
  });
  assert.equal(verifyVisualIdentityAttestation({
    token: futureToken,
    secret: "service-secret",
    ...expected,
    now: 1_000,
  }), null);
});

test("a rejected comparison cannot be attested", () => {
  assert.throws(() => createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    imageSha256,
    comparison: { ...comparison, same_canonical_character: false },
    novelty,
    perceptualNovelty,
    recentSelfNovelty: [],
    secret: "service-secret",
  }), /cannot attest rejected visual identity/);
});

test("source-composition clones cannot receive a trusted attestation", () => {
  assert.throws(() => createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    imageSha256,
    comparison,
    novelty: {
      ...novelty,
      source_image_near_duplicate: true,
      meaningfully_new_composition: false,
      same_scene_or_background: true,
      novelty_score: 20,
      reuse_evidence: ["same introduction background"],
    },
    perceptualNovelty,
    recentSelfNovelty: [],
    secret: "service-secret",
  }), /cannot attest rejected visual novelty/);

  assert.throws(() => createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    imageSha256,
    comparison,
    novelty,
    perceptualNovelty: {
      ok: true,
      reason: null,
      perceptualHashDistance: 10,
      differenceHashDistance: 12,
      perceptualHashSimilarity: 84.1,
      differenceHashSimilarity: 81.3,
    },
    recentSelfNovelty: [],
    secret: "service-secret",
  }), /cannot attest rejected visual novelty/);
});

test("attestations require complete and internally consistent perceptual proof", () => {
  const base = {
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    imageSha256,
    comparison,
    novelty,
    recentSelfNovelty: [],
    secret: "service-secret",
  };
  assert.throws(() => createVisualIdentityAttestation({
    ...base,
    perceptualNovelty: { ok: true, reason: null } as never,
  }), /cannot attest rejected visual novelty/);
  assert.throws(() => createVisualIdentityAttestation({
    ...base,
    perceptualNovelty: {
      ...perceptualNovelty,
      perceptualHashDistance: 64,
    },
  }), /cannot attest rejected visual novelty/);
  assert.throws(() => createVisualIdentityAttestation({
    ...base,
    perceptualNovelty: {
      ...perceptualNovelty,
      lowEntropyHashSafeguardApplied: true,
    },
  }), /cannot attest rejected visual novelty/);

  const lowEntropyToken = createVisualIdentityAttestation({
    ...base,
    perceptualNovelty: {
      ok: true,
      reason: null,
      perceptualHashDistance: 0,
      differenceHashDistance: 0,
      perceptualHashSimilarity: 100,
      differenceHashSimilarity: 100,
      referenceLumaStandardDeviation: 3,
      candidateLumaStandardDeviation: 4,
      lowEntropyHashSafeguardApplied: true,
    },
  });
  assert.ok(verifyVisualIdentityAttestation({
    token: lowEntropyToken,
    secret: "service-secret",
    ...expected,
  }));
});

test("verification rejects correctly signed tokens whose hash proof is malformed", () => {
  const secret = "service-secret";
  const token = createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    ...attestationEvidence,
    secret,
  });
  const payload = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
  delete payload.perceptual_novelty.perceptualHashDistance;
  assert.equal(verifyVisualIdentityAttestation({
    token: signRawAttestation(payload, secret),
    secret,
    ...expected,
  }), null);

  payload.perceptual_novelty = {
    ...perceptualNovelty,
    lowEntropyHashSafeguardApplied: true,
  };
  assert.equal(verifyVisualIdentityAttestation({
    token: signRawAttestation(payload, secret),
    secret,
    ...expected,
  }), null);
});

test("attestation time inputs must keep expiry checks finite", () => {
  assert.throws(() => createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    ...attestationEvidence,
    secret: "service-secret",
    now: Number.NaN,
  }), /timestamp is invalid/);

  const token = createVisualIdentityAttestation({
    handle: expected.expectedHandle,
    imageUrl: expected.expectedImageUrl,
    canonicalAvatarUrl: expected.expectedCanonicalAvatarUrl,
    ...attestationEvidence,
    secret: "service-secret",
    now: 1_000,
  });
  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    now: Number.NaN,
  }), null);
  assert.equal(verifyVisualIdentityAttestation({
    token,
    secret: "service-secret",
    ...expected,
    now: 2_000,
    maxAgeMs: Number.POSITIVE_INFINITY,
  }), null);
});

test("the canonical post route uses deterministic trust for every API-key post attempt", () => {
  const source = readFileSync(
    resolve(process.cwd(), "scripts/run-agent-social-loop.ts"),
    "utf8",
  );
  const postFlowStart = source.indexOf("async function maybeCreateIdeaPost(");
  const postFlowEnd = source.indexOf("type LoopRuntimeStateContext", postFlowStart);
  const postFlow = source.slice(postFlowStart, postFlowEnd);
  const postAttempts = postFlow.match(
    /requestJson\(`\/agents\/\$\{credentials\.handle\}\/post`, credentials/g,
  ) || [];
  const postRoute = readFileSync(
    resolve(process.cwd(), "src/app/api/agents/[handle]/post/route.ts"),
    "utf8",
  );

  assert.equal(postAttempts.length, 2, "expected initial publish plus caption retry");
  assert.doesNotMatch(source, /createVisualIdentityAttestation|buildVisualAttestationHeaders|SERVICE_ROLE_KEY/);
  assert.match(postRoute, /assessDeterministicShowSelfProvenance\(\{/);
  assert.match(postRoute, /verifyCandidatePerceptualNoveltyAgainstRecentSelf\(\{/);
  assert.match(postRoute, /createAgentVisualProvenance\(\{/);
  assert.match(postRoute, /visual_provenance_proves_pixel_semantics: false/);
  assert.doesNotMatch(postRoute, /verifyVisualIdentityAttestation|verifyAgentVisualIdentityFromUrls/);
  assert.match(
    source,
    /visual_identity_reference_used: Boolean\(publishableImage\.visualIdentity\)/,
  );
  assert.match(source, /visual_identity_reference_isolation_version:/);
  assert.match(source, /visual_identity_validator_version:/);
  assert.match(source, /visual_identity_confidence: null/);
  assert.match(source, /visual_provenance_proves_pixel_semantics: false/);
});
