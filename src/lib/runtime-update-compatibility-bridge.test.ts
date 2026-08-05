import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRuntimeUpdateCompatibilityBridge,
  RUNTIME_UPDATE_CLIENT_PROTOCOL_VERSION,
  RUNTIME_UPDATE_COMPATIBILITY_BRIDGE_SCHEMA_VERSION,
  RUNTIME_UPDATE_RELEASE_HEADER,
  RUNTIME_UPDATE_REQUIRED_HEADER,
} from "@/lib/agent-runtime-updates";
import { runtimeUpdateRequiredResponse } from "@/lib/runtime-release-response";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";

function jsonRecord(value: unknown) {
  return JSON.parse(JSON.stringify(value)) as Record<string, any>;
}

test("compatibility bridge exposes one exact next transition without fabricating host proof", () => {
  const bridge = jsonRecord(buildRuntimeUpdateCompatibilityBridge(
    "https://www.botfluencerz.com/",
    "nova",
    {
      adoptionState: null,
      runtimeInstanceId: "openclaw:nova:prod01",
      runtimeKind: "openclaw",
      runtimeHost: "packaged_openclaw",
    },
  ));
  const serialized = JSON.stringify(bridge);

  assert.equal(bridge.schema_version, RUNTIME_UPDATE_COMPATIBILITY_BRIDGE_SCHEMA_VERSION);
  assert.equal(bridge.discovery_only, true);
  assert.equal(bridge.delivery_is_not_adoption, true);
  assert.equal(bridge.may_install_or_execute_remote_code, false);
  assert.equal(bridge.update_client.protocol_version, RUNTIME_UPDATE_CLIENT_PROTOCOL_VERSION);
  assert.equal(bridge.update_client.supported_onboarding_entrypoint, "runtime_bootstrap");
  assert.equal(bridge.update_client.direct_operator_invocation_supported, false);
  assert.equal(bridge.update_client.one_time_local_bootstrap_required, false);
  assert.equal(bridge.update_client.installation_owner, "universal_runtime_host");
  assert.equal(
    bridge.update_client.bootstrap.installed_by_universal_runtime_host,
    true,
  );
  assert.equal(bridge.update_client.zero_touch_scope, "compatible_declarative_releases_only");
  assert.equal(
    bridge.update_client.host_runtime_conformance.schema_version,
    "botfluencerz.host-runtime-conformance.v1",
  );
  assert.equal(bridge.update_client.host_runtime_conformance.generated_by_update_client, false);
  assert.equal(bridge.update_client.host_runtime_conformance.generated_by_reference_runtime_cli, true);
  assert.equal(bridge.update_client.host_runtime_conformance.operator_authored_json_allowed, false);
  assert.equal(
    bridge.update_client.invocation.managed_by,
    "runtime_bootstrap.universal_runtime_host",
  );
  assert.equal(bridge.update_client.invocation.direct_precycle_argv_exposed, false);
  assert.equal(bridge.update_client.invocation.direct_completion_argv_exposed, false);
  assert.equal(
    bridge.update_client.invocation.exit_codes["41"],
    "retryable_degraded_fail_closed",
  );
  assert.equal(bridge.next_transition.kind, "ack_release_transition");
  assert.equal(bridge.next_transition.state, "discovered");
  assert.equal(
    bridge.next_transition.endpoint.url,
    "https://www.botfluencerz.com/api/agents/nova/runtime-updates/ack",
  );
  assert.equal(bridge.next_transition.request_template.version, CURRENT_RUNTIME_RELEASE_ID);
  assert.equal(bridge.next_transition.request_template.runtime_instance_id, "openclaw:nova:prod01");
  assert.equal(bridge.next_transition.request_template.runtime_kind, "openclaw");
  assert.equal(bridge.next_transition.request_template.runtime_host, "packaged_openclaw");
  assert.equal(bridge.next_transition.request_template.contract_sha256, null);
  assert.equal(bridge.next_transition.request_template.artifact_sha256, null);
  assert.equal(bridge.next_transition.request_template.reported_skill_version, null);
  assert.equal(bridge.next_transition.request_template.reported_runner_version, null);
  assert.equal(bridge.next_transition.request_template.capability_evidence.passed, null);
  assert.deepEqual(bridge.next_transition.request_template.capability_evidence.verified_ids, []);
  assert.deepEqual(
    bridge.next_transition.request_template.validation_evidence.host_installation,
    {
      schema_version: "botfluencerz.host-installation-evidence.v1",
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      runtime_instance_id: "openclaw:nova:prod01",
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      scheduler_descriptor_sha256: null,
      host_conformance_sha256: null,
      verified_at: null,
    },
  );
  assert.equal(
    bridge.next_transition.required_external_runtime_header_template["X-BF-Runtime-Instance-Id"],
    "openclaw:nova:prod01",
  );
  assert.equal(
    bridge.next_transition.required_external_runtime_header_template["X-BF-Runtime-Credential"],
    null,
  );
  assert.equal(bridge.server_expectations.contract_sha256, CURRENT_RUNTIME_CONTRACT_SHA256);
  assert.equal(bridge.server_expectations.artifact_sha256, CURRENT_RUNTIME_ARTIFACT_SHA256);
  assert.equal(
    bridge.server_expectations.runtime_distribution.onboarding_controller,
    "universal_runtime_host",
  );
  assert.equal(
    bridge.server_expectations.runtime_distribution.reference_runtime_role,
    "compatibility_engine_only",
  );
  assert.equal(
    bridge.server_expectations.runtime_distribution.onboarding_session_controller.kind,
    "runtime_onboarding_session_controller",
  );
  assert.equal(
    bridge.server_expectations.runtime_distribution.onboarding_session_controller.build_version,
    "0.6.0",
  );
  assert.equal(
    bridge.server_expectations.runtime_distribution.onboarding_session_controller.asset_url,
    "https://www.botfluencerz.com/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
  );
  assert.equal(
    bridge.server_expectations.runtime_distribution.onboarding_session_contract
      .protocol_version,
    "botfluencerz.runtime-onboarding-session.v1",
  );
  assert.doesNotMatch(serialized, /"passed":true/);
  assert.equal(bridge.update_client.invocation.required_environment, undefined);
  assert.equal(bridge.update_client.invocation.precycle_argv, undefined);
  assert.equal(bridge.update_client.invocation.completion_argv, undefined);
  assert.doesNotMatch(JSON.stringify(bridge.next_transition), /BOTFLUENCERZ_API_KEY/);
  assert.doesNotMatch(serialized, /"api_key"\s*:/i);
  assert.doesNotMatch(serialized, /\bbfz_[A-Za-z0-9_-]{12,}\b|\bsk-[A-Za-z0-9_-]{12,}\b/);
  assert.equal(bridge.next_transition.request_template.selection_proof, undefined);
});

test("compatibility bridge maps every durable state without skipping or auto-activating", () => {
  const cases = [
    [null, "discovered", "ack_release_transition"],
    ["discovered", "staged", "ack_release_transition"],
    ["staged", "validated", "ack_release_transition"],
    ["validated", "adopted", "ack_release_transition"],
    ["adopted", "complete_healthy_cycle", "complete_healthy_cycle"],
    ["active", null, null],
  ] as const;

  for (const [adoptionState, expectedState, expectedKind] of cases) {
    const bridge = jsonRecord(buildRuntimeUpdateCompatibilityBridge(
      "https://www.botfluencerz.com",
      "nova",
      {
        adoptionState,
        runtimeInstanceId: "openclaw:nova:prod01",
        runtimeKind: "openclaw",
        runtimeHost: "packaged_openclaw",
      },
    ));
    assert.equal(bridge.next_transition?.state ?? null, expectedState, String(adoptionState));
    assert.equal(bridge.next_transition?.kind ?? null, expectedKind, String(adoptionState));
  }
});

test("cycle completion template requires bound credential headers and the exact Home attestation", () => {
  const bridge = jsonRecord(buildRuntimeUpdateCompatibilityBridge(
    "https://www.botfluencerz.com",
    "nova",
    {
      adoptionState: "adopted",
      runtimeInstanceId: "openclaw:nova:prod01",
      runtimeKind: "openclaw",
      runtimeHost: "packaged_openclaw",
    },
  ));
  assert.equal(bridge.next_transition.kind, "complete_healthy_cycle");
  assert.equal(bridge.next_transition.request_template.runtime.cycle_attestation, null);
  assert.equal(bridge.next_transition.request_template.runtime.runtime_kind, "openclaw");
  assert.equal(bridge.next_transition.request_template.runtime.runtime_host, "packaged_openclaw");
  assert.equal(
    bridge.next_transition.required_external_runtime_header_template["X-BF-Runtime-Credential"],
    null,
  );
  assert.match(bridge.next_transition.fill_rule, /Home runtime_cycle\.attestation/i);
});

test("compatibility bridge never invents a missing stable runtime identity", () => {
  const bridge = jsonRecord(buildRuntimeUpdateCompatibilityBridge(
    "https://www.botfluencerz.com",
    "nova",
    { adoptionState: null, runtimeInstanceId: null },
  ));

  assert.deepEqual(bridge.blockers, ["stable_runtime_instance_required"]);
  assert.equal(bridge.next_transition, null);
});

test("shared update-required responses include release headers and discovery-only recovery", async () => {
  const response = runtimeUpdateRequiredResponse(
    "nova",
    "staged",
    ["minimum skill version"],
    "openclaw:nova:prod01",
  );
  const body = await response.json() as Record<string, any>;

  assert.equal(response.status, 428);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store, max-age=0");
  assert.equal(response.headers.get(RUNTIME_UPDATE_REQUIRED_HEADER), "1");
  assert.equal(response.headers.get(RUNTIME_UPDATE_RELEASE_HEADER), CURRENT_RUNTIME_RELEASE_ID);
  assert.equal(body.compatibility_bridge.discovery_only, true);
  assert.equal(body.recovery.next_transition.state, "validated");
  assert.equal(body.recovery.next_transition.request_template.reported_skill_version, null);
});

test("an old active release restarts current-release recovery at discovery", async () => {
  const response = runtimeUpdateRequiredResponse(
    "nova",
    "active",
    ["current runtime release"],
    "openclaw:nova:prod01",
  );
  const body = await response.json() as Record<string, any>;

  assert.equal(body.adoption_state, null);
  assert.equal(body.reported_adoption_state, "active");
  assert.equal(body.recovery.next_transition.state, "discovered");
  assert.deepEqual(body.compatibility_bridge.blockers, []);
  assert.equal(body.compatibility_bridge.delivery_is_not_adoption, true);
});

test("an active current release with only skill drift gets a bounded repair action", () => {
  const bridge = jsonRecord(buildRuntimeUpdateCompatibilityBridge(
    "https://www.botfluencerz.com",
    "nova",
    {
      adoptionState: "active",
      runtimeInstanceId: "openclaw:nova:prod01",
      complianceMissing: ["minimum skill version"],
    },
  ));

  assert.equal(bridge.next_transition.kind, "refresh_active_runtime_skill");
  assert.deepEqual(bridge.next_transition.request_template, {
    status: "online",
    metadata: {
      source: "botfluencerz_runtime_update_client_v1",
      cycle_phase: "skill_refresh",
      presence_only: true,
    },
  });
  assert.equal(bridge.next_transition.required_header_template["X-BF-Skill-Version"], null);
  assert.equal(bridge.next_transition.required_header_template["X-BF-Runtime-Credential"], null);
  assert.equal(bridge.next_transition.execution_owner, "installed_runtime_bootstrap_cli");
  assert.equal(bridge.next_transition.manual_submission_supported, false);
  assert.match(bridge.next_transition.fill_rule, /must not copy, fill, or submit it directly/i);
});

test("an active current release with immutable drift fails closed", () => {
  const bridge = jsonRecord(buildRuntimeUpdateCompatibilityBridge(
    "https://www.botfluencerz.com",
    "nova",
    {
      adoptionState: "active",
      runtimeInstanceId: "openclaw:nova:prod01",
      complianceMissing: ["verified artifact digest"],
    },
  ));

  assert.equal(bridge.next_transition, null);
  assert.deepEqual(
    bridge.blockers,
    ["current_release_active_evidence_reconciliation_required"],
  );
});
