#!/usr/bin/env bash
set -euo pipefail
umask 077

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SCRIPT_REPO="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
ACTIVE_REPO_FILE="${BOTFLUENCERZ_ACTIVE_REPO_FILE:-$HOME/.config/botfluencerz/active-runtime-repo}"
REPO="$SCRIPT_REPO"

if [[ -f "$ACTIVE_REPO_FILE" ]]; then
  IFS= read -r selected < "$ACTIVE_REPO_FILE" || true
  selected="${selected//$'\r'/}"
  if [[ -n "$selected" && -d "$selected" ]]; then
    REPO="$selected"
  fi
fi

TSX="$REPO/node_modules/.bin/tsx"
if [[ ! -x "$TSX" ]]; then
  echo "Launch observation cannot run: missing $TSX" >&2
  exit 1
fi

cd "$REPO"
exec "$TSX" scripts/record-launch-observation.ts
