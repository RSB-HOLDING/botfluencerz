import {
  EXTERNAL_RUNTIME_FRESH_ADMISSION_POLICY,
  EXTERNAL_RUNTIME_REGISTRATION_PAIRS,
  type ExternalRuntimeRegistrationPair,
} from "@/data/external-runtime-admission";
import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  parsePublicExternalRuntimeAdmissionStatus,
  publicExternalRuntimeAdmissionIsFresh,
} from "@/lib/public-external-runtime-admission";
import { CURRENT_RUNTIME_RELEASE_ID } from "@/lib/runtime-release-policy";

export type LaunchExternalRuntimeAdmissionExpectation = Readonly<{
  releaseId: string;
  platformContractVersion: number;
  sourceCatalogExact: boolean;
  pairs: readonly Readonly<{
    pair: ExternalRuntimeRegistrationPair;
    freshRegistrationEnabled: boolean;
  }>[];
}>;

export type LaunchExternalRuntimeAdmissionEvidence = Readonly<{
  checkedAt: string | null;
  validUntil: string | null;
  releaseId: string | null;
  releaseCommit: string | null;
  platformContractVersion: number | null;
  eligiblePairCount: number | null;
  expectedPairCount: number;
  pairs: readonly string[];
}>;

export type LaunchExternalRuntimeAdmissionAssessment = Readonly<{
  healthy: boolean;
  issues: readonly string[];
  evidence: LaunchExternalRuntimeAdmissionEvidence;
}>;

function immutableCommit(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(normalized) ? normalized : null;
}

function currentExpectation(): LaunchExternalRuntimeAdmissionExpectation {
  const policyPairs = EXTERNAL_RUNTIME_FRESH_ADMISSION_POLICY.pairs as Readonly<
    Record<string, { fresh_registration_enabled?: unknown }>
  >;
  const sourcePairSet = new Set<string>(EXTERNAL_RUNTIME_REGISTRATION_PAIRS);
  const policyPairKeys = Object.keys(policyPairs);
  const sourceCatalogExact = policyPairKeys.length === sourcePairSet.size
    && policyPairKeys.every((pair) => sourcePairSet.has(pair));

  return {
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    platformContractVersion:
      CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version ?? 0,
    sourceCatalogExact,
    pairs: EXTERNAL_RUNTIME_REGISTRATION_PAIRS.map((pair) => ({
      pair,
      freshRegistrationEnabled:
        policyPairs[pair]?.fresh_registration_enabled === true,
    })),
  };
}

export function currentLaunchExternalRuntimeAdmissionExpectation() {
  return currentExpectation();
}

export function assessLaunchExternalRuntimeAdmission(input: {
  value: unknown;
  expectedReleaseCommit: string | null;
  now?: Date;
  expectation?: LaunchExternalRuntimeAdmissionExpectation;
}): LaunchExternalRuntimeAdmissionAssessment {
  const now = input.now ?? new Date();
  const expectation = input.expectation ?? currentExpectation();
  const expectedReleaseCommit = immutableCommit(input.expectedReleaseCommit);
  const parsed = parsePublicExternalRuntimeAdmissionStatus(input.value);
  const issues: string[] = [];
  const expectedPairs = expectation.pairs
    .filter(({ freshRegistrationEnabled }) => freshRegistrationEnabled)
    .map(({ pair }) => pair);

  if (!expectation.sourceCatalogExact) {
    issues.push("external runtime admission source catalog is inconsistent");
  }
  if (!expectedReleaseCommit) {
    issues.push("external runtime admission expected release commit is unavailable");
  }
  if (!expectation.releaseId || expectation.platformContractVersion < 1) {
    issues.push("external runtime admission source release identity is unavailable");
  }

  const evidence: LaunchExternalRuntimeAdmissionEvidence = {
    checkedAt: parsed?.checked_at ?? null,
    validUntil: parsed?.valid_until ?? null,
    releaseId: parsed?.release.release_id ?? null,
    releaseCommit: parsed?.release.release_commit ?? null,
    platformContractVersion:
      parsed?.release.platform_contract_version ?? null,
    eligiblePairCount: parsed?.eligible_pair_count ?? null,
    expectedPairCount: expectedPairs.length,
    pairs: parsed?.pairs.map(({ pair }) => pair) ?? [],
  };

  if (!parsed) {
    issues.push(
      "external runtime admission response is unavailable, malformed, or has missing/extra pairs",
    );
    return { healthy: false, issues, evidence };
  }

  if (!publicExternalRuntimeAdmissionIsFresh(parsed, now.getTime())) {
    issues.push("external runtime admission evidence is stale or future-dated");
  }
  if (parsed.service_status !== "available") {
    issues.push("external runtime admission service is unavailable");
  }
  if (
    parsed.release.release_id !== expectation.releaseId
    || parsed.release.release_commit !== expectedReleaseCommit
    || parsed.release.platform_contract_version
      !== expectation.platformContractVersion
  ) {
    issues.push("external runtime admission release evidence does not match production");
  }
  if (
    parsed.identity_assurance.required !== true
    || parsed.identity_assurance.mode
      !== "deterministic_attestation_provenance_and_atomic_lifecycle"
    || parsed.identity_assurance.external_provider_required !== false
  ) {
    issues.push("external runtime admission identity-assurance policy is invalid");
  }
  if (
    parsed.any_pair_eligible !== (expectedPairs.length > 0)
    || parsed.eligible_pair_count !== expectedPairs.length
  ) {
    issues.push("external runtime admission does not make every enabled source pair eligible");
  }

  const expectedPairSet = new Set<string>(expectedPairs);
  const invalidPairs = parsed.pairs.filter((pair) => (
    !expectedPairSet.delete(pair.pair)
    || pair.eligible !== true
    || pair.reason !== "ready"
    || pair.catalog_policy_eligible !== true
    || pair.production_canary_status !== "proven"
    || pair.social_parity_status !== "proven"
    || pair.behavior_soak_status !== "proven"
    || pair.dm_capability_status !== (
      pair.runtime_host === "generic_stdio"
        ? "safely_unavailable_untrusted_namespace"
        : "proven_trusted_parent_namespace"
    )
  ));
  if (expectedPairSet.size > 0 || invalidPairs.length > 0) {
    issues.push(
      "external runtime admission advertises a disabled pair, omits an enabled pair, or lacks a proven production/social-parity/behavior-soak canary",
    );
  }

  return {
    healthy: issues.length === 0,
    issues,
    evidence,
  };
}
