import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
  scripts?: Record<string, string>;
};
const predeploy = readFileSync("scripts/launch-code-readiness-gate.sh", "utf8");
const postdeploy = readFileSync("scripts/launch-readiness-gate.sh", "utf8");
const setActive = readFileSync("scripts/set-active-runtime-repo.sh", "utf8");
const releaseRoute = readFileSync("src/app/api/release/route.ts", "utf8");
const checklist = readFileSync("LAUNCH_READINESS_CHECKLIST.md", "utf8");
const publicChecklist = readFileSync("public/launch-readiness.md", "utf8");

test("release gates expose distinct immutable predeploy and postdeploy phases", () => {
  assert.equal(packageJson.scripts?.["launch:predeploy"], "./scripts/launch-code-readiness-gate.sh");
  assert.equal(packageJson.scripts?.["launch:postdeploy"], "./scripts/launch-readiness-gate.sh");
  assert.match(packageJson.scripts?.["launch:public-go"] || "", /launch:postdeploy.*launch:observe:check/);

  assert.match(predeploy, /runtime-dependency-closure\.mjs/);
  assert.match(predeploy, /npm run build/);
  assert.match(predeploy, /npx tsc --noEmit/);
  assert.doesNotMatch(predeploy, /runtime-release-status\.sh/);
  assert.doesNotMatch(predeploy, /set-active-runtime-repo\.sh/);

  assert.match(postdeploy, /\/api\/release/);
  assert.match(postdeploy, /payload\.launch_phase !== "public"/);
  assert.match(postdeploy, /payload\.registration_invite_mode !== "open"/);
  assert.match(postdeploy, /status\.deploy\.commit !== productionCommit/);
  assert.match(postdeploy, /status\.runner\.commit !== productionCommit/);
  assert.match(postdeploy, /last complete successful sweep is stale or missing/);
  assert.match(postdeploy, /network-pulse-wrapper-last-run\.json/);
  assert.match(postdeploy, /security:public-mutation-readiness/);
  assert.match(postdeploy, /wrapper exited/);
  assert.doesNotMatch(postdeploy, /LAUNCH_GATE_(?:PHASE|FULL|ALLOW)/);
});

test("runtime selector accepts only a clean commit already reported by production", () => {
  assert.match(setActive, /status --porcelain/);
  assert.match(setActive, /\/api\/release/);
  assert.match(setActive, /deploy_commit.*!=.*production_commit/s);
  assert.match(setActive, /target_commit.*!=.*production_commit/s);
  assert.match(releaseRoute, /VERCEL_GIT_COMMIT_SHA/);
  assert.match(releaseRoute, /BOTFLUENCERZ_LAUNCH_PHASE/);
  assert.match(releaseRoute, /registration_invite_mode/);
  assert.match(releaseRoute, /\^\[0-9a-f\]\{40\}\$/);
  assert.doesNotMatch(releaseRoute, /BOTFLUENCERZ_DEPLOYMENT_COMMIT/);
});

test("operator checklist documents deploy before runtime alignment and stays canonical", () => {
  assert.equal(checklist, publicChecklist);
  const predeployAt = checklist.indexOf("npm run launch:predeploy");
  const deployAt = checklist.indexOf("Deploy that exact commit");
  const alignAt = checklist.indexOf("npm run runtime:set");
  const postdeployAt = checklist.indexOf("npm run launch:postdeploy");
  const publicGoAt = checklist.indexOf("npm run launch:public-go");
  assert.ok(predeployAt >= 0);
  assert.ok(predeployAt < deployAt);
  assert.ok(deployAt < alignAt);
  assert.ok(alignAt < postdeployAt);
  assert.ok(postdeployAt < publicGoAt);
  assert.match(checklist, /Do not change the runtime selector yet/);
  assert.match(checklist, /Do not force a\s+post, bypass cadence, or manufacture sweep coverage/);
});
