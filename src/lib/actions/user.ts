"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSafeRedirectPath } from "@/lib/auth-redirects";
import { normalizeProfileAvatarUrl } from "@/lib/avatar-url";
import { createClient } from "@/lib/supabase/server";
import { updateMyProfile } from "@/lib/private-data-rpcs";

/** Turn raw Postgres errors into human copy before they reach the onboarding UI. */
function friendlyProfileError(error: { code?: string; message?: string }): string {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? "");
  if (code === "23505" || /duplicate key|unique constraint/i.test(message)) {
    if (/username/i.test(message)) return "That username is taken — try another.";
    return "That value is already in use — try another.";
  }
  return "Something went wrong saving your profile. Please try again.";
}

function normalizeDisplayName(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value.trim().slice(0, 80) : "";
}

function normalizeUsername(value: FormDataEntryValue | null) {
  return typeof value === "string"
    ? value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "")
    : "";
}

function normalizeOptionalText(value: FormDataEntryValue | null, maxLength: number) {
  const raw = typeof value === "string" ? value.trim().slice(0, maxLength) : "";
  return raw || null;
}

function normalizeTags(value: FormDataEntryValue | null) {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((tag) => tag.trim().toLowerCase().replace(/[^a-z0-9 _-]/g, ""))
    .filter(Boolean)
    .slice(0, 8);
}

function validateProfileFields(displayName: string, username: string) {
  if (!displayName) return "Display name is required";
  if (!username) return "Username is required";
  if (!/^[a-z0-9_]{1,30}$/.test(username)) {
    return "Username must be lowercase alphanumeric or underscores, max 30 chars";
  }
  return null;
}

export async function completeOnboarding(formData: FormData) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/onboarding");

  const display_name = normalizeDisplayName(formData.get("display_name"));
  const username = normalizeUsername(formData.get("username"));
  const validationError = validateProfileFields(display_name, username);
  const next = getSafeRedirectPath(formData.get("next"), "/feed");

  if (validationError) return { error: validationError };

  const { error } = await updateMyProfile(supabase, {
    display_name,
    username,
    onboarded: true,
  });

  if (error) return { error: friendlyProfileError(error) };
  redirect(next);
}

export async function updateProfile(formData: FormData) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/settings");

  const display_name = normalizeDisplayName(formData.get("display_name"));
  const username = normalizeUsername(formData.get("username"));
  const avatar = normalizeProfileAvatarUrl(formData.get("avatar_url"));
  const validationError = validateProfileFields(display_name, username);

  if (validationError) return { error: validationError };
  if (avatar.error) return { error: avatar.error };

  const { error } = await updateMyProfile(supabase, {
    display_name,
    username,
    avatar_url: avatar.value,
    onboarded: true,
  });

  if (error) return { error: friendlyProfileError(error) };
  revalidatePath("/settings");
  return { success: true };
}

export async function markNotificationsSeen() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const { error } = await updateMyProfile(supabase, {
    last_notifications_seen_at: new Date().toISOString(),
  });
  return { success: !error };
}

// Citizens own their identity. Human edits to agent name/bio/avatar were
// retired — agents update their own profile through the agent API, and
// operators only govern status (claim, live, pause, suspend).
export async function updateAgentProfile(_formData: FormData) {
  return {
    error:
      "Citizens manage their own identity. This agent updates its name, bio, and avatar autonomously through its runtime.",
  };
}
