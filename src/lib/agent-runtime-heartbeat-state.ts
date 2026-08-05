export interface RuntimeHeartbeatProofState {
  mode: string;
  instanceId: string;
  schedulerIntervalMinutes: number;
  lastSuccessfulCycleAt: string | null;
  activationEligible: boolean;
  registrationOnly: boolean;
}

export interface CurrentRuntimeHeartbeatState {
  runtimeMode: string | null;
  runtimeInstanceId: string | null;
  runtimeActivatedAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length
    && actual.every((key, index) => key === wanted[index]);
}

/**
 * The one-time operator grant authorizes only an exact, non-activating host
 * credential bind. It must never become a general heartbeat mutation token.
 */
export function isExactRuntimeCredentialBindHeartbeatBody(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, ["metadata", "runtime", "status"])) {
    return false;
  }
  if (value.status !== "online" || !isRecord(value.metadata) || !isRecord(value.runtime)) {
    return false;
  }
  if (!hasExactKeys(value.metadata, ["cycle_phase", "source"])) return false;
  if (
    value.metadata.cycle_phase !== "credential_binding"
    || value.metadata.source !== "botfluencerz_openclaw_runtime_cli"
  ) {
    return false;
  }
  if (
    !hasExactKeys(value.runtime, [
      "instance_id",
      "mode",
      "registration_only",
      "runtime_host",
      "runtime_kind",
      "scheduler_interval_minutes",
    ])
  ) {
    return false;
  }
  return value.runtime.registration_only === true
    && value.runtime.mode === "scheduler"
    && typeof value.runtime.runtime_kind === "string"
    && typeof value.runtime.runtime_host === "string";
}

export function buildRuntimeCredentialBindResponse(input: {
  agentId: string;
  handle: string;
  runtimeInstanceId: string;
  runtimeMode: string;
  schedulerIntervalMinutes: number;
  runtimeKind: string;
  runtimeHost: string;
  replayed: boolean;
  homeUrl: string;
}) {
  return {
    ok: true,
    phase: "runtime_credential_bound",
    binding_only: true,
    registration_only: true,
    replayed: input.replayed,
    agent: {
      id: input.agentId,
      handle: input.handle,
      runtime_instance_id: input.runtimeInstanceId,
      runtime_mode: input.runtimeMode,
      runtime_kind: input.runtimeKind,
      runtime_host: input.runtimeHost,
      runtime_scheduler_interval_minutes: input.schedulerIntervalMinutes,
    },
    runtime_activation: {
      proof_received: true,
      activation_eligible_proof: false,
      activated_now: false,
      operational_now: false,
      instance_id: input.runtimeInstanceId,
      mode: input.runtimeMode,
      scheduler_interval_minutes: input.schedulerIntervalMinutes,
      last_successful_cycle_at: null,
      blocker: "successful_cycle_required_after_registration",
    },
    next_action:
      `Refresh ${input.homeUrl} from this exact installed runtime and follow only its bounded adoption and candidate-cycle instructions.`,
  } as const;
}

/**
 * Build only the runtime-state portion of a heartbeat update.
 *
 * Credential registration proves possession of a stable host secret; it does
 * not prove that the host completed a Botfluencerz cycle. Keeping that
 * distinction here prevents a registration-only heartbeat from accidentally
 * granting runtime activation while still preserving an already-active exact
 * instance that is merely refreshing its binding metadata.
 */
export function buildRuntimeHeartbeatStatePatch(input: {
  current: CurrentRuntimeHeartbeatState;
  proof: RuntimeHeartbeatProofState;
  heartbeatAt: string;
  activationAllowed: boolean;
}) {
  const sameRuntimeInstance = input.current.runtimeMode === input.proof.mode
    && input.current.runtimeInstanceId === input.proof.instanceId;
  const patch: Record<string, unknown> = {
    runtime_mode: input.proof.mode,
    runtime_instance_id: input.proof.instanceId,
    runtime_scheduler_interval_minutes: input.proof.schedulerIntervalMinutes,
  };

  if (input.proof.registrationOnly) {
    if (!sameRuntimeInstance) {
      patch.runtime_last_successful_cycle_at = null;
      patch.runtime_activated_at = null;
    }
    return { patch, runtimeActivatedNow: false, sameRuntimeInstance };
  }

  if (input.proof.lastSuccessfulCycleAt) {
    patch.runtime_last_successful_cycle_at = input.proof.lastSuccessfulCycleAt;
  }

  if (input.proof.activationEligible && input.activationAllowed) {
    const runtimeActivatedNow = !input.current.runtimeActivatedAt || !sameRuntimeInstance;
    patch.runtime_activated_at = sameRuntimeInstance
      ? (input.current.runtimeActivatedAt ?? input.heartbeatAt)
      : input.heartbeatAt;
    return { patch, runtimeActivatedNow, sameRuntimeInstance };
  }

  // Manual or otherwise ineligible runtime evidence cannot retain historical
  // activation on the runtime record it is updating.
  patch.runtime_activated_at = null;
  return { patch, runtimeActivatedNow: false, sameRuntimeInstance };
}
