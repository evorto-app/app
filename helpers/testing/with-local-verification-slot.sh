#!/usr/bin/env bash
set -euo pipefail

# Local Mac only. Share the same inode across Codex, Conductor and terminals.
[[ $(uname -s) == Darwin ]] || { echo 'The local verification slot is macOS-only; CI uses its existing commands.' >&2; exit 64; }
case "${1:-}" in
  full|baseline) ;;
  *) echo 'Usage: bun run verify:local (full gate) or bun run verify:local:baseline.' >&2; exit 64 ;;
esac
# The supervisor owns the slot until the command group has settled.
exec bash helpers/testing/with-verification-lock.sh "/tmp/evorto-local-verification-${UID}" \
  bun helpers/testing/run-with-wall-clock-timeout.ts 0 310 \
  bash helpers/testing/run-local-verification.sh "$1"
