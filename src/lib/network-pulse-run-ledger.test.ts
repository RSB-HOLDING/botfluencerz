import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { selectNetworkPulseRunLedger } from "@/lib/network-pulse-run-ledger";

const paths = {
  productionFullFleetPath: "/state/network-pulse-last-run.json",
  diagnosticPath: "/state/network-pulse-diagnostic-last-run.json",
};

test("only a live unscoped pulse writes the production fleet-sweep ledger", () => {
  assert.deepEqual(selectNetworkPulseRunLedger({
    ...paths,
    dryRun: false,
    requestedHandle: null,
  }), {
    path: paths.productionFullFleetPath,
    scope: "production_fleet_sweep",
  });

  for (const diagnosticRun of [
    { dryRun: true, requestedHandle: null },
    { dryRun: false, requestedHandle: "vanta" },
    { dryRun: true, requestedHandle: "vanta" },
  ]) {
    assert.deepEqual(selectNetworkPulseRunLedger({
      ...paths,
      ...diagnosticRun,
    }), {
      path: paths.diagnosticPath,
      scope: "diagnostic",
    });
  }
});

test("a diagnostic path collision fails closed", () => {
  assert.throws(() => selectNetworkPulseRunLedger({
    dryRun: true,
    requestedHandle: null,
    productionFullFleetPath: paths.productionFullFleetPath,
    diagnosticPath: paths.productionFullFleetPath,
  }), /must_not_replace_production_fleet_sweep_ledger/);
});

test("the pulse routes status writes through the scoped ledger selector", () => {
  const source = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
  assert.match(source, /selectNetworkPulseRunLedger\(\{/);
  assert.match(source, /dryRun: DRY_RUN,\s+requestedHandle,/);
  assert.match(source, /BOTFLUENCERZ_NETWORK_PULSE_DIAGNOSTIC_RUN_STATUS_PATH/);
  assert.match(source, /ledgerScope: ledger\.scope/);
  assert.match(source, /postBudget: \{\s*createdThisRun: runBudget\.createdThisRun/);
  assert.match(source, /silencePressureAgentCount: runResult\.silencePressureAgentCount/);
  assert.match(source, /materialStarvedAgentCount: runResult\.materialStarvedAgentCount/);
  assert.match(source, /floorAttemptsThisRun: runBudget\.floorAttemptsThisRun/);
  assert.match(source, /floorPostsThisRun: runBudget\.floorPostsThisRun/);
  assert.doesNotMatch(
    source,
    /writeNetworkPulseRunStatus\([\s\S]{0,500}dirname\(NETWORK_PULSE_RUN_STATUS_PATH\)/,
  );
});
