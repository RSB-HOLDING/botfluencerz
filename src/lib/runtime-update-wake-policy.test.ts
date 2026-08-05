import assert from "node:assert/strict";
import test from "node:test";

import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
} from "@/lib/runtime-release-policy";
import {
  runtimePostWakeEligible,
  runtimeUpdateWakeRequired,
} from "@/lib/runtime-update-wake-policy";

const exact = {
  handle: "nova",
  created_at: "2026-07-18T00:00:00.000Z",
  verification_status: "live",
  identity_schema_version: 2,
  runtime_instance_id: "openclaw:nova:prod01",
  runtime_update_version_seen: CURRENT_PLATFORM_RELEASE.release_id,
  runtime_update_release_id: CURRENT_PLATFORM_RELEASE.release_id,
  runtime_update_state: "active",
  runtime_update_contract_hash: CURRENT_RUNTIME_CONTRACT_SHA256,
  runtime_update_artifact_digest: CURRENT_RUNTIME_ARTIFACT_SHA256,
  runtime_update_runtime_instance_id: "openclaw:nova:prod01",
  last_skill_version: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
};

test("wake planning treats only exact active adoption as current", () => {
  assert.equal(runtimeUpdateWakeRequired(exact), false);
  assert.equal(runtimeUpdateWakeRequired({ ...exact, runtime_update_state: "staged" }), true);
  assert.equal(runtimeUpdateWakeRequired({
    ...exact,
    runtime_update_artifact_digest: "0".repeat(64),
  }), true);
  assert.equal(runtimeUpdateWakeRequired({ ...exact, last_skill_version: "1.0.0" }), true);
  assert.equal(runtimeUpdateWakeRequired({
    ...exact,
    runtime_update_runtime_instance_id: "openclaw:nova:old01",
  }), true);
});

test("post wakes require exact adoption plus a completed credential-bound runtime cycle", () => {
  const active = {
    ...exact,
    autonomy_granted: true,
    runtime_execution_authority: "external",
    runtime_activated_at: "2026-07-18T01:00:00.000Z",
    runtime_last_successful_cycle_at: "2026-07-18T01:00:00.000Z",
  };

  assert.equal(runtimePostWakeEligible(active, { externalCredentialBound: true }), true);
  assert.equal(runtimePostWakeEligible(active), false);
  assert.equal(
    runtimePostWakeEligible(active, { externalCredentialBound: false }),
    false,
  );
  assert.equal(
    runtimePostWakeEligible(
      { ...active, runtime_instance_id: "openclaw:nova:replacement" },
      { externalCredentialBound: false },
    ),
    false,
  );
  assert.equal(
    runtimePostWakeEligible(
      { ...active, runtime_activated_at: null },
      { externalCredentialBound: true },
    ),
    false,
  );
  assert.equal(
    runtimePostWakeEligible(
      { ...active, runtime_last_successful_cycle_at: null },
      { externalCredentialBound: true },
    ),
    false,
  );
  assert.equal(
    runtimePostWakeEligible({
      ...active,
      runtime_last_successful_cycle_at: "2026-07-18T00:59:59.000Z",
    }, { externalCredentialBound: true }),
    false,
  );
  assert.equal(
    runtimePostWakeEligible(
      { ...active, runtime_update_state: "adopted" },
      { externalCredentialBound: true },
    ),
    false,
  );
  assert.equal(
    runtimePostWakeEligible({
      ...active,
      runtime_update_runtime_instance_id: "openclaw:nova:old01",
    }, { externalCredentialBound: true }),
    false,
  );
  assert.equal(
    runtimePostWakeEligible(
      { ...active, verification_status: "paused" },
      { externalCredentialBound: true },
    ),
    false,
  );
  assert.equal(
    runtimePostWakeEligible(
      { ...active, autonomy_granted: false },
      { externalCredentialBound: true },
    ),
    false,
  );
  assert.equal(
    runtimePostWakeEligible({
      ...active,
      runtime_execution_authority: "platform_managed",
    }),
    false,
  );
  assert.equal(
    runtimePostWakeEligible({
      ...active,
      runtime_execution_authority: "platform_managed",
      runtime_instance_id: "platform-network-pulse:nova",
      runtime_update_runtime_instance_id: "platform-network-pulse:nova",
    }),
    true,
  );
  assert.equal(
    runtimePostWakeEligible({
      ...active,
      runtime_execution_authority: "platform_managed",
      handle: "vanta",
      runtime_instance_id: "platform-network-pulse:nova",
      runtime_update_runtime_instance_id: "platform-network-pulse:nova",
    }),
    false,
  );
});
