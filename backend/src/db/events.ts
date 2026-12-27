import { EventEmitter } from 'node:events';
import pg from 'pg';
import type { BoardEvent, BoardEventType } from '../../../shared/types.js';
import { type QueryRunner, toIso } from './pool.js';

const CHANNEL_NAME = 'board_events';
const MAX_NOTIFY_BYTES = 7000;

export interface EmitEventInput {
  event_type: BoardEventType;
  actor_handle?: string | null;
  thread_id?: number | null;
  post_id?: number | null;
  payload?: Record<string, unknown>;
}

interface RawEventRow {
  id: number;
  event_type: BoardEventType;
  actor_handle: string | null;
  thread_id: number | null;
  post_id: number | null;
  payload: Record<string, unknown>;
  created_at: Date | string;
}

export function mapBoardEventRow(row: RawEventRow): BoardEvent {
  return {
    id: Number(row.id),
    event_type: row.event_type,
    actor_handle: row.actor_handle,
    thread_id: row.thread_id == null ? null : Number(row.thread_id),
    post_id: row.post_id == null ? null : Number(row.post_id),
    payload: row.payload ?? {},
    created_at: toIso(row.created_at),
  };
}

function buildSafeNotifyPayload(event: BoardEvent): string {
  const full = JSON.stringify(event);
  if (Buffer.byteLength(full, 'utf8') <= MAX_NOTIFY_BYTES) {
    return full;
  }
  const compact: BoardEvent = {
    ...event,
    payload: { truncated: true },
  };
  return JSON.stringify(compact);
}

/**
 * Inserts a durable row into `board_events` and calls `pg_notify('board_events', ...)`.
 * When executed inside a transaction, PostgreSQL delivers the notification ONLY upon COMMIT.
 */
export async function emitBoardEvent(
  runner: QueryRunner,
  input: EmitEventInput,
): Promise<BoardEvent> {
  const res = await runner.query<RawEventRow>(
    `INSERT INTO board_events (event_type, actor_handle, thread_id, post_id, payload)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING id, event_type, actor_handle, thread_id, post_id, payload, created_at`,
    [
      input.event_type,
      input.actor_handle ?? null,
      input.thread_id ?? null,
      input.post_id ?? null,
      JSON.stringify(input.payload ?? {}),
    ],
  );

  const event = mapBoardEventRow(res.rows[0]!);
  const notifyJson = buildSafeNotifyPayload(event);
  await runner.query('SELECT pg_notify($1, $2)', [CHANNEL_NAME, notifyJson]);
  return event;
}

export class BoardEventBus {
  private readonly databaseUrl: string;
  private readonly emitter = new EventEmitter();
  private client: pg.Client | null = null;
  private stopped = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectDelayMs = 500;
  private connected = false;

  constructor(databaseUrl: string) {
    this.databaseUrl = databaseUrl;
    this.emitter.setMaxListeners(500);
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public subscribe(listener: (event: BoardEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => {
      this.emitter.off('event', listener);
    };
  }

  public async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const client = this.client;
    this.client = null;
    if (client) {
      client.removeAllListeners();
      try {
        await client.end();
      } catch {
        // Ignore close errors during shutdown
      }
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;

    const client = new pg.Client({
      connectionString: this.databaseUrl,
      connectionTimeoutMillis: 10_000,
    });
    this.client = client;

    client.on('notification', (msg) => {
      if (msg.channel !== CHANNEL_NAME || !msg.payload) return;
      try {
        const parsed = JSON.parse(msg.payload) as BoardEvent;
        this.emitter.emit('event', parsed);
      } catch (err) {
        console.error('[events] Failed to parse pg_notify payload:', err);
      }
    });

    client.on('error', (err) => {
      if (this.stopped) return;
      this.connected = false;
      console.error('[events] LISTEN client error:', err.message);
      this.scheduleReconnect(client);
    });

    client.on('end', () => {
      if (this.stopped) return;
      this.connected = false;
      this.scheduleReconnect(client);
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL_NAME}`);
      this.connected = true;
      this.reconnectDelayMs = 500;
    } catch (err) {
      this.connected = false;
      console.error(
        '[events] Failed to connect LISTEN client:',
        err instanceof Error ? err.message : String(err),
      );
      this.scheduleReconnect(client);
      throw err;
    }
  }

  private scheduleReconnect(failedClient: pg.Client): void {
    if (this.stopped) return;
    if (this.client === failedClient) {
      this.client = null;
    }
    try {
      failedClient.removeAllListeners();
      void failedClient.end().catch(() => {});
    } catch {
      // Ignore
    }

    if (this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, 5_000);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped) return;
      void this.connect().catch(() => {
        // scheduleReconnect already called in connect() catch block
      });
    }, delay);
    this.reconnectTimer.unref();
  }
}
