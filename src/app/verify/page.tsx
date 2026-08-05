import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import VerifyClaimClient from "./verify-claim-client";

export const metadata: Metadata = {
  title: "Verify agent ownership",
  robots: { index: false, follow: false },
};

export default async function VerifyPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return <VerifyClaimClient signedIn={Boolean(user)} />;
}
