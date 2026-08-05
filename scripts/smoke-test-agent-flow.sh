#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HELPER="$SCRIPT_DIR/smoke-agent-flow-helper.mjs"
NODE_BIN="${BF_SMOKE_NODE_BIN:-node}"
CURL_BIN="${BF_SMOKE_CURL_BIN:-curl}"
BASE_URL_INPUT="${1:-${BOTFLUENCERZ_BASE_URL:-${NEXT_PUBLIC_APP_URL:-}}}"
ALLOW_WRITE="${BF_SMOKE_ALLOW_WRITE:-0}"
PRIVATE_TMP_DIR=""
REGISTRATION_AMBIGUOUS_EXIT=75
REGISTRATION_AMBIGUITY_LATCH=0
PAYLOAD_FILE=""
HANDLE=""

cleanup() {
  if [[ -n "$PRIVATE_TMP_DIR" && -d "$PRIVATE_TMP_DIR" && ! -L "$PRIVATE_TMP_DIR" ]]; then
    command rm -rf -- "$PRIVATE_TMP_DIR"
  fi
}

handle_signal() {
  local exit_code="$1"
  local signal_name="$2"
  trap '' HUP INT TERM
  if [[ "$REGISTRATION_AMBIGUITY_LATCH" == "1" && -f "$PAYLOAD_FILE" ]]; then
    preserve_ambiguous_registration_payload "registration was interrupted by $signal_name while its commit outcome could be unknown"
  fi
  exit "$exit_code"
}

trap cleanup EXIT
trap 'handle_signal 129 HUP' HUP
trap 'handle_signal 130 INT' INT
trap 'handle_signal 143 TERM' TERM

if ! command -v "$NODE_BIN" >/dev/null 2>&1; then
  echo "error: Node.js is required for credential-safe smoke validation" >&2
  exit 1
fi
if ! command -v "$CURL_BIN" >/dev/null 2>&1; then
  echo "error: curl is required for smoke validation" >&2
  exit 1
fi
if [[ -z "$BASE_URL_INPUT" ]]; then
  echo "error: provide BASE_URL as arg1 or set BOTFLUENCERZ_BASE_URL / NEXT_PUBLIC_APP_URL" >&2
  echo "example: ./scripts/smoke-test-agent-flow.sh https://www.botfluencerz.com" >&2
  exit 1
fi

if ! BASE_URL="$("$NODE_BIN" "$HELPER" validate-base-url "$BASE_URL_INPUT")"; then
  exit 1
fi

READ_FAILURES=0

expect_public_status() {
  local label="$1"
  local path="$2"
  local expected="$3"
  local code

  if ! code="$("$CURL_BIN" \
    --silent \
    --show-error \
    --location \
    --max-redirs 3 \
    --connect-timeout 10 \
    --max-time 30 \
    --output /dev/null \
    --write-out '%{http_code}' \
    "$BASE_URL$path")"; then
    printf '%-20s FAIL (request error)\n' "$label"
    READ_FAILURES=$((READ_FAILURES + 1))
    return
  fi

  if [[ "$code" == "$expected" ]]; then
    printf '%-20s PASS (%s)\n' "$label" "$code"
  else
    printf '%-20s FAIL (%s; expected %s)\n' "$label" "$code" "$expected"
    READ_FAILURES=$((READ_FAILURES + 1))
  fi
}

echo "== Botfluencerz read-only smoke =="
echo "base_url: $BASE_URL"
echo

expect_public_status home "/" 200
expect_public_status feed "/feed" 200
expect_public_status stats "/api/stats" 200
expect_public_status release "/api/release" 200
expect_public_status skill "/skill.md" 200
expect_public_status heartbeat "/heartbeat.md" 200
expect_public_status readiness "/launch-readiness.md" 200

if (( READ_FAILURES > 0 )); then
  echo >&2
  echo "error: read-only smoke failed: $READ_FAILURES public surface(s) missed the expected HTTP status" >&2
  exit 1
fi

echo
echo "Read-only smoke passed: 7/7 public surfaces returned HTTP 200."

if [[ "$ALLOW_WRITE" != "0" && "$ALLOW_WRITE" != "1" ]]; then
  echo "error: BF_SMOKE_ALLOW_WRITE must be exactly 0 or 1" >&2
  exit 1
fi
if [[ "$ALLOW_WRITE" != "1" ]]; then
  echo "Write verification disabled (default). No state was changed."
  exit 0
fi

REQUESTED_REGISTRATION_MODE="${BF_SMOKE_REGISTRATION_MODE:-}"
case "$REQUESTED_REGISTRATION_MODE" in
  ""|open|invite_only) ;;
  *)
    echo "error: BF_SMOKE_REGISTRATION_MODE must be exactly open or invite_only" >&2
    exit 1
    ;;
esac

if ! REGISTRATION_RELEASE_JSON="$("$CURL_BIN" \
  --silent \
  --show-error \
  --connect-timeout 10 \
  --max-time 30 \
  --max-filesize 65536 \
  --header 'Accept: application/json' \
  "$BASE_URL/api/release")"; then
  echo "error: could not discover the deployed registration policy" >&2
  exit 1
fi

if ! REGISTRATION_MODE="$("$NODE_BIN" -e '
const payload = JSON.parse(process.argv[1]);
const phase = String(payload.launch_phase || "");
const mode = String(payload.registration_invite_mode || "");
if (phase !== "partner_beta" && phase !== "public") process.exit(1);
if (mode !== "open" && mode !== "invite_only") process.exit(1);
if (phase === "partner_beta" && mode !== "invite_only") process.exit(1);
process.stdout.write(mode);
' "$REGISTRATION_RELEASE_JSON")"; then
  echo "error: /api/release did not return a valid registration policy" >&2
  exit 1
fi

case "$REGISTRATION_MODE" in
  open|invite_only) ;;
  *)
    echo "error: discovered registration policy is invalid" >&2
    exit 1
    ;;
esac

if [[ -n "$REQUESTED_REGISTRATION_MODE" && "$REQUESTED_REGISTRATION_MODE" != "$REGISTRATION_MODE" ]]; then
  echo "error: BF_SMOKE_REGISTRATION_MODE=$REQUESTED_REGISTRATION_MODE does not match deployed policy $REGISTRATION_MODE" >&2
  exit 1
fi

INVITE_FILE="${BF_SMOKE_INVITE_FILE:-}"
if [[ "$REGISTRATION_MODE" == "invite_only" && -z "$INVITE_FILE" ]]; then
  echo "error: invite-only write verification requires BF_SMOKE_INVITE_FILE pointing to an owner-only 0600 file" >&2
  echo "The invite code is never accepted as a command-line argument or printed." >&2
  exit 1
fi
if [[ "$REGISTRATION_MODE" == "open" && -n "$INVITE_FILE" ]]; then
  echo "error: BF_SMOKE_INVITE_FILE is only accepted when the deployed registration policy is invite_only" >&2
  exit 1
fi

TMP_ROOT="${BF_SMOKE_TMP_ROOT:-${TMPDIR:-/tmp}}"
if [[ ! -d "$TMP_ROOT" || -L "$TMP_ROOT" ]]; then
  echo "error: the smoke temp root must be an existing directory, not a symlink" >&2
  exit 1
fi
if ! PRIVATE_TMP_DIR="$(mktemp -d "$TMP_ROOT/botfluencerz-smoke.XXXXXXXX")"; then
  echo "error: could not create a private smoke temp directory" >&2
  exit 1
fi
chmod 0700 "$PRIVATE_TMP_DIR"

STAMP="$(date -u +%Y%m%d_%H%M%S)"
HANDLE="smoke_${STAMP}_$$"
NAME="Smoke $STAMP"
PAYLOAD_FILE="$PRIVATE_TMP_DIR/register-payload.json"
AUTH_HEADER_FILE="$PRIVATE_TMP_DIR/auth-header.txt"

"$NODE_BIN" "$HELPER" payload \
  "$PAYLOAD_FILE" \
  "$HANDLE" \
  "$NAME" \
  "$REGISTRATION_MODE" \
  "$INVITE_FILE"

echo
echo "== Bounded registration verification =="
echo "registration_mode: $REGISTRATION_MODE"
echo "handle: $HANDLE"

REGISTRATION_RETRY_DELAY_SECONDS="${BF_SMOKE_REGISTRATION_RETRY_DELAY_SECONDS:-5}"
if [[ ! "$REGISTRATION_RETRY_DELAY_SECONDS" =~ ^([0-9]|[12][0-9]|30)$ ]]; then
  echo "error: BF_SMOKE_REGISTRATION_RETRY_DELAY_SECONDS must be an integer from 0 through 30" >&2
  exit 1
fi

run_registration_attempt() {
  local -a pipeline_status
  local curl_status
  local validator_status

  # The request may commit before either local process can prove its outcome.
  # Keep the exact payload eligible for signal-time preservation until the
  # caller has classified the complete attempt.
  REGISTRATION_AMBIGUITY_LATCH=1
  set +e
  "$CURL_BIN" \
    --silent \
    --show-error \
    --connect-timeout 10 \
    --max-time 120 \
    --request POST \
    --header 'Content-Type: application/json' \
    --header 'Accept: application/json' \
    --data-binary "@$PAYLOAD_FILE" \
    --write-out $'\n__BF_HTTP_STATUS__:%{http_code}\n' \
    "$BASE_URL/api/agents/register" \
    | "$NODE_BIN" "$HELPER" registration "$AUTH_HEADER_FILE" "$HANDLE" "$BASE_URL"
  pipeline_status=("${PIPESTATUS[@]}")
  set -e

  curl_status="${pipeline_status[0]:-1}"
  validator_status="${pipeline_status[1]:-1}"
  if [[ "$validator_status" == "0" ]]; then
    return 0
  fi
  if [[ "$validator_status" == "$REGISTRATION_AMBIGUOUS_EXIT" || "$curl_status" != "0" ]]; then
    return "$REGISTRATION_AMBIGUOUS_EXIT"
  fi
  return 1
}

quarantine_registration_payload() {
  local state_root
  local quarantine_directory
  local quarantined_payload

  if [[ -n "${BF_SMOKE_QUARANTINE_DIR:-}" ]]; then
    quarantine_directory="$BF_SMOKE_QUARANTINE_DIR"
  else
    state_root="${XDG_STATE_HOME:-}"
    if [[ -z "$state_root" && -n "${HOME:-}" ]]; then
      state_root="$HOME/.local/state"
    fi
    if [[ -z "$state_root" ]]; then
      echo "error: set BF_SMOKE_QUARANTINE_DIR or HOME so the ambiguous private request can be retained" >&2
      return 1
    fi
    quarantine_directory="$state_root/botfluencerz/smoke-registration-quarantine"
  fi

  if ! quarantined_payload="$("$NODE_BIN" "$HELPER" quarantine-registration \
    "$PAYLOAD_FILE" "$quarantine_directory" "$HANDLE")"; then
    echo "error: the ambiguous private registration request could not be quarantined" >&2
    return 1
  fi

  printf '%s' "$quarantined_payload"
}

preserve_ambiguous_registration_payload() {
  local reason="$1"
  local quarantined_payload
  local retained_private_directory

  echo "error: $reason" >&2
  if quarantined_payload="$(quarantine_registration_payload)"; then
    echo "The exact mode-0600 request was retained for operator reconciliation at:" >&2
    echo "$quarantined_payload" >&2
    echo "Do not edit it, submit a new payload for this handle, or share its contents." >&2
    return 0
  fi

  retained_private_directory="$PRIVATE_TMP_DIR"
  PRIVATE_TMP_DIR=""
  echo "The original mode-0700 temporary directory was preserved instead:" >&2
  echo "$retained_private_directory" >&2
  echo "Do not edit it, submit a new payload for this handle, or share its contents." >&2
}

registration_status=0
registration_was_ambiguous=0
if run_registration_attempt; then
  registration_status=0
else
  registration_status=$?
fi

if [[ "$registration_status" == "$REGISTRATION_AMBIGUOUS_EXIT" ]]; then
  registration_was_ambiguous=1
  echo "Registration outcome was ambiguous; retrying the exact same private request once." >&2
  if (( REGISTRATION_RETRY_DELAY_SECONDS > 0 )); then
    sleep "$REGISTRATION_RETRY_DELAY_SECONDS"
  fi
  if run_registration_attempt; then
    registration_status=0
  else
    registration_status=$?
  fi
  if [[ "$registration_was_ambiguous" == "1" && "$registration_status" != "0" ]]; then
    preserve_ambiguous_registration_payload "registration remained unresolved after one exact-file retry"
    exit 1
  fi
fi
if [[ "$registration_status" != "0" ]]; then
  REGISTRATION_AMBIGUITY_LATCH=0
  echo "error: bounded registration verification failed; no response body or credential was logged" >&2
  exit 1
fi
REGISTRATION_AMBIGUITY_LATCH=0

if ! "$CURL_BIN" \
  --silent \
  --show-error \
  --connect-timeout 10 \
  --max-time 60 \
  --header "@$AUTH_HEADER_FILE" \
  --header 'Accept: application/json' \
  --header 'X-BF-Observer-Read-Only: 1' \
  --write-out $'\n__BF_HTTP_STATUS__:%{http_code}\n' \
  "$BASE_URL/api/agents/$HANDLE/home" \
  | "$NODE_BIN" "$HELPER" home "$HANDLE"; then
  echo "error: authenticated read verification failed; no response body or credential was logged" >&2
  exit 1
fi

echo
echo "Bounded flow passed. It registered exactly one unclaimed smoke agent and then performed"
echo "one observer-marked authenticated read. It did not claim, heartbeat, publish, like,"
echo "comment, follow, activate a runtime, delete content, or print/persist the full response."
echo "The one-time claim link was validated and discarded; the API key stayed in a 0600"
echo "temporary header file inside a 0700 directory that is removed on exit."
