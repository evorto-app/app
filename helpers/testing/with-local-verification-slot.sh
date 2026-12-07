#!/usr/bin/env bash
set -euo pipefail

# Local Mac only. Share the same inode across Codex, Conductor and terminals.
[[ $(uname -s) == Darwin ]] || { echo 'The local verification slot is macOS-only; CI uses its existing commands.' >&2; exit 64; }
case "${1:-}" in
  full|baseline) ;;
  *) echo 'Usage: bun run verify:local (full gate) or bun run verify:local:baseline.' >&2; exit 64 ;;
esac
umask 077
slot="/tmp/evorto-local-verification-${UID}"
mkdir -p "$slot"
[[ ! -L "$slot" && -O "$slot" ]] || { echo 'Unsafe verification slot directory.' >&2; exit 69; }
chmod 700 "$slot"
exec 9>>"$slot/heavy.lock"
if ! /usr/bin/lockf -s -t 0 9; then
  echo 'Evorto local verification slot is busy. Wait or do a non-Docker task.' >&2
  if [[ -f "$slot/owner" ]]; then cat "$slot/owner" >&2; fi
  exit 75
fi
printf 'pid=%s\nworktree=%s\n' "$$" "$PWD" > "$slot/owner"
trap 'rm -f "$slot/owner"' EXIT

# Override these together; BASE_URL can otherwise be inherited independently.
export APP_HOST_PORT=4200 BASE_URL=http://localhost:4200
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
    bun run test:unit
    bun run env:run -- bash helpers/testing/with-docker-project-lease.sh local-integration-postgres -- bash helpers/testing/with-disposable-integration-postgres.sh
    bun run infra:check
    bun run image:security:local
    bun run test:e2e:baseline
    ;;
esac
