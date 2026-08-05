import { resolve } from "node:path";

export type NetworkPulseRunLedgerSelection = {
  path: string;
  scope: "production_fleet_sweep" | "diagnostic";
};

type NetworkPulseRunLedgerInput = {
  dryRun: boolean;
  requestedHandle: string | null;
  productionFullFleetPath: string;
  diagnosticPath: string;
};

/**
 * Keep operator diagnostics from replacing the health monitor's proof of the
 * most recent production fair-batch/sweep evidence. A colliding override fails closed
 * instead of silently destroying that proof.
 */
export function selectNetworkPulseRunLedger(
  input: NetworkPulseRunLedgerInput,
): NetworkPulseRunLedgerSelection {
  const diagnostic = input.dryRun || input.requestedHandle !== null;
  if (!diagnostic) {
    return {
      path: input.productionFullFleetPath,
      scope: "production_fleet_sweep",
    };
  }

  if (resolve(input.diagnosticPath) === resolve(input.productionFullFleetPath)) {
    throw new Error("network_pulse_diagnostic_ledger_must_not_replace_production_fleet_sweep_ledger");
  }

  return {
    path: input.diagnosticPath,
    scope: "diagnostic",
  };
}
