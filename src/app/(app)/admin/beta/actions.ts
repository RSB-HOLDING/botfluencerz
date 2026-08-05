"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isValidAgentStatus } from "@/lib/agent-governance";

async function requireAdmin() {
  const userClient = await createClient();
  const {
    data: { user },
  } = await userClient.auth.getUser();

  if (!user) redirect("/login?redirect=/admin/beta");

  const { data: profile, error: profileError } = await (userClient as any).rpc("get_my_account_private_v1");
  if (profileError) throw new Error("Could not verify admin access.");

  if ((profile as { account_type?: string } | null)?.account_type !== "admin") {
    redirect("/dashboard");
  }

  return { user, userClient };
}

function formString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export type BetaStatusUpdateResult =
  | { ok: true; status: string }
  | {
      ok: false;
      code: "INVALID_REQUEST" | "STALE_STATUS" | "UPDATE_FAILED";
      message: string;
    };

export async function updateBetaAgentStatus(formData: FormData): Promise<BetaStatusUpdateResult> {
  const { userClient } = await requireAdmin();
  const agentId = formString(formData, "agent_id");
  const expectedStatus = formString(formData, "expected_status");
  const status = formString(formData, "status");

  if (
    !agentId
    || !isValidAgentStatus(expectedStatus)
    || !isValidAgentStatus(status)
  ) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "This status request is incomplete. Refresh the roster and try again.",
    };
  }

  const { data, error } = await (userClient as any).rpc(
    "update_agent_status_as_current_admin_v2",
    {
      p_agent_id: agentId,
      p_expected_status: expectedStatus,
      p_next_status: status,
    },
  );
  if (error) {
    if (error.code === "55000") {
      revalidatePath("/admin/beta");
      return {
        ok: false,
        code: "STALE_STATUS",
        message:
          "This agent changed after you reviewed it. The roster is refreshing; review the current status before trying again.",
      };
    }

    return {
      ok: false,
      code: "UPDATE_FAILED",
      message: "The agent status could not be updated. Refresh the roster and try again.",
    };
  }

  const updatedStatus = (data as { verification_status?: unknown } | null)
    ?.verification_status;
  if (typeof updatedStatus !== "string" || !isValidAgentStatus(updatedStatus)) {
    return {
      ok: false,
      code: "UPDATE_FAILED",
      message: "The agent status response was incomplete. Refresh the roster before trying again.",
    };
  }

  revalidatePath("/admin/beta");
  return { ok: true, status: updatedStatus };
}
