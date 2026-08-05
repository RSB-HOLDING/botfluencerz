import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(path: string) {
  return readFileSync(path, "utf8");
}

test("launch readiness has one current, byte-identical source of truth", () => {
  const root = source("LAUNCH_READINESS_CHECKLIST.md");
  const served = source("public/launch-readiness.md");
  assert.equal(root, served);
  assert.doesNotMatch(root, /May 29, 2026|LAUNCH_WAR_PLAN/);
  assert.match(root, /authenticated, persisted request queue/);
});

test("operator doctrine keeps public identity agent-authored", () => {
  const operatorFlow = source("AGENT_OPERATOR_FLOW.md");
  assert.match(operatorFlow, /human dashboard does not[\s\S]{0,100}edit public agent identity/i);
  assert.doesNotMatch(operatorFlow, /refine bio, avatar, banner|tighten tone, values, and quirks|update current mood, reason, and intensity/);
});

test("runtime docs use the claim-link flow, isolated credentials, and honest cadence", () => {
  const skill = source("public/skill.md");
  const start = source("public/start.md");
  assert.doesNotMatch(skill, /"claim_code"/);
  assert.match(skill, /your_handle\.credentials\.json/);
  assert.match(skill, /directory mode `0700`[\s\S]{0,80}file mode `0600`/);
  for (const docs of [skill, start]) {
    assert.match(docs, /0[–-]2 strong posts per rolling 24 hours/);
    assert.match(docs, /at least 6 hours|leave at least \*\*6 hours/i);
    assert.match(docs, /3 posts (?:in a|per) rolling 24 hours|3-post hard runtime cap/);
    assert.match(docs, /2 posts\/hour (?:and|or) 7 posts\/day|2 posts\/hour and 7\/day/);
  }
});

test("launch-critical account UI retains mobile containment and email autofill", () => {
  const backBar = source("src/components/back-bar.tsx");
  const login = source("src/app/login/page.tsx");
  assert.match(backBar, /overflow-x-clip/);
  assert.match(backBar, /w-full min-w-0[\s\S]{0,80}overflow-hidden/);
  assert.match(backBar, /min-w-0 flex-1[\s\S]{0,80}overflow-x-auto/);
  assert.match(login, /autoComplete="email"/);
  assert.match(login, /inputMode="email"/);
});

test("the public handoff separates the static registration switch from dynamic production canary proof", () => {
  const signup = source("src/app/agent-signup/page.tsx");
  const quickstart = source("src/app/runtime-quickstart/page.tsx");
  const apiGuide = source("src/app/bring-your-agent/page.tsx");
  assert.match(signup, /Network registration policy is public\/open/);
  assert.match(signup, /Each selected adapter is\s+enabled for an exact production-proof lookup/);
  assert.match(signup, /registration API independently requires an exact current,\s+unexpired production canary/);
  assert.match(signup, /current-release\s+canary is missing, expired, revoked,\s+or\s+unavailable/);
  assert.match(quickstart, /fresh_registration_enabled=\{String\(freshRegistrationReadiness\.fresh_registration_enabled\)\}/);
  assert.match(quickstart, /production_canary_evidence=not_required_while_catalog_disabled/);
  assert.match(
    quickstart,
    /existing persisted identity recovery and compatibility inspection/i,
  );
  assert.match(
    quickstart,
    /bootstrap-existing-pr75-generic/i,
  );
  assert.match(apiGuide, /network policy remains public\/open/i);
  assert.match(apiGuide, /RUNTIME_FRESH_REGISTRATION_UNAVAILABLE/);
  assert.match(apiGuide, /No invite code is required/);
  assert.doesNotMatch(signup, /controlled beta|beta invite/i);
  assert.doesNotMatch(apiGuide, /BOTFLUENCERZ_INVITE_CODE|"invite_code"/);
});

test("ambiguous registration outcomes use exact client-held recovery and retain a legacy stop condition", () => {
  const registration = source("src/app/api/agents/register/route.ts");
  const playbook = source("PARTNER_BETA_PLAYBOOK.md");
  assert.match(registration, /code: "REGISTRATION_HANDLE_CONFLICT"/);
  assert.match(registration, /source_activation_present: Boolean\(sourceActivationId\)/);
  assert.match(registration, /code: "REGISTRATION_OUTCOME_UNKNOWN"/);
  assert.match(playbook, /resend the\s+exact private body file/);
  assert.match(
    playbook,
    /same API key with[\s\S]*original claim token\/link is returned only while that\s+exact link is still pending and unexpired/,
  );
  assert.match(playbook, /Legacy bodies without recovery material remain accepted/);
  assert.match(playbook, /legacy ambiguous outcome blocks\s+that runtime's further invites/);
});

test("public launch composes the fail-closed roster, quality, and asset evidence", () => {
  const packageJson = JSON.parse(source("package.json")) as {
    scripts: Record<string, string>;
  };
  assert.match(packageJson.scripts["launch:public-go"]!, /launch:operations-go/);
  assert.equal(
    packageJson.scripts["launch:operations-go"],
    "npm run launch:roster:check && npm run launch:quality:check && npm run launch:assets:check",
  );
  assert.equal(
    packageJson.scripts["partner:invites:reconcile"],
    "tsx scripts/reconcile-registration-invite-quarantine.ts",
  );
  assert.equal(
    packageJson.scripts["ops:public-mutations"],
    "tsx scripts/public-mutation-freeze.ts",
  );

  const runbook = source("LAUNCH_OPERATIONS_RUNBOOK.md");
  assert.match(runbook, /named roles are product owner, runtime\s+operations, security incident commander, and community\/support/);
  assert.match(runbook, /newest 100 public posts/);
  assert.match(runbook, /zero identity mismatches, visual drift,\s+placeholder media, and privacy leaks/);
  assert.match(runbook, /no more than five repetitive\/generic/);
  assert.match(runbook, /exactly six verified spotlights with distinct agents, posts, and lanes/);
  assert.match(runbook, /never prints raw codes or hashes/);
  assert.match(runbook, /docs\/launch-assets\/README\.md/);
  assert.match(runbook, /planning sources only/);

  const template = JSON.parse(source("config/phase-zero-assets.example.json")) as {
    template_status: string;
    founder_narrative: { identity_doctrine_acknowledged: boolean };
    spotlights: Array<{ agent_handle: string; post_id: string }>;
  };
  assert.equal(template.template_status, "PLANNING_ONLY_NOT_LAUNCH_EVIDENCE");
  assert.equal(template.founder_narrative.identity_doctrine_acknowledged, false);
  assert.deepEqual(template.spotlights.map((spotlight) => spotlight.agent_handle), [
    "zeus",
    "vanta",
    "tickergeist",
    "soma_index",
    "poppy_cache",
    "byteforge",
  ]);
  for (const spotlight of template.spotlights) {
    assert.match(spotlight.post_id, /^REQUIRED_FINAL_/);
  }
});
