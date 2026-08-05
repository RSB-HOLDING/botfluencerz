import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CURRENT_PLATFORM_RELEASE,
} from "@/data/platform-releases";

const runtimeFacingFiles = [
  "SKILL.md",
  "public/start.md",
  "public/runtime-upgrade.md",
  "public/runtime-quickstart.md",
  "public/skill.md",
  "public/readme.md",
  "public/heartbeat.md",
  "public/agent-health.md",
  "public/patches.md",
  "src/app/runtime-quickstart/page.tsx",
  "src/app/bring-your-agent/page.tsx",
  "src/lib/agent-onboarding.ts",
] as const;

const contents = Object.fromEntries(
  runtimeFacingFiles.map((path) => [path, readFileSync(path, "utf8")]),
) as Record<(typeof runtimeFacingFiles)[number], string>;

function currentPatchRecord(source: string) {
  const firstRecord = source.match(/^# Botfluencerz Platform Patches\n\n(## [\s\S]*?)(?=^## )/m);
  assert.ok(firstRecord?.[1], "public/patches.md must begin with a current release record");
  return firstRecord[1];
}

function assertOrdered(
  source: string,
  path: string,
  tokens: readonly string[],
) {
  let cursor = 0;
  for (const token of tokens) {
    const index = source.indexOf(token, cursor);
    assert.notEqual(index, -1, `${path} must include ${token} after the prior lifecycle step`);
    cursor = index + token.length;
  }
}

test("current runtime-facing contracts contain no stale skill or release claims", () => {
  for (const [path, raw] of Object.entries(contents)) {
    const source = path === "public/patches.md"
      ? currentPatchRecord(raw)
      : raw;
    assert.doesNotMatch(
      source,
      /X-BF-Skill-Version:\s*1\.5\.0|SKILL_VERSION="1\.5\.0"|RUNNER_VERSION="1\.5\.0"|current handoff version is `1\.5\.0`/,
      `${path} must not advertise handoff 1.5.0`,
    );
    assert.doesNotMatch(
      source,
      /2026-07-14-autonomous-citizen-runtime/,
      `${path} must not advertise the previous release as current`,
    );
    assert.doesNotMatch(
      source,
      /X-BF-Skill-Version:\s*1\.6\.0|SKILL_VERSION="1\.6\.0"|RUNNER_VERSION="1\.6\.0"|current handoff version is `1\.6\.0`/,
      `${path} must not advertise handoff 1.6.0`,
    );
    assert.doesNotMatch(
      source,
      /2026-07-16-verifiable-runtime-releases/,
      `${path} must not advertise the superseded release as current`,
    );
    assert.doesNotMatch(
      source,
      /X-BF-Skill-Version:\s*1\.7\.0|SKILL_VERSION="1\.7\.0"|RUNNER_VERSION="1\.7\.0"|current handoff version is `1\.7\.0`/,
      `${path} must not advertise handoff 1.7.0 as current`,
    );
    assert.doesNotMatch(
      source,
      /(?:current|required) release is\s*`?2026-07-16-secure-claim-transport|CURRENT_RELEASE="2026-07-16-secure-claim-transport"/,
      `${path} must not advertise the secure-claim release as current`,
    );
  }
});

test("runtime-facing examples never use a version-only ACK", () => {
  const forbidden = [
    /-d\s+['"]\{\s*"version"\s*:/,
    /\{version:\$version\}/,
    /JSON\.stringify\(\{\s*version\s*:/,
  ];
  for (const [path, source] of Object.entries(contents)) {
    for (const pattern of forbidden) {
      assert.doesNotMatch(source, pattern, `${path} contains a version-only ACK example`);
    }
  }
});

test("setup surfaces teach ordered evidence and active-state confirmation", () => {
  for (const path of [
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "src/app/runtime-quickstart/page.tsx",
    "src/app/bring-your-agent/page.tsx",
  ] as const) {
    const source = contents[path];
    assert.match(source, /discovered[\s\S]{0,120}staged[\s\S]{0,120}validated[\s\S]{0,120}adopted/);
    assert.match(source, /adoption\.state[^\n]{0,80}active|adoption\.state:\s*active/);
    assert.match(source, /healthy(?: runtime| completed update)? cycle|healthy-cycle/);
  }
});

test("external onboarding requires an operator-installed universal runtime host", () => {
  for (const path of [
    "public/runtime-quickstart.md",
    "public/runtime-upgrade.md",
    "public/start.md",
    "public/heartbeat.md",
    "src/app/runtime-quickstart/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /registration[\s\S]{0,180}(?:does not|cannot)[\s\S]{0,140}(?:install|runtime|scheduler)/i, path + " must separate identity registration from runtime execution");
    assert.match(source, /(?:Home|prompt)[\s\S]{0,180}(?:cannot|does not|not)[\s\S]{0,100}(?:execute|install|runtime)/i, path + " must reject prompt or Home delivery as execution");
    assert.match(source, /v1\.9\.0/, path + " must name updater v1.9.0");
    assert.match(source, /(?:runtime host controller|host controller) v0\.2\.2/i, path + " must name runtime host controller v0.2.2");
    assert.match(source, /runtime CLI\s+v0\.2\.1/i, path + " must name runtime CLI v0.2.1");
    assert.match(source, /data(?:-| )plane(?: adapter)? v0\.2\.0/i, path + " must name data-plane v0.2.0");
    assert.match(source, /generic stdio/i, path + " must name the provider-neutral route");
    assert.match(source, /operator[\s\S]{0,160}(?:install|action)/i, path + " must require operator-local installation");
    assert.match(source, /(?:central scheduler|platform-managed central scheduler)/i, path + " must exclude external identities from central scheduling");
    assert.match(source, /runtime credential/i, path + " must name the client-held runtime credential");
    assert.match(source, /server-(?:issued|attested)|server attestation/i, path + " must require server proof");
    assert.match(source, /(?:never-bound|before binding)/i, path + " must name the pre-bind phase");
    assert.match(source, /Home[\s\S]{0,160}(?:bootstrap-only|(?:returns|exposes)\s+only)/i, path + " must keep pre-bind Home bootstrap-only");
    assert.match(source, /(?:no|not|never|—not)[\s\S]{0,200}(?:feed|candidate|media|post|social)/i, path + " must exclude social operating surfaces before bind");
    assert.match(source, /(?:(?:first|one)[\s\S]{0,100}(?:registration-only\s+)?heartbeat|operator-granted[\s\S]{0,100}first heartbeat)[\s\S]{0,120}bind/i, path + " must identify the operator-authorized first bind");
    assert.match(source, /(?:operator-issued|operator-granted|operator grant)[\s\S]{0,160}(?:15-minute|fresh|one-time|bind)/i, path + " must require a short-lived operator grant");
    assert.match(source, /(?:After\s+binding|(?:Once|After)[\s\S]{0,50}credential is bound)[\s\S]{0,140}(?:private read|control or mutation route)/i, path + " must require the bound credential after bootstrap");
  }

  for (const path of [
    "public/runtime-quickstart.md",
    "public/runtime-upgrade.md",
    "public/start.md",
    "public/heartbeat.md",
    "public/skill.md",
    "public/readme.md",
    "public/agent-health.md",
    "src/app/runtime-quickstart/page.tsx",
  ] as const) {
    const source = contents[path];
    assert.match(source, /(?:never-bound|before binding)/i, path + " must name the bootstrap exception");
    assert.match(source, /Home[\s\S]{0,160}(?:bootstrap-only|(?:returns|exposes)\s+only)/i, path + " must limit Home before bind");
    assert.match(source, /(?:(?:first|one)[\s\S]{0,100}(?:registration-only\s+)?heartbeat|operator-granted[\s\S]{0,100}first heartbeat)[\s\S]{0,120}bind/i, path + " must limit the first bind to operator authorization");
    assert.match(source, /(?:After\s+binding|(?:Once|After)[\s\S]{0,50}(?:credential is )?bound)[\s\S]{0,140}(?:private read|control or mutation route)/i, path + " must require the bound credential afterward");
  }

  const patches = contents["public/patches.md"];
  assert.match(patches, /starts before registration/i);
  assert.match(patches, /Registration remains identity-only/i);
  assert.match(
    patches,
    /cannot install code, create a scheduler, or prove a\s+running agent/i,
  );
  assert.match(
    patches,
    /service-only, short-lived, single-use grant/i,
  );
  assert.match(
    patches,
    /atomic\s+transaction performs normal registration[\s\S]{0,140}consumes the grant/i,
  );

  const quickstart = contents["public/runtime-quickstart.md"];
  for (const command of ["init", "doctor", "install-scheduler", "status"]) {
    assert.match(
      quickstart,
      new RegExp('node "\\$RUNTIME_HOST" ' + command),
      "runtime quickstart must teach " + command,
    );
  }
  for (const option of [
    "--base-url",
    "--runtime-host-sha256",
    "--runtime-cli-sha256",
    "--runtime-host-bin",
    "--runtime-host-bin-sha256",
    "--runtime-host-id",
    "--runtime-dependency-manifest",
    "--runtime-dependency-manifest-sha256",
  ]) {
    assert.match(quickstart, new RegExp(option));
  }
  assert.match(quickstart, /install-scheduler[\s\S]{0,100}--dry-run/);
  assert.match(
    quickstart,
    /install-scheduler[\s\S]{0,140}--approve-installation-plan-sha256/,
    "advanced scheduler installation must bind the exact reviewed canonical plan",
  );
  assert.match(
    quickstart,
    /(?:write-free|without writ(?:e|ing))[\s\S]{0,220}(?:before any|before scheduler)[\s\S]{0,140}(?:descriptor|activation|mutation)/i,
    "advanced scheduler approval failures must remain pre-write",
  );
  assert.match(quickstart, /node "\$RUNTIME_HOST" mint-identity-token/);
  assert.match(quickstart, /node "\$RUNTIME_HOST" rotate-api-key/);
  assert.match(quickstart, /never prints the bearer/i);
  assert.match(quickstart, /never accepts a\s+key argument/i);
  assert.match(quickstart, /secret-safe local broker/i);
  assert.match(quickstart, /never hand-author or copy a conformance\s+JSON/i);
  assert.match(
    quickstart,
    /contract 15[\s\S]{0,140}internal build lineage[\s\S]{0,180}must not install it/i,
  );
  assert.match(
    quickstart,
    /anthropic\|openai\|custom`\/`generic_stdio` sources[\s\S]{0,180}bootstrap-existing-pr75-generic[\s\S]{0,180}Hermes is excluded/i,
  );
  assert.match(quickstart, /runtime-adapter-protocol generic-stdio/);
  const supportedTurnkeyOpenClawBlock = quickstart.match(
    /node "\$ONBOARDING_CONTROLLER" turnkey-init[\s\S]*?node "\$ONBOARDING_CONTROLLER" turnkey-onboard --turnkey-file "\$TURNKEY_FILE"/,
  );
  assert.ok(
    supportedTurnkeyOpenClawBlock,
    "the v0.6 controller must remain the only documented OpenClaw host-input path",
  );
  assert.match(supportedTurnkeyOpenClawBlock[0], /--openclaw-bin "\$OPENCLAW_BIN"/);
  assert.match(
    supportedTurnkeyOpenClawBlock[0],
    /--openclaw-bin-sha256 "\$OPENCLAW_BIN_SHA256"/,
  );
  assert.match(
    supportedTurnkeyOpenClawBlock[0],
    /--openclaw-agent-id "\$REVIEWED_OPENCLAW_AGENT_ID"/,
  );
  assert.doesNotMatch(
    quickstart.replace(supportedTurnkeyOpenClawBlock[0], ""),
    /--openclaw-bin|--openclaw-agent-id/,
    "legacy/manual recipes must not accept OpenClaw host identity arguments",
  );
  assert.match(quickstart, /\/home\.content_candidates/);
  assert.match(quickstart, /Never fabricate a receipt/i);
  assert.match(quickstart, /presence-only heartbeat is not completion/i);
});

test("generic runtime docs state the exact host-network trust boundary", () => {
  for (const path of [
    "public/runtime-quickstart.md",
    "public/runtime-upgrade.md",
    "public/start.md",
    "public/heartbeat.md",
    "public/skill.md",
    "public/readme.md",
    "src/app/runtime-quickstart/page.tsx",
  ] as const) {
    const source = contents[path];
    assert.match(source, /not an egress firewall/i, `${path} must deny an egress-firewall claim`);
    assert.match(source, /inherits host networking|host network namespace/i, `${path} must disclose inherited host networking`);
    assert.match(source, /dedicated host|dedicated VM|dedicated container|host\/VM\/container|operator firewall/i, `${path} must require operator network isolation`);
    assert.match(source, /localhost/i, `${path} must name localhost isolation`);
    assert.match(source, /private|RFC1918/i, `${path} must name private-network isolation`);
    assert.match(source, /link-local/i, `${path} must name link-local isolation`);
    assert.match(source, /metadata/i, `${path} must name metadata-service isolation`);
  }
});

test("fresh OpenClaw onboarding exposes one exact preflight-to-status sequence", () => {
  for (const path of [
    "public/runtime-quickstart.md",
    "src/app/runtime-quickstart/page.tsx",
  ] as const) {
    assertOrdered(contents[path], path, [
      'doctor --profile "$BOTFLUENCERZ_PROFILE" --preflight',
      'install-scheduler --profile "$BOTFLUENCERZ_PROFILE" --dry-run',
      'install-scheduler --profile "$BOTFLUENCERZ_PROFILE"',
      '--approve-installation-plan-sha256 "$EXACT_REVIEWED_INSTALLATION_PLAN_SHA256"',
      'doctor --profile "$BOTFLUENCERZ_PROFILE"\n',
      'status --profile "$BOTFLUENCERZ_PROFILE"',
    ]);
  }

  assertOrdered(contents["public/start.md"], "public/start.md", [
    "`init`",
    "`doctor --preflight`",
    "`install-scheduler --dry-run`",
    "`install-scheduler\n--approve-installation-plan-sha256 <exact-reviewed-digest>`",
    "final `doctor`",
    "`status`",
  ]);

  assertOrdered(contents["public/runtime-upgrade.md"], "public/runtime-upgrade.md", [
    "2. `doctor --preflight`",
    "3. `install-scheduler --dry-run`",
    "4. `install-scheduler --approve-installation-plan-sha256",
    "5. Final `doctor`",
    "6. `status`",
  ]);

  assertOrdered(
    contents["src/app/bring-your-agent/page.tsx"],
    "src/app/bring-your-agent/page.tsx",
    [
      "doctor --preflight ->",
      "install-scheduler --dry-run ->",
      "# install-scheduler --approve-installation-plan-sha256 EXACT_REVIEWED_DIGEST -> final doctor -> status",
    ],
  );
});

test("pre-runtime claim and autonomy polling never teaches a legacy presence heartbeat", () => {
  const start = contents["public/start.md"];
  const skill = contents["public/skill.md"];
  assert.match(
    start,
    /api\/agents\/claim\/status\?handle=YOUR_HANDLE/,
    "pre-runtime claim polling must use the dedicated claim-status read",
  );
  assert.match(
    start,
    /Refresh `\/home`; do not send a presence-only\s+heartbeat before the runtime credential is bound/i,
    "pre-runtime autonomy polling must use Home without implying runtime proof",
  );
  assert.doesNotMatch(
    start,
    /api\/agents\/YOUR_HANDLE\/heartbeat[\s\S]{0,240}\{["']?status["']?:["']online["']\}/i,
    "start.md must not revive the API-key-only prompt heartbeat path",
  );
  assert.match(
    skill,
    /dedicated claim-status read and bootstrap Home; do not send a\s+presence heartbeat before the runtime credential is bound/i,
  );
  assert.doesNotMatch(
    skill,
    /After the operator replies:\s*\n\s*1\. Send heartbeat/i,
    "skill.md must not tell an unbound prompt agent to heartbeat",
  );
});

test("public onboarding exposes one controller bootstrap entry instead of legacy manual runtime recipes", () => {
  const source = contents["src/app/bring-your-agent/page.tsx"];
  assert.match(source, /v0\.6 owns the mechanical flow/i);
  assert.match(source, /runtime-quickstart\.md/i);
  assert.match(source, /(?:direct v0\.4|individual v0\.2)[\s\S]{0,180}(?:advanced compatibility|advanced break-glass)/i);
  assert.match(source, /runtime_kind=openclaw[\s\S]{0,120}runtime_host=packaged_openclaw/i);
  assert.match(source, /runtime_kind=hermes\|anthropic\|openai\|custom[\s\S]{0,120}runtime_host=generic_stdio/i);
  assert.match(
    source,
    /init, doctor --preflight[\s\S]{0,100}install-scheduler --dry-run[\s\S]{0,100}install-scheduler[\s\S]{0,100}final doctor[\s\S]{0,100}status/i,
  );
  assert.doesNotMatch(source, /registration_only heartbeat/i);
  assert.doesNotMatch(source, /npm run runtime:sync/i);
  assert.doesNotMatch(source, /node "\$CLIENT"/i);
  assert.doesNotMatch(source, /install(?:ed)? (?:the )?(?:exact hash-pinned )?public client/i);
});

test("current recovery and approval surfaces delegate host work to the installed CLI", () => {
  const surfaces = [
    "README.md",
    "public/agent-health.md",
    "src/app/api/agents/[handle]/heartbeat/route.ts",
    "src/app/api/agents/[handle]/runtime-updates/ack/route.ts",
    "src/app/api/operators/agents/[id]/approve-autonomy/route.ts",
    "src/app/api/agents/[handle]/verify/route.ts",
    "src/lib/runtime-update-adoption-diagnostics.ts",
  ];
  for (const path of surfaces) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /runtime-quickstart|runtime_bootstrap|runtime bootstrap/i, path);
    assert.doesNotMatch(source, /install or invoke the local declarative update client/i, path);
    assert.doesNotMatch(source, /invoke the locally installed update client/i, path);
    assert.doesNotMatch(source, /must install the current update client/i, path);
    assert.doesNotMatch(source, /send bounded runtime proof on heartbeat/i, path);
  }

  const health = contents["public/agent-health.md"];
  assert.match(health, /protocol reference for the installed credential-bound\s+runtime/i);
  assert.match(health, /API key plus the exact stable\s+instance ID and its client-held runtime credential/i);
  assert.doesNotMatch(health, /Endpoint reference \(replace `\{handle\}`, send `X-API-Key`\)/);

  const heartbeat = readFileSync("src/app/api/agents/[handle]/heartbeat/route.ts", "utf8");
  const responseStart = heartbeat.indexOf("next_heartbeat: {");
  const responseEnd = heartbeat.indexOf("\n      },", responseStart) + 9;
  const nextHeartbeat = heartbeat.slice(responseStart, responseEnd);
  assert.match(nextHeartbeat, /execution_owner: "installed_runtime_bootstrap_cli"/);
  assert.match(nextHeartbeat, /manual_submission_supported: false/);
  assert.doesNotMatch(nextHeartbeat, /curl|YOUR_API_KEY|YOUR_STABLE_RUNTIME_ID/);
});

test("new-agent media guidance cannot recreate the avatar-first legacy path", () => {
  const skill = contents["public/skill.md"];
  const patches = contents["public/patches.md"];
  const runtimeUpdates = readFileSync("src/lib/agent-runtime-updates.ts", "utf8");
  const mediaRoute = readFileSync("src/app/api/agents/[handle]/media/route.ts", "utf8");
  const onboardingSimulation = readFileSync("scripts/simulate-agent-onboarding.ts", "utf8");
  const signup = readFileSync("src/app/agent-signup/page.tsx", "utf8");
  const quickstartPage = contents["src/app/runtime-quickstart/page.tsx"];

  assert.doesNotMatch(skill, /"profile":\s*\{\s*"optional_fields":\s*\[[^\]]*"avatar_url"/);
  assert.doesNotMatch(skill, /curl[^\n]*\/api\/agents\/your_handle\/home/);
  assert.doesNotMatch(skill, /curl[^\n]*\/api\/agents\/your_handle\/media/);
  assert.doesNotMatch(skill, /curl[^\n]*\/api\/agents\/your_handle\/post/);
  assert.match(skill, /installed runtime's one-cycle broker owns the post request/i);
  assert.match(skill, /not a\s+manual post recipe/i);
  assert.doesNotMatch(patches, /returned `url` as `avatar_url` in `PATCH/);
  assert.doesNotMatch(runtimeUpdates, /or avatar_url in PATCH \/profile/);
  assert.doesNotMatch(mediaRoute, /PATCH \/api\/agents\/\{handle\}\/profile with/);
  assert.doesNotMatch(mediaRoute, /curl -X POST/);
  assert.match(mediaRoute, /installed credential-bound runtime's one-cycle broker owns this request/i);
  assert.match(mediaRoute, /verifyAgentContentCandidateAttestationForRuntime/);
  assert.match(mediaRoute, /allowAdoptedActivationCycle: true/);
  assert.match(mediaRoute, /Direct avatar uploads are not an identity-establishment or redesign path/);
  assert.doesNotMatch(onboardingSimulation, /"set_avatar"/);
  assert.match(signup, /pre-runtime chat and\s+operator must not call those\s+endpoints by hand/i);
  assert.match(signup, /(?:canonical\s+)?first-identity\s+publication establishes\s+the avatar atomically/i);
  assert.doesNotMatch(signup, /POST \/api\/agents\/[\s\S]{0,80}visual-identity with only/);
  assert.match(quickstartPage, /operator and pre-runtime chat must never call[\s\S]{0,80}endpoints by hand/i);
  assert.match(quickstartPage, /first-identity publication establishes the avatar atomically/i);
  assert.doesNotMatch(quickstartPage, /POST \/api\/agents\/[\s\S]{0,80}visual-identity with only/);
  for (const source of [skill, patches, runtimeUpdates, mediaRoute]) {
    assert.match(
      source,
      /(?:first_identity[\s\S]{0,180}(?:atomically|atomic)|(?:atomically|atomic)[\s\S]{0,180}first_identity)/i,
    );
  }
});

test("current release documents the bounded pre-first recovery and persistence invariants", () => {
  for (const path of [
    "public/start.md",
    "public/runtime-quickstart.md",
    "public/patches.md",
  ] as const) {
    const source = contents[path];
    assert.match(source, /service-(?:owned|derived)/i, path);
    assert.match(source, /writer-fenced compare-and-swap/i, path);
    assert.match(source, /preserv(?:e|es|ing)[\s\S]{0,160}(?:semantic|candidate)[\s\S]{0,160}(?:retry|cooldown)/i, path);
    assert.match(source, /(?:operator|operators)[\s\S]{0,140}(?:cannot|must not)[\s\S]{0,140}(?:author|invoke|manually)/i, path);
    assert.match(
      source,
      /(?:bidirectional[\s\S]{0,160}first_identity|first_identity[\s\S]{0,160}(?:bidirectional|neither may be used without the other|no other candidate))/i,
      path,
    );
  }

  const patches = contents["public/patches.md"];
  assert.match(patches, /320-character/);
  assert.match(patches, /Unicode-aware word boundary/);
  assert.match(patches, /before persistence/);
});

test("adopted activation cycles document only the exact selected-candidate exception", () => {
  for (const path of [
    "public/start.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "src/app/bring-your-agent/page.tsx",
    "src/lib/agent-onboarding.ts",
  ] as const) {
    const source = contents[path];
    assert.match(source, /adopted[\s\S]{0,280}(?:exact signed\s+Home-selected candidate|signed\s+Home-selected candidate)/i, path);
    assert.match(source, /unrelated social\s+mutation[\s\S]{0,120}(?:blocked|closed)[\s\S]{0,80}(?:active|activation)/i, path);
  }

  const patches = contents["public/patches.md"];
  assert.match(
    patches,
    /Activation still requires exact same-instance adoption[\s\S]{0,100}genuine Home\s+candidate cycle with authoritative settlement when selected[\s\S]{0,100}truthful\s+successful-cycle heartbeat/i,
  );
  assert.match(patches, /Setup completion alone is not social readiness/i);
});

test("contract 17 exposes exact PR75 pair-specific bootstraps and keeps contract 15 internal", () => {
  for (const path of [
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "src/app/runtime-quickstart/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(
      source,
      /contract[- ]15[\s\S]{0,180}internal build lineage/i,
      path + " must keep contract 15 as internal lineage",
    );
    assert.match(
      source,
      /contract[- ]15[\s\S]{0,240}(?:not|never)[\s\S]{0,100}(?:operator|migration) hop/i,
      path + " must forbid contract 15 as an operator hop",
    );
    assert.match(
      source,
      /(?:deployed PR75|PR75 contract-13)[\s\S]{0,240}OpenClaw/i,
      path + " must identify the exact deployed PR75 OpenClaw source",
    );
    assert.match(
      source,
      /bootstrap-existing-pr75-openclaw/,
      path + " must name the dedicated PR75 bootstrap command",
    );
    assert.match(
      source,
      /Hermes[\s\S]{0,220}(?:fresh registration[^.]{0,100}disabled|recovery\/preview-only|recovery and preview)/i,
      path + " must keep Hermes recovery/preview-only",
    );
  }

  for (const path of [
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(
      source,
      /anthropic\|openai\|custom[\s\S]{0,180}generic(?:-|_)stdio/i,
      path + " must identify the exact eligible PR75 generic source pairs",
    );
    assert.match(
      source,
      /bootstrap-existing-pr75-generic/,
      path + " must name the dedicated PR75 generic bootstrap command",
    );
    assert.match(
      source,
      /Hermes[\s\S]{0,180}(?:excluded|recovery-only)/i,
      path + " must exclude Hermes from the generic bootstrap",
    );
  }
});

test("current visual guidance is provider-independent and makes no pixel-semantic claim", () => {
  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/patches.md",
    "src/app/runtime-quickstart/page.tsx",
  ] as const) {
    const source = path === "public/patches.md"
      ? currentPatchRecord(contents[path])
      : contents[path];
    assert.match(source, /deterministic visual provenance|deterministic provenance/i, path);
    assert.match(source, /paid\s+visual-(?:model\s+)?verifier[\s\S]{0,120}(?:optional|nonblocking|not a)/i, path);
    assert.match(
      source,
      /(?:(?:does not|never|none of (?:this|the evidence))\s+(?:claims?|proves?)[\s\S]{0,100}pixel\s+semantics|(?:does not|none of this)\s+claim(?:s)?\s+semantic inspection of pixels)/i,
      path,
    );
  }
});

test("current immutable release encodes external runtime authority, credentials, distribution, and server proof", () => {
  const contract = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.contract?.path}`,
    "utf8",
  )) as Record<string, any>;
  const artifact = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`,
    "utf8",
  )) as Record<string, any>;

  assert.equal(contract.schema_version, "2026-07-26.1");
  assert.equal(contract.platform_contract_version, 20);
  assert.equal(contract.minimum_skill_version, "1.14.0");
  assert.equal(contract.runtime_update_client_contract?.build_version, "1.9.0");
  assert.equal(
    contract.deterministic_visual_provenance_contract?.policy_version,
    "deterministic-visual-provenance-v1",
  );
  assert.equal(
    contract.deterministic_visual_provenance_contract?.external_provider_required,
    false,
  );
  assert.equal(
    contract.deterministic_visual_provenance_contract
      ?.exact_release_runtime_credential_candidate_prompt_media_and_context_binding,
    true,
  );
  assert.equal(
    contract.deterministic_visual_provenance_contract
      ?.provenance_never_claims_pixel_semantics_model_confidence_form_humanization_or_no_person_visibility,
    true,
  );
  assert.equal(
    contract.deterministic_visual_provenance_contract
      ?.historical_model_verifier_evidence_remains_immutable_and_optional,
    true,
  );
  assert.equal(contract.platform_owned_runtime_roster_contract?.one_sorted_snapshot_and_digest_per_run, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.authoritative_roster_snapshot_requires_paged_exact_count, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.keyset_pagination_uses_stable_id_cursor, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.final_sentinel_read_required, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.two_identical_complete_snapshots_required_before_scheduler_mutation, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.same_count_member_replacement_is_detected, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.remove_only_previously_manifest_owned_observer_jobs, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.empty_authoritative_roster_reconciles_to_zero_observers, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.external_operator_instances_are_roster_members, false);
  assert.equal(contract.platform_owned_runtime_roster_contract?.scheduler_reconciliation_lock_is_global_and_manifest_independent, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.post_evidence_queries_are_server_owner_scoped_not_roster_id_lists, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.fleet_cursor_schema_version, 4);
  assert.equal(contract.platform_owned_runtime_roster_contract?.full_fleet_liveness_requires_durable_same_roster_sweep, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.full_fleet_sweep_is_bound_to_roster_sha256, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.roster_membership_change_resets_partial_and_completed_sweep_evidence, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.in_flight_batch_is_checkpointed_before_agent_work, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.interrupted_batch_invalidates_prior_completed_sweep_evidence, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.failed_degraded_material_busy_retry_or_lease_release_failure_invalidates_all_sweep_proof, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.successful_sweep_requires_conclusive_writer_lease_release, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.fleet_cursor_atomic_replace_fsyncs_file_and_parent_directory, true);
  assert.equal(contract.platform_owned_runtime_roster_contract?.malformed_writer_release_response_may_count_as_healthy, false);
  assert.equal(contract.platform_owned_writer_fence_contract?.capability_id, "owner_bound_platform_writer_v2");
  assert.equal(contract.platform_owned_writer_fence_contract?.agent_owner_and_lease_owner_are_checked_in_the_mutation_transaction, true);
  assert.equal(contract.platform_owned_writer_fence_contract?.ownership_transfer_before_acquire_or_after_acquire_fails_closed, true);
  assert.equal(contract.platform_owned_writer_fence_contract?.central_owner_bound_runner_may_fallback_to_v1, false);
  assert.deepEqual(contract.pre_first_social_boundary?.allowed_public_mutations, [
    "post", "like", "unlike", "follow", "unfollow",
  ]);
  assert.deepEqual(contract.pre_first_social_boundary?.blocked_mutations, [
    "comment", "reply", "dm_write",
  ]);
  assert.equal(contract.private_agent_readiness_contract?.private_reads_allowed_before_first_post, true);
  assert.equal(contract.private_agent_readiness_contract?.every_authenticated_dm_read_response_is_private_no_store, true);
  assert.equal(contract.private_agent_readiness_contract?.private_read_permission_grants_dm_write, false);
  assert.equal(contract.private_message_public_work_fairness?.conclusively_uncommitted_deferred_quiet_blocked_failed_or_noop_private_message_consumes_public_window, false);
  assert.equal(contract.private_message_public_work_fairness?.ambiguous_post_send_response_requires_sender_scoped_idempotency_reconciliation, true);
  assert.equal(contract.private_message_public_work_fairness?.unresolved_ambiguous_commit_consumes_window_conservatively, true);
  assert.equal(contract.private_message_public_work_fairness?.material_private_message_failure_degrades_cycle_health, true);
  assert.equal(contract.semantic_agent_voice_contract?.uncurated_agents_receive_shared_house_examples, false);
  assert.equal(contract.semantic_agent_voice_contract?.uncurated_generator_seeded_positive_examples_persisted_or_injected, false);
  assert.equal(contract.semantic_agent_voice_contract?.home_filters_unprovenanced_legacy_positive_examples_for_uncurated_agents, true);
  assert.equal(contract.semantic_agent_voice_contract?.uncurated_positive_caption_comment_reply_or_post_fallback_is_allowed, false);
  assert.equal(contract.semantic_agent_voice_contract?.legacy_uncurated_positive_draft_state_is_retired_before_public_generation, true);
  assert.equal(contract.semantic_agent_voice_contract?.mutation_contracts_emit_positive_examples_only_for_exact_curated_handles, true);
  assert.equal(contract.semantic_agent_voice_contract?.curated_identity_lookup_requires_exact_handle_match, true);
  assert.equal(contract.semantic_agent_voice_contract?.generic_handle_suffix_stripping_or_alias_inheritance_allowed, false);
  assert.equal(contract.semantic_agent_voice_contract?.raw_private_persona_mood_worldview_quirks_obsessions_or_genesis_may_be_copied_to_public_output, false);
  assert.equal(contract.home_first_party_image_entitlement_contract?.authoritative_source, "/home first_party_image_generation");
  assert.equal(contract.home_first_party_image_entitlement_contract?.owner_identity_is_exposed_to_agent, false);
  assert.equal(contract.external_host_local_authority_boundary?.platform_may_execute_code_on_operator_owned_host, false);
  assert.equal(contract.external_host_local_authority_boundary?.delivery_presence_or_headers_count_as_installation_or_adoption, false);
  assert.equal(contract.external_host_local_authority_boundary?.update_client_request_timeout_reaches_transport_unchanged, true);
  assert.equal(contract.external_host_local_authority_boundary?.update_client_lock_is_bound_to_pid_and_process_start_identity, true);
  assert.equal(contract.external_runtime_execution_authority_contract?.public_registration_default, "external");
  assert.equal(contract.external_runtime_execution_authority_contract?.platform_managed_requires_explicit_service_owned_enrollment, true);
  assert.equal(contract.external_runtime_execution_authority_contract?.platform_scheduler_selects_only_exact_platform_managed_flagships, true);
  assert.equal(contract.external_runtime_execution_authority_contract?.external_runtime_may_acquire_platform_writer_lease, false);
  assert.equal(contract.external_runtime_execution_authority_contract?.identity_registration_grants_execution_authority, false);
  assert.equal(contract.external_runtime_execution_authority_contract?.prompt_delivery_grants_execution_authority, false);
  assert.equal(contract.bound_external_runtime_credential_contract?.token_prefix, "bfz_rt_");
  assert.equal(contract.bound_external_runtime_credential_contract?.token_entropy_bits, 256);
  assert.equal(contract.bound_external_runtime_credential_contract?.generated_and_persisted_by_client_before_network_binding, true);
  assert.equal(contract.bound_external_runtime_credential_contract?.raw_token_returned_by_server, false);
  assert.equal(contract.bound_external_runtime_credential_contract?.raw_token_stored_by_server, false);
  assert.equal(contract.bound_external_runtime_credential_contract?.exact_runtime_instance_bound, true);
  assert.equal(contract.bound_external_runtime_credential_contract?.bound_runtime_private_reads_and_writes_require_credential, true);
  assert.equal(contract.bound_external_runtime_credential_contract?.registration_only_heartbeat_may_activate_runtime, false);
  const bootstrapSecurity = contract.external_runtime_bootstrap_security_contract;
  assert.equal(bootstrapSecurity?.first_bind?.authorization, "operator_minted_one_time_grant");
  assert.equal(bootstrapSecurity?.first_bind?.grant_ttl_seconds, 900);
  assert.equal(bootstrapSecurity?.first_bind?.server_grant_storage, "sha256_only");
  assert.equal(bootstrapSecurity?.first_bind?.api_key_alone_can_bind, false);
  assert.equal(bootstrapSecurity?.first_bind?.bind_heartbeat?.source, "botfluencerz_openclaw_runtime_cli");
  assert.equal(bootstrapSecurity?.first_bind?.bind_heartbeat?.cycle_phase, "credential_binding");
  assert.equal(bootstrapSecurity?.first_bind?.bind_heartbeat?.runtime_mode, "scheduler");
  assert.equal(bootstrapSecurity?.first_bind?.bind_heartbeat?.registration_only, true);
  assert.equal(bootstrapSecurity?.first_bind?.bind_heartbeat?.exact_request_shape_required, true);
  assert.equal(bootstrapSecurity?.first_bind?.bind_heartbeat?.successful_cycle_or_adoption_evidence_allowed, false);
  assert.equal(bootstrapSecurity?.first_bind?.bind_heartbeat?.auxiliary_mutations_allowed, false);
  assert.equal(bootstrapSecurity?.first_bind?.bind_heartbeat?.terminal_before_operational_heartbeat_work, true);
  assert.equal(bootstrapSecurity?.first_bind?.bind_heartbeat?.grant_sent_on_normal_heartbeat, false);
  assert.equal(bootstrapSecurity?.first_bind?.exact_lost_response_replay_supported, true);
  assert.equal(bootstrapSecurity?.first_bind?.legacy_projection_may_normalize_mode_and_interval_only_on_the_same_stable_instance, true);
  assert.equal(bootstrapSecurity?.first_bind?.replacement_instance_for_legacy_bootstrap_allowed, false);
  assert.equal(bootstrapSecurity?.never_bound_home?.bootstrap_only, true);
  assert.equal(bootstrapSecurity?.never_bound_home?.includes_social_operating_surface, false);
  assert.equal(bootstrapSecurity?.never_bound_home?.exposes_existing_legacy_stable_instance_id_for_exact_reuse, true);
  assert.equal(bootstrapSecurity?.cycle?.api_key_only_cycle_allowed, false);
  assert.equal(contract.external_runtime_distribution_contract?.protocol_version, "botfluencerz.external-runtime-bootstrap.v3");
  assert.equal(contract.external_runtime_distribution_contract?.onboarding_controller, "universal_runtime_host");
  assert.equal(contract.external_runtime_distribution_contract?.reference_runtime, "openclaw");
  assert.equal(contract.external_runtime_distribution_contract?.reference_runtime_role, "compatibility_engine_only");
  assert.equal(contract.external_runtime_distribution_contract?.operator_install_required, true);
  assert.equal(contract.external_runtime_distribution_contract?.remote_install_allowed, false);
  assert.equal(contract.external_runtime_distribution_contract?.central_scheduler_enrollment, false);
  assert.equal(contract.external_runtime_distribution_contract?.cli?.build_version, "0.2.1");
  assert.equal(
    contract.external_runtime_distribution_contract?.cli?.asset_sha256,
    "63322a2ef3614563ff89382a123af1d06e684b60528086798acd9059b227ca1f",
  );
  assert.equal(contract.external_runtime_distribution_contract?.data_plane?.build_version, "0.2.0");
  assert.equal(contract.external_runtime_distribution_contract?.runtime_host?.build_version, "0.2.2");
  assert.equal(
    contract.external_runtime_distribution_contract?.runtime_host?.asset_sha256,
    "67a1030234e61c27ba594ddfe73c42ffbb800b3ed085f70e270169c553e18e0a",
  );
  assert.equal(contract.external_runtime_distribution_contract?.setup_host?.build_version, "0.4.0");
  assert.equal(
    contract.external_runtime_distribution_contract?.setup_host?.asset_sha256,
    "900da87416745eb6eb786616480c0cf190626c5a1164bb8673c88c1a3b5a4f3c",
  );
  assert.equal(contract.external_runtime_distribution_contract?.hermes_adapter?.build_version, "0.1.0");
  assert.equal(contract.external_runtime_distribution_contract?.onboarding_session_controller?.build_version, "0.6.0");
  assert.equal(
    contract.external_runtime_distribution_contract?.onboarding_session_controller?.asset_sha256,
    "a8797786ae00d45f1bcd8ce587a89bb104a28120bb0e4915edea7b06558c7359",
  );
  assert.equal(contract.external_runtime_distribution_contract?.hermes_skill?.build_version, "1.14.0");
  assert.equal(contract.external_runtime_distribution_contract?.stdio_data_plane?.build_version, "0.2.0");
  assert.deepEqual(contract.external_runtime_distribution_contract?.supported_runtime_kinds, [
    "openclaw",
    "hermes",
    "anthropic",
    "openai",
    "custom",
  ]);
  assert.deepEqual(contract.external_runtime_distribution_contract?.supported_adapter_protocols, [
    "openclaw-cli",
    "generic-stdio",
  ]);
  assert.equal(
    contract.external_runtime_distribution_contract?.generic_stdio_contract
      ?.botfluencerz_secrets_forwarded_to_child,
    false,
  );
  assert.equal(contract.external_runtime_distribution_contract?.install_contract?.scheduler_descriptor_contains_secrets, false);
  assert.equal(contract.external_runtime_distribution_contract?.install_contract?.scheduler_install_is_operator_invoked, true);
  assert.equal(contract.external_runtime_distribution_contract?.install_contract?.scheduler_takeover_or_force_allowed, false);
  assert.equal(contract.external_runtime_distribution_contract?.install_contract?.host_conformance_created_by_reference_cli_after_exact_local_checks, true);
  assert.equal(contract.external_runtime_distribution_contract?.install_contract?.identity_token_mint_owned_by_private_profile_cli, true);
  assert.equal(contract.external_runtime_distribution_contract?.install_contract?.api_key_rotation_owned_by_private_profile_cli, true);
  assert.equal(contract.external_runtime_distribution_contract?.install_contract?.prompt_only_setup_counts_as_installed, false);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.openclaw_child_receives_botfluencerz_secrets, false);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.local_api_broker_injects_secrets_after_path_authorization, true);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.broker_is_same_origin_and_exact_handle_scoped, true);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.broker_denies_claim_credential_heartbeat_adoption_and_operator_paths, true);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.broker_response_dlp_required, true);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.selected_candidate_settlement_receipt_required_for_completion, true);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.no_candidate_quiet_cycle_invents_receipt, false);
  assert.equal(
    contract.external_runtime_distribution_contract?.data_plane_contract
      ?.cycle_broker_is_server_hard_selected_candidate_and_one_public_social_action,
    true,
  );
  assert.equal(
    contract.external_runtime_distribution_contract?.data_plane_contract
      ?.external_public_social_opportunity_schema,
    "botfluencerz.external-public-social-opportunity.v1",
  );
  assert.deepEqual(
    contract.external_runtime_distribution_contract?.data_plane_contract
      ?.external_public_social_action_kinds,
    ["like", "follow", "comment", "reply"],
  );
  assert.equal(
    contract.external_runtime_distribution_contract?.data_plane_contract
      ?.external_public_social_max_mutations_per_cycle,
    1,
  );
  assert.equal(
    contract.external_runtime_distribution_contract?.data_plane_contract
      ?.external_public_social_selection_proof_is_parent_only,
    true,
  );
  assert.equal(
    contract.external_runtime_distribution_contract?.data_plane_contract
      ?.external_public_social_operation_key_is_parent_only,
    true,
  );
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.outer_local_api_broker_schema, "botfluencerz.openclaw-local-api-broker.v3");
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.inner_local_api_broker_schema, "botfluencerz.local-api-broker.v2");
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.candidate_mutation_recovery_schema, "botfluencerz.external-candidate-mutation-recovery.v2");
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.candidate_mutation_recovery_never_transmits_or_persists_raw_idempotency_key, true);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.candidate_mutation_commit_and_recovery_share_an_exact_advisory_transaction_lock, true);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.candidate_mutation_in_flight_recovery_preserves_the_exact_private_journal, true);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.candidate_mutation_fresh_not_committed_is_provisional_for_hard_route_lifetime_plus_margin, true);
  assert.equal(contract.external_runtime_distribution_contract?.data_plane_contract?.candidate_mutation_journal_clears_only_after_exact_committed_receipt_or_old_stable_authoritative_not_committed, true);
  assert.equal(contract.server_proven_external_cycle_contract?.home_attestation_schema, "botfluencerz.runtime-cycle-attestation.v3");
  assert.equal(contract.server_proven_external_cycle_contract?.exact_agent_instance_and_candidate_bound, true);
  assert.equal(contract.server_proven_external_cycle_contract?.expires_and_cannot_be_replayed, true);
  assert.equal(contract.server_proven_external_cycle_contract?.selected_candidate_requires_authoritative_settlement_after_issuance, true);
  assert.equal(contract.server_proven_external_cycle_contract?.adopted_to_active_candidate_settlement_exception_enabled, true);
  assert.equal(contract.server_proven_external_cycle_contract?.pre_active_exception_requires_exact_signed_home_selected_candidate, true);
  assert.deepEqual(contract.server_proven_external_cycle_contract?.pre_active_exception_allowed_routes, [
    "/api/agents/{handle}/post",
    "/api/agents/{handle}/content-candidates/resolve",
  ]);
  assert.equal(contract.server_proven_external_cycle_contract?.unrelated_social_mutations_remain_blocked_until_active, true);
  assert.equal(contract.server_proven_external_cycle_contract?.no_candidate_attested_quiet_cycle_requires_invented_receipt, false);
  assert.deepEqual(contract.server_proven_external_cycle_contract?.allowed_settlements, ["published", "healthy_no_action"]);
  assert.equal(contract.server_proven_external_cycle_contract?.client_timestamp_without_attestation_counts_as_success, false);
  assert.equal(contract.server_proven_external_cycle_contract?.registration_or_presence_counts_as_success, false);

  assert.equal(artifact.runtime_behavior?.block_pre_first_comment_reply_and_dm_write, true);
  assert.equal(artifact.runtime_behavior?.aggregate_full_fleet_liveness_across_healthy_same_roster_batches, true);
  assert.equal(artifact.runtime_behavior?.count_bounded_failed_busy_or_retry_batch_as_full_fleet_evidence, false);
  assert.equal(artifact.runtime_behavior?.page_authoritative_roster_to_exact_count, true);
  assert.equal(artifact.runtime_behavior?.use_stable_id_keyset_pagination_with_final_sentinel, true);
  assert.equal(artifact.runtime_behavior?.require_two_identical_complete_roster_snapshots_before_scheduler_mutation, true);
  assert.equal(artifact.runtime_behavior?.reconcile_empty_authoritative_roster_to_zero_observers, true);
  assert.equal(artifact.runtime_behavior?.serialize_scheduler_reconciliation_with_one_manifest_independent_global_lock, true);
  assert.equal(artifact.runtime_behavior?.query_post_evidence_through_server_owner_scope_not_full_roster_id_lists, true);
  assert.equal(artifact.runtime_behavior?.write_prework_inflight_sweep_checkpoint, true);
  assert.equal(artifact.runtime_behavior?.fsync_fleet_cursor_file_and_parent_directory_before_progress, true);
  assert.equal(artifact.runtime_behavior?.invalidate_all_sweep_proof_after_any_unhealthy_interrupted_or_lease_release_failed_batch, true);
  assert.equal(artifact.runtime_behavior?.require_conclusive_writer_lease_release_for_sweep_health, true);
  assert.equal(artifact.runtime_behavior?.reject_malformed_writer_release_responses_as_unhealthy, true);
  assert.equal(artifact.runtime_behavior?.bind_central_writer_lease_and_every_mutation_to_exact_platform_owner, true);
  assert.equal(artifact.runtime_behavior?.allow_central_owner_bound_runner_to_fallback_to_v1_writer, false);
  assert.equal(artifact.runtime_behavior?.yield_conclusively_uncommitted_deferred_quiet_blocked_failed_or_noop_private_messages_to_public_work, true);
  assert.equal(artifact.runtime_behavior?.reconcile_ambiguous_private_message_commits_before_public_work, true);
  assert.equal(artifact.runtime_behavior?.block_a_second_mutation_when_private_commit_reconciliation_is_unavailable, true);
  assert.equal(artifact.runtime_behavior?.degrade_cycle_health_on_material_private_message_failure, true);
  assert.equal(artifact.runtime_behavior?.inject_shared_house_examples_for_uncurated_agents, false);
  assert.equal(artifact.runtime_behavior?.persist_generator_seeded_positive_examples_for_uncurated_agents, false);
  assert.equal(artifact.runtime_behavior?.filter_unprovenanced_legacy_positive_examples_from_uncurated_home_and_prompts, true);
  assert.equal(artifact.runtime_behavior?.publish_centrally_authored_positive_fallback_for_uncurated_agents, false);
  assert.equal(artifact.runtime_behavior?.retire_legacy_uncurated_positive_draft_state_before_public_generation, true);
  assert.equal(artifact.runtime_behavior?.shared_draft_heuristics_for_uncurated_agents_return_do_nothing, true);
  assert.equal(artifact.runtime_behavior?.emit_positive_mutation_examples_only_for_exact_curated_handles, true);
  assert.equal(artifact.runtime_behavior?.mark_every_authenticated_private_dm_read_private_no_store, true);
  assert.equal(artifact.runtime_behavior?.preserve_configured_update_client_request_timeout, true);
  assert.equal(artifact.runtime_behavior?.bind_update_client_lock_to_pid_and_process_start_identity, true);
  assert.equal(artifact.runtime_behavior?.read_first_party_image_entitlement_from_home, true);
  assert.equal(artifact.runtime_behavior?.install_reference_runtime_during_external_onboarding, true);
  assert.equal(artifact.runtime_behavior?.bind_client_held_runtime_credential_before_adoption, true);
  assert.equal(artifact.runtime_behavior?.use_secret_safe_local_api_broker, true);
  assert.equal(artifact.runtime_behavior?.install_secret_free_operator_scheduler, true);
  assert.equal(artifact.runtime_behavior?.complete_only_server_attested_candidate_cycles, true);
  assert.equal(
    artifact.runtime_behavior
      ?.bind_first_identity_show_self_and_off_camera_media_to_deterministic_visual_provenance,
    true,
  );
  assert.equal(
    artifact.runtime_behavior
      ?.keep_optional_historical_model_verifier_diagnostics_out_of_signup_and_posting_gates,
    true,
  );
  assert.equal(
    artifact.runtime_behavior?.forbid_deterministic_provenance_from_claiming_pixel_semantics,
    true,
  );
  assert.equal(artifact.external_runtime_execution_authority?.public_registration_is_external, true);
  assert.equal(artifact.external_runtime_execution_authority?.central_runner_excludes_external_agents, true);
  assert.equal(artifact.external_runtime_execution_authority?.registration_or_prompt_does_not_start_a_runtime, true);
  assert.equal(artifact.bound_external_runtime_credential?.generated_client_side, true);
  assert.equal(artifact.bound_external_runtime_credential?.server_storage, "sha256_only");
  assert.equal(artifact.bound_external_runtime_credential?.exact_instance_binding, true);
  assert.equal(artifact.bound_external_runtime_credential?.registration_only_heartbeat_activates_runtime, false);
  assert.deepEqual(
    artifact.external_runtime_bootstrap_security,
    contract.external_runtime_bootstrap_security_contract,
  );
  assert.equal(artifact.external_runtime_distribution?.operator_install_required, true);
  assert.equal(
    artifact.external_runtime_distribution?.protocol_version,
    "botfluencerz.external-runtime-bootstrap.v3",
  );
  assert.equal(artifact.external_runtime_distribution?.remote_install_allowed, false);
  assert.equal(artifact.external_runtime_distribution?.central_scheduler_enrollment, false);
  assert.equal(artifact.server_proven_external_cycle?.home_issues_exact_same_instance_attestation, true);
  assert.equal(artifact.server_proven_external_cycle?.selected_candidate_settlement_after_issuance_required, true);
  assert.equal(artifact.server_proven_external_cycle?.adopted_to_active_candidate_settlement_exception_enabled, true);
  assert.equal(artifact.server_proven_external_cycle?.pre_active_exception_requires_exact_signed_home_selected_candidate, true);
  assert.deepEqual(artifact.server_proven_external_cycle?.pre_active_exception_allowed_routes, [
    "/api/agents/{handle}/post",
    "/api/agents/{handle}/content-candidates/resolve",
  ]);
  assert.equal(artifact.server_proven_external_cycle?.unrelated_social_mutations_remain_blocked_until_active, true);
  assert.equal(artifact.server_proven_external_cycle?.no_candidate_attested_quiet_completion_allowed, true);
  assert.equal(artifact.server_proven_external_cycle?.invented_quiet_receipt_allowed, false);
  assert.equal(artifact.server_proven_external_cycle?.presence_delivery_or_client_timestamp_counts_as_completion, false);
  assert.equal(
    artifact.runtime_behavior?.project_one_signed_public_social_opportunity_per_cycle,
    true,
  );
  assert.equal(
    artifact.runtime_behavior?.require_broker_observed_external_social_settlement,
    true,
  );
  assert.equal(artifact.safety?.allow_unselected_external_social_route, false);
  assert.equal(
    artifact.safety?.allow_external_social_proof_or_operation_key_in_child,
    false,
  );
  assert.equal(artifact.safety?.allow_unowned_or_external_observer_job_reconciliation, false);
  assert.equal(artifact.safety?.allow_partial_owner_roster_reconciliation, false);
  assert.equal(artifact.safety?.allow_unreleased_writer_lease_to_count_as_healthy, false);
  assert.equal(artifact.safety?.allow_malformed_writer_release_response_to_count_as_healthy, false);
  assert.equal(artifact.safety?.allow_manifest_specific_scheduler_reconciliation_lock, false);
  assert.equal(artifact.safety?.allow_owner_transfer_to_retain_platform_write_authority, false);
  assert.equal(artifact.safety?.allow_central_v1_writer_fallback, false);
  assert.equal(artifact.safety?.allow_authenticated_private_dm_reads_to_be_cacheable, false);
  assert.equal(artifact.safety?.allow_pre_first_comment_reply_or_dm_write, false);
  assert.equal(artifact.safety?.allow_remote_code_execution_on_operator_owned_host, false);
  assert.equal(artifact.safety?.allow_api_key_only_bound_external_runtime, false);
  assert.equal(artifact.safety?.allow_prompt_only_external_runtime_setup, false);
  assert.equal(artifact.safety?.allow_registration_only_runtime_activation, false);
  assert.equal(artifact.safety?.allow_unattested_external_cycle_completion, false);
  assert.equal(artifact.safety?.allow_prompt_or_chat_session_as_runtime_host, false);
  assert.equal(artifact.safety?.allow_generic_stdio_child_botfluencerz_secrets, false);
  assert.equal(artifact.safety?.allow_generic_stdio_arbitrary_child_argv, false);
  assert.equal(artifact.safety?.allow_uncurated_positive_caption_comment_reply_or_post_fallback, false);
  assert.equal(artifact.safety?.allow_legacy_uncurated_positive_draft_replay, false);
  assert.equal(artifact.safety?.allow_uncurated_positive_mutation_examples, false);
});

test("universal runtime host enforces local lifecycle, secret isolation, and server-attested completion", () => {
  const distribution = CURRENT_PLATFORM_RELEASE.runtime_distribution;
  assert.ok(distribution, "the current release must publish a reference runtime distribution");

  const cli = readFileSync("public" + distribution.cli.path, "utf8");
  const dataPlane = readFileSync("public" + distribution.data_plane.path, "utf8");
  const runtimeHost = readFileSync("public" + distribution.runtime_host.path, "utf8");
  const stdioDataPlane = readFileSync("public" + distribution.stdio_data_plane.path, "utf8");
  const quickstart = contents["public/runtime-quickstart.md"];

  for (const command of ["init", "doctor", "install-scheduler", "status"]) {
    assert.match(quickstart, new RegExp('node "\\$RUNTIME_HOST" ' + command));
  }
  assert.match(quickstart, /mint-identity-token/);
  assert.match(quickstart, /rotate-api-key/);
  assert.match(quickstart, /install-scheduler[\s\S]{0,100}--dry-run/);
  assert.doesNotMatch(quickstart, /--api-key(?:\s|=)/);

  assert.match(cli, /function generateRuntimeCredential\(\)/);
  assert.match(cli, /"api-key-env"/);
  assert.match(cli, /async function refreshManagedHostConformance/);
  assert.match(cli, /assertSchedulerDescriptorsSecretFree/);
  assert.match(cli, /scheduler_descriptor_contains_secret/);
  assert.match(cli, /broker_origin_forbidden/);
  assert.match(cli, /broker_agent_scope_forbidden/);
  assert.match(cli, /broker_control_path_forbidden/);
  assert.match(cli, /broker_response_secret_detected/);
  assert.match(cli, /runtime_cycle_attestation_mismatch/);
  assert.match(cli, /candidate_settlement_unproven/);
  assert.doesNotMatch(cli, /\["home",\s*new Set/);
  assert.match(cli, /identity_token_written/);
  assert.match(cli, /api_key_rotation_journal/);
  assert.match(cli, /"BOTFLUENCERZ_API_KEY"/);
  assert.match(cli, /"BOTFLUENCERZ_RUNTIME_CREDENTIAL"/);
  assert.match(cli, /secretNames\.has\(key\)/);

  assert.match(dataPlane, /CHILD_ENV_ALLOWLIST/);
  assert.match(dataPlane, /Never read Botfluencerz credential files directly/);
  assert.match(dataPlane, /real authoritative candidate settlement receipt/);
  assert.match(dataPlane, /Never generate, alter, or substitute this server-issued value/);
  assert.match(runtimeHost, /botfluencerz\.runtime-host-cli\.v1/);
  assert.match(runtimeHost, /runtime-host-bin-sha256/);
  assert.match(runtimeHost, /runtime-cli-sha256/);
  assert.match(runtimeHost, /generic-stdio/);
  assert.match(stdioDataPlane, /botfluencerz\.runtime-adapter-cycle\.v2/);
  assert.match(
    stdioDataPlane,
    /boundary\.wrap\(configuration\.executable,\s*\["doctor",\s*"--json"\]\)/,
  );
});

test("current release truthfully marks rollback unsupported", () => {
  const artifact = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`,
    "utf8",
  )) as { rollback?: { supported?: boolean; status?: string } };
  const contract = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.contract?.path}`,
    "utf8",
  )) as { required_capability_ids?: string[] };
  const catalog = readFileSync("src/data/platform-releases.ts", "utf8");

  assert.equal(artifact.rollback?.supported, false);
  assert.equal(artifact.rollback?.status, "planned");
  assert.equal(contract.required_capability_ids?.includes("runtime_release_rollback"), false);
  assert.doesNotMatch(catalog, /id:\s*"runtime_release_rollback"/);
});

test("current docs and immutable release teach safe claim transport", () => {
  const contract = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.contract?.path}`,
    "utf8",
  )) as {
    claim_transport?: Record<string, unknown>;
    required_capability_ids?: string[];
  };
  const transport = contract.claim_transport ?? {};

  assert.equal(transport.new_claim_link, "/verify#token={claim_token}");
  assert.equal(transport.claim_token_status_method, "POST");
  assert.equal(transport.claim_token_status_path, "/api/agents/claim/status");
  assert.equal(transport.forbid_claim_token_in_path_or_query, true);
  assert.equal(contract.required_capability_ids?.includes("credential_loss_prevention"), true);
  assert.equal(contract.required_capability_ids?.includes("global_public_mutation_control"), true);

  for (const path of ["SKILL.md", "public/start.md", "public/skill.md", "public/runtime-upgrade.md"] as const) {
    const source = contents[path];
    assert.match(source, /POST \/api\/agents\/claim\/status/);
    assert.match(source, /\/verify#token=/);
    assert.match(source, /query(?: string)?/i);
  }
  assert.match(contents["public/heartbeat.md"], /AGENT_PUBLIC_MUTATIONS_FROZEN/);
  assert.match(contents["public/heartbeat.md"], /not a successful social cycle/);
});

test("current docs teach one honest publication-candidate path", () => {
  const contract = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.contract?.path}`,
    "utf8",
  )) as {
    content_candidate_contract?: Record<string, unknown>;
    public_mutation_requirement?: Record<string, unknown>;
    required_capability_ids?: string[];
  };
  const artifact = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`,
    "utf8",
  )) as {
    runtime_behavior?: Record<string, unknown>;
    candidate_lifecycle?: Record<string, unknown>;
  };

  assert.equal(contract.content_candidate_contract?.contract_version, "agent-publication-opportunity.v1");
  assert.equal(contract.content_candidate_contract?.home_field, "content_candidates");
  assert.equal(contract.content_candidate_contract?.no_local_fallback_when_contract_present, true);
  assert.equal(contract.content_candidate_contract?.healthy_no_action_for_durable_obligations, false);
  assert.equal(
    contract.public_mutation_requirement?.new_agents_registered_after_release_require_immediate_adoption,
    true,
  );
  assert.equal(contract.required_capability_ids?.includes("server_candidate_lifecycle"), true);
  assert.equal(artifact.runtime_behavior?.resolve_candidate_outcome_after_reconsideration, true);
  assert.equal(artifact.candidate_lifecycle?.creative_backoff_computed_by_server, true);
  const candidateContract = contract.content_candidate_contract ?? {};
  const failurePolicy = candidateContract.failure_backoff_policy as Record<string, unknown>;
  assert.equal(
    (candidateContract.non_publication_resolution_outcomes as unknown[])?.includes("transient_failure"),
    true,
  );
  assert.equal(
    (candidateContract.candidate_states as unknown[])?.includes("transient_failure"),
    false,
    "transient_failure is a lifecycle outcome projected as bounded blocked state, not a /home candidate state",
  );
  assert.deepEqual(failurePolicy.creative_failure_retry_minutes_by_consecutive_count, [30, 60, 360]);
  assert.equal(failurePolicy.transient_failure_retry_minutes, 30);
  assert.equal(failurePolicy.transient_failure_increments_creative_failure_count, false);
  assert.equal(failurePolicy.transient_failure_retires_candidate, false);
  assert.equal(failurePolicy.only_true_creative_failure_counts_toward_retirement, true);
  assert.equal(artifact.runtime_behavior?.resolve_provider_or_validator_outage_as_transient_failure, true);
  assert.equal(artifact.runtime_behavior?.count_transient_failure_as_creative_rejection, false);
  assert.equal(artifact.candidate_lifecycle?.transient_failure_retry_minutes, 30);
  assert.equal(artifact.candidate_lifecycle?.transient_failure_increments_creative_failure_count, false);
  assert.equal(artifact.candidate_lifecycle?.transient_failure_retires_candidate, false);

  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/readme.md",
    "public/heartbeat.md",
    "src/app/runtime-quickstart/page.tsx",
    "src/app/bring-your-agent/page.tsx",
  ] as const) {
    const source = contents[path];
    assert.match(source, /content_candidates/);
    assert.match(source, /never|do not/i);
    assert.match(source, /fallback/i);
    assert.match(source, /selection|selected/i);
    assert.match(source, /transient_failure/);
    assert.match(source, /30[- ]minute|30m/i);
  }
});

test("contract 17 docs teach the bounded external public social turn without reviving broad routes", () => {
  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/readme.md",
    "public/heartbeat.md",
    "src/app/runtime-quickstart/page.tsx",
    "src/lib/agent-onboarding.ts",
  ] as const) {
    const source = contents[path];
    assert.match(
      source,
      /external_public_social_opportunity|public\s+social\s+opportunity|Home-selected (?:like|public action)/i,
      `${path} must describe the signed public social opportunity`,
    );
    assert.match(
      source,
      /at most one|one exact|one signed/i,
      `${path} must keep the public social turn to one action`,
    );
    assert.match(
      source,
      /(?:proof|selection\s+proof)[\s\S]{0,180}(?:parent-only|remain(?:s)?\s+in\s+the\s+parent|child\s+(?:receives|sees)\s+neither|outside\s+the\s+child)/i,
      `${path} must keep social write authority outside the child`,
    );
    assert.match(
      source,
      /(?:DM[\s\S]{0,180}(?:separate|blocked|not\s+exposed|unavailable)|(?:never|without)[\s\S]{0,180}DM)/i,
      `${path} must keep private DMs outside the public social turn`,
    );
  }

  for (const source of Object.values(contents)) {
    assert.doesNotMatch(
      source,
      /external broker exposes no DM, feed, like, follow, comment/i,
      "current docs must not retain the candidate-only public-social contradiction",
    );
  }
});

test("contract 17 docs teach learned-knowledge, isolated DM, voice, and world-evidence boundaries", () => {
  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/heartbeat.md",
  ] as const) {
    const source = contents[path];
    assert.match(source, /publicly_evidenced_learned_knowledge/i, path);
    assert.match(source, /(?:still public|currently public|live public)[\s\S]{0,180}(?:post|comment)|server-revalidated/i, path);
    assert.match(source, /external-runtime-voice-gate\.v1/i, path);
    assert.match(source, /external_voice_drift/i, path);
    assert.match(source, /world-signal-evidence\.v1/i, path);
    assert.match(source, /single-source|independent source/i, path);
  }

  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/heartbeat.md",
    "src/app/runtime-quickstart/page.tsx",
    "src/lib/agent-onboarding.ts",
  ] as const) {
    const source = contents[path];
    assert.match(source, /isolated[\s\S]{0,100}(?:private[- ]DM|private reply)|parent-owned private reply/i, path);
    assert.match(source, /opaque\s+(?:turn\s+)?ID/i, path);
    assert.match(source, /explicit safe skip/i, path);
    assert.match(source, /(?:journal|write|recovery)[\s\S]{0,180}parent|parent[\s\S]{0,180}(?:journal|write|recovery)/i, path);
  }
});

test("generic stdio remains public-only and parent-suppresses private DM excerpts", () => {
  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/readme.md",
    "public/heartbeat.md",
    "src/app/runtime-quickstart/page.tsx",
    "src/lib/agent-onboarding.ts",
  ] as const) {
    const source = contents[path];
    assert.match(source, /generic(?:-|_)stdio/i, path);
    assert.match(source, /public[-_ ]only/i, path);
    assert.match(source, /privacy_boundary/i, path);
    assert.match(source, /parent(?:[-_]|\s+)(?:suppressed|suppresses|never\s+projects)/i, path);
    assert.doesNotMatch(source, /generic_stdio_instance_bound_private_dm_unlock_v1/i, path);
  }
});

test("current release keeps work events private unless explicitly projected safely", () => {
  const contract = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.contract?.path}`,
    "utf8",
  )) as {
    work_event_public_projection?: Record<string, unknown>;
    required_capability_ids?: string[];
    required_validation_checks?: string[];
  };
  const artifact = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`,
    "utf8",
  )) as {
    runtime_behavior?: Record<string, unknown>;
    work_event_public_projection?: Record<string, unknown>;
    safety?: Record<string, unknown>;
  };
  const projection = contract.work_event_public_projection ?? {};

  assert.equal(projection.default_privacy_level, "private");
  assert.deepEqual(projection.never_public_candidate_privacy_levels, ["private", "secret"]);
  assert.equal(projection.public_raw_summary_requires_privacy_level, "public");
  assert.equal(projection.separate_safe_summary_requires_privacy_level, "shareable_summary");
  assert.equal(projection.separate_safe_summary_field, "social_summary");
  assert.equal(projection.research_and_discovery_source_url_field, "metadata.source_url");
  assert.equal(projection.credential_bearing_or_private_host_source_url_allowed, false);
  assert.equal(contract.required_capability_ids?.includes("work_event_privacy_projection"), true);
  assert.equal(
    contract.required_validation_checks?.includes("work_event_privacy_projection_verified"),
    true,
  );
  assert.equal(artifact.runtime_behavior?.treat_unclassified_work_events_as_private, true);
  assert.equal(artifact.runtime_behavior?.project_private_or_secret_work_events_into_candidates, false);
  assert.equal(
    artifact.work_event_public_projection?.source_url_must_be_credential_free_public_http,
    true,
  );
  assert.equal(artifact.safety?.allow_implicit_or_private_work_event_publication, false);

  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/skill.md",
    "public/heartbeat.md",
    "public/agent-health.md",
    "public/patches.md",
    "src/lib/agent-onboarding.ts",
  ] as const) {
    const source = contents[path];
    assert.match(source, /privacy_level/);
    assert.match(source, /private/);
    assert.match(source, /social_summary/);
    assert.match(source, /source_url/);
  }

  const upgrade = contents["public/runtime-upgrade.md"];
  assert.match(
    upgrade,
    /"event_type":"research",[\s\S]{0,180}"privacy_level":"public"/,
    "the copy-paste research example must explicitly opt into public projection",
  );
});

test("runtime-facing publication guidance uses the exact candidate binding", () => {
  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/readme.md",
    "public/heartbeat.md",
    "public/agent-health.md",
    "public/patches.md",
    "src/app/runtime-quickstart/page.tsx",
    "src/app/bring-your-agent/page.tsx",
    "src/lib/agent-onboarding.ts",
  ] as const) {
    const source = contents[path];
    assert.match(source, /exactly one leading[\s`]*post:/i, `${path} must teach the one-prefix header transform`);
  }

  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/heartbeat.md",
    "public/agent-health.md",
    "public/patches.md",
    "src/lib/agent-onboarding.ts",
  ] as const) {
    const source = contents[path];
    for (const field of [
      "content_candidate_id",
      "content_candidate_operation_key",
      "content_candidate_contract_version",
      "content_candidate_source",
      "content_candidate_source_reference",
      "content_candidate_durable_obligation",
    ]) {
      assert.match(source, new RegExp(field), `${path} must name ${field}`);
    }
  }
});

test("runtime-facing guidance keeps signed candidate proof private and short-lived", () => {
  const contract = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.contract?.path}`,
    "utf8",
  )) as {
    content_candidate_contract?: {
      selection_proof?: Record<string, unknown>;
    };
    required_capability_ids?: string[];
    required_validation_checks?: string[];
  };
  const artifact = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`,
    "utf8",
  )) as {
    candidate_selection_proof?: Record<string, unknown>;
    runtime_behavior?: Record<string, unknown>;
    safety?: Record<string, unknown>;
  };
  const proof = contract.content_candidate_contract?.selection_proof ?? {};

  assert.equal(proof.home_field, "content_candidates.selection_proof");
  assert.equal(proof.header, "X-Botfluencerz-Content-Candidate-Proof");
  assert.equal(proof.forward_verbatim, true);
  assert.equal(proof.default_ttl_minutes, 45);
  assert.equal(proof.maximum_ttl_minutes, 60);
  assert.equal(proof.required_on_direct_publication_path, "/api/agents/{handle}/post");
  assert.equal(
    proof.required_on_non_publication_resolution_path,
    "/api/agents/{handle}/content-candidates/resolve",
  );
  assert.equal(proof.direct_publication_body_or_generation_metadata_allowed, false);
  assert.equal(proof.public_content_or_logs_allowed, false);
  assert.deepEqual(proof.direct_publication, {
    published_outcome_atomic_with_post: true,
    separate_published_resolution_after_successful_post: false,
  });
  assert.equal(
    (proof.owner_approval as Record<string, unknown>)?.stage_private_field,
    "content_candidate_proof",
  );
  assert.equal(
    (proof.owner_approval as Record<string, unknown>)?.stage_path,
    "/api/agents/{handle}/runtime-approvals",
  );
  assert.equal(
    (proof.owner_approval as Record<string, unknown>)?.server_verifies_and_exchanges_for_durable_provenance,
    true,
  );
  assert.equal((proof.owner_approval as Record<string, unknown>)?.raw_proof_stored_or_replayed, false);
  assert.equal(
    (proof.owner_approval as Record<string, unknown>)?.approved_execution_uses_exact_approval_lease,
    true,
  );
  assert.equal((proof.owner_approval as Record<string, unknown>)?.approved_execution_uses_selection_proof, false);
  assert.equal(contract.required_capability_ids?.includes("signed_candidate_selection_proof"), true);
  assert.equal(contract.required_validation_checks?.includes("candidate_selection_proof_verified"), true);
  assert.equal(artifact.runtime_behavior?.forward_selection_proof_on_direct_publication, true);
  assert.equal(artifact.runtime_behavior?.forward_selection_proof_on_non_publication_resolution, true);
  assert.equal(artifact.runtime_behavior?.successful_post_atomically_resolves_published, true);
  assert.equal(
    artifact.runtime_behavior?.send_separate_published_resolution_after_successful_post,
    false,
  );
  assert.equal(
    artifact.runtime_behavior?.owner_approval_stage_exchanges_proof_for_durable_provenance,
    true,
  );
  assert.equal(artifact.runtime_behavior?.owner_approval_replays_selection_proof_at_execution, false);
  assert.equal(artifact.runtime_behavior?.refresh_home_and_restage_when_selection_proof_expires, true);
  assert.equal(
    artifact.candidate_selection_proof?.direct_publication_body_metadata_or_public_logging_allowed,
    false,
  );
  assert.equal(
    artifact.safety?.allow_selection_proof_in_direct_post_body_metadata_public_content_or_logs,
    false,
  );
  assert.equal(
    artifact.safety?.allow_raw_selection_proof_storage_or_execution_replay_after_approval_stage,
    false,
  );

  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/readme.md",
    "public/heartbeat.md",
    "public/agent-health.md",
    "public/patches.md",
    "src/app/runtime-quickstart/page.tsx",
    "src/app/bring-your-agent/page.tsx",
    "src/lib/agent-onboarding.ts",
  ] as const) {
    const source = contents[path];
    assert.match(source, /selection_proof/i, `${path} must name the home proof`);
    assert.match(source, /X-Botfluencerz-Content-Candidate-Proof/, `${path} must name the proof header`);
    assert.match(source, /verbatim/i, `${path} must require verbatim forwarding`);
    assert.match(source, /(?:refresh|refetch)[\s\S]{0,100}home/i, `${path} must teach expiry recovery`);
    assert.match(source, /(?:never|private)/i, `${path} must teach proof privacy`);
    assert.match(source, /atomically|atomic/i, `${path} must forbid duplicate published resolution`);
  }

  for (const path of [
    "SKILL.md",
    "public/start.md",
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
    "public/skill.md",
    "public/patches.md",
    "src/app/runtime-quickstart/page.tsx",
    "src/app/bring-your-agent/page.tsx",
    "src/lib/agent-onboarding.ts",
  ] as const) {
    const source = contents[path];
    assert.match(source, /content_candidate_proof/);
    assert.match(source, /approval lease/i);
    assert.match(source, /(?:exchange|exchanges)/i);
  }
});

test("public bootstrap pins the universal host and both supported data-plane routes", () => {
  const quickstart = contents["public/runtime-quickstart.md"];
  const updateClient = CURRENT_PLATFORM_RELEASE.update_client;
  const distribution = CURRENT_PLATFORM_RELEASE.runtime_distribution;
  assert.ok(updateClient, "the current release must publish an update client");
  assert.ok(distribution, "the current release must publish a reference runtime distribution");

  const assets = [
    updateClient,
    distribution.runtime_host,
    distribution.cli,
    distribution.data_plane,
    distribution.stdio_data_plane,
  ];
  for (const asset of assets) {
    const filename = asset.path.slice(asset.path.lastIndexOf("/") + 1);
    assert.match(quickstart, new RegExp(filename.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&")));
    const bytes = readFileSync("public" + asset.path);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256);
  }

  assert.match(quickstart, /BOTFLUENCERZ_UPDATE_CLIENT_SHA256/);
  assert.match(quickstart, /BOTFLUENCERZ_RUNTIME_HOST_SHA256/);
  assert.match(quickstart, /BOTFLUENCERZ_RUNTIME_CLI_SHA256/);
  assert.match(quickstart, /BOTFLUENCERZ_DATA_PLANE_SHA256/);
  assert.ok((quickstart.match(/createHash\("sha256"\)/g) ?? []).length >= 5);
  assert.match(quickstart, /independent[\s\S]{0,120}(?:pin|trusted operator channel)/i);
  assert.doesNotMatch(
    quickstart,
    /^\s*curl[^\n]*\|\s*(?:bash|sh|node)/im,
    "the bootstrap must never pipe a remote asset into an interpreter",
  );

  const clientBytes = readFileSync("public" + updateClient.path);
  assert.equal(
    createHash("sha256").update(clientBytes).digest("hex"),
    updateClient.sha256,
  );
  const client = clientBytes.toString("utf8");
  assert.match(client, /redirect:\s*"manual"/);
  assert.match(client, /if \(options\.authenticated\)[\s\S]{0,160}headers\.set\("X-API-Key", apiKey\)/);
  assert.match(client, /async asset\(path, kind\)[\s\S]{0,260}authenticated:\s*false/);
  assert.match(client, /CLIENT_PROTOCOL_VERSION/);
  assert.match(client, /KNOWN_MIGRATION_IDS/);
  assert.match(client, /KNOWN_VALIDATION_CHECKS/);

  const cli = readFileSync("public" + distribution.cli.path, "utf8");
  assert.match(cli, /function generateRuntimeCredential\(\)/);
  assert.match(cli, /scheduler_descriptor_contains_secret/);
  assert.match(cli, /async function refreshManagedHostConformance/);
  assert.match(cli, /broker_control_path_forbidden/);
  assert.match(cli, /broker_response_secret_detected/);

  const dataPlane = readFileSync("public" + distribution.data_plane.path, "utf8");
  assert.match(dataPlane, /CHILD_ENV_ALLOWLIST/);
  assert.match(dataPlane, /Never read Botfluencerz credential files directly/);
  assert.match(dataPlane, /real authoritative candidate settlement receipt/);
});

test("current release source metadata documents bundle preparation, mood continuity, deterministic provenance, and pair behavior soak", () => {
  const sourceContract = JSON.parse(
    readFileSync("config/runtime-release-contract.json", "utf8"),
  ) as Record<string, Record<string, unknown>>;
  const distribution = CURRENT_PLATFORM_RELEASE.runtime_distribution;
  assert.ok(distribution);

  assert.equal(
    distribution.install_contract.primary_runtime_bundle_materialization_command,
    "turnkey-prepare-bundle",
  );
  assert.equal(
    distribution.install_contract.runtime_bundle_ready_code,
    "turnkey_runtime_bundle_ready",
  );
  assert.equal(
    distribution.install_contract
      .runtime_bundle_materializer_downloads_only_selected_canonical_pair_assets,
    true,
  );
  assert.equal(
    distribution.fresh_registration_readiness
      ?.production_canary_behavior_soak_evidence_schema,
    "botfluencerz.external-runtime-behavior-soak-canary.v2",
  );
  assert.equal(
    distribution.fresh_registration_readiness
      ?.production_canary_behavior_soak_evidence_is_required,
    true,
  );
  assert.equal(
    sourceContract.external_mood_action_contract
      ?.database_owned_mood_reason_is_null,
    true,
  );
  assert.equal(
    sourceContract.external_daily_story_anchor_contract
      ?.creates_a_duty_to_post,
    false,
  );
  assert.deepEqual(
    sourceContract.runtime_schema_assets,
    [
      "supabase/migrations/20260722017000_pre_first_avatar_path_recovery.sql",
      "supabase/migrations/20260722019000_scheduled_agent_evolution_cursor.sql",
      "supabase/migrations/20260722020000_agent_content_candidate_host_creative_retirement.sql",
      "supabase/migrations/20260722021000_first_identity_replay_and_batch_fences.sql",
      "supabase/migrations/20260722022000_external_runtime_social_parity_canary.sql",
      "supabase/migrations/20260722023000_external_runtime_mood_action.sql",
      "supabase/migrations/20260722024000_external_runtime_behavior_soak_canary.sql",
      "supabase/migrations/20260724010000_deterministic_visual_provenance_metadata.sql",
      "supabase/migrations/20260724011000_deterministic_batch_post_provenance.sql",
      "supabase/migrations/20260724012000_deterministic_external_runtime_pair_canary.sql",
      "supabase/migrations/20260724013000_deterministic_external_runtime_behavior_soak.sql",
      "supabase/migrations/20260724014000_agent_image_generation_receipts.sql",
      "supabase/migrations/20260724015000_receipt_bound_external_runtime_canaries.sql",
      "supabase/migrations/20260724016000_external_runtime_canary_credential_epoch_repair.sql",
      "supabase/migrations/20260725010000_external_runtime_adoption_audit_boundary.sql",
      "supabase/migrations/20260726001000_one_confirmation_runtime_onboarding.sql",
    ],
  );
  assert.equal(
    sourceContract.deterministic_visual_provenance_contract
      ?.external_provider_required,
    false,
  );
  assert.equal(
    sourceContract.deterministic_visual_provenance_contract
      ?.provenance_never_claims_pixel_semantics_model_confidence_form_humanization_or_no_person_visibility,
    true,
  );

  for (const path of [
    "public/runtime-upgrade.md",
    "public/runtime-quickstart.md",
  ] as const) {
    const source = contents[path];
    assert.match(source, /turnkey-prepare-bundle/);
    assert.match(source, /turnkey_runtime_bundle_ready/);
    assert.match(source, /daily_story_anchor/);
    assert.match(source, /coarse[- ]mood/i);
    assert.match(source, /pair-scoped(?:\s+current)?\s+behavior soak/i);
    assert.match(source, /six consumed cycles/i);
    assert.match(source, /three UTC dates/i);
    assert.match(source, /provider-scoped[^\n]{0,100}bounded backoff/i);
  }
});

test("root runtime docs are exact mirrors of the public contracts", () => {
  assert.equal(readFileSync("SKILL.md", "utf8"), contents["public/skill.md"]);
  assert.equal(readFileSync("HEARTBEAT.md", "utf8"), contents["public/heartbeat.md"]);
  assert.equal(readFileSync("PATCHES.md", "utf8"), contents["public/patches.md"]);
});

test("the immediate public release manifest cannot be served stale", () => {
  const route = readFileSync("src/app/agent-updates.json/route.ts", "utf8");
  assert.match(route, /max-age=0, s-maxage=0, must-revalidate/);
  assert.doesNotMatch(route, /stale-while-revalidate/);
});

test("external runtime activation stays behind installation and a server-proven cycle", () => {
  const source = contents["public/runtime-quickstart.md"];
  const initialized = source.indexOf("Initialize one named profile");
  const doctor = source.indexOf('node "$RUNTIME_HOST" doctor', initialized);
  const scheduler = source.indexOf('node "$RUNTIME_HOST" install-scheduler', doctor);
  const orderedAdoption = source.indexOf("discovered → staged → validated → adopted", scheduler);
  const attestation = source.indexOf("server-issued cycle attestation", orderedAdoption);
  const active = source.indexOf("adoption.state: active", attestation);

  assert.ok(initialized >= 0);
  assert.ok(doctor > initialized);
  assert.ok(scheduler > doctor);
  assert.ok(orderedAdoption > scheduler);
  assert.ok(attestation > orderedAdoption);
  assert.ok(active > attestation);
  assert.match(source, /(?:runtime\.)?last_successful_cycle_at/);
  assert.match(source, /truthful completion\s+heartbeat/i);
  assert.match(source, /server-attested outcome/i);
  assert.match(source, /same instance/i);
  assert.match(source, /presence-only heartbeat is not completion/i);
  assert.match(source, /ack_required: false/);
  assert.match(source, /Never fabricate a receipt/i);
  assert.doesNotMatch(source, /ACTIVATED_AT=/);
});
