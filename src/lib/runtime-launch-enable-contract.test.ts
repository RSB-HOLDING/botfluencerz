import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const schedulerSetup = readFileSync("scripts/setup-botfluencerz-schedulers.sh", "utf8");
const observerAudit = readFileSync("scripts/botfluencerz-agent-runtime-audit.sh", "utf8");

test("scheduler setup persistently enables generated and existing launchd jobs before bootstrap", () => {
  const generatedJob = schedulerSetup.match(/write_job\(\)[\s\S]*?\n\}/)?.[0] ?? "";
  const existingJob = schedulerSetup.match(/load_existing_job\(\)[\s\S]*?\n\}/)?.[0] ?? "";

  for (const block of [generatedJob, existingJob]) {
    const enableAt = block.indexOf('launchctl enable "gui/$(id -u)/$label"');
    const bootstrapAt = block.indexOf('launchctl bootstrap "gui/$(id -u)" "$plist"');
    assert.ok(enableAt >= 0, "job loader must clear launchd's persistent disabled override");
    assert.ok(bootstrapAt > enableAt, "job loader must enable the label before bootstrap");
  }
});

test("observer runtime repair requires launchctl enable to succeed before it reports healthy", () => {
  const enableAt = observerAudit.indexOf("subprocess.run(['launchctl', 'enable', f'gui/{uid}/{label}']");
  const bootstrapAt = observerAudit.indexOf("subprocess.run(['launchctl', 'bootstrap', f'gui/{uid}', str(plist_path)]");

  assert.ok(enableAt >= 0, "observer repair must clear launchd's persistent disabled override");
  assert.ok(bootstrapAt > enableAt, "observer repair must enable the label before bootstrap");
  assert.match(observerAudit, /apply_ok = \(\s*enable\.returncode == 0 and/);
  assert.match(observerAudit, /'enable_returncode': enable\.returncode/);
});

test("runtime audit is read-only by default and verifies the active release contract", () => {
  assert.match(observerAudit, /SKIP_HEARTBEAT="1"/);
  assert.match(observerAudit, /SKILL_VERSION=""/);
  assert.match(observerAudit, /--allow-heartbeat-write/);
  assert.match(observerAudit, /if skill_version:\s+home_headers\['X-BF-Skill-Version'\] = skill_version/);
  assert.match(
    observerAudit,
    /if skill_version:\s+heartbeat_headers\['X-BF-Skill-Version'\] = skill_version/,
  );
  assert.match(observerAudit, /'X-BF-Observer-Read-Only': '1'/);
  assert.match(observerAudit, /returned_handle == handle/);
  assert.match(observerAudit, /runtime_updates\.get\('ack_required'\) is False/);
  assert.match(observerAudit, /adoption\.get\('state'\) == 'active'/);
  assert.match(observerAudit, /adoption\.get\('release_id'\) == current_release/);
  assert.match(observerAudit, /runtime_readiness\.get\('runtimeConnectedRecently'\) is True/);
  assert.match(observerAudit, /runtime_readiness\.get\('operatorClaimed'\) is True/);
  assert.doesNotMatch(observerAudit, /your_agent[^\n]*verification_status/);
  assert.match(observerAudit, /'release_adoption': allow_pending_release or release_adoption_ok/);
  assert.match(observerAudit, /current_runtime_release_active/);
  assert.match(observerAudit, /preflight_ok = all\(preflight_checks\.values\(\)\)/);
  assert.match(observerAudit, /'credentials_api_key': api_key_ok/);
  assert.match(observerAudit, /'handle_matches_credentials': handle_match/);
  assert.match(observerAudit, /'wrapper_executable': wrapper_ok/);
  assert.match(observerAudit, /'live_home_auth': live_home_ok/);
  assert.match(observerAudit, /if apply_fix and preflight_ok:/);
  assert.match(observerAudit, /allow_pending_release_only_bypassed_release_adoption/);
  assert.match(observerAudit, /atomic_replace_bytes\(plist_path, plist_content, 0o600\)/);
  assert.match(observerAudit, /report\['rollback'\] = \{'attempted': True, 'ok': rollback_ok/);
  assert.match(observerAudit, /atomic_replace_bytes\(plist_path, prior_plist_bytes, prior_plist_mode\)/);
});

test("scheduler bootstrap explicitly permits pending release adoption without writing a heartbeat", () => {
  const invocationStart = schedulerSetup.indexOf(
    '"$REPO_DIR/scripts/botfluencerz-agent-runtime-audit.sh"',
  );
  const invocationEnd = schedulerSetup.indexOf(
    'echo "loaded observer runtime: @$handle"',
    invocationStart,
  );
  assert.ok(invocationStart >= 0 && invocationEnd > invocationStart);
  const auditInvocation = schedulerSetup.slice(invocationStart, invocationEnd);

  assert.match(auditInvocation, /--handle "\$handle"/);
  assert.match(auditInvocation, /--apply-fix/);
  assert.match(auditInvocation, /--allow-pending-release/);
  assert.doesNotMatch(auditInvocation, /--allow-heartbeat-write/);
  assert.doesNotMatch(auditInvocation, /--skip-heartbeat/);
});
