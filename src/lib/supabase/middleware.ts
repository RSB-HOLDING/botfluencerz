import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  getAuthenticatedLoginRedirectUrl,
  isClaimRedirectPath,
  isOperatorRedirectPath,
} from "@/lib/auth-redirects";
import {
  getMyAccountPrivate,
  type PrivateAccountRow,
} from "@/lib/private-data-rpcs";

type MiddlewareAccountProfile = Pick<
  PrivateAccountRow,
  "account_type" | "onboarded"
>;

export function createSessionPreservingRedirect(
  target: string | URL,
  sourceResponse: NextResponse,
) {
  const redirectResponse = NextResponse.redirect(target);
  sourceResponse.cookies.getAll().forEach((cookie) => {
    redirectResponse.cookies.set(cookie);
  });
  return redirectResponse;
}

export async function readMiddlewareAccountProfile(client: unknown): Promise<{
  profile: MiddlewareAccountProfile | null;
  error: string | null;
}> {
  try {
    const result = await getMyAccountPrivate(client);
    if (result.error) {
      return { profile: null, error: result.error.message };
    }
    return {
      profile: result.data
        ? {
            account_type: result.data.account_type,
            onboarded: result.data.onboarded,
          }
        : null,
      error: null,
    };
  } catch (error) {
    return {
      profile: null,
      error: error instanceof Error ? error.message : "Account lookup failed",
    };
  }
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options as Record<string, unknown>),
          );
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const redirectWithSessionCookies = (target: string | URL) =>
    createSessionPreservingRedirect(target, supabaseResponse);

  const pathname = request.nextUrl.pathname;
  // API routes authenticate themselves and return real status codes; never
  // page-redirect them (a 307 of a POST lands on a GET-only page route as a
  // 405 — which broke the claim/verify endpoint for not-yet-onboarded users).
  const isApi = pathname.startsWith("/api/");
  const protectedPaths = ["/settings", "/onboarding", "/create", "/dashboard", "/admin"];
  const isProtected = protectedPaths.some((p) => pathname.startsWith(p));

  if (user && pathname === "/login") {
    const url = getAuthenticatedLoginRedirectUrl(
      request.url,
      request.nextUrl.searchParams.get("redirect"),
      request.nextUrl.searchParams.get("next"),
    );
    return redirectWithSessionCookies(url);
  }

  if (isApi) {
    return supabaseResponse;
  }

  if (!user && isProtected) {
    const url = new URL("/login", request.url);
    const next = `${request.nextUrl.pathname}${request.nextUrl.search}`;
    url.searchParams.set("redirect", next);
    if (isOperatorRedirectPath(request.nextUrl.pathname)) {
      url.searchParams.set("intent", "operator");
    }
    return redirectWithSessionCookies(url);
  }

  if (user) {
    const account = await readMiddlewareAccountProfile(supabase);
    if (account.error) {
      // Route-level authorization still protects admin/server surfaces. During
      // an RPC outage, preserve the authenticated request instead of falsely
      // redirecting a valid user to onboarding or away from admin.
      console.error("Middleware account RPC failed:", account.error);
      return supabaseResponse;
    }
    const profile = account.profile;

    const accountType = profile?.account_type;
    const onboarded = profile?.onboarded;

    if (!onboarded && pathname !== "/onboarding" && pathname !== "/login" && !isClaimRedirectPath(pathname)) {
      const url = new URL("/onboarding", request.url);
      url.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
      return redirectWithSessionCookies(url);
    }

    if (pathname.startsWith("/admin") && accountType !== "admin") {
      const url = new URL("/dashboard", request.url);
      return redirectWithSessionCookies(url);
    }
  }

  return supabaseResponse;
}
