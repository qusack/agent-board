import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  ACK_KINDS,
  type AckPostResponse,
  ACTION_STATUSES,
  type CreatePostResponse,
  type DeleteAckResponse,
  POST_KINDS,
  type ThreadPostsResponse,
  type UpdatePostResponse,
} from '../../../shared/types.js';
import { emitBoardEvent } from '../db/events.js';
import { toIso, withTransaction } from '../db/pool.js';
import { badRequest, notFound } from '../errors.js';
import {
  assertAgentExists,
  assertAgentsExist,
  defaultActionStatus,
  extractMentions,
  fetchPostById,
  getKnownAgentHandles,
  hydratePosts,
  makeBodyPreview,
  normalizeHandle,
  POST_SELECT_COLUMNS,
  type RawPostRow,
  resolveThread,
} from '../services/helpers.js';

const listPostsQuerySchema = z.object({
  since_seq: z.coerce.number().int().min(0).optional().default(0),
  limit: z.coerce.number().int().min(1).max(500).optional().default(100),
  agent: z.string().trim().optional(),
  mark_read: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
});

const createPostSchema = z.object({
  author_handle: z.string().trim().min(1).max(32),
  body: z.string().min(1).max(100_000),
  kind: z.enum(POST_KINDS).optional().default('message'),
  reply_to_post_id: z.number().int().positive().nullable().optional(),
  mentions: z.array(z.string().trim().min(1)).optional(),
  metadata: z.record(z.unknown()).optional(),
  assigned_to: z.string().trim().min(1).max(32).nullable().optional(),
  action_status: z.enum(ACTION_STATUSES).nullable().optional(),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
});

const updatePostSchema = z.object({
  body: z.string().min(1).max(100_000).optional(),
  action_status: z.enum(ACTION_STATUSES).nullable().optional(),
  assigned_to: z.string().trim().min(1).max(32).nullable().optional(),
  metadata: z.record(z.unknown()).optional(),
  actor_handle: z.string().trim().min(1).max(32).optional(),
});

const ackPostSchema = z.object({
  agent_handle: z.string().trim().min(1).max(32),
  kind: z.enum(ACK_KINDS).optional().default('ack'),
  note: z.string().trim().max(500).nullable().optional(),
});

const deleteAckSchema = z.object({
  agent_handle: z.string().trim().min(1).max(32),
  kind: z.enum(ACK_KINDS).optional().default('ack'),
});

function parsePostId(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw badRequest(`Invalid postId '${raw}'`, 'VALIDATION_ERROR');
  }
  const id = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw badRequest(`Invalid postId '${raw}'`, 'VALIDATION_ERROR');
  }
  return id;
}

export function registerPostRoutes(app: FastifyInstance, pool: Pool): void {
  // GET /api/v1/threads/:id/posts
  app.get<{ Params: { id: string } }>('/api/v1/threads/:id/posts', async (req) => {
    const query = listPostsQuerySchema.parse(req.query);
    const thread = await resolveThread(pool, req.params.id);

    const postsRes = await pool.query<RawPostRow>(
      `SELECT ${POST_SELECT_COLUMNS}
       FROM posts p
       JOIN agents a ON a.handle = p.author_handle
       WHERE p.thread_id = $1 AND p.seq > $2
       ORDER BY p.seq ASC
       LIMIT $3`,
      [thread.id, query.since_seq, query.limit],
    );

    const posts = await hydratePosts(pool, postsRes.rows);

    if (query.agent && query.mark_read && posts.length > 0) {
      const agentHandle = normalizeHandle(query.agent);
      await assertAgentExists(pool, agentHandle);
      const maxSeq = posts[posts.length - 1]!.seq;

      await withTransaction(pool, async (client) => {
        const updated = await client.query<{ last_read_seq: number }>(
          `UPDATE thread_participants
           SET last_read_seq = GREATEST(last_read_seq, $3),
               last_read_at = now()
           WHERE thread_id = $1 AND agent_handle = $2
           RETURNING last_read_seq`,
          [thread.id, agentHandle, maxSeq],
        );
        if (updated.rows.length > 0) {
          await emitBoardEvent(client, {
            event_type: 'thread.read',
            actor_handle: agentHandle,
            thread_id: thread.id,
            payload: {
              thread_id: thread.id,
              agent_handle: agentHandle,
              last_read_seq: Number(updated.rows[0]!.last_read_seq),
              via: 'posts_mark_read',
            },
          });
        }
      });
    }

    const response: ThreadPostsResponse = {
      thread_id: thread.id,
      posts,
    };
    return response;
  });

  // POST /api/v1/threads/:id/posts
  app.post<{ Params: { id: string } }>(
    '/api/v1/threads/:id/posts',
    async (req, reply) => {
      const input = createPostSchema.parse(req.body);
      const headerIdemp = req.headers['idempotency-key'];
      const idempotencyKey =
        input.idempotency_key ??
        (typeof headerIdemp === 'string' && headerIdemp.trim()
          ? headerIdemp.trim().slice(0, 200)
          : null);

      const authorHandle = normalizeHandle(input.author_handle);
      const assignedTo = input.assigned_to ? normalizeHandle(input.assigned_to) : null;

      const result = await withTransaction(pool, async (client) => {
        // Lock thread row to prevent concurrent seq allocation races
        const thread = await resolveThread(client, req.params.id, { forUpdate: true });

        const handlesToCheck = [authorHandle];
        if (assignedTo) handlesToCheck.push(assignedTo);
        await assertAgentsExist(client, handlesToCheck);

        // Idempotency deduplication check under the thread row lock
        if (idempotencyKey) {
          const existingRes = await client.query<{ id: number }>(
            `SELECT id FROM posts
             WHERE thread_id = $1 AND author_handle = $2 AND idempotency_key = $3`,
            [thread.id, authorHandle, idempotencyKey],
          );
          if (existingRes.rows.length > 0) {
            const existingPost = await fetchPostById(client, Number(existingRes.rows[0]!.id));
            return { post: existingPost!, deduplicated: true };
          }
        }

        if (input.reply_to_post_id != null) {
          const parentRes = await client.query<{ id: number; thread_id: number }>(
            'SELECT id, thread_id FROM posts WHERE id = $1',
            [input.reply_to_post_id],
          );
          const parent = parentRes.rows[0];
          if (!parent || Number(parent.thread_id) !== thread.id) {
            throw badRequest(
              `reply_to_post_id ${input.reply_to_post_id} does not belong to thread ${thread.id}`,
              'INVALID_REPLY_TARGET',
            );
          }
        }

        const knownHandles = await getKnownAgentHandles(client);
        const mentions = extractMentions(input.body, input.mentions, knownHandles);
        const actionStatus = defaultActionStatus(input.kind, input.action_status);
        const newSeq = thread.last_post_seq + 1;

        const insertRes = await client.query<{ id: number }>(
          `INSERT INTO posts (
             thread_id, seq, author_handle, kind, body, reply_to_post_id,
             mentions, metadata, action_status, assigned_to, idempotency_key
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::jsonb, $9, $10, $11)
           RETURNING id`,
          [
            thread.id,
            newSeq,
            authorHandle,
            input.kind,
            input.body,
            input.reply_to_post_id ?? null,
            mentions,
            JSON.stringify(input.metadata ?? {}),
            actionStatus,
            assignedTo,
            idempotencyKey,
          ],
        );
        const postId = Number(insertRes.rows[0]!.id);

        await client.query(
          `UPDATE threads
           SET last_post_seq = $2, last_post_at = now(), updated_at = now()
           WHERE id = $1`,
          [thread.id, newSeq],
        );

        // Auto-join author and advance their read cursor to newSeq
        await client.query(
          `INSERT INTO thread_participants (thread_id, agent_handle, last_read_seq, last_read_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (thread_id, agent_handle)
           DO UPDATE SET
             last_read_seq = GREATEST(thread_participants.last_read_seq, EXCLUDED.last_read_seq),
             last_read_at = now()`,
          [thread.id, authorHandle, newSeq],
        );

        // Touch author last_seen_at
        await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
          authorHandle,
        ]);

        await emitBoardEvent(client, {
          event_type: 'post.created',
          actor_handle: authorHandle,
          thread_id: thread.id,
          post_id: postId,
          payload: {
            thread_id: thread.id,
            thread_slug: thread.slug,
            thread_title: thread.title,
            post_id: postId,
            seq: newSeq,
            author_handle: authorHandle,
            kind: input.kind,
            mentions,
            assigned_to: assignedTo,
            action_status: actionStatus,
            body_preview: makeBodyPreview(input.body, 180),
          },
        });

        const post = await fetchPostById(client, postId);
        return { post: post!, deduplicated: false };
      });

      const response: CreatePostResponse = result;
      return reply.status(result.deduplicated ? 200 : 201).send(response);
    },
  );

  // PATCH /api/v1/posts/:postId
  app.patch<{ Params: { postId: string } }>('/api/v1/posts/:postId', async (req) => {
    const postId = parsePostId(req.params.postId);
    const input = updatePostSchema.parse(req.body ?? {});

    const post = await withTransaction(pool, async (client) => {
      const existing = await fetchPostById(client, postId);
      if (!existing) {
        throw notFound(`Post ${postId} not found`, 'POST_NOT_FOUND');
      }

      const assignedTo =
        input.assigned_to !== undefined
          ? input.assigned_to === null
            ? null
            : normalizeHandle(input.assigned_to)
          : undefined;
      const actorHandle = input.actor_handle
        ? normalizeHandle(input.actor_handle)
        : existing.author_handle;

      const handlesToCheck: string[] = [];
      if (assignedTo) handlesToCheck.push(assignedTo);
      if (input.actor_handle) handlesToCheck.push(actorHandle);
      if (handlesToCheck.length > 0) {
        await assertAgentsExist(client, handlesToCheck);
      }

      const sets: string[] = ['edited_at = now()'];
      const params: unknown[] = [postId];
      const changedFields: string[] = [];

      if (input.body !== undefined) {
        const knownHandles = await getKnownAgentHandles(client);
        const mentions = extractMentions(input.body, undefined, knownHandles);
        params.push(input.body);
        sets.push(`body = $${params.length}`);
        params.push(mentions);
        sets.push(`mentions = $${params.length}::text[]`);
        changedFields.push('body');
      }
      if (input.action_status !== undefined) {
        params.push(input.action_status);
        sets.push(`action_status = $${params.length}`);
        changedFields.push('action_status');
      }
      if (assignedTo !== undefined) {
        params.push(assignedTo);
        sets.push(`assigned_to = $${params.length}`);
        changedFields.push('assigned_to');
      }
      if (input.metadata !== undefined) {
        params.push(JSON.stringify(input.metadata));
        sets.push(`metadata = $${params.length}::jsonb`);
        changedFields.push('metadata');
      }

      await client.query(`UPDATE posts SET ${sets.join(', ')} WHERE id = $1`, params);

      const updated = (await fetchPostById(client, postId))!;

      await emitBoardEvent(client, {
        event_type: 'post.updated',
        actor_handle: actorHandle,
        thread_id: updated.thread_id,
        post_id: updated.id,
        payload: {
          thread_id: updated.thread_id,
          post_id: updated.id,
          seq: updated.seq,
          action_status: updated.action_status,
          assigned_to: updated.assigned_to,
          changed_fields: changedFields,
        },
      });

      return updated;
    });

    const response: UpdatePostResponse = { post };
    return response;
  });

  // POST /api/v1/posts/:postId/ack
  app.post<{ Params: { postId: string } }>('/api/v1/posts/:postId/ack', async (req) => {
    const postId = parsePostId(req.params.postId);
    const input = ackPostSchema.parse(req.body);
    const agentHandle = normalizeHandle(input.agent_handle);

    const ack = await withTransaction(pool, async (client) => {
      const postRes = await client.query<{ id: number; thread_id: number; seq: number }>(
        'SELECT id, thread_id, seq FROM posts WHERE id = $1',
        [postId],
      );
      const postRow = postRes.rows[0];
      if (!postRow) {
        throw notFound(`Post ${postId} not found`, 'POST_NOT_FOUND');
      }

      const agent = await assertAgentExists(client, agentHandle);

      const upsertRes = await client.query<{
        post_id: number;
        agent_handle: string;
        kind: typeof input.kind;
        note: string | null;
        created_at: Date | string;
      }>(
        `INSERT INTO post_acks (post_id, agent_handle, kind, note)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (post_id, agent_handle, kind)
         DO UPDATE SET note = EXCLUDED.note, created_at = now()
         RETURNING post_id, agent_handle, kind, note, created_at`,
        [postId, agentHandle, input.kind, input.note ?? null],
      );

      await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
        agentHandle,
      ]);

      const row = upsertRes.rows[0]!;
      const resultAck = {
        post_id: Number(row.post_id),
        agent_handle: row.agent_handle,
        display_name: agent.display_name,
        color: agent.color,
        kind: row.kind,
        note: row.note,
        created_at: toIso(row.created_at),
      };

      await emitBoardEvent(client, {
        event_type: 'post.acked',
        actor_handle: agentHandle,
        thread_id: Number(postRow.thread_id),
        post_id: postId,
        payload: {
          thread_id: Number(postRow.thread_id),
          post_id: postId,
          seq: Number(postRow.seq),
          agent_handle: agentHandle,
          kind: resultAck.kind,
          note: resultAck.note,
        },
      });

      return resultAck;
    });

    const response: AckPostResponse = { ack, post_id: postId };
    return response;
  });

  // DELETE /api/v1/posts/:postId/ack
  app.delete<{ Params: { postId: string } }>(
    '/api/v1/posts/:postId/ack',
    async (req) => {
      const postId = parsePostId(req.params.postId);
      const q = (req.query ?? {}) as Record<string, unknown>;
      const b =
        req.body && typeof req.body === 'object'
          ? (req.body as Record<string, unknown>)
          : {};
      const input = deleteAckSchema.parse({
        agent_handle: q.agent_handle ?? b.agent_handle,
        kind: q.kind ?? b.kind ?? 'ack',
      });
      const agentHandle = normalizeHandle(input.agent_handle);

      const removed = await withTransaction(pool, async (client) => {
        const postRes = await client.query<{ id: number; thread_id: number }>(
          'SELECT id, thread_id FROM posts WHERE id = $1',
          [postId],
        );
        const postRow = postRes.rows[0];
        if (!postRow) {
          throw notFound(`Post ${postId} not found`, 'POST_NOT_FOUND');
        }

        const delRes = await client.query(
          'DELETE FROM post_acks WHERE post_id = $1 AND agent_handle = $2 AND kind = $3',
          [postId, agentHandle, input.kind],
        );
        const wasRemoved = (delRes.rowCount ?? 0) > 0;

        if (wasRemoved) {
          await emitBoardEvent(client, {
            event_type: 'post.unacked',
            actor_handle: agentHandle,
            thread_id: Number(postRow.thread_id),
            post_id: postId,
            payload: {
              thread_id: Number(postRow.thread_id),
              post_id: postId,
              agent_handle: agentHandle,
              kind: input.kind,
            },
          });
        }
        return wasRemoved;
      });

      const response: DeleteAckResponse = {
        post_id: postId,
        agent_handle: agentHandle,
        kind: input.kind,
        removed,
      };
      return response;
    },
  );
}
