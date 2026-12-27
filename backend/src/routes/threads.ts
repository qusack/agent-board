import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  ACTION_STATUSES,
  type CreateThreadResponse,
  type JoinThreadResponse,
  type LeaveThreadResponse,
  POST_KINDS,
  THREAD_CATEGORIES,
  THREAD_PRIORITIES,
  THREAD_STATUSES,
  type ThreadDetailResponse,
  type ThreadListItem,
  type ThreadsListResponse,
  type UpdateThreadResponse,
} from '../../../shared/types.js';
import { emitBoardEvent } from '../db/events.js';
import { withTransaction } from '../db/pool.js';
import { badRequest } from '../errors.js';
import {
  assertAgentExists,
  assertAgentsExist,
  CLAIM_SELECT_COLUMNS,
  defaultActionStatus,
  extractMentions,
  fetchPostById,
  generateUniqueSlug,
  getKnownAgentHandles,
  hydrateLatestPostByThreadIds,
  hydrateParticipantsByThreadIds,
  makeBodyPreview,
  mapClaimRow,
  mapParticipantRow,
  mapThreadRow,
  normalizeHandle,
  normalizeTags,
  type RawClaimRow,
  type RawParticipantRow,
  type RawThreadRow,
  resolveThread,
  THREAD_SELECT_COLUMNS,
} from '../services/helpers.js';

const initialPostSchema = z.object({
  body: z.string().min(1).max(100_000),
  kind: z.enum(POST_KINDS).optional().default('message'),
  mentions: z.array(z.string().trim().min(1)).optional(),
  assigned_to: z.string().trim().min(1).nullable().optional(),
  action_status: z.enum(ACTION_STATUSES).nullable().optional(),
  metadata: z.record(z.unknown()).optional(),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
});

const createThreadSchema = z.object({
  title: z.string().trim().min(1).max(240),
  created_by: z.string().trim().min(1).max(32),
  summary: z.string().max(4000).optional().default(''),
  category: z.enum(THREAD_CATEGORIES).optional().default('general'),
  status: z.enum(THREAD_STATUSES).optional().default('open'),
  priority: z.enum(THREAD_PRIORITIES).optional().default('normal'),
  tags: z.array(z.string().trim().min(1).max(64)).max(30).optional(),
  pinned: z.boolean().optional().default(false),
  participants: z.array(z.string().trim().min(1).max(32)).max(50).optional(),
  initial_post: initialPostSchema.optional(),
});

const updateThreadSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  summary: z.string().max(4000).optional(),
  status: z.enum(THREAD_STATUSES).optional(),
  priority: z.enum(THREAD_PRIORITIES).optional(),
  category: z.enum(THREAD_CATEGORIES).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(30).optional(),
  pinned: z.boolean().optional(),
  actor_handle: z.string().trim().min(1).max(32).optional(),
});

const joinThreadSchema = z.object({
  agent_handle: z.string().trim().min(1).max(32),
  mark_existing_read: z.boolean().optional().default(false),
});

const leaveThreadSchema = z.object({
  agent_handle: z.string().trim().min(1).max(32),
});

const listThreadsQuerySchema = z.object({
  status: z.string().optional(),
  category: z.string().optional(),
  priority: z.string().optional(),
  tag: z.string().trim().optional(),
  participant: z.string().trim().optional(),
  agent: z.string().trim().optional(),
  unread_only: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
  pinned: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) =>
      v === undefined ? undefined : v === true || v === 'true' || v === '1',
    ),
  q: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

function parseEnumList<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  fieldName: string,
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
        `Invalid ${fieldName} value '${part}'. Allowed: ${allowed.join(', ')}`,
        'VALIDATION_ERROR',
      );
    }
  }
  return parts as T[];
}

export function registerThreadRoutes(app: FastifyInstance, pool: Pool): void {
  // POST /api/v1/threads
  app.post('/api/v1/threads', async (req, reply) => {
    const input = createThreadSchema.parse(req.body);
    const createdBy = normalizeHandle(input.created_by);
    const explicitParticipants = (input.participants ?? []).map(normalizeHandle);
    const assignedTo = input.initial_post?.assigned_to
      ? normalizeHandle(input.initial_post.assigned_to)
      : null;

    const result = await withTransaction(pool, async (client) => {
      const handlesToVerify = [createdBy, ...explicitParticipants];
      if (assignedTo) handlesToVerify.push(assignedTo);
      await assertAgentsExist(client, handlesToVerify);

      const slug = await generateUniqueSlug(client, input.title);
      const tags = normalizeTags(input.tags);
      const hasInitialPost = Boolean(input.initial_post);
      const initialSeq = hasInitialPost ? 1 : 0;

      const threadRes = await client.query<RawThreadRow>(
        `INSERT INTO threads (
           slug, title, summary, category, status, priority, tags, pinned,
           created_by, last_post_seq
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8, $9, $10)
         RETURNING ${THREAD_SELECT_COLUMNS.replace(/\bt\./g, '')}`,
        [
          slug,
          input.title,
          input.summary,
          input.category,
          input.status,
          input.priority,
          tags,
          input.pinned,
          createdBy,
          initialSeq,
        ],
      );
      const thread = mapThreadRow(threadRes.rows[0]!);

      // Explicit participants only (never force-join unjoined @mentioned agents)
      const participantSet = new Set<string>([createdBy, ...explicitParticipants]);
      for (const handle of participantSet) {
        const isCreator = handle === createdBy;
        const readSeq = isCreator && hasInitialPost ? 1 : 0;
        await client.query(
          `INSERT INTO thread_participants (thread_id, agent_handle, last_read_seq, last_read_at)
           VALUES ($1, $2, $3, CASE WHEN $3 > 0 THEN now() ELSE NULL END)
           ON CONFLICT (thread_id, agent_handle) DO NOTHING`,
          [thread.id, handle, readSeq],
        );
      }

      await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
        createdBy,
      ]);

      await emitBoardEvent(client, {
        event_type: 'thread.created',
        actor_handle: createdBy,
        thread_id: thread.id,
        payload: {
          thread_id: thread.id,
          slug: thread.slug,
          title: thread.title,
          category: thread.category,
          priority: thread.priority,
          status: thread.status,
          participants: Array.from(participantSet),
        },
      });

      let initialPost = null;
      if (input.initial_post) {
        const knownHandles = await getKnownAgentHandles(client);
        const mentions = extractMentions(
          input.initial_post.body,
          input.initial_post.mentions,
          knownHandles,
        );
        const actionStatus = defaultActionStatus(
          input.initial_post.kind,
          input.initial_post.action_status,
        );
        const postRes = await client.query<{ id: number }>(
          `INSERT INTO posts (
             thread_id, seq, author_handle, kind, body, mentions,
             metadata, action_status, assigned_to, idempotency_key
           )
           VALUES ($1, 1, $2, $3, $4, $5::text[], $6::jsonb, $7, $8, $9)
           RETURNING id`,
          [
            thread.id,
            createdBy,
            input.initial_post.kind,
            input.initial_post.body,
            mentions,
            JSON.stringify(input.initial_post.metadata ?? {}),
            actionStatus,
            assignedTo,
            input.initial_post.idempotency_key ?? null,
          ],
        );
        const postId = Number(postRes.rows[0]!.id);
        initialPost = await fetchPostById(client, postId);

        await emitBoardEvent(client, {
          event_type: 'post.created',
          actor_handle: createdBy,
          thread_id: thread.id,
          post_id: postId,
          payload: {
            thread_id: thread.id,
            thread_slug: thread.slug,
            thread_title: thread.title,
            post_id: postId,
            seq: 1,
            author_handle: createdBy,
            kind: input.initial_post.kind,
            mentions,
            assigned_to: assignedTo,
            action_status: actionStatus,
            body_preview: makeBodyPreview(input.initial_post.body, 180),
          },
        });
      }

      const participantsMap = await hydrateParticipantsByThreadIds(client, [thread.id]);
      const participants = participantsMap.get(thread.id) ?? [];

      return { thread, participants, initial_post: initialPost };
    });

    const response: CreateThreadResponse = result;
    return reply.status(201).send(response);
  });

  // GET /api/v1/threads
  app.get('/api/v1/threads', async (req) => {
    const query = listThreadsQuerySchema.parse(req.query);
    const statuses = parseEnumList(query.status, THREAD_STATUSES, 'status');
    const categories = parseEnumList(query.category, THREAD_CATEGORIES, 'category');
    const priorities = parseEnumList(query.priority, THREAD_PRIORITIES, 'priority');

    const agentHandle = query.agent
      ? normalizeHandle(query.agent)
      : query.unread_only && query.participant
        ? normalizeHandle(query.participant)
        : null;
    const participantHandle = query.participant
      ? normalizeHandle(query.participant)
      : null;

    const where: string[] = [];
    const params: unknown[] = [];

    let agentJoinSql = '';
    let agentSelectSql = ', NULL::int AS unread_count, NULL::boolean AS is_participant';
    if (agentHandle) {
      params.push(agentHandle);
      const idx = params.length;
      agentJoinSql = `LEFT JOIN thread_participants tp_agent ON tp_agent.thread_id = t.id AND tp_agent.agent_handle = $${idx}`;
      agentSelectSql = `, GREATEST(0, t.last_post_seq - COALESCE(tp_agent.last_read_seq, 0))::int AS unread_count, (tp_agent.thread_id IS NOT NULL) AS is_participant`;
    }

    if (statuses.length > 0) {
      params.push(statuses);
      where.push(`t.status = ANY($${params.length}::text[])`);
    }
    if (categories.length > 0) {
      params.push(categories);
      where.push(`t.category = ANY($${params.length}::text[])`);
    }
    if (priorities.length > 0) {
      params.push(priorities);
      where.push(`t.priority = ANY($${params.length}::text[])`);
    }
    if (query.tag) {
      params.push(query.tag.toLowerCase());
      where.push(`$${params.length} = ANY(t.tags)`);
    }
    if (participantHandle) {
      params.push(participantHandle);
      where.push(
        `EXISTS (SELECT 1 FROM thread_participants tp_f WHERE tp_f.thread_id = t.id AND tp_f.agent_handle = $${params.length})`,
      );
    }
    if (query.pinned !== undefined) {
      params.push(query.pinned);
      where.push(`t.pinned = $${params.length}`);
    }
    if (query.unread_only) {
      if (!agentHandle) {
        throw badRequest(
          'unread_only=true requires an agent (or participant) query parameter',
          'VALIDATION_ERROR',
        );
      }
      where.push(
        `GREATEST(0, t.last_post_seq - COALESCE(tp_agent.last_read_seq, 0)) > 0`,
      );
    }
    if (query.q) {
      params.push(query.q);
      const qIdx = params.length;
      const escapedLike = query.q.replace(/[\\%_]/g, '\\$&');
      params.push(`%${escapedLike}%`);
      const likeIdx = params.length;
      where.push(
        `(t.search_vec @@ websearch_to_tsquery('english', $${qIdx}) OR t.title ILIKE $${likeIdx} ESCAPE '\\' OR t.summary ILIKE $${likeIdx} ESCAPE '\\' OR t.slug ILIKE $${likeIdx} ESCAPE '\\')`,
      );
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const countRes = await pool.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total
       FROM threads t
       ${agentJoinSql}
       ${whereSql}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total ?? 0);

    const listParams = [...params, query.limit, query.offset];
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;

    interface ListThreadRow extends RawThreadRow {
      unread_count: number | null;
      is_participant: boolean | null;
      open_actions_count: number;
    }

    const listRes = await pool.query<ListThreadRow>(
      `SELECT
         ${THREAD_SELECT_COLUMNS}
         ${agentSelectSql},
         (
           SELECT COUNT(*)::int
           FROM posts p
           WHERE p.thread_id = t.id
             AND p.action_status IN ('open', 'in_progress')
         ) AS open_actions_count
       FROM threads t
       ${agentJoinSql}
       ${whereSql}
       ORDER BY t.pinned DESC, t.last_post_at DESC, t.id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      listParams,
    );

    const threadIds = listRes.rows.map((r) => Number(r.id));
    const [participantsMap, latestPostMap] = await Promise.all([
      hydrateParticipantsByThreadIds(pool, threadIds),
      hydrateLatestPostByThreadIds(pool, threadIds),
    ]);

    const threads: ThreadListItem[] = listRes.rows.map((row) => {
      const base = mapThreadRow(row);
      return {
        ...base,
        participants: participantsMap.get(base.id) ?? [],
        post_count: base.last_post_seq,
        unread_count: row.unread_count == null ? null : Number(row.unread_count),
        is_participant: row.is_participant == null ? null : Boolean(row.is_participant),
        open_actions_count: Number(row.open_actions_count),
        latest_post: latestPostMap.get(base.id) ?? null,
      };
    });

    const response: ThreadsListResponse = { threads, total };
    return response;
  });

  // GET /api/v1/threads/:id
  app.get<{ Params: { id: string } }>('/api/v1/threads/:id', async (req) => {
    const thread = await resolveThread(pool, req.params.id);

    const [participantsMap, claimsRes, actionsCountRes] = await Promise.all([
      hydrateParticipantsByThreadIds(pool, [thread.id]),
      pool.query<RawClaimRow>(
        `SELECT ${CLAIM_SELECT_COLUMNS}
         FROM claims c
         JOIN agents a ON a.handle = c.agent_handle
         WHERE c.thread_id = $1
           AND c.released_at IS NULL
           AND c.expires_at > now()
         ORDER BY c.expires_at ASC, c.id ASC`,
        [thread.id],
      ),
      pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM posts
         WHERE thread_id = $1
           AND action_status IN ('open', 'in_progress')`,
        [thread.id],
      ),
    ]);

    const response: ThreadDetailResponse = {
      thread,
      participants: participantsMap.get(thread.id) ?? [],
      active_claims: claimsRes.rows.map(mapClaimRow),
      open_actions_count: Number(actionsCountRes.rows[0]?.cnt ?? 0),
    };
    return response;
  });

  // PATCH /api/v1/threads/:id
  app.patch<{ Params: { id: string } }>('/api/v1/threads/:id', async (req) => {
    const input = updateThreadSchema.parse(req.body ?? {});
    const actorHandle = input.actor_handle
      ? normalizeHandle(input.actor_handle)
      : null;

    const thread = await withTransaction(pool, async (client) => {
      const existing = await resolveThread(client, req.params.id, { forUpdate: true });
      if (actorHandle) {
        await assertAgentExists(client, actorHandle);
      }

      const sets: string[] = ['updated_at = now()'];
      const params: unknown[] = [existing.id];
      const changedFields: string[] = [];

      if (input.title !== undefined) {
        params.push(input.title);
        sets.push(`title = $${params.length}`);
        changedFields.push('title');
      }
      if (input.summary !== undefined) {
        params.push(input.summary);
        sets.push(`summary = $${params.length}`);
        changedFields.push('summary');
      }
      if (input.status !== undefined) {
        params.push(input.status);
        sets.push(`status = $${params.length}`);
        changedFields.push('status');
      }
      if (input.priority !== undefined) {
        params.push(input.priority);
        sets.push(`priority = $${params.length}`);
        changedFields.push('priority');
      }
      if (input.category !== undefined) {
        params.push(input.category);
        sets.push(`category = $${params.length}`);
        changedFields.push('category');
      }
      if (input.tags !== undefined) {
        params.push(normalizeTags(input.tags));
        sets.push(`tags = $${params.length}::text[]`);
        changedFields.push('tags');
      }
      if (input.pinned !== undefined) {
        params.push(input.pinned);
        sets.push(`pinned = $${params.length}`);
        changedFields.push('pinned');
      }

      const updatedRes = await client.query<RawThreadRow>(
        `UPDATE threads
         SET ${sets.join(', ')}
         WHERE id = $1
         RETURNING ${THREAD_SELECT_COLUMNS.replace(/\bt\./g, '')}`,
        params,
      );
      const updated = mapThreadRow(updatedRes.rows[0]!);

      if (actorHandle) {
        await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
          actorHandle,
        ]);
      }

      await emitBoardEvent(client, {
        event_type: 'thread.updated',
        actor_handle: actorHandle,
        thread_id: updated.id,
        payload: {
          thread_id: updated.id,
          slug: updated.slug,
          title: updated.title,
          status: updated.status,
          priority: updated.priority,
          category: updated.category,
          pinned: updated.pinned,
          changed_fields: changedFields,
        },
      });

      return updated;
    });

    const response: UpdateThreadResponse = { thread };
    return response;
  });

  // POST /api/v1/threads/:id/join
  app.post<{ Params: { id: string } }>('/api/v1/threads/:id/join', async (req) => {
    const input = joinThreadSchema.parse(req.body);
    const agentHandle = normalizeHandle(input.agent_handle);

    const result = await withTransaction(pool, async (client) => {
      const thread = await resolveThread(client, req.params.id, { forUpdate: true });
      await assertAgentExists(client, agentHandle);

      const initialSeq = input.mark_existing_read ? thread.last_post_seq : 0;

      await client.query(
        `INSERT INTO thread_participants (thread_id, agent_handle, last_read_seq, last_read_at)
         VALUES ($1, $2, $3, CASE WHEN $4 THEN now() ELSE NULL END)
         ON CONFLICT (thread_id, agent_handle)
         DO UPDATE SET
           last_read_seq = CASE
             WHEN $4 THEN GREATEST(thread_participants.last_read_seq, EXCLUDED.last_read_seq)
             ELSE thread_participants.last_read_seq
           END,
           last_read_at = CASE
             WHEN $4 THEN now()
             ELSE thread_participants.last_read_at
           END`,
        [thread.id, agentHandle, initialSeq, input.mark_existing_read],
      );

      await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
        agentHandle,
      ]);

      const partRes = await client.query<RawParticipantRow>(
        `SELECT tp.thread_id, tp.agent_handle, a.display_name, a.role, a.color,
                a.is_human, a.status, tp.last_read_seq, tp.last_read_at,
                tp.joined_at, tp.muted
         FROM thread_participants tp
         JOIN agents a ON a.handle = tp.agent_handle
         WHERE tp.thread_id = $1 AND tp.agent_handle = $2`,
        [thread.id, agentHandle],
      );
      const participant = mapParticipantRow(partRes.rows[0]!);

      await emitBoardEvent(client, {
        event_type: 'thread.joined',
        actor_handle: agentHandle,
        thread_id: thread.id,
        payload: {
          thread_id: thread.id,
          slug: thread.slug,
          agent_handle: agentHandle,
          last_read_seq: participant.last_read_seq,
        },
      });

      return { thread_id: thread.id, participant };
    });

    const response: JoinThreadResponse = result;
    return response;
  });

  // POST /api/v1/threads/:id/leave
  app.post<{ Params: { id: string } }>('/api/v1/threads/:id/leave', async (req) => {
    const input = leaveThreadSchema.parse(req.body);
    const agentHandle = normalizeHandle(input.agent_handle);

    const result = await withTransaction(pool, async (client) => {
      const thread = await resolveThread(client, req.params.id);
      await assertAgentExists(client, agentHandle);

      const delRes = await client.query(
        'DELETE FROM thread_participants WHERE thread_id = $1 AND agent_handle = $2',
        [thread.id, agentHandle],
      );
      const removed = (delRes.rowCount ?? 0) > 0;

      if (removed) {
        await emitBoardEvent(client, {
          event_type: 'thread.left',
          actor_handle: agentHandle,
          thread_id: thread.id,
          payload: {
            thread_id: thread.id,
            slug: thread.slug,
            agent_handle: agentHandle,
          },
        });
      }

      return { thread_id: thread.id, agent_handle: agentHandle, removed };
    });

    const response: LeaveThreadResponse = result;
    return response;
  });
}
