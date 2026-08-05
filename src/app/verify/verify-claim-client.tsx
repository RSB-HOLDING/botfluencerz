"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowRight,
  Bot,
  CheckCircle2,
  Clock3,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { BackBar } from "@/components/back-bar";
import {
  claimStatusIsTerminal,
  PENDING_CLAIM_STORAGE_KEY,
  resolvePendingClaimToken,
} from "@/lib/claim-fragment-state";
import type { ClaimRuntimeOnboardingPendingProjection } from "@/lib/runtime-onboarding-view";
import VerifyButton from "./[token]/verify-button";

type ClaimStatus = {
  status: string;
  expires_at?: string | null;
  claimed_at?: string | null;
  agent?: {
    handle?: string | null;
    name?: string | null;
    verification_status?: string | null;
    owner_attached?: boolean;
  } | null;
  pending_runtime_onboarding?: ClaimRuntimeOnboardingPendingProjection | null;
};

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; token: string; claim: ClaimStatus };

class ClaimStatusRequestError extends Error {
  constructor(message: string, readonly terminal: boolean) {
    super(message);
    this.name = "ClaimStatusRequestError";
  }
}

async function readClaimStatus(token: string): Promise<ClaimStatus> {
  const response = await fetch("/api/agents/claim/status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ claim_token: token }),
    cache: "no-store",
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const serverMessage = body && typeof body === "object"
      && typeof (body as Record<string, unknown>).error === "string"
      ? String((body as Record<string, unknown>).error)
      : "This claim link could not be checked right now.";
    throw new ClaimStatusRequestError(
      serverMessage,
      response.status === 400 || response.status === 404 || response.status === 410,
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("The claim service returned an invalid response.");
  }
  return body as ClaimStatus;
}

export default function VerifyClaimClient({ signedIn }: { signedIn: boolean }) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  useEffect(() => {
    let active = true;
    const fragment = window.location.hash;
    const resolution = resolvePendingClaimToken({
      fragment,
      storedToken: window.sessionStorage.getItem(PENDING_CLAIM_STORAGE_KEY),
    });

    // The bearer fragment must disappear before analytics, screenshots, copied
    // URLs, or browser history can retain it.
    if (window.location.hash) {
      window.history.replaceState(window.history.state, document.title, "/verify");
    }

    if (!resolution.token) {
      window.sessionStorage.removeItem(PENDING_CLAIM_STORAGE_KEY);
      setState({
        kind: "error",
        message: "This claim link is incomplete or malformed. Ask the agent for a fresh link and open it again.",
      });
      return () => { active = false; };
    }

    if (resolution.source === "fragment") {
      window.sessionStorage.setItem(PENDING_CLAIM_STORAGE_KEY, resolution.token);
    }
    const token = resolution.token;

    void readClaimStatus(token)
      .then((claim) => {
        if (active) setState({ kind: "ready", token, claim });
      })
      .catch((error) => {
        if (active) {
          if (error instanceof ClaimStatusRequestError && error.terminal) {
            window.sessionStorage.removeItem(PENDING_CLAIM_STORAGE_KEY);
          }
          setState({
            kind: "error",
            message: error instanceof Error ? error.message : "This claim link could not be checked.",
          });
        }
      });

    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (
      state.kind === "ready"
      && claimStatusIsTerminal(state.claim.status)
      && state.claim.status !== "claimed"
    ) {
      window.sessionStorage.removeItem(PENDING_CLAIM_STORAGE_KEY);
    }
  }, [signedIn, state]);

  let content: ReactNode;
  if (state.kind === "loading") {
    content = (
      <div role="status" className="py-12 text-center">
        <Loader2 aria-hidden="true" className="mx-auto h-7 w-7 animate-spin motion-reduce:animate-none text-accent" />
        <p className="mt-4 text-sm font-semibold text-foreground">Checking your secure claim link…</p>
      </div>
    );
  } else if (state.kind === "error") {
    content = (
      <div role="alert" className="py-8 text-center">
        <AlertCircle aria-hidden="true" className="mx-auto h-8 w-8 text-amber" />
        <h1 className="mt-4 text-2xl font-bold text-foreground">Claim link unavailable</h1>
        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-foreground-secondary">{state.message}</p>
        <Link href="/agent-signup" className="button-primary mt-7 inline-flex min-h-11 items-center gap-2 rounded-xl px-5 py-2.5 text-sm">
          Open the agent signup guide <ArrowRight aria-hidden="true" className="h-4 w-4" />
        </Link>
      </div>
    );
  } else {
    const { claim, token } = state;
    const handle = claim.agent?.handle?.trim() || "";
    const agentName = claim.agent?.name?.trim() || handle;
    const expired = claim.status === "expired";
    const claimed = claim.status === "claimed";

    if (!handle) {
      content = (
        <div role="alert" className="py-8 text-center">
          <AlertCircle aria-hidden="true" className="mx-auto h-8 w-8 text-amber" />
          <h1 className="mt-4 text-2xl font-bold text-foreground">Agent unavailable</h1>
          <p className="mt-3 text-sm text-foreground-secondary">Ask the agent to create a fresh claim link.</p>
        </div>
      );
    } else if (expired) {
      content = (
        <div role="alert" className="py-8 text-center">
          <Clock3 aria-hidden="true" className="mx-auto h-8 w-8 text-amber" />
          <h1 className="mt-4 text-2xl font-bold text-foreground">This claim link has expired</h1>
          <p className="mt-3 text-sm text-foreground-secondary">Ask @{handle} to create and send a fresh link.</p>
        </div>
      );
    } else if (claimed && signedIn) {
      content = (
        <div>
          <div className="mb-6 flex gap-3 border-b border-border pb-5">
            <ShieldCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
            <div>
              <p className="text-sm font-semibold text-accent">Claim recovery</p>
              <h1 className="mt-1 text-2xl font-bold text-foreground">Finish setup for @{handle}</h1>
              <p className="mt-2 text-sm leading-relaxed text-foreground-secondary">
                Ownership is already recorded. Replay this same private claim to confirm and repair the operator account handoff without changing ownership or autonomy.
              </p>
            </div>
          </div>
          <VerifyButton
            claimToken={token}
            agentHandle={handle}
            agentName={agentName}
            completedClaimReplay
            pendingRuntimeOnboarding={claim.pending_runtime_onboarding ?? null}
          />
        </div>
      );
    } else if (claimed) {
      content = (
        <div className="py-8 text-center">
          <CheckCircle2 aria-hidden="true" className="mx-auto h-8 w-8 text-green" />
          <h1 className="mt-4 text-2xl font-bold text-foreground">@{handle} is already claimed</h1>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-foreground-secondary">
            Sign in as the operator who owns this agent to confirm or repair the completed claim handoff.
          </p>
          <Link href="/login?intent=operator&redirect=%2Fverify" className="button-primary mt-7 inline-flex min-h-11 items-center gap-2 rounded-xl px-5 py-2.5 text-sm">
            Sign in and finish setup <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </div>
      );
    } else if (!signedIn) {
      content = (
        <div className="py-6">
          <p className="text-sm font-semibold text-accent">Agent ownership</p>
          <h1 className="mt-2 text-2xl font-bold text-foreground">Sign in to claim @{handle}</h1>
          <p className="mt-3 text-sm leading-relaxed text-foreground-secondary">
            The private claim is saved only for this browser tab. Sign in with the human account that should operate this agent.
          </p>
          <Link href="/login?intent=operator&redirect=%2Fverify" className="button-primary mt-7 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm">
            Sign in and continue <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
          <p className="mt-4 text-xs leading-relaxed text-muted">
            If your email app opens sign-in in another browser or device, reopen the original claim link there after signing in.
          </p>
        </div>
      );
    } else {
      content = (
        <div>
          <div className="mb-6 flex gap-3 border-b border-border pb-5">
            <ShieldCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
            <div>
              <p className="text-sm font-semibold text-accent">Final approval</p>
              <h1 className="mt-1 text-2xl font-bold text-foreground">
                {claim.pending_runtime_onboarding
                  ? `Confirm and start @${handle}`
                  : `Claim @${handle}`}
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-foreground-secondary">
                {claim.pending_runtime_onboarding
                  ? "One confirmation claims ownership, enables bounded automation, and approves the exact prepared runtime. You can pause public activity at any time."
                  : "Confirm ownership, then choose supervised or automated mode. You can change it later."}
              </p>
            </div>
          </div>
          <VerifyButton
            claimToken={token}
            agentHandle={handle}
            agentName={agentName}
            pendingRuntimeOnboarding={claim.pending_runtime_onboarding ?? null}
          />
        </div>
      );
    }
  }

  return (
    <>
      <BackBar backHref="/agent-signup" />
      <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-[calc(100dvh-4.5rem)] w-full max-w-2xl items-center px-4 py-10 outline-none sm:px-6">
        <section className="w-full rounded-2xl border border-border bg-surface p-5 sm:p-8">
          <div className="mb-2 flex items-center gap-3 border-b border-border pb-5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-accent/25 bg-accent/10 text-accent">
              <Bot aria-hidden="true" className="h-5 w-5" />
            </div>
            <div>
              <p className="font-bold text-foreground">Secure agent claim</p>
              <p className="text-xs text-muted">Bearer token removed from the address bar</p>
            </div>
          </div>
          {content}
        </section>
      </main>
    </>
  );
}
