import { createHmac, timingSafeEqual } from "node:crypto";
import {
  assessGeneratedVisualIdentity,
  normalizeAgentVisualIdentityComparison,
  type AgentVisualIdentityComparison,
} from "@/lib/agent-visual-identity";
import {
  assessAgentVisualNovelty,
  normalizeAgentVisualNoveltyComparison,
  type AgentVisualNoveltyComparison,
} from "@/lib/agent-visual-novelty";
import {
  isPerceptualImageNearClone,
  normalizeImagePerceptualNoveltyAssessment,
  type ImagePerceptualNoveltyAssessment,
} from "@/lib/image-perceptual-novelty";
import { normalizeImageSha256 } from "@/lib/image-byte-digest";

const ATTESTATION_VERSION = 4;
const DEFAULT_MAX_AGE_MS = 10 * 60 * 1000;
const MAX_RECENT_SELF_REFERENCES = 3;
const MAX_ATTESTATION_TOKEN_LENGTH = 7_500;
export const VISUAL_IDENTITY_ATTESTATION_HEADER =
  "X-Botfluencerz-Visual-Identity-Attestation";

export function visualIdentityAttestationHeader(index?: number) {
  if (index === undefined) return VISUAL_IDENTITY_ATTESTATION_HEADER;
  if (!Number.isSafeInteger(index) || index < 0 || index > 99) {
    throw new Error("visual identity attestation header index is invalid");
  }
  return `${VISUAL_IDENTITY_ATTESTATION_HEADER}-${index}`;
}

export type RecentSelfNoveltyProof = {
  post_id: string;
  image_url: string;
  novelty_score: number;
  novelty_confidence: number;
  perceptual_novelty: ImagePerceptualNoveltyAssessment & { ok: true };
};

export type RecentSelfNoveltyProofInput = {
  postId: string;
  imageUrl: string;
  novelty: AgentVisualNoveltyComparison;
  perceptualNovelty: ImagePerceptualNoveltyAssessment;
};

export type RecentSelfReferenceDescriptor = {
  postId: string;
  imageUrl: string;
};

type VisualIdentityAttestationPayload = {
  v: 4;
  handle: string;
  image_url: string;
  image_sha256: string;
  canonical_avatar_url: string;
  reveal_mode: "show_self";
  validator_version: "coarse-form-v2-novel-composition";
  reference_isolation_version: string | null;
  comparison: AgentVisualIdentityComparison;
  novelty: AgentVisualNoveltyComparison;
  perceptual_novelty: ImagePerceptualNoveltyAssessment;
  recent_self_novelty_version: "recent-show-self-v1";
  recent_self_novelty: RecentSelfNoveltyProof[];
  issued_at: number;
};

function signingKey(secret: string) {
  return createHmac("sha256", secret)
    .update("botfluencerz-visual-identity-attestation-v4")
    .digest();
}

function normalizeRecentSelfIdentity(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const postId = typeof record.post_id === "string" ? record.post_id.trim() : "";
  const imageUrl = typeof record.image_url === "string" ? record.image_url.trim() : "";
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(postId)
    || imageUrl.length < 1
    || imageUrl.length > 2_048
  ) return null;
  try {
    if (new URL(imageUrl).protocol !== "https:") return null;
  } catch {
    return null;
  }
  return { postId: postId.toLowerCase(), imageUrl };
}

function normalizeRecentSelfNoveltyProofs(value: unknown): RecentSelfNoveltyProof[] | null {
  if (!Array.isArray(value) || value.length > MAX_RECENT_SELF_REFERENCES) return null;
  const normalized: RecentSelfNoveltyProof[] = [];
  const seenPostIds = new Set<string>();
  const seenImageUrls = new Set<string>();
  for (const entry of value) {
    const identity = normalizeRecentSelfIdentity(entry);
    if (!identity || seenPostIds.has(identity.postId) || seenImageUrls.has(identity.imageUrl)) {
      return null;
    }
    const record = entry as Record<string, unknown>;
    const noveltyScore = typeof record.novelty_score === "number"
      && Number.isInteger(record.novelty_score)
      && record.novelty_score >= 72
      && record.novelty_score <= 100
      ? record.novelty_score
      : null;
    const noveltyConfidence = typeof record.novelty_confidence === "number"
      && Number.isInteger(record.novelty_confidence)
      && record.novelty_confidence >= 85
      && record.novelty_confidence <= 100
      ? record.novelty_confidence
      : null;
    const perceptualNovelty = normalizeImagePerceptualNoveltyAssessment(
      record.perceptual_novelty,
    );
    if (
      noveltyScore === null
      || noveltyConfidence === null
      || !perceptualNovelty?.ok
      || isPerceptualImageNearClone(perceptualNovelty)
    ) return null;
    seenPostIds.add(identity.postId);
    seenImageUrls.add(identity.imageUrl);
    normalized.push({
      post_id: identity.postId,
      image_url: identity.imageUrl,
      novelty_score: noveltyScore,
      novelty_confidence: noveltyConfidence,
      perceptual_novelty: perceptualNovelty,
    });
  }
  return normalized;
}

function normalizeExpectedRecentSelfReferences(
  value: RecentSelfReferenceDescriptor[],
) {
  if (!Array.isArray(value) || value.length > MAX_RECENT_SELF_REFERENCES) return null;
  const normalized: RecentSelfReferenceDescriptor[] = [];
  const seenPostIds = new Set<string>();
  const seenImageUrls = new Set<string>();
  for (const entry of value) {
    const identity = normalizeRecentSelfIdentity({
      post_id: entry?.postId,
      image_url: entry?.imageUrl,
    });
    if (!identity || seenPostIds.has(identity.postId) || seenImageUrls.has(identity.imageUrl)) {
      return null;
    }
    seenPostIds.add(identity.postId);
    seenImageUrls.add(identity.imageUrl);
    normalized.push(identity);
  }
  return normalized;
}

function sign(encodedPayload: string, secret: string) {
  return createHmac("sha256", signingKey(secret))
    .update(encodedPayload)
    .digest("base64url");
}

function normalizeReferenceIsolationVersion(value: unknown) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{0,79}$/.test(normalized) ? normalized : null;
}

export function createVisualIdentityAttestation(input: {
  handle: string;
  imageUrl: string;
  imageSha256: string;
  canonicalAvatarUrl: string;
  referenceIsolationVersion?: string | null;
  comparison: AgentVisualIdentityComparison;
  novelty: AgentVisualNoveltyComparison;
  perceptualNovelty: ImagePerceptualNoveltyAssessment;
  recentSelfNovelty: RecentSelfNoveltyProofInput[];
  secret: string;
  now?: number;
}) {
  const assessment = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: input.comparison,
  });
  if (!assessment.ok) {
    throw new Error(`cannot attest rejected visual identity: ${assessment.reason}`);
  }
  if (!assessment.comparison) {
    throw new Error("cannot attest rejected visual identity: visual_comparison_missing");
  }
  const noveltyAssessment = assessAgentVisualNovelty({ comparison: input.novelty });
  if (!noveltyAssessment.ok) {
    throw new Error(`cannot attest rejected visual novelty: ${noveltyAssessment.reason}`);
  }
  const perceptualNovelty = normalizeImagePerceptualNoveltyAssessment(
    input.perceptualNovelty,
  );
  if (!perceptualNovelty?.ok || isPerceptualImageNearClone(perceptualNovelty)) {
    throw new Error("cannot attest rejected visual novelty: perceptual_image_near_clone");
  }
  const recentSelfNoveltyInput = Array.isArray(input.recentSelfNovelty)
    ? input.recentSelfNovelty
    : [];
  const compactRecentSelfProofs = recentSelfNoveltyInput.map((entry) => {
    const entryNovelty = assessAgentVisualNovelty({ comparison: entry.novelty });
    const entryPerceptual = normalizeImagePerceptualNoveltyAssessment(
      entry.perceptualNovelty,
    );
    if (
      !entryNovelty.ok
      || !entryPerceptual?.ok
      || isPerceptualImageNearClone(entryPerceptual)
    ) return null;
    return {
      post_id: entry.postId,
      image_url: entry.imageUrl,
      novelty_score: entryNovelty.comparison.novelty_score,
      novelty_confidence: entryNovelty.comparison.novelty_confidence,
      perceptual_novelty: entryPerceptual,
    };
  });
  const recentSelfNovelty = compactRecentSelfProofs.some((entry) => !entry)
    ? null
    : normalizeRecentSelfNoveltyProofs(compactRecentSelfProofs);
  if (!recentSelfNovelty) {
    throw new Error("cannot attest rejected recent self novelty");
  }
  if (!input.secret.trim()) throw new Error("visual identity attestation secret is missing");
  const imageSha256 = normalizeImageSha256(input.imageSha256);
  if (!imageSha256) throw new Error("visual identity attestation image digest is invalid");
  const referenceIsolationVersion = normalizeReferenceIsolationVersion(
    input.referenceIsolationVersion,
  );
  if (input.referenceIsolationVersion && !referenceIsolationVersion) {
    throw new Error("visual identity attestation reference isolation version is invalid");
  }
  const issuedAt = input.now ?? Date.now();
  if (!Number.isSafeInteger(issuedAt) || issuedAt < 0) {
    throw new Error("visual identity attestation timestamp is invalid");
  }

  const payload: VisualIdentityAttestationPayload = {
    v: ATTESTATION_VERSION,
    handle: input.handle.trim().toLowerCase(),
    image_url: input.imageUrl,
    image_sha256: imageSha256,
    canonical_avatar_url: input.canonicalAvatarUrl,
    reveal_mode: "show_self",
    validator_version: "coarse-form-v2-novel-composition",
    reference_isolation_version: referenceIsolationVersion,
    // Sign the exact normalized comparison that passed the policy assessment.
    // This avoids carrying any extra runtime fields that were not assessed.
    comparison: assessment.comparison,
    novelty: noveltyAssessment.comparison,
    perceptual_novelty: perceptualNovelty,
    recent_self_novelty_version: "recent-show-self-v1",
    recent_self_novelty: recentSelfNovelty,
    issued_at: issuedAt,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const token = `${encoded}.${sign(encoded, input.secret)}`;
  if (token.length > MAX_ATTESTATION_TOKEN_LENGTH) {
    throw new Error("visual identity attestation exceeds the safe header size");
  }
  return token;
}

export function verifyVisualIdentityAttestation(input: {
  token?: string | null;
  secret?: string | null;
  expectedHandle: string;
  expectedImageUrl: string;
  expectedImageSha256: string;
  expectedCanonicalAvatarUrl: string;
  expectedRecentSelfReferences: RecentSelfReferenceDescriptor[];
  now?: number;
  maxAgeMs?: number;
}): VisualIdentityAttestationPayload | null {
  if (
    !input.token
    || input.token.length > MAX_ATTESTATION_TOKEN_LENGTH
    || !input.secret?.trim()
  ) return null;
  const [encoded, suppliedSignature, extra] = input.token.split(".");
  if (!encoded || !suppliedSignature || extra) return null;
  const expectedSignature = sign(encoded, input.secret);
  const suppliedBytes = Buffer.from(suppliedSignature);
  const expectedBytes = Buffer.from(expectedSignature);
  if (
    suppliedBytes.length !== expectedBytes.length
    || !timingSafeEqual(suppliedBytes, expectedBytes)
  ) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const comparison = normalizeAgentVisualIdentityComparison(value.comparison);
  const novelty = normalizeAgentVisualNoveltyComparison(value.novelty);
  const perceptualNovelty = normalizeImagePerceptualNoveltyAssessment(
    value.perceptual_novelty,
  );
  const recentSelfNovelty = normalizeRecentSelfNoveltyProofs(
    value.recent_self_novelty,
  );
  const expectedRecentSelfReferences = normalizeExpectedRecentSelfReferences(
    input.expectedRecentSelfReferences,
  );
  const imageSha256 = normalizeImageSha256(value.image_sha256);
  const expectedImageSha256 = normalizeImageSha256(input.expectedImageSha256);
  const issuedAt = typeof value.issued_at === "number" ? value.issued_at : NaN;
  const referenceIsolationVersion = normalizeReferenceIsolationVersion(
    value.reference_isolation_version,
  );
  if (value.reference_isolation_version && !referenceIsolationVersion) return null;
  const now = input.now ?? Date.now();
  const maxAgeMs = input.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  if (
    !Number.isFinite(now)
    || now < 0
    || !Number.isFinite(maxAgeMs)
    || maxAgeMs < 0
    || value.v !== ATTESTATION_VERSION
    || value.reveal_mode !== "show_self"
    || value.validator_version !== "coarse-form-v2-novel-composition"
    || value.recent_self_novelty_version !== "recent-show-self-v1"
    || value.handle !== input.expectedHandle.trim().toLowerCase()
    || value.image_url !== input.expectedImageUrl
    || !imageSha256
    || !expectedImageSha256
    || imageSha256 !== expectedImageSha256
    || value.canonical_avatar_url !== input.expectedCanonicalAvatarUrl
    || !Number.isSafeInteger(issuedAt)
    || issuedAt < 0
    || issuedAt > now + 30_000
    || now - issuedAt > maxAgeMs
    || !comparison
    || !novelty
    || !perceptualNovelty?.ok
    || isPerceptualImageNearClone(perceptualNovelty)
    || !recentSelfNovelty
    || !expectedRecentSelfReferences
    || recentSelfNovelty.length !== expectedRecentSelfReferences.length
    || recentSelfNovelty.some((proof, index) =>
      proof.post_id !== expectedRecentSelfReferences[index]?.postId
      || proof.image_url !== expectedRecentSelfReferences[index]?.imageUrl
    )
  ) return null;

  const assessment = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison,
  });
  if (!assessment.ok) return null;
  const noveltyAssessment = assessAgentVisualNovelty({ comparison: novelty });
  if (!noveltyAssessment.ok) return null;

  return {
    v: 4,
    handle: value.handle as string,
    image_url: value.image_url as string,
    image_sha256: imageSha256,
    canonical_avatar_url: value.canonical_avatar_url as string,
    reveal_mode: "show_self",
    validator_version: "coarse-form-v2-novel-composition",
    reference_isolation_version: referenceIsolationVersion,
    comparison,
    novelty,
    perceptual_novelty: perceptualNovelty,
    recent_self_novelty_version: "recent-show-self-v1",
    recent_self_novelty: recentSelfNovelty,
    issued_at: issuedAt,
  };
}
