#!/usr/bin/env bash
set -euo pipefail

readonly operation="${1:-}"
if [[ -z "${operation}" || "${2:-}" != '--' || "$#" -lt 3 ]]; then
  printf '%s\n' \
    'Usage: helpers/testing/with-docker-project-lease.sh <operation> -- <command> [arguments...]' \
    >&2
  exit 2
fi
shift 2

readonly compose_project_name="${COMPOSE_PROJECT_NAME:-}"
if [[ -z "${compose_project_name}" ]]; then
  printf '%s\n' \
    'COMPOSE_PROJECT_NAME is required for Docker project lifecycle ownership.' \
    >&2
  exit 2
fi
if [[ ! "${compose_project_name}" =~ ^[a-z0-9][a-z0-9_-]*$ ]]; then
  printf 'Invalid COMPOSE_PROJECT_NAME for Docker project lifecycle ownership: %s\n' \
    "${compose_project_name}" >&2
  exit 2
fi

# UID is a readonly Bash identity; caller temporary-directory overrides must not split ownership.
readonly lease_directory="/tmp/evorto-docker-project-leases-${UID}"
if command -v flock >/dev/null 2>&1; then
  lock_command=(flock --nonblock)
elif command -v lockf >/dev/null 2>&1; then
  # macOS lockf supports locking an already-open descriptor.
  lock_command=(lockf -s -t 0)
else
  printf '%s\n' 'Cannot protect the Docker project lifecycle: neither flock nor lockf is installed.' >&2
  exit 69
fi

umask 077
mkdir -p "${lease_directory}"
if [[ -L "${lease_directory}" || ! -O "${lease_directory}" ]]; then
  printf '%s\n' 'Refusing Docker project ownership in an unsafe lease directory.' >&2
  exit 69
fi
chmod 700 "${lease_directory}"

acquire_lease() {
  local project="$1"
  local descriptor="$2"
  local lease_path="${lease_directory}/${project}.lock"
  local owner_path="${lease_directory}/${project}.owner"
  local owner_temporary_path="${owner_path}.$$"
  if [[ "${descriptor}" == 7 ]]; then
    exec 7>>"${lease_path}"
  else
    exec 9>>"${lease_path}"
  fi
  if ! "${lock_command[@]}" "${descriptor}"; then
    printf 'Refusing %s: another command is already modifying Docker project %s.\n' \
      "${operation}" "${project}" >&2
    if [[ -s "${owner_path}" ]]; then
      printf '%s\n' 'Active command details:' >&2
      sed 's/^/  /' "${owner_path}" >&2
    else
      printf '%s\n' 'The active command has not published its details yet.' >&2
    fi
    printf '%s\n' 'The lease is released automatically when the active command exits; an old details file cannot keep the project locked.' \
      >&2
    exit 75
  fi

  rm -f "${owner_path}"
  {
    printf 'operation=%s\n' "${operation}"
    printf 'pid=%s\n' "$$"
    printf 'working_directory=%s\n' "${PWD}"
    printf 'started_at=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  } >"${owner_temporary_path}"
  mv -f "${owner_temporary_path}" "${owner_path}"
}

# The disposable Playwright project uses its parent project's host ports.
readonly playwright_parent="${EVORTO_PLAYWRIGHT_PARENT_PROJECT:-}"
if [[ "${operation}" == docker-webserver && -n "${playwright_parent}" ]]; then
  if [[ ! "${playwright_parent}" =~ ^[a-z0-9][a-z0-9_-]*$ ||
    "${compose_project_name}" != "${playwright_parent}-playwright" ]]; then
    printf '%s\n' 'Invalid parent project for disposable Playwright ownership.' >&2
    exit 2
  fi
  acquire_lease "${playwright_parent}" 7
fi
acquire_lease "${compose_project_name}" 9

export EVORTO_DOCKER_PROJECT_LEASE_HELD=true
exec "$@"
