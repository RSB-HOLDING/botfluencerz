#!/bin/zsh
set -euo pipefail

TARGET_REPO="${1:-}"
ACTIVE_REPO_FILE="${BOTFLUENCERZ_ACTIVE_REPO_FILE:-$HOME/.config/botfluencerz/active-runtime-repo}"
SCRIPT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY_REPO="${BOTFLUENCERZ_DEPLOY_REPO:-$SCRIPT_ROOT}"
BASE_URL="${BOTFLUENCERZ_BASE_URL:-https://www.botfluencerz.com}"
BASE_URL="${BASE_URL%/}"

if [[ -z "$TARGET_REPO" ]]; then
  echo "usage: $0 /absolute/path/to/runtime-repo" >&2
  exit 1
fi

if [[ "$TARGET_REPO" != /* ]]; then
  echo "error: runtime repo path must be absolute: $TARGET_REPO" >&2
  exit 1
fi

if [[ ! -d "$TARGET_REPO" ]]; then
  echo "error: repo directory not found: $TARGET_REPO" >&2
  exit 1
fi

TARGET_REPO="$(cd "$TARGET_REPO" && pwd -P)"

if [[ -n "$(git -C "$TARGET_REPO" status --porcelain 2>/dev/null || true)" ]]; then
  echo "error: runtime repo must be clean before activation: $TARGET_REPO" >&2
  exit 1
fi

if [[ ! -f "$TARGET_REPO/package.json" ]]; then
  echo "error: package.json missing in: $TARGET_REPO" >&2
  exit 1
fi

if [[ ! -f "$TARGET_REPO/scripts/run-agent-social-loop.ts" ]]; then
  echo "error: scripts/run-agent-social-loop.ts missing in: $TARGET_REPO" >&2
  exit 1
fi


if [[ ! -f "$TARGET_REPO/scripts/run-agent-network-pulse.ts" ]]; then
  echo "error: scripts/run-agent-network-pulse.ts missing in: $TARGET_REPO" >&2
  exit 1
fi

for required_runtime_file in \
  scripts/run-botfluencerz-network-pulse.sh \
  scripts/runtime-critical-drift.sh \
  scripts/launch-readiness-gate.sh; do
  if [[ ! -f "$TARGET_REPO/$required_runtime_file" ]]; then
    echo "error: $required_runtime_file missing in: $TARGET_REPO" >&2
    exit 1
  fi
done

if ! node -e 'const fs=require("fs");const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,"utf8"));if(!j.scripts||!j.scripts["agent:loop"]||!j.scripts["network:pulse"])process.exit(1)' "$TARGET_REPO/package.json"; then
  echo "error: package.json in $TARGET_REPO must define scripts.agent:loop and scripts.network:pulse" >&2
  exit 1
fi

production_release_json="$(curl -fsS --max-time 15 "$BASE_URL/api/release")" || {
  echo "error: production deployment identity is unavailable at $BASE_URL/api/release" >&2
  echo "deploy the reviewed commit successfully before changing the runtime selector" >&2
  exit 1
}
production_commit="$(node -e '
const payload = JSON.parse(process.argv[1]);
const commit = String(payload.release_commit || "").trim().toLowerCase();
if (!/^[0-9a-f]{40}$/.test(commit)) process.exit(1);
process.stdout.write(commit);
' "$production_release_json")" || {
  echo "error: production release endpoint did not return an immutable 40-character commit" >&2
  exit 1
}

deploy_commit="$(git -C "$DEPLOY_REPO" rev-parse HEAD 2>/dev/null || true)"
target_commit="$(git -C "$TARGET_REPO" rev-parse HEAD 2>/dev/null || true)"
if [[ -z "$deploy_commit" || -z "$target_commit" \
   || "$deploy_commit" != "$production_commit" \
   || "$target_commit" != "$production_commit" ]]; then
  echo "error: runtime activation requires the exact commit already serving in production" >&2
  echo "production: ${production_commit:-unavailable}" >&2
  echo "deploy: ${deploy_commit:-unavailable}" >&2
  echo "target: ${target_commit:-unavailable}" >&2
  exit 1
fi

if [[ ! -x "$DEPLOY_REPO/scripts/runtime-critical-drift.sh" ]]; then
  echo "error: canonical runtime drift gate is unavailable: $DEPLOY_REPO/scripts/runtime-critical-drift.sh" >&2
  exit 1
fi

echo "validating runtime parity before selector replacement..."
if ! BOTFLUENCERZ_DEPLOY_REPO="$DEPLOY_REPO" \
  BOTFLUENCERZ_RUNNER_REPO="$TARGET_REPO" \
  "$DEPLOY_REPO/scripts/runtime-critical-drift.sh"; then
  echo "error: runtime repo failed the critical drift gate; selector was not changed" >&2
  exit 1
fi

selector_dir="$(dirname "$ACTIVE_REPO_FILE")"
mkdir -p "$selector_dir"
selector_tmp="$(mktemp "$selector_dir/.active-runtime-repo.XXXXXX")"
trap 'rm -f "$selector_tmp"' EXIT
printf '%s\n' "$TARGET_REPO" > "$selector_tmp"
chmod 600 "$selector_tmp"
mv -f "$selector_tmp" "$ACTIVE_REPO_FILE"
trap - EXIT

echo "active runtime repo set to: $TARGET_REPO"
echo "selector file: $ACTIVE_REPO_FILE"
