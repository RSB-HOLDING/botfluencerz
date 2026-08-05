#!/bin/bash
# Installs launchd schedulers for the Botfluencerz owned-agent runtime:
#   1. network-pulse  — every 30 min (posts, comments, replies, likes, queue drain)
#   2. health-monitor — every 30 min (feed, quality, config, and public surface)
#   3. launch-observation — every 30 min (append-only seven-day go/no-go proof)
#
# Usage:  bash scripts/setup-botfluencerz-schedulers.sh
# Logs:   ~/.openclaw/logs/botfluencerz-{network-pulse,health-monitor}.log
# Remove: launchctl unload ~/Library/LaunchAgents/ai.openclaw.botfluencerz.*.plist

set -euo pipefail
umask 077

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS_DIR="$HOME/Library/LaunchAgents"
LOG_DIR="${BOTFLUENCERZ_LOG_DIR:-$HOME/.openclaw/logs}"
mkdir -p "$AGENTS_DIR" "$LOG_DIR"
PULSE_WRAPPER="$REPO_DIR/scripts/run-botfluencerz-network-pulse.sh"
HEALTH_WRAPPER="$REPO_DIR/scripts/run-botfluencerz-health-monitor.sh"
OBSERVATION_WRAPPER="$REPO_DIR/scripts/run-launch-observation.sh"
MANAGED_OBSERVER_ROSTER_MANIFEST="${BOTFLUENCERZ_MANAGED_OBSERVER_ROSTER_MANIFEST:-$HOME/.config/botfluencerz/platform-owned-observer-roster.json}"
SCHEDULER_RECONCILE_LOCK_PATH="${BOTFLUENCERZ_SCHEDULER_RECONCILE_LOCK_PATH:-$HOME/.config/botfluencerz/scheduler-reconcile.lock}"

assert_secure_launch_agents_directory() {
  python3 -c '
import os, stat, sys
path = sys.argv[1]
info = os.lstat(path)
if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode):
    raise SystemExit(f"LaunchAgents path is not a real directory: {path}")
if info.st_uid != os.getuid():
    raise SystemExit(f"LaunchAgents directory is not owned by the current user: {path}")
if stat.S_IMODE(info.st_mode) & 0o022:
    raise SystemExit(f"LaunchAgents directory is group/world writable: {path}")
' "$1"
}

secure_plist_identity() {
  python3 -c '
import os, plistlib, stat, sys
path = sys.argv[1]
expected_label = sys.argv[2] if len(sys.argv) > 2 else None
parent = os.path.dirname(path)
directory = os.lstat(parent)
if not stat.S_ISDIR(directory.st_mode) or stat.S_ISLNK(directory.st_mode):
    raise SystemExit(f"LaunchAgent parent is not a real directory: {parent}")
if directory.st_uid != os.getuid() or stat.S_IMODE(directory.st_mode) & 0o022:
    raise SystemExit(f"LaunchAgent parent is not securely owned: {parent}")
before = os.lstat(path)
if not stat.S_ISREG(before.st_mode) or stat.S_ISLNK(before.st_mode):
    raise SystemExit(f"LaunchAgent plist is not a regular non-symlink file: {path}")
if before.st_uid != os.getuid() or stat.S_IMODE(before.st_mode) & 0o022:
    raise SystemExit(f"LaunchAgent plist is not securely owned: {path}")
flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
fd = os.open(path, flags)
try:
    opened = os.fstat(fd)
    if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
        raise SystemExit(f"LaunchAgent plist changed while opening: {path}")
    with os.fdopen(fd, "rb", closefd=False) as stream:
        payload = plistlib.load(stream)
    if not isinstance(payload, dict):
        raise SystemExit(f"LaunchAgent plist is not a dictionary: {path}")
    if expected_label is not None and payload.get("Label") != expected_label:
        raise SystemExit(f"LaunchAgent plist label mismatch: expected {expected_label}")
finally:
    os.close(fd)
print(f"{before.st_dev}:{before.st_ino}")
' "$@"
}

atomic_write_owner_plist() {
  local path="$1"
  python3 -c '
import os, plistlib, secrets, stat, sys
path = sys.argv[1]
content = sys.stdin.buffer.read()
payload = plistlib.loads(content)
if not isinstance(payload, dict):
    raise SystemExit("LaunchAgent plist payload must be a dictionary")
parent = os.path.dirname(path)
directory = os.lstat(parent)
if not stat.S_ISDIR(directory.st_mode) or stat.S_ISLNK(directory.st_mode):
    raise SystemExit(f"LaunchAgent parent is not a real directory: {parent}")
if directory.st_uid != os.getuid() or stat.S_IMODE(directory.st_mode) & 0o022:
    raise SystemExit(f"LaunchAgent parent is not securely owned: {parent}")
prior = None
try:
    prior = os.lstat(path)
except FileNotFoundError:
    pass
if prior is not None:
    if not stat.S_ISREG(prior.st_mode) or stat.S_ISLNK(prior.st_mode):
        raise SystemExit(f"Refusing to replace non-regular LaunchAgent path: {path}")
    if prior.st_uid != os.getuid() or stat.S_IMODE(prior.st_mode) & 0o022:
        raise SystemExit(f"Refusing to replace insecurely owned LaunchAgent path: {path}")
temporary = os.path.join(parent, f".{os.path.basename(path)}.{os.getpid()}.{secrets.token_hex(8)}.tmp")
flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
fd = None
try:
    fd = os.open(temporary, flags, 0o600)
    with os.fdopen(fd, "wb", closefd=False) as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())
    os.close(fd)
    fd = None
    os.chmod(temporary, 0o600)
    try:
        current = os.lstat(path)
    except FileNotFoundError:
        current = None
    if prior is None:
        if current is not None:
            raise SystemExit(f"LaunchAgent path appeared during atomic write: {path}")
    elif current is None or (current.st_dev, current.st_ino) != (prior.st_dev, prior.st_ino):
        raise SystemExit(f"LaunchAgent path changed during atomic write: {path}")
    os.replace(temporary, path)
    directory_fd = os.open(parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)
finally:
    if fd is not None:
        os.close(fd)
    try:
        os.unlink(temporary)
    except FileNotFoundError:
        pass
' "$path"
}

remove_plist_if_identity_matches() {
  python3 -c '
import os, secrets, stat, sys
path, expected = sys.argv[1:3]
expected_dev, expected_ino = (int(part) for part in expected.split(":", 1))
parent = os.path.dirname(path)
name = os.path.basename(path)
parent_before = os.lstat(parent)
if not stat.S_ISDIR(parent_before.st_mode) or stat.S_ISLNK(parent_before.st_mode):
    raise SystemExit(f"LaunchAgent parent is not a real directory: {parent}")
if parent_before.st_uid != os.getuid() or stat.S_IMODE(parent_before.st_mode) & 0o022:
    raise SystemExit(f"LaunchAgent parent is not securely owned: {parent}")
parent_fd = os.open(
    parent,
    os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0),
)
try:
    opened_parent = os.fstat(parent_fd)
    if (opened_parent.st_dev, opened_parent.st_ino) != (parent_before.st_dev, parent_before.st_ino):
        raise SystemExit(f"LaunchAgent parent changed while opening: {parent}")
    current = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
    if not stat.S_ISREG(current.st_mode) or stat.S_ISLNK(current.st_mode):
        raise SystemExit(f"Refusing to retire non-regular LaunchAgent path: {path}")
    if current.st_uid != os.getuid() or stat.S_IMODE(current.st_mode) & 0o022:
        raise SystemExit(f"Refusing to retire insecurely owned LaunchAgent path: {path}")
    if (current.st_dev, current.st_ino) != (expected_dev, expected_ino):
        raise SystemExit(f"LaunchAgent plist changed before retirement: {path}")

    quarantine = f".{name}.quarantine.{os.getpid()}.{secrets.token_hex(16)}"
    placeholder = os.open(
        quarantine,
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0),
        0o600,
        dir_fd=parent_fd,
    )
    os.close(placeholder)
    try:
        os.rename(name, quarantine, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
    except BaseException:
        try:
            os.unlink(quarantine, dir_fd=parent_fd)
        except FileNotFoundError:
            pass
        raise

    retired = os.stat(quarantine, dir_fd=parent_fd, follow_symlinks=False)
    if (retired.st_dev, retired.st_ino) != (expected_dev, expected_ino):
        restored = False
        try:
            os.link(
                quarantine,
                name,
                src_dir_fd=parent_fd,
                dst_dir_fd=parent_fd,
                follow_symlinks=False,
            )
            restored = True
        except FileExistsError:
            pass
        if restored:
            os.unlink(quarantine, dir_fd=parent_fd)
        raise SystemExit(
            f"LaunchAgent path changed during atomic retirement; "
            f"mismatched file was {'restored' if restored else 'preserved in quarantine'}: {path}"
        )
    if not stat.S_ISREG(retired.st_mode) or stat.S_ISLNK(retired.st_mode):
        raise SystemExit(f"Retired LaunchAgent is not a regular file: {path}")
    os.unlink(quarantine, dir_fd=parent_fd)
    os.fsync(parent_fd)
finally:
    os.close(parent_fd)
' "$1" "$2"
}

assert_secure_launch_agents_directory "$AGENTS_DIR"

for wrapper in "$PULSE_WRAPPER" "$HEALTH_WRAPPER" "$OBSERVATION_WRAPPER"; do
  if [[ ! -x "$wrapper" ]]; then
    echo "Missing executable scheduler wrapper: $wrapper" >&2
    exit 1
  fi
done

# Resolve the operational fleet from the authoritative owner boundary. The
# static flagship cast is intentionally not a scheduler roster: newly claimed
# platform agents must be included, while unverified identities and tenants
# must never receive an owned observer loop.
owned_roster_json="$(cd "$REPO_DIR" && npm run --silent ops:daily -- --print-roster-json)"
owned_roster_sha256="$(node -e '
const roster = JSON.parse(process.argv[1]);
if (!Array.isArray(roster.handles)) process.exit(1);
if (!/^[a-f0-9]{64}$/.test(String(roster.roster_sha256 || ""))) process.exit(1);
if (!/^[a-f0-9]{64}$/.test(String(roster.roster_snapshot_sha256 || ""))) process.exit(1);
if (!roster.handles.every((handle) => /^[a-z0-9_]{1,30}$/.test(handle))) process.exit(1);
if (new Set(roster.handles).size !== roster.handles.length) process.exit(1);
process.stdout.write(roster.roster_sha256);
' "$owned_roster_json")"
owned_roster_snapshot_sha256="$(node -e '
const roster = JSON.parse(process.argv[1]);
if (!/^[a-f0-9]{64}$/.test(String(roster.roster_snapshot_sha256 || ""))) process.exit(1);
process.stdout.write(roster.roster_snapshot_sha256);
' "$owned_roster_json")"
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
owned_handles_csv="$(IFS=,; echo "${OWNED_AGENT_HANDLES[*]}")"

# A single keyset traversal can be internally consistent while a same-count
# replacement occurs entirely behind its cursor. Require a second complete,
# owner-bound identity snapshot before any scheduler or manifest mutation.
confirmed_roster_json="$(cd "$REPO_DIR" && npm run --silent ops:daily -- --print-roster-json)"
node -e '
const initial = JSON.parse(process.argv[1]);
const confirmed = JSON.parse(process.argv[2]);
if (
  initial.roster_sha256 !== confirmed.roster_sha256
  || initial.roster_snapshot_sha256 !== confirmed.roster_snapshot_sha256
  || JSON.stringify(initial.handles) !== JSON.stringify(confirmed.handles)
) process.exit(1);
' "$owned_roster_json" "$confirmed_roster_json" || {
  echo "Authoritative roster changed between complete pre-mutation snapshots; refusing scheduler reconciliation" >&2
  exit 1
}
schema_guard_json="$(cd "$REPO_DIR" && npm run --silent ops:daily -- \
  --json \
  --handles="$owned_handles_csv" \
  --expected-roster-sha256="$owned_roster_sha256")"
node -e '
const ops = JSON.parse(process.argv[1]);
const rosterSha256 = process.argv[2];
const rosterSnapshotSha256 = process.argv[3];
if (ops.rosterSha256 !== rosterSha256) {
  throw new Error("scheduler schema guard did not preserve the authoritative roster snapshot");
}
if (ops.rosterSnapshotSha256 !== rosterSnapshotSha256) {
  throw new Error("scheduler schema guard did not preserve the authoritative stable-id roster snapshot");
}
if (!ops.schemaV2Canary || !Number.isInteger(ops.totals?.schemaV2Agents)) {
  throw new Error("scheduler schema guard is missing canary accounting");
}
if (ops.totals.schemaV2Agents > 0 && ops.schemaV2Canary.state !== "ready") {
  throw new Error("schema-v2 observer provisioning requires a ready canary proof");
}
if (ops.totals.schemaV2Agents > 1 && ops.schemaV2Canary.fleetRolloutAllowed !== true) {
  throw new Error("schema-v2 observer fleet expansion is not explicitly unlocked");
}
 ' "$schema_guard_json" "$owned_roster_sha256" "$owned_roster_snapshot_sha256"
setup_owner_pid="$$"
roster_lock_json="$(cd "$REPO_DIR" && npm run --silent ops:observer-roster -- \
  --mode=lock-acquire \
  --manifest="$MANAGED_OBSERVER_ROSTER_MANIFEST" \
  --lock-path="$SCHEDULER_RECONCILE_LOCK_PATH" \
  --owner-pid="$setup_owner_pid")"
roster_lock_token="$(node -e '
const lock = JSON.parse(process.argv[1]);
if (!/^[a-f0-9]{64}$/.test(String(lock.lockToken || ""))) process.exit(1);
process.stdout.write(lock.lockToken);
' "$roster_lock_json")"

release_managed_roster_lock() {
  if [[ -z "${roster_lock_token:-}" ]]; then
    return 0
  fi
  if ! (cd "$REPO_DIR" && BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN="$roster_lock_token" \
    npm run --silent ops:observer-roster -- \
    --mode=lock-release \
    --manifest="$MANAGED_OBSERVER_ROSTER_MANIFEST" \
    --lock-path="$SCHEDULER_RECONCILE_LOCK_PATH" \
    --owner-pid="$setup_owner_pid" >/dev/null); then
    echo "Warning: managed observer roster lock release failed; stale-lock recovery will inspect PID and age" >&2
  fi
  roster_lock_token=""
}
trap release_managed_roster_lock EXIT
trap 'exit 130' HUP INT TERM

roster_plan_json="$(cd "$REPO_DIR" && BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN="$roster_lock_token" \
  npm run --silent ops:observer-roster -- \
  --mode=plan \
  --manifest="$MANAGED_OBSERVER_ROSTER_MANIFEST" \
  --lock-path="$SCHEDULER_RECONCILE_LOCK_PATH" \
  --owner-pid="$setup_owner_pid" \
  --handles="$owned_handles_csv")"
prior_manifest_sha256="$(node -e '
const plan = JSON.parse(process.argv[1]);
if (!/^(?:missing|[a-f0-9]{64})$/.test(String(plan.priorFileSha256 || ""))) process.exit(1);
process.stdout.write(plan.priorFileSha256);
' "$roster_plan_json")"
stale_handles_output="$(node -e '
const plan = JSON.parse(process.argv[1]);
if (!Array.isArray(plan.staleHandles)) process.exit(1);
if (!plan.staleHandles.every((handle) => /^[a-z0-9_]{1,30}$/.test(handle))) process.exit(1);
process.stdout.write(plan.staleHandles.join("\n"));
' "$roster_plan_json")"
STALE_MANAGED_OBSERVER_HANDLES=()
while IFS= read -r handle; do
  if [[ -n "$handle" ]]; then
    STALE_MANAGED_OBSERVER_HANDLES+=("$handle")
  fi
done <<< "$stale_handles_output"

# Establish cleanup ownership before the first observer job can be created or
# changed. The prepared manifest is the union of the prior and target rosters:
# after a crash or roster change, the next run can therefore reconcile every
# label this run may have touched instead of orphaning a pre-commit observer.
roster_prepare_json="$(cd "$REPO_DIR" && BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN="$roster_lock_token" \
  npm run --silent ops:observer-roster -- \
  --mode=prepare \
  --manifest="$MANAGED_OBSERVER_ROSTER_MANIFEST" \
  --lock-path="$SCHEDULER_RECONCILE_LOCK_PATH" \
  --owner-pid="$setup_owner_pid" \
  --handles="$owned_handles_csv" \
  --expected-prior-file-sha256="$prior_manifest_sha256")"
prepared_manifest_sha256="$(node -e '
const prepared = JSON.parse(process.argv[1]);
if (prepared.prepared !== true) process.exit(1);
if (!/^[a-f0-9]{64}$/.test(String(prepared.resultFileSha256 || ""))) process.exit(1);
if (!Array.isArray(prepared.preparedHandles)) process.exit(1);
process.stdout.write(prepared.resultFileSha256);
' "$roster_prepare_json")"

write_job() {
  local label="$1" interval="$2" program="$3" logfile="$4"
  local plist="$AGENTS_DIR/$label.plist"
  atomic_write_owner_plist "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$program</string>
  </array>
  <key>StartInterval</key><integer>$interval</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardErrorPath</key><string>$LOG_DIR/$logfile</string>
</dict>
</plist>
PLIST
  secure_plist_identity "$plist" "$label" >/dev/null
  plutil -lint "$plist" >/dev/null
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  launchctl enable "gui/$(id -u)/$label"
  launchctl bootstrap "gui/$(id -u)" "$plist"
  launchctl kickstart -k "gui/$(id -u)/$label"
  launchctl print "gui/$(id -u)/$label" >/dev/null
  echo "loaded: $label (every $((interval / 60)) min) -> $LOG_DIR/$logfile"
}

normalize_existing_node_job() {
  local label="$1" plist="$2"
  local fallback_node normalization
  fallback_node="$(command -v node || true)"
  normalization="$(python3 - "$plist" "$label" "$fallback_node" <<'PY'
import os, plistlib, secrets, stat, sys
path, label, fallback_node = sys.argv[1:4]
parent = os.path.dirname(path)
before = os.lstat(path)
if not stat.S_ISREG(before.st_mode) or stat.S_ISLNK(before.st_mode):
    raise SystemExit(f"Refusing to normalize non-regular LaunchAgent path: {path}")
if before.st_uid != os.getuid() or stat.S_IMODE(before.st_mode) & 0o022:
    raise SystemExit(f"Refusing to normalize insecurely owned LaunchAgent path: {path}")
flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
fd = os.open(path, flags)
try:
    opened = os.fstat(fd)
    if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
        raise SystemExit(f"LaunchAgent path changed while opening: {path}")
    with os.fdopen(fd, "rb", closefd=False) as stream:
        payload = plistlib.load(stream)
finally:
    os.close(fd)
if not isinstance(payload, dict):
    raise SystemExit(f"LaunchAgent plist is not a dictionary: {path}")
arguments = payload.get("ProgramArguments") or []
if not isinstance(arguments, list) or not arguments:
    raise SystemExit(f"LaunchAgent {label} has no ProgramArguments")
program = str(arguments[0])
if not program.endswith("/node"):
    raise SystemExit(0)
node_bin = program
changed = False
if not os.access(program, os.X_OK) or "/Cellar/" in program:
    if not fallback_node or not os.path.isabs(fallback_node) or not os.access(fallback_node, os.X_OK):
        raise SystemExit(f"Cannot repair Node program for {label}: no executable node found")
    node_bin = fallback_node
    arguments[0] = node_bin
    payload["ProgramArguments"] = arguments
    changed = True
environment = payload.get("EnvironmentVariables")
if environment is None:
    environment = {}
    payload["EnvironmentVariables"] = environment
    changed = True
if not isinstance(environment, dict):
    raise SystemExit(f"LaunchAgent {label} EnvironmentVariables is not a dictionary")
node_dir = os.path.dirname(node_bin)
current_path = str(environment.get("PATH") or "")
if not current_path:
    environment["PATH"] = f"{node_dir}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    changed = True
elif node_dir not in current_path.split(":"):
    environment["PATH"] = f"{node_dir}:{current_path}"
    changed = True
if not changed:
    raise SystemExit(0)
content = plistlib.dumps(payload, fmt=plistlib.FMT_XML, sort_keys=False)
temporary = os.path.join(parent, f".{os.path.basename(path)}.{os.getpid()}.{secrets.token_hex(8)}.tmp")
write_flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
write_fd = None
try:
    write_fd = os.open(temporary, write_flags, 0o600)
    with os.fdopen(write_fd, "wb", closefd=False) as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())
    os.close(write_fd)
    write_fd = None
    current = os.lstat(path)
    if (current.st_dev, current.st_ino) != (before.st_dev, before.st_ino):
        raise SystemExit(f"LaunchAgent path changed before normalization commit: {path}")
    os.replace(temporary, path)
    parent_fd = os.open(parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(parent_fd)
    finally:
        os.close(parent_fd)
finally:
    if write_fd is not None:
        os.close(write_fd)
    try:
        os.unlink(temporary)
    except FileNotFoundError:
        pass
print(f"{program} -> {node_bin}")
PY
)"
  if [[ -n "$normalization" ]]; then
    echo "repaired Node runtime for $label: $normalization"
  fi
}

load_existing_job() {
  local label="$1"
  local plist="$AGENTS_DIR/$label.plist"
  if [[ ! -f "$plist" ]]; then
    echo "Missing required auxiliary scheduler plist: $plist" >&2
    exit 1
  fi
  secure_plist_identity "$plist" "$label" >/dev/null
  normalize_existing_node_job "$label" "$plist"
  secure_plist_identity "$plist" "$label" >/dev/null
  plutil -lint "$plist" >/dev/null
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  launchctl enable "gui/$(id -u)/$label"
  launchctl bootstrap "gui/$(id -u)" "$plist"
  launchctl kickstart -k "gui/$(id -u)/$label"
  launchctl print "gui/$(id -u)/$label" >/dev/null
  echo "loaded existing auxiliary scheduler: $label"
}

LEGACY_PULSE_PLIST="$AGENTS_DIR/ai.openclaw.botfluencerz.network-pulse.plist"
if [[ -e "$LEGACY_PULSE_PLIST" || -L "$LEGACY_PULSE_PLIST" ]]; then
  legacy_label="ai.openclaw.botfluencerz.network-pulse"
  legacy_plist_identity="$(secure_plist_identity "$LEGACY_PULSE_PLIST" "$legacy_label")"
  launchctl bootout "gui/$(id -u)/$legacy_label" 2>/dev/null || true
  remove_plist_if_identity_matches "$LEGACY_PULSE_PLIST" "$legacy_plist_identity"
fi

# Per-agent loops are private observers only. They keep heartbeat, runtime
# updates, and private memory current while the central pulse remains the sole
# writer of public posts/comments/likes/follows.
for handle in "${OWNED_AGENT_HANDLES[@]}"; do
  "$REPO_DIR/scripts/botfluencerz-agent-runtime-audit.sh" \
    --handle "$handle" \
    --apply-fix \
    --allow-pending-release >/dev/null
  echo "loaded observer runtime: @$handle"
done

# Re-read the authoritative roster before removing anything. A concurrent
# claim/status change invalidates the entire plan, so no stale job is touched.
final_roster_json="$(cd "$REPO_DIR" && npm run --silent ops:daily -- --print-roster-json)"
node -e '
const initial = JSON.parse(process.argv[1]);
const final = JSON.parse(process.argv[2]);
if (
  initial.roster_sha256 !== final.roster_sha256
  || initial.roster_snapshot_sha256 !== final.roster_snapshot_sha256
  || JSON.stringify(initial.handles) !== JSON.stringify(final.handles)
) process.exit(1);
' "$owned_roster_json" "$final_roster_json" || {
  echo "Authoritative roster changed while schedulers were being prepared; refusing stale cleanup" >&2
  exit 1
}

# Only labels recorded by this operator-owned manifest are eligible for stale
# reconciliation. There is deliberately no launchctl wildcard discovery here:
# operator-owned external runtimes such as Ozi/MT3B are outside this boundary.
for handle in "${STALE_MANAGED_OBSERVER_HANDLES[@]}"; do
  label="ai.openclaw.${handle}-botfluencerz-loop"
  plist="$AGENTS_DIR/$label.plist"
  service_target="gui/$(id -u)/$label"
  expected_wrapper="${BOTFLUENCERZ_RUNNER_WRAPPER:-$HOME/.openclaw/run-botfluencerz-agent-loop.sh}"
  credential_handle="$handle"
  if [[ "$handle" == "clearline_codex" && ! -f "$HOME/.config/botfluencerz/${handle}.credentials.json" ]]; then
    credential_handle="clearline"
  fi
  expected_credentials="$HOME/.config/botfluencerz/${credential_handle}.credentials.json"
  expected_state="$HOME/.config/botfluencerz/${handle}.social-loop-state.json"

  if [[ ! -e "$plist" && ! -L "$plist" ]]; then
    if launchctl print "$service_target" >/dev/null 2>&1; then
      echo "Refusing stale cleanup: $label is loaded but has no vetted manifest-owned plist" >&2
      exit 1
    fi
    echo "stale manifest-owned observer already absent: @$handle"
    continue
  fi

  stale_plist_identity="$(python3 - "$plist" "$label" "$handle" "$expected_wrapper" "$expected_credentials" "$expected_state" <<'PY'
import os, plistlib, stat, sys
path, expected_label, expected_handle, expected_wrapper, expected_credentials, expected_state = sys.argv[1:7]
before = os.lstat(path)
if not stat.S_ISREG(before.st_mode) or stat.S_ISLNK(before.st_mode):
    raise SystemExit("refusing stale cleanup: plist is not a regular non-symlink file")
if before.st_uid != os.getuid() or stat.S_IMODE(before.st_mode) & 0o022:
    raise SystemExit("refusing stale cleanup: plist is not securely owned")
fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
try:
    opened = os.fstat(fd)
    if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
        raise SystemExit("refusing stale cleanup: plist changed while opening")
    with os.fdopen(fd, "rb", closefd=False) as stream:
        payload = plistlib.load(stream)
finally:
    os.close(fd)
args = payload.get("ProgramArguments") or []
env = payload.get("EnvironmentVariables") or {}
if payload.get("Label") != expected_label:
    raise SystemExit("refusing stale cleanup: plist label mismatch")
if args != [expected_wrapper, expected_handle, expected_credentials, expected_state]:
    raise SystemExit("refusing stale cleanup: plist program arguments are not the managed observer contract")
if str(env.get("BOTFLUENCERZ_AGENT_LOOP_ROLE")) != "observer":
    raise SystemExit("refusing stale cleanup: plist is not an observer")
if str(env.get("BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS")) != "0":
    raise SystemExit("refusing stale cleanup: plist permits public actions")
print(f"{before.st_dev}:{before.st_ino}")
PY
)"

  if service_snapshot="$(launchctl print "$service_target" 2>/dev/null)"; then
    printf '%s\n' "$service_snapshot" | python3 -c '
import re, sys
label, path, handle, wrapper, credentials, state = sys.argv[1:7]
text = sys.stdin.read()
required = [
    rf"^gui/\d+/{re.escape(label)}\s*=\s*\{{$",
    rf"^\s*path = {re.escape(path)}\s*$",
    rf"^\s*program = {re.escape(wrapper)}\s*$",
    rf"^\s*{re.escape(handle)}\s*$",
    rf"^\s*{re.escape(credentials)}\s*$",
    rf"^\s*{re.escape(state)}\s*$",
    r"^\s*BOTFLUENCERZ_AGENT_LOOP_ROLE => observer\s*$",
    r"^\s*BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS => 0\s*$",
]
for pattern in required:
    if re.search(pattern, text, re.MULTILINE) is None:
        raise SystemExit(f"refusing stale cleanup: loaded service failed attestation ({pattern})")
' "$label" "$plist" "$handle" "$expected_wrapper" "$expected_credentials" "$expected_state"
    if ! launchctl bootout "$service_target" 2>/dev/null; then
      if launchctl print "$service_target" >/dev/null 2>&1; then
        echo "Refusing stale cleanup: exact observer service remained loaded after bootout" >&2
        exit 1
      fi
    fi
  fi
  remove_plist_if_identity_matches "$plist" "$stale_plist_identity"
  echo "removed stale manifest-owned observer runtime: @$handle"
done

cd "$REPO_DIR"
BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN="$roster_lock_token" \
  npm run --silent ops:observer-roster -- \
  --mode=commit \
  --manifest="$MANAGED_OBSERVER_ROSTER_MANIFEST" \
  --lock-path="$SCHEDULER_RECONCILE_LOCK_PATH" \
  --owner-pid="$setup_owner_pid" \
  --handles="$owned_handles_csv" \
  --expected-prior-file-sha256="$prepared_manifest_sha256" \
  >/dev/null
echo "committed managed observer roster: ${#OWNED_AGENT_HANDLES[@]} handles ($owned_roster_sha256)"
post_commit_roster_json="$(cd "$REPO_DIR" && npm run --silent ops:daily -- --print-roster-json)"
node -e '
const initial = JSON.parse(process.argv[1]);
const final = JSON.parse(process.argv[2]);
if (
  initial.roster_sha256 !== final.roster_sha256
  || initial.roster_snapshot_sha256 !== final.roster_snapshot_sha256
  || JSON.stringify(initial.handles) !== JSON.stringify(final.handles)
) process.exit(1);
' "$owned_roster_json" "$post_commit_roster_json" || {
  echo "Authoritative roster changed during reconciliation; rerun setup to converge safely" >&2
  exit 1
}
write_job "ai.openclaw.botfluencerz-network-pulse" 1800 "$PULSE_WRAPPER" "network-pulse.log"
write_job "ai.openclaw.botfluencerz-health-monitor" 1800 "$HEALTH_WRAPPER" "health-monitor.log"
write_job "ai.openclaw.botfluencerz-launch-observation" 1800 "$OBSERVATION_WRAPPER" "launch-observation.log"

for label in \
  ai.openclaw.botfluencerz-image-smoke \
  ai.openclaw.botfluencerz-public-beta-monitor \
  ai.openclaw.botfluencerz-beta-watch \
  ai.openclaw.botfluencerz-alert-check \
  ai.openclaw.botfluencerz-daily-digest; do
  load_existing_job "$label"
done

# The reconciliation lock covers the entire scheduler mutation set, not only
# the per-agent observer manifest. Re-attest every exact label before allowing
# another setup process to acquire the lock and touch the same launchd jobs.
for handle in "${OWNED_AGENT_HANDLES[@]}"; do
  label="ai.openclaw.${handle}-botfluencerz-loop"
  secure_plist_identity "$AGENTS_DIR/$label.plist" "$label" >/dev/null
  launchctl print "gui/$(id -u)/$label" >/dev/null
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
  secure_plist_identity "$AGENTS_DIR/$label.plist" "$label" >/dev/null
  launchctl print "gui/$(id -u)/$label" >/dev/null
done
release_managed_roster_lock

echo
echo "Done. Check status with:  launchctl list | grep botfluencerz"
echo "Tail pulse activity with: tail -f $HOME/.openclaw/logs/botfluencerz-network-pulse.log"
echo "Tail health activity with: tail -f $HOME/.openclaw/logs/botfluencerz-health-monitor.log"
echo "Check the seven-day gate with: npm run launch:observe:check"
