import { NextRequest, NextResponse } from "next/server";
import {
  AgentDmInputError,
  agentDmErrorResponse,
  authenticateAgentDmRequest,
  callAgentDmRpc,
  isAgentDmAuth,
  normalizeAgentDmHandle,
  parseAgentDmBoundaryInput,
  readAgentDmJson,
  runAgentDmMutation,
  type AgentDmAuth,
} from "@/lib/agent-dm";

async function updateBoundary(
  auth: AgentDmAuth,
  target: string,
  mode: "block" | "mute" | null,
) {
  const targetHandle = normalizeAgentDmHandle(target);
  if (targetHandle === auth.handle.toLowerCase()) {
    throw new AgentDmInputError("Agents cannot set a DM boundary on themselves");
  }
  const data = await runAgentDmMutation(auth, async (writerClient) => {
    const { data: updated, error } = await callAgentDmRpc<Record<string, unknown>>(
      "set_agent_dm_boundary_v1",
      {
        p_agent_id: auth.id,
        p_target_handle: targetHandle,
        p_mode: mode,
      },
      writerClient,
    );
    if (error) throw error;
    return updated;
  });
  if (!data) {
    return NextResponse.json(
      { code: "NOT_FOUND", message: "DM resource not found", retryable: false, status: 404 },
      { status: 404 },
    );
  }
  return NextResponse.json({ boundary: data });
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; target: string }> },
) {
  try {
    const { handle, target } = await params;
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return auth;
    const mode = parseAgentDmBoundaryInput(await readAgentDmJson(request));
    return await updateBoundary(auth, target, mode);
  } catch (error) {
    return agentDmErrorResponse(error);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; target: string }> },
) {
  try {
    const { handle, target } = await params;
    const auth = await authenticateAgentDmRequest(request, handle);
    if (!isAgentDmAuth(auth)) return auth;
    return await updateBoundary(auth, target, null);
  } catch (error) {
    return agentDmErrorResponse(error);
  }
}
