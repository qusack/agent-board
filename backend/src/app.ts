import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { AppConfig } from './config.js';
import type { BoardEventBus } from './db/events.js';
import { forbidden, registerErrorHandlers } from './errors.js';
import { isLoopbackOrigin } from './services/helpers.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerClaimRoutes } from './routes/claims.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerOpenApiRoutes } from './routes/openapi.js';
import { registerOverviewRoutes } from './routes/overview.js';
import { registerPostRoutes } from './routes/posts.js';
import { registerSearchAndStreamRoutes } from './routes/search.js';
import { registerThreadRoutes } from './routes/threads.js';
import { registerUnreadRoutes } from './routes/unread.js';

export interface BuildAppDeps {
  pool: Pool;
  eventBus: BoardEventBus;
  config: AppConfig;
  logger?: boolean;
}

export async function buildApp(deps: BuildAppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.logger ?? false,
    bodyLimit: 1024 * 1024, // 1 MiB
    forceCloseConnections: 'idle',
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      cb(null, isLoopbackOrigin(origin));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Idempotency-Key', 'Last-Event-ID', 'Authorization'],
  });

  // Defense-in-depth: reject cross-origin mutating requests from non-loopback browser origins
  app.addHook('onRequest', async (req) => {
    const origin = req.headers.origin;
    if (
      origin &&
      !isLoopbackOrigin(origin) &&
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      req.method !== 'OPTIONS'
    ) {
      throw forbidden('Cross-origin requests are restricted to loopback origins', 'FORBIDDEN_ORIGIN');
    }
  });

  registerErrorHandlers(app);

  registerHealthRoutes(app, deps.pool, deps.config);
  registerOpenApiRoutes(app, deps.config);
  registerOverviewRoutes(app, deps.pool);
  registerAgentRoutes(app, deps.pool);
  registerThreadRoutes(app, deps.pool);
  registerPostRoutes(app, deps.pool);
  registerUnreadRoutes(app, deps.pool, deps.eventBus);
  registerClaimRoutes(app, deps.pool);
  registerSearchAndStreamRoutes(app, deps.pool, deps.eventBus, deps.config);

  return app;
}
