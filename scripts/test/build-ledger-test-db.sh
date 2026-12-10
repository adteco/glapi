#!/usr/bin/env bash
#
# Build a disposable Postgres database for the real-database ledger tests.
#
#   LEDGER_TEST_ADMIN_URL   connection to an existing database on a local or CI
#                           server, used only to drop and create the test
#                           database (default postgresql://localhost:5432/postgres)
#   LEDGER_TEST_DATABASE    name to create (default glapi_ledger_test); must end
#                           in _test
#
# Prints the test database URL on the last line.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ADMIN_URL="${LEDGER_TEST_ADMIN_URL:-postgresql://localhost:5432/postgres}"
DATABASE_NAME="${LEDGER_TEST_DATABASE:-glapi_ledger_test}"

if [[ ! "$DATABASE_NAME" =~ ^[a-z0-9_]+_test$ ]]; then
  echo "Refusing: LEDGER_TEST_DATABASE must match ^[a-z0-9_]+_test$ (got '$DATABASE_NAME')" >&2
  exit 1
fi

host="$(psql "$ADMIN_URL" -X -Atc "select coalesce(host(inet_server_addr()), 'local')")"
case "$host" in
  local | 127.0.0.1 | ::1 | 172.* | 10.*) ;;
  *)
    if [[ "${LEDGER_TEST_ALLOW_REMOTE:-false}" != "true" ]]; then
      echo "Refusing: server address '$host' is not local. Set LEDGER_TEST_ALLOW_REMOTE=true to override." >&2
      exit 1
    fi
    ;;
esac

TEST_URL="${ADMIN_URL%/*}/${DATABASE_NAME}"

psql "$ADMIN_URL" -X -q -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS ${DATABASE_NAME}" \
  -c "CREATE DATABASE ${DATABASE_NAME}"

# Current table definitions only (see drizzle.clean.config.ts).
(
  cd "${REPO_ROOT}/packages/database"
  output="$(DATABASE_URL="$TEST_URL" pnpm exec drizzle-kit push --force --config drizzle.clean.config.ts 2>&1)"
  if ! grep -Eq 'Changes applied|No changes detected' <<<"$output"; then
    printf '%s\n' "$output" >&2
    echo "Schema push did not report success." >&2
    exit 1
  fi
)

# The ledger migration must also apply cleanly on top of the pushed schema.
if ! migration_output="$(psql "$TEST_URL" -X -q --single-transaction -v ON_ERROR_STOP=1 \
  -f "${REPO_ROOT}/packages/database/drizzle/0087_ledger_posting_foundation.sql" 2>&1)"; then
  printf '%s\n' "$migration_output" >&2
  echo "Ledger migration failed on the pushed schema." >&2
  exit 1
fi

echo "$TEST_URL"
