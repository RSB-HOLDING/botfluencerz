import {
  bindExternalRegistrationAdmissionToProductionCanary,
  readCurrentExternalRuntimeProductionCanary,
  unqueriedExternalRuntimeProductionCanary,
  type CurrentExternalRuntimeProductionCanary,
  type EvidenceBoundExternalRegistrationAdmission,
  type ExternalRuntimeProductionCanaryClient,
} from "@/lib/external-runtime-production-canary";
import {
  assessExternalRegistrationAdmission,
  type ExternalRegistrationAdmission,
} from "@/lib/registration-runtime-selection";
import type {
  PublicExternalRuntimeAdmissionReason,
} from "@/lib/public-external-runtime-admission";
import type { RuntimeHost, RuntimeKind } from "@/lib/runtime-adapter-catalog";

export type LiveExternalRuntimeAdmission = Readonly<{
  eligible: boolean;
  reason: PublicExternalRuntimeAdmissionReason;
  retryable: boolean;
  catalog_admission: ExternalRegistrationAdmission;
  runtime_admission: EvidenceBoundExternalRegistrationAdmission;
  production_canary: CurrentExternalRuntimeProductionCanary;
}>;

type LiveAdmissionEnvironment = NodeJS.ProcessEnv & {
  VERCEL_GIT_COMMIT_SHA?: string;
};

/**
 * One shared fresh-registration decision for the registration mutation and
 * the public status endpoint. Fresh registration is provider-free: exact
 * catalog policy and current pair canary evidence are the only live external
 * dependencies. Identity assurance remains enforced by deterministic media,
 * attestation, provenance, and atomic lifecycle gates on the write paths.
 */
export function resolveLiveExternalRuntimeAdmission(input: {
  catalog_admission: ExternalRegistrationAdmission;
  production_canary: CurrentExternalRuntimeProductionCanary;
}): LiveExternalRuntimeAdmission {
  const runtimeAdmission = bindExternalRegistrationAdmissionToProductionCanary({
    catalog_admission: input.catalog_admission,
    production_canary: input.production_canary,
  });
  if (input.catalog_admission.existing_identity_recovery_bypass) {
    return {
      eligible: true,
      reason: "ready",
      retryable: false,
      catalog_admission: input.catalog_admission,
      runtime_admission: runtimeAdmission,
      production_canary: input.production_canary,
    };
  }
  if (!input.catalog_admission.eligible) {
    return {
      eligible: false,
      reason: "catalog_registration_disabled",
      retryable: false,
      catalog_admission: input.catalog_admission,
      runtime_admission: runtimeAdmission,
      production_canary: input.production_canary,
    };
  }
  if (!runtimeAdmission.eligible) {
    const unavailable =
      runtimeAdmission.production_canary_evidence_status === "unavailable";
    return {
      eligible: false,
      reason: unavailable
        ? "production_canary_evidence_unavailable"
        : "production_canary_evidence_not_proven",
      retryable: unavailable,
      catalog_admission: input.catalog_admission,
      runtime_admission: runtimeAdmission,
      production_canary: input.production_canary,
    };
  }
  return {
    eligible: true,
    reason: "ready",
    retryable: false,
    catalog_admission: input.catalog_admission,
    runtime_admission: runtimeAdmission,
    production_canary: input.production_canary,
  };
}

export async function readLiveExternalRuntimeAdmission(input: {
  client: ExternalRuntimeProductionCanaryClient;
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  env?: LiveAdmissionEnvironment;
}): Promise<LiveExternalRuntimeAdmission> {
  const catalogAdmission = assessExternalRegistrationAdmission({
    runtime_kind: input.runtime_kind,
    runtime_host: input.runtime_host,
    recovery_binding_state: "unbound",
  });
  if (!catalogAdmission.eligible) {
    return resolveLiveExternalRuntimeAdmission({
      catalog_admission: catalogAdmission,
      production_canary: unqueriedExternalRuntimeProductionCanary(
        "catalog_policy_not_ready",
      ),
    });
  }
  const productionCanary = await readCurrentExternalRuntimeProductionCanary({
    client: input.client,
    runtime_kind: input.runtime_kind,
    runtime_host: input.runtime_host,
    env: input.env,
  });
  return resolveLiveExternalRuntimeAdmission({
    catalog_admission: catalogAdmission,
    production_canary: productionCanary,
  });
}
