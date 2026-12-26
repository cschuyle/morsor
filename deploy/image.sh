#!/usr/bin/env bash
# Build and push the image, tag the commit release-v<version>, then push the branch.
# Needs Docker and a push login to the registry (docker login).
set -e
cd "$(dirname "$0")/.."  # the repo root: the Dockerfile and its build context

usage() {
  echo "Usage: $0 [-h|--help] [-f|--force] [--skip-tests]
    --force       allow uncommitted changes to be deployed
    --skip-tests  deploy without running the checks first (frontend lint and types; backend, frontend and smoke tests)" >&2
}

force=false tests=true
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    -f|--force) force=true ;;
    --skip-tests) tests=false ;;
    *) usage; exit 1 ;;
  esac
  shift
done

# How long each step took, printed at the end, also when a step fails.
# `step <name>` ends the step before it and starts the next one.
timings="" step_name="" step_start=0
minutes() { printf '%d:%02d' $(($1 / 60)) $(($1 % 60)); }
step() {
  if [ -n "$step_name" ]; then
    timings+="$(printf '  %-24s %6s' "$step_name" "$(minutes $((SECONDS - step_start)))")"$'\n'
  fi
  step_name="$1" step_start=$SECONDS
}
print_timings() {
  local status=$? result="Deployed ${MORSOR_VERSION:-}"
  if [ "$status" -ne 0 ]; then result="NOT finished: stopped at '$step_name'"; fi
  step ""
  printf '\n%s\nTime (min:sec):\n%s  %-24s %6s\n' "$result" "$timings" "Total" "$(minutes $SECONDS)"
}
trap print_timings EXIT

step "Git checks"
if [ "$force" != true ] && [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Error: there are uncommitted changes. Commit or stash them before deploying, or use -f to force." >&2
  exit 1
fi

# Nothing on origin that isn't here: a deploy from behind it would undo what's there (and the push after would fail).
git fetch --quiet origin || { echo "Error: couldn't fetch from origin to check for changes not pulled; not deploying." >&2; exit 1; }
upstream="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || echo origin/main)"
behind="$(git rev-list --count "HEAD..$upstream")"
if [ "$behind" -gt 0 ]; then
  echo "Error: $upstream has $behind commit(s) not pulled here. Pull them before deploying." >&2
  exit 1
fi

if [ "$tests" = true ]; then
  # These checks stand in for CI: nothing is deployed if one fails. Quickest first.
  step "Lint"
  (cd frontend && npm run lint -- --quiet) || { echo "Error: frontend lint failed; not deploying." >&2; exit 1; }
  step "Type check"
  (cd frontend && npm run typecheck) || { echo "Error: the frontend has type errors; not deploying." >&2; exit 1; }
  step "Backend tests"
  ./gradlew test || { echo "Error: a backend test failed; not deploying." >&2; exit 1; }
  step "Frontend tests"
  (cd frontend && npm test) || { echo "Error: a frontend test failed; not deploying." >&2; exit 1; }
  step "Smoke tests"
  (cd frontend && npm run test:smoke) || { echo "Error: a smoke test failed; not deploying." >&2; exit 1; }
fi

: "${MORSOR_REGISTRY:?not set: the image repository to push to, e.g. your-dockerhub-user/morsor}"
: "${MORSOR_ARCHITECTURE:=linux/amd64}"
# Version: the deploy time in UTC and the commit, YYYY-MM-DD_hh.mm.ss_<short sha>.
if [ -z "${MORSOR_VERSION:-}" ]; then
  MORSOR_VERSION="$(date -u +%Y-%m-%d_%H.%M.%S)_$(git rev-parse --short HEAD)"
fi
echo "Using Docker registry coordinates '$MORSOR_REGISTRY:$MORSOR_VERSION'"

# Verify we can actually push to the target registry before doing the (slow) build.
# Only handles Docker Hub (docker.io); other registries get a best-effort reminder instead.
check_docker_hub_push_access() {
  local target="$1"
  local host repo first_segment

  case "$target" in
    */*)
      first_segment="${target%%/*}"
      if [[ "$first_segment" == *.* || "$first_segment" == *:* || "$first_segment" == "localhost" ]]; then
        host="$first_segment"
        repo="${target#*/}"
      else
        host="docker.io"
        repo="$target"
      fi
      ;;
    *)
      host="docker.io"
      repo="$target"
      ;;
  esac

  if [ "$host" != "docker.io" ]; then
    echo "Registry host '$host' is not Docker Hub; skipping automated push-access check." >&2
    echo "If 'docker push' later fails with an auth error, run: docker login $host" >&2
    return 0
  fi

  if ! command -v jq >/dev/null 2>&1; then
    echo "Warning: 'jq' not found, skipping automated Docker Hub auth check." >&2
    return 0
  fi

  local hub_repo="$repo"
  case "$hub_repo" in */*) ;; *) hub_repo="library/$hub_repo" ;; esac

  local server_key="https://index.docker.io/v1/"
  local creds_store cred_json username secret

  creds_store="$(jq -r '.credsStore // empty' "$HOME/.docker/config.json" 2>/dev/null)"
  if [ -n "$creds_store" ] && command -v "docker-credential-$creds_store" >/dev/null 2>&1; then
    cred_json="$(printf '%s' "$server_key" | "docker-credential-$creds_store" get 2>/dev/null)"
    username="$(printf '%s' "$cred_json" | jq -r '.Username // empty' 2>/dev/null)"
    secret="$(printf '%s' "$cred_json" | jq -r '.Secret // empty' 2>/dev/null)"
  fi

  if [ -z "$username" ] || [ -z "$secret" ]; then
    local auth_b64 decoded
    auth_b64="$(jq -r --arg s "$server_key" '.auths[$s].auth // empty' "$HOME/.docker/config.json" 2>/dev/null)"
    if [ -n "$auth_b64" ]; then
      decoded="$(printf '%s' "$auth_b64" | base64 -d 2>/dev/null)"
      username="${decoded%%:*}"
      secret="${decoded#*:}"
    fi
  fi

  if [ -z "$username" ] || [ -z "$secret" ]; then
    echo "Error: Docker is not logged in to Docker Hub." >&2
    echo "Recover with: docker login" >&2
    echo "Then re-run this script." >&2
    return 1
  fi

  local token
  token="$(curl -fsS -u "${username}:${secret}" \
    "https://auth.docker.io/token?service=registry.docker.io&scope=repository:${hub_repo}:push,pull" 2>/dev/null \
    | jq -r '.token // empty')"

  if [ -z "$token" ]; then
    echo "Error: Could not authenticate to Docker Hub as '${username}'." >&2
    echo "Your saved credentials may be stale or expired." >&2
    echo "Recover with: docker login" >&2
    echo "Then re-run this script." >&2
    return 1
  fi

  local payload granted
  payload="$(printf '%s' "$token" | cut -d. -f2 | tr '_-' '/+')"
  case $(( ${#payload} % 4 )) in
    2) payload="${payload}==" ;;
    3) payload="${payload}=" ;;
  esac
  granted="$(printf '%s' "$payload" | base64 -d 2>/dev/null | jq -r '[.access[]?.actions[]?] | join(",")' 2>/dev/null)"

  case ",$granted," in
    *,push,*)
      echo "Docker Hub auth OK: '${username}' has push access to '${hub_repo}'."
      return 0
      ;;
    *)
      echo "Error: logged in to Docker Hub as '${username}', but that account lacks push access to '${hub_repo}'." >&2
      echo "Recover by either:" >&2
      echo "  - running 'docker login' as an account with write access to ${hub_repo}, or" >&2
      echo "  - setting MORSOR_REGISTRY to a repo '${username}' can push to." >&2
      return 1
      ;;
  esac
}

step "Docker Hub login check"
check_docker_hub_push_access "$MORSOR_REGISTRY" || exit 1

step "Image build"
echo "Building for architecture: ${MORSOR_ARCHITECTURE}"
(set -x && docker build --platform "${MORSOR_ARCHITECTURE}" \
  --build-arg MORSOR_VERSION="${MORSOR_VERSION}" \
  -t morsor \
  -t "${MORSOR_REGISTRY}:${MORSOR_VERSION}" \
  -t "${MORSOR_REGISTRY}:latest" \
  .)
step "Image push"
docker push "${MORSOR_REGISTRY}:${MORSOR_VERSION}"
docker push "${MORSOR_REGISTRY}:latest"

step "Git tag and push"
# Tag this commit with the deployed version and push the tag
tag="release-v${MORSOR_VERSION}"
git tag -a "$tag" -m "Deploy morsor version ${MORSOR_VERSION} to ${MORSOR_REGISTRY}"
git push origin "$tag"

# Last, the branch: what's deployed is on origin (the check above made sure this only adds to it),
# with any annotated tags on it that origin lacks (e.g. RELEASE- tags from publishing).
git push --follow-tags
