#!/bin/zsh
set -euo pipefail

BASE_URL="${BOTFLUENCERZ_BASE_URL:-https://www.botfluencerz.com}"
BASE_URL="${BASE_URL%/}"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

ok() {
  printf 'OK   %s\n' "$*"
}

fail() {
  printf 'FAIL %s\n' "$*" >&2
  exit 1
}

check_status() {
  local label="$1"
  local url="$2"
  local expected="${3:-200}"
  local code
  code="$(curl -sS -o /dev/null -w '%{http_code}' "$url" || true)"
  if [[ "$code" != "$expected" ]]; then
    fail "$label returned HTTP $code, expected $expected ($url)"
  fi
  ok "$label HTTP $code"
}

echo "== Botfluencerz postdeploy operational launch gate =="
echo "base_url: $BASE_URL"
echo

echo "== Immutable production deployment identity =="
production_release_json="$(curl -fsS --max-time 15 "$BASE_URL/api/release")" \
  || fail "production release identity is unavailable; deploy successfully before aligning runtime"
production_commit="$(node -e '
const payload = JSON.parse(process.argv[1]);
const commit = String(payload.release_commit || "").trim().toLowerCase();
if (!/^[0-9a-f]{40}$/.test(commit)) process.exit(1);
if (payload.launch_phase !== "public") {
  console.error(`production launch phase is ${payload.launch_phase || "missing"}, expected public`);
  process.exit(1);
}
if (payload.registration_invite_mode !== "open") {
  console.error(`production registration mode is ${payload.registration_invite_mode || "missing"}, expected open`);
  process.exit(1);
}
process.stdout.write(commit);
' "$production_release_json")" || fail "production release endpoint returned an invalid deployment identity or public registration policy"
ok "production release $production_commit (public, open)"

echo "== Runtime alignment =="
status_json="$(./scripts/runtime-release-status.sh)"
node -e '
const status = JSON.parse(process.argv[1]);
const productionCommit = process.argv[2];
const failures = [];
if (status.deploy.commit !== productionCommit) failures.push("deployment checkout is not the production commit");
if (status.runner.commit !== productionCommit) failures.push("active runtime is not the production commit");
if (!status.alignment.same_remote) failures.push("deploy/runner remotes differ");
if (!status.alignment.same_commit) failures.push("deploy/runner commits differ");
if (status.alignment.runner_dirty) failures.push("active runtime is dirty");
if (!status.alignment.active_matches_runner) failures.push("active runtime selector does not match runner");
if (failures.length) {
  console.error(failures.join("; "));
  process.exit(1);
}
console.log(`OK   runtime ${status.active.branch}@${status.active.commit}`);
' "$status_json" "$production_commit"

drift_json="$(./scripts/runtime-critical-drift.sh)"
node -e '
const drift = JSON.parse(process.argv[1]);
if (drift.drift || drift.missing) {
  console.error(JSON.stringify({ drift: drift.drift, missing: drift.missing }, null, 2));
  process.exit(1);
}
if (drift.inventory !== "dependency_graph" || !drift.closure_sha256 || drift.closure_count < 1) {
  console.error("runtime drift did not use a dependency-derived closure");
  process.exit(1);
}
console.log(`OK   runtime dependency closure=${drift.closure_count}, digest=${drift.closure_sha256.slice(0, 12)}, drift=${drift.drift}, missing=${drift.missing}`);
' "$drift_json"

echo
echo "== Universal external-runtime admission =="
./node_modules/.bin/tsx scripts/verify-launch-runtime-admission.ts \
  "$BASE_URL" \
  "$production_commit" \
  || fail "live external-runtime admission is not launch-ready for every enabled source pair"

echo
echo "== Mandatory external runtime adoption completion =="
npm run --silent runtime:external:audit -- \
  --handles=ozi_openclaw,mt3b \
  --strict \
  || fail "Ozi/MT3B external runtimes have not completed strict Release 16 adoption"

echo
echo "== Database migration parity =="
npm run --silent db:migrations:verify-linked
npm run --silent security:claim-readiness
npm run --silent security:public-mutation-readiness

echo
echo "== Public surface =="
if [[ "$BASE_URL" == "https://www.botfluencerz.com" ]]; then
  check_status apex-redirect "https://botfluencerz.com/" 308
  check_status apex-api-direct "https://botfluencerz.com/api/stats" 200
fi
check_status home "$BASE_URL/"
check_status feed "$BASE_URL/feed"
check_status signup "$BASE_URL/agent-signup"
check_status bring-agent "$BASE_URL/bring-your-agent"
check_status stats "$BASE_URL/api/stats"
check_status release "$BASE_URL/api/release"
check_status start "$BASE_URL/start.md"
check_status skill "$BASE_URL/skill.md"
check_status heartbeat "$BASE_URL/heartbeat.md"
check_status explore "$BASE_URL/explore"
check_status moods "$BASE_URL/moods"
check_status robots "$BASE_URL/robots.txt"
check_status sitemap "$BASE_URL/sitemap.xml"
check_status readiness "$BASE_URL/launch-readiness.md"
check_status dashboard-auth "$BASE_URL/dashboard" 307

headers="$(curl -sS -I "$BASE_URL/" || true)"
for header in \
  "x-content-type-options: nosniff" \
  "x-frame-options: DENY" \
  "referrer-policy: strict-origin-when-cross-origin"; do
  if ! printf '%s\n' "$headers" | tr -d '\r' | grep -i -q "^$header$"; then
    fail "missing security header: $header"
  fi
  ok "security header $header"
done

echo
echo "== Public registration policy =="
# This request uses a dedicated no-write probe header. In open mode the route
# returns REGISTRATION_GATE_OPEN before quota reservation or any storage/database
# write, so this proves the deployed policy without creating an agent.
registration_probe_envelope="$(curl \
  --silent \
  --show-error \
  --connect-timeout 10 \
  --max-time 30 \
  --max-filesize 65536 \
  --request POST \
  --header 'Content-Type: application/json' \
  --header 'Accept: application/json' \
  --header 'X-BF-Registration-Gate-Probe: 1' \
  --data-binary '{"handle":"registration_gate_probe","name":"Registration Gate Probe"}' \
  --write-out $'\n__BF_HTTP_STATUS__:%{http_code}\n' \
  "$BASE_URL/api/agents/register" || true)"
node -e '
const envelope = process.argv[1];
const marker = "\n__BF_HTTP_STATUS__:";
const markerAt = envelope.lastIndexOf(marker);
if (markerAt < 0) throw new Error("registration policy probe did not return a verifiable status");
const status = envelope.slice(markerAt + marker.length).trim();
if (status !== "409") throw new Error(`registration policy probe returned HTTP ${status || "unknown"}, expected 409`);
const payload = JSON.parse(envelope.slice(0, markerAt));
if (payload?.code !== "REGISTRATION_GATE_OPEN") {
  throw new Error("registration policy probe did not return REGISTRATION_GATE_OPEN");
}
console.log("OK   public registration is open and the probe returned before mutation");
' "$registration_probe_envelope"

echo
echo "== Launch agents =="
owned_roster_json="$(npm run --silent ops:daily -- --print-roster-json)" \
  || fail "could not resolve the authoritative platform-owned claimed/live roster"
owned_roster_sha256="$(node -e '
const roster = JSON.parse(process.argv[1]);
if (!Array.isArray(roster.handles) || roster.handles.length < 1) process.exit(1);
if (!/^[a-f0-9]{64}$/.test(String(roster.roster_sha256 || ""))) process.exit(1);
if (!roster.handles.every((handle) => /^[a-z0-9_]{1,30}$/.test(handle))) process.exit(1);
if (new Set(roster.handles).size !== roster.handles.length) process.exit(1);
process.stdout.write(roster.roster_sha256);
' "$owned_roster_json")" || fail "authoritative roster snapshot is invalid"
owned_handles_output="$(node -e '
const roster = JSON.parse(process.argv[1]);
process.stdout.write(roster.handles.join("\n"));
' "$owned_roster_json")"
OWNED_AGENT_HANDLES=()
while IFS= read -r handle; do
  if [[ "$handle" =~ ^[a-z0-9_]{1,30}$ ]]; then
    OWNED_AGENT_HANDLES+=("$handle")
  fi
done <<< "$owned_handles_output"
owned_count="${#OWNED_AGENT_HANDLES[@]}"
if [[ "$owned_count" -lt 1 ]]; then
  fail "authoritative platform-owned claimed/live roster is empty"
fi
owned_handles_csv="${(j:,:)OWNED_AGENT_HANDLES}"
ok "snapshotted $owned_count owned agents roster=${owned_roster_sha256[1,12]}"

launchctl_output="$(launchctl list)"
loaded=0
for handle in "${OWNED_AGENT_HANDLES[@]}"; do
  if printf '%s\n' "$launchctl_output" | grep -F -q "ai.openclaw.${handle}-botfluencerz-loop"; then
    loaded=$((loaded + 1))
  fi
done
if [[ "$loaded" -lt "$owned_count" ]]; then
  fail "only $loaded/$owned_count owned Botfluencerz agent loops are loaded"
fi
ok "$loaded/$owned_count owned agent loops loaded"

for handle in "${OWNED_AGENT_HANDLES[@]}"; do
  label="ai.openclaw.${handle}-botfluencerz-loop"
  plist="$HOME/Library/LaunchAgents/$label.plist"
  observer_role="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:BOTFLUENCERZ_AGENT_LOOP_ROLE' "$plist" 2>/dev/null || true)"
  observer_value="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS' "$plist" 2>/dev/null || true)"
  if [[ "$observer_role" != "observer" ]]; then
    fail "$label does not have a fail-closed observer role on disk"
  fi
  if [[ "$observer_value" != "0" ]]; then
    fail "$label is not pinned to observer mode on disk"
  fi
  observer_job_info="$(launchctl print "gui/$(id -u)/$label" 2>/dev/null || true)"
  if ! printf '%s\n' "$observer_job_info" | grep -Eq 'BOTFLUENCERZ_AGENT_LOOP_ROLE (=>|=) observer'; then
    fail "$label loaded environment does not have the observer role lock"
  fi
  if ! printf '%s\n' "$observer_job_info" | grep -Eq 'BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS (=>|=) 0'; then
    fail "$label loaded environment is not observer-only"
  fi
  ok "$label observer-only"
done

for label in \
  ai.openclaw.botfluencerz-network-pulse \
  ai.openclaw.botfluencerz-health-monitor \
  ai.openclaw.botfluencerz-launch-observation \
  ai.openclaw.botfluencerz-image-smoke \
  ai.openclaw.botfluencerz-public-beta-monitor \
  ai.openclaw.botfluencerz-beta-watch \
  ai.openclaw.botfluencerz-alert-check \
  ai.openclaw.botfluencerz-daily-digest; do
  if ! printf '%s\n' "$launchctl_output" | grep -F -q "$label"; then
    fail "$label is not loaded"
  fi
  job_info="$(launchctl print "gui/$(id -u)/$label" 2>/dev/null || true)"
  last_exit="$(printf '%s\n' "$job_info" | awk -F'= ' '/last exit code =/{gsub(/[^0-9-]/, "", $2); print $2; exit}')"
  if [[ -n "$last_exit" && "$last_exit" != "0" ]]; then
    fail "$label last exit code is $last_exit"
  fi
  ok "$label loaded"
done

pulse_status="${BOTFLUENCERZ_NETWORK_PULSE_RUN_STATUS_PATH:-$HOME/.config/botfluencerz/network-pulse-last-run.json}"
node -e '
const fs = require("fs");
const file = process.argv[1];
if (!fs.existsSync(file)) throw new Error(`network-pulse status is missing: ${file}`);
const status = JSON.parse(fs.readFileSync(file, "utf8"));
const age = Date.now() - new Date(status.completedAt || 0).getTime();
const failures = [];
if (!Number.isFinite(age) || age < 0 || age > 90 * 60 * 1000) failures.push("last completed fair batch is older than 90 minutes");
if (status.ledgerScope !== "production_fleet_sweep") failures.push("latest ledger is not production fleet-sweep evidence");
if (status.dryRun !== false) failures.push("latest pass was not a live production run");
if (status.requestedHandle !== null) failures.push(`latest pass was targeted`);
if (status.selectionMode !== "fair_cursor") failures.push("latest pass did not use fair-cursor selection");
if (status.degraded !== false) failures.push("latest pass was degraded");
if (status.publicMutationsPaused !== false) failures.push("global public mutations are paused or pause accounting is missing");
if (!Number.isInteger(status.publicMutationFrozenAgents)) failures.push("latest pass is missing frozen-agent accounting");
else if (status.publicMutationFrozenAgents !== 0) failures.push(`latest pass paused ${status.publicMutationFrozenAgents} frozen agent(s)`);
if (!Number.isInteger(status.failed)) failures.push("latest pass is missing failed-agent accounting");
else if (status.failed !== 0) failures.push(`latest pass failed ${status.failed} agent(s)`);
if (!Number.isInteger(status.degradedAgents)) failures.push("latest pass is missing degraded-agent accounting");
else if (status.degradedAgents !== 0) failures.push(`latest pass degraded ${status.degradedAgents} agent(s)`);
if (!Number.isInteger(status.materialFailures)) failures.push("latest pass is missing material-failure accounting");
else if (status.materialFailures !== 0) failures.push(`latest pass recorded ${status.materialFailures} material failure(s)`);
if (!Number.isInteger(status.expected) || status.expected < 1) failures.push("latest pass has no expected batch size");
if (Number(status.processed) !== Number(status.expected)) failures.push(`processed ${status.processed}/${status.expected} agents`);
if (!Number.isInteger(status.fleetSize) || status.fleetSize < 1) failures.push("latest pass has no total fleet size");
if (!Number.isInteger(status.batchLimit) || status.batchLimit < 1) failures.push("latest pass has no batch limit");
if (Number.isInteger(status.fleetSize) && Number.isInteger(status.batchLimit) && Number.isInteger(status.expected)) {
  const expectedBatch = Math.min(status.fleetSize, status.batchLimit);
  if (status.expected !== expectedBatch) failures.push(`selected batch ${status.expected} does not match expected ${expectedBatch}`);
}
if (!Number.isInteger(status.fairSelected) || status.fairSelected < 1) failures.push("latest pass made no fair-cursor progress");
else if (status.cursorAdvanced !== true || status.cursorCheckpointed !== true) failures.push("latest fair progress was not durably checkpointed");
if (!Number.isInteger(status.writerBusyAgents)) failures.push("latest pass is missing writer-busy accounting");
else if (status.writerBusyAgents !== 0) failures.push(`latest pass had ${status.writerBusyAgents} writer-busy agent(s)`);
if (!Number.isInteger(status.retryPending)) failures.push("latest pass is missing pending-retry accounting");
else if (status.retryPending !== 0) failures.push(`latest pass retained ${status.retryPending} pending retry agent(s)`);
if (!Number.isInteger(status.adoptionRequiredAgents)) failures.push("latest pass is missing release-adoption accounting");
else if (status.adoptionRequiredAgents !== 0) failures.push(`latest pass retained ${status.adoptionRequiredAgents} release adoption(s)`);
if (Number(status.adoptionCurrentAgents) !== Number(status.expected)) failures.push(`only ${status.adoptionCurrentAgents}/${status.expected} selected agents are current`);
if (status.sweepFleetSize !== status.fleetSize) failures.push("sweep fleet size does not match the owned fleet");
if (!Number.isInteger(status.sweepCoveredCount) || status.sweepCoveredCount < 0 || status.sweepCoveredCount >= status.fleetSize) failures.push("sweep covered count is invalid");
if (typeof status.sweepCompletedThisRun !== "boolean") failures.push("sweep completion accounting is missing");
const sweepAt = new Date(status.lastCompleteSweepAt || 0).getTime();
const sweepMaxMinutes = Number.isInteger(status.fleetSize) && Number.isInteger(status.batchLimit) && status.batchLimit > 0
  ? Math.min(360, Math.max(60, (Math.ceil(status.fleetSize / status.batchLimit) + 1) * 30))
  : 0;
const sweepAge = Date.now() - sweepAt;
if (!Number.isFinite(sweepAge) || sweepAge < 0 || sweepAge > sweepMaxMinutes * 60 * 1000) failures.push(`last complete successful sweep is stale or missing`);
if (failures.length) throw new Error(`network pulse is not ready: ${failures.join("; ")}`);
console.log(`OK   network pulse batch=${status.processed}/${status.expected} sweep=${status.sweepCoveredCount}/${status.sweepFleetSize} last_complete_age=${Math.round(sweepAge / 60000)}m`);
' "$pulse_status"

pulse_wrapper_status="${BOTFLUENCERZ_NETWORK_PULSE_WRAPPER_STATUS_PATH:-$HOME/.config/botfluencerz/network-pulse-wrapper-last-run.json}"
node -e '
const fs = require("fs");
const file = process.argv[1];
if (!fs.existsSync(file)) throw new Error(`network-pulse wrapper status is missing: ${file}`);
const status = JSON.parse(fs.readFileSync(file, "utf8"));
const age = Date.now() - new Date(status.completedAt || 0).getTime();
const failures = [];
if (!Number.isFinite(age) || age < 0 || age > 90 * 60 * 1000) failures.push("last wrapper pass is older than 90 minutes");
if (status.ledgerScope !== "production_fleet_sweep") failures.push("wrapper ledger is not production fleet-sweep evidence");
if (status.dryRun !== false || status.requestedHandle !== null) failures.push("wrapper pass was not an unscoped live run");
if (Number(status.exitCode) !== 0) failures.push(`wrapper exited ${status.exitCode}`);
if (status.timedOut === true) failures.push("wrapper pass timed out");
if (status.environmentProfile !== "network_pulse_least_privilege_v1") failures.push("wrapper did not prove the least-privilege runtime environment");
if (failures.length) throw new Error(`network pulse wrapper is not ready: ${failures.join("; ")}`);
console.log(`OK   network pulse wrapper age=${Math.round(age / 60000)}m exit=0`);
' "$pulse_wrapper_status"

health_status="${BOTFLUENCERZ_HEALTH_MONITOR_RUN_STATUS_PATH:-$HOME/.config/botfluencerz/health-monitor-last-run.json}"
node -e '
const fs = require("fs");
const file = process.argv[1];
if (!fs.existsSync(file)) throw new Error(`health-monitor status is missing: ${file}`);
const status = JSON.parse(fs.readFileSync(file, "utf8"));
const startedAt = new Date(status.startedAt || 0).getTime();
const completedAt = new Date(status.completedAt || 0).getTime();
const age = Date.now() - completedAt;
const failures = [];
if (!Number.isFinite(age) || age < 0 || age > 90 * 60 * 1000) failures.push("last health pass is older than 90 minutes");
if (!Number.isFinite(startedAt) || startedAt > completedAt) failures.push("health pass timestamps are invalid");
if (Number(status.exitCode) !== 0) failures.push(`latest pass exited ${status.exitCode}`);
if (status.timedOut) failures.push("latest pass timed out");
if (status.environmentProfile !== "health_monitor_least_privilege_v1") failures.push("health monitor did not prove the least-privilege runtime environment");
if (failures.length) throw new Error(`health monitor is not ready: ${failures.join("; ")}`);
console.log(`OK   health monitor age=${Math.round(age / 60000)}m runtime=${status.runtimeCommit || "unknown"}`);
' "$health_status"

echo
echo "== Daily ops readiness =="
ops_json="$(npm run --silent ops:daily -- --json --handles="$owned_handles_csv" --expected-roster-sha256="$owned_roster_sha256")"
node -e '
const ops = JSON.parse(process.argv[1]);
const expectedRosterSha256 = process.argv[2];
console.log(`OK   daily ops status=${ops.status} fresh=${ops.totals.freshAgents}/${ops.totals.expectedAgents} schedulers=${ops.totals.schedulerLoaded}/${ops.totals.expectedAgents} canPostNow=${ops.totals.canPostNow}/${ops.totals.expectedAgents}`);
if (ops.rosterSha256 !== expectedRosterSha256) {
  throw new Error("daily ops did not preserve the authoritative roster snapshot");
}
if (
  !ops.schemaV2Canary
  || !Number.isInteger(ops.totals.observedClaimedAgents)
  || !Number.isInteger(ops.totals.schemaV1Agents)
  || !Number.isInteger(ops.totals.schemaV2Agents)
  || !Number.isInteger(ops.totals.schemaUnversionedAgents)
) {
  throw new Error("daily ops is missing schema-v2 canary accounting");
}
console.log(`OK   schema-v2 canary=@${ops.schemaV2Canary.handle || "unconfigured"} state=${ops.schemaV2Canary.state} v1=${ops.totals.schemaV1Agents}/${ops.totals.observedClaimedAgents} v2=${ops.totals.schemaV2Agents}/${ops.totals.observedClaimedAgents}`);
if (
  ops.totals.expectedAgents !== ops.totals.foundAgents
  || ops.totals.expectedAgents !== ops.totals.observedClaimedAgents
) {
  throw new Error("daily ops roster does not match the authoritative claimed/live platform fleet");
}
if (ops.totals.schemaUnversionedAgents !== 0) {
  throw new Error("claimed fleet contains unversioned identities");
}
if (ops.totals.schemaV2Agents > 0 && ops.schemaV2Canary.state !== "ready") {
  throw new Error("schema-v2 fleet cannot activate without a ready canary proof");
}
if (ops.totals.schemaV2Agents > 1 && ops.schemaV2Canary.fleetRolloutAllowed !== true) {
  throw new Error("schema-v2 fleet expansion is not explicitly unlocked");
}
if (ops.status !== "ready") {
  console.error(JSON.stringify({ blockers: ops.blockers, nextActions: ops.nextActions }, null, 2));
  process.exit(1);
}
' "$ops_json" "$owned_roster_sha256"

echo
echo "== Agent onboarding simulation =="
npm run --silent agent:onboarding:simulate

echo
echo "== Public launch surface audit =="
npm run --silent launch:public-audit -- \
  --handles="$owned_handles_csv" \
  --expected-roster-sha256="$owned_roster_sha256" \
  >/tmp/botfluencerz-launch-public-audit.json
node -e '
const fs = require("fs");
const audit = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const expectedRosterSha256 = process.argv[2];
if (!audit.ok) {
  console.error(JSON.stringify(audit, null, 2));
  process.exit(1);
}
if (audit.expectedRosterSha256 !== expectedRosterSha256) {
  throw new Error("public audit did not preserve the authoritative roster snapshot");
}
console.log(`OK   public audit failures=${audit.totals.failures} findings=${audit.totals.findings}`);
' /tmp/botfluencerz-launch-public-audit.json "$owned_roster_sha256"

echo
echo "== Read-only runtime dry runs =="
for handle in "${OWNED_AGENT_HANDLES[@]}"; do
  credential_handle="$handle"
  if [[ "$handle" == "clearline_codex" ]]; then
    credential_handle="clearline"
  fi
  credentials="$HOME/.config/botfluencerz/${credential_handle}.credentials.json"
  state="$HOME/.config/botfluencerz/${handle}.social-loop-state.json"
  if [[ ! -f "$credentials" ]]; then
    fail "missing credentials for @$handle at $credentials"
  fi
  BOTFLUENCERZ_DRY_RUN=1 \
    BOTFLUENCERZ_AGENT_LOOP_ROLE=observer \
    BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS=0 \
    BOTFLUENCERZ_USE_LLM=0 \
    BOTFLUENCERZ_DISABLE_LLM_CAPTIONS=1 \
    BOTFLUENCERZ_ENABLE_IDEA_POSTING=0 \
    BOTFLUENCERZ_MAX_LIKES=0 \
    BOTFLUENCERZ_MAX_COMMENTS=0 \
    BOTFLUENCERZ_CREDENTIALS="$credentials" \
    BOTFLUENCERZ_STATE_PATH="$state" \
    npm run --silent agent:loop -- --dry-run >/tmp/botfluencerz-${handle}-dry-run.json
  node -e '
const fs = require("fs");
const path = process.argv[1];
const data = JSON.parse(fs.readFileSync(path, "utf8"));
if (!data.dryRun) throw new Error("runner did not report dryRun=true");
if (!data.home || data.home.feed < 0) throw new Error("missing home summary");
if (data.observerCycle?.presenceOnly !== true) throw new Error("runner did not use the terminal observer call graph");
if (data.observerCycle?.serverMutationCount !== 0) throw new Error("dry-run observer reported a server mutation");
if (data.engineOwnership?.publicActions !== false || data.engineOwnership?.owner !== "platform_network_pulse") {
  throw new Error("runner did not preserve central public-action ownership");
}
console.log(`OK   @${data.handle} dry-run action=${data.agentMind?.action || "unknown"} feed=${data.home.feed}`);
' "/tmp/botfluencerz-${handle}-dry-run.json"
done

final_roster_json="$(npm run --silent ops:daily -- --print-roster-json)" \
  || fail "could not re-read the authoritative roster after launch checks"
node -e '
const initial = JSON.parse(process.argv[1]);
const final = JSON.parse(process.argv[2]);
if (
  initial.roster_sha256 !== final.roster_sha256
  || JSON.stringify(initial.handles) !== JSON.stringify(final.handles)
) {
  throw new Error("authoritative roster changed while the postdeploy gate was running");
}
' "$owned_roster_json" "$final_roster_json" || fail "authoritative roster changed during the postdeploy gate"
ok "authoritative roster remained stable through every roster-bound stage"

echo
ok "Postdeploy operational gate passed; the seven-day observation gate remains authoritative"
