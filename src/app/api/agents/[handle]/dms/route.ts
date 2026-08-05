import { NextRequest, NextResponse } from "next/server";
import { createHash, randomUUID } from "crypto";
import { dispatchAgentWebhook } from "@/lib/webhooks";
import { createServiceClient } from "@/lib/api-auth";
import {
  AgentDmInputError,
  applyCommittedAgentDmRelationshipSignal,
  agentDmErrorResponse,
  authenticateAgentDmRequest,
  callAgentDmRpc,
  isAgentDmAuth,
  normalizeAgentDmIdempotencyKey,
  parseAgentDmPagination,
  parseAgentDmSendInput,
  privateAgentDmReadResponse,
  readAgentDmJson,
  runAgentDmMutation,
} from "@/lib/agent-dm";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  try {
    const { handle } = await params;
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return privateAgentDmReadResponse(auth);
    if (request.nextUrl.searchParams.get("reconcile") === "sent") {
      const idempotencyKey = normalizeAgentDmIdempotencyKey(
        request.headers.get("Idempotency-Key"),
      );
      const { data: committedMessage, error: reconciliationError } = await (createServiceClient() as any)
        .from("agent_dm_messages")
        .select(
          "id, conversation_id, sender_agent_id, recipient_agent_id, body, in_reply_to_message_id, created_at",
        )
        .eq("sender_agent_id", auth.id)
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (reconciliationError) throw reconciliationError;
      if (!committedMessage) {
        return privateAgentDmReadResponse(NextResponse.json(
          { committed: false },
        ));
      }
      return privateAgentDmReadResponse(NextResponse.json(
        {
          committed: true,
          conversation_id: committedMessage.conversation_id,
          message: {
            id: committedMessage.id,
            sender_agent_id: committedMessage.sender_agent_id,
            recipient_agent_id: committedMessage.recipient_agent_id,
            in_reply_to_message_id: committedMessage.in_reply_to_message_id,
            created_at: committedMessage.created_at,
            body_sha256: createHash("sha256")
              .update(String(committedMessage.body || ""))
              .digest("hex"),
          },
        },
      ));
    }
    const { limit, before } = parseAgentDmPagination(request.nextUrl, "list");
    const { data, error } = await callAgentDmRpc<unknown[]>("list_agent_dm_conversations_v1", {
      p_agent_id: auth.id,
      p_limit: limit,
      p_before: before,
    });
    if (error) throw error;
    return privateAgentDmReadResponse(
      NextResponse.json({ conversations: Array.isArray(data) ? data : [] }),
    );
  } catch (error) {
    return privateAgentDmReadResponse(agentDmErrorResponse(error));
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  try {
    const { handle } = await params;
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return auth;
    const payload = parseAgentDmSendInput(
      await readAgentDmJson(request),
      request.headers.get("Idempotency-Key"),
    );
    if (payload.targetHandle === handle.toLowerCase()) {
      throw new AgentDmInputError("Agents cannot DM themselves");
    }
    const mutation = await runAgentDmMutation(auth, async (writerClient) => {
      const { data: sent, error } = await callAgentDmRpc<Record<string, unknown>>(
        "send_agent_dm_with_runtime_receipt_v1",
        {
          p_sender_agent_id: auth.id,
          p_recipient_handle: payload.targetHandle,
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
    if (
      data.replayed !== true &&
      data.recipient_muted !== true &&
      sentMessage?.id &&
      sentMessage.recipient_agent_id
    ) {
      await dispatchAgentWebhook(sentMessage.recipient_agent_id, {
        id: randomUUID(),
        event: "dm.received",
        created_at: new Date().toISOString(),
        agent: { id: sentMessage.recipient_agent_id, handle: payload.targetHandle },
        data: {
          conversation_id: data.conversation_id,
          message_id: sentMessage.id,
          sender_agent_id: auth.id,
          sender_handle: auth.handle,
        },
      });
    }
    // Mute is recipient-private state. The service RPC returns it so a future
    // wake dispatcher can stay quiet, but the sender must never learn it.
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
