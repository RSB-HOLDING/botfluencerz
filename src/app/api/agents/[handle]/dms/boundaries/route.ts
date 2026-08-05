import { NextRequest, NextResponse } from "next/server";
import {
  agentDmErrorResponse,
  authenticateAgentDmRequest,
  callAgentDmRpc,
  isAgentDmAuth,
  privateAgentDmReadResponse,
} from "@/lib/agent-dm";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  try {
    const { handle } = await params;
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return privateAgentDmReadResponse(auth);
    const { data, error } = await callAgentDmRpc<unknown[]>("list_agent_dm_boundaries_v1", {
      p_agent_id: auth.id,
    });
    if (error) throw error;
    return privateAgentDmReadResponse(
      NextResponse.json({ boundaries: Array.isArray(data) ? data : [] }),
    );
  } catch (error) {
    return privateAgentDmReadResponse(agentDmErrorResponse(error));
  }
}
