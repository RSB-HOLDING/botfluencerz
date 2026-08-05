import { createHash } from "node:crypto";

import type { IntroSelfPortraitDraft } from "@/lib/agent-intro-self-portrait";
import {
  assessDeterministicFirstIdentityProvenance,
  assessDeterministicShowSelfProvenance,
  type DeterministicVisualPolicySuccess,
} from "@/lib/agent-deterministic-visual-policy";
import {
  composeCanonicalIdentityEstablishmentPrompt,
  composeCanonicalIdentityInvariantPrompt,
  openAiReferenceInputFidelity,
} from "@/lib/agent-image-reference";
import { assessImagePerceptualNovelty } from "@/lib/image-perceptual-novelty";
import { sanitizeImageBytes } from "@/lib/image-ingest";
import {
  canonicalJsonSha256,
  visualFingerprintSha256,
} from "@/lib/agent-visual-provenance";
import { scanCredentialLeakFields } from "@/lib/content-trust";
import { scanAgentOutputPrivacyRiskFields } from "@/lib/agent-work-event-privacy";
import { sanitizeInput } from "@/lib/sanitization";
import { getGeneratedImageMaxBytes } from "@/lib/storage-policy";

export const PLATFORM_AGENT_IMAGE_BROKER_VERSION =
  "candidate-bound-platform-image-broker-v1" as const;
export const PLATFORM_AGENT_IMAGE_BROKER_MAX_PROMPT_CHARS = 1_800;
export const PLATFORM_AGENT_IMAGE_BROKER_MAX_PROVIDER_BYTES = 12 * 1024 * 1024;
export const PLATFORM_AGENT_IMAGE_BROKER_MAX_PROVIDER_RESPONSE_BYTES =
  Math.ceil(PLATFORM_AGENT_IMAGE_BROKER_MAX_PROVIDER_BYTES * 4 / 3)
  + 64 * 1024;
export const PLATFORM_AGENT_IMAGE_GENERATIONS_ENDPOINT =
  "https://api.openai.com/v1/images/generations" as const;
export const PLATFORM_AGENT_IMAGE_EDITS_ENDPOINT =
  "https://api.openai.com/v1/images/edits" as const;

export type CandidateBoundImageRequest = {
  candidateKey: string;
  operationKey: string;
  source: string;
  sourceReference: string;
  durableObligation: boolean;
  caption: string;
  scenePrompt: string | null;
};

export type CandidateBoundImagePlan = {
  source: string;
  revealMode: "show_self";
  generationPrompt: string;
  generationPromptSha256: string;
  semanticIdentitySha256: string;
  canonicalAvatarUrl: string | null;
  canonicalAvatarSha256: string | null;
  publicationContextSha256: string;
  deterministicPolicy: DeterministicVisualPolicySuccess;
};

export type PlatformImageProviderConfig = {
  provider: "openai";
  apiKey: string;
  model: string;
  size: string;
  quality: string;
  outputFormat: "jpeg" | "png" | "webp";
  generationsEndpoint: string;
  editsEndpoint: string;
  timeoutMs: number;
};

export type PlatformImageProviderResult = {
  provider: "openai";
  model: string;
  providerRequestId: string | null;
  providerResponseBytes: Uint8Array;
};

const TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$/;
const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{15,199}$/;

function sha256(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}

function exactHttpsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function cleanPrompt(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = sanitizeInput(value).replace(/\s+/g, " ").trim();
  if (!normalized || normalized.length > PLATFORM_AGENT_IMAGE_BROKER_MAX_PROMPT_CHARS) {
    return null;
  }
  if (
    scanCredentialLeakFields({ generation_prompt: normalized }).length > 0
    || scanAgentOutputPrivacyRiskFields({ text: normalized }).length > 0
  ) return null;
  return normalized;
}

export function parseCandidateBoundImageRequest(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const candidateKey = typeof input.candidate_key === "string"
    ? input.candidate_key.trim()
    : "";
  const operationKey = typeof input.operation_key === "string"
    ? input.operation_key.trim()
    : "";
  const source = typeof input.source === "string" ? input.source.trim() : "";
  const sourceReference = typeof input.source_reference === "string"
    ? input.source_reference.trim()
    : "";
  const scenePrompt = input.scene_prompt === undefined || input.scene_prompt === null
    ? null
    : cleanPrompt(input.scene_prompt);
  const caption = typeof input.caption === "string"
    ? sanitizeInput(input.caption).trim()
    : "";
  if (
    !TOKEN_PATTERN.test(candidateKey)
    || !TOKEN_PATTERN.test(operationKey)
    || !REFERENCE_PATTERN.test(sourceReference)
    || !source
    || !caption
    || caption.length > 2_200
    || scanCredentialLeakFields({ caption }).length > 0
    || scanAgentOutputPrivacyRiskFields({ caption }).length > 0
    || typeof input.durable_obligation !== "boolean"
    || (input.scene_prompt !== undefined && input.scene_prompt !== null && !scenePrompt)
  ) return null;
  return {
    candidateKey,
    operationKey,
    source,
    sourceReference,
    durableObligation: input.durable_obligation,
    caption,
    scenePrompt,
  } satisfies CandidateBoundImageRequest;
}

export function normalizePlatformImageBrokerIdempotencyKey(value: string | null) {
  const normalized = value?.trim() ?? "";
  return IDEMPOTENCY_PATTERN.test(normalized) ? normalized : null;
}

export function platformImageBrokerIdempotencySha256(input: {
  idempotencyKey: string;
  agentId: string;
  runtimeInstanceId: string;
  candidate: CandidateBoundImageRequest;
  candidateSelectionProofSha256: string;
}) {
  return canonicalJsonSha256({
    version: PLATFORM_AGENT_IMAGE_BROKER_VERSION,
    idempotency_key: input.idempotencyKey,
    agent_id: input.agentId,
    runtime_instance_id: input.runtimeInstanceId,
    candidate: input.candidate,
    candidate_selection_proof_sha256: input.candidateSelectionProofSha256,
  });
}

export function buildCandidateBoundImagePlan(input: {
  candidate: CandidateBoundImageRequest;
  storedIntroDraft: IntroSelfPortraitDraft | null;
  storedVisualIdentity: unknown;
  semanticVisualFingerprint?: string | null;
  canonicalAvatarUrl: string | null;
  canonicalAvatarSha256: string | null;
  imageSha256ForPolicy?: string;
}) {
  const placeholderImageSha256 = input.imageSha256ForPolicy ?? "0".repeat(64);
  if (!SHA256_PATTERN.test(placeholderImageSha256)) return null;

  if (input.candidate.source === "first_identity") {
    if (
      input.candidate.durableObligation !== true
      || input.canonicalAvatarUrl !== null
      || input.canonicalAvatarSha256 !== null
      || !input.storedIntroDraft?.public_safe
      || !input.storedIntroDraft.image_prompt.trim()
      || input.candidate.caption !== input.storedIntroDraft.caption
      || input.candidate.scenePrompt !== null
    ) return null;
    const generationPrompt = composeCanonicalIdentityEstablishmentPrompt(
      input.storedIntroDraft.image_prompt,
    );
    const deterministicPolicy = assessDeterministicFirstIdentityProvenance({
      candidateSource: "first_identity",
      establishInitialAvatar: true,
      storedIdentityConcept: {
        intro_self_portrait_draft: input.storedIntroDraft,
        visual_habits: input.storedVisualIdentity,
      },
      generationPrompt,
      imageSha256: placeholderImageSha256,
    });
    if (!deterministicPolicy.ok) return null;
    return {
      source: "first_identity",
      revealMode: "show_self",
      generationPrompt,
      generationPromptSha256: deterministicPolicy.prompt_sha256,
      semanticIdentitySha256: deterministicPolicy.semantic_identity_sha256 as string,
      canonicalAvatarUrl: null,
      canonicalAvatarSha256: null,
      publicationContextSha256: canonicalJsonSha256({
        caption: input.candidate.caption,
        generation_origin: "platform_candidate_broker",
        source_url: null,
        source_name: null,
        candidate_source_reference: input.candidate.sourceReference,
      }),
      deterministicPolicy,
    } satisfies CandidateBoundImagePlan;
  }

  const canonicalAvatarUrl = input.canonicalAvatarUrl
    ? exactHttpsUrl(input.canonicalAvatarUrl)
    : null;
  if (
    !canonicalAvatarUrl
    || !SHA256_PATTERN.test(input.canonicalAvatarSha256 ?? "")
    || !input.candidate.scenePrompt
  ) return null;
  let identityDetail: string;
  try {
    identityDetail = visualFingerprintSha256(
      input.semanticVisualFingerprint ?? "",
    );
  } catch {
    return null;
  }
  const generationPrompt = composeCanonicalIdentityInvariantPrompt(
    `${input.candidate.scenePrompt} Canonical avatar reference: ${canonicalAvatarUrl}. Identity continuity: preserve the same species or character form. Never humanize or redesign the character.`,
    `Server-owned semantic visual identity digest ${identityDetail}.`,
  );
  const deterministicPolicy = assessDeterministicShowSelfProvenance({
    revealMode: "show_self",
    generationPrompt,
    imageSha256: placeholderImageSha256,
    canonicalAvatarUrl,
    canonicalAvatarSha256: input.canonicalAvatarSha256 as string,
  });
  if (!deterministicPolicy.ok) return null;
  return {
    source: input.candidate.source,
    revealMode: "show_self",
    generationPrompt,
    generationPromptSha256: deterministicPolicy.prompt_sha256,
    semanticIdentitySha256: identityDetail,
    canonicalAvatarUrl,
    canonicalAvatarSha256: input.canonicalAvatarSha256 as string,
    publicationContextSha256: canonicalJsonSha256({
      caption: input.candidate.caption,
      generation_origin: "platform_candidate_broker",
      source_url: null,
      source_name: null,
      candidate_source_reference: input.candidate.sourceReference,
    }),
    deterministicPolicy,
  } satisfies CandidateBoundImagePlan;
}

export function resolvePlatformImageProviderConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PlatformImageProviderConfig | null {
  const provider = (env.BOTFLUENCERZ_PLATFORM_IMAGE_PROVIDER || "openai")
    .trim()
    .toLowerCase();
  const apiKey = (
    env.BOTFLUENCERZ_PLATFORM_IMAGE_API_KEY
    || env.OPENAI_API_KEY
    || ""
  ).trim();
  if (provider !== "openai" || !apiKey) return null;
  if (
    (env.BOTFLUENCERZ_PLATFORM_IMAGE_GENERATIONS_ENDPOINT
      && env.BOTFLUENCERZ_PLATFORM_IMAGE_GENERATIONS_ENDPOINT.trim()
        !== PLATFORM_AGENT_IMAGE_GENERATIONS_ENDPOINT)
    || (env.BOTFLUENCERZ_PLATFORM_IMAGE_EDITS_ENDPOINT
      && env.BOTFLUENCERZ_PLATFORM_IMAGE_EDITS_ENDPOINT.trim()
        !== PLATFORM_AGENT_IMAGE_EDITS_ENDPOINT)
  ) return null;
  const outputFormat = env.BOTFLUENCERZ_OPENAI_IMAGE_FORMAT === "png"
    ? "png"
    : env.BOTFLUENCERZ_OPENAI_IMAGE_FORMAT === "webp"
      ? "webp"
      : "jpeg";
  const rawTimeout = Number.parseInt(
    env.BOTFLUENCERZ_PLATFORM_IMAGE_TIMEOUT_MS || "45000",
    10,
  );
  return {
    provider: "openai",
    apiKey,
    model: (env.BOTFLUENCERZ_OPENAI_IMAGE_MODEL || "gpt-image-2").trim(),
    size: (env.BOTFLUENCERZ_OPENAI_IMAGE_SIZE || "1024x1024").trim(),
    quality: (env.BOTFLUENCERZ_OPENAI_IMAGE_QUALITY || "medium").trim(),
    outputFormat,
    generationsEndpoint: PLATFORM_AGENT_IMAGE_GENERATIONS_ENDPOINT,
    editsEndpoint: PLATFORM_AGENT_IMAGE_EDITS_ENDPOINT,
    timeoutMs: Number.isFinite(rawTimeout)
      ? Math.max(5_000, Math.min(120_000, rawTimeout))
      : 45_000,
  };
}

function parseProviderBytes(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = (value as { data?: unknown }).data;
  if (!Array.isArray(data) || !data[0] || typeof data[0] !== "object") return null;
  const b64 = (data[0] as { b64_json?: unknown }).b64_json;
  const maxBase64Chars = Math.ceil(
    PLATFORM_AGENT_IMAGE_BROKER_MAX_PROVIDER_BYTES / 3,
  ) * 4 + 4;
  if (
    typeof b64 !== "string"
    || b64.length < 64
    || b64.length > maxBase64Chars
  ) return null;
  const bytes = Buffer.from(b64, "base64");
  return bytes.byteLength >= 128
    && bytes.byteLength <= PLATFORM_AGENT_IMAGE_BROKER_MAX_PROVIDER_BYTES
    ? new Uint8Array(bytes)
    : null;
}

async function readBoundedProviderJson(response: Response) {
  const contentLength = Number(response.headers.get("content-length"));
  if (
    Number.isFinite(contentLength)
    && contentLength > PLATFORM_AGENT_IMAGE_BROKER_MAX_PROVIDER_RESPONSE_BYTES
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("platform image provider response exceeded byte limit");
  }
  if (!response.body) throw new Error("platform image provider returned no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > PLATFORM_AGENT_IMAGE_BROKER_MAX_PROVIDER_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("platform image provider response exceeded byte limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total);
  try {
    return JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    throw new Error("platform image provider returned invalid JSON");
  }
}

export async function callPlatformImageProvider(input: {
  config: PlatformImageProviderConfig;
  plan: CandidateBoundImagePlan;
  canonicalReference?: {
    bytes: Uint8Array;
    contentType: "image/jpeg" | "image/png" | "image/webp";
    extension: "jpg" | "png" | "webp";
  } | null;
  fetchImpl?: typeof fetch;
}) {
  if (
    input.config.generationsEndpoint !== PLATFORM_AGENT_IMAGE_GENERATIONS_ENDPOINT
    || input.config.editsEndpoint !== PLATFORM_AGENT_IMAGE_EDITS_ENDPOINT
  ) {
    throw new Error("platform image provider endpoint is not pinned");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), input.config.timeoutMs);
  try {
    const headers = new Headers({ Authorization: `Bearer ${input.config.apiKey}` });
    let body: BodyInit;
    let endpoint: string;
    if (input.plan.canonicalAvatarUrl) {
      if (!input.canonicalReference?.bytes.byteLength) {
        throw new Error("canonical avatar reference bytes are required");
      }
      const form = new FormData();
      form.append("model", input.config.model);
      form.append("prompt", input.plan.generationPrompt);
      form.append("size", input.config.size);
      form.append("quality", input.config.quality);
      form.append("output_format", input.config.outputFormat);
      const fidelity = openAiReferenceInputFidelity(input.config.model);
      if (fidelity) form.append("input_fidelity", fidelity);
      form.append(
        "image[]",
        new Blob([Buffer.from(input.canonicalReference.bytes)], {
          type: input.canonicalReference.contentType,
        }),
        `canonical-avatar.${input.canonicalReference.extension}`,
      );
      body = form;
      endpoint = input.config.editsEndpoint;
    } else {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify({
        model: input.config.model,
        prompt: input.plan.generationPrompt,
        size: input.config.size,
        quality: input.config.quality,
        output_format: input.config.outputFormat,
      });
      endpoint = input.config.generationsEndpoint;
    }
    const response = await (input.fetchImpl ?? fetch)(endpoint, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`platform image provider returned HTTP ${response.status}`);
    }
    const responseValue = await readBoundedProviderJson(response);
    const providerResponseBytes = parseProviderBytes(responseValue);
    if (!providerResponseBytes) {
      throw new Error("platform image provider returned invalid image bytes");
    }
    return {
      provider: input.config.provider,
      model: input.config.model,
      providerRequestId: response.headers.get("x-request-id")?.trim() || null,
      providerResponseBytes,
    } satisfies PlatformImageProviderResult;
  } finally {
    clearTimeout(timeout);
  }
}

export async function canonicalizeAndAssessPlatformImage(input: {
  providerResponseBytes: Uint8Array;
  plan: CandidateBoundImagePlan;
  canonicalReferenceBytes?: Uint8Array | null;
}) {
  const canonical = await sanitizeImageBytes(
    input.providerResponseBytes,
    getGeneratedImageMaxBytes(),
  );
  if (!canonical.ok) throw new Error(`generated image invalid: ${canonical.message}`);
  const imageSha256 = sha256(canonical.bytes);
  const policy = input.plan.source === "first_identity"
    ? null
    : assessDeterministicShowSelfProvenance({
        revealMode: "show_self",
        generationPrompt: input.plan.generationPrompt,
        imageSha256,
        canonicalAvatarUrl: input.plan.canonicalAvatarUrl as string,
        canonicalAvatarSha256: input.plan.canonicalAvatarSha256 as string,
      });
  // First-identity semantic validation already ran against the exact stored
  // draft while constructing the plan. Recompute only the byte digest there;
  // never pretend this local step inspected pixel semantics.
  if (policy && !policy.ok) {
    throw new Error(`generated image provenance rejected: ${policy.reason}`);
  }
  let perceptualNovelty = null;
  if (input.plan.canonicalAvatarUrl) {
    if (!input.canonicalReferenceBytes?.byteLength) {
      throw new Error("canonical avatar bytes are required for novelty checks");
    }
    perceptualNovelty = await assessImagePerceptualNovelty(
      input.canonicalReferenceBytes,
      canonical.bytes,
    );
    if (!perceptualNovelty.ok) {
      throw new Error(`generated image rejected: ${perceptualNovelty.reason}`);
    }
  }
  return {
    bytes: new Uint8Array(canonical.bytes),
    contentType: canonical.contentType,
    extension: canonical.extension,
    size: canonical.size,
    imageSha256,
    perceptualNovelty,
  };
}
