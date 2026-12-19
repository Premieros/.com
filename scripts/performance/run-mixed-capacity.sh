#!/usr/bin/env bash
# Creates and deletes a fresh, synthetic PostgreSQL instance. No external target accepted.
set -euo pipefail
if (( $# )); then echo "This runner does not accept database URLs or arguments." >&2; exit 2; fi
cd "$(dirname "$0")/../.."
for bin in initdb pg_ctl postgres node; do command -v "$bin" >/dev/null; done
dir="$(mktemp -d)"
started=0
cleanup() {
  if [[ "$started" == 1 ]] && ! pg_ctl -D "$dir/db" -m immediate -w stop >&2; then
    echo "Failed to stop temporary PostgreSQL; preserving its directory: $dir" >&2
    return 1
  fi
  rm -rf -- "$dir"
}
trap cleanup EXIT
local_password="$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("hex"))')"
printf '%s\n' "$local_password" > "$dir/pw"
initdb -D "$dir/db" -U postgres -A scram-sha-256 --pwfile="$dir/pw" > "$dir/setup.log" 2>&1 || { cat "$dir/setup.log" >&2; exit 1; }
rm -- "$dir/pw"
pg_ctl -D "$dir/db" -l "$dir/postgres.log" -o "-h 127.0.0.1 -k '' -p 56478 -c max_connections=48 -c dynamic_shared_memory_type=mmap" -w start >&2 || { cat "$dir/postgres.log" >&2; exit 1; }
started=1
export SUPABASE_DB_URL="postgresql://postgres:${local_password}@127.0.0.1:56478/postgres"
export CI=true PREMIER_ISOLATED_CAPACITY=1
for stage in auth migrations subscription; do
  case "$stage" in
    auth) args=(--file supabase/ci/stub_auth.sql);;
    migrations) args=(--dir supabase/migrations --ci-replay);;
    subscription) args=(--file supabase/ci/disable_subscription_guard.sql);;
  esac
  node scripts/db/apply-migration.js "${args[@]}" >> "$dir/setup.log" 2>&1 || { tail -50 "$dir/setup.log" >&2; exit 1; }
done
node_modules/.bin/vitest run --config vitest.integration.config.ts --disableConsoleIntercept tests/integration/local-mixed-capacity.test.ts
