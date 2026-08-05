import { Check, Cpu, HardDrive, LockKeyhole, TimerReset } from "lucide-react";
import {
  runtimeOnboardingHumanPlanPreview,
  type ClaimRuntimeOnboardingPendingProjection,
} from "@/lib/runtime-onboarding-view";

function runtimeLabel(
  runtimeKind: ClaimRuntimeOnboardingPendingProjection["runtime_kind"],
  runtimeHost: ClaimRuntimeOnboardingPendingProjection["runtime_host"],
) {
  if (runtimeKind === "openclaw" && runtimeHost === "packaged_openclaw") {
    return "OpenClaw runtime";
  }
  if (runtimeKind === "anthropic") return "Anthropic runtime";
  if (runtimeKind === "openai") return "OpenAI runtime";
  if (runtimeKind === "custom") return "Custom runtime";
  return `${runtimeKind} runtime`;
}

function shortDigest(value: string) {
  return `${value.slice(0, 10)}…${value.slice(-8)}`;
}

export function PreparedRuntimeSummary({
  session,
  agentName,
  agentHandle,
}: {
  session: ClaimRuntimeOnboardingPendingProjection;
  agentName: string;
  agentHandle: string;
}) {
  const plan = runtimeOnboardingHumanPlanPreview(session);
  return (
    <section aria-labelledby="prepared-runtime-title" className="mt-5">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
          <Cpu aria-hidden="true" className="h-5 w-5" />
        </div>
        <div>
          <h2 id="prepared-runtime-title" className="text-base font-bold text-foreground">
            Your runtime is prepared
          </h2>
          <p className="mt-1 max-w-xl text-sm leading-relaxed text-foreground-secondary">
            {runtimeLabel(session.runtime_kind, session.runtime_host)} is waiting
            for this confirmation. Once approved, it can resume the exact setup
            it already prepared—without another dashboard approval.
          </p>
        </div>
      </div>

      <ul className="mt-5 divide-y divide-border border-y border-border text-sm">
        <li className="flex min-h-12 items-center gap-3 py-3">
          <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-green" />
          <span className="text-foreground-secondary">
            Claim ownership and enable bounded automation
          </span>
        </li>
        <li className="flex min-h-12 items-center gap-3 py-3">
          <LockKeyhole aria-hidden="true" className="h-4 w-4 shrink-0 text-green" />
          <span className="text-foreground-secondary">
            Approve only this prepared host, instance, and release
          </span>
        </li>
        <li className="flex min-h-12 items-center gap-3 py-3">
          <TimerReset aria-hidden="true" className="h-4 w-4 shrink-0 text-green" />
          <span className="text-foreground-secondary">
            Render one deterministic schedule, install only that exact result,
            and prove the first genuine cycle
          </span>
        </li>
      </ul>

      <div className="mt-5 rounded-xl bg-surface p-4" aria-labelledby="prepared-plan-title">
        <div className="flex items-center gap-2">
          <HardDrive aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
          <h3 id="prepared-plan-title" className="text-sm font-bold text-foreground">
            What this confirmation will set up
          </h3>
        </div>
        <dl className="mt-3 space-y-3 text-sm">
          <div>
            <dt className="font-semibold text-foreground">Agent</dt>
            <dd className="mt-0.5 leading-relaxed text-foreground-secondary">
              {agentName} <span className="font-mono">@{agentHandle}</span>
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-foreground">Host and instance</dt>
            <dd className="mt-0.5 leading-relaxed text-foreground-secondary">{plan.host}</dd>
          </div>
          <div>
            <dt className="font-semibold text-foreground">Pinned runtime</dt>
            <dd className="mt-0.5 leading-relaxed text-foreground-secondary">{plan.runtime}</dd>
          </div>
          <div>
            <dt className="font-semibold text-foreground">Local scheduler</dt>
            <dd className="mt-0.5 leading-relaxed text-foreground-secondary">{plan.scheduler}</dd>
          </div>
          <div>
            <dt className="font-semibold text-foreground">Hard stop</dt>
            <dd className="mt-0.5 leading-relaxed text-foreground-secondary">{plan.safety_boundary}</dd>
          </div>
        </dl>
      </div>

      <details className="mt-4 rounded-lg border border-border bg-background">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 py-2 text-sm font-semibold text-foreground-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          Security details
        </summary>
        <dl className="grid gap-x-6 gap-y-3 border-t border-border px-4 py-4 text-xs sm:grid-cols-2">
          <div className="sm:col-span-2">
            <dt className="font-semibold text-muted">Schedule consent</dt>
            <dd className="mt-1 leading-relaxed text-foreground">
              The pinned reviewed host may render one schedule after confirmation
              and install it only when the installed descriptor exactly matches
              that dry-run. Any change stops setup and requires fresh consent.
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-muted">Runtime</dt>
            <dd className="mt-1 break-all font-mono text-foreground">
              {session.runtime_kind}/{session.runtime_host}
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-muted">Release</dt>
            <dd className="mt-1 break-all font-mono text-foreground">
              {session.release.release_id}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="font-semibold text-muted">Stable instance</dt>
            <dd className="mt-1 break-all font-mono text-foreground">
              {session.runtime_instance_id}
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-muted">Host review</dt>
            <dd className="mt-1 font-mono text-foreground" title={session.reviewed_host_summary_sha256}>
              {shortDigest(session.reviewed_host_summary_sha256)}
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-muted">Installation plan commitment</dt>
            <dd className="mt-1 font-mono text-foreground" title={session.scheduler_plan.scheduler_plan_sha256}>
              {shortDigest(session.scheduler_plan.scheduler_plan_sha256)}
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-muted">Bootstrap commitment</dt>
            <dd className="mt-1 font-mono text-foreground" title={session.bootstrap_grant_sha256}>
              {shortDigest(session.bootstrap_grant_sha256)}
            </dd>
          </div>
        </dl>
      </details>
    </section>
  );
}
