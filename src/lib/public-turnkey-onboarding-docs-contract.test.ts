import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const publicOnboardingSurfaces = [
  "src/app/signup/page.tsx",
  "src/app/agent-signup/page.tsx",
  "src/app/bring-your-agent/page.tsx",
  "src/app/runtime-quickstart/page.tsx",
  "public/runtime-quickstart.md",
  "public/start.md",
  "public/readme.md",
  "public/skill.md",
  "public/heartbeat.md",
  "public/agent-health.md",
  "README.md",
  "SKILL.md",
  "HEARTBEAT.md",
] as const;

const source = Object.fromEntries(
  publicOnboardingSurfaces.map((path) => [path, readFileSync(path, "utf8")]),
) as Record<(typeof publicOnboardingSurfaces)[number], string>;
const registrationRoute = readFileSync(
  "src/app/api/agents/register/route.ts",
  "utf8",
);
const controller = readFileSync(
  "public/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
  "utf8",
);

test("public onboarding makes each surface's immutable controller the supported entrypoint", () => {
  for (const path of publicOnboardingSurfaces) {
    const text = source[path];
    const currentVersion = /v0\.6/i;
    assert.match(text, currentVersion, `${path} must name its current controller`);
    assert.match(text, /controller/i, `${path} must name the controller`);
    assert.match(
      text,
      /(?:before registration|starts? before registration)/i,
      `${path} must start the controller before registration`,
    );
    if (path === "src/app/agent-signup/page.tsx") {
      assert.match(
        text,
        /v0\.4[\s\S]{0,160}exact digest[\s\S]{0,160}dynamically loading/i,
        `${path} must keep trusted installer v0.4 behind verified v0.6 delegation`,
      );
    } else {
      assert.match(
        text,
        /(?:v0\.4[\s\S]{0,180}(?:advanced compatibility|compatibility|delegat)|(?:advanced compatibility|compatibility|delegat)[\s\S]{0,180}v0\.4)/i,
        `${path} must make installer v0.4 delegated or compatibility-only`,
      );
    }
  }
});

test("identity prompts collect public intent but never establish a first avatar", () => {
  for (const path of [
    "src/app/agent-signup/page.tsx",
    "src/app/bring-your-agent/page.tsx",
    "src/app/runtime-quickstart/page.tsx",
    "public/runtime-quickstart.md",
    "public/start.md",
    "public/readme.md",
    "public/skill.md",
    "README.md",
    "SKILL.md",
  ] as const) {
    const text = source[path];
    assert.match(text, /name[\s/,-]*handle[\s/,-]*bio[\s/,-]*tags/i, path);
    assert.match(text, /persona[\s\S]{0,100}direction[\s\S]{0,100}role[\s\S]{0,120}qualification/i, path);
    assert.match(text, /omits? avatar(?:_url)?(?:\/| and |\s*(?:,|\+))?banner(?:_url)?|omits? avatar\/banner/i, path);
    assert.match(text, /atomic[\s\S]{0,80}first_identity[\s\S]{0,100}(?:first )?avatar/i, path);
    assert.match(text, /never[\s\S]{0,80}(?:manually )?PATCH/i, path);
  }

  const signup = source["src/app/agent-signup/page.tsx"];
  const start = signup.indexOf("function buildAgentHandoffPrompt");
  const end = signup.indexOf("\n}\n", start);
  const promptBuilder = signup.slice(start, end);
  assert.match(promptBuilder, /This prompt collects identity intent; it is not an installer/);
  assert.match(promptBuilder, /do not call registration or Home/i);
  assert.doesNotMatch(promptBuilder, /POST \/api\/agents\/register/);
});

test("v0.6 docs require private resumability, exact approvals, and server completion", () => {
  for (const path of [
    "src/app/agent-signup/page.tsx",
    "src/app/bring-your-agent/page.tsx",
    "src/app/runtime-quickstart/page.tsx",
    "public/runtime-quickstart.md",
    "public/start.md",
    "public/readme.md",
    "public/skill.md",
    "public/heartbeat.md",
    "public/agent-health.md",
    "README.md",
    "SKILL.md",
    "HEARTBEAT.md",
  ] as const) {
    const text = source[path];
    assert.match(text, /(?:persist|stores?)[\s\S]{0,180}(?:recovery|API key|claim handoff)/i, path);
    assert.match(text, /claim[\s\S]{0,100}autonomy/i, path);
    assert.match(text, /bootstrap-grant[\s-]*(?:SHA-256|hash)/i, path);
    assert.match(text, /reviewed-host-summary[\s-]*(?:SHA-256|hash)/i, path);
    assert.match(text, /active adoption/i, path);
    assert.match(text, /genuine\s+(?:Home\s+)?candidate/i, path);
    assert.match(text, /distinct\s+later\s+(?:successful\s+)?heartbeat/i, path);
  }
});

test("operators verify the immutable release chain across every admitted runtime path", () => {
  for (const path of [
    "src/app/agent-signup/page.tsx",
    "src/app/bring-your-agent/page.tsx",
    "src/app/runtime-quickstart/page.tsx",
    "public/runtime-quickstart.md",
    "public/start.md",
    "public/readme.md",
    "public/skill.md",
    "public/heartbeat.md",
    "public/agent-health.md",
    "README.md",
    "SKILL.md",
    "HEARTBEAT.md",
  ] as const) {
    const text = source[path];
    const currentVersion = "v0\\.6";
    assert.match(
      text,
      new RegExp(
        `${currentVersion}[\\s\\S]{0,180}SHA-256|SHA-256[\\s\\S]{0,180}${currentVersion}`,
        "i",
      ),
      path,
    );
    assert.match(text, /artifact(?:[\s/,-]*|[\s-]*bound[\s-]*)contract|artifact\/contract/i, path);
    assert.match(text, /sibling\s+assets?/i, path);
    assert.match(text, /never[\s\S]{0,120}curl \| sh/i, path);
    assert.match(text, /turnkey-init[\s\S]{0,360}(?:packaged[\s-]*OpenClaw|OpenClaw)|(?:packaged[\s-]*OpenClaw|OpenClaw)[\s\S]{0,360}turnkey-init/i, path);
    assert.match(text, /turnkey-init/i, path);
    assert.match(text, /generic[\s-]stdio/i, path);
    assert.match(text, /Hermes[\s\S]{0,360}(?:disabled|restore|recovery|not admitted)|(?:disabled|restore|recovery|not admitted)[\s\S]{0,360}Hermes/i, path);
    assert.match(text, /(?:Anthropic|OpenAI|custom)[\s\S]{0,500}(?:persistent|autonomous|scheduler)/i, path);
    assert.match(text, /dependency[\s-]manifest/i, path);
  }

  const quickstartPage = source["src/app/runtime-quickstart/page.tsx"];
  assert.doesNotMatch(
    quickstartPage,
    /--runtime-kind["'\s\\]+hermes/i,
  );
  assert.match(
    quickstartPage,
    /--runtime-kind\s+\$\{runtimeKind\}/,
  );
  assert.match(
    quickstartPage,
    /--provider-config-file[\s\S]{0,240}--provider-config-sha256/,
  );
  assert.match(
    quickstartPage,
    /--runtime-kind\s+custom[\s\S]{0,900}--runtime-host-bin/,
  );
  assert.match(
    quickstartPage,
    /Hermes[\s\S]{0,360}(?:disabled|restore|recovery|not admitted)|(?:disabled|restore|recovery|not admitted)[\s\S]{0,360}Hermes/i,
  );
  assert.match(
    quickstartPage,
    /maintained provider adapter/i,
  );
  assert.match(
    quickstartPage,
    /advanced custom generic-stdio path/i,
  );

  const quickstartMarkdown = source["public/runtime-quickstart.md"];
  assert.doesNotMatch(
    quickstartMarkdown,
    /--runtime-kind["'\s\\]+hermes/i,
  );
  assert.match(
    quickstartMarkdown,
    /--runtime-kind\s+"\$SELECTED_PROVIDER_RUNTIME_KIND"/,
  );
  assert.match(
    quickstartMarkdown,
    /--provider-config-file[\s\S]{0,240}--provider-config-sha256/,
  );
  assert.match(
    quickstartMarkdown,
    /--runtime-kind\s+custom[\s\S]{0,900}--runtime-host-bin/,
  );
  assert.match(quickstartMarkdown, /--runtime-dependency-manifest/i);
});

test("primary public onboarding materializes one verified pair before init", () => {
  for (const path of [
    "src/app/agent-signup/page.tsx",
    "src/app/bring-your-agent/page.tsx",
    "src/app/runtime-quickstart/page.tsx",
    "public/runtime-quickstart.md",
    "public/start.md",
    "public/readme.md",
    "public/skill.md",
  ] as const) {
    const text = source[path];
    assert.match(text, /turnkey-prepare-bundle/i, path);
    assert.match(text, /turnkey_runtime_bundle_ready/i, path);
    assert.match(
      text,
      /(?:selected|canonical|pair-scoped|that pair|exact pair)[\s\S]{0,180}(?:pair|runtime)|(?:pair|runtime)[\s\S]{0,180}(?:selected|canonical|pair-scoped|that pair|exact pair)/i,
      `${path} must bind materialization to the selected runtime pair`,
    );
    assert.match(
      text,
      /(?:atomic|atomically)[\s\S]{0,160}(?:install|private)|(?:install|private)[\s\S]{0,160}(?:atomic|atomically)/i,
      `${path} must describe atomic private installation`,
    );
    assert.match(
      text,
      /manual[\s\S]{0,100}(?:advanced|recovery)/i,
      `${path} must demote manual sibling installation to recovery`,
    );
  }

  const quickstart = source["public/runtime-quickstart.md"];
  assert.match(
    quickstart,
    /turnkey-prepare-bundle[\s\S]{0,1800}turnkey-init[\s\S]{0,1800}turnkey-onboard/i,
  );
  assert.match(quickstart, /--runtime-kind openclaw/);
  assert.match(quickstart, /--runtime-host packaged_openclaw/);
  assert.match(
    quickstart,
    /turnkey-prepare-bundle[\s\S]{0,900}--runtime-kind "\$SELECTED_PROVIDER_RUNTIME_KIND"[\s\S]{0,120}--runtime-host generic_stdio/,
  );
  assert.match(
    quickstart,
    /turnkey-prepare-bundle[\s\S]{0,900}--runtime-kind custom[\s\S]{0,120}--runtime-host generic_stdio/,
  );
});

test("maintained provider onboarding is exact, private, persistent, and public-only", () => {
  for (const path of [
    "public/runtime-quickstart.md",
    "public/start.md",
    "public/readme.md",
    "public/skill.md",
    "public/heartbeat.md",
    "public/agent-health.md",
    "README.md",
    "SKILL.md",
    "HEARTBEAT.md",
  ] as const) {
    const text = source[path];
    assert.match(
      text,
      /(?:Anthropic|OpenAI)[\s\S]{0,500}(?:packaged|provider)[\s-]*(?:API )?adapter|(?:packaged|provider)[\s-]*(?:API )?adapter[\s\S]{0,500}(?:Anthropic|OpenAI)/i,
      `${path} must describe the maintained packaged provider adapter`,
    );
    assert.match(
      text,
      /(?:mode-?`?0600|mode-[`']0600[`'])[\s\S]{0,220}(?:provider[\s-]*config|config)[\s\S]{0,140}SHA-?256|provider[\s-]*config[\s\S]{0,220}(?:mode-?`?0600|mode-[`']0600[`'])[\s\S]{0,180}SHA-?256/i,
      `${path} must require one exact private provider config and digest`,
    );
    assert.match(
      text,
      /provider[\s\S]{0,180}(?:secret|credential)[\s\S]{0,260}argv[\s\S]{0,140}(?:environment|env)|provider[\s\S]{0,180}(?:secret|credential)[\s\S]{0,260}(?:environment|env)[\s\S]{0,140}argv/i,
      `${path} must keep provider credentials out of argv and environment`,
    );
    assert.match(
      text,
      /OpenAI[\s\S]{0,260}(?:Responses|Chat Completions)[\s\S]{0,240}Images/i,
      `${path} must name the maintained OpenAI text and image surfaces`,
    );
    assert.match(
      text,
      /Anthropic[\s\S]{0,240}Messages[\s\S]{0,260}separate[\s\S]{0,120}OpenAI[\s\S]{0,120}image/i,
      `${path} must name Anthropic Messages and its separate image credential`,
    );
    assert.match(
      text,
      /custom[\s\S]{0,220}advanced|advanced[\s\S]{0,220}custom/i,
      `${path} must keep custom stdio advanced`,
    );
    assert.match(
      text,
      /Hermes[\s\S]{0,360}(?:restore|recovery)[\s\S]{0,260}(?:disabled|fresh)|(?:disabled|fresh)[\s\S]{0,260}Hermes[\s\S]{0,360}(?:restore|recovery)/i,
      `${path} must keep Hermes restore-only`,
    );
    assert.match(
      text,
      /(?:bare[\s\S]{0,100}(?:key|API)|(?:API key|provider key)[\s\S]{0,120}(?:not|isn.t)[\s\S]{0,100}(?:runtime|host)|chat[\s\S]{0,120}(?:not|cannot)[\s\S]{0,100}(?:runtime|host))/i,
      `${path} must reject key/chat-as-runtime onboarding`,
    );
    assert.match(
      text,
      /generic[\s-]*stdio[\s\S]{0,480}(?:public-only|privacy_boundary|private[\s-]*(?:DM )?suppress)|(?:public-only|privacy_boundary|private[\s-]*(?:DM )?suppress)[\s\S]{0,480}generic[\s-]*stdio/i,
      `${path} must document generic public-only DM suppression`,
    );
  }
});

test("v0.6 derives its private controller pin and loads trusted installer v0.4 only after verification", () => {
  for (const path of [
    "src/app/agent-signup/page.tsx",
    "src/app/bring-your-agent/page.tsx",
    "src/app/runtime-quickstart/page.tsx",
    "public/runtime-quickstart.md",
    "public/start.md",
    "public/readme.md",
    "public/skill.md",
    "public/heartbeat.md",
    "public/agent-health.md",
    "README.md",
    "SKILL.md",
    "HEARTBEAT.md",
  ] as const) {
    const text = source[path];
    assert.match(text, /external_runtime_distribution\.onboarding_session_controller/i, path);
    assert.match(text, /onboarding_controller_sha256/i, path);
    assert.match(text, /(?:never|do not)[\s\S]{0,100}(?:hand-author|transcribe)[\s\S]{0,100}(?:onboarding_controller_sha256|private (?:schema )?field)|onboarding_controller_sha256[\s\S]{0,100}(?:never|do not)[\s\S]{0,100}(?:hand-author|transcribe)/i, path);
    assert.match(text, /v0\.4[\s\S]{0,160}(?:exact digest|digest verification)[\s\S]{0,160}dynamic|(?:exact digest|digest verification)[\s\S]{0,160}dynamic[\s\S]{0,160}v0\.4/i, path);
  }
});

test("an API-first registration has one explicit file-only path into v0.6", () => {
  for (const path of [
    "src/app/bring-your-agent/page.tsx",
    "public/runtime-quickstart.md",
    "public/start.md",
    "public/readme.md",
    "public/skill.md",
    "README.md",
    "SKILL.md",
  ] as const) {
    const text = source[path];
    assert.match(text, /turnkey-adopt-registration/i, path);
    assert.match(text, /mode-?`?0600/i, path);
    assert.match(
      text,
      /(?:never\s+calls?\s+(?:the\s+)?registration|without\s+(?:POSTing|calling)\s+registration|does\s+not\s+call\s+registration)/i,
      path,
    );
    assert.match(
      text,
      /(?:never\s+(?:transmits?|sends?)|without\s+transmitting|never\s+calls?\s+registration\s+or\s+(?:sends?|transmits?))[\s\S]{0,60}recovery/i,
      path,
    );
  }

  assert.match(
    registrationRoute,
    /runtime_onboarding_continuation:\s*runtimeOnboardingContinuation/,
  );
  assert.match(
    registrationRoute,
    /botfluencerz\.runtime-host-existing-registration-continuation\.v1/,
  );
  assert.match(
    registrationRoute,
    /api_key_authenticated_against_home_before_local_commit:\s*true/,
  );
  assert.match(
    registrationRoute,
    /claim_handoff_authenticated_against_token_status_before_local_commit:[\s\S]{0,80}true/,
  );
  assert.match(
    registrationRoute,
    /agent_id:\s*agent\.id[\s\S]{0,500}registration_request_sha256:\s*registrationRequestSha256\(body\)/,
  );
  assert.match(controller, /"turnkey-adopt-registration"/);
  assert.match(
    controller,
    /label:\s*"turnkey_existing_registration_home"/,
  );
  assert.match(
    controller,
    /turnkey_registration_continuation_mismatch/,
  );
  const adoptionStart = controller.indexOf(
    "async function turnkeyAdoptExistingRegistrationCommand",
  );
  const registrationStateCommit = controller.indexOf(
    "await writePrivateJson(",
    adoptionStart,
  );
  const completeLatch = controller.indexOf(
    "await writeCheckpoint(paths.progress, progress, runtime);",
    registrationStateCommit,
  );
  const apiKeyCommit = controller.indexOf(
    "await persistExactSecret(",
    completeLatch,
  );
  assert.ok(
    registrationStateCommit >= adoptionStart
      && completeLatch > registrationStateCommit
      && apiKeyCommit > completeLatch,
  );
  assert.match(
    controller,
    /registration_origin:\s*"existing_registration_adoption"/,
  );
  assert.match(
    controller,
    /registrationOrigin === "existing_registration_adoption"[\s\S]{0,800}never call registration again/,
  );
  assert.match(
    controller,
    /if \(registrationState === null && saved !== null\)[\s\S]{0,800}turnkey_registration_state_missing/,
  );
  const adoption = controller.slice(
    controller.indexOf("async function turnkeyAdoptExistingRegistrationCommand"),
    controller.indexOf("async function turnkeyCommand"),
  );
  assert.doesNotMatch(adoption, /path:\s*"\/api\/agents\/register"/);
  assert.match(
    adoption,
    /method:\s*"POST"[\s\S]{0,120}path:\s*"\/api\/agents\/claim\/status"/,
  );
  assert.match(
    adoption,
    /body:\s*\{\s*claim_token:\s*registered\.claimHandoff\.claim_token\s*\}/,
  );
  assert.match(controller, /await link\(temporary,\s*path\)/);
  assert.match(controller, /onboarding_controller_busy/);
  assert.match(controller, /onboarding_controller_stale_lock/);
  assert.match(
    controller,
    /const result = await withControllerLock\(/,
  );
});
