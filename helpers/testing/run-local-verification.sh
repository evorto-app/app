#!/usr/bin/env bash
set -euo pipefail

# Override these together; BASE_URL can otherwise be inherited independently.
export APP_HOST_PORT=4200 BASE_URL=http://localhost:4200
export EVORTO_SLOT_VERIFICATION=1 E2E_USE_DOCKER_STACK=true NO_WEBSERVER=false
export PLAYWRIGHT_SAFE_UI_BASELINE=0
if [[ $1 == full ]]; then
  test -z "$(git status --porcelain=v1)" || { echo 'Commit the changes before running the full local gate.' >&2; exit 1; }
  bun install --frozen-lockfile
fi
bun helpers/testing/local-verification-preflight.ts
case "${1:-}" in
  baseline) bun run test:e2e:baseline ;;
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
    bun run test:e2e:baseline
    ;;
esac
