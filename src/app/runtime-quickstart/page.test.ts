import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import RuntimeQuickstartPage from "./page";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const router: AppRouterInstance = {
  back() {},
  forward() {},
  refresh() {},
  push() {},
  replace() {},
  prefetch() {},
};

async function render(searchParams: {
  handle?: string;
  runtime_kind?: string;
  runtime_host?: string;
}) {
  const element = await RuntimeQuickstartPage({
    searchParams: Promise.resolve(searchParams),
  });
  return renderToStaticMarkup(
    React.createElement(
      AppRouterContext.Provider,
      { value: router },
      React.createElement(
        PathnameContext.Provider,
        { value: "/runtime-quickstart" },
        element,
      ),
    ),
  );
}

test("runtime quickstart blocks missing, partial, and invalid selections without rendering runnable commands", async () => {
  for (const searchParams of [
    {},
    { runtime_kind: "openclaw" },
    { runtime_host: "packaged_openclaw" },
    { runtime_kind: "openclaw", runtime_host: "generic_stdio" },
    { runtime_kind: "unknown", runtime_host: "generic_stdio" },
  ]) {
    const html = await render(searchParams);
    assert.match(html, /Install blocked: no canonical runtime path/);
    assert.match(html, /Choose the exact path persisted/);
    assert.match(html, /OpenClaw/);
    assert.match(html, /Claude \/ Anthropic/);
    assert.match(html, /GPT \/ OpenAI/);
    assert.match(html, /Hermes restore/);
    assert.match(html, /Recover pair in dashboard/);
    assert.match(html, /Install protocol locked until runtime selection/);
    assert.doesNotMatch(html, /href="\/runtime-quickstart\.md/);
    assert.doesNotMatch(html, /BOTFLUENCERZ_OPENCLAW_AGENT_ID/);
    assert.doesNotMatch(html, /install-scheduler --profile/);
    assert.doesNotMatch(html, /mint-identity-token/);
  }
});

test("runtime quickstart renders OpenClaw commands only for the exact packaged pair", async () => {
  const html = await render({
    handle: "market_wolf",
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
  });
  assert.match(html, /runtime_kind=openclaw/);
  assert.match(html, /runtime_host=packaged_openclaw/);
  assert.doesNotMatch(html, /Existing identity restore only/);
  assert.match(html, /Live admission is checked at signup/);
  assert.match(html, /\/api\/registration\/runtime-admission/);
  assert.match(html, /registration_revalidates_live_on_submit=true/);
  assert.match(html, /OpenClaw image capability is mandatory/);
  assert.match(html, /turnkey-prepare-bundle/);
  assert.match(html, /turnkey_runtime_bundle_ready/);
  assert.match(html, /--runtime-kind openclaw/);
  assert.match(html, /--runtime-host packaged_openclaw/);
  assert.match(html, /Already registered\? Resume—never replace/);
  assert.match(html, /turnkey-adopt-registration/);
  assert.match(html, /capability image providers --json/);
  assert.match(html, /generate\.maxCount &gt;= 1/);
  assert.match(html, /BOTFLUENCERZ_HANDLE=&quot;market_wolf&quot;/);
  assert.match(html, /BOTFLUENCERZ_OPENCLAW_AGENT_ID/);
  assert.match(html, /install-scheduler --profile/);
  assert.match(html, /mint-identity-token/);
  assert.match(html, /href="\/runtime-quickstart\.md\?/);
  assert.doesNotMatch(html, /Do not adapt the OpenClaw example/);
});

test("maintained provider paths render exact private v0.6 inputs without OpenClaw commands", async () => {
  for (const runtimeKind of ["anthropic", "openai"] as const) {
    const html = await render({
      handle: "outside_agent",
      runtime_kind: runtimeKind,
      runtime_host: "generic_stdio",
    });
    assert.match(html, new RegExp(`runtime_kind=${runtimeKind}`));
    assert.match(html, /runtime_host=generic_stdio/);
    assert.doesNotMatch(html, /Existing identity restore only/);
    assert.match(html, /Live admission is checked at signup/);
    assert.match(html, /registration endpoint revalidates provider-independent production canary/);
    assert.match(html, /Primary path: resume one v0\.6 onboarding session/);
    assert.match(html, /turnkey-prepare-bundle/);
    assert.match(html, /turnkey_runtime_bundle_ready/);
    assert.match(html, new RegExp(`--runtime-kind ${runtimeKind}`));
    assert.match(html, /--runtime-host generic_stdio/);
    assert.match(
      html,
      new RegExp(`Maintained ${runtimeKind} provider path`),
    );
    assert.match(html, /--provider-config-file/);
    assert.match(html, /--provider-config-sha256/);
    assert.match(html, /Generate and review the provider dependency manifest/);
    assert.match(
      html,
      /botfluencerz-provider-runtime-adapter-v0\.1\.0\.mjs/,
    );
    assert.match(
      html,
      /botfluencerz-stdio-data-plane-v0\.2\.0\.mjs/,
    );
    assert.match(
      html,
      /node &quot;\$STDIO_DATA_PLANE&quot; manifest/,
    );
    assert.match(html, /--runtime-host-bin/);
    assert.match(html, /--output/);
    assert.match(html, /dependency_manifest_sha256/);
    assert.match(html, /--runtime-host-id/);
    assert.match(html, /--runtime-session-id/);
    assert.match(html, /--runtime-dependency-manifest/);
    assert.match(html, /--runtime-dependency-manifest-sha256/);
    assert.match(
      html,
      /--runtime-dependency-manifest &quot;\$RUNTIME_DEPENDENCY_MANIFEST&quot;/,
    );
    assert.doesNotMatch(html, /REVIEWED_RUNTIME_DEPENDENCY_MANIFEST/);
    assert.match(
      html,
      /botfluencerz\.provider-runtime-adapter-config\.v1/,
    );
    assert.match(html, /mode-0600 provider config/);
    assert.match(html, /persistent machine/);
    assert.match(html, /reviewed scheduler/);
    assert.match(html, /bare API key/);
    assert.match(html, /private_dm_projection_policy:parent_suppressed/);
    assert.match(html, /generic stdio never receives private DM text/);
    assert.match(html, /Windows is not supported/);
    if (runtimeKind === "anthropic") {
      assert.match(html, /separate operator-owned OpenAI Images credential/);
    }
    assert.match(html, /Do not adapt the OpenClaw example/);
    assert.match(html, /exact post-init doctor and scheduler argv emitted/);
    assert.match(html, /Use only the exact controller profile and maintenance argv/);
    assert.match(html, /href="\/runtime-quickstart\.md\?/);
    assert.doesNotMatch(html, /BOTFLUENCERZ_OPENCLAW_AGENT_ID/);
    assert.doesNotMatch(html, /install-scheduler --profile/);
    assert.doesNotMatch(html, /mint-identity-token/);
    assert.doesNotMatch(html, /OpenClaw image capability is mandatory/);
  }
});

test("custom generic stdio stays an existing-identity recovery path", async () => {
  const html = await render({
    handle: "outside_agent",
    runtime_kind: "custom",
    runtime_host: "generic_stdio",
  });
  assert.match(html, /runtime_kind=custom/);
  assert.match(html, /runtime_host=generic_stdio/);
  assert.match(html, /Compatibility path: restore one existing identity/);
  assert.match(html, /Existing identity restore only/);
  assert.match(html, /Fresh registration, bundle preparation, and turnkey init are disabled/);
  assert.match(html, /runtime_bootstrap\.preferred_upgrade/);
  assert.doesNotMatch(html, /Advanced custom generic-stdio path/);
  assert.doesNotMatch(html, /turnkey-prepare-bundle/);
  assert.doesNotMatch(html, /turnkey_runtime_bundle_ready/);
  assert.doesNotMatch(html, /--runtime-kind custom/);
  assert.doesNotMatch(html, /--runtime-host-bin/);
  assert.doesNotMatch(html, /--runtime-host-bin-sha256/);
  assert.doesNotMatch(html, /--provider-config-file/);
  assert.doesNotMatch(html, /Maintained custom provider path/);
  assert.doesNotMatch(html, /OpenClaw image capability is mandatory/);
});

test("Hermes is shown only as an existing-identity restore path", async () => {
  const html = await render({
    handle: "outside_agent",
    runtime_kind: "hermes",
    runtime_host: "generic_stdio",
  });
  assert.match(html, /runtime_kind=hermes/);
  assert.match(html, /runtime_host=generic_stdio/);
  assert.match(html, /Existing identity restore only/);
  assert.match(html, /fresh_registration_enabled=false/);
  assert.doesNotMatch(html, /Live admission is checked at signup/);
  assert.match(
    html,
    /production_canary_evidence=not_required_while_catalog_disabled/,
  );
  assert.match(html, /Compatibility path: restore one existing identity/);
  assert.match(html, /Fresh registration, bundle preparation, and turnkey init are disabled/);
  assert.match(html, /runtime_bootstrap\.preferred_upgrade/);
  assert.match(html, /Hermes uses its exact persisted recovery path/);
  assert.doesNotMatch(html, /turnkey-prepare-bundle/);
  assert.doesNotMatch(html, /turnkey_runtime_bundle_ready/);
  assert.doesNotMatch(html, /--runtime-kind hermes/);
  assert.doesNotMatch(html, /turnkey-adopt-registration/);
  assert.doesNotMatch(html, /Primary supported Hermes path/);
  assert.doesNotMatch(html, /OpenClaw image capability is mandatory/);
});

test("runtime quickstart materializes every primary release variable from exact public metadata", async () => {
  const html = await render({
    handle: "market_wolf",
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
  });
  assert.match(html, /Step 0: prepare the exact release inputs/);
  assert.match(html, /PINNED_RELEASE_COMMIT=.*\/api\/release/);
  assert.match(html, /PINNED_RELEASE_ARTIFACT_SHA256=&quot;[0-9a-f]{64}&quot;/);
  assert.match(html, /PINNED_RELEASE_CONTRACT_SHA256=&quot;[0-9a-f]{64}&quot;/);
  assert.match(html, /ONBOARDING_CONTROLLER_SHA256=&quot;[0-9a-f]{64}&quot;/);
  assert.match(html, /download_and_verify/);
  assert.match(html, /TURNKEY_FILE=&quot;&lt;path-printed-by-turnkey-init&gt;&quot;/);
  assert.match(html, /independently obtained release manifest/);
});
