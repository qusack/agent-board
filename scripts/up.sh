#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/compose.yaml"
BUILD_MODE="build"

for arg in "$@"; do
  case "$arg" in
    --rebuild)
      BUILD_MODE="rebuild"
      ;;
    --no-build)
      BUILD_MODE="nobuild"
      ;;
    -h|--help)
      echo "Usage: $(basename "$0") [--rebuild | --no-build]"
      echo "Builds images and starts PostgreSQL 16, Backend API, and Frontend UI in Docker Desktop."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

if [[ -f "$ROOT_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
fi

BOARD_HOST="${BOARD_HOST:-127.0.0.1}"
CONNECT_HOST="$BOARD_HOST"
if [[ "$CONNECT_HOST" == "0.0.0.0" || "$CONNECT_HOST" == "::" ]]; then
  CONNECT_HOST="127.0.0.1"
fi
BOARD_UI_PORT="${BOARD_UI_PORT:-27411}"
BOARD_API_PORT="${BOARD_API_PORT:-27412}"
BOARD_DB_PORT="${BOARD_DB_PORT:-27413}"
BOARD_MCP_PORT="${BOARD_MCP_PORT:-27414}"
POSTGRES_DB="${POSTGRES_DB:-agent_board}"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker CLI not found in PATH." >&2
  exit 1
fi

if ! timeout 10 docker info >/dev/null 2>&1; then
  echo "ERROR: Docker Desktop is not reachable. Start Docker Desktop and retry." >&2
  exit 1
fi

wait_for_http() {
  local name="$1"
  local url="$2"
  local attempts=60
  local i
  local code

  for ((i = 1; i <= attempts; i++)); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$url" || true)"
    [[ -n "$code" ]] || code="000"
    if [[ "$code" == "200" ]]; then
      return 0
    fi
    sleep 0.5
  done

  echo "ERROR: Timed out waiting for $name at $url (last HTTP code: $code)." >&2
  docker compose -f "$COMPOSE_FILE" logs --tail 40 >&2 || true
  return 1
}

if [[ "$BUILD_MODE" == "rebuild" ]]; then
  echo "Rebuilding Docker images without cache..."
  docker compose -f "$COMPOSE_FILE" build --no-cache
  echo "Starting Agent Board stack via Docker Compose..."
  docker compose -f "$COMPOSE_FILE" up -d --wait
elif [[ "$BUILD_MODE" == "nobuild" ]]; then
  echo "Starting Agent Board stack via Docker Compose (without rebuilding images)..."
  docker compose -f "$COMPOSE_FILE" up -d --wait
else
  echo "Building and starting Agent Board stack via Docker Compose..."
  docker compose -f "$COMPOSE_FILE" up -d --build --wait
fi

wait_for_http "Backend API" "http://${CONNECT_HOST}:${BOARD_API_PORT}/api/v1/health"
wait_for_http "Frontend UI" "http://${CONNECT_HOST}:${BOARD_UI_PORT}/"
wait_for_http "MCP Server" "http://${CONNECT_HOST}:${BOARD_MCP_PORT}/health"

echo ""
docker compose -f "$COMPOSE_FILE" ps
echo ""
echo "Agent Board is UP (Docker Desktop):"
echo "  UI      : http://${CONNECT_HOST}:${BOARD_UI_PORT}"
echo "  API     : http://${CONNECT_HOST}:${BOARD_API_PORT}/api/v1"
echo "  OpenAPI : http://${CONNECT_HOST}:${BOARD_API_PORT}/api/v1/openapi.json"
echo "  MCP     : http://${CONNECT_HOST}:${BOARD_MCP_PORT}/mcp"
echo "  DB      : ${CONNECT_HOST}:${BOARD_DB_PORT}/${POSTGRES_DB}"
