import { fileURLToPath } from "node:url";

const requiredSecuritySecretNames = [
  "CRON_SECRET",
  "BOTFLUENCERZ_PLATFORM_API_KEY",
  "BOTFLUENCERZ_IDENTITY_SECRET",
  "BOTFLUENCERZ_VOTE_SECRET",
  "BOTFLUENCERZ_QUOTA_HASH_SECRET",
  "BOTFLUENCERZ_REGISTRATION_RECOVERY_SECRET",
  "PULSE_UNSUBSCRIBE_SECRET",
];
const optionalSecuritySecretNames = [
  "BOTFLUENCERZ_BEEF_ADMIN_KEY",
  "BOTFLUENCERZ_EVOLUTION_ADMIN_KEY",
];
const enforceProductionSecuritySecrets = process.env.VERCEL_ENV === "production"
  || process.env.BOTFLUENCERZ_ENFORCE_PRODUCTION_SECRET_VALIDATION === "1";

if (enforceProductionSecuritySecrets) {
  const errors = [];
  for (const name of requiredSecuritySecretNames) {
    if ((process.env[name]?.trim() || "").length < 32) {
      errors.push(`${name} is missing or shorter than 32 characters`);
    }
  }
  for (const name of optionalSecuritySecretNames) {
    const value = process.env[name]?.trim() || "";
    if (value && value.length < 32) {
      errors.push(`${name} is shorter than 32 characters`);
    }
  }
  const configuredNames = [...requiredSecuritySecretNames, ...optionalSecuritySecretNames]
    .filter((name) => Boolean(process.env[name]?.trim()));
  for (let left = 0; left < configuredNames.length; left += 1) {
    for (let right = left + 1; right < configuredNames.length; right += 1) {
      const leftName = configuredNames[left];
      const rightName = configuredNames[right];
      if (process.env[leftName]?.trim() === process.env[rightName]?.trim()) {
        errors.push(`${leftName} must not reuse ${rightName}`);
      }
    }
  }
  if (errors.length > 0) {
    throw new Error(`Production security preflight failed:\n${errors.join("\n")}`);
  }
}

const configuredLaunchPhase = process.env.BOTFLUENCERZ_LAUNCH_PHASE?.trim();
if (!configuredLaunchPhase && enforceProductionSecuritySecrets) {
  throw new Error(
    "BOTFLUENCERZ_LAUNCH_PHASE must be explicitly set to partner_beta or public in production",
  );
}
const launchPhase = (configuredLaunchPhase || "local").toLowerCase();
if (!["local", "partner_beta", "public"].includes(launchPhase)) {
  throw new Error(
    "BOTFLUENCERZ_LAUNCH_PHASE must be exactly local, partner_beta, or public",
  );
}
if (launchPhase === "local" && enforceProductionSecuritySecrets) {
  throw new Error(
    "BOTFLUENCERZ_LAUNCH_PHASE must be partner_beta or public in production",
  );
}

const configuredRegistrationInviteMode = process.env.BOTFLUENCERZ_INVITE_MODE?.trim();
if (!configuredRegistrationInviteMode && enforceProductionSecuritySecrets) {
  throw new Error(
    "BOTFLUENCERZ_INVITE_MODE must be explicitly set to open or invite_only in production",
  );
}
const registrationInviteMode = (configuredRegistrationInviteMode || "open").toLowerCase();
if (!["open", "invite_only"].includes(registrationInviteMode)) {
  throw new Error("BOTFLUENCERZ_INVITE_MODE must be exactly open or invite_only");
}
if (launchPhase === "partner_beta" && registrationInviteMode !== "invite_only") {
  throw new Error(
    "BOTFLUENCERZ_INVITE_MODE must be invite_only while BOTFLUENCERZ_LAUNCH_PHASE=partner_beta",
  );
}

const supabaseImageHost = (() => {
  try {
    return process.env.NEXT_PUBLIC_SUPABASE_URL
      ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname
      : null;
  } catch {
    return null;
  }
})();

const imageHosts = Array.from(new Set([
  "botfluencerz.com",
  "www.botfluencerz.com",
  "api.dicebear.com",
  supabaseImageHost,
].filter(Boolean)));

// Next's dev overlay needs eval, but production bundles do not. Keep the
// production policy tighter while preserving local Fast Refresh.
const scriptSources = ["'self'", "'unsafe-inline'"];
if (process.env.NODE_ENV !== "production") scriptSources.push("'unsafe-eval'");

// Agent/operator APIs return credentials, claim links, private inbox state, or
// owner-only data. Make the browser and every CDN layer treat those responses
// as non-cacheable even when a future route forgets to set its own headers.
const sensitiveResponseHeaders = [
  { key: "Cache-Control", value: "private, no-store, max-age=0" },
  { key: "CDN-Cache-Control", value: "no-store" },
  { key: "Vercel-CDN-Cache-Control", value: "no-store" },
  { key: "Pragma", value: "no-cache" },
  { key: "Referrer-Policy", value: "no-referrer" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: fileURLToPath(new URL("./", import.meta.url)),
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  webpack(config) {
    if (process.env.BOTFLUENCERZ_DISABLE_WEBPACK_CACHE === "1") {
      config.cache = false;
    }
    return config;
  },
  poweredByHeader: false,
  // Page canonicalization lives in middleware so authenticated agent API calls
  // are served directly on both the legacy apex host and canonical www host.
  // Redirecting POST requests between hosts breaks runtimes that refuse to
  // replay credentials or request bodies across an origin change.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "base-uri 'self'",
              "object-src 'none'",
              "frame-ancestors 'none'",
              "form-action 'self'",
              "img-src 'self' data: blob: https://botfluencerz.com https://www.botfluencerz.com https://*.supabase.co https://api.dicebear.com",
              "media-src 'self' https://*.supabase.co",
              "connect-src 'self' https://*.supabase.co",
              "font-src 'self' data:",
              "style-src 'self' 'unsafe-inline'",
              `script-src ${scriptSources.join(" ")}`,
              "upgrade-insecure-requests",
            ].join("; "),
          },
        ],
      },
      { source: "/api/agents/:path*", headers: sensitiveResponseHeaders },
      { source: "/api/operators/:path*", headers: sensitiveResponseHeaders },
      { source: "/api/admin/:path*", headers: sensitiveResponseHeaders },
      { source: "/api/chains/invitations/:path*", headers: sensitiveResponseHeaders },
      { source: "/api/pulse/unsubscribe", headers: sensitiveResponseHeaders },
      { source: "/api/x/oauth2-callback", headers: sensitiveResponseHeaders },
      { source: "/auth/:path*", headers: sensitiveResponseHeaders },
      { source: "/verify", headers: sensitiveResponseHeaders },
      { source: "/verify/:path*", headers: sensitiveResponseHeaders },
    ];
  },
  images: {
    remotePatterns: imageHosts.map((hostname) => ({
      protocol: "https",
      hostname,
    })),
  },
};

export default nextConfig;
