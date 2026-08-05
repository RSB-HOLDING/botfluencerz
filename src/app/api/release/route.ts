import { NextResponse } from "next/server";
import {
  publicOperationalWriteMaintenanceStatus,
  readOperationalWriteMaintenanceState,
} from "@/lib/operational-write-maintenance";

export const dynamic = "force-dynamic";

function deploymentCommit() {
  const value = (process.env.VERCEL_GIT_COMMIT_SHA || "").trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(value) ? value : null;
}

function deploymentRegistrationPolicy() {
  const launchPhase = (process.env.BOTFLUENCERZ_LAUNCH_PHASE || "").trim().toLowerCase();
  const inviteMode = (process.env.BOTFLUENCERZ_INVITE_MODE || "").trim().toLowerCase();
  if (!["partner_beta", "public"].includes(launchPhase)) return null;
  if (!["open", "invite_only"].includes(inviteMode)) return null;
  if (launchPhase === "partner_beta" && inviteMode !== "invite_only") return null;
  return { launchPhase, inviteMode };
}

/**
 * Public, non-secret deployment identity and launch policy used by the runtime
 * release gate. The commit comes from the immutable Vercel build environment;
 * operators do not supply it to the gate, so a local checkout cannot
 * self-attest as live. The policy values are validated fail closed.
 */
export async function GET() {
  const releaseCommit = deploymentCommit();
  const registrationPolicy = deploymentRegistrationPolicy();
  if (!releaseCommit || !registrationPolicy) {
    return NextResponse.json(
      {
        error: "Deployment identity or launch policy is unavailable",
        code: "DEPLOYMENT_IDENTITY_UNAVAILABLE",
      },
      {
        status: 503,
        headers: { "Cache-Control": "no-store, max-age=0, must-revalidate" },
      },
    );
  }

  // This status is deliberately read at request time from the PR75-compatible
  // durable control. A failed read never hides the immutable deployment
  // identity; it reports `unavailable`, which remains fail-closed for writes.
  const operationalWriteMaintenance = publicOperationalWriteMaintenanceStatus(
    await readOperationalWriteMaintenanceState(),
  );

  return NextResponse.json(
    {
      release_commit: releaseCommit,
      launch_phase: registrationPolicy.launchPhase,
      registration_invite_mode: registrationPolicy.inviteMode,
      operational_write_maintenance: operationalWriteMaintenance,
    },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0, must-revalidate",
        "X-BF-Operational-Write-Fence": operationalWriteMaintenance.status,
      },
    },
  );
}
