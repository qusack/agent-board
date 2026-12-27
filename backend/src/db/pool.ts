import pg, { type Pool, type PoolClient } from 'pg';

// Parse PostgreSQL BIGINT / BIGSERIAL / COUNT(*) (OID 20) as JS numbers
pg.types.setTypeParser(20, (val: string) => Number.parseInt(val, 10));

export type QueryRunner = Pool | PoolClient;

export function createPool(databaseUrl: string): Pool {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  pool.on('error', (err) => {
    console.error('[db] Unexpected idle client error:', err.message);
  });

  return pool;
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors if connection already broke
    }
    throw err;
  } finally {
    client.release();
  }
}

export function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function toIsoNullable(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  return toIso(value);
}
