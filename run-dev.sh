#!/usr/bin/env bash
# Run the app for development at http://localhost:8080/ (arguments go to ./gradlew bootRun), on a
# development Postgres in Docker (./dev-postgres.sh starts it: 127.0.0.1:5436, seeded with the
# user dev / dev) and the troves the environment names (e.g. from .envrc):
#   MORSOR_TROVE_SOURCE  required, s3://<bucket> (needs AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
#                        AWS_REGION) or a file pattern such as file:./fixtures/data/*.json
# Any MORSOR_DATABASE_URL in the environment is ignored; for production's database use
# ./bootrun-proddb.sh.
# It also starts the Vite dev server: open http://localhost:5173/ to have frontend changes
# reload in the browser as you save them (it proxies the API to :8080). Needs `npm install`
# in frontend/ first.
set -euo pipefail

usage() {
  sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//' >&2
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

if [ -z "${MORSOR_TROVE_SOURCE:-}" ]; then
  echo "run-dev.sh: not set: MORSOR_TROVE_SOURCE (see --help)" >&2
  exit 1
fi

cd "$(dirname "$0")"
if [ ! -d frontend/node_modules ]; then
  echo "run-dev.sh: frontend dependencies missing: run (cd frontend && npm install)" >&2
  exit 1
fi
./dev-postgres.sh

export MORSOR_DATABASE_URL='postgresql://morsor:morsor@127.0.0.1:5436/morsor'
# The app's migrations (as in application.properties), then the development seed.
export SPRING_FLYWAY_LOCATIONS='classpath:db/migration/h2+postgres,classpath:db/migration/{vendor},filesystem:dev/seed'
echo "run-dev.sh: database morsor@127.0.0.1:5436/morsor (sign in as dev / dev), troves $MORSOR_TROVE_SOURCE" >&2

# Frontend with hot reload; stopped when this script exits.
(cd frontend && exec npm run dev -- --clearScreen false) &
vite_pid=$!
# Once the backend and Vite both answer, say where to browse: the last line of startup.
# Poll each directly: polling through Vite's proxy makes Vite log every refused connection.
(
  until curl -fs -o /dev/null http://localhost:8080/api/auth/session; do sleep 2; done
  until curl -fs -o /dev/null http://localhost:5173/; do sleep 1; done
  echo "run-dev.sh: **** READY, WITH AUTO-RELOAD. URL: http://localhost:5173/ ****" >&2
) &
ready_pid=$!
trap 'kill "$vite_pid" "$ready_pid" 2>/dev/null || true' EXIT

# Plain console: Gradle's redrawing progress bar overwrites what Vite and the ready line print.
./gradlew --console=plain bootRun "$@"
