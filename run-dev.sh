#!/usr/bin/env bash
# Run the app for development at http://localhost:8080/ (arguments go to ./gradlew bootRun), on a
# development Postgres in Docker (./dev-postgres.sh starts it: 127.0.0.1:5436, seeded with the
# user dev / dev) and the troves the environment names (e.g. from .envrc):
#   MORSOR_TROVE_SOURCE  required, s3://<bucket> (needs AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
#                        AWS_REGION) or a file pattern such as file:./fixtures/data/*.json
# Any MORSOR_DATABASE_URL in the environment is ignored; for production's database use
# ./bootrun-proddb.sh.
set -euo pipefail

usage() {
  sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' >&2
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

if [ -z "${MORSOR_TROVE_SOURCE:-}" ]; then
  echo "run-dev.sh: not set: MORSOR_TROVE_SOURCE (see --help)" >&2
  exit 1
fi

cd "$(dirname "$0")"
./dev-postgres.sh

export MORSOR_DATABASE_URL='postgresql://morsor:morsor@127.0.0.1:5436/morsor'
# The app's migrations (as in application.properties), then the development seed.
export SPRING_FLYWAY_LOCATIONS='classpath:db/migration/h2+postgres,filesystem:dev/seed'
echo "run-dev.sh: database morsor@127.0.0.1:5436/morsor (sign in as dev / dev), troves $MORSOR_TROVE_SOURCE" >&2

exec ./gradlew bootRun "$@"
