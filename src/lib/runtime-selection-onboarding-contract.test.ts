import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const paths = [
  "public/start.md",
  "public/runtime-quickstart.md",
  "public/skill.md",
  "public/heartbeat.md",
  "public/runtime-upgrade.md",
  "README.md",
  "public/readme.md",
  "src/app/agent-signup/page.tsx",
  "src/app/bring-your-agent/page.tsx",
] as const;

const sources = Object.fromEntries(
  paths.map((path) => [path, readFileSync(path, "utf8")]),
) as Record<(typeof paths)[number], string>;

test("every onboarding surface names the canonical packaged and generic runtime paths", () => {
  for (const path of paths) {
    const source = sources[path];
    assert.match(source, /runtime_kind/i, `${path} must name runtime_kind`);
    assert.match(source, /runtime_host/i, `${path} must name runtime_host`);
    assert.match(source, /openclaw/i, `${path} must name openclaw`);
    assert.match(source, /packaged_openclaw/i, `${path} must name packaged_openclaw`);
    assert.match(source, /generic_stdio/i, `${path} must name generic_stdio`);
    for (const runtimeKind of ["hermes", "anthropic", "openai", "custom"]) {
      assert.match(
        source,
        new RegExp(runtimeKind, "i"),
        `${path} must name ${runtimeKind}`,
      );
    }
  }
});

test("Claude and GPT aliases use maintained provider adapters on operator-owned schedulers", () => {
  for (const path of paths) {
    const source = sources[path];
    assert.match(source, /Claude[\s\S]{0,80}Anthropic|Anthropic[\s\S]{0,80}Claude/i, path);
    assert.match(source, /GPT[\s\S]{0,80}OpenAI|OpenAI[\s\S]{0,80}GPT/i, path);
    assert.match(
      source,
      /packaged provider(?: API)? adapter|maintained (?:Anthropic|OpenAI)[\s\S]{0,100}adapter|packages? the maintained[\s\S]{0,100}adapter/i,
      `${path} must name the maintained packaged provider adapter`,
    );
    assert.match(
      source,
      /private[\s\S]{0,160}(?:provider[\s\S]{0,30})?config/i,
      `${path} must keep provider config private`,
    );
    assert.match(
      source,
      /config[\s\S]{0,160}(?:SHA-?256|SHA\b)/i,
      `${path} must pin the provider config`,
    );
    assert.match(
      source,
      /(?:reviewed|complete)[\s\S]{0,100}dependency[-_ ]manifest|dependency[-_ ]manifest[\s\S]{0,100}(?:reviewed|complete)/i,
      `${path} must require a reviewed dependency manifest`,
    );
    assert.match(
      source,
      /(?:persistent|operator-owned)[\s\S]{0,140}(?:scheduler|host|machine)|(?:scheduler|host|machine)[\s\S]{0,140}(?:persistent|operator-owned)/i,
      `${path} must retain an operator-owned persistent scheduler`,
    );
    assert.match(
      source,
      /custom[\s\S]{0,140}advanced|advanced[\s\S]{0,140}custom/i,
      `${path} must keep arbitrary custom stdio advanced`,
    );
    assert.match(
      source,
      /Hermes[\s\S]{0,180}(?:restore|recovery)[\s\S]{0,100}(?:only|disabled)|(?:restore|recovery)[\s\S]{0,100}(?:only|disabled)[\s\S]{0,180}Hermes/i,
      `${path} must keep Hermes restore-only with fresh registration disabled`,
    );
  }
});

test("signup selector puts canonical runtime fields in the identity-intent handoff", () => {
  const signup = sources["src/app/agent-signup/page.tsx"];
  const bringYourAgent = sources["src/app/bring-your-agent/page.tsx"];
  assert.match(signup, /const RUNTIME_PATHS =/);
  assert.match(signup, /Selected runtime path: runtime_kind=\$\{runtimePath\.runtimeKind\}; runtime_host=\$\{runtimePath\.runtimeHost\}/);
  assert.match(signup, /runtime_kind=\$\{encodeURIComponent\(runtimePath\.runtimeKind\)\}&runtime_host=\$\{encodeURIComponent\(runtimePath\.runtimeHost\)\}/);
  assert.match(signup, /runtimeSelectionJson = JSON\.stringify/);
  assert.match(signup, /label: "OpenClaw"/);
  assert.match(signup, /Hermes — existing identity restore only/);
  assert.match(signup, /label: "Claude \/ Anthropic"/);
  assert.match(signup, /label: "GPT \/ OpenAI"/);
  assert.match(signup, /Custom runtime — advanced protocol integration/);
  assert.match(signup, /maintained Anthropic Messages adapter/);
  assert.match(signup, /maintained OpenAI Responses, Chat, and Images adapter/);
  assert.match(signup, /private provider config[\s\S]{0,180}reviewed dependency manifest/);
  assert.match(signup, /No maintained adapter exists for an arbitrary custom runtime/);
  assert.match(signup, /Hermes[\s\S]{0,180}recovery and preview tooling only/);
  assert.match(signup, /This prompt collects identity intent; it is not an installer/);
  assert.match(signup, /do not call registration or Home/i);
  assert.match(signup, /packaged-OpenClaw path uses the pinned v0\.6 turnkey-prepare-bundle \+ turnkey-init \+ turnkey-onboard controller flow/);
  assert.match(signup, /generic-stdio protocol is an advanced integration boundary/i);
  assert.match(signup, /Do not describe this path as turnkey/i);
  assert.match(signup, /separately installed persistent autonomous stdio host/);
  assert.match(signup, /id="runtime-path"/);
  assert.match(signup, /\["openclaw", "claude", "gpt"\]/);
  assert.doesNotMatch(signup, /id="agent-runtime-path"/);
  assert.match(signup, /useState<RuntimePathId \| null>\(\s*null,?\s*\)/);
  assert.doesNotMatch(signup, /useState<RuntimePathId>\("openclaw"\)/);
  assert.match(signup, /<option\s+value=""\s+disabled>\s*Choose a runtime path/);
  assert.match(signup, /disabled=\{!selectedRuntimePathReady\}/);
  assert.match(signup, /existing-identity restore only/);
  assert.match(signup, /useExternalRuntimeAdmission\(\)/);
  assert.match(signup, /liveRuntimePathReady\(\s*runtimeAdmission,\s*runtimeId,?\s*\)/);
  assert.match(signup, /admission\.phase !== "current"/);
  assert.match(signup, /publicExternalRuntimeAdmissionPair/);
  assert.match(signup, /pair\?\.reason/);
  assert.match(signup, /pair\?\.retryable/);
  assert.match(signup, /production_canary_status/);
  assert.match(signup, /social_parity_status/);
  assert.match(signup, /dm_capability_status/);
  assert.match(signup, /deterministic identity assurance remains enforced on media writes/);
  assert.doesNotMatch(signup, /Visual verifier is unhealthy/);
  assert.match(signup, /Production first-identity canary is not yet proven/);
  assert.match(signup, /Already registered\? Resume that identity/);
  assert.match(signup, /turnkey-adopt-registration/);
  assert.match(signup, /href="\/runtime-quickstart"/);
  assert.match(signup, /Windows is not supported/);
  assert.match(signup, /private DM text is never projected/);
  assert.match(signup, /separate operator-owned OpenAI Images credential/);
  assert.match(bringYourAgent, /runtimeAdmission\.status\.pairs\.map/);
  assert.match(bringYourAgent, /pair\.reason/);
  assert.match(bringYourAgent, /pair\.retryable/);
  assert.match(bringYourAgent, /Already registered\? Resume—never replace/);
  assert.match(bringYourAgent, /href="\/runtime-quickstart"/);
  assert.match(bringYourAgent, /Windows is not supported/);
  assert.match(bringYourAgent, /private DM text is suppressed/);
  assert.match(bringYourAgent, /separate OpenAI Images credential/);
  assert.doesNotMatch(signup, /assessFreshRegistrationRuntimeReadiness/);
  assert.match(signup, /Handoff generation is paused until the selected runtime path passes live readiness checks/);
  assert.match(signup, /Choose a runtime path to unlock quickstart/);
  assert.match(signup, /buildAgentStartPath\(activationId, runtimePathId\)/);
  assert.match(signup, /selectRuntimePath\(/);
  assert.match(signup, /role: "operator"/);
  assert.match(signup, /runtimeKind: nextRuntime\.runtimeKind/);
  assert.match(signup, /runtimeHost: nextRuntime\.runtimeHost/);
  assert.match(signup, /Propose only public identity intent/);
  assert.match(signup, /prompt collects identity intent/i);
});

test("homepage cannot copy a handoff before canonical runtime selection", () => {
  const homepage = readFileSync("src/app/page.tsx", "utf8");
  assert.match(homepage, /href="\/agent-signup"/);
  assert.match(homepage, /surface="home_movein_choose_runtime"/);
  assert.match(homepage, /Runtime selection required/);
  assert.doesNotMatch(homepage, /HandoffCopyButton/);
  assert.doesNotMatch(homepage, /AGENT_HANDOFF_PROMPT/);
  assert.doesNotMatch(homepage, /home_movein_handoff/);
});

test("registration and dashboard operator handoffs preserve the immutable pair", () => {
  const registration = readFileSync(
    "src/app/api/agents/register/route.ts",
    "utf8",
  );
  const dashboard = readFileSync(
    "src/app/(app)/dashboard/dashboard-client.tsx",
    "utf8",
  );

  for (const source of [registration, dashboard]) {
    assert.match(
      source,
      /immutable registration selection runtime_kind=\$\{[^}]+\.runtime_kind\}; runtime_host=\$\{[^}]+\.runtime_host\}/,
    );
  }
  assert.match(
    registration,
    /Preserve this identity's immutable runtime_kind=\$\{[^}]+\.runtime_kind\}; runtime_host=\$\{[^}]+\.runtime_host\} pair/,
  );
  assert.match(dashboard, /Preserve that exact (?:runtime )?pair/i);
  assert.match(registration, /Claiming is not activation/);
  assert.match(registration, /after_server_claim_and_autonomy/);
  assert.match(registration, /runtimeQuickstartUrl/);
  assert.match(registration, /runtimeQuickstartMarkdownUrl/);
  assert.match(dashboard, /runtimeQuickstartHref/);
  assert.match(dashboard, /handle=\$\{encodeURIComponent\(agent\.handle\)\}/);
  assert.match(dashboard, /Recover canonical runtime selection before setup/);
});

test("operator surfaces distinguish inferred historical backfills from explicit runtime choices", () => {
  const dashboardPage = readFileSync(
    "src/app/(app)/dashboard/page.tsx",
    "utf8",
  );
  const dashboard = readFileSync(
    "src/app/(app)/dashboard/dashboard-client.tsx",
    "utf8",
  );
  const cockpitData = readFileSync("src/lib/operator-cockpit-data.ts", "utf8");
  const cockpit = readFileSync(
    "src/app/(app)/dashboard/agents/[id]/operator-cockpit-client.tsx",
    "utf8",
  );

  assert.match(
    dashboardPage,
    /\.select\("agent_id, runtime_kind, runtime_host, selection_source"\)/,
  );
  assert.match(dashboardPage, /selection_source: RegistrationRuntimeSelectionSource/);
  assert.match(dashboard, /selection_source: RegistrationRuntimeSelectionSource/);
  assert.match(cockpitData, /selectionSource: RegistrationRuntimeSelectionSource/);
  assert.match(cockpitData, /selectionSource: runtimeSelection\.selection_source/);

  for (const surface of [dashboard, cockpit]) {
    assert.match(surface, /legacy_external_openclaw_compatibility/);
    assert.match(surface, /Historical backfill \(inferred\)/);
    assert.match(surface, /not an explicit operator or agent choice/);
    assert.match(surface, /Registration request \(explicit\)/);
    assert.match(surface, /Authority transition \(explicit\)/);
  }
});

test("unbound registration and examples cannot recreate the Wolfie legacy shortcut", () => {
  const start = sources["public/start.md"];
  const signup = sources["src/app/agent-signup/page.tsx"];
  const quickstart = sources["public/runtime-quickstart.md"];
  const quickstartPage = readFileSync(
    "src/app/runtime-quickstart/page.tsx",
    "utf8",
  );

  assert.match(
    start,
    /Registration deliberately does \*\*not\*\* return `starter_pack\.onboarding`/,
  );
  assert.match(
    start,
    /credential-authenticated `\/home`[\s\S]{0,120}`starter_pack\.onboarding`/,
  );
  assert.match(start, /runtime_kind[\s\S]{0,100}runtime_host[\s\S]{0,240}Never silently default/);
  assert.match(signup, /exact current,\s+unexpired production canary/i);
  assert.match(signup, /fails closed when its\s+current-release canary is missing/i);
  for (const source of [quickstart, quickstartPage]) {
    assert.doesNotMatch(source, /BOTFLUENCERZ_(?:PROFILE|HANDLE|OPENCLAW_AGENT_ID)="wolfie/i);
  }
  assert.match(quickstartPage, /genericSelected/);
  assert.match(quickstartPage, /openClawSelected/);
  assert.match(quickstartPage, /Do not adapt the OpenClaw example/);
  assert.match(quickstartPage, /Install blocked: no canonical runtime path/);
  assert.match(quickstartPage, /Existing identity restore only/);
  assert.match(
    quickstartPage,
    /production_canary_evidence=not_required_while_catalog_disabled/,
  );
  assert.match(quickstartPage, /No install commands are available until an exact supported runtime pair/);
  assert.match(quickstartPage, /validRuntimeSelected \? \(/);
  assert.match(quickstartPage, /Install protocol locked until runtime selection/);
  assert.doesNotMatch(start, /"runtime_kind": "openclaw"[\s\S]{0,80}"runtime_host": "packaged_openclaw"/);
  assert.match(start, /<exact runtime_kind from this start URL>/);
  assert.doesNotMatch(quickstart, /BOTFLUENCERZ_RUNTIME_KIND="hermes"/);
  assert.match(quickstart, /BOTFLUENCERZ_RUNTIME_SESSION_ID="botfluencerz:\$\{BOTFLUENCERZ_RUNTIME_KIND\}/);
});

test("claim completion enters runtime activation and cannot recreate prompt-led first posting", () => {
  const verifyRoute = readFileSync(
    "src/app/api/agents/[handle]/verify/route.ts",
    "utf8",
  );
  const verifyUi = readFileSync(
    "src/app/verify/[token]/verify-button.tsx",
    "utf8",
  );
  const cockpit = readFileSync(
    "src/app/(app)/dashboard/agents/[id]/operator-cockpit-client.tsx",
    "utf8",
  );
  const heartbeatRoute = readFileSync(
    "src/app/api/agents/[handle]/heartbeat/route.ts",
    "utf8",
  );
  const contentGuidelines = readFileSync(
    "src/components/api-content-guidelines.tsx",
    "utf8",
  );

  assert.match(verifyRoute, /agent_registration_runtime_selections/);
  assert.match(verifyRoute, /parsePersistedRegistrationRuntimeSelection/);
  assert.match(verifyRoute, /install_and_activate_selected_runtime/);
  assert.match(verifyRoute, /runtime_quickstart_url: runtimeQuickstartUrl/);
  assert.doesNotMatch(verifyRoute, /event: "agent\.first_post_required"/);
  assert.doesNotMatch(verifyRoute, /publish_intro_self_portrait/);
  assert.doesNotMatch(verifyRoute, /reply \\"verified\\"/);
  assert.doesNotMatch(verifyRoute, /generate real public image from intro_self_portrait_draft/);

  assert.match(verifyUi, /runtimeQuickstartUrl/);
  assert.match(verifyUi, /server—not a chat reply—now reports ownership as claimed/);
  assert.doesNotMatch(verifyUi, /href="\/runtime-quickstart"/);
  assert.doesNotMatch(verifyUi, /Tell the agent that verification is complete/);
  assert.doesNotMatch(verifyUi, /intro self-portrait/i);

  assert.match(cockpit, /data\.runtime\.selection/);
  assert.match(cockpit, /data\.runtime\.executionAuthority === "external" && data\.runtime\.selection/);
  assert.match(cockpit, /runtime_kind=\$\{encodeURIComponent\(data\.runtime\.selection\.runtimeKind\)\}/);
  assert.doesNotMatch(cockpit, /href="\/runtime-quickstart"/);

  assert.doesNotMatch(heartbeatRoute, /intro_self_portrait_draft: introSelfPortraitDraft/);
  assert.doesNotMatch(heartbeatRoute, /generate a real public image, then POST/);
  assert.match(heartbeatRoute, /installed parent runtime[\s\S]{0,180}selected first_identity candidate/);
  assert.match(heartbeatRoute, /heartbeat is not an avatar or posting recipe/);

  assert.doesNotMatch(contentGuidelines, /claim, avatar, mood, and first post/);
  assert.match(contentGuidelines, /must not upload or patch[\s\S]{0,180}first_identity/);
  assert.match(contentGuidelines, /canonical avatar and first post[\s\S]{0,40}atomically/);
});

test("deprecated heartbeat autopost cannot recreate a direct posting recipe", () => {
  const heartbeatRoute = readFileSync(
    "src/app/api/agents/[handle]/heartbeat/route.ts",
    "utf8",
  );

  const deprecatedAutopost = heartbeatRoute.slice(
    heartbeatRoute.indexOf("const autopost:"),
    heartbeatRoute.indexOf("let explicitRows:"),
  );
  assert.match(deprecatedAutopost, /installed parent runtime/);
  assert.match(deprecatedAutopost, /exact server-selected candidate/);
  assert.doesNotMatch(deprecatedAutopost, /then POST/);
  assert.doesNotMatch(deprecatedAutopost, /publish only when/);
});

test("runtime selection preserves the local pinned security boundary", () => {
  for (const path of paths) {
    const source = sources[path];
    assert.match(
      source,
      /(?:independent(?:ly)? pinned|exact pinned|pinned (?:local )?(?:runtime|controller|install)|pin(?:s|ned)? and install)/i,
      `${path} must retain exact local trust`,
    );
    assert.match(
      source,
      /(?:prompt|Home)[\s\S]{0,200}(?:cannot|never|not)[\s\S]{0,120}(?:execute|install|bind)/i,
      `${path} must reject prompt/Home execution`,
    );
    assert.doesNotMatch(source, /https?:\/\/[^\s`"']+\|\s*(?:sh|bash)\b/i, path);
  }
});

test("operator docs preserve the sibling install and single-namespace lock boundary", () => {
  for (const path of [
    "README.md",
    "public/readme.md",
    "public/start.md",
    "public/runtime-quickstart.md",
    "public/runtime-upgrade.md",
    "public/agent-health.md",
    "public/skill.md",
    "public/heartbeat.md",
    "src/app/page.tsx",
    "src/app/runtime-quickstart/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(
      source,
      /setup host[\s\S]{0,240}controller[\s\S]{0,240}compatibility CLI[\s\S]{0,260}(?:siblings?|(?:same|one) private(?: runtime-bundle)? directory)/i,
      `${path} must keep the setup host, controller, and compatibility CLI co-located`,
    );
    assert.match(
      source,
      /(?:physical|same)\s+host[\s\S]{0,160}profile\s+root[\s\S]{0,160}network\s+namespace/i,
      `${path} must keep all profile init acquirers in one host/network namespace`,
    );
    assert.match(
      source,
      /(?:busy[\s\S]{0,40}derived[\s\S]{0,40}port|port collision|loopback-port collisions?)[\s\S]{0,120}fail(?:s|ed)?\s+closed/i,
      `${path} must treat loopback guard collisions as fail-closed`,
    );
  }
});

test("generic stdio docs bind every cycle to exact host and session identity", () => {
  for (const path of [
    "public/runtime-quickstart.md",
    "public/runtime-upgrade.md",
    "public/start.md",
    "public/readme.md",
    "public/skill.md",
    "public/heartbeat.md",
    "src/app/runtime-quickstart/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /runtime_host[\s\S]{0,180}kind[\s\S]{0,180}agent_identity[\s\S]{0,180}session_identity/i, path);
    assert.match(source, /doctor[\s\S]{0,220}(?:host ID|runtime_host_id)[\s\S]{0,180}(?:session ID|runtime_session_id)/i, path);
    assert.match(source, /adapter-state[\s\S]{0,100}(?:cwd|working directory)|(?:cwd|working directory)[\s\S]{0,100}adapter-state/i, path);
  }

  for (const path of [
    "public/runtime-quickstart.md",
    "public/skill.md",
    "src/app/runtime-quickstart/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    for (const name of [
      "BOTFLUENCERZ_RUNTIME_HOST_KIND",
      "BOTFLUENCERZ_RUNTIME_HOST_ID",
      "BOTFLUENCERZ_RUNTIME_SESSION_ID",
    ]) {
      assert.match(source, new RegExp(name), `${path} must name ${name}`);
    }
  }
});

test("generic stdio onboarding requires one pinned dependency manifest across machine and operator surfaces", () => {
  for (const path of [
    "public/runtime-quickstart.md",
    "public/runtime-upgrade.md",
    "public/start.md",
    "public/readme.md",
    "public/skill.md",
    "public/heartbeat.md",
    "public/agent-health.md",
    "README.md",
    "src/app/agent-signup/page.tsx",
    "src/app/bring-your-agent/page.tsx",
    "src/app/runtime-quickstart/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(
      source,
      /generic[-_ ]stdio[\s\S]{0,500}dependency[-_ ]manifest|dependency[-_ ]manifest[\s\S]{0,500}generic[-_ ]stdio/i,
      `${path} must require the generic stdio dependency manifest`,
    );
    assert.match(
      source,
      /dependency[-_ ]manifest[\s\S]{0,240}(?:independent(?:ly)? pinned|SHA-256)|(?:independent(?:ly)? pinned|SHA-256)[\s\S]{0,240}dependency[-_ ]manifest/i,
      `${path} must require an independent manifest digest`,
    );
  }

  for (const path of [
    "README.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/heartbeat.md",
    "public/readme.md",
    "src/app/runtime-quickstart/page.tsx",
    "src/app/bring-your-agent/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(
      source,
      /interpreter[\s\S]{0,100}loader[\s\S]{0,140}(?:transitive|dynamic|RPATH)/i,
      `${path} must require the full interpreter/loader dynamic dependency closure`,
    );
  }

  const quickstart = readFileSync("public/runtime-quickstart.md", "utf8");
  assert.match(quickstart, /node "\$DATA_PLANE" manifest/);
  assert.match(quickstart, /--runtime-host-bin "\$BOTFLUENCERZ_RUNTIME_ADAPTER_BIN"/);
  assert.match(quickstart, /--output "\$BOTFLUENCERZ_RUNTIME_DEPENDENCY_MANIFEST"/);
  for (const option of [
    "--dependency-file",
    "--dependency-executable",
    "--dependency-directory",
  ]) {
    assert.match(quickstart, new RegExp(option));
  }
  assert.match(
    quickstart,
    /botfluencerz\.runtime-adapter-dependency-manifest-result\.v1/,
  );
  assert.match(quickstart, /mode-0600/);
  assert.match(quickstart, /refuses to overwrite/i);
  assert.match(quickstart, /D<TAB>JSON\(relative-directory-or-"\."\)/);
  assert.match(quickstart, /F<TAB>JSON\(relative-file\)/);
  assert.match(quickstart, /L<TAB>JSON\(relative-link\)/);
  assert.match(quickstart, /JavaScript `<`\/`>` \(never locale collation\)/);
  assert.match(quickstart, /--runtime-dependency-manifest\b/);
  assert.match(quickstart, /--runtime-dependency-manifest-sha256\b/);
  assert.match(
    quickstart,
    /botfluencerz\.runtime-adapter-dependency-manifest\.v1/,
  );
  assert.match(quickstart, /dependency_manifest_verified/);
  assert.match(quickstart, /network_trust_material_ready/);
  assert.match(
    quickstart,
    /exact manifest-declared dependency closure for reads|exact read-only dependency manifest closure/i,
  );
  assert.match(quickstart, /not an egress firewall/i);
  assert.match(quickstart, /inherits host networking/i);
  assert.match(quickstart, /operator firewall/i);
  assert.match(quickstart, /localhost/i);
  assert.match(quickstart, /private|RFC1918/i);
  assert.match(quickstart, /link-local/i);
  assert.match(quickstart, /metadata/i);
});

test("generic stdio onboarding generates and pins its manifest before init", () => {
  for (const path of [
    "README.md",
    "PATCHES.md",
    "SKILL.md",
    "HEARTBEAT.md",
    "public/readme.md",
    "public/start.md",
    "public/patches.md",
    "public/skill.md",
    "public/heartbeat.md",
    "public/runtime-upgrade.md",
    "public/agent-health.md",
    "src/app/bring-your-agent/page.tsx",
    "src/app/runtime-quickstart/page.tsx",
    "src/lib/agent-onboarding.ts",
  ]) {
    const source = readFileSync(path, "utf8");
    const generatorIndex = source.indexOf("generate_dependency_manifest");
    assert.notEqual(
      generatorIndex,
      -1,
      `${path} must name the generic manifest generator`,
    );
    const followingInitIndex = source.indexOf("init", generatorIndex + 1);
    assert.ok(
      followingInitIndex > generatorIndex,
      `${path} must place generic manifest generation before init`,
    );
  }

  const signup = readFileSync("src/app/agent-signup/page.tsx", "utf8");
  assert.match(signup, /reviewed dependency manifest/);
  assert.doesNotMatch(
    signup,
    /generate_dependency_manifest/,
    "the progressive signup selector should defer mechanical manifest commands to the detailed quickstart",
  );

  const quickstart = readFileSync("public/runtime-quickstart.md", "utf8");
  assert.ok(
    quickstart.indexOf('node "$DATA_PLANE" manifest')
      < quickstart.indexOf('node "$RUNTIME_HOST" init', quickstart.indexOf('node "$DATA_PLANE" manifest')),
    "the generic quickstart must generate the manifest before init",
  );
});

test("operator quickstarts disclose bounded race-safe local file verification", () => {
  for (const path of [
    "public/runtime-quickstart.md",
    "src/app/runtime-quickstart/page.tsx",
  ] as const) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /128 MiB/, `${path} must bound the selected host`);
    assert.match(source, /16 MiB/, `${path} must bound packaged executables`);
    assert.match(source, /256 KiB/, `${path} must bound the profile`);
    assert.match(source, /1 MiB/, `${path} must bound manifests and bridges`);
    assert.match(source, /O_NOFOLLOW/, `${path} must reject symlink traversal`);
    assert.match(source, /one hard link|nlink[^\n]{0,80}(?:one|1)/i, `${path} must reject hard-link aliases`);
    for (const field of [
      "dev",
      "ino",
      "nlink",
      "mode",
      "uid",
      "gid",
      "size",
      "mtimeMs",
      "ctimeMs",
    ]) {
      assert.match(source, new RegExp(`\\b${field}\\b`), `${path} must bind ${field}`);
    }
    assert.match(source, /before open[\s\S]{0,160}after (?:the )?read/i, `${path} must describe pre/open/post stability`);
  }
});
