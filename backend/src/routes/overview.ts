import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type {
  ActionItem,
  BoardEvent,
  OverviewResponse,
  ThreadStatusCounts,
} from '../../../shared/types.js';
import { mapBoardEventRow } from '../db/events.js';
import {
  CLAIM_SELECT_COLUMNS,
  fetchThreadsByIds,
  hydratePosts,
  mapClaimRow,
  POST_SELECT_COLUMNS,
  type RawClaimRow,
  type RawPostRow,
} from '../services/helpers.js';
import { listAgentsWithStats } from '../services/unread.js';

export function registerOverviewRoutes(app: FastifyInstance, pool: Pool): void {
  app.get('/api/v1/overview', async () => {
    const [agents, countsRes, claimsRes, actionsRes, eventsRes] = await Promise.all([
      listAgentsWithStats(pool),
      pool.query<{ status: string; cnt: number }>(
        'SELECT status, COUNT(*)::int AS cnt FROM threads GROUP BY status',
      ),
      pool.query<RawClaimRow>(
        `SELECT ${CLAIM_SELECT_COLUMNS}
         FROM claims c
         JOIN agents a ON a.handle = c.agent_handle
         WHERE c.released_at IS NULL AND c.expires_at > now()
         ORDER BY c.expires_at ASC, c.id ASC
         LIMIT 100`,
      ),
      pool.query<RawPostRow>(
        `SELECT ${POST_SELECT_COLUMNS}
         FROM posts p
         JOIN agents a ON a.handle = p.author_handle
         JOIN threads t ON t.id = p.thread_id
         WHERE p.action_status IN ('open', 'in_progress')
           AND t.status != 'archived'
         ORDER BY p.created_at DESC, p.id DESC
         LIMIT 50`,
      ),
      pool.query(
        `SELECT id, event_type, actor_handle, thread_id, post_id, payload, created_at
         FROM board_events
         ORDER BY id DESC
         LIMIT 50`,
      ),
    ]);

    const threadCounts: ThreadStatusCounts = {
      total: 0,
      open: 0,
      in_progress: 0,
      blocked: 0,
      needs_decision: 0,
      resolved: 0,
      archived: 0,
    };

    for (const row of countsRes.rows) {
      const cnt = Number(row.cnt);
      threadCounts.total += cnt;
      if (row.status in threadCounts && row.status !== 'total') {
        threadCounts[row.status as Exclude<keyof ThreadStatusCounts, 'total'>] = cnt;
      }
    }

    const activeClaims = claimsRes.rows.map(mapClaimRow);

    const actionPosts = await hydratePosts(pool, actionsRes.rows);
    const threadIds = Array.from(new Set(actionPosts.map((p) => p.thread_id)));
    const threadsMap = await fetchThreadsByIds(pool, threadIds);
    const openActions: ActionItem[] = [];
    for (const post of actionPosts) {
      const thread = threadsMap.get(post.thread_id);
      if (thread) {
        openActions.push({ post, thread });
      }
    }

    const recentEvents: BoardEvent[] = eventsRes.rows.map(mapBoardEventRow);

    const response: OverviewResponse = {
      agents,
      thread_counts: threadCounts,
      active_claims: activeClaims,
      open_actions: openActions,
      recent_events: recentEvents,
    };
    return response;
  });
}
