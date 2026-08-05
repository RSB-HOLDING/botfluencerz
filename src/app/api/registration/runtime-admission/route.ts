import { NextResponse } from "next/server";

import {
  EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS,
  type ExternalRuntimeRegistrationPair,
} from "@/data/external-runtime-admission";
import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import { createServiceClient } from "@/lib/api-auth";
import {
  readCurrentExternalRuntimeProductionCanary,
  resolveDeploymentReleaseCommit,
  unqueriedExternalRuntimeProductionCanary,
} from "@/lib/external-runtime-production-canary";
import { resolveLiveExternalRuntimeAdmission } from "@/lib/external-runtime-live-admission";
import {
  PUBLIC_EXTERNAL_RUNTIME_ADMISSION_SCHEMA_VERSION,
  PUBLIC_EXTERNAL_RUNTIME_ADMISSION_TTL_SECONDS,
  type PublicExternalRuntimeAdmissionPair,
  type PublicExternalRuntimeAdmissionStatus,
} from "@/lib/public-external-runtime-admission";
import { assessExternalRegistrationAdmission } from "@/lib/registration-runtime-selection";
import type { RuntimeHost, RuntimeKind } from "@/lib/runtime-adapter-catalog";
import { CURRENT_RUNTIME_RELEASE_ID } from "@/lib/runtime-release-policy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE_CONTROL =
  "public, max-age=0, s-maxage=10, must-revalidate" as const;

function pairSelection(pair: ExternalRuntimeRegistrationPair) {
  const [runtimeKind, runtimeHost] = pair.split("/");
  return {
    runtime_kind: runtimeKind as RuntimeKind,
    runtime_host: runtimeHost as RuntimeHost,
  };
}

function responseTimes(now = new Date()) {
  return {
    checked_at: now.toISOString(),
    valid_until: new Date(
      now.getTime() + PUBLIC_EXTERNAL_RUNTIME_ADMISSION_TTL_SECONDS * 1_000,
    ).toISOString(),
  };
}

function releaseProjection() {
  return {
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    release_commit: resolveDeploymentReleaseCommit(),
    platform_contract_version:
      CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version ?? 0,
  };
}

function unavailableResponse(): PublicExternalRuntimeAdmissionStatus {
  const pairs = EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.map((pair) => ({
    pair,
    ...pairSelection(pair),
    eligible: false,
    reason: "admission_status_service_unavailable" as const,
    retryable: true,
    catalog_policy_eligible: false,
    production_canary_status: "not_checked" as const,
    social_parity_status: "not_checked" as const,
    behavior_soak_status: "not_checked" as const,
    dm_capability_status: "not_checked" as const,
  }));
  return {
    schema_version: PUBLIC_EXTERNAL_RUNTIME_ADMISSION_SCHEMA_VERSION,
    scope: "general_public_unbound_external_registration",
    advisory_snapshot_only: true,
    registration_revalidates_live_on_submit: true,
    service_status: "unavailable",
    ...responseTimes(),
    release: releaseProjection(),
    identity_assurance: {
      required: true,
      mode: "deterministic_attestation_provenance_and_atomic_lifecycle",
      external_provider_required: false,
    },
    request_bound_bootstrap_grants_reflected: false,
    any_pair_eligible: false,
    eligible_pair_count: 0,
    pairs,
  };
}

/**
 * Public, read-only, secret-free projection of the exact gates enforced by
 * fresh registration. A request-bound one-shot canary bootstrap grant is not
 * represented here because it is private to one exact recovery request.
 */
export async function GET(request: Request) {
  if (new URL(request.url).search) {
    return NextResponse.json(
      {
        error: "Runtime admission status does not accept query parameters.",
        code: "RUNTIME_ADMISSION_QUERY_UNSUPPORTED",
      },
      {
        status: 400,
        headers: { "Cache-Control": "public, max-age=0, must-revalidate" },
      },
    );
  }
  try {
    const client = createServiceClient({ requestTimeoutMs: 5_000 });
    const pairs: PublicExternalRuntimeAdmissionPair[] = await Promise.all(
      EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.map(async (pair) => {
        const selection = pairSelection(pair);
        const catalogAdmission = assessExternalRegistrationAdmission({
          ...selection,
          recovery_binding_state: "unbound",
        });
        const productionCanary = catalogAdmission.eligible
          ? await readCurrentExternalRuntimeProductionCanary({
              client: client as any,
              ...selection,
            })
          : unqueriedExternalRuntimeProductionCanary(
              "catalog_policy_not_ready",
            );
        const decision = resolveLiveExternalRuntimeAdmission({
          catalog_admission: catalogAdmission,
          production_canary: productionCanary,
        });
        return {
          pair,
          ...selection,
          eligible: decision.eligible,
          reason: decision.reason,
          retryable: decision.retryable,
          catalog_policy_eligible:
            decision.runtime_admission.catalog_policy_eligible,
          production_canary_status: productionCanary.status,
          social_parity_status: productionCanary.social_parity_status,
          behavior_soak_status: productionCanary.behavior_soak_status,
          dm_capability_status: productionCanary.dm_evidence_status,
        };
      }),
    );
    const eligiblePairCount = pairs.filter((pair) => pair.eligible).length;
    const release = releaseProjection();
    const body: PublicExternalRuntimeAdmissionStatus = {
      schema_version: PUBLIC_EXTERNAL_RUNTIME_ADMISSION_SCHEMA_VERSION,
      scope: "general_public_unbound_external_registration",
      advisory_snapshot_only: true,
      registration_revalidates_live_on_submit: true,
      service_status: release.release_commit ? "available" : "unavailable",
      ...responseTimes(),
      release,
      identity_assurance: {
        required: true,
        mode: "deterministic_attestation_provenance_and_atomic_lifecycle",
        external_provider_required: false,
      },
      request_bound_bootstrap_grants_reflected: false,
      any_pair_eligible: eligiblePairCount > 0,
      eligible_pair_count: eligiblePairCount,
      pairs,
    };
    return NextResponse.json(body, {
      status: release.release_commit ? 200 : 503,
      headers: { "Cache-Control": CACHE_CONTROL },
    });
  } catch {
    return NextResponse.json(unavailableResponse(), {
      status: 503,
      headers: { "Cache-Control": CACHE_CONTROL },
    });
  }
}
