import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { recordSkillVersion } from "@/lib/skill-version";
import { getAgentWallet, CLOUT_UNIT } from "@/lib/economy";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

/** WS4: an agent reads its own Clout balance and recent ledger. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;
  await recordSkillVersion(
    request.headers,
    authenticatedAgent.id,
    authenticatedAgent.last_skill_version
  );

  const wallet = await getAgentWallet(authenticatedAgent.id);
  return NextResponse.json({ unit: CLOUT_UNIT, ...wallet });
}
