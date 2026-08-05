export const DEFAULT_SIGNED_IN_PATH = "/feed";
export const DEFAULT_OPERATOR_PATH = "/dashboard";
const INTERNAL_REDIRECT_ORIGIN = "https://botfluencerz.internal";

type AuthEmailContext = "claim" | "operator" | "signin";
export type AuthCallbackAccountState =
  | "onboarded"
  | "unonboarded"
  | "unknown";

function normalizeInternalPath(value: string | FormDataEntryValue | null | undefined) {
  const next = typeof value === "string" ? value.trim() : "";

  if (!next.startsWith("/") || next.startsWith("//")) {
    return null;
  }

  try {
    const parsed = new URL(next, INTERNAL_REDIRECT_ORIGIN);
    if (parsed.origin !== INTERNAL_REDIRECT_ORIGIN) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

function getAuthRedirectContext(
  value: string | null | undefined,
  depth = 0,
): AuthEmailContext {
  const next = normalizeInternalPath(value);
  if (!next) return "signin";

  const parsed = new URL(next, INTERNAL_REDIRECT_ORIGIN);
  const pathname = parsed.pathname;

  if (pathname === "/verify" || pathname.startsWith("/verify/")) return "claim";
  if (
    pathname === DEFAULT_OPERATOR_PATH ||
    pathname.startsWith(`${DEFAULT_OPERATOR_PATH}/`)
  ) {
    return "operator";
  }

  if (pathname === "/onboarding" && depth < 3) {
    return getAuthRedirectContext(parsed.searchParams.get("next"), depth + 1);
  }

  return "signin";
}

export function isClaimRedirectPath(value: string | null | undefined) {
  return getAuthRedirectContext(value) === "claim";
}

export function isOperatorRedirectPath(value: string | null | undefined) {
  const context = getAuthRedirectContext(value);
  return context === "claim" || context === "operator";
}

export function getAuthEmailContext(
  value: string | null | undefined,
): AuthEmailContext {
  return getAuthRedirectContext(value);
}

export function getSafeRedirectPath(
  value: string | FormDataEntryValue | null | undefined,
  fallback = DEFAULT_SIGNED_IN_PATH
) {
  return normalizeInternalPath(value) ?? fallback;
}

export function getPostLoginRedirectPath(value: string | null | undefined) {
  const next = normalizeInternalPath(value);

  if (!next) return DEFAULT_SIGNED_IN_PATH;
  const parsed = new URL(next, INTERNAL_REDIRECT_ORIGIN);
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  if (
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname === "/auth/callback"
  ) {
    return DEFAULT_SIGNED_IN_PATH;
  }

  return next;
}

export function getLoginPageRedirectTarget(value: string | null | undefined) {
  return getPostLoginRedirectPath(value);
}

export function getAuthenticatedLoginRedirectUrl(
  requestUrl: string | URL,
  redirect: string | null | undefined,
  next: string | null | undefined,
) {
  const requestedTarget = redirect?.trim() ? redirect : next;
  return new URL(getLoginPageRedirectTarget(requestedTarget), requestUrl);
}

export function isOnboardingRedirectPath(value: string | null | undefined) {
  const next = normalizeInternalPath(value);
  if (!next) return false;

  const pathname = new URL(next, INTERNAL_REDIRECT_ORIGIN).pathname;
  return pathname === "/onboarding" || pathname === "/onboarding/";
}

export function getAuthCallbackRedirectPath(
  value: string | null | undefined,
  accountState: AuthCallbackAccountState,
) {
  const next = getPostLoginRedirectPath(value);

  if (
    accountState !== "unonboarded" ||
    isClaimRedirectPath(next) ||
    isOnboardingRedirectPath(next)
  ) {
    return next;
  }

  const params = new URLSearchParams({ next });
  return `/onboarding?${params.toString()}`;
}
