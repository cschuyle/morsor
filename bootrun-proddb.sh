#!/usr/bin/env bash
# Run the app locally against the production Postgres database.
#
# Uses the environment (e.g. from .envrc), with MORSOR_DATABASE_URL naming the production database:
#   MORSOR_DATABASE_URL  required, postgresql://user:pass@host[:port]/db?sslmode=require
#   MORSOR_TROVE_SOURCE    required, e.g. s3://<bucket>
#
# Flyway only validates (MORSOR_FLYWAY_VALIDATE_ONLY): it never migrates prod, and startup fails if
# this build has migrations prod doesn't have yet. Trove polling is off (MORSOR_POLL_ENABLED), so this
# instance doesn't record stale flags in the shared database. Sign in with a prod user. Edits made in
# the local app (dynamic troves, saved queries, etc.) are real prod writes.
#
# Any arguments are passed through to ./gradlew bootRun.
set -euo pipefail

usage() {
  sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//' >&2
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

cd "$(dirname "$0")"
missing=()
for v in MORSOR_DATABASE_URL MORSOR_TROVE_SOURCE; do
  if [ -z "${!v:-}" ]; then
    missing+=("$v")
  fi
done
if [ ${#missing[@]} -gt 0 ]; then
  echo "bootrun-proddb.sh: not set: ${missing[*]} (see --help)" >&2
  exit 1
fi

echo "Running against the PRODUCTION database (Flyway validate-only, polling off)" >&2

MORSOR_FLYWAY_VALIDATE_ONLY=true \
MORSOR_POLL_ENABLED=false \
  exec ./gradlew bootRun "$@"
