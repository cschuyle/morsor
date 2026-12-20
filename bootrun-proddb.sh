#!/usr/bin/env bash
# Run the app locally (./run-dev.sh) against the production Postgres database.
#
# Uses the same environment as run-dev.sh (e.g. from .envrc), with MORSOR_DATABASE_URL naming the
# production database:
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
  sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//' >&2
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

echo "Running against the PRODUCTION database (Flyway validate-only, polling off)" >&2

cd "$(dirname "$0")"
MORSOR_FLYWAY_VALIDATE_ONLY=true \
MORSOR_POLL_ENABLED=false \
  exec ./run-dev.sh "$@"
