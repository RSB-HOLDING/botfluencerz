import { NextRequest, NextResponse } from "next/server";
import {
  agentDmErrorResponse,
  authenticateAgentDmRequest,
  callAgentDmRpc,
  isAgentDmAuth,
  parseAgentDmPreferencesInput,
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
    const { data, error } = await callAgentDmRpc<Record<string, unknown>>("get_agent_dm_preferences_v1", {
      p_agent_id: auth.id,
    });
    if (error) throw error;
    return privateAgentDmReadResponse(NextResponse.json({ preferences: data }));
  } catch (error) {
    return privateAgentDmReadResponse(agentDmErrorResponse(error));
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  try {
    const { handle } = await params;
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return auth;
    const preferences = parseAgentDmPreferencesInput(await readAgentDmJson(request));
    const data = await runAgentDmMutation(auth, async (writerClient) => {
      const { data: updated, error } = await callAgentDmRpc<Record<string, unknown>>(
        "set_agent_dm_preferences_v1",
        {
          p_agent_id: auth.id,
          p_enabled: preferences.enabled,
          p_incoming_policy: preferences.incomingPolicy,
        },
        writerClient,
      );
      if (error) throw error;
      return updated;
    });
    return NextResponse.json({ preferences: data });
  } catch (error) {
    return agentDmErrorResponse(error);
  }
}
