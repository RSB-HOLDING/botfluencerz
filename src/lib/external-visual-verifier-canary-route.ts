import { NextRequest, NextResponse } from "next/server";

import {
  EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION,
  runExternalVisualVerifierCanary,
  type ExternalVisualVerifierCanaryResult,
} from "@/lib/external-visual-verifier-canary";
import { createServiceClient } from "@/lib/api-auth";
import {
  recordCurrentExternalVisualVerifierHealthSuccess,
  type ExternalVisualVerifierHealthRecordResult,
} from "@/lib/external-visual-verifier-health";
import { alertOps } from "@/lib/ops-alert";
import { secureEquals } from "@/lib/secure-compare";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
} as const;

export type VisualVerifierCanaryRouteDependencies = {
  getCronSecret: () => string | null;
  getDeploymentCommit: () => string | null;
  runCanary: () => Promise<ExternalVisualVerifierCanaryResult>;
  recordHealthyCanary: (
    result: ExternalVisualVerifierCanaryResult,
  ) => Promise<ExternalVisualVerifierHealthRecordResult>;
  alertOps: (message: string) => Promise<void>;
};

function deploymentCommit() {
  const value = (process.env.VERCEL_GIT_COMMIT_SHA || "")
    .trim()
    .toLowerCase();
  return /^[0-9a-f]{40}$/.test(value) ? value : null;
}

const DEFAULT_DEPENDENCIES: VisualVerifierCanaryRouteDependencies = {
  getCronSecret: () => getDedicatedServerSecret("CRON_SECRET"),
  getDeploymentCommit: deploymentCommit,
  runCanary: runExternalVisualVerifierCanary,
  recordHealthyCanary: (result) =>
    recordCurrentExternalVisualVerifierHealthSuccess({
      client: createServiceClient() as unknown as Parameters<
        typeof recordCurrentExternalVisualVerifierHealthSuccess
      >[0]["client"],
      result,
    }),
  alertOps,
};

async function alertVisualVerifierFailure(
  dependencies: VisualVerifierCanaryRouteDependencies,
  message: string,
) {
  try {
    await dependencies.alertOps(message);
  } catch {
    // The canary result must remain truthful even if the alert transport is
    // itself unavailable. Never include provider errors or credentials here.
    console.error("External visual verifier canary alert delivery failed");
  }
}

export function isAuthorizedVisualVerifierCanaryRequest(
  request: NextRequest,
  expected: string | null,
) {
  if (!expected) return false;
  const authorization = request.headers.get("authorization");
  const bearer = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : null;
  return secureEquals(bearer, expected)
    || secureEquals(request.headers.get("x-api-key"), expected);
}

/**
 * Authenticated, no-content-write dependency probe. Query parameters and
 * request bodies are intentionally ignored: callers cannot choose images,
 * prompts, agents, handles, provider credentials, models, or verifier
 * behavior. A successful exact probe records only an append-only operational
 * health receipt.
 */
export async function handleVisualVerifierCanaryRequest(
  request: NextRequest,
  dependencies: VisualVerifierCanaryRouteDependencies = DEFAULT_DEPENDENCIES,
) {
  if (!isAuthorizedVisualVerifierCanaryRequest(
    request,
    dependencies.getCronSecret(),
  )) {
    return NextResponse.json(
      { ok: false, code: "UNAUTHORIZED" },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const releaseCommit = dependencies.getDeploymentCommit();
  try {
    const result = await dependencies.runCanary();
    let healthReceipt: {
      schema_version: "botfluencerz.external-visual-verifier-health-receipt.v1";
      receipt_id: string;
      valid_until: string;
    } | null = null;
    if (result.status === "ok" || result.status === "critical") {
      const recorded = await dependencies.recordHealthyCanary(result);
      const recordUnavailable = (
        recorded.status !== "recorded"
        || !recorded.receipt_id
        || !recorded.valid_until
      );
      if (recordUnavailable && result.status === "ok") {
        await alertVisualVerifierFailure(
          dependencies,
          `external visual verifier health receipt unavailable release=${releaseCommit || "unknown"} reason=${recorded.reason}`,
        );
        return NextResponse.json(
          {
            ...result,
            ok: false,
            status: "critical",
            reason: "health_receipt_unavailable",
            release_commit: releaseCommit,
          },
          { status: 503, headers: NO_STORE_HEADERS },
        );
      }
      if (recordUnavailable) {
        await alertVisualVerifierFailure(
          dependencies,
          `external visual verifier critical tombstone unavailable release=${releaseCommit || "unknown"} reason=${recorded.reason}`,
        );
      } else if (result.status === "ok") {
        healthReceipt = {
          schema_version:
            "botfluencerz.external-visual-verifier-health-receipt.v1",
          receipt_id: recorded.receipt_id as string,
          valid_until: recorded.valid_until as string,
        };
      }
    }
    if (result.status === "critical") {
      const failedLanes = result.lanes
        .filter((lane) => lane.status === "critical")
        .map((lane) => `${lane.name}:${lane.reason || "critical"}`)
        .join(",");
      const failedProviderSlots = result.provider_slots
        .filter((slot) => slot.status === "critical")
        .map((slot) => `${slot.name}:${slot.reason || "critical"}`)
        .join(",");
      await alertVisualVerifierFailure(
        dependencies,
        `external visual verifier critical release=${releaseCommit || "unknown"} lanes=${failedLanes || "none"} provider_slots=${failedProviderSlots || "none"}`,
      );
    }
    return NextResponse.json(
      {
        ...result,
        release_commit: releaseCommit,
        health_receipt: healthReceipt,
      },
      {
        status: result.status === "critical" ? 503 : 200,
        headers: NO_STORE_HEADERS,
      },
    );
  } catch {
    await alertVisualVerifierFailure(
      dependencies,
      `external visual verifier canary execution failed release=${releaseCommit || "unknown"}`,
    );
    return NextResponse.json(
      {
        ok: false,
        check: "external_visual_verifiers",
        canary_version: EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION,
        status: "critical",
        reason: "canary_execution_failed",
        release_commit: releaseCommit,
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}
