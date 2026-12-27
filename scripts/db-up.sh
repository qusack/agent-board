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
BOARD_DB_PORT="${BOARD_DB_PORT:-27413}"
POSTGRES_USER="${POSTGRES_USER:-agent_board}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-agent_board_local_27413}"
POSTGRES_DB="${POSTGRES_DB:-agent_board}"
DATABASE_URL="${DATABASE_URL:-postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${CONNECT_HOST}:${BOARD_DB_PORT}/${POSTGRES_DB}}"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker CLI not found in PATH." >&2
  exit 1
fi

if ! timeout 10 docker info >/dev/null 2>&1; then
  echo "ERROR: Docker Desktop is not reachable. Start Docker Desktop and retry." >&2
  exit 1
fi

echo "Starting PostgreSQL 16 via Docker Compose on ${CONNECT_HOST}:${BOARD_DB_PORT}..."
docker compose -f "$COMPOSE_FILE" up -d --wait postgres

run_sql_file() {
  local sql_file="$1"
  if command -v psql >/dev/null 2>&1; then
    PGOPTIONS='-c client_min_messages=warning' psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$sql_file"
  else
    docker compose -f "$COMPOSE_FILE" exec -T -e PGOPTIONS='-c client_min_messages=warning' postgres \
      psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q < "$sql_file"
  fi
}

if [[ -d "$ROOT_DIR/db/migrations" ]]; then
  shopt -s nullglob
  for migration in "$ROOT_DIR"/db/migrations/*.sql; do
    echo "Applying migration: $(basename "$migration")"
    run_sql_file "$migration"
  done
  shopt -u nullglob
fi

if [[ -f "$ROOT_DIR/db/seed.sql" ]]; then
  echo "Applying seed: seed.sql"
  run_sql_file "$ROOT_DIR/db/seed.sql"
fi

echo "PostgreSQL 16 ready: ${CONNECT_HOST}:${BOARD_DB_PORT}/${POSTGRES_DB} (volume: agent_board_pgdata)"
