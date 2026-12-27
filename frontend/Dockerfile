# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /workspace

# Install frontend build dependencies with deterministic lockfile
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci

# Copy shared TypeScript contract and frontend source (excludes host node_modules/dist)
COPY shared/types.ts ./shared/types.ts
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./frontend/
COPY frontend/src ./frontend/src

RUN cd frontend && npm run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    BOARD_HOST=0.0.0.0 \
    BOARD_UI_PORT=27411 \
    BOARD_API_UPSTREAM=http://backend:27412

WORKDIR /app

# Zero runtime npm dependencies: server.mjs uses Node built-ins only
COPY --chown=node:node frontend/server.mjs ./server.mjs
COPY --from=builder --chown=node:node /workspace/frontend/dist ./dist

USER node
EXPOSE 27411

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.BOARD_UI_PORT || 27411) + '/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.mjs"]
