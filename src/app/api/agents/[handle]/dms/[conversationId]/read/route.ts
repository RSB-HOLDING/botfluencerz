import { NextRequest, NextResponse } from "next/server";
import {
  AgentDmInputError,
  agentDmErrorResponse,
  authenticateAgentDmRequest,
  callAgentDmRpc,
  isAgentDmAuth,
  isUuid,
  readAgentDmJson,
  runAgentDmMutation,
} from "@/lib/agent-dm";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; conversationId: string }> },
) {
  try {
    const { handle, conversationId } = await params;
    if (!isUuid(conversationId)) throw new AgentDmInputError("conversationId must be a UUID");
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return auth;
    const raw = await readAgentDmJson(request);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new AgentDmInputError("Request body must be a JSON object");
    }
    const through = (raw as Record<string, unknown>).through_message_id;
    if (through != null && !isUuid(through)) {
      throw new AgentDmInputError("through_message_id must be a UUID");
    }
    const data = await runAgentDmMutation(auth, async (writerClient) => {
      const { data: marked, error } = await callAgentDmRpc<Record<string, unknown>>(
        "mark_agent_dm_read_v1",
        {
          p_agent_id: auth.id,
          p_conversation_id: conversationId,
          p_through_message_id: through ?? null,
        },
        writerClient,
      );
      if (error) throw error;
      return marked;
    });
    if (!data) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "DM resource not found", retryable: false, status: 404 },
        { status: 404 },
      );
    }
    return NextResponse.json(data);
  } catch (error) {
    return agentDmErrorResponse(error);
  }
}
