#!/usr/bin/env bash
# The app for the smoke tests (playwright.config.ts starts and stops this): the production jar on
# http://localhost:18090, with the sample troves and a throwaway Postgres, seeded like the
# development one (sign in as dev / dev). Nothing here touches the development or production database.
set -euo pipefail
cd "$(dirname "$0")/../.."

port="${E2E_PORT:-18090}" name="morsor-e2e-pg-$$" app=
docker info >/dev/null 2>&1 || { echo "e2e/server.sh: Docker isn't running." >&2; exit 1; }

cleanup() {
  if [ -n "$app" ]; then kill "$app" 2>/dev/null || true; fi
  docker rm -f "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 143' TERM INT

./gradlew --console=plain -q bootJar

docker run -d --rm --name "$name" -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql \
  -e POSTGRES_USER=morsor -e POSTGRES_PASSWORD=morsor -e POSTGRES_DB=morsor postgres:18 >/dev/null
for _ in $(seq 60); do
  docker exec "$name" pg_isready -q -h 127.0.0.1 -U morsor && break
  sleep 0.5
done
db_port="$(docker port "$name" 5432/tcp | head -1 | sed 's/.*://')"

# Only these settings: drop any from the shell (e.g. .envrc's production database and S3 bucket).
for v in $(compgen -e | grep -E '^(MORSOR_|SPRING_|AWS_)'); do unset "$v"; done
MORSOR_DATABASE_URL="postgresql://morsor:morsor@127.0.0.1:$db_port/morsor" \
MORSOR_TROVE_SOURCE='file:./fixtures/data/*.json' \
MORSOR_POLL_ENABLED=false \
SPRING_FLYWAY_LOCATIONS='classpath:db/migration/h2+postgres,classpath:db/migration/{vendor},filesystem:dev/seed' \
SERVER_PORT="$port" \
  java -jar "$(ls build/libs/*.jar | grep -v -- '-plain.jar' | head -1)" &
app=$!
wait "$app"
