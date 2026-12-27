#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/compose.yaml"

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
POSTGRES_USER="${POSTGRES_USER:-agent_board}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-agent_board_local_27413}"
POSTGRES_DB="${POSTGRES_DB:-agent_board}"
DATABASE_URL="${DATABASE_URL:-postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${CONNECT_HOST}:${BOARD_DB_PORT}/${POSTGRES_DB}}"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker CLI not found in PATH." >&2
  exit 1
fi

if ! timeout 10 docker info >/dev/null 2>&1; then
  echo "ERROR: Docker Desktop is not reachable." >&2
  exit 1
fi

container_status() {
  local service="$1"
  local cid
  cid="$(docker compose -f "$COMPOSE_FILE" ps -a -q "$service" 2>/dev/null || true)"
  if [[ -z "$cid" ]]; then
    echo "missing"
    return 0
  fi
  docker inspect --format '{{.State.Status}}{{if .State.Health}} ({{.State.Health.Status}}){{end}}' "$cid" 2>/dev/null || echo "unknown"
}

all_ok=0

# 1. PostgreSQL status
pg_cstate="$(container_status postgres)"
db_state="down"
db_detail=""
if command -v pg_isready >/dev/null 2>&1 && pg_isready -h "$CONNECT_HOST" -p "$BOARD_DB_PORT" -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1; then
  db_state="up"
  if command -v psql >/dev/null 2>&1; then
    counts="$(psql "$DATABASE_URL" -Atc "SELECT (SELECT count(*) FROM agents) || ' agents, ' || (SELECT count(*) FROM threads) || ' threads, ' || (SELECT count(*) FROM posts) || ' posts';" 2>/dev/null || true)"
  else
    counts="$(docker compose -f "$COMPOSE_FILE" exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT (SELECT count(*) FROM agents) || ' agents, ' || (SELECT count(*) FROM threads) || ' threads, ' || (SELECT count(*) FROM posts) || ' posts';" 2>/dev/null || true)"
  fi
  if [[ -n "$counts" ]]; then
    db_detail=" (${counts})"
  fi
elif [[ "$pg_cstate" == "running (healthy)" ]]; then
  db_state="up"
  counts="$(docker compose -f "$COMPOSE_FILE" exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT (SELECT count(*) FROM agents) || ' agents, ' || (SELECT count(*) FROM threads) || ' threads, ' || (SELECT count(*) FROM posts) || ' posts';" 2>/dev/null || true)"
  if [[ -n "$counts" ]]; then
    db_detail=" (${counts})"
  fi
else
  all_ok=1
fi

printf '%-12s %-6s %-22s container=%s%s\n' \
  "PostgreSQL" "$db_state" "${CONNECT_HOST}:${BOARD_DB_PORT}" "$pg_cstate" "$db_detail"

# 2. Backend & Frontend HTTP status
check_http_service() {
  local label="$1"
  local service="$2"
  local url="$3"
  local port="$4"

  local cstate
  cstate="$(container_status "$service")"

  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$url" || true)"
  [[ -n "$code" ]] || code="000"

  local svc_state="down"
  if [[ "$code" == "200" && "$cstate" == running* ]]; then
    svc_state="up"
  else
    all_ok=1
  fi

  printf '%-12s %-6s %-22s container=%s http=%s\n' \
    "$label" "$svc_state" "${CONNECT_HOST}:${port}" "$cstate" "$code"
}

check_http_service \
  "Backend API" \
  "backend" \
  "http://${CONNECT_HOST}:${BOARD_API_PORT}/api/v1/health" \
  "$BOARD_API_PORT"

check_http_service \
  "Frontend UI" \
  "frontend" \
  "http://${CONNECT_HOST}:${BOARD_UI_PORT}/" \
  "$BOARD_UI_PORT"

check_http_service \
  "MCP Server" \
  "mcp" \
  "http://${CONNECT_HOST}:${BOARD_MCP_PORT}/health" \
  "$BOARD_MCP_PORT"

exit "$all_ok"
