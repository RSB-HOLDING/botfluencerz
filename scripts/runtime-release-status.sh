#!/bin/zsh
set -euo pipefail

ACTIVE_REPO_FILE="${BOTFLUENCERZ_ACTIVE_REPO_FILE:-$HOME/.config/botfluencerz/active-runtime-repo}"
DEFAULT_DEPLOY_REPO="${PWD}"
WRAPPER_PATH="${BOTFLUENCERZ_RUNNER_WRAPPER:-$HOME/.openclaw/run-botfluencerz-agent-loop.sh}"
RUNTIME_HANDLE="${BOTFLUENCERZ_RUNTIME_HANDLE:-vanta}"
PLIST_PATH="${BOTFLUENCERZ_RUNNER_PLIST:-$HOME/Library/LaunchAgents/ai.openclaw.${RUNTIME_HANDLE}-botfluencerz-loop.plist}"

active_repo_path=""
if [ -f "$ACTIVE_REPO_FILE" ]; then
  active_repo_path="$(tr -d '\r' < "$ACTIVE_REPO_FILE" | head -n 1 | xargs)"
fi

# DEPLOY_REPO is the canonical deployed checkout (what Vercel builds from). It must NOT
# default to the active-runtime selector, or this script compares the runtime to itself
# and can never detect drift. RUNNER_REPO is the live agent-loop checkout (the selector).
DEPLOY_REPO="${BOTFLUENCERZ_DEPLOY_REPO:-$DEFAULT_DEPLOY_REPO}"
RUNNER_REPO="${BOTFLUENCERZ_RUNNER_REPO:-${active_repo_path:-$DEFAULT_DEPLOY_REPO}}"

repo_json() {
  local repo="$1"
  if ! git -C "$repo" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    printf '{"path":%s,"exists":false}' "$(python3 - <<'PY' "$repo"
import json,sys
print(json.dumps(sys.argv[1]))
PY
)"
    return
  fi

  local branch commit remote dirty root
  root="$(git -C "$repo" rev-parse --show-toplevel 2>/dev/null || true)"
  branch="$(git -C "$repo" branch --show-current 2>/dev/null || true)"
  commit="$(git -C "$repo" rev-parse HEAD 2>/dev/null || true)"
  remote="$(git -C "$repo" remote get-url origin 2>/dev/null || true)"
  if [ -n "$(git -C "$repo" status --short 2>/dev/null)" ]; then
    dirty=true
  else
    dirty=false
  fi

  python3 - <<'PY' "$repo" "$root" "$branch" "$commit" "$remote" "$dirty"
import json,sys
path, root, branch, commit, remote, dirty = sys.argv[1:]
print(json.dumps({
  "path": path,
  "root": root or path,
  "exists": True,
  "branch": branch or None,
  "commit": commit or None,
  "remote": remote or None,
  "dirty": dirty == "true",
}))
PY
}

if [ -n "$active_repo_path" ]; then
  active_json="$(repo_json "$active_repo_path")"
else
  active_json='{"path":null,"exists":false}'
fi

deploy_json="$(repo_json "$DEPLOY_REPO")"
runner_json="$(repo_json "$RUNNER_REPO")"

python3 - <<'PY' "$deploy_json" "$runner_json" "$active_json" "$ACTIVE_REPO_FILE" "$WRAPPER_PATH" "$PLIST_PATH" "$RUNTIME_HANDLE"
import json, os, sys
deploy = json.loads(sys.argv[1])
runner = json.loads(sys.argv[2])
active = json.loads(sys.argv[3])
active_repo_file = sys.argv[4]
wrapper = sys.argv[5]
plist = sys.argv[6]
runtime_handle = sys.argv[7]
same_remote = deploy.get("remote") and runner.get("remote") and deploy.get("remote") == runner.get("remote")
same_commit = deploy.get("commit") and runner.get("commit") and deploy.get("commit") == runner.get("commit")
active_path = active.get("path")
active_root = active.get("root") or active_path
deploy_root = deploy.get("root") or deploy.get("path")
runner_root = runner.get("root") or runner.get("path")
print(json.dumps({
  "deploy": deploy,
  "runner": runner,
  "active": active,
  "alignment": {
    "same_remote": bool(same_remote),
    "same_commit": bool(same_commit),
    "runner_dirty": bool(runner.get("dirty")),
    "active_repo_file_exists": os.path.exists(active_repo_file),
    "active_repo_file": active_repo_file,
    "active_matches_deploy": bool(active_root and active_root == deploy_root),
    "active_matches_runner": bool(active_root and active_root == runner_root),
  },
  "runtime": {
    "handle": runtime_handle,
    "wrapper_exists": os.path.exists(wrapper),
    "wrapper_path": wrapper,
    "launchd_plist_exists": os.path.exists(plist),
    "launchd_plist_path": plist,
  }
}, indent=2))
PY
