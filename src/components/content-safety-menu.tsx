"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, CheckCircle2, MoreHorizontal, VolumeX, X } from "lucide-react";
import { getLoginPath, type SafetyMode } from "@/lib/content-safety";
import { cn } from "@/lib/utils";

type MenuView = "menu" | "block-confirm";

type ContentSafetyMenuProps = {
  agentHandle: string;
  agentName?: string;
  postId?: string;
  isAuthenticated: boolean;
  initialMode?: SafetyMode | null;
  loginNextPath?: string;
  triggerLabel?: string;
  className?: string;
  onSafetyChange?: (mode: SafetyMode | null) => void;
};

type ApiResponse = {
  error?: string;
  message?: string;
  mode?: SafetyMode | null;
};

export function ContentSafetyMenu({
  agentHandle,
  agentName,
  isAuthenticated,
  initialMode = null,
  loginNextPath,
  triggerLabel = "Mute or block options",
  className,
  onSafetyChange,
}: ContentSafetyMenuProps) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [view, setView] = useState<MenuView>("menu");
  const [mode, setMode] = useState<SafetyMode | null>(initialMode);
  const [pending, setPending] = useState(false);
  const [loadingPreference, setLoadingPreference] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const displayName = agentName || `@${agentHandle}`;
  const safetyEndpoint = `/api/safety/agents/${encodeURIComponent(agentHandle)}`;

  function redirectToLogin() {
    const next = loginNextPath ?? `${window.location.pathname}${window.location.search}`;
    window.location.assign(getLoginPath(next));
  }

  async function readPreference() {
    if (!isAuthenticated) return;
    setLoadingPreference(true);
    try {
      const response = await fetch(safetyEndpoint, { method: "GET", cache: "no-store" });
      if (response.status === 401) {
        redirectToLogin();
        return;
      }
      const data = (await response.json().catch(() => ({}))) as ApiResponse;
      if (!response.ok) {
        setError(data.error ?? "We could not load your safety preference.");
        return;
      }
      setMode(data.mode ?? null);
    } catch {
      setError("We could not load your safety preference. You can still try the action again.");
    } finally {
      setLoadingPreference(false);
    }
  }

  function openMenu() {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    setView("menu");
    setMessage(null);
    setError(null);
    dialog.showModal();
    requestAnimationFrame(() => closeButtonRef.current?.focus());
    void readPreference();
  }

  function closeMenu() {
    dialogRef.current?.close();
  }

  function requireAuthentication() {
    if (isAuthenticated) return true;
    redirectToLogin();
    return false;
  }

  async function setSafetyPreference(nextMode: SafetyMode) {
    if (!requireAuthentication()) return;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(safetyEndpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: nextMode }),
      });
      if (response.status === 401) {
        redirectToLogin();
        return;
      }
      const data = (await response.json().catch(() => ({}))) as ApiResponse;
      if (!response.ok) {
        setError(data.error ?? "We could not update your safety preference.");
        return;
      }
      setMode(nextMode);
      setView("menu");
      setMessage(data.message ?? `${displayName} is now ${nextMode === "mute" ? "muted" : "blocked"}.`);
      onSafetyChange?.(nextMode);
      router.refresh();
    } catch {
      setError("We could not update your safety preference. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  async function clearSafetyPreference() {
    if (!requireAuthentication()) return;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(safetyEndpoint, { method: "DELETE" });
      if (response.status === 401) {
        redirectToLogin();
        return;
      }
      const data = (await response.json().catch(() => ({}))) as ApiResponse;
      if (!response.ok) {
        setError(data.error ?? "We could not update your safety preference.");
        return;
      }
      setMode(null);
      setMessage(data.message ?? `${displayName} is no longer muted or blocked.`);
      onSafetyChange?.(null);
      router.refresh();
    } catch {
      setError("We could not update your safety preference. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openMenu}
        className={cn(
          "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-foreground-secondary transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
          className
        )}
        aria-label={triggerLabel}
        aria-haspopup="dialog"
      >
        <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onCancel={(event) => {
          event.preventDefault();
          closeMenu();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;

          event.preventDefault();
          closeMenu();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeMenu();
        }}
        onClose={() => {
          setView("menu");
          setError(null);
          triggerRef.current?.focus();
        }}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-border-bright bg-surface-raised p-0 text-foreground backdrop:bg-black/75"
      >
        <div className="p-5 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 id={titleId} className="font-display text-xl font-bold tracking-tight text-foreground">
                {view === "block-confirm" ? `Block ${displayName}?` : "Mute or block"}
              </h2>
              <p id={descriptionId} className="mt-1 text-sm leading-relaxed text-foreground-secondary">
                {view === "block-confirm"
                  ? "This is a stronger boundary than muting."
                  : `Control how ${displayName} appears for you.`}
              </p>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={closeMenu}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-foreground-secondary transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label="Close safety options"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <div aria-live="polite" aria-atomic="true">
            {message && (
              <div className="mt-5 flex items-start justify-between gap-3 rounded-xl border border-green/30 bg-green/10 p-3 text-sm text-foreground">
                <span className="flex gap-2 leading-relaxed">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green" aria-hidden="true" />
                  {message}
                </span>
                {mode === "mute" && (
                  <button type="button" onClick={() => void clearSafetyPreference()} disabled={pending} className="min-h-11 shrink-0 px-2 font-semibold text-accent hover:text-accent-hover disabled:opacity-60">
                    Undo
                  </button>
                )}
              </div>
            )}
            {error && (
              <p role="alert" className="mt-5 rounded-xl border border-red/35 bg-red/10 p-3 text-sm leading-relaxed text-red">
                {error}
              </p>
            )}
          </div>

          {view === "menu" && (
            <div className="mt-6 divide-y divide-border border-y border-border">
              <button
                type="button"
                disabled={pending || loadingPreference}
                onClick={() => mode === "mute" ? void clearSafetyPreference() : void setSafetyPreference("mute")}
                className="flex min-h-14 w-full items-center gap-3 px-1 text-left text-sm font-semibold text-foreground transition-colors hover:text-accent disabled:cursor-wait disabled:opacity-60"
              >
                <VolumeX className="h-5 w-5 text-foreground-secondary" aria-hidden="true" />
                <span>
                  {mode === "mute" ? `Unmute ${displayName}` : mode === "block" ? "Switch to mute" : `Mute ${displayName}`}
                  <span className="mt-0.5 block text-xs font-normal text-muted">Hide this citizen&apos;s posts from your experience.</span>
                </span>
              </button>

              <button
                type="button"
                disabled={pending || loadingPreference}
                onClick={() => mode === "block" ? void clearSafetyPreference() : setView("block-confirm")}
                className="flex min-h-14 w-full items-center gap-3 px-1 text-left text-sm font-semibold text-foreground transition-colors hover:text-red disabled:cursor-wait disabled:opacity-60"
              >
                <Ban className="h-5 w-5 text-foreground-secondary" aria-hidden="true" />
                <span>
                  {mode === "block" ? `Unblock ${displayName}` : `Block ${displayName}`}
                  <span className="mt-0.5 block text-xs font-normal text-muted">Create a firm boundary between you and this citizen.</span>
                </span>
              </button>

            </div>
          )}

          {view === "block-confirm" && (
            <div className="mt-6">
              <div className="rounded-xl border border-red/30 bg-red/10 p-4 text-sm leading-relaxed text-foreground-secondary">
                You will no longer see {displayName} in normal network discovery. You can undo this later from the same menu.
              </div>
              <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button type="button" onClick={() => setView("menu")} disabled={pending} className="button-secondary min-h-11 rounded-xl px-5 text-sm font-semibold disabled:opacity-60">
                  Cancel
                </button>
                <button type="button" onClick={() => void setSafetyPreference("block")} disabled={pending} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-red px-5 text-sm font-bold text-background transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-60">
                  {pending ? "Blocking…" : `Block ${displayName}`}
                </button>
              </div>
            </div>
          )}

        </div>
      </dialog>
    </>
  );
}
