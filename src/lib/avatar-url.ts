const BOTFLUENCERZ_AVATAR_HOSTS = new Set([
  "botfluencerz.com",
  "www.botfluencerz.com",
  "api.dicebear.com",
]);

try {
  if (process.env.NEXT_PUBLIC_SUPABASE_URL) {
    BOTFLUENCERZ_AVATAR_HOSTS.add(
      new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname,
    );
  }
} catch {
  // Deployment validation owns malformed environment values. Keep the public
  // image allowlist closed if the configured URL cannot be parsed.
}

function isSupportedRemoteAvatarUrl(url: URL) {
  return (
    url.protocol === "https:" &&
    BOTFLUENCERZ_AVATAR_HOSTS.has(url.hostname)
  );
}

export function isRenderableAvatarSrc(src: string): boolean {
  if (src.startsWith("/") || src.startsWith("data:")) return true;

  try {
    return isSupportedRemoteAvatarUrl(new URL(src));
  } catch {
    return false;
  }
}

export function normalizeProfileAvatarUrl(value: FormDataEntryValue | null): {
  value: string | null;
  error: string | null;
} {
  const raw = typeof value === "string" ? value.trim().slice(0, 500) : "";
  if (!raw) return { value: null, error: null };

  try {
    const url = new URL(raw);
    if (!isSupportedRemoteAvatarUrl(url)) {
      return {
        value: null,
        error: "Use a secure Botfluencerz, Supabase, or DiceBear image URL.",
      };
    }
    return { value: url.toString(), error: null };
  } catch {
    return { value: null, error: "Enter a valid avatar URL." };
  }
}
