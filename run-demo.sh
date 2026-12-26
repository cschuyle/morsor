#!/usr/bin/env bash
# Run the app as a demo instance at http://127.0.0.1:8091/ (DEMO_PORT changes it): the canned demo
# troves, an in-memory database, guests only. Builds the jar, starts it with nothing from the
# environment (so .envrc's database, troves and credentials don't apply), then opens a one-time
# guest link in the browser. Ctrl-C stops it.
# Needs `npm install` in frontend/ first.
set -euo pipefail

usage() {
  sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//' >&2
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

cd "$(dirname "$0")"
if [ ! -d frontend/node_modules ]; then
  echo "run-demo.sh: frontend dependencies missing: run (cd frontend && npm install)" >&2
  exit 1
fi

port="${DEMO_PORT:-8091}"
key="$(openssl rand -base64 32)"   # a fresh guest-link secret for this run only
base="http://127.0.0.1:${port}"

./gradlew bootJar -q
jar=""
for f in build/libs/*.jar; do
  case "$f" in *-plain.jar) ;; *) jar="$f" ;; esac
done

env -i PATH="$PATH" HOME="$HOME" \
  MORSOR_DEMO=true MORSOR_GUEST_KEY="$key" SERVER_PORT="$port" \
  java -jar "$jar" &
app=$!
trap 'kill "$app" 2>/dev/null || true' EXIT INT TERM

for _ in $(seq 1 60); do
  if curl -s -o /dev/null "${base}/login"; then
    break
  fi
  if ! kill -0 "$app" 2>/dev/null; then
    echo "run-demo.sh: the app stopped while starting" >&2
    exit 1
  fi
  sleep 1
done

# A guest link: base64url {"exp","nonce"} . base64url HMAC-SHA256 of it with the key.
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
payload="$(printf '{"exp":%d,"nonce":"%s"}' "$(( $(date +%s) + 300 ))" "$(openssl rand -hex 12)" | b64url)"
sig="$(printf %s "$payload" | openssl dgst -sha256 -hmac "$key" -binary | b64url)"
link="${base}/login/guest?t=${payload}.${sig}"

echo "run-demo.sh: demo at ${base}/ ; guest link (once, 5 minutes):"
echo "  ${link}"
if command -v open >/dev/null; then
  open "$link"
fi
wait "$app"
