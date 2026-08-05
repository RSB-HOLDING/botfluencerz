#!/usr/bin/env bash
set -euo pipefail
umask 077

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SCRIPT_REPO="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
ACTIVE_REPO_FILE="${BOTFLUENCERZ_ACTIVE_REPO_FILE:-$HOME/.config/botfluencerz/active-runtime-repo}"
POLICY_ENV_FILE="${BOTFLUENCERZ_ENV_FILE:-$HOME/.config/botfluencerz/network-pulse.env}"
LOG_DIR="${BOTFLUENCERZ_LOG_DIR:-$HOME/.openclaw/logs}"
LOG_FILE="$LOG_DIR/botfluencerz-network-pulse.log"
LOCK_DIR="${BOTFLUENCERZ_NETWORK_PULSE_LOCK_DIR:-${TMPDIR:-/tmp}/botfluencerz-network-pulse.lock}"
LOCK_OWNER="$LOCK_DIR/owner.pid"
TIMEOUT_MARKER="$LOCK_DIR/timed-out"
PULSE_TIMEOUT_SECONDS="${BOTFLUENCERZ_NETWORK_PULSE_TIMEOUT_SECONDS:-1500}"
STARTED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
REPO=""
RUNTIME_COMMIT=""
PULSE_PID=""
WATCHDOG_PID=""
RUN_ATTEMPTED="0"
STATUS_WRITTEN="0"
STATUS_SCOPE_RESOLVED="0"
STATUS_SCOPE_VALID="0"
STATUS_PATH=""
LEDGER_SCOPE=""
DRY_RUN="0"
CLI_DRY_RUN="0"
REQUESTED_HANDLE=""
REQUESTED_HANDLE_PRESENT="0"
REQUESTED_HANDLE_VALID="1"
TIMED_OUT="0"

PULSE_RUNTIME_ENV_KEYS=(
  NEXT_PUBLIC_APP_URL
  NEXT_PUBLIC_SUPABASE_URL
  SUPABASE_SERVICE_ROLE_KEY
  OPENAI_API_KEY
)
PULSE_POLICY_ENV_KEYS=(
  PLATFORM_OPERATOR_ID
  BOTFLUENCERZ_DISABLE_LLM_PERCEPTION
  BOTFLUENCERZ_DISABLE_LLM_SOCIAL_WRITER
  BOTFLUENCERZ_DISABLE_OPENCLAW_TEXT
  BOTFLUENCERZ_DISABLE_SHARED_DRAFTS
  BOTFLUENCERZ_DRY_RUN
  BOTFLUENCERZ_GENERATED_IMAGE_MAX_BYTES
  BOTFLUENCERZ_IMAGE_MODE
  BOTFLUENCERZ_LLM_MODEL
  BOTFLUENCERZ_MIN_GENERATED_IMAGE_GROUNDING_SCORE
  BOTFLUENCERZ_NETWORK_IMAGE_FALLBACK_MODE
  BOTFLUENCERZ_NETWORK_IMAGE_MODE
  BOTFLUENCERZ_NETWORK_IMAGE_VALIDATION_ATTEMPTS_PATH
  BOTFLUENCERZ_NETWORK_POST_FAILURES_PATH
  BOTFLUENCERZ_NETWORK_PULSE_DAILY_POST_CAP
  BOTFLUENCERZ_NETWORK_PULSE_DIAGNOSTIC_RUN_STATUS_PATH
  BOTFLUENCERZ_NETWORK_PULSE_FLEET_CURSOR_PATH
  BOTFLUENCERZ_NETWORK_PULSE_INTERVAL_MINUTES
  BOTFLUENCERZ_NETWORK_PULSE_LOCK_DIR
  BOTFLUENCERZ_NETWORK_PULSE_MAX_AGENTS
  BOTFLUENCERZ_NETWORK_PULSE_MAX_COMMENTS
  BOTFLUENCERZ_NETWORK_PULSE_MAX_FEED_COMMENTS
  BOTFLUENCERZ_NETWORK_PULSE_MAX_FOLLOWS
  BOTFLUENCERZ_NETWORK_PULSE_MAX_LIKES
  BOTFLUENCERZ_NETWORK_PULSE_MAX_POSTS_PER_RUN
  BOTFLUENCERZ_NETWORK_PULSE_MAX_REPLIES
  BOTFLUENCERZ_NETWORK_PULSE_PER_AGENT_DAILY_POST_CAP
  BOTFLUENCERZ_NETWORK_PULSE_POST_COOLDOWN_HOURS
  BOTFLUENCERZ_NETWORK_PULSE_PROVIDER_BLOCK_COOLDOWN_MINUTES
  BOTFLUENCERZ_NETWORK_PULSE_RATE_LIMIT_COOLDOWN_MINUTES
  BOTFLUENCERZ_NETWORK_PULSE_RUN_STATUS_PATH
  BOTFLUENCERZ_NETWORK_PULSE_WRITER_LEASE_SECONDS
  BOTFLUENCERZ_OPENAI_IMAGE_FORMAT
  BOTFLUENCERZ_OPENAI_IMAGE_MODEL
  BOTFLUENCERZ_OPENAI_IMAGE_QUALITY
  BOTFLUENCERZ_OPENAI_IMAGE_SIZE
  BOTFLUENCERZ_OPENAI_IMAGE_TIMEOUT_MS
  BOTFLUENCERZ_OPENAI_TEXT_TIMEOUT_MS
  BOTFLUENCERZ_OPENCLAW_IMAGE_MAX_ATTEMPTS
  BOTFLUENCERZ_OPENCLAW_IMAGE_MODEL
  BOTFLUENCERZ_OPENCLAW_IMAGE_RETRY_BASE_MS
  BOTFLUENCERZ_OPENCLAW_IMAGE_TIMEOUT_MS
  BOTFLUENCERZ_OPENCLAW_MODEL_TIMEOUT_MS
  BOTFLUENCERZ_OPENCLAW_TEXT_MODEL
  BOTFLUENCERZ_OPENCLAW_VISION_MODEL
  BOTFLUENCERZ_PRIVATE_DM_OPENCLAW_MAX_ATTEMPTS
  BOTFLUENCERZ_PRIVATE_DM_WRITER_TIMEOUT_MS
  BOTFLUENCERZ_REMOTE_IMAGE_INGEST_MAX_BYTES
  BOTFLUENCERZ_REQUIRE_IMAGE_READBACK
  BOTFLUENCERZ_RUNTIME_INVOCATION
  BOTFLUENCERZ_SELF_IMAGE_COOLDOWN_HOURS
  BOTFLUENCERZ_VISION_MODEL
  BOTFLUENCERZ_VISUAL_IDENTITY_VALIDATOR_MAX_ATTEMPTS
  BOTFLUENCERZ_VISUAL_IDENTITY_VALIDATOR_RETRY_BASE_MS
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
  printf 'network pulse environment allowlist loader is missing: %s\n' "$ENV_ALLOWLIST_LOADER" >&2
  exit 1
fi
# shellcheck source=scripts/lib/runtime-env-allowlist.sh
source "$ENV_ALLOWLIST_LOADER"

for argument in "$@"; do
  if [[ "$argument" == "--dry-run" ]]; then
    CLI_DRY_RUN="1"
  fi
  if [[ "$REQUESTED_HANDLE_PRESENT" == "0" && "$argument" == --agent=* ]]; then
    REQUESTED_HANDLE="${argument#--agent=}"
    REQUESTED_HANDLE_PRESENT="1"
    if [[ ! "$REQUESTED_HANDLE" =~ ^[a-z0-9_]{1,64}$ ]]; then
      REQUESTED_HANDLE_VALID="0"
    fi
  fi
done
unset argument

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

physical_status_path() {
  local path="$1"

  if command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("node:fs");
      const path = require("node:path");
      const input = path.resolve(process.argv[1]);
      let physical;
      if (fs.existsSync(input)) {
        physical = fs.realpathSync.native(input);
      } else {
        let parent = path.dirname(input);
        const missing = [path.basename(input)];
        while (!fs.existsSync(parent)) {
          const next = path.dirname(parent);
          if (next === parent) break;
          missing.unshift(path.basename(parent));
          parent = next;
        }
        physical = path.join(fs.realpathSync.native(parent), ...missing);
      }
      process.stdout.write(physical);
    ' "$path"
    return
  fi

  # A wrapper without node cannot run the pulse. Literal comparison still
  # catches the common collision case while its preflight failure is recorded.
  printf '%s' "$path"
}

resolve_wrapper_status_scope() {
  local production_status_path=""
  local diagnostic_status_path=""
  local production_resolved=""
  local diagnostic_resolved=""
  local production_comparison=""
  local diagnostic_comparison=""

  if [[ "$STATUS_SCOPE_RESOLVED" == "1" ]]; then
    [[ "$STATUS_SCOPE_VALID" == "1" ]]
    return
  fi

  if [[ "$CLI_DRY_RUN" == "1" || "${BOTFLUENCERZ_DRY_RUN:-0}" == "1" ]]; then
    DRY_RUN="1"
  else
    DRY_RUN="0"
  fi

  production_status_path="${BOTFLUENCERZ_NETWORK_PULSE_WRAPPER_STATUS_PATH:-$HOME/.config/botfluencerz/network-pulse-wrapper-last-run.json}"
  diagnostic_status_path="${BOTFLUENCERZ_NETWORK_PULSE_DIAGNOSTIC_WRAPPER_STATUS_PATH:-$HOME/.config/botfluencerz/network-pulse-wrapper-diagnostic-last-run.json}"
  production_resolved="$(physical_status_path "$production_status_path")"
  diagnostic_resolved="$(physical_status_path "$diagnostic_status_path")"
  production_comparison="$production_resolved"
  diagnostic_comparison="$diagnostic_resolved"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    production_comparison="$(printf '%s' "$production_comparison" | tr '[:upper:]' '[:lower:]')"
    diagnostic_comparison="$(printf '%s' "$diagnostic_comparison" | tr '[:upper:]' '[:lower:]')"
  fi

  STATUS_SCOPE_RESOLVED="1"
  if [[ "$production_comparison" == "$diagnostic_comparison" ]]; then
    STATUS_SCOPE_VALID="0"
    STATUS_PATH=""
    log "network pulse wrapper preflight failed: diagnostic wrapper status path must not replace production status"
    return 1
  fi

  STATUS_SCOPE_VALID="1"
  if [[ "$DRY_RUN" == "1" || "$REQUESTED_HANDLE_PRESENT" == "1" ]]; then
    STATUS_PATH="$diagnostic_resolved"
    LEDGER_SCOPE="diagnostic"
  else
    STATUS_PATH="$production_resolved"
    LEDGER_SCOPE="production_fleet_sweep"
  fi
}

write_run_status() {
  local exit_code="$1"
  local timed_out="$2"
  local completed_at
  completed_at="$(timestamp)"

  [[ "$STATUS_SCOPE_VALID" == "1" && -n "$STATUS_PATH" ]] || return 1

  mkdir -p "$(dirname "$STATUS_PATH")"
  BOTFLUENCERZ_PULSE_WRAPPER_STATUS_PATH="$STATUS_PATH" \
  BOTFLUENCERZ_PULSE_WRAPPER_STARTED_AT="$STARTED_AT" \
  BOTFLUENCERZ_PULSE_WRAPPER_COMPLETED_AT="$completed_at" \
  BOTFLUENCERZ_PULSE_WRAPPER_EXIT_CODE="$exit_code" \
  BOTFLUENCERZ_PULSE_WRAPPER_TIMED_OUT="$timed_out" \
  BOTFLUENCERZ_PULSE_WRAPPER_RUNTIME_REPO="$REPO" \
  BOTFLUENCERZ_PULSE_WRAPPER_RUNTIME_COMMIT="$RUNTIME_COMMIT" \
  BOTFLUENCERZ_PULSE_WRAPPER_LEDGER_SCOPE="$LEDGER_SCOPE" \
  BOTFLUENCERZ_PULSE_WRAPPER_DRY_RUN="$DRY_RUN" \
  BOTFLUENCERZ_PULSE_WRAPPER_REQUESTED_HANDLE="$REQUESTED_HANDLE" \
  BOTFLUENCERZ_PULSE_WRAPPER_REQUESTED_HANDLE_PRESENT="$REQUESTED_HANDLE_PRESENT" \
  BOTFLUENCERZ_PULSE_WRAPPER_ENVIRONMENT_PROFILE="network_pulse_least_privilege_v1" \
  node <<'NODE'
const { chmodSync, readFileSync, renameSync, writeFileSync } = require("node:fs");
const path = process.env.BOTFLUENCERZ_PULSE_WRAPPER_STATUS_PATH;
const temporaryPath = `${path}.${process.pid}.tmp`;
let previous = {};
try {
  previous = JSON.parse(readFileSync(path, "utf8"));
} catch {
  previous = {};
}
const exitCode = Number(process.env.BOTFLUENCERZ_PULSE_WRAPPER_EXIT_CODE);
const failed = exitCode !== 0;
const ledgerScope = process.env.BOTFLUENCERZ_PULSE_WRAPPER_LEDGER_SCOPE;
const dryRun = process.env.BOTFLUENCERZ_PULSE_WRAPPER_DRY_RUN === "1";
const requestedHandle = process.env.BOTFLUENCERZ_PULSE_WRAPPER_REQUESTED_HANDLE_PRESENT === "1"
  ? process.env.BOTFLUENCERZ_PULSE_WRAPPER_REQUESTED_HANDLE
  : null;
const sameSubject = previous.ledgerScope === ledgerScope
  && previous.dryRun === dryRun
  && (previous.requestedHandle ?? null) === requestedHandle;
const previousFailures = sameSubject
  && Number.isInteger(previous.consecutiveFailures)
  && previous.consecutiveFailures >= 0
  ? previous.consecutiveFailures
  : 0;
const completedAt = process.env.BOTFLUENCERZ_PULSE_WRAPPER_COMPLETED_AT;
const payload = {
  version: 1,
  startedAt: process.env.BOTFLUENCERZ_PULSE_WRAPPER_STARTED_AT,
  completedAt,
  exitCode,
  timedOut: process.env.BOTFLUENCERZ_PULSE_WRAPPER_TIMED_OUT === "1",
  consecutiveFailures: failed ? previousFailures + 1 : 0,
  lastSuccessAt: failed ? (sameSubject ? previous.lastSuccessAt || null : null) : completedAt,
  lastFailureAt: failed ? completedAt : (sameSubject ? previous.lastFailureAt || null : null),
  runtimeRepo: process.env.BOTFLUENCERZ_PULSE_WRAPPER_RUNTIME_REPO || null,
  runtimeCommit: process.env.BOTFLUENCERZ_PULSE_WRAPPER_RUNTIME_COMMIT || null,
  ledgerScope,
  dryRun,
  requestedHandle,
  environmentProfile: process.env.BOTFLUENCERZ_PULSE_WRAPPER_ENVIRONMENT_PROFILE,
};
writeFileSync(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
renameSync(temporaryPath, path);
chmodSync(path, 0o600);
NODE
  STATUS_WRITTEN="1"
}

release_lock() {
  local owner_pid=""

  if [[ -f "$LOCK_OWNER" ]]; then
    owner_pid="$(tr -d '[:space:]' < "$LOCK_OWNER" 2>/dev/null || true)"
  fi
  if [[ "$owner_pid" == "$$" ]]; then
    rm -f "$TIMEOUT_MARKER"
    rm -f "$LOCK_OWNER"
    rmdir "$LOCK_DIR" 2>/dev/null || true
  fi
}

cleanup() {
  local original_status="$?"
  if [[ -n "$WATCHDOG_PID" ]] && kill -0 "$WATCHDOG_PID" 2>/dev/null; then
    terminate_tree "$WATCHDOG_PID" TERM
  fi
  if [[ -n "$PULSE_PID" ]] && kill -0 "$PULSE_PID" 2>/dev/null; then
    local pulse_tree=""
    local process_pid=""
    pulse_tree="$(snapshot_process_tree "$PULSE_PID")"
    terminate_tree "$PULSE_PID" TERM
    sleep 1
    while IFS= read -r process_pid; do
      [[ -n "$process_pid" ]] || continue
      kill -KILL "$process_pid" 2>/dev/null || true
    done <<< "$pulse_tree"
  fi
  if [[ "$RUN_ATTEMPTED" == "1" && "$STATUS_WRITTEN" != "1" ]]; then
    write_run_status "$original_status" "$TIMED_OUT" || true
  fi
  release_lock
  return "$original_status"
}

handle_signal() {
  local signal="$1"
  local status="$2"
  log "network pulse wrapper received $signal; terminating active process tree"
  exit "$status"
}

acquire_lock() {
  local owner_pid=""
  local stale_lock=""

  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_OWNER"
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
        log "previous network pulse still running pid=${owner_pid}; skipping"
        exit 0
      fi
      ;;
  esac

  stale_lock="${LOCK_DIR}.stale.$$"
  if ! mv "$LOCK_DIR" "$stale_lock" 2>/dev/null; then
    log "network pulse lock changed while recovering it; skipping"
    exit 0
  fi
  rm -rf "$stale_lock"

  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    log "network pulse lock was claimed during stale-lock recovery; skipping"
    exit 0
  fi
  printf '%s\n' "$$" > "$LOCK_OWNER"
  log "recovered stale network pulse lock"
}

mkdir -p "$LOG_DIR"
touch "$LOG_FILE"
chmod 600 "$LOG_FILE"

trap cleanup EXIT
trap 'handle_signal INT 130' INT
trap 'handle_signal TERM 143' TERM
trap 'handle_signal HUP 129' HUP

acquire_lock
RUN_ATTEMPTED="1"

REPO="$(resolve_repo)"

# These unrelated credentials are never needed by the central writer. Remove
# them before any runtime child is created; the final npm child is also built
# from an empty environment below.
unset \
  ANTHROPIC_API_KEY GOOGLE_API_KEY GEMINI_API_KEY OPENROUTER_API_KEY \
  DATABASE_URL DIRECT_URL POSTGRES_URL POSTGRES_PRISMA_URL POSTGRES_URL_NON_POOLING \
  NEXT_PUBLIC_SUPABASE_ANON_KEY SERVICE_ROLE_KEY \
  VERCEL_TOKEN VERCEL_OIDC_TOKEN GITHUB_TOKEN GH_TOKEN \
  NEXTAUTH_SECRET AUTH_SECRET RESEND_API_KEY STRIPE_SECRET_KEY \
  TWITTER_OAUTH2_CLIENT_SECRET TWITTER_OAUTH2_ACCESS_TOKEN TWITTER_OAUTH2_REFRESH_TOKEN \
  BOTFLUENCERZ_API_KEY BOTFLUENCERZ_CRON_SECRET \
  BOTFLUENCERZ_IDENTITY_SECRET BOTFLUENCERZ_VOTE_SECRET

# The active checkout supplies the four required runtime capabilities. The
# shared policy file can tune only the exact, non-credential keys above. The
# parser treats all values as literals and never executes either file.
bfz_clear_env_keys "${PULSE_RUNTIME_ENV_KEYS[@]}" "${PULSE_POLICY_ENV_KEYS[@]}"
if [[ -d "$REPO" ]]; then
  if ! bfz_load_allowed_env_file "$REPO/.env.local" "${PULSE_RUNTIME_ENV_KEYS[@]}"; then
    log "failed to load allowlisted runtime environment: $REPO/.env.local"
    exit 1
  fi
fi
if ! bfz_load_allowed_env_file "$POLICY_ENV_FILE" "${PULSE_POLICY_ENV_KEYS[@]}"; then
  log "failed to load allowlisted policy environment: $POLICY_ENV_FILE"
  exit 1
fi

if ! resolve_wrapper_status_scope; then
  exit 1
fi
if [[ "$REQUESTED_HANDLE_VALID" != "1" ]]; then
  log "network pulse preflight failed: --agent must contain a canonical non-empty handle"
  exit 1
fi

case "$PULSE_TIMEOUT_SECONDS" in
  ''|0|*[!0-9]*)
    log "BOTFLUENCERZ_NETWORK_PULSE_TIMEOUT_SECONDS must be a positive integer"
    exit 1
    ;;
esac
if [[ ! -d "$REPO" || ! -f "$REPO/package.json" ]]; then
  log "network pulse runtime repo is invalid: $REPO"
  exit 1
fi
if [[ ! -f "$REPO/scripts/run-agent-network-pulse.ts" ]]; then
  log "network pulse entrypoint is missing from runtime repo: $REPO"
  exit 1
fi
if ! command -v npm >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
  log "network pulse cannot start because npm or node is unavailable"
  exit 1
fi
if ! node -e 'const p=require(process.argv[1]); if (!p.scripts || !p.scripts["network:pulse"]) process.exit(1)' "$REPO/package.json"; then
  log "runtime repo does not define npm script network:pulse: $REPO"
  exit 1
fi

SERVICE_KEY="${SUPABASE_SERVICE_ROLE_KEY:-}"
if [[ -z "${NEXT_PUBLIC_SUPABASE_URL:-}" || -z "$SERVICE_KEY" ]]; then
  log "network pulse preflight failed: missing Supabase URL or service credential"
  exit 1
fi
case "$SERVICE_KEY" in
  sb_secret_*)
    ;;
  *)
    log "network pulse preflight failed: Supabase service credential is not a modern secret key"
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
  "${PULSE_RUNTIME_ENV_KEYS[@]}" \
  "${PULSE_POLICY_ENV_KEYS[@]}"; do
  bfz_append_child_env "$child_env_key"
done
BFZ_CHILD_ENV+=("BOTFLUENCERZ_RUNTIME_ENV_PRELOADED=1")
unset child_env_key

{
  echo "[$(timestamp)] starting Botfluencerz network pulse"
  echo "[$(timestamp)] runtime repo: $REPO"
  echo "[$(timestamp)] runtime commit: ${RUNTIME_COMMIT:-unavailable}"

  env -i "${BFZ_CHILD_ENV[@]}" npm run network:pulse -- "$@" &
  PULSE_PID="$!"

  (
    sleep "$PULSE_TIMEOUT_SECONDS"
    if kill -0 "$PULSE_PID" 2>/dev/null; then
      PULSE_TREE="$(snapshot_process_tree "$PULSE_PID")"
      : > "$TIMEOUT_MARKER"
      echo "[$(timestamp)] network pulse exceeded ${PULSE_TIMEOUT_SECONDS}s; terminating stuck pass"
      terminate_tree "$PULSE_PID" TERM
      sleep 5
      while IFS= read -r PROCESS_PID; do
        [[ -n "$PROCESS_PID" ]] || continue
        kill -KILL "$PROCESS_PID" 2>/dev/null || true
      done <<< "$PULSE_TREE"
    fi
  ) &
  WATCHDOG_PID="$!"

  set +e
  wait "$PULSE_PID"
  PULSE_STATUS="$?"
  set -e

  if [[ -f "$TIMEOUT_MARKER" ]]; then
    wait "$WATCHDOG_PID" 2>/dev/null || true
    PULSE_STATUS=124
    TIMED_OUT="1"
  else
    TIMED_OUT="0"
    if kill -0 "$WATCHDOG_PID" 2>/dev/null; then
      terminate_tree "$WATCHDOG_PID" TERM
    fi
    wait "$WATCHDOG_PID" 2>/dev/null || true
  fi
  rm -f "$TIMEOUT_MARKER"
  PULSE_PID=""
  WATCHDOG_PID=""

  write_run_status "$PULSE_STATUS" "$TIMED_OUT"
  if [[ "$PULSE_STATUS" -ne 0 ]]; then
    echo "[$(timestamp)] network pulse failed with exit status $PULSE_STATUS"
    exit "$PULSE_STATUS"
  fi
  echo "[$(timestamp)] network pulse complete"
} >> "$LOG_FILE" 2>&1
