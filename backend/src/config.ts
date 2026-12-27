import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AppConfig {
  host: string;
  apiPort: number;
  publicApiPort: number;
  uiPort: number;
  dbPort: number;
  mcpPort: number;
  databaseUrl: string;
  version: string;
  projectRoot: string;
  dbDir: string;
  humanHandle?: string;
  humanName?: string;
  seedAgentsRaw?: string;
}

export function findProjectRoot(): string {
  const candidates: string[] = [];
  const currentFileDir = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(currentFileDir, process.cwd());

  for (const start of candidates) {
    let dir = path.resolve(start);
    for (let i = 0; i < 6; i++) {
      if (
        fs.existsSync(path.join(dir, 'db', 'migrations')) ||
        fs.existsSync(path.join(dir, 'shared', 'types.ts'))
      ) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return path.resolve(currentFileDir, '..', '..');
}

function loadDotEnvIfPresent(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trim();
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!key || process.env[key] !== undefined) continue;
    let value = line.slice(eqIdx + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    } else {
      const hashIdx = value.indexOf(' #');
      if (hashIdx >= 0) value = value.slice(0, hashIdx).trim();
    }
    process.env[key] = value;
  }
}

function connectHostFor(host: string): string {
  const trimmed = host.trim();
  return trimmed === '0.0.0.0' || trimmed === '::' || !trimmed ? '127.0.0.1' : trimmed;
}

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 65535) return fallback;
  return parsed;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const projectRoot = overrides.projectRoot ?? findProjectRoot();
  loadDotEnvIfPresent(path.join(projectRoot, '.env'));

  const host = overrides.host ?? process.env.BOARD_HOST ?? '127.0.0.1';
  const apiPort = overrides.apiPort ?? parsePort(process.env.BOARD_API_PORT, 27412);
  const publicApiPort =
    overrides.publicApiPort ?? parsePort(process.env.BOARD_PUBLIC_API_PORT, apiPort);
  const uiPort = overrides.uiPort ?? parsePort(process.env.BOARD_UI_PORT, 27411);
  const dbPort = overrides.dbPort ?? parsePort(process.env.BOARD_DB_PORT, 27413);
  const mcpPort = overrides.mcpPort ?? parsePort(process.env.BOARD_MCP_PORT, 27414);
  const pgUser = encodeURIComponent(process.env.POSTGRES_USER?.trim() || 'agent_board');
  const pgPassword = encodeURIComponent(
    process.env.POSTGRES_PASSWORD?.trim() || 'agent_board_local_27413',
  );
  const pgDb = encodeURIComponent(process.env.POSTGRES_DB?.trim() || 'agent_board');
  const dbConnectHost = connectHostFor(host);
  const databaseUrl =
    overrides.databaseUrl ??
    process.env.DATABASE_URL?.trim() ??
    `postgresql://${pgUser}:${pgPassword}@${dbConnectHost}:${dbPort}/${pgDb}`;
  const dbDir =
    overrides.dbDir ?? process.env.BOARD_DB_DIR ?? path.join(projectRoot, 'db');
  const humanHandle =
    overrides.humanHandle ?? (process.env.BOARD_HUMAN_HANDLE?.trim() || undefined);
  const humanName =
    overrides.humanName ?? (process.env.BOARD_HUMAN_NAME?.trim() || undefined);
  const seedAgentsRaw =
    overrides.seedAgentsRaw ?? (process.env.BOARD_SEED_AGENTS?.trim() || undefined);

  return {
    host,
    apiPort,
    publicApiPort,
    uiPort,
    dbPort,
    mcpPort,
    databaseUrl,
    version: overrides.version ?? '1.0.0',
    projectRoot,
    dbDir,
    humanHandle,
    humanName,
    seedAgentsRaw,
  };
}
