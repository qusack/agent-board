#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/compose.yaml"
KEEP_DB=false

for arg in "$@"; do
  case "$arg" in
    --keep-db)
      KEEP_DB=true
      ;;
    -h|--help)
      echo "Usage: $(basename "$0") [--keep-db]"
      echo "Stops Agent Board Docker Compose services (preserving volume 'agent_board_pgdata')."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker CLI not found in PATH." >&2
  exit 1
fi

if ! timeout 10 docker info >/dev/null 2>&1; then
  echo "ERROR: Docker Desktop is not reachable." >&2
  exit 1
fi

if [[ "$KEEP_DB" == "true" ]]; then
  echo "Stopping MCP, Frontend UI, and Backend API containers (leaving PostgreSQL running)..."
  docker compose -f "$COMPOSE_FILE" stop mcp frontend backend
  docker compose -f "$COMPOSE_FILE" rm -f mcp frontend backend
else
  echo "Stopping Agent Board Docker Compose stack (preserving volume 'agent_board_pgdata')..."
  docker compose -f "$COMPOSE_FILE" down
fi
