import type { Pool } from 'pg';
import type {
  AgentUnreadResponse,
  AgentWithStats,
  Post,
  Thread,
  ThreadPostPair,
  UnreadScope,
  UnreadThreadGroup,
} from '../../../shared/types.js';
import { emitBoardEvent } from '../db/events.js';
import { type QueryRunner, withTransaction } from '../db/pool.js';
import {
  assertAgentExists,
  fetchThreadsByIds,
  hydratePosts,
  mapAgentRow,
  mapThreadRow,
  normalizeHandle,
  POST_SELECT_COLUMNS,
  type RawAgentRow,
  type RawPostRow,
  type RawThreadRow,
  THREAD_SELECT_COLUMNS,
} from './helpers.js';

interface RawAgentWithStatsRow extends RawAgentRow {
  unread_posts: number;
  unread_threads: number;
  unread_mentions: number;
  open_assigned_actions: number;
}

export async function listAgentsWithStats(
  runner: QueryRunner,
): Promise<AgentWithStats[]> {
  const res = await runner.query<RawAgentWithStatsRow>(`
    SELECT
      a.handle,
      a.display_name,
      a.role,
      a.color,
      a.is_human,
      a.status,
      a.current_task,
      a.current_repo,
      a.current_branch,
      a.last_seen_at,
      a.created_at,
      (
        SELECT COUNT(*)::int
        FROM thread_participants tp
        JOIN threads t ON t.id = tp.thread_id
        JOIN posts p ON p.thread_id = t.id
        WHERE tp.agent_handle = a.handle
          AND t.status != 'archived'
          AND p.seq > tp.last_read_seq
      ) AS unread_posts,
      (
        SELECT COUNT(*)::int
        FROM thread_participants tp
        JOIN threads t ON t.id = tp.thread_id
        WHERE tp.agent_handle = a.handle
          AND t.status != 'archived'
          AND t.last_post_seq > tp.last_read_seq
      ) AS unread_threads,
      (
        SELECT COUNT(*)::int
        FROM posts p
        JOIN threads t ON t.id = p.thread_id
        LEFT JOIN thread_participants tp
          ON tp.thread_id = t.id AND tp.agent_handle = a.handle
        WHERE t.status != 'archived'
          AND (a.handle = ANY(p.mentions) OR 'all' = ANY(p.mentions))
          AND (
            (tp.thread_id IS NOT NULL AND p.seq > tp.last_read_seq)
            OR (tp.thread_id IS NULL AND p.author_handle != a.handle)
          )
      ) AS unread_mentions,
      (
        SELECT COUNT(*)::int
        FROM posts p
        JOIN threads t ON t.id = p.thread_id
        WHERE p.assigned_to = a.handle
          AND p.action_status IN ('open', 'in_progress')
          AND t.status != 'archived'
      ) AS open_assigned_actions
    FROM agents a
    ORDER BY a.is_human ASC, a.created_at ASC, a.handle ASC
  `);

  return res.rows.map((row) => ({
    ...mapAgentRow(row),
    unread_posts: Number(row.unread_posts),
    unread_threads: Number(row.unread_threads),
    unread_mentions: Number(row.unread_mentions),
    open_assigned_actions: Number(row.open_assigned_actions),
  }));
}

export interface UnreadOptions {
  handle: string;
  scope: UnreadScope;
  mentionsOnly: boolean;
  markRead: boolean;
  limitPerThread: number;
}

interface CandidateThreadRow extends RawThreadRow {
  is_participant: boolean;
  last_read_seq: number;
  unread_count: number;
  mention_count: number;
}

interface NumberedPostRow extends RawPostRow {
  rn: number;
}

async function computeUnreadWithRunner(
  runner: QueryRunner,
  opts: UnreadOptions,
): Promise<{
  response: AgentUnreadResponse;
  joinedMarks: Array<{ threadId: number; maxSeq: number }>;
}> {
  const handle = normalizeHandle(opts.handle);
  await assertAgentExists(runner, handle);

  const joinClause =
    opts.scope === 'joined'
      ? 'INNER JOIN thread_participants tp ON tp.thread_id = t.id AND tp.agent_handle = $1'
      : 'LEFT JOIN thread_participants tp ON tp.thread_id = t.id AND tp.agent_handle = $1';

  const mentionPredicate = opts.mentionsOnly
    ? `AND ($1 = ANY(p.mentions) OR 'all' = ANY(p.mentions))`
    : '';

  const candidateThreadsRes = await runner.query<CandidateThreadRow>(
    `SELECT
       ${THREAD_SELECT_COLUMNS},
       (tp.thread_id IS NOT NULL) AS is_participant,
       COALESCE(tp.last_read_seq, 0)::int AS last_read_seq,
       (
         SELECT COUNT(*)::int
         FROM posts p
         WHERE p.thread_id = t.id
           AND p.seq > COALESCE(tp.last_read_seq, 0)
           ${mentionPredicate}
       ) AS unread_count,
       (
         SELECT COUNT(*)::int
         FROM posts p
         WHERE p.thread_id = t.id
           AND p.seq > COALESCE(tp.last_read_seq, 0)
           AND ($1 = ANY(p.mentions) OR 'all' = ANY(p.mentions))
       ) AS mention_count
     FROM threads t
     ${joinClause}
     WHERE t.status != 'archived'
       AND t.last_post_seq > COALESCE(tp.last_read_seq, 0)
     ORDER BY t.pinned DESC, t.last_post_at DESC, t.id DESC`,
    [handle],
  );

  const activeThreadRows = candidateThreadsRes.rows.filter(
    (r) => Number(r.unread_count) > 0,
  );
  const candidateThreadIds = activeThreadRows.map((r) => Number(r.id));

  const postsByThread = new Map<number, Post[]>();
  const unreadMentionPostIds = new Set<number>();

  if (candidateThreadIds.length > 0) {
    const postsRes = await runner.query<NumberedPostRow>(
      `WITH ranked AS (
         SELECT
           ${POST_SELECT_COLUMNS},
           ROW_NUMBER() OVER (PARTITION BY p.thread_id ORDER BY p.seq ASC) AS rn
         FROM posts p
         JOIN agents a ON a.handle = p.author_handle
         LEFT JOIN thread_participants tp
           ON tp.thread_id = p.thread_id AND tp.agent_handle = $1
         WHERE p.thread_id = ANY($2::bigint[])
           AND p.seq > COALESCE(tp.last_read_seq, 0)
           ${mentionPredicate}
       )
       SELECT * FROM ranked
       WHERE rn <= $3
       ORDER BY thread_id ASC, seq ASC`,
      [handle, candidateThreadIds, opts.limitPerThread],
    );

    const hydrated = await hydratePosts(runner, postsRes.rows);
    for (const post of hydrated) {
      let arr = postsByThread.get(post.thread_id);
      if (!arr) {
        arr = [];
        postsByThread.set(post.thread_id, arr);
      }
      arr.push(post);
      if (post.mentions.includes(handle) || post.mentions.includes('all')) {
        unreadMentionPostIds.add(post.id);
      }
    }
  }

  const threadGroups: UnreadThreadGroup[] = [];
  const joinedMarks: Array<{ threadId: number; maxSeq: number }> = [];
  let totalUnreadPosts = 0;

  for (const row of activeThreadRows) {
    const thread = mapThreadRow(row);
    const posts = postsByThread.get(thread.id) ?? [];
    const unreadCount = Number(row.unread_count);
    const isParticipant = Boolean(row.is_participant);
    const hasMention = Number(row.mention_count) > 0;

    totalUnreadPosts += unreadCount;
    threadGroups.push({
      thread,
      is_participant: isParticipant,
      last_read_seq: Number(row.last_read_seq),
      latest_seq: thread.last_post_seq,
      unread_count: unreadCount,
      has_mention: hasMention,
      posts,
    });

    if (isParticipant && posts.length > 0) {
      const maxSeq = posts[posts.length - 1]!.seq;
      joinedMarks.push({ threadId: thread.id, maxSeq });
    }
  }

  // Always compute unjoined_mentions (active non-archived threads agent hasn't joined)
  const unjoinedMentionsRes = await runner.query<RawPostRow>(
    `SELECT ${POST_SELECT_COLUMNS}
     FROM posts p
     JOIN agents a ON a.handle = p.author_handle
     JOIN threads t ON t.id = p.thread_id
     WHERE t.status != 'archived'
       AND NOT EXISTS (
         SELECT 1 FROM thread_participants tp
         WHERE tp.thread_id = t.id AND tp.agent_handle = $1
       )
       AND ($1 = ANY(p.mentions) OR 'all' = ANY(p.mentions))
       AND p.author_handle != $1
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT 50`,
    [handle],
  );
  const unjoinedPosts = await hydratePosts(runner, unjoinedMentionsRes.rows);

  // Always compute open_assigned_actions
  const actionsRes = await runner.query<RawPostRow>(
    `SELECT ${POST_SELECT_COLUMNS}
     FROM posts p
     JOIN agents a ON a.handle = p.author_handle
     JOIN threads t ON t.id = p.thread_id
     WHERE t.status != 'archived'
       AND p.assigned_to = $1
       AND p.action_status IN ('open', 'in_progress')
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT 50`,
    [handle],
  );
  const actionPosts = await hydratePosts(runner, actionsRes.rows);

  const extraThreadIds = Array.from(
    new Set([
      ...unjoinedPosts.map((p) => p.thread_id),
      ...actionPosts.map((p) => p.thread_id),
    ]),
  );
  const extraThreadsMap = await fetchThreadsByIds(runner, extraThreadIds);

  const unjoinedMentions: ThreadPostPair[] = [];
  for (const post of unjoinedPosts) {
    const thread = extraThreadsMap.get(post.thread_id);
    if (thread) {
      unjoinedMentions.push({ thread, post });
      unreadMentionPostIds.add(post.id);
    }
  }

  const openAssignedActions: ThreadPostPair[] = [];
  for (const post of actionPosts) {
    const thread = extraThreadsMap.get(post.thread_id);
    if (thread) {
      openAssignedActions.push({ thread, post });
    }
  }

  // Exact total mention count across joined/scoped unread + unjoined mentions
  const exactMentionCountRes = await runner.query<{ cnt: number }>(
    `SELECT COUNT(DISTINCT p.id)::int AS cnt
     FROM posts p
     JOIN threads t ON t.id = p.thread_id
     LEFT JOIN thread_participants tp
       ON tp.thread_id = t.id AND tp.agent_handle = $1
     WHERE t.status != 'archived'
       AND ($1 = ANY(p.mentions) OR 'all' = ANY(p.mentions))
       AND (
         (tp.thread_id IS NOT NULL AND p.seq > tp.last_read_seq)
         OR (tp.thread_id IS NULL AND p.author_handle != $1)
       )`,
    [handle],
  );
  const unreadMentionCount = Math.max(
    Number(exactMentionCountRes.rows[0]?.cnt ?? 0),
    unreadMentionPostIds.size,
  );

  const response: AgentUnreadResponse = {
    agent: handle,
    scope: opts.scope,
    total_unread_posts: totalUnreadPosts,
    unread_thread_count: threadGroups.length,
    unread_mention_count: unreadMentionCount,
    threads: threadGroups,
    unjoined_mentions: unjoinedMentions,
    open_assigned_actions: openAssignedActions,
  };

  return { response, joinedMarks };
}

export async function getAgentUnread(
  pool: Pool,
  opts: UnreadOptions,
): Promise<AgentUnreadResponse> {
  if (!opts.markRead) {
    const { response } = await computeUnreadWithRunner(pool, opts);
    return response;
  }

  const handle = normalizeHandle(opts.handle);
  return withTransaction(pool, async (client) => {
    const { response, joinedMarks } = await computeUnreadWithRunner(client, opts);

    for (const mark of joinedMarks) {
      const updated = await client.query<{ last_read_seq: number }>(
        `UPDATE thread_participants
         SET last_read_seq = GREATEST(last_read_seq, $3),
             last_read_at = now()
         WHERE thread_id = $1 AND agent_handle = $2
         RETURNING last_read_seq`,
        [mark.threadId, handle, mark.maxSeq],
      );
      if (updated.rows.length > 0) {
        await emitBoardEvent(client, {
          event_type: 'thread.read',
          actor_handle: handle,
          thread_id: mark.threadId,
          payload: {
            agent_handle: handle,
            last_read_seq: Number(updated.rows[0]!.last_read_seq),
            via: 'unread_mark_read',
          },
        });
      }
    }

    return response;
  });
}

export function hasActionableUnread(unread: AgentUnreadResponse): boolean {
  return unread.total_unread_posts > 0 || unread.unjoined_mentions.length > 0;
}
