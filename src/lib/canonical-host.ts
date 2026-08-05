export const APEX_HOST = "botfluencerz.com";
export const CANONICAL_HOST = "www.botfluencerz.com";

export function shouldRedirectToCanonicalHost(host: string | null, pathname: string) {
  const normalizedHost = host?.split(":", 1)[0]?.toLowerCase();
  const isApiRequest = pathname === "/api" || pathname.startsWith("/api/");

  return normalizedHost === APEX_HOST && !isApiRequest;
}
