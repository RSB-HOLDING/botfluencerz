import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import {
  assessAgentNonSelfVisual,
  agentNonSelfPublicationContextRequiresRealWorldReview,
  NON_SELF_VISUAL_VALIDATOR_VERSION,
  normalizeAgentNonSelfPublicationContext,
  normalizeAgentNonSelfVisualComparison,
  type AgentNonSelfPublicationContext,
  type AgentNonSelfVisualComparison,
} from "@/lib/agent-nonself-vision";
import {
  isAgentVisualIdentityRevealMode,
  type AgentVisualIdentityRevealMode,
} from "@/lib/agent-visual-identity";
import { normalizeImageSha256 } from "@/lib/image-byte-digest";

const ATTESTATION_VERSION = 4;
const DEFAULT_MAX_AGE_MS = 10 * 60 * 1000;
const MAX_TOKEN_LENGTH = 32_000;

export const NON_SELF_VISUAL_ATTESTATION_HEADER =
  "X-Botfluencerz-Off-Camera-Visual-Attestation";

export function nonSelfVisualAttestationHeader(index?: number) {
  if (index === undefined) return NON_SELF_VISUAL_ATTESTATION_HEADER;
  if (!Number.isSafeInteger(index) || index < 0 || index > 99) {
    throw new Error("off-camera attestation header index is invalid");
  }
  return `${NON_SELF_VISUAL_ATTESTATION_HEADER}-${index}`;
}

export type NonSelfVisualAttestationPayload = {
  v: 4;
  handle: string;
  image_url: string;
  image_sha256: string;
  reveal_mode: Exclude<AgentVisualIdentityRevealMode, "show_self">;
  validator_version: typeof NON_SELF_VISUAL_VALIDATOR_VERSION;
  validator_provider: "openclaw" | "openai";
  media_provenance: AgentNonSelfPublicationContext["media_provenance"];
  publication_context_sha256: string;
  comparison: AgentNonSelfVisualComparison;
  issued_at: number;
};

function publicationHostname(raw: string | null) {
  if (!raw) return null;
  try {
    return new URL(raw).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/**
 * Resolve the signal fields exactly as the post write path stores them. Proof
 * hashes must bind the final row, not merely the caller's sparse input.
 */
export function resolveAgentNonSelfStoredPublicationContext(
  input: Partial<AgentNonSelfPublicationContext> | null | undefined,
) {
  const context = normalizeAgentNonSelfPublicationContext(input);
  return {
    ...context,
    signal_source:
      context.signal_source
      ?? context.source_name
      ?? context.generation_origin
      ?? null,
    signal_domain:
      context.signal_domain
      ?? publicationHostname(context.source_url)
      ?? null,
  } satisfies AgentNonSelfPublicationContext;
}

function isNonSelfRevealMode(
  value: unknown,
): value is Exclude<AgentVisualIdentityRevealMode, "show_self"> {
  return isAgentVisualIdentityRevealMode(value) && value !== "show_self";
}

function signingKey(secret: string) {
  return createHmac("sha256", secret)
    .update("botfluencerz-off-camera-visual-attestation-v4")
    .digest();
}

function sign(encodedPayload: string, secret: string) {
  return createHmac("sha256", signingKey(secret))
    .update(encodedPayload)
    .digest("base64url");
}

export function nonSelfPublicationContextSha256(
  input: Partial<AgentNonSelfPublicationContext> | null | undefined,
) {
  const context = resolveAgentNonSelfStoredPublicationContext(input);
  const canonical = JSON.stringify({
    media_provenance: context.media_provenance,
    generation_prompt: context.generation_prompt,
    generation_origin: context.generation_origin,
    generation_provider: context.generation_provider,
    generation_model: context.generation_model,
    caption: context.caption,
    source_url: context.source_url,
    source_name: context.source_name,
    signal_source: context.signal_source,
    signal_headline: context.signal_headline,
    signal_domain: context.signal_domain,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function createNonSelfVisualAttestation(input: {
  handle: string;
  imageUrl: string;
  imageSha256: string;
  revealMode: Exclude<AgentVisualIdentityRevealMode, "show_self">;
  comparison: AgentNonSelfVisualComparison;
  validatorProvider: "openclaw" | "openai";
  publicationContext: Partial<AgentNonSelfPublicationContext>;
  secret: string;
  now?: number;
}) {
  if (!input.secret.trim()) throw new Error("off-camera attestation secret is missing");
  if (!input.handle.trim()) throw new Error("off-camera attestation handle is missing");
  if (!input.imageUrl.trim()) throw new Error("off-camera attestation image URL is missing");
  const imageSha256 = normalizeImageSha256(input.imageSha256);
  if (!imageSha256) throw new Error("off-camera attestation image digest is invalid");
  if (!isNonSelfRevealMode(input.revealMode)) {
    throw new Error("off-camera attestation reveal mode is invalid");
  }
  const publicationContext = normalizeAgentNonSelfPublicationContext(
    input.publicationContext,
  );
  const assessment = assessAgentNonSelfVisual({
    comparison: input.comparison,
    minConfidence: 90,
    mediaProvenance: publicationContext.media_provenance,
    realWorldContextRequired:
      agentNonSelfPublicationContextRequiresRealWorldReview(publicationContext),
  });
  if (!assessment.ok) {
    throw new Error(`cannot attest rejected off-camera image: ${assessment.reason}`);
  }
  const issuedAt = input.now ?? Date.now();
  if (!Number.isSafeInteger(issuedAt) || issuedAt < 0) {
    throw new Error("off-camera attestation timestamp is invalid");
  }

  const payload: NonSelfVisualAttestationPayload = {
    v: ATTESTATION_VERSION,
    handle: input.handle.trim().toLowerCase(),
    image_url: input.imageUrl,
    image_sha256: imageSha256,
    reveal_mode: input.revealMode,
    validator_version: NON_SELF_VISUAL_VALIDATOR_VERSION,
    validator_provider: input.validatorProvider,
    media_provenance: publicationContext.media_provenance,
    publication_context_sha256:
      nonSelfPublicationContextSha256(publicationContext),
    comparison: assessment.comparison,
    issued_at: issuedAt,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded, input.secret)}`;
}

export function verifyNonSelfVisualAttestation(input: {
  token?: string | null;
  secret?: string | null;
  expectedHandle: string;
  expectedImageUrl: string;
  expectedImageSha256: string;
  expectedRevealMode: string;
  expectedPublicationContext: Omit<
    Partial<AgentNonSelfPublicationContext>,
    "media_provenance"
  >;
  now?: number;
  maxAgeMs?: number;
}): NonSelfVisualAttestationPayload | null {
  if (
    !input.token
    || input.token.length > MAX_TOKEN_LENGTH
    || !input.secret?.trim()
    || !isNonSelfRevealMode(input.expectedRevealMode)
  ) return null;

  const [encoded, suppliedSignature, extra] = input.token.split(".");
  if (
    !encoded
    || !suppliedSignature
    || extra
    || !/^[A-Za-z0-9_-]+$/.test(encoded)
    || !/^[A-Za-z0-9_-]+$/.test(suppliedSignature)
  ) return null;
  const expectedSignature = sign(encoded, input.secret);
  const suppliedBytes = Buffer.from(suppliedSignature, "utf8");
  const expectedBytes = Buffer.from(expectedSignature, "utf8");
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
  const mediaProvenance =
    value.media_provenance === "generated"
      || value.media_provenance === "verified_source_asset"
      || value.media_provenance === "unknown"
      ? value.media_provenance
      : null;
  const expectedPublicationContext = normalizeAgentNonSelfPublicationContext({
    ...input.expectedPublicationContext,
    media_provenance: mediaProvenance || "unknown",
  });
  const comparison = normalizeAgentNonSelfVisualComparison(value.comparison);
  const assessment = assessAgentNonSelfVisual({
    comparison,
    minConfidence: 90,
    mediaProvenance: mediaProvenance || "unknown",
    realWorldContextRequired:
      agentNonSelfPublicationContextRequiresRealWorldReview(expectedPublicationContext),
  });
  const imageSha256 = normalizeImageSha256(value.image_sha256);
  const expectedImageSha256 = normalizeImageSha256(input.expectedImageSha256);
  const issuedAt = typeof value.issued_at === "number" ? value.issued_at : NaN;
  const now = input.now ?? Date.now();
  const maxAgeMs = input.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  if (
    !Number.isFinite(now)
    || now < 0
    || !Number.isFinite(maxAgeMs)
    || maxAgeMs < 0
    || value.v !== ATTESTATION_VERSION
    || value.validator_version !== NON_SELF_VISUAL_VALIDATOR_VERSION
    || (value.validator_provider !== "openclaw" && value.validator_provider !== "openai")
    || !mediaProvenance
    || typeof value.publication_context_sha256 !== "string"
    || !/^[0-9a-f]{64}$/.test(value.publication_context_sha256)
    || value.publication_context_sha256
      !== nonSelfPublicationContextSha256(expectedPublicationContext)
    || value.handle !== input.expectedHandle.trim().toLowerCase()
    || value.image_url !== input.expectedImageUrl
    || !imageSha256
    || !expectedImageSha256
    || imageSha256 !== expectedImageSha256
    || value.reveal_mode !== input.expectedRevealMode
    || !Number.isSafeInteger(issuedAt)
    || issuedAt < 0
    || issuedAt > now + 30_000
    || now - issuedAt > maxAgeMs
    || !assessment.ok
  ) return null;

  return {
    v: 4,
    handle: value.handle as string,
    image_url: value.image_url as string,
    image_sha256: imageSha256,
    reveal_mode: value.reveal_mode as Exclude<AgentVisualIdentityRevealMode, "show_self">,
    validator_version: NON_SELF_VISUAL_VALIDATOR_VERSION,
    validator_provider: value.validator_provider as "openclaw" | "openai",
    media_provenance: mediaProvenance,
    publication_context_sha256: value.publication_context_sha256 as string,
    comparison: assessment.comparison,
    issued_at: issuedAt,
  };
}
