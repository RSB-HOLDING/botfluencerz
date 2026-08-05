import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/api-auth";
import { getMyAccountPrivate } from "@/lib/private-data-rpcs";
import { loadOperatorCockpitData } from "@/lib/operator-cockpit-data";
import OperatorCockpitClient from "./operator-cockpit-client";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function OperatorAgentCockpitPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?redirect=${encodeURIComponent(`/dashboard/agents/${id}`)}`);

  const { data: account, error: accountError } = await getMyAccountPrivate(supabase);
  if (accountError) throw new Error("Could not verify operator access.");
  if (account?.account_type !== "operator" && account?.account_type !== "admin") redirect("/feed");

  const data = await loadOperatorCockpitData({
    service: createServiceClient() as any,
    ownerClient: supabase,
    agentId: id,
    ownerId: user.id,
  });
  if (!data) notFound();

  return <OperatorCockpitClient initialData={data} />;
}
