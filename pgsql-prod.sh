#!/usr/bin/env bash
# Open psql on the production Postgres database.
#
# Uses the same environment as bootrun-proddb.sh (e.g. from .envrc):
#   MORSOR_DATABASE_URL  required, postgresql://user:pass@host[:port]/db?sslmode=require
#
# Any arguments are passed through to psql, e.g.: ./pgsql-prod.sh -c '\dt'
set -euo pipefail

usage() {
  sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//' >&2
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

if [ -z "${MORSOR_DATABASE_URL:-}" ]; then
  echo "Error: not set: MORSOR_DATABASE_URL (see --help)" >&2
  exit 1
fi

exec psql "$MORSOR_DATABASE_URL" "$@"
