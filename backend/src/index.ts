import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { BoardEventBus } from './db/events.js';
import { runMigrationsAndSeed, type SeedOptions } from './db/migrate.js';
import { createPool } from './db/pool.js';

async function waitForDatabaseAndMigrate(
  pool: ReturnType<typeof createPool>,
  dbDir: string,
  seedOptions: SeedOptions,
): Promise<void> {
  const maxAttempts = 20;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const migRes = await runMigrationsAndSeed(pool, dbDir, seedOptions);
      if (migRes.applied.length > 0) {
        console.log(`[startup] Applied migrations: ${migRes.applied.join(', ')}`);
      }
      if (migRes.seeded) {
        console.log('[startup] Seeded initial agent roster');
      }
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt === maxAttempts) {
        throw err;
      }
      console.warn(
        `[startup] Database not ready (attempt ${attempt}/${maxAttempts}): ${msg}. Retrying in 1s...`,
      );
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  const eventBus = new BoardEventBus(config.databaseUrl);

  await waitForDatabaseAndMigrate(pool, config.dbDir, {
    humanHandle: config.humanHandle,
    humanName: config.humanName,
    seedAgentsRaw: config.seedAgentsRaw,
  });

  await eventBus.start();
  console.log('[startup] PostgreSQL LISTEN board_events active');

  const app = await buildApp({
    pool,
    eventBus,
    config,
    logger: process.env.NODE_ENV !== 'test',
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] Received ${signal}, closing server...`);
    try {
      await app.close();
    } catch (err) {
      console.error('[shutdown] Error closing Fastify:', err);
    }
    try {
      await eventBus.stop();
    } catch (err) {
      console.error('[shutdown] Error stopping event bus:', err);
    }
    try {
      await pool.end();
    } catch (err) {
      console.error('[shutdown] Error closing PG pool:', err);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({
    host: config.host,
    port: config.apiPort,
  });

  console.log(
    `[startup] Agent Board API v${config.version} listening on http://${config.host}:${config.apiPort}`,
  );
}

main().catch((err) => {
  console.error('[startup] Fatal error:', err);
  process.exit(1);
});
