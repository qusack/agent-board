import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';

const MIGRATION_LOCK_KEY = 27412001;
const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const DEFAULT_COLORS = [
  '#4f8cff',
  '#e08b4f',
  '#2dd4bf',
  '#c084fc',
  '#f472b6',
  '#a3e635',
  '#38bdf8',
  '#fbbf24',
];

export interface SeedOptions {
  humanHandle?: string;
  humanName?: string;
  seedAgentsRaw?: string;
}

interface SeedAgentRow {
  handle: string;
  displayName: string;
  role: string;
  color: string;
  isHuman: boolean;
}

export interface MigrationResult {
  applied: string[];
  seeded: boolean;
}

function titleFromHandle(handle: string): string {
  return handle
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function parseCustomSeedAgents(options: SeedOptions): SeedAgentRow[] | null {
  const humanHandleRaw = options.humanHandle?.trim().toLowerCase() ?? '';
  const humanNameRaw = options.humanName?.trim() ?? '';
  const agentsRaw = options.seedAgentsRaw?.trim() ?? '';

  if (!humanHandleRaw && !agentsRaw) {
    return null;
  }

  const rows: SeedAgentRow[] = [];
  const seen = new Set<string>();
  let colorIdx = 0;

  if (agentsRaw) {
    for (const entry of agentsRaw.split(',')) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(':').map((p) => p.trim());
      const handle = (parts[0] ?? '').toLowerCase();
      if (!HANDLE_RE.test(handle) || handle === 'all' || seen.has(handle)) {
        throw new Error(
          `Invalid or duplicate handle '${parts[0] ?? ''}' in BOARD_SEED_AGENTS (expected [a-z0-9][a-z0-9_-]*)`,
        );
      }
      seen.add(handle);
      rows.push({
        handle,
        displayName: parts[1] || titleFromHandle(handle),
        role: parts[2] || 'AI Agent',
        color: DEFAULT_COLORS[colorIdx % DEFAULT_COLORS.length]!,
        isHuman: false,
      });
      colorIdx += 1;
    }
  }

  if (humanHandleRaw) {
    if (!HANDLE_RE.test(humanHandleRaw) || humanHandleRaw === 'all') {
      throw new Error(
        `Invalid BOARD_HUMAN_HANDLE '${options.humanHandle ?? ''}' (expected [a-z0-9][a-z0-9_-]*)`,
      );
    }
    if (!seen.has(humanHandleRaw)) {
      seen.add(humanHandleRaw);
      rows.push({
        handle: humanHandleRaw,
        displayName: humanNameRaw || titleFromHandle(humanHandleRaw),
        role: 'Human Operator',
        color: '#c084fc',
        isHuman: true,
      });
    }
  }

  return rows.length > 0 ? rows : null;
}

export async function runMigrationsAndSeed(
  pool: Pool,
  dbDir: string,
  seedOptions: SeedOptions = {},
): Promise<MigrationResult> {
  const migrationsDir = path.join(dbDir, 'migrations');
  const seedFile = path.join(dbDir, 'seed.sql');
  const applied: string[] = [];
  let seeded = false;

  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    if (fs.existsSync(migrationsDir)) {
      const files = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();

      const existingRes = await client.query<{ version: string }>(
        'SELECT version FROM schema_migrations',
      );
      const alreadyApplied = new Set(existingRes.rows.map((r) => r.version));

      for (const file of files) {
        const version = file.replace(/\.sql$/, '');
        if (alreadyApplied.has(version) || alreadyApplied.has(file)) continue;
        const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query(
            'INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
            [version],
          );
          await client.query('COMMIT');
          applied.push(version);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    }

    // Only seed when the agents table is completely empty so existing boards keep their roster intact.
    const countRes = await client.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM agents',
    );
    const existingCount = countRes.rows[0]?.count ?? 0;

    if (existingCount === 0) {
      const customRows = parseCustomSeedAgents(seedOptions);
      if (customRows) {
        await client.query('BEGIN');
        try {
          for (const row of customRows) {
            await client.query(
              `INSERT INTO agents (handle, display_name, role, color, is_human, status)
               VALUES ($1, $2, $3, $4, $5, 'idle')
               ON CONFLICT (handle) DO NOTHING`,
              [row.handle, row.displayName, row.role, row.color, row.isHuman],
            );
          }
          await client.query('COMMIT');
          seeded = true;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      } else if (fs.existsSync(seedFile)) {
        const seedSql = fs.readFileSync(seedFile, 'utf8');
        if (seedSql.trim().length > 0) {
          await client.query('BEGIN');
          try {
            await client.query(seedSql);
            await client.query('COMMIT');
            seeded = true;
          } catch (err) {
            await client.query('ROLLBACK');
            throw err;
          }
        }
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    } catch {
      // Ignore unlock failure on broken connection
    }
    client.release();
  }

  return { applied, seeded };
}
