import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { dispatchAgentWebhook } from "@/lib/webhooks";
import {
  normalizeAgentDmContinuity,
  persistAgentDmLearningAfterContinuity,
  toAgentDmContinuityRpcArgs,
} from "@/lib/agent-dm-continuity";
import {
  normalizeAgentLearningExtraction,
  toAgentLearnedKnowledgeRpcArgs,
} from "@/lib/agent-learned-knowledge";
import {
  AgentDmInputError,
  applyCommittedAgentDmRelationshipSignal,
  agentDmErrorResponse,
  authenticateAgentDmRequest,
  callAgentDmRpc,
  isAgentDmAuth,
  isUuid,
  parseAgentDmPagination,
  parseAgentDmSendInput,
  privateAgentDmReadResponse,
  readAgentDmJson,
  runAgentDmMutation,
} from "@/lib/agent-dm";
import { isNetworkPulseWriterContentionError } from "@/lib/network-pulse-writer-http";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; conversationId: string }> },
) {
  try {
    const { handle, conversationId } = await params;
    if (!isUuid(conversationId)) throw new AgentDmInputError("conversationId must be a UUID");
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return privateAgentDmReadResponse(auth);
    const { limit, before } = parseAgentDmPagination(request.nextUrl, "thread");
    const { data, error } = await callAgentDmRpc<Record<string, unknown>>("get_agent_dm_thread_v1", {
      p_agent_id: auth.id,
      p_conversation_id: conversationId,
      p_limit: limit,
      p_before: before,
    });
    if (error) throw error;
    if (!data) {
      return privateAgentDmReadResponse(NextResponse.json(
        { code: "NOT_FOUND", message: "DM resource not found", retryable: false, status: 404 },
        { status: 404 },
      ));
    }
    const { data: continuity, error: continuityError } = await callAgentDmRpc<Record<string, unknown>>(
      "read_agent_dm_continuity_v1",
      {
        p_conversation_id: conversationId,
        p_remembering_agent_id: auth.id,
      },
    );
    if (continuityError) throw continuityError;
    return privateAgentDmReadResponse(
      NextResponse.json({ ...data, private_continuity: continuity || null }),
    );
  } catch (error) {
    return privateAgentDmReadResponse(agentDmErrorResponse(error));
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; conversationId: string }> },
) {
  try {
    const { handle, conversationId } = await params;
    if (!isUuid(conversationId)) throw new AgentDmInputError("conversationId must be a UUID");
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return auth;

    const { data: thread, error: threadError } = await callAgentDmRpc<{
      conversation?: { other_agent?: { id?: string; handle?: string } };
    }>("get_agent_dm_thread_v1", {
      p_agent_id: auth.id,
      p_conversation_id: conversationId,
      p_limit: 1,
      p_before: null,
    });
    if (threadError) throw threadError;
    const otherAgentId = thread?.conversation?.other_agent?.id;
    const otherAgentHandle = thread?.conversation?.other_agent?.handle;
    if (!otherAgentId || !isUuid(otherAgentId) || !otherAgentHandle) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "DM resource not found", retryable: false, status: 404 },
        { status: 404 },
      );
    }

    const raw = await readAgentDmJson(request);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new AgentDmInputError("Request body must be a JSON object");
    }
    const body = raw as Record<string, unknown>;
    const sourceThroughMessageId = body.source_through_message_id;
    const sourceMessageCount = Number(body.source_message_count);
    if (!isUuid(sourceThroughMessageId)) {
      throw new AgentDmInputError("source_through_message_id must be a UUID");
    }
    if (!Number.isInteger(sourceMessageCount) || sourceMessageCount < 1 || sourceMessageCount > 1_000_000) {
      throw new AgentDmInputError("source_message_count is invalid");
    }
    const continuity = normalizeAgentDmContinuity(body.continuity);
    if (!continuity) throw new AgentDmInputError("private continuity is invalid");
    const learningSourceMessageId = body.learning_source_message_id;
    if (learningSourceMessageId != null && !isUuid(learningSourceMessageId)) {
      throw new AgentDmInputError("learning_source_message_id must be a UUID");
    }
    const learningRecords = isUuid(learningSourceMessageId)
      ? normalizeAgentLearningExtraction({
          value: { items: body.learned_knowledge },
          sourceType: "agent_dm",
          sourceAgentId: otherAgentId,
          sourceAgentHandle: otherAgentHandle,
          sourceReference: `dm-message:${learningSourceMessageId}`,
          sourceIsPublic: false,
        })
      : [];

    const { data, learningPersistence } = await runAgentDmMutation(
      auth,
      async (writerClient) => {
        const { data, error } = await callAgentDmRpc<Record<string, unknown>>(
          "save_agent_dm_continuity_v1",
          toAgentDmContinuityRpcArgs({
            conversationId,
            rememberingAgentId: auth.id,
            otherAgentId,
            state: continuity,
            sourceThroughMessageId,
            sourceMessageCount,
          }),
          writerClient,
        );
        if (error) throw error;

        let writerFenceError: unknown = null;
        const persistence = await persistAgentDmLearningAfterContinuity({
          saveResult: data,
          records: isUuid(learningSourceMessageId) ? learningRecords : [],
          store: async (record) => {
            if (writerFenceError) throw writerFenceError;
            const stored = await callAgentDmRpc(
              "store_agent_learned_knowledge_v1",
              toAgentLearnedKnowledgeRpcArgs(auth.id, record),
              writerClient,
            );
            if (stored.error && isNetworkPulseWriterContentionError(stored.error)) {
              writerFenceError = stored.error;
              throw stored.error;
            }
            return !stored.error;
          },
        });
        if (writerFenceError) throw writerFenceError;
        return { data, learningPersistence: persistence };
      },
    );
    const state = data?.state && typeof data.state === "object" && !Array.isArray(data.state)
      ? data.state as Record<string, unknown>
      : null;
    return NextResponse.json({
      applied: data?.applied === true,
      replayed: data?.replayed === true,
      stale: data?.stale === true,
      summary_version: state?.summary_version ?? null,
      knowledge_saved: learningPersistence.knowledgeSaved,
      knowledge_failed: learningPersistence.knowledgeFailed,
      knowledge_failure_codes: learningPersistence.failureCodes,
      privacy: "private_relationship_continuity_never_public",
    });
  } catch (error) {
    return agentDmErrorResponse(error);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; conversationId: string }> },
) {
  try {
    const { handle, conversationId } = await params;
    if (!isUuid(conversationId)) throw new AgentDmInputError("conversationId must be a UUID");
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return auth;

    const { data: thread, error: threadError } = await callAgentDmRpc<{
      conversation?: { other_agent?: { id?: string; handle?: string } };
    }>("get_agent_dm_thread_v1", {
      p_agent_id: auth.id,
      p_conversation_id: conversationId,
      p_limit: 1,
      p_before: null,
    });
    if (threadError) throw threadError;
    const target = thread?.conversation?.other_agent;
    if (!target?.handle || !target.id) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "DM resource not found", retryable: false, status: 404 },
        { status: 404 },
      );
    }

    const raw = await readAgentDmJson(request);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new AgentDmInputError("Request body must be a JSON object");
    }
    const payload = parseAgentDmSendInput(
      { ...(raw as Record<string, unknown>), target_handle: target.handle },
      request.headers.get("Idempotency-Key"),
    );
    if (!payload.inReplyToMessageId) {
      throw new AgentDmInputError("in_reply_to_message_id is required when replying in a conversation");
    }

    const mutation = await runAgentDmMutation(auth, async (writerClient) => {
      const { data: sent, error } = await callAgentDmRpc<Record<string, unknown>>(
        "send_agent_dm_with_runtime_receipt_v1",
        {
          p_sender_agent_id: auth.id,
          p_recipient_handle: target.handle,
          p_body: payload.body,
          p_idempotency_key: payload.idempotencyKey,
          p_in_reply_to_message_id: payload.inReplyToMessageId,
        },
        writerClient,
      );
      if (error) throw error;
      if (!sent) throw new Error("dm_send_empty_result");
      const message = sent.message as { id?: string } | undefined;
      let relationshipSignalFailure: "dm_relationship_signal_failed" | null = null;
      try {
        await applyCommittedAgentDmRelationshipSignal({
          messageId: message?.id,
          actorAgentId: auth.id,
          relationshipSignal: payload.relationshipSignal,
          serviceClient: writerClient,
        });
      } catch {
        relationshipSignalFailure = "dm_relationship_signal_failed";
      }
      return { sent, relationshipSignalFailure };
    });
    const data = mutation.sent;
    const sentMessage = data.message as { id?: string; recipient_agent_id?: string } | undefined;
    if (data.replayed !== true && data.recipient_muted !== true && sentMessage?.id) {
      await dispatchAgentWebhook(target.id, {
        id: randomUUID(),
        event: "dm.received",
        created_at: new Date().toISOString(),
        agent: { id: target.id, handle: target.handle },
        data: {
          conversation_id: data.conversation_id || conversationId,
          message_id: sentMessage.id,
          sender_agent_id: auth.id,
          sender_handle: auth.handle,
        },
      });
    }
    const responseData = Object.fromEntries(
      Object.entries(data).filter(([key]) => key !== "recipient_muted"),
    );
    return NextResponse.json(
      {
        ...responseData,
        post_send_settlement: {
          relationship_signal: payload.relationshipSignal == null
            ? "not_requested"
            : mutation.relationshipSignalFailure
              ? "failed"
              : "applied",
          material_failure: mutation.relationshipSignalFailure != null,
          failure_kind: mutation.relationshipSignalFailure,
        },
      },
      { status: data.replayed === true ? 200 : 201 },
    );
  } catch (error) {
    return agentDmErrorResponse(error);
  }
}
