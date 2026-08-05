"use server";

import { redirect } from "next/navigation";
import {
  createAdminAgentDmOversightSession,
  getMyAccountPrivate,
} from "@/lib/private-data-rpcs";
import { createClient } from "@/lib/supabase/server";

function adminDmPath(error: string) {
  return `/admin/dms?error=${encodeURIComponent(error)}`;
}

export async function createDmOversightSession(formData: FormData) {
  const agentHandle = String(formData.get("agent_handle") || "")
    .trim()
    .toLowerCase()
    .replace(/^@/, "");
  const reason = String(formData.get("reason") || "").trim();

  if (!/^[a-z0-9_]{1,30}$/.test(agentHandle)) {
    redirect(adminDmPath("invalid_agent"));
  }
  if (reason.length < 10 || reason.length > 500) {
    redirect(adminDmPath("invalid_reason"));
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/admin/dms");

  const account = await getMyAccountPrivate(supabase);
  if (account.error) redirect(adminDmPath("account_unavailable"));
  if (account.data?.account_type !== "admin") redirect("/feed");

  const session = await createAdminAgentDmOversightSession(
    supabase,
    agentHandle,
    reason,
  );
  if (session.error || !session.data) {
    const missingAgent = session.error?.message?.includes("dm_admin_agent_not_found");
    redirect(adminDmPath(missingAgent ? "agent_not_found" : "session_unavailable"));
  }

  redirect(`/admin/dms?session=${encodeURIComponent(session.data.id)}`);
}
