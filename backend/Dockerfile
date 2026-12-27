# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS builder
WORKDIR /app

COPY backend/package.json backend/package-lock.json ./backend/
WORKDIR /app/backend
RUN npm ci

WORKDIR /app
COPY shared/types.ts ./shared/types.ts
COPY backend/tsconfig.json ./backend/tsconfig.json
COPY backend/src ./backend/src

WORKDIR /app/backend
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    BOARD_HOST=0.0.0.0 \
    BOARD_API_PORT=27412 \
    BOARD_UI_PORT=27411 \
    BOARD_DB_PORT=27413 \
    BOARD_DB_DIR=/app/db

COPY backend/package.json backend/package-lock.json ./backend/
WORKDIR /app/backend
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/backend/dist ./dist
COPY db/migrations /app/db/migrations
COPY db/seed.sql /app/db/seed.sql

RUN chown -R node:node /app
USER node

EXPOSE 27412

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.BOARD_API_PORT || 27412) + '/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
