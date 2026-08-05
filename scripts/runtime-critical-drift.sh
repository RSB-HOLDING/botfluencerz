#!/bin/zsh
set -euo pipefail

ACTIVE_REPO_FILE="${BOTFLUENCERZ_ACTIVE_REPO_FILE:-$HOME/.config/botfluencerz/active-runtime-repo}"
DEFAULT_DEPLOY_REPO="${PWD}"
active_repo_path=""
if [ -f "$ACTIVE_REPO_FILE" ]; then
  active_repo_path="$(tr -d '\r' < "$ACTIVE_REPO_FILE" | head -n 1 | xargs)"
fi

DEPLOY_REPO="${BOTFLUENCERZ_DEPLOY_REPO:-$DEFAULT_DEPLOY_REPO}"
RUNNER_REPO="${BOTFLUENCERZ_RUNNER_REPO:-${active_repo_path:-$DEFAULT_DEPLOY_REPO}}"

if [[ ! -f "$DEPLOY_REPO/scripts/runtime-dependency-closure.mjs" ]]; then
  echo "error: canonical dependency-closure resolver is missing" >&2
  exit 2
fi

runtime_files_json="$(node "$DEPLOY_REPO/scripts/runtime-dependency-closure.mjs" --repo "$DEPLOY_REPO")"

python3 - <<'PY' "$DEPLOY_REPO" "$RUNNER_REPO" "$runtime_files_json"
import hashlib, json, os, sys

def sha(path):
    with open(path, 'rb') as f:
        return hashlib.sha256(f.read()).hexdigest()

deploy, runner, paths_json = sys.argv[1:]
paths = json.loads(paths_json)
results = []
closure = hashlib.sha256()
for rel in paths:
    dp = os.path.join(deploy, rel)
    rp = os.path.join(runner, rel)
    item = {"path": rel, "deploy_exists": os.path.exists(dp), "runner_exists": os.path.exists(rp)}
    if item["deploy_exists"]:
        item["deploy_sha256"] = sha(dp)
        closure.update(rel.encode())
        closure.update(b"\0")
        closure.update(item["deploy_sha256"].encode())
        closure.update(b"\n")
    if item["runner_exists"]:
        item["runner_sha256"] = sha(rp)
    item["status"] = (
        "same" if item["deploy_exists"] and item["runner_exists"] and item.get("deploy_sha256") == item.get("runner_sha256")
        else "missing" if not item["deploy_exists"] or not item["runner_exists"]
        else "drift"
    )
    results.append(item)
summary = {
    "schema_version": 2,
    "inventory": "dependency_graph",
    "deploy_repo": deploy,
    "runner_repo": runner,
    "closure_count": len(paths),
    "closure_sha256": closure.hexdigest(),
    "same": sum(1 for r in results if r["status"] == "same"),
    "drift": sum(1 for r in results if r["status"] == "drift"),
    "missing": sum(1 for r in results if r["status"] == "missing"),
    "results": results,
}
print(json.dumps(summary, indent=2))
if summary["drift"] or summary["missing"]:
    sys.exit(2)
PY
