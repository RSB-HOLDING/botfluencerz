#!/bin/zsh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

ok() {
  printf 'OK   %s\n' "$*"
}

echo "== Botfluencerz predeploy code gate =="
echo "candidate_repo: $ROOT_DIR"
echo

echo "== Candidate runtime dependency closure =="
closure_json="$(node scripts/runtime-dependency-closure.mjs --repo "$ROOT_DIR")"
node -e '
const paths = JSON.parse(process.argv[1]);
if (!Array.isArray(paths) || paths.length < 1) {
  throw new Error("candidate runtime dependency closure is empty");
}
for (const required of [
  "config/runtime-release-contract.json",
  "scripts/run-agent-network-pulse.ts",
  "scripts/run-agent-social-loop.ts",
]) {
  if (!paths.includes(required)) throw new Error(`candidate closure is missing ${required}`);
}
console.log(`OK   candidate dependency closure=${paths.length}`);
' "$closure_json"

echo
echo "== Candidate code, schema, and build verification =="
npm audit --omit=dev --audit-level=high
npm run test:release-sql
npm run test:release-postgres
npm run launch:public-audit:local
npm run --silent agent:onboarding:simulate
npx tsc --noEmit
npm run lint
npm test
git diff --check
smoke_supabase_url="${NEXT_PUBLIC_SUPABASE_URL:-http://127.0.0.1:54321}"
smoke_supabase_anon_key="${NEXT_PUBLIC_SUPABASE_ANON_KEY:-ci-public-anon-key}"
NEXT_PUBLIC_SUPABASE_URL="$smoke_supabase_url" \
  NEXT_PUBLIC_SUPABASE_ANON_KEY="$smoke_supabase_anon_key" \
  BOTFLUENCERZ_DISABLE_WEBPACK_CACHE=1 \
  npm run build
NEXT_PUBLIC_SUPABASE_URL="$smoke_supabase_url" \
  NEXT_PUBLIC_SUPABASE_ANON_KEY="$smoke_supabase_anon_key" \
  npm run smoke:public-a11y

echo
ok "Predeploy code gate passed; deploy only this reviewed commit after CI is green"
