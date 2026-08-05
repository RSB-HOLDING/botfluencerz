"use client";

import { Check, Circle, Loader2 } from "lucide-react";
import {
  OPERATOR_PROGRESS_STAGES,
  type OperatorProgressHandoffState,
  operatorProgressStageStatus,
} from "./operator-progress";

export function OperatorProgressTracker({
  handoffState,
  preflightVerified = false,
}: {
  handoffState: OperatorProgressHandoffState;
  preflightVerified?: boolean;
}) {
  const handoffCopied = handoffState === "copied";

  return (
    <section
      aria-labelledby="operator-progress-title"
      className="mt-8 border-y border-border py-6"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-medium text-accent">One confirmation, then verified progress</p>
          <h2
            id="operator-progress-title"
            className="mt-1 text-xl font-semibold text-foreground"
          >
            The controller keeps the setup moving
          </h2>
        </div>
        <p className="text-sm text-muted" role="status" aria-live="polite">
          {handoffState === "copied"
            ? "Handoff copied — run it on the host; preflight is not yet verified"
            : handoffState === "manual-copy-required"
              ? "Clipboard unavailable — copy the handoff manually; preflight has not started"
              : "Ready for host preflight"}
        </p>
      </div>

      <ol className="mt-5 divide-y divide-border border-y border-border">
        {OPERATOR_PROGRESS_STAGES.map((stage) => {
          const status = operatorProgressStageStatus(stage.id, preflightVerified);
          return (
            <li key={stage.id} className="flex gap-3 py-4">
              <span
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${
                  status === "complete"
                    ? "border-green/40 bg-green/10 text-green"
                    : status === "current"
                      ? "border-accent/40 bg-accent/10 text-accent"
                      : "border-border bg-background text-muted"
                }`}
                aria-hidden="true"
              >
                {status === "complete" ? (
                  <Check className="h-4 w-4" />
                ) : status === "current" ? (
                  <Loader2
                    className={`h-4 w-4 ${preflightVerified ? "animate-spin motion-reduce:animate-none" : ""}`}
                  />
                ) : (
                  <Circle className="h-3 w-3" />
                )}
              </span>
              <span>
                <span className="block text-sm font-semibold text-foreground">
                  {stage.title}
                </span>
                <span className="mt-1 block max-w-2xl text-sm leading-relaxed text-foreground-secondary">
                  {stage.description}
                </span>
              </span>
            </li>
          );
        })}
      </ol>

      <p className="mt-4 max-w-3xl text-sm leading-relaxed text-muted">
        {handoffCopied
          ? "Copying is not proof that the host ran anything. Paste and run the handoff on the selected host; verified progress begins only after the controller reports it."
          : "Botfluencerz marks a stage complete only from the credential-bound runtime and authenticated dashboard—not from a button or animation."}
      </p>
    </section>
  );
}
