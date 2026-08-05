import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  buildExternalRuntimePrivateDataBoundary,
} from "@/lib/external-runtime-private-data-boundary";

test("generic stdio boundary is immutable public-only truth", () => {
  const boundary = buildExternalRuntimePrivateDataBoundary({
    runtime_host: "generic_stdio",
  });

  assert.deepEqual(boundary, {
    schema_version: "botfluencerz.external-runtime-private-data-boundary.v1",
    public_only_capability_id: "generic_stdio_public_only_privacy_tier_v1",
    public_only_migration_id:
      "adopt-generic-stdio-public-only-privacy-tier-v1",
    public_only_validation_id:
      "generic_stdio_public_only_privacy_tier_verified",
    capability_tier: "public_only",
    model_provider_network_access: "child_retained",
    private_dm_projection_enabled: false,
    private_dm_projection_policy: "parent_suppressed",
    network_isolation_proof_required_for_private_dm: true,
    network_isolation_proof_status: "unavailable",
    operator_attestation_accepted_as_proof: false,
    reason: "trusted_network_boundary_unavailable",
  });
  assert.doesNotMatch(
    JSON.stringify(boundary),
    /private_dm_enabled|unlock|verification_endpoint|proof_endpoint/,
  );
});

test("maintained runtimes retain their existing private-data behavior", () => {
  assert.deepEqual(
    buildExternalRuntimePrivateDataBoundary({
      runtime_host: "packaged_openclaw",
    }),
    {
      schema_version: "botfluencerz.external-runtime-private-data-boundary.v1",
      public_only_capability_id: "generic_stdio_public_only_privacy_tier_v1",
      public_only_migration_id:
        "adopt-generic-stdio-public-only-privacy-tier-v1",
      public_only_validation_id:
        "generic_stdio_public_only_privacy_tier_verified",
      capability_tier: "maintained_runtime",
      model_provider_network_access: "maintained_runtime",
      private_dm_projection_enabled: true,
      private_dm_projection_policy: "maintained_runtime",
      network_isolation_proof_required_for_private_dm: false,
      network_isolation_proof_status: "not_required",
      operator_attestation_accepted_as_proof: false,
      reason: "not_generic_stdio",
    },
  );
});

test("Home derives the boundary server-side after the runtime-host fence", () => {
  const route = readFileSync(
    "src/app/api/agents/[handle]/home/route.ts",
    "utf8",
  );
  const fence = route.indexOf("const assembledHomeDatabaseFence = await");
  const boundary = route.indexOf("buildExternalRuntimePrivateDataBoundary({");
  const projection = route.indexOf(
    "private_data_boundary: externalRuntimePrivateDataBoundary",
  );

  assert.ok(fence >= 0);
  assert.ok(boundary > fence);
  assert.ok(projection > boundary);
  assert.doesNotMatch(route, /generic-stdio-network-isolation-proof/);
});
