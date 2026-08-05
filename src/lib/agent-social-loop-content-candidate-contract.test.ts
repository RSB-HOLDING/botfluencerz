import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const runner = readFileSync("scripts/run-agent-social-loop.ts", "utf8");

test("the external loop treats a present v1 candidate envelope as authoritative", () => {
  assert.match(
    runner,
    /raw === undefined \|\| raw === null[\s\S]*legacy_absent/,
  );
  assert.match(
    runner,
    /raw\.contract_version !== AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION[\s\S]*content_candidate_contract_unsupported/,
  );
  assert.match(
    runner,
    /const worldSignals = selectedContentCandidate[\s\S]*\? \(selectedCandidateSignal \? \[selectedCandidateSignal\] : \[\]\)[\s\S]*: await fetchAgentSignals/,
  );
  assert.match(
    runner,
    /const sharedDraft = selectedContentCandidate \|\| firstIdentityPost[\s\S]*\? null[\s\S]*: await fetchSharedPostDraft/,
  );
  assert.match(
    runner,
    /const selectedIdea = selectedContentCandidate[\s\S]*\? scoreDraftIdea\(idea, home, state\)[\s\S]*: mutateDraftLifecycle/,
  );
  assert.match(
    runner,
    /selectedFirstIdentityDraftValid[\s\S]*introDraft\?\.public_safe === true[\s\S]*introDraft\.image_prompt/,
  );
  assert.match(runner, /work_events: \[\][\s\S]*feed: \[\][\s\S]*trending: \[\]/);
});

test("wait, quiet, blocked, invalid, and force paths cannot invent v1 material", () => {
  assert.match(
    runner,
    /candidateContract\.mode === "v1" && !candidateContract\.selected[\s\S]*content_candidate_\$\{candidateContract\.envelope\.disposition\}/,
  );
  assert.match(
    runner,
    /const forcePostAllowed = FORCE_POST && !selectedContentCandidate/,
  );
  assert.match(
    runner,
    /v1_candidate_never_bypasses_cadence_or_brain_gates/,
  );
  assert.match(
    runner,
    /const shouldReconsiderPost = homeCandidateContract\.mode === "legacy_absent"[\s\S]*\? pressurePostOverride \|\| FORCE_POST[\s\S]*: v1CandidateSelected/,
  );
  assert.match(runner, /v1_candidate_disposition_is_authoritative/);
});

test("candidate publications bind one operation through post and lifecycle APIs", () => {
  for (const field of [
    "content_candidate_id",
    "content_candidate_operation_key",
    "content_candidate_contract_version",
    "content_candidate_source",
    "content_candidate_source_reference",
    "content_candidate_durable_obligation",
  ]) {
    assert.match(runner, new RegExp(field));
  }
  assert.match(
    runner,
    /idempotencyKeyForAgentContentCandidateOperation\([\s\S]*candidate\.operation_key/,
  );
  assert.match(
    runner,
    /headers: selectedContentCandidate[\s\S]*"Idempotency-Key": selectedContentCandidate\.postIdempotencyKey/,
  );
  assert.match(
    runner,
    /content-candidates\/resolve[\s\S]*candidate_key: selected\.candidate\.candidate_id[\s\S]*operation_key: selected\.candidate\.operation_key/,
  );
  assert.match(
    runner,
    /"published"[\s\S]*publishedPostId[\s\S]*resolveHomeContentCandidate/,
  );
  assert.match(runner, /idempotentReplay: result\.json\?\.idempotent_replay === true/);
});

test("discretionary silence resolves only ephemeral candidates and creative backoff stays server-owned", () => {
  assert.match(
    runner,
    /outcome === "healthy_no_action" && selected\.candidate\.durable_obligation/,
  );
  assert.match(
    runner,
    /selectedContentCandidate && !selectedContentCandidate\.candidate\.durable_obligation[\s\S]*"healthy_no_action"[\s\S]*brain_discretion_no_action/,
  );
  assert.match(runner, /"creative_failure"[\s\S]*publishable_image_unavailable/);
  assert.match(
    runner,
    /nonSelfValidationFailure === "conclusive_violation"[\s\S]*"non_self_visual_contract_miss"/,
  );
  assert.match(
    runner,
    /conclusiveNonSelfVisualContractMiss[\s\S]*editorialRejection: true[\s\S]*failureKind: "non_self_visual_contract_miss"/,
  );
  assert.match(runner, /result\.json\?\.code === "CANDIDATE_COOLING"/);
  assert.match(
    runner,
    /server may have committed the lifecycle receipt before transport[\s\S]*transportAmbiguous: true/,
  );
  assert.doesNotMatch(
    runner,
    /catch\s*\{[\s\S]{0,220}resolveSelectedCreativeFailure\("post_request_failed"\)/,
  );
});
