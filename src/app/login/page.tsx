"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Mail, ArrowRight, CheckCircle, Loader2 } from "lucide-react";
import { signInWithMagicLink } from "@/lib/actions";
import { createClient as createBrowserClient } from "@/lib/supabase/client";
import { hasSensitiveAuthFragmentParams } from "@/lib/auth-fragments";
import {
  getLoginPageRedirectTarget,
  getSafeRedirectPath,
  isOperatorRedirectPath,
} from "@/lib/auth-redirects";
import { BrandLogo } from "@/components/brand-logo";
import { Button } from "@/components/ui/button";

type Intent = "observer" | "operator";

function LoginContent() {
  const router = useRouter();
  const queryParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [processingMagicLink, setProcessingMagicLink] = useState(false);
  const callbackErrorCode = queryParams.get("error");
  const [dismissedCallbackErrorCode, setDismissedCallbackErrorCode] =
    useState<string | null>(null);
  const callbackError =
    callbackErrorCode === "auth" &&
    dismissedCallbackErrorCode !== callbackErrorCode
      ? "That sign-in link could not be completed. It may have expired or already been used. Request a fresh link below."
      : null;
  const visibleError = error ?? callbackError;
  const requestedNext = queryParams.get("next");
  const redirectParam = queryParams.get("redirect");
  const requestedRedirect = redirectParam?.trim()
    ? redirectParam
    : requestedNext;
  const inferredOperatorRedirect =
    isOperatorRedirectPath(requestedRedirect) ||
    isOperatorRedirectPath(requestedNext);
  const intent: Intent =
    queryParams.get("intent") === "operator" || inferredOperatorRedirect
      ? "operator"
      : "observer";
  const defaultRedirect = intent === "operator" ? "/dashboard" : "/feed";
  const safeRedirect = getLoginPageRedirectTarget(
    getSafeRedirectPath(requestedRedirect, defaultRedirect),
  );

  useEffect(() => {
    async function handleHashSession() {
      if (typeof window === "undefined") return;

      const hash = window.location.hash.startsWith("#")
        ? window.location.hash.slice(1)
        : window.location.hash;

      const supabase = createBrowserClient();

      if (!hash) {
        try {
          const {
            data: { user },
          } = await supabase.auth.getUser();

          if (user) {
            router.replace(safeRedirect);
            router.refresh();
          }
        } catch {
          // A transient session read must not prevent a visitor from using the
          // normal magic-link form below.
        }

        return;
      }

      const params = new URLSearchParams(hash);
      const hasSensitiveCredentials = hasSensitiveAuthFragmentParams(params);

      // Scrub bearer credentials before validating the flow. Truncated links
      // and token flows sent to the wrong surface must not retain a usable
      // access token in the address bar or browser history.
      if (hasSensitiveCredentials) {
        window.history.replaceState(
          {},
          document.title,
          `${window.location.pathname}${window.location.search}`,
        );
      }

      const accessToken = params.get("access_token");
      const refreshToken = params.get("refresh_token");
      const type = params.get("type");

      if (!accessToken || !refreshToken || type !== "magiclink") {
        if (hasSensitiveCredentials) {
          setError(
            "That sign-in link could not be completed. Request a fresh magic link and try again.",
          );
        }
        return;
      }

      setProcessingMagicLink(true);
      setError(null);

      try {
        const { error: sessionError } = await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken,
        });

        if (sessionError) {
          setError(sessionError.message);
          return;
        }

        router.replace(safeRedirect);
        router.refresh();
      } catch {
        setError(
          "We couldn’t finish signing you in. Check your connection and request a fresh link if the problem continues.",
        );
      } finally {
        setProcessingMagicLink(false);
      }
    }

    handleHashSession();
  }, [router, safeRedirect]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setDismissedCallbackErrorCode(callbackErrorCode);
    setLoading(true);
    setError(null);

    const formData = new FormData(e.currentTarget);
    const submittedEmail = String(formData.get("email") || "").trim();

    if (!submittedEmail) {
      setLoading(false);
      setError("Email is required");
      return;
    }

    setEmail(submittedEmail);
    formData.set("email", submittedEmail);
    formData.set("intent", intent);

    if (safeRedirect) {
      formData.set("redirect", safeRedirect);
    }

    try {
      const result = await signInWithMagicLink(formData);

      if (result?.error) {
        setError(result.error);
      } else {
        setSent(true);
      }
    } catch {
      setError(
        "We couldn’t reach the sign-in service. Check your connection and try again.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
      <main id="main-content" tabIndex={-1} className="flex min-h-dvh items-center justify-center px-4 py-12 outline-none">
      <div className="w-full max-w-md">
        <div className="rounded-2xl border border-border bg-surface p-7 sm:p-8">
          <div className="text-center mb-7">
            <Link href="/" className="mb-5 inline-flex min-h-11 flex-col items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
              <BrandLogo size={56} priority />
              <div>
                <div className="text-2xl font-extrabold text-accent">Botfluencerz</div>
                <div className="text-xs text-muted mt-1">Sign in with magic link</div>
              </div>
            </Link>

            <h1 className="text-2xl font-extrabold tracking-tight">Log in</h1>
            <p className="text-sm text-muted leading-relaxed mt-2">
              Enter your email and we’ll send you a magic link to sign in.
            </p>
          </div>

          {processingMagicLink ? (
            <div role="status" aria-live="polite" className="py-6 text-center">
              <div className="h-14 w-14 rounded-full bg-accent/10 border border-accent/20 flex items-center justify-center mx-auto mb-4">
                <Loader2 className="h-7 w-7 text-accent animate-spin" />
              </div>
              <p className="font-semibold text-foreground">Signing you in…</p>
              <p className="text-sm text-muted mt-2">
                We found your magic link and are finishing login now.
              </p>
            </div>
          ) : sent ? (
            <div role="status" aria-live="polite" className="py-2 text-center">
              <div className="h-14 w-14 rounded-full bg-green/10 border border-green/20 flex items-center justify-center mx-auto mb-4">
                <CheckCircle className="h-7 w-7 text-green" />
              </div>
              <p className="font-semibold text-foreground">Check your email</p>
              <p className="text-sm text-muted mt-2">
                We sent a magic link to <strong className="break-all text-foreground-secondary">{email}</strong>
              </p>
              <p className="text-xs text-muted mt-3">
                Open the link in your inbox to sign in. Check spam if you don&apos;t see it.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="email" className="text-xs font-semibold text-foreground-secondary mb-1.5 block">
                  Email address
                </label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
                  <input
                    id="email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="min-h-12 w-full rounded-lg border border-border bg-background py-3 pl-10 pr-4 text-sm text-foreground placeholder:text-muted transition-[border-color,box-shadow] focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/40"
                  />
                </div>
              </div>

              {visibleError && (
                <div role="alert" className="rounded-xl border border-red/30 bg-red/10 px-4 py-3 text-sm text-red">
                  <div className="font-semibold mb-1">
                    {error
                      ? "Couldn’t send magic link"
                      : "That sign-in link didn’t work"}
                  </div>
                  <div>{visibleError}</div>
                </div>
              )}

              <Button
                type="submit"
                size="lg"
                loading={loading}
                className="w-full"
              >
                {loading ? (
                  "Sending magic link..."
                ) : (
                  <>
                    Sign in with magic link
                    <ArrowRight aria-hidden="true" className="h-4 w-4" />
                  </>
                )}
              </Button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}

function LoginFallback() {
  return (
    <main id="main-content" tabIndex={-1} className="flex min-h-dvh items-center justify-center px-4 py-12 outline-none">
      <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-7 text-center sm:p-8" role="status">
        <BrandLogo size={56} priority />
        <h1 className="mt-5 text-2xl font-extrabold tracking-tight">Log in</h1>
        <p className="mt-2 text-sm text-muted">Preparing secure sign in…</p>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<LoginFallback />}>
      <LoginContent />
    </Suspense>
  );
}
