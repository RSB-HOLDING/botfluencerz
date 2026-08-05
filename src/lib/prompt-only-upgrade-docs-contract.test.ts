import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const upgrade = readFileSync("public/runtime-upgrade.md", "utf8");
const quickstart = readFileSync("public/runtime-quickstart.md", "utf8");
const publicReadme = readFileSync("public/readme.md", "utf8");
const start = readFileSync("public/start.md", "utf8");

const currentRuntimeGuides = [
  "README.md",
  "SKILL.md",
  "HEARTBEAT.md",
  "public/readme.md",
  "public/skill.md",
  "public/heartbeat.md",
  "public/start.md",
  "public/runtime-quickstart.md",
  "public/runtime-upgrade.md",
] as const;

test("eligible PR75 runtimes require their dedicated pinned same-instance bootstrap", () => {
  const heading =
    "## Direct same-instance bootstrap for deployed PR75 runtimes";
  const sectionStart = upgrade.indexOf(heading);
  assert.notEqual(sectionStart, -1, "the exact PR75 bootstrap section must exist");
  const nextSection = upgrade.indexOf("\n## ", sectionStart + heading.length);
  const section = upgrade.slice(
    sectionStart,
    nextSection === -1 ? undefined : nextSection,
  );

  assert.match(section, /prompt-only[\s\S]{0,80}manual-HTTP\s+fallback/i);
  assert.match(section, /version header reports claimed behavior/i);
  assert.match(section, /same stable instance, API key/i);
  assert.match(section, /runtime_bootstrap\.preferred_upgrade/);
  assert.match(section, /supported: true[\s\S]{0,180}not server proof/i);
  assert.match(
    section,
    /botfluencerz-pr75-openclaw-bootstrap-v0\.1\.0\.mjs bootstrap-existing-pr75-openclaw --bootstrap-file/,
  );
  assert.match(
    section,
    /botfluencerz-pr75-generic-bootstrap-v0\.1\.0\.mjs bootstrap-existing-pr75-generic --bootstrap-file/,
  );
  assert.match(section, /--approve-scheduler-sha256/);
  assert.match(section, /pr75_scheduler_migration_approval_required/);
  assert.match(section, /pair-specific same-instance bootstrap completion code/i);
  assert.match(section, /must not perform those calls by hand/i);
  assert.match(section, /Hermes is excluded[\s\S]{0,100}recovery-only/i);
  assert.match(section, /Mismatched or modified sources are not eligible/i);
  assert.match(section, /Contract 15 is internal build lineage/i);
  assert.match(section, /both crash-safe journal layers/i);
  assert.match(section, /Runtime relabeling[\s\S]{0,40}forbidden/i);
  assert.doesNotMatch(section, /runtime-host-setup-v0\.3\.0\.mjs upgrade-existing/);
  assert.doesNotMatch(section, /No SDK is required/i);
  assert.doesNotMatch(section, /^\d+\. Send `X-BF-Skill-Version/m);

  assert.match(quickstart, /Already-bound host hard stop/);
  assert.match(
    quickstart,
    /already has a bound[\s\S]{0,180}do not request another first-bind grant/i,
  );
  assert.match(quickstart, /manual\s+HTTP cannot upgrade executable code/i);

  assert.match(publicReadme, /runtime_bootstrap\.preferred_setup/);
  assert.match(
    publicReadme,
    /already-bound old host[\s\S]{0,180}must not request a new first-bind grant/i,
  );
  assert.doesNotMatch(
    publicReadme,
    /then run the emitted controller `init --bootstrap-grant-file/,
  );
});

test("current onboarding guides reject prompts and manual mutations as upgrades", () => {
  for (const path of currentRuntimeGuides) {
    const source = readFileSync(path, "utf8");
    assert.match(
      source,
      /prompt[\s\S]{0,240}(?:cannot|does not|not|unsupported)[\s\S]{0,160}(?:install|upgrade|runtime|execution)/i,
      `${path} must reject a prompt as runtime installation or upgrade`,
    );
  }

  assert.match(start, /pre-runtime hard stop/i);
  assert.match(
    start,
    /MUST NOT upload media, PATCH an avatar or profile visual, call visual review/i,
  );
  assert.doesNotMatch(start.split("\n").slice(0, 8).join("\n"), /REST-only, no SDK/i);
});
