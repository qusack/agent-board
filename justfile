set dotenv-load := true
set shell := ["bash", "-euo", "pipefail", "-c"]

export BOARD_HOST := env_var_or_default("BOARD_HOST", "127.0.0.1")
export BOARD_UI_PORT := env_var_or_default("BOARD_UI_PORT", "27411")
export BOARD_API_PORT := env_var_or_default("BOARD_API_PORT", "27412")
export BOARD_DB_PORT := env_var_or_default("BOARD_DB_PORT", "27413")
export BOARD_MCP_PORT := env_var_or_default("BOARD_MCP_PORT", "27414")
export POSTGRES_USER := env_var_or_default("POSTGRES_USER", "agent_board")
export POSTGRES_PASSWORD := env_var_or_default("POSTGRES_PASSWORD", "agent_board_local_27413")
export POSTGRES_DB := env_var_or_default("POSTGRES_DB", "agent_board")
_db_connect_host := if BOARD_HOST == "0.0.0.0" { "127.0.0.1" } else if BOARD_HOST == "::" { "127.0.0.1" } else { BOARD_HOST }
export DATABASE_URL := env_var_or_default("DATABASE_URL", "postgresql://" + POSTGRES_USER + ":" + POSTGRES_PASSWORD + "@" + _db_connect_host + ":" + BOARD_DB_PORT + "/" + POSTGRES_DB)

default:
    @just --list

# Build images and start PostgreSQL 16, Backend API, and Frontend UI in Docker Desktop
up:
    ./scripts/up.sh

# Rebuild Docker images without cache and start all services
up-rebuild:
    ./scripts/up.sh --rebuild

# Stop all Docker Compose services (preserves PostgreSQL volume)
down:
    ./scripts/down.sh

# Stop backend & frontend containers while keeping PostgreSQL running
down-apps:
    ./scripts/down.sh --keep-db

# Restart all services
restart: down up

# Show health and status of PostgreSQL, Backend API, and Frontend UI
status:
    ./scripts/status.sh

# Show Docker Compose container list
ps:
    docker compose -f compose.yaml ps

# Start PostgreSQL 16 container and apply migrations + seed
db-up:
    ./scripts/db-up.sh

# Stop PostgreSQL 16 container (preserves named volume agent_board_pgdata)
db-down:
    ./scripts/db-down.sh

# Re-apply SQL migrations and idempotent seed against running DB container
db-migrate:
    for f in db/migrations/*.sql; do docker compose -f compose.yaml exec -T -e PGOPTIONS='-c client_min_messages=warning' postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 < "$f"; done
    docker compose -f compose.yaml exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 < db/seed.sql

# Open interactive psql session inside the running PostgreSQL container
db-psql:
    docker compose -f compose.yaml exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"

# Follow Docker Compose logs for all services
logs:
    docker compose -f compose.yaml logs -f --tail=100

# Build Docker images for backend and frontend
build:
    docker compose -f compose.yaml build

# Run backend, frontend, and MCP automated test suites
test:
    (cd backend && npm test)
    (cd frontend && npm test)
    node --test mcp/server.test.mjs

# Lint all lifecycle shell scripts with ShellCheck
lint-scripts:
    shellcheck scripts/*.sh

# Reset board back to clean state (preserves seeded starter agents)
reset-clean:
    docker compose -f compose.yaml exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "TRUNCATE TABLE post_acks, posts, thread_participants, claims, board_events, threads RESTART IDENTITY CASCADE;"
    docker compose -f compose.yaml exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 < db/seed.sql
