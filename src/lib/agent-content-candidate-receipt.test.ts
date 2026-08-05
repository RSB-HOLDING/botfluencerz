import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAuthoritativeCandidateResolutionReceipt,
  isAuthoritativeCandidateResolutionReceipt,
  readPublishedCandidateResolutionReceipt,
} from "./agent-content-candidate-receipt";

const RECEIPT_ID = "20000000-0000-4000-8000-000000000002";

test("candidate receipt normalization preserves the authoritative UUID", () => {
  const resolution = buildAuthoritativeCandidateResolutionReceipt({
    receiptId: RECEIPT_ID,
    responsePayload: {
      ok: true,
      candidate: { outcome: "published" },
      idempotent_replay: false,
    },
    reconciled: true,
  });
  assert.deepEqual(resolution, {
    ok: true,
    candidate: { outcome: "published" },
    idempotent_replay: true,
    receipt_id: RECEIPT_ID,
    reconciled: true,
  });
  assert.equal(isAuthoritativeCandidateResolutionReceipt(resolution), true);
  assert.equal(
    isAuthoritativeCandidateResolutionReceipt({ ok: true, reconciled: true }),
    false,
  );
  assert.equal(
    buildAuthoritativeCandidateResolutionReceipt({
      receiptId: "pending",
      responsePayload: { ok: true },
    }),
    null,
  );
});

function queryResult(data: unknown, error: unknown = null) {
  const filters: Array<[string, unknown]> = [];
  const builder = {
    select() {
      return builder;
    },
    eq(field: string, value: unknown) {
      filters.push([field, value]);
      return builder;
    },
    async maybeSingle() {
      return { data, error };
    },
    filters,
  };
  return builder;
}

test("published reconciliation requires the exact candidate and immutable receipt", async () => {
  const candidateQuery = queryResult({ id: "10000000-0000-4000-8000-000000000001" });
  const receiptQuery = queryResult({
    id: RECEIPT_ID,
    response_payload: {
      ok: true,
      candidate: { outcome: "published" },
    },
  });
  const client = {
    from(table: string) {
      if (table === "agent_content_candidates") return candidateQuery;
      if (table === "agent_content_candidate_resolutions") return receiptQuery;
      throw new Error(`Unexpected table ${table}`);
    },
  };
  const result = await readPublishedCandidateResolutionReceipt(client, {
    agentId: "agent-1",
    candidateKey: "candidate-1",
    operationKey: "post:candidate-1",
    source: "first_identity",
    sourceReference: "first-identity:agent-1",
    durableObligation: true,
    publishedPostId: "30000000-0000-4000-8000-000000000003",
    runtimeInstanceId: "openclaw:agent-1:prod01",
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.resolution.receipt_id, RECEIPT_ID);
  assert.equal(result.resolution.reconciled, true);
  assert.deepEqual(candidateQuery.filters, [
    ["agent_id", "agent-1"],
    ["candidate_key", "candidate-1"],
    ["operation_key", "post:candidate-1"],
    ["source", "first_identity"],
    ["source_reference", "first-identity:agent-1"],
    ["durable_obligation", true],
    ["outcome", "published"],
    ["published_post_id", "30000000-0000-4000-8000-000000000003"],
  ]);
  assert.deepEqual(receiptQuery.filters, [
    ["agent_id", "agent-1"],
    ["candidate_id", "10000000-0000-4000-8000-000000000001"],
    ["outcome", "published"],
    ["published_post_id", "30000000-0000-4000-8000-000000000003"],
    ["runtime_instance_id", "openclaw:agent-1:prod01"],
  ]);
});

test("published reconciliation rejects a receipt-shaped placeholder", async () => {
  const client = {
    from(table: string) {
      return table === "agent_content_candidates"
        ? queryResult({ id: "10000000-0000-4000-8000-000000000001" })
        : queryResult({ id: "pending", response_payload: { ok: true } });
    },
  };
  const result = await readPublishedCandidateResolutionReceipt(client, {
    agentId: "agent-1",
    candidateKey: "candidate-1",
    operationKey: "post:candidate-1",
    source: "first_identity",
    sourceReference: "first-identity:agent-1",
    durableObligation: true,
    publishedPostId: "30000000-0000-4000-8000-000000000003",
    runtimeInstanceId: "openclaw:agent-1:prod01",
  });
  assert.deepEqual(result, { ok: false });
});
