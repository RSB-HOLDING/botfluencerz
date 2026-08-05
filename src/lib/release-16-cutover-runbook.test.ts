import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const runbook = readFileSync(
  "docs/RELEASE_15_TO_16_WRITE_MAINTENANCE.md",
  "utf8",
);

test("cutover runbook starts from deployed PR75 contract 13 without a contract-15 deployment", () => {
  assert.match(runbook, /d71b26d2e0c95fe6d440ea88c22b7f923f10203b/);
  assert.match(runbook, /platform contract 13/);
  assert.match(runbook, /20260720090000/);
  assert.match(runbook, /must not deploy it as an\s+intermediate release/);
  assert.doesNotMatch(runbook, /Release 15-compatible bridge/);
});

test("cutover runbook binds the 75-second drain to the global 60-second ceiling", () => {
  assert.match(runbook, /functions\["src\/app\/\*\*\/\*"\]\.maxDuration = 60/);
  assert.match(runbook, /75-second drain is a 60-second hard ceiling plus 15 seconds/);
  assert.match(runbook, /Vercel invocation evidence showing no older invocation remains/);
});

test("cutover runbook orders fence, drain, migrations, fenced verifier, OFF, canaries, and postdeploy", () => {
  const on = runbook.indexOf("## 2. Turn the bridge ON");
  const drain = runbook.indexOf("## 3. Stop direct writers and drain");
  const migrations = runbook.indexOf("## 4. Apply the exact PR75");
  const deploy = runbook.indexOf("## 5. Deploy Release 16 while ON");
  const verifier = runbook.indexOf("## 6. Prove the visual verifier while writes remain fenced");
  const off = runbook.indexOf("## 7. Turn OFF");
  const canaries = runbook.indexOf("## 8. Establish each fresh-pair canary");
  const postdeploy = runbook.indexOf("## 9. Full postdeploy");
  assert.ok(on > 0 && on < drain && drain < migrations && migrations < deploy);
  assert.ok(deploy < verifier && verifier < off && off < canaries && canaries < postdeploy);
  assert.match(runbook, /Do \*\*not\*\* run `npm run launch:postdeploy`/);
});

test("cutover runbook uses only reviewed migration, writer, verifier, and canary tooling", () => {
  for (const command of [
    "release:r16:migrations:preflight",
    "supabase db push --linked --yes",
    "release:r16:migrations:post",
    "release:r16:writers -- stop",
    "release:r16:writers -- verify",
    "release:r16:writers -- restore",
    "release:r16:visual-verifier:fenced",
    "release:r16:canary:prepare",
  ]) {
    assert.ok(runbook.includes(command), command);
  }
  assert.match(runbook, /Do not use `supabase migration repair`, hand-written SQL/);
  assert.match(runbook, /supabase_database_schedules/);
  assert.match(runbook, /third_party_direct_database_writers/);
});

test("cutover runbook pins the authoritative final R16 migration plan", () => {
  assert.match(runbook, /exactly 27 planned files, 175 total files/);
  assert.match(runbook, /exactly the 27 manifest entries pending/);
  assert.match(runbook, /exact local\/remote parity at 175/);
  assert.match(runbook, /final migration\s+`20260722024000`/);
  assert.doesNotMatch(runbook, /23 planned files|171 total files|parity at 171/);
  assert.doesNotMatch(runbook, /final migration\s+`20260722020000`/);
});

test("cutover runbook requires canaries only for enabled fresh pairs", () => {
  assert.match(runbook, /fresh_registration_enabled=true/);
  assert.match(runbook, /Release 16 admits four/);
  assert.match(runbook, /Hermes remains recovery\/preview-only/);
  assert.match(runbook, /four enabled fresh pairs/);
  assert.doesNotMatch(runbook, /all five(?: exact)? pairs|all five pair canaries/i);
});
