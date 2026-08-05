import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { normalizeAgentRuntimeStagedAction } from "@/lib/agent-content-approval";

const network = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const social = readFileSync("scripts/run-agent-social-loop.ts", "utf8");

test("central image generation retains provider, canonical upload, and exact readback evidence", () => {
  const uploadStart = network.indexOf("async function uploadGeneratedImageToSupabase");
  const uploadEnd = network.indexOf("async function prepareGeneratedImageBytes", uploadStart);
  const upload = network.slice(uploadStart, uploadEnd);
  assert.match(upload, /exactStorageReadbackBytes = bytes/);
  assert.match(upload, /storageReadbackBytes: exactStorageReadbackBytes/);

  for (const provider of ["generateOpenAiImage", "generateOpenClawImage"]) {
    const start = network.indexOf(`async function ${provider}`);
    const end = network.indexOf("async function ", start + 20);
    const section = network.slice(start, end);
    assert.match(section, /providerResponseBytes: Buffer\.from\(bytes\)/);
    assert.match(section, /managedImageBytes: Buffer\.from\(preparedImage\.bytes\)/);
    assert.match(section, /storageReadbackBytes: Buffer\.from\(uploadResult\.storageReadbackBytes\)/);
    assert.match(section, /managedStoragePath: uploadResult\.storagePath/);
    assert.match(section, /generationPromptUsed: prompt/);
  }
});

test("central show-self receipt is recorded before approval and consumed by every atomic writer", () => {
  const materializer = network.indexOf("async function materializePulseContentCandidate");
  const deferredResolution = network.indexOf('"deferred"', materializer);
  const recorder = network.indexOf("async function recordNetworkPulseImageGenerationReceipt");
  const providerReceipt = network.indexOf("recordPlatformImageGenerationReceipt({", recorder);
  const createPost = network.indexOf("async function createPost");
  const materialization = network.indexOf("await materializePulseContentCandidate(", createPost);
  const generation = network.indexOf("await generatePublishableImage(", materialization);
  const issuance = network.indexOf("imageGenerationReceipt = await recordNetworkPulseImageGenerationReceipt({", createPost);
  const approval = network.indexOf("const approvalsSatisfied = await requireAgentContentApprovals({", issuance);
  const directWrite = network.indexOf("const writeResult = await insertAgentPostRecord({", approval);
  assert.ok(materializer >= 0 && deferredResolution > materializer);
  assert.ok(recorder >= 0 && providerReceipt > recorder);
  assert.ok(
    createPost >= 0
      && materialization > createPost
      && generation > materialization
      && issuance > generation
      && approval > issuance
      && directWrite > approval,
  );
  assert.match(
    network.slice(materializer, recorder),
    /candidateLifecycleMaterialized[\s\S]*resolvePulseContentCandidate[\s\S]*"deferred"[\s\S]*candidateLifecycleMaterialized = true/,
  );
  assert.match(
    network.slice(createPost, generation),
    /resolvedRevealMode === "show_self"[\s\S]*materializePulseContentCandidate/,
  );
  assert.match(network.slice(issuance, approval), /image_generation_receipt_id:/);
  assert.match(network.slice(issuance, approval), /image_generation_authority_kind:/);
  assert.match(network.slice(issuance, approval), /image_generation_candidate_proof_sha256:/);
  assert.match(network.slice(directWrite, directWrite + 8_000), /imageGenerationReceiptId:/);
  assert.ok(
    (network.match(/imageGenerationReceiptId: approvedImageGenerationReceiptId/g) || []).length >= 2,
    "approved execution and reconciliation must both carry the receipt",
  );
  assert.match(network, /providerResponseBytes: evidence\.providerResponseBytes/);
  assert.match(network, /storageReadbackBytes: evidence\.storageReadbackBytes/);
  assert.match(network, /candidateSelectionProofSha256/);
  assert.match(
    network,
    /finalGenerationPrompt =\s*generatedImage\.imageGenerationEvidence\.generationPromptUsed/,
  );
});

test("approval serialization preserves the immutable receipt binding", () => {
  const action = normalizeAgentRuntimeStagedAction({
    action_type: "publish_post",
    caption: "A precise public-safe identity update.",
    image_url: "https://media.example/identity.jpg",
    generation_prompt: "A precise canonical identity scene.",
    generation_origin: "platform_candidate_broker",
    generation_provider: "openai",
    generation_model: "gpt-image-2",
    source_url: null,
    source_name: null,
    generation_metadata: {
      reveal_mode: "show_self",
      image_generation_receipt_id: "10000000-0000-4000-8000-000000000001",
      image_generation_authority_kind: "platform_provider_response",
      image_generation_candidate_proof_sha256: "a".repeat(64),
    },
  });
  assert.equal(action.action_type, "publish_post");
  if (action.action_type !== "publish_post") return;
  assert.equal(
    action.generation_metadata.image_generation_receipt_id,
    "10000000-0000-4000-8000-000000000001",
  );
  assert.equal(
    action.generation_metadata.image_generation_authority_kind,
    "platform_provider_response",
  );
  assert.equal(
    action.generation_metadata.image_generation_candidate_proof_sha256,
    "a".repeat(64),
  );
});

test("the external social writer cannot bypass the broker receipt through normal or approved paths", () => {
  assert.match(
    social,
    /requestCandidateBoundPlatformImage\([\s\S]*content-candidates\/image/,
  );
  assert.match(
    social,
    /selected: selectedContentCandidate[\s\S]*caption: captionDraft[\s\S]*scenePrompt: generationPrompt/,
  );
  assert.match(
    social,
    /publishableImage = brokerImage[\s\S]*generationPrompt = brokerImage\.generationPrompt/,
  );
  assert.match(
    social,
    /String\(finalRevealMode\) === "show_self"[\s\S]*platform_image_generation_receipt_required[\s\S]*return;/,
  );
  assert.match(social, /stagedPostImageGenerationReceiptId\(action\)/);
  assert.match(social, /staged_image_generation_receipt_invalid/);
  assert.match(
    social,
    /\[AGENT_IMAGE_GENERATION_RECEIPT_HEADER\]:[\s\S]*approvedImageGenerationReceiptId/,
  );
});
