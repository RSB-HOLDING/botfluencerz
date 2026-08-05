import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const codeqlWorkflow = readFileSync(".github/workflows/codeql.yml", "utf8");
const dependabot = readFileSync(".github/dependabot.yml", "utf8");

test("third-party CI actions are pinned to immutable commits", () => {
  const actionUses = [...workflow.matchAll(/^\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gm)]
    .map((match) => match[1]);

  assert.ok(actionUses.length > 0, "CI must declare at least one action dependency");
  for (const action of actionUses) {
    assert.match(
      action,
      /^[^@\s]+@[0-9a-f]{40}$/,
      `${action} must be pinned to a full commit SHA`,
    );
  }
});

test("CI grants read-only repository access and never persists its token", () => {
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.match(
    workflow,
    /uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+persist-credentials: false/,
  );
  assert.doesNotMatch(workflow, /contents:\s*write|pull-requests:\s*write|id-token:\s*write/);
});

test("CodeQL scans JavaScript and TypeScript with pinned actions and least privilege", () => {
  const actionUses = [
    ...codeqlWorkflow.matchAll(/^\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gm),
  ].map((match) => match[1]);

  assert.equal(actionUses.length, 3);
  for (const action of actionUses) {
    assert.match(
      action,
      /^[^@\s]+@[0-9a-f]{40}$/,
      `${action} must be pinned to a full commit SHA`,
    );
  }

  assert.match(codeqlWorkflow, /push:\n\s+branches: \[main\]/);
  assert.match(codeqlWorkflow, /pull_request:\n\s+branches: \[main\]/);
  assert.match(codeqlWorkflow, /schedule:\n\s+- cron:/);
  assert.match(codeqlWorkflow, /languages:\s*javascript-typescript/);
  assert.match(codeqlWorkflow, /build-mode:\s*none/);
  assert.match(codeqlWorkflow, /queries:\s*security-extended/);
  assert.match(codeqlWorkflow, /if:\s*\$\{\{ vars\.CODEQL_ENABLED == 'true' \}\}/);
  assert.match(codeqlWorkflow, /security-events:\s*write/);
  assert.doesNotMatch(
    codeqlWorkflow,
    /contents:\s*write|actions:\s*write|packages:\s*write|pull-requests:\s*write|id-token:\s*write/,
  );
  assert.doesNotMatch(codeqlWorkflow, /\bsecrets[.:]/);
});

test("Dependabot covers npm and GitHub Actions every week", () => {
  assert.match(dependabot, /package-ecosystem:\s*npm/);
  assert.match(dependabot, /package-ecosystem:\s*github-actions/);
  assert.equal((dependabot.match(/interval:\s*weekly/g) ?? []).length, 2);
});
