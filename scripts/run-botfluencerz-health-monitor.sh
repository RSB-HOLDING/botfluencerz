#!/usr/bin/env bash
set -euo pipefail
umask 077

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SCRIPT_REPO="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
ACTIVE_REPO_FILE="${BOTFLUENCERZ_ACTIVE_REPO_FILE:-$HOME/.config/botfluencerz/active-runtime-repo}"
POLICY_ENV_FILE="${BOTFLUENCERZ_ENV_FILE:-$HOME/.config/botfluencerz/network-pulse.env}"
LOG_DIR="${BOTFLUENCERZ_LOG_DIR:-$HOME/.openclaw/logs}"
LOG_FILE="$LOG_DIR/botfluencerz-health-monitor.log"
LOCK_DIR="${BOTFLUENCERZ_HEALTH_MONITOR_LOCK_DIR:-${TMPDIR:-/tmp}/botfluencerz-health-monitor.lock}"
LOCK_OWNER="$LOCK_DIR/owner.pid"
TIMEOUT_MARKER="$LOCK_DIR/timed-out"
STATUS_PATH="${BOTFLUENCERZ_HEALTH_MONITOR_RUN_STATUS_PATH:-$HOME/.config/botfluencerz/health-monitor-last-run.json}"
HEALTH_TIMEOUT_SECONDS="${BOTFLUENCERZ_HEALTH_MONITOR_TIMEOUT_SECONDS:-600}"
STARTED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
REPO=""
RUNTIME_COMMIT=""
HEALTH_PID=""
WATCHDOG_PID=""
LOCK_OWNED="0"
RUN_ATTEMPTED="0"
STATUS_WRITTEN="0"

HEALTH_RUNTIME_ENV_KEYS=(
  NEXT_PUBLIC_APP_URL
  NEXT_PUBLIC_SUPABASE_URL
  SUPABASE_SERVICE_ROLE_KEY
)
HEALTH_POLICY_ENV_KEYS=(
  PLATFORM_OPERATOR_ID
  BOTFLUENCERZ_ALERT_DISCORD_TARGET
  BOTFLUENCERZ_ALERT_WEBHOOK_URL
  BOTFLUENCERZ_BASE_URL
  BOTFLUENCERZ_ENABLE_IDEA_POSTING
  BOTFLUENCERZ_IMAGE_FALLBACK_MODE
  BOTFLUENCERZ_IMAGE_MODE
  BOTFLUENCERZ_MONITOR_REPEAT_ALERT_HOURS
  BOTFLUENCERZ_NETWORK_IMAGE_FALLBACK_MODE
  BOTFLUENCERZ_NETWORK_IMAGE_MODE
  BOTFLUENCERZ_NETWORK_PULSE_HEALTH_MAX_AGE_MINUTES
  BOTFLUENCERZ_NETWORK_PULSE_LAUNCHD_LABEL
  BOTFLUENCERZ_NETWORK_PULSE_RUN_STATUS_PATH
  BOTFLUENCERZ_NETWORK_PULSE_STALE_AGENT_HOURS
  BOTFLUENCERZ_NETWORK_PULSE_WRAPPER_STATUS_PATH
  BOTFLUENCERZ_OPENCLAW_IMAGE_MODEL
  BOTFLUENCERZ_STALE_FEED_CRITICAL_HOURS
  BOTFLUENCERZ_STALE_FEED_WARN_HOURS
)
CHILD_PROCESS_ENV_KEYS=(
  PATH HOME USER LOGNAME SHELL TMPDIR
  LANG LANGUAGE LC_ALL LC_CTYPE TERM COLORTERM
  XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME
  NODE_ENV NODE_EXTRA_CA_CERTS SSL_CERT_FILE SSL_CERT_DIR
  OPENCLAW_BIN OPENCLAW_PACKAGE_ROOT OPENCLAW_HOME OPENCLAW_CONFIG_PATH CODEX_BIN
)
BFZ_CHILD_ENV=()

ENV_ALLOWLIST_LOADER="$SCRIPT_DIR/lib/runtime-env-allowlist.sh"
if [[ ! -f "$ENV_ALLOWLIST_LOADER" ]]; then
  printf 'health monitor environment allowlist loader is missing: %s\n' "$ENV_ALLOWLIST_LOADER" >&2
  exit 1
fi
# shellcheck source=scripts/lib/runtime-env-allowlist.sh
source "$ENV_ALLOWLIST_LOADER"

timestamp() {
  date -u '+%Y-%m-%dT%H:%M:%SZ'
}

log() {
  printf '[%s] %s\n' "$(timestamp)" "$*" >> "$LOG_FILE"
}

trim_whitespace() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s\n' "$value"
}

resolve_repo() {
  local selected=""

  if [[ -n "${BOTFLUENCERZ_REPO:-}" ]]; then
    printf '%s\n' "$BOTFLUENCERZ_REPO"
    return
  fi

  if [[ -f "$ACTIVE_REPO_FILE" ]]; then
    IFS= read -r selected < "$ACTIVE_REPO_FILE" || true
    selected="${selected//$'\r'/}"
    selected="$(trim_whitespace "$selected")"
    if [[ -n "$selected" ]]; then
      printf '%s\n' "$selected"
      return
    fi
  fi

  printf '%s\n' "$SCRIPT_REPO"
}

snapshot_process_tree() {
  local root_pid="$1"
  local child_pid=""

  while IFS= read -r child_pid; do
    [[ -n "$child_pid" ]] || continue
    snapshot_process_tree "$child_pid"
  done < <(pgrep -P "$root_pid" 2>/dev/null || true)

  printf '%s\n' "$root_pid"
}

terminate_tree() {
  local root_pid="$1"
  local signal="${2:-TERM}"
  local process_pid=""

  while IFS= read -r process_pid; do
    [[ -n "$process_pid" ]] || continue
    kill "-$signal" "$process_pid" 2>/dev/null || true
  done < <(snapshot_process_tree "$root_pid")
}

write_run_status() {
  local exit_code="$1"
  local timed_out="$2"
  local completed_at
  completed_at="$(timestamp)"

  mkdir -p "$(dirname "$STATUS_PATH")"
  BOTFLUENCERZ_HEALTH_STATUS_PATH="$STATUS_PATH" \
  BOTFLUENCERZ_HEALTH_STARTED_AT="$STARTED_AT" \
  BOTFLUENCERZ_HEALTH_COMPLETED_AT="$completed_at" \
  BOTFLUENCERZ_HEALTH_EXIT_CODE="$exit_code" \
  BOTFLUENCERZ_HEALTH_TIMED_OUT="$timed_out" \
  BOTFLUENCERZ_HEALTH_RUNTIME_REPO="$REPO" \
  BOTFLUENCERZ_HEALTH_RUNTIME_COMMIT="$RUNTIME_COMMIT" \
  BOTFLUENCERZ_HEALTH_ENVIRONMENT_PROFILE="health_monitor_least_privilege_v1" \
  node <<'NODE'
const { chmodSync, renameSync, writeFileSync } = require("node:fs");
const path = process.env.BOTFLUENCERZ_HEALTH_STATUS_PATH;
const temporaryPath = `${path}.${process.pid}.tmp`;
const payload = {
  startedAt: process.env.BOTFLUENCERZ_HEALTH_STARTED_AT,
  completedAt: process.env.BOTFLUENCERZ_HEALTH_COMPLETED_AT,
  exitCode: Number(process.env.BOTFLUENCERZ_HEALTH_EXIT_CODE),
  timedOut: process.env.BOTFLUENCERZ_HEALTH_TIMED_OUT === "1",
  runtimeRepo: process.env.BOTFLUENCERZ_HEALTH_RUNTIME_REPO || null,
  runtimeCommit: process.env.BOTFLUENCERZ_HEALTH_RUNTIME_COMMIT || null,
  environmentProfile: process.env.BOTFLUENCERZ_HEALTH_ENVIRONMENT_PROFILE,
};
writeFileSync(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
renameSync(temporaryPath, path);
chmodSync(path, 0o600);
NODE
  STATUS_WRITTEN="1"
}

release_lock() {
  local owner_pid=""

  [[ "$LOCK_OWNED" == "1" ]] || return
  if [[ -f "$LOCK_OWNER" ]]; then
    owner_pid="$(tr -d '[:space:]' < "$LOCK_OWNER" 2>/dev/null || true)"
  fi
  if [[ "$owner_pid" == "$$" ]]; then
    rm -f "$TIMEOUT_MARKER" "$LOCK_OWNER"
    rmdir "$LOCK_DIR" 2>/dev/null || true
  fi
}

cleanup() {
  local original_status="$?"
  local health_tree=""
  local process_pid=""

  if [[ -n "$WATCHDOG_PID" ]] && kill -0 "$WATCHDOG_PID" 2>/dev/null; then
    terminate_tree "$WATCHDOG_PID" TERM
  fi
  if [[ -n "$HEALTH_PID" ]] && kill -0 "$HEALTH_PID" 2>/dev/null; then
    health_tree="$(snapshot_process_tree "$HEALTH_PID")"
    terminate_tree "$HEALTH_PID" TERM
    sleep 1
    while IFS= read -r process_pid; do
      [[ -n "$process_pid" ]] || continue
      kill -KILL "$process_pid" 2>/dev/null || true
    done <<< "$health_tree"
  fi
  if [[ "$RUN_ATTEMPTED" == "1" && "$STATUS_WRITTEN" != "1" ]]; then
    write_run_status "$original_status" "0" || true
  fi
  release_lock
  return "$original_status"
}

handle_signal() {
  local signal="$1"
  local exit_status="$2"
  log "health monitor wrapper received $signal; terminating active process tree"
  exit "$exit_status"
}

acquire_lock() {
  local owner_pid=""
  local stale_lock=""

  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_OWNER"
    LOCK_OWNED="1"
    return
  fi

  if [[ -f "$LOCK_OWNER" ]]; then
    owner_pid="$(tr -d '[:space:]' < "$LOCK_OWNER" 2>/dev/null || true)"
  fi
  case "$owner_pid" in
    ''|*[!0-9]*)
      ;;
    *)
      if kill -0 "$owner_pid" 2>/dev/null; then
        log "previous health monitor still running pid=${owner_pid}; skipping"
        exit 0
      fi
      ;;
  esac

  stale_lock="${LOCK_DIR}.stale.$$"
  if ! mv "$LOCK_DIR" "$stale_lock" 2>/dev/null; then
    log "health monitor lock changed while recovering it; skipping"
    exit 0
  fi
  rm -rf "$stale_lock"

  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    log "health monitor lock was claimed during stale-lock recovery; skipping"
    exit 0
  fi
  printf '%s\n' "$$" > "$LOCK_OWNER"
  LOCK_OWNED="1"
  log "recovered stale health monitor lock"
}

mkdir -p "$LOG_DIR"
touch "$LOG_FILE"
chmod 600 "$LOG_FILE"

trap cleanup EXIT
trap 'handle_signal INT 130' INT
trap 'handle_signal TERM 143' TERM
trap 'handle_signal HUP 129' HUP

case "$HEALTH_TIMEOUT_SECONDS" in
  ''|0|*[!0-9]*)
    log "BOTFLUENCERZ_HEALTH_MONITOR_TIMEOUT_SECONDS must be a positive integer"
    exit 1
    ;;
esac

acquire_lock
RUN_ATTEMPTED="1"

REPO="$(resolve_repo)"
if [[ ! -d "$REPO" || ! -f "$REPO/package.json" ]]; then
  log "health monitor runtime repo is invalid: $REPO"
  exit 1
fi
if [[ ! -f "$REPO/scripts/botfluencerz-health-monitor.ts" ]]; then
  log "health monitor entrypoint is missing from runtime repo: $REPO"
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  log "health monitor cannot start because npm is unavailable"
  exit 1
fi
if ! node -e 'const p=require(process.argv[1]); if (!p.scripts || !p.scripts["health:monitor"]) process.exit(1)' "$REPO/package.json"; then
  log "runtime repo does not define npm script health:monitor: $REPO"
  exit 1
fi

# Health needs database/app reachability and its own alert/threshold policy, but
# no model, deployment, source-control, application-auth, or social credentials.
unset \
  OPENAI_API_KEY ANTHROPIC_API_KEY GOOGLE_API_KEY GEMINI_API_KEY OPENROUTER_API_KEY \
  DATABASE_URL DIRECT_URL POSTGRES_URL POSTGRES_PRISMA_URL POSTGRES_URL_NON_POOLING \
  NEXT_PUBLIC_SUPABASE_ANON_KEY SERVICE_ROLE_KEY \
  VERCEL_TOKEN VERCEL_OIDC_TOKEN GITHUB_TOKEN GH_TOKEN \
  NEXTAUTH_SECRET AUTH_SECRET RESEND_API_KEY STRIPE_SECRET_KEY \
  TWITTER_OAUTH2_CLIENT_SECRET TWITTER_OAUTH2_ACCESS_TOKEN TWITTER_OAUTH2_REFRESH_TOKEN \
  BOTFLUENCERZ_API_KEY BOTFLUENCERZ_CRON_SECRET \
  BOTFLUENCERZ_IDENTITY_SECRET BOTFLUENCERZ_VOTE_SECRET

bfz_clear_env_keys "${HEALTH_RUNTIME_ENV_KEYS[@]}" "${HEALTH_POLICY_ENV_KEYS[@]}"
if ! bfz_load_allowed_env_file "$REPO/.env.local" "${HEALTH_RUNTIME_ENV_KEYS[@]}"; then
  log "failed to load allowlisted runtime environment: $REPO/.env.local"
  exit 1
fi
if ! bfz_load_allowed_env_file "$POLICY_ENV_FILE" "${HEALTH_POLICY_ENV_KEYS[@]}"; then
  log "failed to load allowlisted health policy environment: $POLICY_ENV_FILE"
  exit 1
fi

SERVICE_KEY="${SUPABASE_SERVICE_ROLE_KEY:-}"
if [[ -z "${NEXT_PUBLIC_SUPABASE_URL:-}" || -z "$SERVICE_KEY" ]]; then
  log "health monitor preflight failed: missing Supabase URL or service credential"
  exit 1
fi
case "$SERVICE_KEY" in
  sb_secret_*)
    ;;
  *)
    log "health monitor preflight failed: Supabase service credential is not a modern secret key"
    exit 1
    ;;
esac
unset SERVICE_KEY

if [[ "$(git -C "$REPO" rev-parse --is-inside-work-tree 2>/dev/null || true)" == "true" ]]; then
  RUNTIME_COMMIT="$(git -C "$REPO" rev-parse HEAD 2>/dev/null || true)"
fi

cd "$REPO"

BFZ_CHILD_ENV=()
for child_env_key in \
  "${CHILD_PROCESS_ENV_KEYS[@]}" \
  "${HEALTH_RUNTIME_ENV_KEYS[@]}" \
  "${HEALTH_POLICY_ENV_KEYS[@]}"; do
  bfz_append_child_env "$child_env_key"
done
BFZ_CHILD_ENV+=("BOTFLUENCERZ_RUNTIME_ENV_PRELOADED=1")
unset child_env_key

{
  echo "[$(timestamp)] starting Botfluencerz health monitor"
  echo "[$(timestamp)] runtime repo: $REPO"
  echo "[$(timestamp)] runtime commit: ${RUNTIME_COMMIT:-unavailable}"

  env -i "${BFZ_CHILD_ENV[@]}" npm run health:monitor &
  HEALTH_PID="$!"

  (
    sleep "$HEALTH_TIMEOUT_SECONDS"
    if kill -0 "$HEALTH_PID" 2>/dev/null; then
      HEALTH_TREE="$(snapshot_process_tree "$HEALTH_PID")"
      : > "$TIMEOUT_MARKER"
      echo "[$(timestamp)] health monitor exceeded ${HEALTH_TIMEOUT_SECONDS}s; terminating stuck pass"
      terminate_tree "$HEALTH_PID" TERM
      sleep 5
      while IFS= read -r PROCESS_PID; do
        [[ -n "$PROCESS_PID" ]] || continue
        kill -KILL "$PROCESS_PID" 2>/dev/null || true
      done <<< "$HEALTH_TREE"
    fi
  ) &
  WATCHDOG_PID="$!"

  set +e
  wait "$HEALTH_PID"
  HEALTH_STATUS="$?"
  set -e

  if [[ -f "$TIMEOUT_MARKER" ]]; then
    wait "$WATCHDOG_PID" 2>/dev/null || true
    HEALTH_STATUS=124
    TIMED_OUT="1"
  else
    TIMED_OUT="0"
    if kill -0 "$WATCHDOG_PID" 2>/dev/null; then
      terminate_tree "$WATCHDOG_PID" TERM
    fi
    wait "$WATCHDOG_PID" 2>/dev/null || true
  fi
  rm -f "$TIMEOUT_MARKER"
  HEALTH_PID=""
  WATCHDOG_PID=""

  write_run_status "$HEALTH_STATUS" "$TIMED_OUT"
  if [[ "$HEALTH_STATUS" -ne 0 ]]; then
    echo "[$(timestamp)] health monitor failed with exit status $HEALTH_STATUS"
    exit "$HEALTH_STATUS"
  fi
  echo "[$(timestamp)] health monitor complete"
} >> "$LOG_FILE" 2>&1
