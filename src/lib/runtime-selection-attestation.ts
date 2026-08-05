import {
  parsePersistedRegistrationRuntimeSelection,
  type RegistrationRuntimeSelection,
} from "@/lib/registration-runtime-selection";
import {
  resolveRuntimeAdapter,
  type RuntimeHost,
  type RuntimeKind,
} from "@/lib/runtime-adapter-catalog";

export type RuntimeSelectionAttestation = {
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
};

export class RuntimeSelectionAttestationError extends Error {
  readonly code:
    | "runtime_selection_attestation_invalid"
    | "runtime_selection_attestation_mismatch";

  constructor(
    code: RuntimeSelectionAttestationError["code"],
    message: string,
  ) {
    super(message);
    this.name = "RuntimeSelectionAttestationError";
    this.code = code;
  }
}

function strictReportedSelection(value: unknown): RuntimeSelectionAttestation {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RuntimeSelectionAttestationError(
      "runtime_selection_attestation_invalid",
      "runtime_kind and runtime_host attestation is required.",
    );
  }
  const source = value as Record<string, unknown>;
  const runtimeKind = source.runtime_kind;
  const runtimeHost = source.runtime_host;
  if (
    typeof runtimeKind !== "string"
    || runtimeKind.length === 0
    || runtimeKind !== runtimeKind.trim()
    || runtimeKind !== runtimeKind.toLowerCase()
    || typeof runtimeHost !== "string"
    || runtimeHost.length === 0
    || runtimeHost !== runtimeHost.trim()
    || runtimeHost !== runtimeHost.toLowerCase()
  ) {
    throw new RuntimeSelectionAttestationError(
      "runtime_selection_attestation_invalid",
      "runtime_kind and runtime_host must be exact canonical values.",
    );
  }

  try {
    const adapter = resolveRuntimeAdapter({ runtimeKind, runtimeHost });
    if (
      adapter.runtime_kind !== runtimeKind
      || adapter.runtime_host !== runtimeHost
    ) {
      throw new Error("noncanonical runtime selection");
    }
    return {
      runtime_kind: adapter.runtime_kind,
      runtime_host: adapter.runtime_host,
    };
  } catch {
    throw new RuntimeSelectionAttestationError(
      "runtime_selection_attestation_invalid",
      "runtime_kind and runtime_host do not identify a canonical adapter pair.",
    );
  }
}

/**
 * Verify host-reported adapter identity against the immutable registration
 * selection. Aliases are accepted at registration but never as attestation.
 */
export function verifyRuntimeSelectionAttestation(input: {
  reported: unknown;
  persisted: unknown;
}): RuntimeSelectionAttestation & {
  selection_source: RegistrationRuntimeSelection["selection_source"];
} {
  const reported = strictReportedSelection(input.reported);
  const persisted = parsePersistedRegistrationRuntimeSelection(input.persisted);
  if (
    reported.runtime_kind !== persisted.runtime_kind
    || reported.runtime_host !== persisted.runtime_host
  ) {
    throw new RuntimeSelectionAttestationError(
      "runtime_selection_attestation_mismatch",
      "The reported runtime adapter does not match registration.",
    );
  }
  return persisted;
}
