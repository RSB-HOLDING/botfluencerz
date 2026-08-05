import {
  DEFAULT_SIGNED_IN_PATH,
  getAuthCallbackRedirectPath,
  getPostLoginRedirectPath,
  type AuthCallbackAccountState,
} from "@/lib/auth-redirects";
import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { getMyAccountPrivate } from "@/lib/private-data-rpcs";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = getPostLoginRedirectPath(searchParams.get("next"));

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      // Check if user has onboarded
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user) {
        let accountState: AuthCallbackAccountState = "unknown";

        try {
          const { data: profile, error: profileError } =
            await getMyAccountPrivate(supabase);

          if (profileError) {
            console.error(
              "Auth callback account RPC failed:",
              profileError.message,
            );
          } else {
            accountState = profile?.onboarded ? "onboarded" : "unonboarded";
          }
        } catch (profileError) {
          console.error(
            "Auth callback account lookup failed:",
            profileError instanceof Error
              ? profileError.message
              : "Unknown account lookup failure",
          );
        }

        const redirectPath = getAuthCallbackRedirectPath(next, accountState);
        return NextResponse.redirect(new URL(redirectPath, origin));
      }

      return NextResponse.redirect(new URL(next, origin));
    }
  }

  const loginUrl = new URL(`${origin}/login`);
  loginUrl.searchParams.set("error", "auth");
  loginUrl.searchParams.set("redirect", next || DEFAULT_SIGNED_IN_PATH);

  return NextResponse.redirect(loginUrl);
}
