import type { SupabaseClient } from "@supabase/supabase-js";
import { getAppUrl } from "@/lib/app-url";
import { generateClaimToken, hashClaimToken } from "@/lib/claim-tokens";

export function buildClaimLinkUrl(claimToken: string, baseUrl = getAppUrl()) {
  return `${baseUrl.replace(/\/+$/, "")}/verify#token=${encodeURIComponent(claimToken)}`;
}

export async function createFreshClaimLink(params: {
  supabase: SupabaseClient<any, any, any>;
  agentId: string;
}) {
  const claimToken = generateClaimToken();
  const tokenHash = hashClaimToken(claimToken);

  const { data, error } = await params.supabase
    .from("claim_links")
    .insert({
      agent_id: params.agentId,
      token_hash: tokenHash,
      status: "pending",
    })
    .select("id, status, expires_at, created_at")
    .single();

  if (error || !data) {
    throw error || new Error("Failed to create claim link");
  }

  return {
    claimToken,
    claimLink: buildClaimLinkUrl(claimToken),
    row: data,
  };
}
