#!/usr/bin/env bash
# Run the app for development at http://localhost:8080/ (arguments go to ./gradlew bootRun). Uses the
# database and troves the environment names (e.g. from .envrc):
#   MORSOR_DATABASE_URL  required, postgresql://user:pass@host[:port]/db[?sslmode=require]
#   MORSOR_TROVE_SOURCE    required, s3://<bucket> (needs AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
#                          AWS_REGION) or a file pattern such as file:./fixtures/data/*.json
# Flyway migrates that database on startup: point it at a development database, not production's
# (for production use ./bootrun-proddb.sh). Sign in with a user of that database
# (scripts/create-user.py).
set -euo pipefail

usage() {
  sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' >&2
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

missing=()
for v in MORSOR_DATABASE_URL MORSOR_TROVE_SOURCE; do
  if [ -z "${!v:-}" ]; then
    missing+=("$v")
  fi
done
if [ ${#missing[@]} -gt 0 ]; then
  echo "run-dev.sh: not set: ${missing[*]} (see --help)" >&2
  exit 1
fi

# The database without its password or query, e.g. morsor@localhost:5432/morsor.
db="$(printf '%s' "$MORSOR_DATABASE_URL" | sed -E 's#^[a-zA-Z]+://##; s#^([^:@/]*)(:[^@]*)?@#\1@#; s#\?.*$##')"
echo "run-dev.sh: database $db, troves $MORSOR_TROVE_SOURCE" >&2

cd "$(dirname "$0")"
exec ./gradlew bootRun "$@"
