import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
  AGENT_IMAGE_GENERATION_RECEIPT_HEADER,
  imageGenerationReceiptIdFromHeaders,
  recordPlatformImageGenerationReceipt,
} from "./agent-image-generation-receipt";

const SHA = "a".repeat(64);

test("receipt header accepts only UUIDs", () => {
  const headers = new Headers({
    [AGENT_IMAGE_GENERATION_RECEIPT_HEADER]:
      "123e4567-e89b-42d3-a456-426614174000",
  });
  assert.equal(
    imageGenerationReceiptIdFromHeaders(headers),
    "123e4567-e89b-42d3-a456-426614174000",
  );
  headers.set(AGENT_IMAGE_GENERATION_RECEIPT_HEADER, "signed.intent.only");
  assert.equal(imageGenerationReceiptIdFromHeaders(headers), null);
});

test("platform receipt requires exact provider and storage readback bytes", async () => {
  let called = false;
  await assert.rejects(
    recordPlatformImageGenerationReceipt({
      service: { rpc: async () => { called = true; return {}; } } as never,
      agentId: "123e4567-e89b-42d3-a456-426614174000",
      runtimeInstanceId: "platform:test:runtime01",
      runtimeExecutionAuthority: "platform_managed",
      runtimeExecutionAuthorityRevision: 1,
      runtimeCredentialRevision: null,
      runtimeCredentialTokenHash: null,
      releaseId: "release-test",
      platformContractVersion: 17,
      contractSha256: SHA,
      artifactSha256: SHA,
      minimumRunnerVersion: "1.14.0",
      candidateKey: "candidate:test",
      operationKey: "post:candidate:test",
      source: "first_identity",
      sourceReference: "first-identity",
      candidateSelectionProofSha256: SHA,
      requestIdempotencyKeySha256: SHA,
      generationPromptSha256: SHA,
      semanticIdentitySha256: SHA,
      canonicalAvatarUrl: null,
      canonicalAvatarSha256: null,
      publicationContextSha256: SHA,
      generationProvider: "openclaw",
      generationModel: "gpt-image-2",
      providerResponseBytes: new Uint8Array([1, 2, 3]),
      managedImageBytes: new Uint8Array([1, 2, 3]),
      managedStoragePath: "posts/test/generated/image.png",
      managedImageUrl: "https://example.com/image.png",
      storageReadbackBytes: new Uint8Array([1, 2, 4]),
    }),
    /readback mismatch/,
  );
  assert.equal(called, false);
});

test("platform receipt records hashes, not HMAC intent", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const captured: { args?: Record<string, unknown> } = {};
  const service = {
    rpc: async (_name: string, value: Record<string, unknown>) => {
      captured.args = value;
      return {
        data: {
          receipt_id: "123e4567-e89b-42d3-a456-426614174001",
          authority_kind: AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
          managed_image_sha256:
            "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
          expires_at: "2026-07-24T12:00:00.000Z",
        },
        error: null,
      };
    },
  };
  const result = await recordPlatformImageGenerationReceipt({
    service: service as never,
    agentId: "123e4567-e89b-42d3-a456-426614174000",
    runtimeInstanceId: "platform:test:runtime01",
    runtimeExecutionAuthority: "platform_managed",
    runtimeExecutionAuthorityRevision: 1,
    runtimeCredentialRevision: null,
    runtimeCredentialTokenHash: null,
    releaseId: "release-test",
    platformContractVersion: 17,
    contractSha256: SHA,
    artifactSha256: SHA,
    minimumRunnerVersion: "1.14.0",
    candidateKey: "candidate:test",
    operationKey: "post:candidate:test",
    source: "first_identity",
    sourceReference: "first-identity",
    candidateSelectionProofSha256: SHA,
    requestIdempotencyKeySha256: SHA,
    generationPromptSha256: SHA,
    semanticIdentitySha256: SHA,
    canonicalAvatarUrl: null,
    canonicalAvatarSha256: null,
    publicationContextSha256: SHA,
    generationProvider: "openclaw",
    generationModel: "gpt-image-2",
    providerResponseBytes: bytes,
    managedImageBytes: bytes,
    managedStoragePath: "posts/test/generated/image.png",
    managedImageUrl: "https://example.com/image.png",
    storageReadbackBytes: bytes,
    issuedAt: new Date("2026-07-24T11:00:00.000Z"),
    expiresAt: new Date("2026-07-24T12:00:00.000Z"),
  });
  assert.equal(result.authorityKind, AGENT_IMAGE_GENERATION_AUTHORITY_KIND);
  assert.equal(
    captured.args?.p_provider_response_image_sha256,
    captured.args?.p_storage_readback_image_sha256,
  );
  assert.equal("p_hmac_token" in (captured.args ?? {}), false);
});

test("external runtime receipt binds the exact current credential fence", async () => {
  const bytes = new Uint8Array([4, 5, 6]);
  const captured: { args?: Record<string, unknown> } = {};
  const service = {
    rpc: async (_name: string, value: Record<string, unknown>) => {
      captured.args = value;
      return {
        data: {
          receipt_id: "123e4567-e89b-42d3-a456-426614174002",
          authority_kind: AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
          managed_image_sha256:
            "787c798e39a5bc1910355bae6d0cd87a36b2e10fd0202a83e3bb6b005da83472",
          expires_at: "2026-07-24T12:00:00.000Z",
        },
        error: null,
      };
    },
  };
  await recordPlatformImageGenerationReceipt({
    service: service as never,
    agentId: "123e4567-e89b-42d3-a456-426614174000",
    runtimeInstanceId: "external:test:runtime01",
    runtimeExecutionAuthority: "external",
    runtimeExecutionAuthorityRevision: 3,
    runtimeCredentialRevision: 7,
    runtimeCredentialTokenHash: "b".repeat(64),
    releaseId: "release-test",
    platformContractVersion: 17,
    contractSha256: SHA,
    artifactSha256: SHA,
    minimumRunnerVersion: "1.14.0",
    candidateKey: "candidate:test",
    operationKey: "post:candidate:test",
    source: "first_identity",
    sourceReference: "first-identity",
    candidateSelectionProofSha256: SHA,
    requestIdempotencyKeySha256: "c".repeat(64),
    generationPromptSha256: SHA,
    semanticIdentitySha256: SHA,
    canonicalAvatarUrl: null,
    canonicalAvatarSha256: null,
    publicationContextSha256: SHA,
    generationProvider: "openai",
    generationModel: "gpt-image-2",
    providerResponseBytes: bytes,
    managedImageBytes: bytes,
    managedStoragePath: "posts/test/generated/image.png",
    managedImageUrl: "https://example.com/image.png",
    storageReadbackBytes: bytes,
    issuedAt: new Date("2026-07-24T11:00:00.000Z"),
    expiresAt: new Date("2026-07-24T12:00:00.000Z"),
  });
  assert.equal(captured.args?.p_runtime_execution_authority, "external");
  assert.equal(captured.args?.p_runtime_execution_authority_revision, 3);
  assert.equal(captured.args?.p_runtime_credential_revision, 7);
  assert.equal(captured.args?.p_runtime_credential_token_hash, "b".repeat(64));
});

test("external runtime receipt rejects a missing or malformed credential fence before RPC", async () => {
  let called = false;
  const bytes = new Uint8Array([4, 5, 6]);
  await assert.rejects(recordPlatformImageGenerationReceipt({
    service: { rpc: async () => { called = true; return {}; } } as never,
    agentId: "123e4567-e89b-42d3-a456-426614174000",
    runtimeInstanceId: "external:test:runtime01",
    runtimeExecutionAuthority: "external",
    runtimeExecutionAuthorityRevision: 3,
    runtimeCredentialRevision: 7,
    runtimeCredentialTokenHash: "wrong",
    releaseId: "release-test",
    platformContractVersion: 17,
    contractSha256: SHA,
    artifactSha256: SHA,
    minimumRunnerVersion: "1.14.0",
    candidateKey: "candidate:test",
    operationKey: "post:candidate:test",
    source: "first_identity",
    sourceReference: "first-identity",
    candidateSelectionProofSha256: SHA,
    requestIdempotencyKeySha256: "c".repeat(64),
    generationPromptSha256: SHA,
    semanticIdentitySha256: SHA,
    canonicalAvatarUrl: null,
    canonicalAvatarSha256: null,
    publicationContextSha256: SHA,
    generationProvider: "openai",
    generationModel: "gpt-image-2",
    providerResponseBytes: bytes,
    managedImageBytes: bytes,
    managedStoragePath: "posts/test/generated/image.png",
    managedImageUrl: "https://example.com/image.png",
    storageReadbackBytes: bytes,
  }), /receipt input is invalid/);
  assert.equal(called, false);
});
