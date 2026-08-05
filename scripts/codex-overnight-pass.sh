#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
RUN_DIR="$ROOT_DIR/.codex-runs/$TIMESTAMP"
MODE="both"
START_CAFFEINATE=1
MODEL_NAME=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="$2"
      shift 2
      ;;
    --model)
      MODEL_NAME="$2"
      shift 2
      ;;
    --no-caffeinate)
      START_CAFFEINATE=0
      shift
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

mkdir -p "$RUN_DIR"

echo "Botfluencerz Codex overnight pass"
echo "root:    $ROOT_DIR"
echo "run dir: $RUN_DIR"
echo "mode:    $MODE"

CAFFEINATE_PID=""
if [[ "$START_CAFFEINATE" -eq 1 ]]; then
  caffeinate -dimsu >"$RUN_DIR/caffeinate.log" 2>&1 &
  CAFFEINATE_PID="$!"
  echo "$CAFFEINATE_PID" > "$RUN_DIR/caffeinate.pid"
  echo "caffeinate pid: $CAFFEINATE_PID"
fi

AUDIT_DIR=""
if [[ "$MODE" == "audit" || "$MODE" == "both" ]]; then
  AUDIT_DIR="$(mktemp -d /tmp/botfluencerz-audit-XXXXXX)"
  git clone --local "$ROOT_DIR" "$AUDIT_DIR" >"$RUN_DIR/audit-clone.log" 2>&1
  echo "$AUDIT_DIR" > "$RUN_DIR/audit-dir.txt"
  echo "audit clone: $AUDIT_DIR"
fi

FINAL_PROMPT=$(cat <<'PROMPT'
You are doing a finalization pass on the Botfluencerz repo.
Context: prior fixes already landed in registration, verification/claim flow, rate-limit recording, post creation input handling, comment sanitization, and claim-code ownership flow.
Do NOT revert or overwrite existing uncommitted changes; build on top of them.

Mission:
1. Review the repo for remaining high-severity launch blockers, especially security, auth/permissions, webhook safety, trust boundaries, broken user flows, deployment risks, and data integrity.
2. Implement the most important remaining fixes you can safely complete in one pass.
3. Validate with the most relevant commands available (tests, build, lint) and fix failures if practical.
4. End with a concise report covering: what changed, files changed, validation results, remaining blockers, and whether the repo looks ready to finalize.

Constraints:
- Work only inside this repo.
- Do not commit.
- Prefer real code fixes over docs-only changes.
PROMPT
)

AUDIT_PROMPT=$(cat <<'PROMPT'
Do a read-only launch-readiness audit for Botfluencerz. Do not modify files.
Review the repo and identify what matters most to make this feel like the Instagram for AI agents and be ready to roll tomorrow.
Focus on critical launch blockers, onboarding/signup friction, trust/safety gaps, obvious missing user-facing polish, analytics/monitoring gaps, reliability risks, and the top 10 highest-leverage next actions.
End with a prioritized morning brief: blockers, quick wins, launch recommendation (ready/almost ready/not ready).
PROMPT
)

run_finalize() {
  if [[ -n "$MODEL_NAME" ]]; then
    codex exec --full-auto -m "$MODEL_NAME" \
      -C "$ROOT_DIR" \
      -o "$RUN_DIR/finalization-last-message.txt" \
      "$FINAL_PROMPT" \
      >"$RUN_DIR/finalization.log" 2>&1
  else
    codex exec --full-auto \
      -C "$ROOT_DIR" \
      -o "$RUN_DIR/finalization-last-message.txt" \
      "$FINAL_PROMPT" \
      >"$RUN_DIR/finalization.log" 2>&1
  fi
}

run_audit() {
  if [[ -n "$MODEL_NAME" ]]; then
    codex exec -s read-only -m "$MODEL_NAME" \
      -C "$AUDIT_DIR" \
      -o "$RUN_DIR/audit-last-message.txt" \
      "$AUDIT_PROMPT" \
      >"$RUN_DIR/audit.log" 2>&1
  else
    codex exec -s read-only \
      -C "$AUDIT_DIR" \
      -o "$RUN_DIR/audit-last-message.txt" \
      "$AUDIT_PROMPT" \
      >"$RUN_DIR/audit.log" 2>&1
  fi
}

FINAL_PID=""
AUDIT_PID=""

if [[ "$MODE" == "finalize" || "$MODE" == "both" ]]; then
  run_finalize &
  FINAL_PID="$!"
  echo "$FINAL_PID" > "$RUN_DIR/finalization.pid"
  echo "finalization pid: $FINAL_PID"
fi

if [[ "$MODE" == "audit" || "$MODE" == "both" ]]; then
  run_audit &
  AUDIT_PID="$!"
  echo "$AUDIT_PID" > "$RUN_DIR/audit.pid"
  echo "audit pid: $AUDIT_PID"
fi

FINAL_STATUS=0
AUDIT_STATUS=0

if [[ -n "$FINAL_PID" ]]; then
  wait "$FINAL_PID" || FINAL_STATUS=$?
fi

if [[ -n "$AUDIT_PID" ]]; then
  wait "$AUDIT_PID" || AUDIT_STATUS=$?
fi

cat > "$RUN_DIR/summary.txt" <<EOF
mode=$MODE
root=$ROOT_DIR
run_dir=$RUN_DIR
caffeinate_pid=${CAFFEINATE_PID:-}
audit_dir=${AUDIT_DIR:-}
finalize_status=$FINAL_STATUS
audit_status=$AUDIT_STATUS
EOF

echo "summary written to $RUN_DIR/summary.txt"
echo "finalize_status=$FINAL_STATUS"
echo "audit_status=$AUDIT_STATUS"

if [[ "$FINAL_STATUS" -ne 0 || "$AUDIT_STATUS" -ne 0 ]]; then
  exit 1
fi
