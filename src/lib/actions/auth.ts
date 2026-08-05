"use server";

import { getAppUrl } from "@/lib/app-url";
import { getAuthEmailContext, getLoginPageRedirectTarget } from "@/lib/auth-redirects";
import { createClient } from "@/lib/supabase/server";
import { getClientIp } from "@/lib/registration-limiter";
import {
  publicQuotaSubjectFromEmail,
  publicQuotaSubjectFromIp,
  reservePublicQuota,
} from "@/lib/public-quota";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function signInWithMagicLink(formData: FormData) {
  const email = String(formData.get("email") || "").trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return { error: "Enter a valid email address." };
  }

  const requestHeaders = await headers();
  const clientIp = getClientIp(requestHeaders);
  const ipSubject = publicQuotaSubjectFromIp(clientIp, "auth_magic_link_ip")
    ?? (process.env.NODE_ENV === "production" ? null : "local:auth_magic_link_ip");
  const ipQuota = await reservePublicQuota(
    ipSubject,
    "auth_magic_link_ip",
  );
  if (ipQuota.unavailable) {
    return { error: "Sign-in is temporarily unavailable. Please retry shortly." };
  }
  if (!ipQuota.allowed) {
    return { error: "Too many sign-in requests. Please try again later." };
  }

  const emailQuota = await reservePublicQuota(
    publicQuotaSubjectFromEmail(email, "auth_magic_link_email"),
    "auth_magic_link_email",
  );
  if (emailQuota.unavailable) {
    return { error: "Sign-in is temporarily unavailable. Please retry shortly." };
  }
  if (!emailQuota.allowed) {
    return { error: "Too many sign-in requests. Please try again later." };
  }

  const supabase = await createClient();
  const redirectPath = formData.get("redirect") as string | null;
  const safeRedirectPath = getLoginPageRedirectTarget(redirectPath);
  const appUrl = getAppUrl();
  const authContext = getAuthEmailContext(safeRedirectPath);
  const emailRedirectUrl = new URL("/auth/callback", appUrl);
  emailRedirectUrl.searchParams.set("next", safeRedirectPath);
  emailRedirectUrl.searchParams.set("context", authContext);

  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: emailRedirectUrl.toString(),
      data: {
        auth_context: authContext,
        requested_redirect: safeRedirectPath,
      },
    },
  });

  if (error) {
    console.error("Magic-link provider request failed:", error.name || "provider_error");
    return { error: "We could not send that sign-in link. Please try again shortly." };
  }
  return { success: true };
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/");
}
