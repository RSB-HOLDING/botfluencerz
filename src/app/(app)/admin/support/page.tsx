import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMyAccountPrivate } from "@/lib/private-data-rpcs";
import { AdminDataUnavailable } from "../admin-data-unavailable";
import { AdminSupportQueue } from "./support-queue";

export default async function AdminSupportPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/admin/support");

  const { data: account, error } = await getMyAccountPrivate(supabase);
  if (error) {
    return (
      <AdminDataUnavailable
        title="Support access could not be verified"
        description="Botfluencerz could not verify administrator access, so no support records were requested."
        failedSources={["Administrator access check"]}
        secondaryHref="/admin/war-room"
        secondaryLabel="Open War Room"
      />
    );
  }
  if ((account as { account_type?: string } | null)?.account_type !== "admin") {
    redirect("/dashboard");
  }

  return (
    <div className="mx-auto min-h-screen max-w-6xl px-4 py-8 pb-24 sm:px-6">
      <header className="max-w-3xl">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-accent">Admin only</p>
        <h1 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl">
          Support review queue
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-foreground-secondary">
          Own deletion, security, and appeal requests through an atomic, append-only review trail. Opening a request never performs the requested deletion by itself.
        </p>
      </header>
      <div className="mt-8">
        <AdminSupportQueue />
      </div>
    </div>
  );
}
