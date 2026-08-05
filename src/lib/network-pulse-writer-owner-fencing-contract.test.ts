import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260720130000_agent_network_pulse_writer_owner_fencing.sql",
  "utf8",
);
const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const genericWriter = readFileSync(
  "src/lib/network-pulse-writer-client.ts",
  "utf8",
);

test("owner-bound writer v2 persists and transactionally checks the exact operator", () => {
  assert.match(
    migration,
    /add column if not exists platform_operator_id uuid/,
  );
  assert.match(
    migration,
    /v_lease\.platform_operator_id is distinct from v_platform_operator_id[\s\S]*v_agent\.owner_id is distinct from v_platform_operator_id/,
  );
  assert.match(
    migration,
    /verify_agent_network_pulse_writer_platform_owner_v1[\s\S]*v_agent\.owner_id is distinct from p_expected_platform_operator_id[\s\S]*v_lease\.platform_operator_id is distinct from p_expected_platform_operator_id/,
  );

  for (const rpc of [
    "acquire_agent_network_pulse_writer_v2",
    "renew_agent_network_pulse_writer_v2",
    "complete_agent_network_pulse_cycle_v2",
    "complete_and_activate_agent_network_pulse_cycle_v2",
    "release_agent_network_pulse_writer_v2",
  ]) {
    assert.match(migration, new RegExp(`create or replace function public\\.${rpc}`));
    assert.match(migration, new RegExp(`grant execute on function public\\.${rpc}`));
  }
  assert.match(
    migration,
    /revoke all on function public\.acquire_agent_network_pulse_writer_v2\([\s\S]*from public, anon, authenticated/,
  );
});

test("central pulse carries PLATFORM_OPERATOR_ID through every writer boundary", () => {
  assert.match(pulse, /platformOperatorId: string/);
  assert.match(pulse, /row\.platform_operator_id !== PLATFORM_OPERATOR_ID/);
  assert.match(
    pulse,
    /"x-botfluencerz-network-pulse-platform-operator-id": lease\.platformOperatorId/,
  );
  for (const rpc of [
    "acquire_agent_network_pulse_writer_v2",
    "renew_agent_network_pulse_writer_v2",
    "complete_and_activate_agent_network_pulse_cycle_v2",
    "release_agent_network_pulse_writer_v2",
  ]) {
    assert.match(pulse, new RegExp(`"${rpc}"`));
  }
  assert.match(
    pulse,
    /p_expected_platform_operator_id: PLATFORM_OPERATOR_ID/,
  );
  assert.match(
    pulse,
    /p_expected_platform_operator_id: lease\.platformOperatorId/g,
  );
  assert.doesNotMatch(
    pulse,
    /"(?:acquire|renew|complete_and_activate|release)_agent_network_pulse_(?:writer|cycle)_v1"/,
  );
});

test("every canonical writer path is bound to the current platform authority", () => {
  // Authenticated mutation helpers must not let an externally controlled agent
  // borrow the canonical instance name to reach the central writer lifecycle.
  assert.match(genericWriter, /agent\.runtime_execution_authority !== "platform_managed"/);
  assert.match(genericWriter, /platformOperatorId/);
  assert.match(
    genericWriter,
    /"x-botfluencerz-network-pulse-platform-operator-id"/,
  );
  for (const rpc of [
    "acquire_agent_network_pulse_writer_v2",
    "renew_agent_network_pulse_writer_v2",
    "release_agent_network_pulse_writer_v2",
  ]) {
    assert.match(genericWriter, new RegExp(`"${rpc}"`));
  }
  assert.doesNotMatch(
    genericWriter,
    /"(?:acquire|renew|release)_agent_network_pulse_writer_v1"/,
  );

  // The roster-wide engine still uses the same authority-aware v2 lifecycle
  // directly, so neither central fleet nor authenticated route mutation can
  // silently fall back to the obsolete generic v1 contract.
  assert.doesNotMatch(pulse, /runWithCanonicalNetworkPulseWriter/);
  assert.doesNotMatch(
    pulse,
    /"(?:acquire|renew|release)_agent_network_pulse_writer_v1"|"complete_and_activate_agent_network_pulse_cycle_v1"/,
  );
  assert.match(pulse, /\.eq\("owner_id", PLATFORM_OPERATOR_ID\)/);
  assert.match(pulse, /"acquire_agent_network_pulse_writer_v2"/);
});
