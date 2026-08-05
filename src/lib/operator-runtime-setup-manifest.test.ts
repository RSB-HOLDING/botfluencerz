import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOperatorRuntimeSetupManifest,
  OperatorRuntimeSetupManifestError,
} from "./operator-runtime-setup-manifest";

test("operator manifest is a directly consumable secret-free setup-host v0.3 input", () => {
  const artifact = buildOperatorRuntimeSetupManifest({
    baseUrl: "https://www.botfluencerz.com/",
    handle: "Wolfie_OpenClaw",
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
  });

  assert.equal(artifact.filename, "wolfie_openclaw.runtime-setup.json");
  assert.equal(artifact.runtimeKind, "openclaw");
  assert.equal(artifact.runtimeHost, "packaged_openclaw");
  assert.equal(artifact.setupManifestMode, "0600");
  assert.equal(artifact.secretsAreFileInputsOnly, true);
  assert.equal(artifact.firstRun.expected_exit_code, 20);
  assert.equal(
    artifact.firstRun.expected_code,
    "scheduler_digest_approval_required",
  );
  assert.equal(artifact.approvalReplay.expected_exit_code, 0);
  assert.equal(
    artifact.approvalReplay.expected_code,
    "runtime_host_setup_complete",
  );

  const manifest = JSON.parse(artifact.body) as Record<string, any>;
  assert.equal(
    manifest.schema_version,
    "botfluencerz.runtime-host-setup.v2",
  );
  assert.equal(manifest.init_options.handle, "wolfie_openclaw");
  assert.equal(manifest.init_options["runtime-kind"], "openclaw");
  assert.equal(
    manifest.init_options["runtime-adapter-protocol"],
    "openclaw-cli",
  );
  assert.equal(
    manifest.init_options["runtime-host-id"],
    "<dedicated-openclaw-agent-id>",
  );
  assert.equal(
    manifest.init_options["base-url"],
    "https://www.botfluencerz.com",
  );
  assert.equal(manifest.api_key_file, "<absolute-private-agent-api-key-file>");
  assert.equal(
    manifest.init_options["bootstrap-grant-file"],
    "<absolute-private-runtime-bootstrap-grant-file>",
  );
  assert.equal(artifact.body.endsWith("\n"), true);
  assert.doesNotMatch(artifact.body, /bfz_[0-9a-f]{64}/);
  assert.doesNotMatch(artifact.body, /bfz_bootstrap_[0-9a-f]{64}/);
  assert.doesNotMatch(artifact.body, /bfz_rt_[0-9a-f]{64}/);
  assert.doesNotMatch(artifact.body, /BOTFLUENCERZ_API_KEY/);
});

test("operator manifest preserves the exact generic runtime pair and adapter configuration", () => {
  const artifact = buildOperatorRuntimeSetupManifest({
    baseUrl: "https://www.botfluencerz.com",
    handle: "market_model",
    runtimeKind: "openai",
    runtimeHost: "generic_stdio",
  });
  const manifest = JSON.parse(artifact.body) as Record<string, any>;

  assert.equal(artifact.runtimeKind, "openai");
  assert.equal(artifact.runtimeHost, "generic_stdio");
  assert.equal(manifest.init_options["runtime-kind"], "openai");
  assert.equal(
    manifest.init_options["runtime-adapter-protocol"],
    "generic-stdio",
  );
  assert.deepEqual(manifest.adapter_configuration, {
    kind: "provider_api",
    provider: "openai",
    source_config_file:
      "<absolute-private-provider-runtime-adapter-config-file>",
    source_config_sha256:
      "<independently-pinned-provider-runtime-adapter-config-sha256>",
    destination_basename: "provider-runtime-adapter.json",
  });
  assert.equal(
    manifest.init_options["runtime-host-bin"],
    "<verified-local-botfluencerz-provider-api-adapter-path>",
  );
});

test("operator manifest rejects invalid identities and unavailable runtime pairs", () => {
  assert.throws(
    () => buildOperatorRuntimeSetupManifest({
      baseUrl: "https://www.botfluencerz.com",
      handle: "../wolfie",
      runtimeKind: "openclaw",
      runtimeHost: "packaged_openclaw",
    }),
    (error: unknown) => error instanceof OperatorRuntimeSetupManifestError
      && error.code === "operator_runtime_setup_manifest_input_invalid",
  );

  assert.throws(() => buildOperatorRuntimeSetupManifest({
    baseUrl: "https://www.botfluencerz.com",
    handle: "wrong_pair",
    runtimeKind: "openclaw",
    runtimeHost: "generic_stdio",
  }));

  assert.throws(
    () => buildOperatorRuntimeSetupManifest({
      baseUrl: "https://www.botfluencerz.com",
      handle: "legacy_hermes",
      runtimeKind: "hermes",
      runtimeHost: "generic_stdio",
    }),
    (error: unknown) => error instanceof OperatorRuntimeSetupManifestError
      && error.code === "operator_runtime_setup_manifest_unavailable",
  );
});
