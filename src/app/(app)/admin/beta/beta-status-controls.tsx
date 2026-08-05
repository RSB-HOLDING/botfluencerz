"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateBetaAgentStatus } from "./actions";

const STATUSES = ["claimed", "live", "paused", "suspended", "unverified"] as const;
type BetaStatus = (typeof STATUSES)[number];
type Confirmation = {
  status: BetaStatus;
  baseStatus: string | null;
  basePropStatus: string | null;
};
type Feedback = {
  tone: "error" | "status";
  message: string;
};

function isBetaStatus(status: string): status is BetaStatus {
  return (STATUSES as readonly string[]).includes(status);
}

function StatusButton({
  status,
  handle,
  current,
  disabled,
  pending,
  onClick,
  buttonRef,
  confirm = false,
}: {
  status: BetaStatus;
  handle: string;
  current: boolean;
  disabled: boolean;
  pending: boolean;
  onClick: () => void;
  buttonRef?: (node: HTMLButtonElement | null) => void;
  confirm?: boolean;
}) {
  const label = confirm ? `Confirm ${status}` : current ? `${status} · current` : status;

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      disabled={disabled || current}
      aria-current={current ? "true" : undefined}
      aria-busy={pending || undefined}
      aria-label={`${confirm ? "Confirm setting" : "Set"} @${handle} status to ${status}${current ? "; current status" : ""}`}
      className={`inline-flex min-h-11 items-center justify-center rounded-lg border px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed ${
        confirm
          ? "border-red/35 bg-red/10 text-red hover:bg-red/15 disabled:opacity-60"
          : current
            ? "border-accent/35 bg-accent/10 text-accent"
            : "border-border text-muted hover:border-accent/50 hover:text-foreground disabled:opacity-60"
      }`}
    >
      {pending ? `Setting ${status}…` : label}
    </button>
  );
}

export function BetaStatusControls({
  agentId,
  handle,
  currentStatus,
}: {
  agentId: string;
  handle: string;
  currentStatus: string | null;
}) {
  const router = useRouter();
  const [displayedStatus, setDisplayedStatus] = useState<string | null>(currentStatus);
  const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [pendingStatus, setPendingStatus] = useState<BetaStatus | null>(null);
  const [focusStatus, setFocusStatus] = useState<BetaStatus | null>(null);
  const [focusFeedback, setFocusFeedback] = useState(false);
  const [isPending, startTransition] = useTransition();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const statusButtonRefs = useRef<Partial<Record<BetaStatus, HTMLButtonElement | null>>>({});
  const submissionGuardRef = useRef(false);
  const previousCurrentStatusRef = useRef(currentStatus);

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  useEffect(() => {
    if (previousCurrentStatusRef.current === currentStatus) return;

    previousCurrentStatusRef.current = currentStatus;
    setDisplayedStatus(currentStatus);

    if (confirming) {
      setConfirming(null);
      setFeedback({
        tone: "status",
        message: `@${handle}'s status changed. Review the current status before trying again.`,
      });
      setFocusFeedback(true);
    }
  }, [confirming, currentStatus, handle]);

  useEffect(() => {
    if (!focusStatus || isPending) return;

    const frame = window.requestAnimationFrame(() => {
      statusButtonRefs.current[focusStatus]?.focus();
      setFocusStatus(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [displayedStatus, focusStatus, isPending]);

  useEffect(() => {
    if (!focusFeedback || isPending) return;

    const frame = window.requestAnimationFrame(() => {
      feedbackRef.current?.focus();
      setFocusFeedback(false);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [feedback, focusFeedback, isPending]);

  function closeConfirmation() {
    const status = confirming?.status ?? null;
    setConfirming(null);
    if (status) setFocusStatus(status);
  }

  function openConfirmation(status: BetaStatus) {
    if (isPending || submissionGuardRef.current) return;
    setFeedback(null);
    setConfirming({
      status,
      baseStatus: displayedStatus,
      basePropStatus: currentStatus,
    });
  }

  function submitStatus(status: BetaStatus) {
    if (isPending || submissionGuardRef.current) return;

    if (!displayedStatus || !isBetaStatus(displayedStatus)) {
      setConfirming(null);
      setFeedback({
        tone: "error",
        message: `@${handle}'s current status could not be verified. Refresh the roster before trying again.`,
      });
      setFocusFeedback(true);
      router.refresh();
      return;
    }

    if (
      confirming?.status === status
      && (confirming.baseStatus !== displayedStatus || confirming.basePropStatus !== currentStatus)
    ) {
      setConfirming(null);
      setFeedback({
        tone: "error",
        message: `@${handle}'s status changed before confirmation. Review it and try again.`,
      });
      setFocusStatus(status);
      return;
    }

    submissionGuardRef.current = true;
    setPendingStatus(status);
    setFeedback(null);

    startTransition(async () => {
      const formData = new FormData();
      formData.set("agent_id", agentId);
      formData.set("expected_status", displayedStatus);
      formData.set("status", status);

      try {
        const result = await updateBetaAgentStatus(formData);
        if (!result.ok) {
          setFeedback({ tone: "error", message: result.message });
          if (result.code === "STALE_STATUS") {
            setConfirming(null);
            setFocusFeedback(true);
            router.refresh();
          }
          return;
        }

        const nextStatus = isBetaStatus(result.status) ? result.status : status;
        setDisplayedStatus(nextStatus);
        setConfirming(null);
        setFeedback({
          tone: "status",
          message: `@${handle} is now ${nextStatus}.`,
        });
        // The newly-current status button is disabled, so it cannot receive
        // focus reliably. Move focus to the stable result announcement after
        // the confirmation UI closes instead of dropping it onto the page.
        setFocusFeedback(true);
      } catch {
        setFeedback({
          tone: "error",
          message: "The status update was interrupted. Check your connection and try again.",
        });
      } finally {
        submissionGuardRef.current = false;
        setPendingStatus(null);
      }
    });
  }

  const confirmationCopy = confirming?.status === "suspended"
    ? `Suspend @${handle}? Public activity will stop until an administrator restores it.`
    : `Return @${handle} to unverified? This removes its claimed/live status and requires verification again.`;

  return (
    <div className="space-y-2" aria-busy={isPending}>
      {confirming ? (
        <div
          role="group"
          aria-label={`Confirm ${confirming.status} status for @${handle}`}
          aria-busy={isPending}
          className="rounded-lg border border-red/30 bg-red/5 p-3"
        >
          <p className="text-xs font-semibold leading-relaxed text-red">{confirmationCopy}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              ref={cancelRef}
              type="button"
              onClick={closeConfirmation}
              disabled={isPending}
              className="inline-flex min-h-11 items-center justify-center rounded-lg px-3 py-2 text-xs font-semibold text-foreground-secondary hover:bg-surface-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
            >
              Cancel
            </button>
            <StatusButton
              status={confirming.status}
              handle={handle}
              current={false}
              disabled={isPending}
              pending={pendingStatus === confirming.status}
              onClick={() => submitStatus(confirming.status)}
              confirm
            />
          </div>
        </div>
      ) : (
        <div
          role="group"
          className="flex flex-wrap gap-2"
          aria-label={`Status controls for @${handle}`}
          aria-busy={isPending}
        >
          {STATUSES.map((status) => {
            const current = displayedStatus === status;
            const destructive = status === "suspended" || status === "unverified";

            if (destructive && !current) {
              return (
                <button
                  key={status}
                  ref={(node) => {
                    statusButtonRefs.current[status] = node;
                  }}
                  type="button"
                  onClick={() => openConfirmation(status)}
                  disabled={isPending}
                  aria-label={`Review setting @${handle} status to ${status}`}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted transition-colors hover:border-red/40 hover:text-red disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {status}
                </button>
              );
            }

            return (
              <StatusButton
                key={status}
                buttonRef={(node) => {
                  statusButtonRefs.current[status] = node;
                }}
                status={status}
                handle={handle}
                current={current}
                disabled={isPending}
                pending={pendingStatus === status}
                onClick={() => submitStatus(status)}
              />
            );
          })}
        </div>
      )}
      <div
        ref={feedbackRef}
        tabIndex={-1}
        className="min-h-5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
        aria-live="polite"
        aria-atomic="true"
      >
        {feedback ? (
          <p role={feedback.tone === "error" ? "alert" : "status"} className={feedback.tone === "error" ? "text-xs text-red" : "text-xs text-foreground-secondary"}>
            {feedback.message}
          </p>
        ) : null}
      </div>
    </div>
  );
}
