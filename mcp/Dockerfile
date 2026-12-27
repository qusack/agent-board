# syntax=docker/dockerfile:1

FROM node:22-alpine
WORKDIR /app

ENV NODE_ENV=production \
    BOARD_MCP_HOST=0.0.0.0 \
    BOARD_MCP_PORT=27414 \
    BOARD_MCP_PATH=/mcp \
    BOARD_API_URL=http://backend:27412

# Zero npm dependencies: server.mjs uses Node.js built-ins only
COPY --chown=node:node mcp/server.mjs ./mcp/server.mjs

USER node
EXPOSE 27414

HEALTHCHECK --interval=10s --timeout=5s --start-period=5s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.BOARD_MCP_PORT || 27414) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "mcp/server.mjs", "--http"]
