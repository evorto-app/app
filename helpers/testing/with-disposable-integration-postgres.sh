#!/usr/bin/env bash
set -euo pipefail

# Run through env:run and the worktree project lease. Reuse the pinned Compose
# image but never attach this temporary server to a worktree's retained volume.
image="$(docker compose config --images db)"
readonly image
[[ -n "$image" && "$image" != *$'\n'* ]] || { echo 'Expected one pinned PostgreSQL image.' >&2; exit 1; }
scratch="$(mktemp -d)"
# ShellCheck does not resolve this EXIT trap as a call.
# shellcheck disable=SC2329
cleanup() {
  local result=$? container remaining attempt removed=false
  # The supervisor signals the entire group. Finish the bounded owned cleanup
  # even if cancellation arrives after the EXIT handler has started.
  trap - EXIT
  trap '' INT TERM
  if [[ -s "$scratch/cid" ]]; then
    container="$(cat "$scratch/cid")"
    perl -e 'alarm shift; exec @ARGV' 20 docker stop --time 5 "$container" >/dev/null || true
    # Docker can acknowledge stop before its asynchronous --rm completes.
    for ((attempt = 0; attempt < 5; attempt++)); do
      if remaining="$(perl -e 'alarm shift; exec @ARGV' 3 docker ps -aq --filter "id=$container")" &&
         [[ -z "$remaining" ]]; then
        removed=true
        break
      fi
      sleep 1
    done
    if [[ "$removed" != true ]]; then
      printf 'Could not verify removal of disposable PostgreSQL container %s.\n' "$container" >&2
      result=1
    fi
  fi
  rm -f "$scratch/cid"
  rmdir "$scratch"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
docker run --rm --detach --cidfile "$scratch/cid" \
  --publish '127.0.0.1::5432' \
  --tmpfs /var/lib/postgresql/data:rw \
  --env POSTGRES_USER --env POSTGRES_PASSWORD \
  --env POSTGRES_DB=evorto_postgres_integration "$image" >/dev/null
container="$(cat "$scratch/cid")"
binding="$(docker port "$container" 5432/tcp)"
if [[ ! "$binding" =~ ^127\.0\.0\.1:([0-9]{1,5})$ ]]; then
  echo 'Expected exactly one published IPv4 loopback port for disposable PostgreSQL.' >&2
  exit 1
fi
export POSTGRES_HOST_PORT="${BASH_REMATCH[1]}"
for ((attempt = 0; attempt < 30; attempt++)); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -q -U "$POSTGRES_USER" -d evorto_postgres_integration; then
    # Do not let an inherited URL redirect the reset to another local server.
    POSTGRES_INTEGRATION_DATABASE_URL="$(bun -e '
      import { disposableIntegrationUrl } from "./helpers/testing/local-verification-preflight";
      process.stdout.write(disposableIntegrationUrl(
        process.env.POSTGRES_HOST_PORT, process.env.POSTGRES_USER, process.env.POSTGRES_PASSWORD,
      ));
    ')"
    export POSTGRES_INTEGRATION_DATABASE_URL POSTGRES_INTEGRATION_DISPOSABLE=true
    # Check that the host port really reaches the same PostgreSQL cluster before
    # invoking the destructive runner. Local sockets can also proxy Docker.
    identity="$(docker exec "$container" psql -X -Atq -v ON_ERROR_STOP=1 \
      -U "$POSTGRES_USER" -d evorto_postgres_integration \
      -c 'SELECT system_identifier::text FROM pg_control_system()')"
    [[ "$identity" =~ ^[0-9]+$ ]] || { echo 'Could not identify disposable PostgreSQL.' >&2; exit 1; }
    bun --no-env-file -e '
      import { Client } from "pg";
      const client = new Client({
        connectionString: process.env.POSTGRES_INTEGRATION_DATABASE_URL,
        connectionTimeoutMillis: 3000,
        query_timeout: 3000,
      });
      try {
        await client.connect();
        const result = await client.query("SELECT system_identifier::text FROM pg_control_system()");
        if (result.rows[0]?.system_identifier !== process.argv.at(-1))
          throw new Error("The published port does not lead to the owned disposable PostgreSQL.");
      } catch {
        console.error("Could not verify the owned disposable PostgreSQL at its published port; no reset was attempted.");
        process.exitCode = 1;
      } finally {
        await client.end();
      }
    ' "$identity"
    bun helpers/testing/run-postgres-integration.ts --local
    exit
  fi
  sleep 1
done
echo 'Disposable integration PostgreSQL did not become ready.' >&2
exit 1
