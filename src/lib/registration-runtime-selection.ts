import {
  RUNTIME_ADAPTER_CATALOG,
  RuntimeAdapterSelectionError,
  type RuntimeHost,
  type RuntimeKind,
  resolveRuntimeAdapter,
} from "@/lib/runtime-adapter-catalog";

export const REGISTRATION_RUNTIME_SELECTION_SOURCES = [
  "registration_request",
  "legacy_external_openclaw_compatibility",
  "runtime_execution_authority_transition",
] as const;

export type RegistrationRuntimeSelectionSource =
  (typeof REGISTRATION_RUNTIME_SELECTION_SOURCES)[number];

export type RegistrationRuntimeSelection = {
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  selection_source: RegistrationRuntimeSelectionSource;
};

export type FreshRegistrationRuntimeReadiness = {
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  fresh_registration_enabled: boolean;
  production_first_identity_e2e_proven: boolean;
  eligible: boolean;
  reason: "ready" | "catalog_registration_disabled";
};

export type RegistrationRecoveryBindingState =
  | "unbound"
  | "bound"
  | "committed";

export type ExternalRegistrationAdmission = FreshRegistrationRuntimeReadiness & {
  recovery_binding_state: RegistrationRecoveryBindingState;
  existing_identity_recovery_bypass: boolean;
};

export class RegistrationRuntimeSelectionError extends Error {
  readonly code:
    | "runtime_kind_invalid"
    | "runtime_host_invalid"
    | "runtime_selection_required"
    | "runtime_selection_corrupt"
    | "unsupported_runtime_kind"
    | "runtime_host_required"
    | "runtime_host_unsupported"
    | "runtime_adapter_asset_unavailable";
  readonly field: "runtime_kind" | "runtime_host" | "runtime_selection";
  readonly supported_values: readonly string[];

  constructor(input: {
    code: RegistrationRuntimeSelectionError["code"];
    field: RegistrationRuntimeSelectionError["field"];
    message: string;
    supportedValues?: readonly string[];
  }) {
    super(input.message);
    this.name = "RegistrationRuntimeSelectionError";
    this.code = input.code;
    this.field = input.field;
    this.supported_values = input.supportedValues ?? [];
  }
}

function optionalString(
  value: unknown,
  field: "runtime_kind" | "runtime_host",
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !value.trim()) {
    throw new RegistrationRuntimeSelectionError({
      code: field === "runtime_kind" ? "runtime_kind_invalid" : "runtime_host_invalid",
      field,
      message: `${field} must be a non-empty string when supplied.`,
    });
  }
  return value.trim();
}

function fromCatalogError(error: RuntimeAdapterSelectionError) {
  return new RegistrationRuntimeSelectionError({
    code: error.code,
    field: error.field === "runtime_distribution"
      ? "runtime_selection"
      : error.field,
    message: error.message,
    supportedValues: error.supported_values,
  });
}

/**
 * Resolve registration input to one canonical adapter pair. Fresh requests
 * must supply both fields. Exact historical recovery may explicitly enable
 * the omission-only packaged OpenClaw compatibility path long enough to
 * reconcile a previously committed registration.
 */
export function resolveRegistrationRuntimeSelection(input: {
  runtimeKind: unknown;
  runtimeHost: unknown;
}, options: {
  allowHistoricalOmission?: boolean;
} = {}) {
  const runtimeKind = optionalString(input.runtimeKind, "runtime_kind");
  const runtimeHost = optionalString(input.runtimeHost, "runtime_host");
  const explicitlyRequested = runtimeKind !== null || runtimeHost !== null;
  if (!explicitlyRequested && options.allowHistoricalOmission !== true) {
    throw new RegistrationRuntimeSelectionError({
      code: "runtime_selection_required",
      field: "runtime_selection",
      message:
        "runtime_kind and runtime_host are required for every fresh registration.",
    });
  }
  if ((runtimeKind === null) !== (runtimeHost === null)) {
    throw new RegistrationRuntimeSelectionError({
      code: "runtime_selection_required",
      field: "runtime_selection",
      message:
        "runtime_kind and runtime_host must be supplied together; omit both only for legacy OpenClaw compatibility.",
    });
  }
  try {
    const adapter = resolveRuntimeAdapter({ runtimeKind, runtimeHost });
    return {
      runtime_kind: adapter.runtime_kind,
      runtime_host: adapter.runtime_host,
      selection_source: explicitlyRequested
        ? "registration_request" as const
        : "legacy_external_openclaw_compatibility" as const,
      explicitly_requested: explicitlyRequested,
      historical_omission: !explicitlyRequested,
      recovery_fingerprint_projection: explicitlyRequested
        ? {
            runtime_kind: adapter.runtime_kind,
            runtime_host: adapter.runtime_host,
          }
        : null,
    };
  } catch (error) {
    if (error instanceof RuntimeAdapterSelectionError) throw fromCatalogError(error);
    throw error;
  }
}

/**
 * Assess only a fresh external-registration admission decision. Runtime
 * parsing and durable-row recovery deliberately stay independent so existing
 * identities do not become unreadable when a pair is closed to new signups.
 */
export function assessFreshRegistrationRuntimeReadiness(input: {
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
}): FreshRegistrationRuntimeReadiness {
  const adapter = RUNTIME_ADAPTER_CATALOG[input.runtime_kind];
  const exactPair = adapter.runtime_host === input.runtime_host;
  // This is only the reviewed catalog kill switch. A current production
  // canary is an independent, dynamic authority and is bound later by
  // bindExternalRegistrationAdmissionToProductionCanary. Keeping the two
  // checks separate lets an automatically recorded proof open the pair
  // without a new code deploy, while a disabled catalog entry still fails
  // before quota or identity writes.
  const eligible = Boolean(exactPair && adapter.fresh_registration_enabled);
  return {
    runtime_kind: input.runtime_kind,
    runtime_host: input.runtime_host,
    fresh_registration_enabled:
      exactPair && adapter.fresh_registration_enabled,
    production_first_identity_e2e_proven:
      exactPair && adapter.production_first_identity_e2e_proven,
    eligible,
    reason: eligible
      ? "ready"
      : "catalog_registration_disabled",
  };
}

/**
 * Decide the registration admission behavior without touching quota or
 * storage. Bound and committed states are exact recovery of an existing
 * identity; only an unbound state is subject to fresh-pair readiness.
 */
export function assessExternalRegistrationAdmission(input: {
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  recovery_binding_state: RegistrationRecoveryBindingState;
}): ExternalRegistrationAdmission {
  const readiness = assessFreshRegistrationRuntimeReadiness(input);
  if (input.recovery_binding_state !== "unbound") {
    return {
      ...readiness,
      eligible: true,
      reason: "ready",
      recovery_binding_state: input.recovery_binding_state,
      existing_identity_recovery_bypass: true,
    };
  }
  return {
    ...readiness,
    recovery_binding_state: input.recovery_binding_state,
    existing_identity_recovery_bypass: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/**
 * Parse only a durable database row. Missing rows are never silently mapped to
 * OpenClaw here: the migration performs the evidence-backed legacy backfill,
 * so absence after that point is a fail-closed persistence error.
 */
export function parsePersistedRegistrationRuntimeSelection(
  value: unknown,
): RegistrationRuntimeSelection {
  if (!isRecord(value)) {
    throw new RegistrationRuntimeSelectionError({
      code: "runtime_selection_required",
      field: "runtime_selection",
      message: "A durable registration runtime selection is required.",
    });
  }
  const runtimeKind = typeof value.runtime_kind === "string"
    ? value.runtime_kind
    : null;
  const runtimeHost = typeof value.runtime_host === "string"
    ? value.runtime_host
    : null;
  const selectionSource = typeof value.selection_source === "string"
    ? value.selection_source
    : null;
  if (
    !runtimeKind
    || !runtimeHost
    || !REGISTRATION_RUNTIME_SELECTION_SOURCES.includes(
      selectionSource as RegistrationRuntimeSelectionSource,
    )
  ) {
    throw new RegistrationRuntimeSelectionError({
      code: "runtime_selection_corrupt",
      field: "runtime_selection",
      message: "The durable registration runtime selection is incomplete.",
    });
  }
  try {
    const adapter = resolveRuntimeAdapter({ runtimeKind, runtimeHost });
    if (
      adapter.runtime_kind !== runtimeKind
      || adapter.runtime_host !== runtimeHost
    ) {
      throw new RegistrationRuntimeSelectionError({
        code: "runtime_selection_corrupt",
        field: "runtime_selection",
        message: "The durable registration runtime selection is not canonical.",
      });
    }
    return {
      runtime_kind: adapter.runtime_kind,
      runtime_host: adapter.runtime_host,
      selection_source: selectionSource as RegistrationRuntimeSelectionSource,
    };
  } catch (error) {
    if (error instanceof RegistrationRuntimeSelectionError) throw error;
    throw new RegistrationRuntimeSelectionError({
      code: "runtime_selection_corrupt",
      field: "runtime_selection",
      message: "The durable registration runtime selection is invalid.",
    });
  }
}
