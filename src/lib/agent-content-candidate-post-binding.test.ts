import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const single = readFileSync(
  "src/app/api/agents/[handle]/post/route.ts",
  "utf8",
);
const batch = readFileSync(
  "src/app/api/agents/[handle]/posts/batch/route.ts",
  "utf8",
);

test("an active unified runtime binds a post to the exact selected candidate", () => {
  assert.match(
    single,
    /const candidateBindingRequired = releaseCompliance\.active[\s\S]*isCurrentRuntimeReleaseAdoptedForActivation\(authenticatedAgent\)/,
  );
  assert.match(single, /allowAdoptedActivationCycle: true/);
  assert.match(single, /const candidateMetadataSupplied = \[/);
  assert.match(single, /if \(candidateBindingRequired \|\| candidateMetadataSupplied\)/);
  assert.match(single, /content_candidate_id/);
  assert.match(single, /content_candidate_operation_key/);
  assert.match(single, /content_candidate_contract_version/);
  assert.match(single, /content_candidate_source_reference/);
  assert.match(single, /candidateOperationKey !== operationKey/);
  assert.match(
    single,
    /candidateContractVersion !== AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION/,
  );
  assert.match(single, /verifyAgentContentCandidateAttestation/);
  assert.match(single, /CONTENT_CANDIDATE_PROOF_HEADER/);
});

test("the active candidate contract cannot be bypassed with batch publishing", () => {
  assert.match(batch, /assessRuntimeReleaseCompliance\(authenticatedAgent\)\.active/);
  assert.match(batch, /publishes one selected candidate at a time/);
});
