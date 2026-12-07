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
# Retain fd 9 in the process supervisor, not in env:run descendants.
# Its cancellation grace covers Playwright's five-minute Compose teardown.
unset EVORTO_WALL_CLOCK_CONTROL_FD EVORTO_WALL_CLOCK_CONTROL_PATH
exec bun helpers/testing/run-with-wall-clock-timeout.ts 0 310 \
  bash helpers/testing/run-local-verification.sh "$1"
