#!/usr/bin/env bash
set -euo pipefail

# Internal helper: keep the lock descriptor in the command supervisor.
umask 077
slot="$1"
shift
mkdir -p "$slot"
[[ ! -L "$slot" && -O "$slot" ]] || { echo 'Unsafe verification slot directory.' >&2; exit 69; }
chmod 700 "$slot"
exec 9>>"$slot/heavy.lock"
if [[ $(uname -s) == Darwin ]]; then
  lock=(/usr/bin/lockf -s -t 0 9)
else
  lock=(flock --nonblock 9)
fi
if ! "${lock[@]}"; then
  echo 'Evorto local verification slot is busy. Wait or do a non-Docker task.' >&2
  if [[ -f "$slot/owner" ]]; then cat "$slot/owner" >&2; fi
  exit 75
fi
printf 'pid=%s\nworktree=%s\n' "$$" "$PWD" > "$slot/owner"
# Retain fd 9 in the process supervisor, not in env:run descendants.
# Its cancellation grace covers Playwright's five-minute Compose teardown.
unset EVORTO_WALL_CLOCK_CONTROL_FD EVORTO_WALL_CLOCK_CONTROL_PATH
exec "$@"
