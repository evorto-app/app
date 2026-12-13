#!/usr/bin/env bash
set -euo pipefail

# Resolve once and pin the same local daemon through all invocation environments.
docker_host="$(bun --no-env-file helpers/testing/local-verification-preflight.ts docker-host)"
export DOCKER_HOST="$docker_host" DOCKER_CONTEXT='' DOCKER_TLS_VERIFY='' DOCKER_CERT_PATH=''
project_suffix="$(bun --no-env-file -e 'console.log(crypto.randomUUID())')"
[[ "$project_suffix" =~ ^[0-9a-f-]{36}$ ]] || { echo 'Could not allocate a disposable Compose project.' >&2; exit 1; }
export COMPOSE_PROJECT_NAME="evorto-verify-${project_suffix}" COMPOSE_FILE="$PWD/docker-compose.yml"

# Override these together; BASE_URL can otherwise be inherited independently.
export APP_HOST_PORT=4200 BASE_URL=http://localhost:4200
# Only browser verification needs these overrides; other suites exercise
# their own modes and must not inherit the slot-specific browser behavior.
run_baseline() {
  EVORTO_SLOT_VERIFICATION=1 E2E_USE_DOCKER_STACK=true NO_WEBSERVER=false \
    PLAYWRIGHT_SAFE_UI_BASELINE=0 bun run test:e2e:baseline
}
if [[ $1 == full ]]; then
  test -z "$(git status --porcelain=v1)" || { echo 'Commit the changes before running the full local gate.' >&2; exit 1; }
  bun_env=(--no-env-file)
  [[ ! -f .env ]] || bun_env+=(--env-file=.env)
  bun install "${bun_env[@]}" --frozen-lockfile
fi
bun helpers/testing/local-verification-preflight.ts
case "${1:-}" in
  baseline) run_baseline ;;
  full)
    bun run release:validate
    bun run format:write
    bun run format:check
    bun run lint
    git diff --exit-code
    test -z "$(git status --porcelain=v1)"
    bun run test:unit:server
    bun run test:unit --watch=false
    bun run env:run -- bash helpers/testing/with-docker-project-lease.sh local-integration-postgres -- bash helpers/testing/with-disposable-integration-postgres.sh
    bun run infra:check
    bun run image:security:local
    run_baseline
    ;;
esac
