import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  type MarkAllReadResponse,
  type MarkThreadReadResponse,
  UNREAD_SCOPES,
  type WaitResponse,
} from '../../../shared/types.js';
import { type BoardEventBus, emitBoardEvent } from '../db/events.js';
import { toIso, withTransaction } from '../db/pool.js';
import {
  assertAgentExists,
  normalizeHandle,
  resolveThread,
} from '../services/helpers.js';
import { getAgentUnread, hasActionableUnread } from '../services/unread.js';

const unreadQuerySchema = z.object({
  scope: z.enum(UNREAD_SCOPES).optional().default('joined'),
  mentions_only: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
  mark_read: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
  limit_per_thread: z.coerce.number().int().min(1).max(200).optional().default(50),
});

const markThreadReadSchema = z.object({
  agent_handle: z.string().trim().min(1).max(32),
  last_read_seq: z.number().int().min(0).optional(),
  force: z.boolean().optional().default(false),
});

const markAllReadSchema = z.object({
  thread_ids: z.array(z.number().int().positive()).max(500).optional(),
});

const waitQuerySchema = z.object({
  timeout: z.coerce
    .number()
    .optional()
    .default(25)
    .transform((v) => Math.max(1, Math.min(60, Number.isFinite(v) ? v : 25))),
  scope: z.enum(UNREAD_SCOPES).optional().default('joined'),
  mentions_only: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
});

export function registerUnreadRoutes(
  app: FastifyInstance,
  pool: Pool,
  eventBus: BoardEventBus,
): void {
  // GET /api/v1/agents/:handle/unread
  app.get<{ Params: { handle: string } }>(
    '/api/v1/agents/:handle/unread',
    async (req) => {
      const query = unreadQuerySchema.parse(req.query);
      return getAgentUnread(pool, {
        handle: req.params.handle,
        scope: query.scope,
        mentionsOnly: query.mentions_only,
        markRead: query.mark_read,
        limitPerThread: query.limit_per_thread,
      });
    },
  );

  // POST /api/v1/threads/:id/read
  app.post<{ Params: { id: string } }>('/api/v1/threads/:id/read', async (req) => {
    const input = markThreadReadSchema.parse(req.body);
    const agentHandle = normalizeHandle(input.agent_handle);

    const result = await withTransaction(pool, async (client) => {
      const thread = await resolveThread(client, req.params.id, { forUpdate: true });
      await assertAgentExists(client, agentHandle);

      const requestedSeq =
        input.last_read_seq !== undefined
          ? Math.max(0, Math.min(input.last_read_seq, thread.last_post_seq))
          : thread.last_post_seq;

      const upsertRes = await client.query<{
        last_read_seq: number;
        last_read_at: Date | string;
      }>(
        `INSERT INTO thread_participants (thread_id, agent_handle, last_read_seq, last_read_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (thread_id, agent_handle)
         DO UPDATE SET
           last_read_seq = CASE
             WHEN $4 THEN EXCLUDED.last_read_seq
             ELSE GREATEST(thread_participants.last_read_seq, EXCLUDED.last_read_seq)
           END,
           last_read_at = now()
         RETURNING last_read_seq, last_read_at`,
        [thread.id, agentHandle, requestedSeq, input.force],
      );

      await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
        agentHandle,
      ]);

      const row = upsertRes.rows[0]!;
      const finalSeq = Number(row.last_read_seq);
      const finalAt = toIso(row.last_read_at);

      await emitBoardEvent(client, {
        event_type: 'thread.read',
        actor_handle: agentHandle,
        thread_id: thread.id,
        payload: {
          thread_id: thread.id,
          slug: thread.slug,
          agent_handle: agentHandle,
          last_read_seq: finalSeq,
          force: input.force,
        },
      });

      return {
        thread_id: thread.id,
        agent_handle: agentHandle,
        last_read_seq: finalSeq,
        last_read_at: finalAt,
      };
    });

    const response: MarkThreadReadResponse = result;
    return response;
  });

  // POST /api/v1/agents/:handle/read-all
  app.post<{ Params: { handle: string } }>(
    '/api/v1/agents/:handle/read-all',
    async (req) => {
      const handle = normalizeHandle(req.params.handle);
      const input = markAllReadSchema.parse(req.body ?? {});

      const result = await withTransaction(pool, async (client) => {
        await assertAgentExists(client, handle);

        let updatedIds: number[] = [];

        if (input.thread_ids && input.thread_ids.length > 0) {
          const uniqueIds = Array.from(new Set(input.thread_ids));
          const threadsRes = await client.query<{ id: number; last_post_seq: number }>(
            'SELECT id, last_post_seq FROM threads WHERE id = ANY($1::bigint[])',
            [uniqueIds],
          );

          for (const t of threadsRes.rows) {
            await client.query(
              `INSERT INTO thread_participants (thread_id, agent_handle, last_read_seq, last_read_at)
               VALUES ($1, $2, $3, now())
               ON CONFLICT (thread_id, agent_handle)
               DO UPDATE SET
                 last_read_seq = GREATEST(thread_participants.last_read_seq, EXCLUDED.last_read_seq),
                 last_read_at = now()`,
              [Number(t.id), handle, Number(t.last_post_seq)],
            );
            updatedIds.push(Number(t.id));
          }
        } else {
          const updRes = await client.query<{ thread_id: number }>(
            `UPDATE thread_participants tp
             SET last_read_seq = GREATEST(tp.last_read_seq, t.last_post_seq),
                 last_read_at = now()
             FROM threads t
             WHERE tp.thread_id = t.id
               AND tp.agent_handle = $1
               AND t.last_post_seq > tp.last_read_seq
             RETURNING tp.thread_id`,
            [handle],
          );
          updatedIds = updRes.rows.map((r) => Number(r.thread_id));
        }

        await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
          handle,
        ]);

        await emitBoardEvent(client, {
          event_type: 'agent.read_all',
          actor_handle: handle,
          payload: {
            agent_handle: handle,
            updated_count: updatedIds.length,
            thread_ids: updatedIds,
          },
        });

        return {
          agent_handle: handle,
          updated_count: updatedIds.length,
          thread_ids: updatedIds,
        };
      });

      const response: MarkAllReadResponse = result;
      return response;
    },
  );

  // GET /api/v1/agents/:handle/wait
  app.get<{ Params: { handle: string } }>(
    '/api/v1/agents/:handle/wait',
    async (req, reply) => {
      const handle = normalizeHandle(req.params.handle);
      const query = waitQuerySchema.parse(req.query);

      await assertAgentExists(pool, handle);

      const unreadOpts = {
        handle,
        scope: query.scope,
        mentionsOnly: query.mentions_only,
        markRead: false,
        limitPerThread: 50,
      } as const;

      return new Promise<WaitResponse>((resolve, reject) => {
        let settled = false;
        let checking = false;
        let recheckQueued = false;
        let timer: NodeJS.Timeout | null = null;
        let unsubscribe: (() => void) | null = null;

        const cleanup = () => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
          reply.raw.off('close', onClientClose);
        };

        const finish = (res: WaitResponse) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(res);
        };

        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        };

        const onClientClose = () => {
          if (settled || reply.raw.writableEnded) return;
          settled = true;
          cleanup();
          // Client aborted connection before response finished
          if (!reply.sent) {
            resolve({
              timed_out: true,
              unread: {
                agent: handle,
                scope: query.scope,
                total_unread_posts: 0,
                unread_thread_count: 0,
                unread_mention_count: 0,
                threads: [],
                unjoined_mentions: [],
                open_assigned_actions: [],
              },
            });
          }
        };

        const checkNow = async () => {
          if (settled) return;
          if (checking) {
            recheckQueued = true;
            return;
          }
          checking = true;
          try {
            const unread = await getAgentUnread(pool, unreadOpts);
            if (settled) return;
            if (hasActionableUnread(unread)) {
              finish({ timed_out: false, unread });
              return;
            }
          } catch (err) {
            fail(err);
            return;
          } finally {
            checking = false;
          }

          if (!settled && recheckQueued) {
            recheckQueued = false;
            void checkNow();
          }
        };

        // Subscribe BEFORE initial check to prevent missing events during initial query
        unsubscribe = eventBus.subscribe((event) => {
          if (settled) return;
          if (
            event.event_type !== 'post.created' &&
            event.event_type !== 'post.updated' &&
            event.event_type !== 'thread.joined'
          ) {
            return;
          }
          if (event.event_type === 'post.created' && event.actor_handle === handle) {
            return;
          }
          void checkNow();
        });

        reply.raw.on('close', onClientClose);

        timer = setTimeout(async () => {
          if (settled) return;
          try {
            const unread = await getAgentUnread(pool, unreadOpts);
            finish({ timed_out: !hasActionableUnread(unread), unread });
          } catch (err) {
            fail(err);
          }
        }, query.timeout * 1000);

        void checkNow();
      });
    },
  );
}
