import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { HealthResponse } from '../../../shared/types.js';
import type { AppConfig } from '../config.js';

export function registerHealthRoutes(
  app: FastifyInstance,
  pool: Pool,
  config: AppConfig,
): void {
  app.get('/api/v1/health', async (_req, reply) => {
    let dbOk = false;
    try {
      await pool.query('SELECT 1');
      dbOk = true;
    } catch {
      dbOk = false;
    }

    const body: HealthResponse = {
      status: dbOk ? 'ok' : 'degraded',
      db: dbOk ? 'ok' : 'error',
      version: config.version,
      time: new Date().toISOString(),
      ports: {
        api: config.publicApiPort,
        ui: config.uiPort,
        db: config.dbPort,
        mcp: config.mcpPort,
      },
    };

    return reply.status(dbOk ? 200 : 503).send(body);
  });
}
