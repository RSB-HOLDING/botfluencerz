const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type PublishedCandidateIdentity = {
  agentId: string;
  candidateKey: string;
  operationKey: string;
  source: string;
  sourceReference: string;
  durableObligation: boolean;
  publishedPostId: string;
  runtimeInstanceId: string;
};

type ReceiptReadResult =
  | { ok: true; resolution: Record<string, unknown> }
  | { ok: false };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isAuthoritativeCandidateResolutionReceipt(
  value: unknown,
): value is Record<string, unknown> & { ok: true; receipt_id: string } {
  return isRecord(value)
    && value.ok === true
    && typeof value.receipt_id === "string"
    && UUID_PATTERN.test(value.receipt_id);
}

export function buildAuthoritativeCandidateResolutionReceipt(input: {
  receiptId: unknown;
  responsePayload: unknown;
  reconciled?: boolean;
}): Record<string, unknown> | null {
  if (typeof input.receiptId !== "string" || !UUID_PATTERN.test(input.receiptId)) {
    return null;
  }
  const payload = isRecord(input.responsePayload) ? input.responsePayload : {};
  return {
    ...payload,
    ok: true,
    receipt_id: input.receiptId,
    ...(input.reconciled === true
      ? { idempotent_replay: true, reconciled: true }
      : {}),
  };
}

export async function readPublishedCandidateResolutionReceipt(
  serviceClient: any,
  identity: PublishedCandidateIdentity,
): Promise<ReceiptReadResult> {
  const { data: candidate, error: candidateError } = await serviceClient
    .from("agent_content_candidates")
    .select("id")
    .eq("agent_id", identity.agentId)
    .eq("candidate_key", identity.candidateKey)
    .eq("operation_key", identity.operationKey)
    .eq("source", identity.source)
    .eq("source_reference", identity.sourceReference)
    .eq("durable_obligation", identity.durableObligation)
    .eq("outcome", "published")
    .eq("published_post_id", identity.publishedPostId)
    .maybeSingle();
  if (candidateError || typeof candidate?.id !== "string") return { ok: false };

  const { data: receipt, error: receiptError } = await serviceClient
    .from("agent_content_candidate_resolutions")
    .select("id, response_payload")
    .eq("agent_id", identity.agentId)
    .eq("candidate_id", candidate.id)
    .eq("outcome", "published")
    .eq("published_post_id", identity.publishedPostId)
    .eq("runtime_instance_id", identity.runtimeInstanceId)
    .maybeSingle();
  if (receiptError) return { ok: false };

  const resolution = buildAuthoritativeCandidateResolutionReceipt({
    receiptId: receipt?.id,
    responsePayload: receipt?.response_payload,
    reconciled: true,
  });
  return resolution ? { ok: true, resolution } : { ok: false };
}
