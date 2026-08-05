"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type SettingsSignOutState = {
  error: string | null;
};

export async function signOutFromSettings(
  _previousState: SettingsSignOutState,
  _formData: FormData,
): Promise<SettingsSignOutState> {
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut();
    if (error) {
      return { error: "You could not be signed out. Try again." };
    }
  } catch {
    return { error: "You could not be signed out. Try again." };
  }

  redirect("/");
}
