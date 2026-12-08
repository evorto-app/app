#!/usr/bin/env bash
set -euo pipefail

MAIN_CHECKOUT_WITH_SENTINEL=$(
  git worktree list --porcelain -z |
    perl -0ne 'if (!$found && /^worktree /) { chomp; s/^worktree //; print "$_."; $found = 1 }'
)
MAIN_CHECKOUT=${MAIN_CHECKOUT_WITH_SENTINEL%?}
if [ -n "$MAIN_CHECKOUT" ] && [ "$(pwd -P)" != "$MAIN_CHECKOUT" ] && [ ! -e .env ] && [ ! -L .env ] && [ -f "$MAIN_CHECKOUT/.env" ]; then
  (
    umask 077
    ENV_TEMP=$(mktemp .env.tmp.XXXXXX)
    trap 'rm -f "$ENV_TEMP"' EXIT
    cp "$MAIN_CHECKOUT/.env" "$ENV_TEMP"
    chmod 600 "$ENV_TEMP"
    if ln "$ENV_TEMP" .env 2>/dev/null; then
      echo "[setup] Copied .env from the main checkout."
    elif [ ! -e .env ] && [ ! -L .env ]; then
      echo "[setup] Could not publish .env in the new worktree." >&2
      exit 1
    fi
  )
fi

# Use the developer dotenv file for registry access, with exported values taking precedence.
bun_env=(--no-env-file)
if [ -f .env ]; then
  bun_env+=(--env-file=.env)
fi

if ! bun "${bun_env[@]}" -e 'process.exit(process.env.FONT_AWESOME_TOKEN?.trim() ? 0 : 1)'; then
  echo "[setup] Set FONT_AWESOME_TOKEN in .env or export it to install private Font Awesome packages." >&2
  exit 1
fi

echo "[setup] Installing dependencies (bun install)"
perl -e 'alarm shift; exec @ARGV' 240 bun install "${bun_env[@]}" --frozen-lockfile --network-concurrency 12
