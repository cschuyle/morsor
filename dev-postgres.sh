#!/usr/bin/env bash
# Start the development Postgres in Docker if it isn't running, and wait until it accepts
# connections: container morsor-dev-pg on 127.0.0.1:5436, user, password and database morsor,
# data kept in the volume morsor-dev-pg18. ./run-dev.sh runs this.
# To start over with an empty database:
#   docker rm -f morsor-dev-pg && docker volume rm morsor-dev-pg18
set -euo pipefail

name=morsor-dev-pg volume=morsor-dev-pg18 port=5436 image=postgres:18

docker info >/dev/null 2>&1 || { echo "dev-postgres.sh: Docker isn't running." >&2; exit 1; }
[ -n "$(docker ps -q --filter "name=^${name}$")" ] && exit 0
if [ -n "$(docker ps -aq --filter "name=^${name}$")" ]; then
  docker start "$name" >/dev/null
else
  docker run -d --name "$name" --restart unless-stopped -p "127.0.0.1:$port:5432" \
    -v "$volume:/var/lib/postgresql" \
    -e POSTGRES_USER=morsor -e POSTGRES_PASSWORD=morsor -e POSTGRES_DB=morsor \
    "$image" >/dev/null
fi
# Over TCP: while the image initialises, its temporary server listens only on the socket.
for _ in $(seq 60); do
  docker exec "$name" pg_isready -q -h 127.0.0.1 -U morsor && exit 0
  sleep 0.5
done
echo "dev-postgres.sh: Postgres didn't start; its log:" >&2
docker logs "$name" >&2
exit 1
