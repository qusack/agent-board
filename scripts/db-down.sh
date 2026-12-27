#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/compose.yaml"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker CLI not found in PATH." >&2
  exit 1
fi

if ! timeout 10 docker info >/dev/null 2>&1; then
  echo "ERROR: Docker Desktop is not reachable." >&2
  exit 1
fi

echo "Stopping PostgreSQL container (volume 'agent_board_pgdata' is preserved)..."
docker compose -f "$COMPOSE_FILE" stop postgres
docker compose -f "$COMPOSE_FILE" rm -f postgres
echo "PostgreSQL stopped."
