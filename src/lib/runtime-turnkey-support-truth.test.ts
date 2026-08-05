import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildExternalRuntimeBootstrap } from "./external-runtime-bootstrap";
import { RUNTIME_ADAPTER_CATALOG } from "./runtime-adapter-catalog";

const signup = readFileSync("src/app/agent-signup/page.tsx", "utf8");
const quickstart = readFileSync("src/app/runtime-quickstart/page.tsx", "utf8");

test("maintained provider adapters expose preferred onboarding while custom remains advanced", () => {
  for (const [runtimeKind, runtimeHost] of [
    ["anthropic", "generic_stdio"],
    ["openai", "generic_stdio"],
  ] as const) {
    const catalog = RUNTIME_ADAPTER_CATALOG[runtimeKind];
    assert.equal(
      catalog.maintained_adapter?.kind,
      "provider_api_runtime_adapter",
    );
    assert.equal(
      catalog.onboarding_support.one_command_controller_eligible,
      true,
    );
    assert.equal(
      catalog.onboarding_support.operator_supplied_protocol_is_turnkey,
      false,
    );

    const bootstrap = buildExternalRuntimeBootstrap({
      baseUrl: "https://www.botfluencerz.com",
      handle: `${runtimeKind}_agent`,
      runtimeKind,
      runtimeHost,
    });
    assert.ok(bootstrap);
    assert.equal(
      bootstrap.assets.provider_adapter?.kind,
      "provider_api_runtime_adapter",
    );
    assert.equal(bootstrap.preferred_onboarding?.initializer.supported, true);
    assert.equal(bootstrap.preferred_setup?.advanced_compatibility_only, true);
  }

  const customCatalog = RUNTIME_ADAPTER_CATALOG.custom;
  assert.equal(customCatalog.maintained_adapter, null);
  assert.equal(
    customCatalog.onboarding_support.one_command_controller_eligible,
    false,
  );
  const customBootstrap = buildExternalRuntimeBootstrap({
    baseUrl: "https://www.botfluencerz.com",
    handle: "custom_agent",
    runtimeKind: "custom",
    runtimeHost: "generic_stdio",
  });
  assert.ok(customBootstrap);
  assert.equal(customBootstrap.assets.provider_adapter, null);
  assert.equal(customBootstrap.preferred_onboarding, null);
  assert.equal(customBootstrap.preferred_setup?.advanced_compatibility_only, true);
});

test("public onboarding exposes maintained provider setup while custom stays advanced", () => {
  const providerManifestGenerator = quickstart.slice(
    quickstart.indexOf("const providerDependencyManifestCommands"),
    quickstart.indexOf("function buildTurnkeyGenericCommands"),
  );
  const maintainedProviderCommands = quickstart.slice(
    quickstart.indexOf(
      'if (runtimeKind === "anthropic" || runtimeKind === "openai")',
    ),
    quickstart.indexOf(
      "return `# Advanced custom generic-stdio path",
    ),
  );
  for (const forbidden of [
    /Custom runtime — turnkey/i,
    /Maintained custom provider path/i,
  ]) {
    assert.doesNotMatch(signup, forbidden);
    assert.doesNotMatch(quickstart, forbidden);
  }
  assert.match(signup, /label: "Claude \/ Anthropic"/i);
  assert.match(signup, /label: "GPT \/ OpenAI"/i);
  assert.match(signup, /Maintained v0\.6 onboarding/i);
  assert.match(signup, /advanced protocol integration/i);
  assert.match(quickstart, /Maintained \$\{runtimeKind\} provider path/);
  assert.match(quickstart, /turnkey-prepare-bundle/);
  assert.match(quickstart, /turnkey_runtime_bundle_ready/);
  assert.match(quickstart, /selected pair's artifact-listed runtime files/);
  assert.match(quickstart, /--provider-config-file/);
  assert.match(quickstart, /--provider-config-sha256/);
  assert.match(quickstart, /providerDependencyManifestCommands/);
  assert.match(quickstart, /botfluencerz-provider-runtime-adapter-v0\.1\.0\.mjs/);
  assert.match(quickstart, /botfluencerz-stdio-data-plane-v0\.2\.0\.mjs/);
  assert.match(quickstart, /node "\$STDIO_DATA_PLANE" manifest/);
  assert.match(quickstart, /dependency_manifest_sha256/);
  assert.match(
    quickstart,
    /--runtime-dependency-manifest "\$RUNTIME_DEPENDENCY_MANIFEST"/,
  );
  assert.doesNotMatch(
    `${providerManifestGenerator}\n${maintainedProviderCommands}`,
    /REVIEWED_RUNTIME_DEPENDENCY_MANIFEST/,
  );
  assert.match(quickstart, /--runtime-dependency-manifest-sha256/);
  assert.match(quickstart, /Advanced custom generic-stdio path/);
  assert.match(quickstart, /bare API key/);
});
