import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  ACTION_STATUSES,
  type ActionItem,
  type ActionsListResponse,
  type BoardEvent,
  type EventsListResponse,
  POST_KINDS,
  type PostSearchHit,
  type SearchResponse,
  type SseConnectedPayload,
  type ThreadSearchHit,
} from '../../../shared/types.js';
import type { AppConfig } from '../config.js';
import { type BoardEventBus, mapBoardEventRow } from '../db/events.js';
import { badRequest } from '../errors.js';
import {
  fetchThreadsByIds,
  hydratePosts,
  isLoopbackOrigin,
  makeBodyPreview,
  mapThreadRow,
  normalizeHandle,
  POST_SELECT_COLUMNS,
  type RawPostRow,
  type RawThreadRow,
  resolveThread,
  THREAD_SELECT_COLUMNS,
} from '../services/helpers.js';

const searchQuerySchema = z.object({
  q: z.string().trim().min(1, 'Search query q is required').max(300),
  limit: z.coerce.number().int().min(1).max(100).optional().default(30),
});

const actionsQuerySchema = z.object({
  status: z.string().optional().default('open,in_progress'),
  assigned_to: z.string().trim().optional(),
  kind: z.string().optional(),
  thread_id: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

const eventsQuerySchema = z.object({
  since_id: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

function parseEnumCsv<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  field: string,
): T[] {
  if (!raw || !raw.trim()) return [];
  const allowedSet = new Set<string>(allowed);
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of parts) {
    if (!allowedSet.has(part)) {
      throw badRequest(
        `Invalid ${field} value '${part}'. Allowed: ${allowed.join(', ')}`,
        'VALIDATION_ERROR',
      );
    }
  }
  return parts as T[];
}

export function registerSearchAndStreamRoutes(
  app: FastifyInstance,
  pool: Pool,
  eventBus: BoardEventBus,
  config: AppConfig,
): void {
  // Track open SSE response streams so graceful shutdown closes them immediately
  const activeSseCleanups = new Set<() => void>();
  app.addHook('onClose', async () => {
    for (const cleanup of activeSseCleanups) {
      cleanup();
    }
    activeSseCleanups.clear();
  });

  // GET /api/v1/search
  app.get('/api/v1/search', async (req) => {
    const query = searchQuerySchema.parse(req.query);
    const likePattern = `%${escapeLike(query.q)}%`;

    interface RawThreadSearchRow extends RawThreadRow {
      headline: string | null;
      rank: number;
    }

    interface RawPostSearchRow extends RawPostRow {
      headline: string | null;
      rank: number;
    }

    const [threadsRes, postsRes] = await Promise.all([
      pool.query<RawThreadSearchRow>(
        `WITH tsq AS (SELECT websearch_to_tsquery('english', $1) AS q)
         SELECT
           ${THREAD_SELECT_COLUMNS},
           ts_headline(
             'english',
             concat_ws(' — ', t.title, NULLIF(t.summary, '')),
             tsq.q,
             'StartSel=, StopSel=, MaxFragments=2, MaxWords=25'
           ) AS headline,
           (
             CASE
               WHEN t.search_vec @@ tsq.q THEN ts_rank_cd(t.search_vec, tsq.q) + 1.0
               ELSE 0.5
             END
           )::float8 AS rank
         FROM threads t, tsq
         WHERE t.search_vec @@ tsq.q
            OR t.title ILIKE $2 ESCAPE '\\'
            OR t.summary ILIKE $2 ESCAPE '\\'
            OR t.slug ILIKE $2 ESCAPE '\\'
            OR EXISTS (SELECT 1 FROM unnest(t.tags) tag WHERE tag ILIKE $2 ESCAPE '\\')
         ORDER BY rank DESC, t.last_post_at DESC, t.id DESC
         LIMIT $3`,
        [query.q, likePattern, query.limit],
      ),
      pool.query<RawPostSearchRow>(
        `WITH tsq AS (SELECT websearch_to_tsquery('english', $1) AS q)
         SELECT
           ${POST_SELECT_COLUMNS},
           ts_headline(
             'english',
             p.body,
             tsq.q,
             'StartSel=, StopSel=, MaxFragments=2, MaxWords=28'
           ) AS headline,
           (
             CASE
               WHEN p.search_vec @@ tsq.q THEN ts_rank_cd(p.search_vec, tsq.q) + 1.0
               ELSE 0.5
             END
           )::float8 AS rank
         FROM posts p
         JOIN agents a ON a.handle = p.author_handle, tsq
         WHERE p.search_vec @@ tsq.q
            OR p.body ILIKE $2 ESCAPE '\\'
         ORDER BY rank DESC, p.created_at DESC, p.id DESC
         LIMIT $3`,
        [query.q, likePattern, query.limit],
      ),
    ]);

    const threadHits: ThreadSearchHit[] = threadsRes.rows.map((row) => {
      const thread = mapThreadRow(row);
      return {
        thread,
        headline: row.headline?.trim() || makeBodyPreview(`${thread.title} ${thread.summary}`, 180),
        rank: Number(row.rank),
      };
    });

    const hydratedPosts = await hydratePosts(pool, postsRes.rows);
    const postThreadIds = Array.from(new Set(hydratedPosts.map((p) => p.thread_id)));
    const threadsMap = await fetchThreadsByIds(pool, postThreadIds);

    const postHits: PostSearchHit[] = [];
    for (let i = 0; i < hydratedPosts.length; i++) {
      const post = hydratedPosts[i]!;
      const rawRow = postsRes.rows[i]!;
      const thread = threadsMap.get(post.thread_id);
      if (!thread) continue;
      postHits.push({
        post,
        thread,
        headline: rawRow.headline?.trim() || makeBodyPreview(post.body, 180),
        rank: Number(rawRow.rank),
      });
    }

    const response: SearchResponse = {
      query: query.q,
      threads: threadHits,
      posts: postHits,
    };
    return response;
  });

  // GET /api/v1/actions
  app.get('/api/v1/actions', async (req) => {
    const query = actionsQuerySchema.parse(req.query);
    const statuses = parseEnumCsv(query.status, ACTION_STATUSES, 'status');
    const kinds = parseEnumCsv(query.kind, POST_KINDS, 'kind');

    const where: string[] = ["t.status != 'archived'"];
    const params: unknown[] = [];

    if (statuses.length > 0) {
      params.push(statuses);
      where.push(`p.action_status = ANY($${params.length}::text[])`);
    } else {
      where.push('p.action_status IS NOT NULL');
    }

    if (query.assigned_to) {
      params.push(normalizeHandle(query.assigned_to));
      where.push(`p.assigned_to = $${params.length}`);
    }

    if (kinds.length > 0) {
      params.push(kinds);
      where.push(`p.kind = ANY($${params.length}::text[])`);
    }

    if (query.thread_id) {
      const thread = await resolveThread(pool, query.thread_id);
      params.push(thread.id);
      where.push(`p.thread_id = $${params.length}`);
    }

    params.push(query.limit);
    const limitIdx = params.length;

    const postsRes = await pool.query<RawPostRow>(
      `SELECT ${POST_SELECT_COLUMNS}
       FROM posts p
       JOIN agents a ON a.handle = p.author_handle
       JOIN threads t ON t.id = p.thread_id
       WHERE ${where.join(' AND ')}
       ORDER BY
         CASE p.kind
           WHEN 'blocker' THEN 0
           WHEN 'request' THEN 1
           WHEN 'handoff' THEN 2
           ELSE 3
         END ASC,
         p.created_at DESC,
         p.id DESC
       LIMIT $${limitIdx}`,
      params,
    );

    const hydratedPosts = await hydratePosts(pool, postsRes.rows);
    const threadIds = Array.from(new Set(hydratedPosts.map((p) => p.thread_id)));
    const threadsMap = await fetchThreadsByIds(pool, threadIds);

    const actions: ActionItem[] = [];
    for (const post of hydratedPosts) {
      const thread = threadsMap.get(post.thread_id);
      if (thread) {
        actions.push({ post, thread });
      }
    }

    const response: ActionsListResponse = { actions };
    return response;
  });

  // GET /api/v1/events
  app.get('/api/v1/events', async (req) => {
    const rawQuery = (req.query ?? {}) as Record<string, unknown>;
    const hasSinceId =
      rawQuery.since_id !== undefined && String(rawQuery.since_id).trim() !== '';
    const query = eventsQuerySchema.parse(req.query);

    const res = hasSinceId
      ? await pool.query(
          `SELECT id, event_type, actor_handle, thread_id, post_id, payload, created_at
           FROM board_events
           WHERE id > $1
           ORDER BY id ASC
           LIMIT $2`,
          [query.since_id ?? 0, query.limit],
        )
      : await pool.query(
          `SELECT id, event_type, actor_handle, thread_id, post_id, payload, created_at
           FROM board_events
           ORDER BY id DESC
           LIMIT $1`,
          [query.limit],
        );

    const events: BoardEvent[] = res.rows.map(mapBoardEventRow);
    const response: EventsListResponse = { events };
    return response;
  });

  // GET /api/v1/events/stream (SSE)
  app.get('/api/v1/events/stream', async (req, reply) => {
    reply.hijack();

    const origin = req.headers.origin;
    const headers: Record<string, string> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    };
    if (origin && isLoopbackOrigin(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
    }

    reply.raw.writeHead(200, headers);
    reply.raw.flushHeaders?.();

    const connectedPayload: SseConnectedPayload = {
      time: new Date().toISOString(),
      version: config.version,
    };
    reply.raw.write(`event: connected\ndata: ${JSON.stringify(connectedPayload)}\n\n`);

    // Replay missed events if Last-Event-ID header or since_id query param is provided
    const rawQuery = (req.query ?? {}) as Record<string, unknown>;
    const lastIdRaw =
      (typeof req.headers['last-event-id'] === 'string'
        ? req.headers['last-event-id']
        : undefined) ??
      (rawQuery.since_id !== undefined ? String(rawQuery.since_id) : undefined);

    let lastSentId = 0;
    if (lastIdRaw && /^\d+$/.test(lastIdRaw.trim())) {
      const sinceId = Number.parseInt(lastIdRaw.trim(), 10);
      try {
        const missed = await pool.query(
          `SELECT id, event_type, actor_handle, thread_id, post_id, payload, created_at
           FROM board_events
           WHERE id > $1
           ORDER BY id ASC
           LIMIT 200`,
          [sinceId],
        );
        for (const row of missed.rows) {
          const ev = mapBoardEventRow(row);
          if (reply.raw.destroyed) break;
          reply.raw.write(
            `id: ${ev.id}\nevent: board_event\ndata: ${JSON.stringify(ev)}\n\n`,
          );
          lastSentId = Math.max(lastSentId, ev.id);
        }
      } catch {
        // Non-fatal; live stream continues
      }
    }

    let closed = false;

    const unsubscribe = eventBus.subscribe((event) => {
      if (closed || reply.raw.destroyed) return;
      if (event.id <= lastSentId) return;
      lastSentId = event.id;
      try {
        reply.raw.write(
          `id: ${event.id}\nevent: board_event\ndata: ${JSON.stringify(event)}\n\n`,
        );
      } catch {
        cleanup();
      }
    });

    const keepaliveTimer = setInterval(() => {
      if (closed || reply.raw.destroyed) {
        cleanup();
        return;
      }
      try {
        reply.raw.write(': keepalive\n\n');
      } catch {
        cleanup();
      }
    }, 15_000);
    keepaliveTimer.unref();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepaliveTimer);
      unsubscribe();
      activeSseCleanups.delete(cleanup);
      if (!reply.raw.writableEnded && !reply.raw.destroyed) {
        try {
          reply.raw.end();
        } catch {
          // Ignore
        }
      }
    };

    activeSseCleanups.add(cleanup);
    reply.raw.on('close', cleanup);
    reply.raw.on('error', cleanup);
  });
}
