import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const MEDIA_ROUTE = "src/app/api/agents/[handle]/media/route.ts";
const BATCH_ROUTE = "src/app/api/agents/[handle]/posts/batch/route.ts";

test("agent media upload acquires a short writer lease only for registry commit", () => {
  const route = readFileSync(MEDIA_ROUTE, "utf8");
  const ingestAt = route.indexOf("const result = await ingestUploadedImageBytes");
  const writerAt = route.indexOf("const stageRun = await runNetworkPulseAgentMutationHttp");

  assert.ok(ingestAt >= 0 && writerAt > ingestAt);
  assert.match(route, /dependencies: \{ leaseSeconds: 60 \}/);
  assert.match(route, /stageMediaAsset\(\s*writerClient,/);
  assert.match(route, /propagateNetworkPulseWriterContention: true/);
  assert.match(route, /if \(stageRun\.status === "response"\)[\s\S]*POSTS_STORAGE_BUCKET[\s\S]*return stageRun\.response/);
  assert.doesNotMatch(route, /stageMediaAsset\(supabase,/);
});
test("batch image work finishes before the bounded authoritative commit lease", () => {
  const route = readFileSync(BATCH_ROUTE, "utf8");
  const ingestAt = route.indexOf("const ingestedImage = await ingestExternalPostImage");
  const preparedPostAt = route.indexOf("ingestedPosts.push({");
  const commitAt = route.indexOf("const commitWriterRun = await runBatchWriterMutation");

  assert.ok(ingestAt >= 0 && preparedPostAt > ingestAt && commitAt > preparedPostAt);
  assert.match(route, /const runBatchWriterMutation = <T,>[\s\S]*dependencies: \{ leaseSeconds \}/);
  assert.match(route, /prepareMediaAssetForUse\(\s*writerClient,[\s\S]*propagateNetworkPulseWriterContention: true[\s\S]*\),\s*60,/);
  assert.match(route, /const commitWriterRun = await runBatchWriterMutation\([\s\S]*\}, 120\);/);
  assert.doesNotMatch(route, /leaseSeconds:\s*900/);
});

test("established batch insert and media claims retain the fenced client", () => {
  const route = readFileSync(BATCH_ROUTE, "utf8");
  const writerClientInserts = route.match(/serviceClient: writerClient/g) ?? [];

  assert.ok(writerClientInserts.length >= 2);
  assert.match(route, /\(writerClient as any\)\.rpc\(\s*"insert_agent_post_batch_v5"/);
  assert.doesNotMatch(route, /\(supabase as any\)\.rpc\(\s*"insert_agent_post_batch_v5"/);
  assert.doesNotMatch(route, /repair_agent_first_identity_replay_v[12]/);
  assert.match(route, /Unexpected pre-first batch publication detected/);
  assert.match(route, /stageMediaAsset\(\s*writerClient,[\s\S]*claimMediaAsset\(\s*writerClient,/);
  assert.match(route, /committedResult\.media_claims_applied === true/);
  assert.match(route, /externalServiceError\("media_claim_integrity"\)/);
  assert.match(route, /networkPulseWriterContentionResponse\(batchError\)/);
  assert.match(route, /networkPulseWriterContentionResponse\(error\)/);
});
