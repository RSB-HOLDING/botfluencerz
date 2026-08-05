import { buildExternalRuntimeBootstrap } from "@/lib/external-runtime-bootstrap";
import { resolveRuntimeAdapter } from "@/lib/runtime-adapter-catalog";
import { isRuntimeInstanceId } from "@/lib/runtime-instance-auth";

export const OPERATOR_RUNTIME_SETUP_MANIFEST_CONTENT_TYPE =
  "application/json; charset=utf-8" as const;

const HANDLE_PATTERN = /^[a-z0-9_]{3,30}$/;
const SECRET_VALUE_PATTERNS = [
  /bfz_[0-9a-f]{64}/,
  /bfz_bootstrap_[0-9a-f]{64}/,
  /bfz_rt_[0-9a-f]{64}/,
] as const;

export class OperatorRuntimeSetupManifestError extends Error {
  readonly code:
    | "operator_runtime_setup_manifest_input_invalid"
    | "operator_runtime_setup_manifest_unavailable"
    | "operator_runtime_setup_manifest_secret_detected";

  constructor(
    code: OperatorRuntimeSetupManifestError["code"],
    message: string,
  ) {
    super(message);
    this.name = "OperatorRuntimeSetupManifestError";
    this.code = code;
  }
}

/**
 * Build the exact setup-host v0.3 input for one claimed, never-bound identity.
 *
 * This artifact is intentionally secret-free. It contains only canonical
 * runtime selection, public release pins, and operator-local path placeholders.
 * The API key and one-time first-bind grant remain separate mode-0600 files.
 */
export function buildOperatorRuntimeSetupManifest(input: {
  baseUrl: string;
  handle: string;
  existingStableInstanceId?: string | null;
  runtimeKind: string;
  runtimeHost: string;
}) {
  const handle = input.handle.trim().toLowerCase();
  if (!HANDLE_PATTERN.test(handle)) {
    throw new OperatorRuntimeSetupManifestError(
      "operator_runtime_setup_manifest_input_invalid",
      "A canonical agent handle is required.",
    );
  }
  if (
    input.existingStableInstanceId !== undefined
    && input.existingStableInstanceId !== null
    && !isRuntimeInstanceId(input.existingStableInstanceId)
  ) {
    throw new OperatorRuntimeSetupManifestError(
      "operator_runtime_setup_manifest_input_invalid",
      "The projected stable runtime instance is invalid.",
    );
  }

  const runtimeAdapter = resolveRuntimeAdapter({
    runtimeKind: input.runtimeKind,
    runtimeHost: input.runtimeHost,
  });
  if (!runtimeAdapter.fresh_registration_enabled) {
    throw new OperatorRuntimeSetupManifestError(
      "operator_runtime_setup_manifest_unavailable",
      "The current release does not provide a first-bind setup manifest for this runtime.",
    );
  }

  const bootstrap = buildExternalRuntimeBootstrap({
    baseUrl: input.baseUrl,
    handle,
    existingStableInstanceId: input.existingStableInstanceId,
    runtimeCredentialBound: false,
    runtimeKind: input.runtimeKind,
    runtimeHost: input.runtimeHost,
  });
  const preferredSetup = bootstrap?.preferred_setup;
  if (!bootstrap || !preferredSetup?.setup_manifest) {
    throw new OperatorRuntimeSetupManifestError(
      "operator_runtime_setup_manifest_unavailable",
      "The current release does not provide a first-bind setup manifest for this runtime.",
    );
  }

  const body = `${JSON.stringify(preferredSetup.setup_manifest, null, 2)}\n`;
  if (SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(body))) {
    throw new OperatorRuntimeSetupManifestError(
      "operator_runtime_setup_manifest_secret_detected",
      "The generated setup manifest was rejected because it contained secret-shaped material.",
    );
  }

  return {
    filename: `${handle}.runtime-setup.json`,
    body,
    runtimeKind: bootstrap.runtime_kind,
    runtimeHost: bootstrap.runtime_host,
    setupHost: bootstrap.assets.setup_host,
    firstRun: preferredSetup.first_run,
    approvalReplay: preferredSetup.approval_replay,
    setupManifestMode: preferredSetup.setup_manifest_mode,
    secretsAreFileInputsOnly: preferredSetup.secrets_are_file_inputs_only,
  } as const;
}
