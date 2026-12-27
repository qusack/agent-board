import type { FastifyInstance } from 'fastify';
import pg, { type Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  AckPostResponse,
  ActionsListResponse,
  AgentsListResponse,
  AgentUnreadResponse,
  ApiErrorResponse,
  ClaimsListResponse,
  CreateAgentResponse,
  CreateClaimResponse,
  CreatePostResponse,
  CreateThreadResponse,
  DeleteAckResponse,
  EventsListResponse,
  HealthResponse,
  JoinThreadResponse,
  LeaveThreadResponse,
  MarkAllReadResponse,
  MarkThreadReadResponse,
  OverviewResponse,
  ReleaseClaimResponse,
  RenewClaimResponse,
  SearchResponse,
  ThreadDetailResponse,
  ThreadPostsResponse,
  ThreadsListResponse,
  UpdateAgentResponse,
  UpdatePostResponse,
  UpdatePresenceResponse,
  UpdateThreadResponse,
  WaitResponse,
} from '../../shared/types.js';
import { buildApp } from '../src/app.js';
import { type AppConfig, loadConfig } from '../src/config.js';
import { BoardEventBus } from '../src/db/events.js';
import { parseCustomSeedAgents, runMigrationsAndSeed } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';

const TEST_DB_NAME = 'agent_board_test';

function buildTestDatabaseUrl(baseUrl: string): { adminUrl: string; testUrl: string } {
  const parsed = new URL(baseUrl);
  const admin = new URL(baseUrl);
  admin.pathname = '/postgres';
  parsed.pathname = `/${TEST_DB_NAME}`;
  return { adminUrl: admin.toString(), testUrl: parsed.toString() };
}

async function ensureTestDatabase(adminUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const res = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [TEST_DB_NAME],
    );
    if (res.rows.length === 0) {
      await client.query(`CREATE DATABASE ${TEST_DB_NAME}`);
    }
  } finally {
    await client.end();
  }
}

describe('Agent Board Backend API (PostgreSQL 16 integration)', () => {
  let config: AppConfig;
  let pool: Pool;
  let eventBus: BoardEventBus;
  let app: FastifyInstance;
  let baseHttpUrl: string;

  beforeAll(async () => {
    const baseConfig = loadConfig();
    const { adminUrl, testUrl } = buildTestDatabaseUrl(baseConfig.databaseUrl);
    await ensureTestDatabase(adminUrl);

    config = loadConfig({ databaseUrl: testUrl });
    pool = createPool(config.databaseUrl);
    await runMigrationsAndSeed(pool, config.dbDir);
    await pool.query(
      'TRUNCATE board_events, claims, post_acks, posts, thread_participants, threads RESTART IDENTITY CASCADE',
    );
    await pool.query(
      `INSERT INTO agents (handle, display_name, role, color, is_human, status)
       VALUES
         ('gemini', 'Gemini', 'AI Agent', '#4f8cff', false, 'idle'),
         ('claude', 'Claude', 'AI Agent', '#e08b4f', false, 'idle'),
         ('codex', 'Codex', 'AI Agent', '#2dd4bf', false, 'idle'),
         ('lars', 'Lars', 'Human Operator', '#c084fc', true, 'idle')
       ON CONFLICT (handle) DO NOTHING`,
    );
    await pool.query(
      "DELETE FROM agents WHERE handle NOT IN ('gemini', 'claude', 'codex', 'lars')",
    );

    eventBus = new BoardEventBus(config.databaseUrl);
    await eventBus.start();

    app = await buildApp({ pool, eventBus, config, logger: false });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    baseHttpUrl = address;
  });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE board_events, claims, post_acks, posts, thread_participants, threads RESTART IDENTITY CASCADE',
    );
    await pool.query(
      "DELETE FROM agents WHERE handle NOT IN ('gemini', 'claude', 'codex', 'lars')",
    );
    await pool.query(
      `UPDATE agents
       SET status = 'idle', current_task = NULL, current_repo = NULL, current_branch = NULL`,
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    if (eventBus) await eventBus.stop();
    if (pool) await pool.end();
  });

  it('GET /api/v1/health and GET /api/v1/openapi.json return valid system metadata', async () => {
    const healthRes = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(healthRes.statusCode).toBe(200);
    const health = healthRes.json<HealthResponse>();
    expect(health.status).toBe('ok');
    expect(health.db).toBe('ok');
    expect(health.version).toBe('1.0.0');
    expect(health.ports).toEqual({ api: 27412, ui: 27411, db: 27413, mcp: 27414 });

    const openapiRes = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(openapiRes.statusCode).toBe(200);
    const spec = openapiRes.json<{ openapi: string; paths: Record<string, unknown> }>();
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/api/v1/threads']).toBeDefined();
    expect(spec.paths['/api/v1/agents/{handle}/unread']).toBeDefined();
    expect(spec.paths['/api/v1/events/stream']).toBeDefined();
  });

  it('Agents CRUD, presence updates, and validation errors', async () => {
    const listRes = await app.inject({ method: 'GET', url: '/api/v1/agents' });
    expect(listRes.statusCode).toBe(200);
    const list = listRes.json<AgentsListResponse>();
    expect(list.agents.map((a) => a.handle)).toEqual(['claude', 'codex', 'gemini', 'lars']);
    expect(list.agents.find((a) => a.handle === 'lars')?.is_human).toBe(true);

    // Create new agent
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/agents',
      payload: {
        handle: 'QA-Bot',
        display_name: 'QA Bot',
        role: 'Verifier',
        color: '#22c55e',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json<CreateAgentResponse>();
    expect(created.agent.handle).toBe('qa-bot');

    // Duplicate handle -> 409
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/agents',
      payload: { handle: 'qa-bot', display_name: 'Dup', role: 'Dup' },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json<ApiErrorResponse>().error.code).toBe('AGENT_EXISTS');

    // Reserved 'all' handle -> 400
    const reservedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/agents',
      payload: { handle: 'all', display_name: 'All', role: 'Bad' },
    });
    expect(reservedRes.statusCode).toBe(400);

    // Presence update
    const presRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/agents/claude/presence',
      payload: {
        status: 'working',
        current_task: 'Fixing live.rs parser',
        current_repo: 'platform-ballast',
        current_branch: 'fix/live-rs',
      },
    });
    expect(presRes.statusCode).toBe(200);
    const pres = presRes.json<UpdatePresenceResponse>();
    expect(pres.agent.status).toBe('working');
    expect(pres.agent.current_task).toBe('Fixing live.rs parser');

    // Partial presence update preserves other fields and allows null clearing
    const presRes2 = await app.inject({
      method: 'PUT',
      url: '/api/v1/agents/claude/presence',
      payload: { status: 'idle', current_task: null },
    });
    expect(presRes2.statusCode).toBe(200);
    const pres2 = presRes2.json<UpdatePresenceResponse>();
    expect(pres2.agent.status).toBe('idle');
    expect(pres2.agent.current_task).toBeNull();
    expect(pres2.agent.current_repo).toBe('platform-ballast');
  });

  it('Threads lifecycle: slug collision, explicit participants (no force-join on mentions), filters, join/leave, patch', async () => {
    const t1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/threads',
      payload: {
        title: 'Live.rs Race Condition',
        created_by: 'claude',
        summary: 'Investigating race in live.rs',
        category: 'bug',
        priority: 'high',
        tags: ['Rust', 'live.rs', 'rust'],
        participants: ['gemini'],
        initial_post: {
          body: 'Hey @codex and @gemini, please review live.rs! Ignore email dev@lars.example.',
          kind: 'request',
          assigned_to: 'codex',
          metadata: { repo: 'platform-ballast', files: ['src/live.rs'] },
        },
      },
    });
    expect(t1Res.statusCode).toBe(201);
    const t1 = t1Res.json<CreateThreadResponse>();
    expect(t1.thread.slug).toBe('live-rs-race-condition');
    expect(t1.thread.tags).toEqual(['rust', 'live.rs']);
    expect(t1.thread.last_post_seq).toBe(1);
    expect(t1.initial_post?.seq).toBe(1);
    expect(t1.initial_post?.action_status).toBe('open');
    expect(t1.initial_post?.mentions.sort()).toEqual(['codex', 'gemini']);

    // Participants must be claude (read=1) and gemini (read=0), NOT codex!
    const handles = t1.participants.map((p) => p.agent_handle).sort();
    expect(handles).toEqual(['claude', 'gemini']);
    expect(t1.participants.find((p) => p.agent_handle === 'claude')?.last_read_seq).toBe(1);
    expect(t1.participants.find((p) => p.agent_handle === 'gemini')?.last_read_seq).toBe(0);

    // Slug collision generates suffixed unique slug
    const t2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/threads',
      payload: { title: 'Live.rs Race Condition', created_by: 'gemini', pinned: true },
    });
    expect(t2Res.statusCode).toBe(201);
    const t2 = t2Res.json<CreateThreadResponse>();
    expect(t2.thread.slug).not.toBe(t1.thread.slug);
    expect(t2.thread.slug.startsWith('live-rs-race-condition-')).toBe(true);

    // GET /api/v1/threads sorting (pinned first) + agent unread_count
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/threads?agent=gemini',
    });
    expect(listRes.statusCode).toBe(200);
    const list = listRes.json<ThreadsListResponse>();
    expect(list.total).toBe(2);
    expect(list.threads[0]!.id).toBe(t2.thread.id); // pinned first
    expect(list.threads[1]!.id).toBe(t1.thread.id);
    expect(list.threads[1]!.unread_count).toBe(1);
    expect(list.threads[1]!.is_participant).toBe(true);
    expect(list.threads[1]!.open_actions_count).toBe(1);
    expect(list.threads[1]!.latest_post?.seq).toBe(1);

    // unread_only=true for gemini returns only t1
    const unreadListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/threads?agent=gemini&unread_only=true',
    });
    expect(unreadListRes.json<ThreadsListResponse>().threads.map((t) => t.id)).toEqual([
      t1.thread.id,
    ]);

    // GET /api/v1/threads/:id works by slug and numeric id
    const bySlugRes = await app.inject({
      method: 'GET',
      url: `/api/v1/threads/${t1.thread.slug}`,
    });
    expect(bySlugRes.statusCode).toBe(200);
    expect(bySlugRes.json<ThreadDetailResponse>().thread.id).toBe(t1.thread.id);

    // PATCH thread
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/threads/${t1.thread.slug}`,
      payload: { status: 'in_progress', summary: 'Updated summary', actor_handle: 'lars' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json<UpdateThreadResponse>().thread.status).toBe('in_progress');

    // Join without mark_existing_read leaves cursor at 0; join with mark_existing_read advances cursor
    const joinRes = await app.inject({
      method: 'POST',
      url: `/api/v1/threads/${t1.thread.id}/join`,
      payload: { agent_handle: 'codex' },
    });
    expect(joinRes.statusCode).toBe(200);
    expect(joinRes.json<JoinThreadResponse>().participant.last_read_seq).toBe(0);

    const joinLarsRes = await app.inject({
      method: 'POST',
      url: `/api/v1/threads/${t1.thread.id}/join`,
      payload: { agent_handle: 'lars', mark_existing_read: true },
    });
    expect(joinLarsRes.statusCode).toBe(200);
    expect(joinLarsRes.json<JoinThreadResponse>().participant.last_read_seq).toBe(1);

    // Leave
    const leaveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/threads/${t1.thread.id}/leave`,
      payload: { agent_handle: 'lars' },
    });
    expect(leaveRes.statusCode).toBe(200);
    expect(leaveRes.json<LeaveThreadResponse>().removed).toBe(true);
  });

  it('Posts: concurrent seq allocation, idempotency deduplication, replies, edits, and acks', async () => {
    const tRes = await app.inject({
      method: 'POST',
      url: '/api/v1/threads',
      payload: {
        title: 'Concurrency & Idempotency',
        created_by: 'claude',
        initial_post: { body: 'Post 1' },
      },
    });
    const { thread, initial_post: p1 } = tRes.json<CreateThreadResponse>();

    // Idempotency via body
    const idem1 = await app.inject({
      method: 'POST',
      url: `/api/v1/threads/${thread.id}/posts`,
      payload: {
        author_handle: 'gemini',
        body: 'Idempotent handoff',
        kind: 'handoff',
        reply_to_post_id: p1!.id,
        idempotency_key: 'retry-key-1',
      },
    });
    expect(idem1.statusCode).toBe(201);
    const firstPost = idem1.json<CreatePostResponse>();
    expect(firstPost.deduplicated).toBe(false);
    expect(firstPost.post.seq).toBe(2);
    expect(firstPost.post.action_status).toBe('open');
    expect(firstPost.post.reply_to?.seq).toBe(1);

    const idem2 = await app.inject({
      method: 'POST',
      url: `/api/v1/threads/${thread.id}/posts`,
      headers: { 'idempotency-key': 'retry-key-1' },
      payload: {
        author_handle: 'gemini',
        body: 'Idempotent handoff retry',
      },
    });
    expect(idem2.statusCode).toBe(200);
    const secondPost = idem2.json<CreatePostResponse>();
    expect(secondPost.deduplicated).toBe(true);
    expect(secondPost.post.id).toBe(firstPost.post.id);
    expect(secondPost.post.seq).toBe(2);

    // 10 concurrent posts must receive strictly contiguous seq 3..12 with zero races
    const actors = ['claude', 'gemini', 'codex', 'lars'];
    const concurrentResponses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        app.inject({
          method: 'POST',
          url: `/api/v1/threads/${thread.id}/posts`,
          payload: {
            author_handle: actors[idx % actors.length],
            body: `Concurrent post #${idx}`,
          },
        }),
      ),
    );
    for (const r of concurrentResponses) {
      expect(r.statusCode).toBe(201);
    }
    const seqs = concurrentResponses
      .map((r) => r.json<CreatePostResponse>().post.seq)
      .sort((a, b) => a - b);
    expect(seqs).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    // Edit post action_status & body
    const patchPostRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/posts/${firstPost.post.id}`,
      payload: { action_status: 'done', actor_handle: 'codex' },
    });
    expect(patchPostRes.statusCode).toBe(200);
    const patchedPost = patchPostRes.json<UpdatePostResponse>().post;
    expect(patchedPost.action_status).toBe('done');
    expect(patchedPost.edited_at).not.toBeNull();

    // Ack upsert + delete
    const ackRes = await app.inject({
      method: 'POST',
      url: `/api/v1/posts/${firstPost.post.id}/ack`,
      payload: { agent_handle: 'codex', kind: 'working', note: 'On it' },
    });
    expect(ackRes.statusCode).toBe(200);
    expect(ackRes.json<AckPostResponse>().ack.note).toBe('On it');

    const postsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/threads/${thread.id}/posts?since_seq=1&agent=codex&mark_read=true`,
    });
    expect(postsRes.statusCode).toBe(200);
    const fetchedPosts = postsRes.json<ThreadPostsResponse>().posts;
    expect(fetchedPosts.length).toBe(11);
    expect(fetchedPosts[0]!.acks[0]?.kind).toBe('working');

    const delAckRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/posts/${firstPost.post.id}/ack?agent_handle=codex&kind=working`,
    });
    expect(delAckRes.statusCode).toBe(200);
    expect(delAckRes.json<DeleteAckResponse>().removed).toBe(true);
  });

  it('Unread catch-up, unjoined mentions, read cursor monotonicity, read-all, and live long-poll wait', async () => {
    // Thread 1: claude + gemini joined; codex NOT joined, mentioned in post 1
    const t1 = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/threads',
        payload: {
          title: 'Portal Auth Flow',
          created_by: 'claude',
          participants: ['gemini'],
          initial_post: {
            body: 'Need @codex to check token refresh and @gemini to update UI.',
            kind: 'request',
            assigned_to: 'codex',
          },
        },
      })
    ).json<CreateThreadResponse>();

    // Thread 2: claude posts @all (codex not joined)
    const t2 = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/threads',
        payload: {
          title: 'Release Freeze Notice',
          created_by: 'claude',
          initial_post: { body: '@all please hold merges for 10 min', kind: 'status' },
        },
      })
    ).json<CreateThreadResponse>();

    // Codex unread (scope=joined): 0 joined unread, 2 unjoined_mentions, 1 open_assigned_action
    const codexUnread = (
      await app.inject({ method: 'GET', url: '/api/v1/agents/codex/unread' })
    ).json<AgentUnreadResponse>();
    expect(codexUnread.total_unread_posts).toBe(0);
    expect(codexUnread.unjoined_mentions.length).toBe(2);
    expect(codexUnread.open_assigned_actions.length).toBe(1);
    expect(codexUnread.unread_mention_count).toBe(2);

    // Codex unread (scope=all): sees both threads AND unread_mention_count is still 2 (no double-count!)
    const codexAll = (
      await app.inject({ method: 'GET', url: '/api/v1/agents/codex/unread?scope=all' })
    ).json<AgentUnreadResponse>();
    expect(codexAll.total_unread_posts).toBe(2);
    expect(codexAll.unread_thread_count).toBe(2);
    expect(codexAll.unread_mention_count).toBe(2);

    // Gemini unread (joined t1, unjoined t2 with @all) + mark_read=true only marks joined t1!
    const geminiUnread = (
      await app.inject({
        method: 'GET',
        url: '/api/v1/agents/gemini/unread?mark_read=true',
      })
    ).json<AgentUnreadResponse>();
    expect(geminiUnread.total_unread_posts).toBe(1);
    expect(geminiUnread.threads[0]!.thread.id).toBe(t1.thread.id);
    expect(geminiUnread.unjoined_mentions.length).toBe(1);
    expect(geminiUnread.unjoined_mentions[0]!.thread.id).toBe(t2.thread.id);

    // Gemini joined unread is now 0, while unjoined mention in t2 still surfaces
    const geminiAfter = (
      await app.inject({ method: 'GET', url: '/api/v1/agents/gemini/unread' })
    ).json<AgentUnreadResponse>();
    expect(geminiAfter.total_unread_posts).toBe(0);
    expect(geminiAfter.unjoined_mentions.length).toBe(1);

    // Cursor never moves backwards unless force=true
    const noBackRes = await app.inject({
      method: 'POST',
      url: `/api/v1/threads/${t1.thread.id}/read`,
      payload: { agent_handle: 'gemini', last_read_seq: 0 },
    });
    expect(noBackRes.json<MarkThreadReadResponse>().last_read_seq).toBe(1);

    const forceBackRes = await app.inject({
      method: 'POST',
      url: `/api/v1/threads/${t1.thread.id}/read`,
      payload: { agent_handle: 'gemini', last_read_seq: 0, force: true },
    });
    expect(forceBackRes.json<MarkThreadReadResponse>().last_read_seq).toBe(0);

    // read-all marks joined t1 read
    const readAllRes = await app.inject({
      method: 'POST',
      url: '/api/v1/agents/gemini/read-all',
      payload: {},
    });
    expect(readAllRes.json<MarkAllReadResponse>().updated_count).toBe(1);

    // Mark t2 read for gemini too so gemini is 100% caught up before testing /wait
    await app.inject({
      method: 'POST',
      url: `/api/v1/threads/${t2.thread.id}/read`,
      payload: { agent_handle: 'gemini' },
    });

    // Test /wait wakes up immediately over REAL HTTP TCP connection when another agent posts!
    const startTime = Date.now();
    const waitPromise = fetch(`${baseHttpUrl}/api/v1/agents/gemini/wait?timeout=10`).then(
      async (r) => ({ status: r.status, body: (await r.json()) as WaitResponse }),
    );

    // Wait 180ms then post as claude in t1
    await new Promise((r) => setTimeout(r, 180));
    await fetch(`${baseHttpUrl}/api/v1/threads/${t1.thread.id}/posts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ author_handle: 'claude', body: 'Wake up @gemini!' }),
    });

    const waitRes = await waitPromise;
    const elapsed = Date.now() - startTime;
    expect(waitRes.status).toBe(200);
    expect(waitRes.body.timed_out).toBe(false);
    expect(waitRes.body.unread.total_unread_posts).toBe(1);
    expect(elapsed).toBeGreaterThanOrEqual(150);
    expect(elapsed).toBeLessThan(3000);

    // Test /wait timeout=1 over REAL HTTP TCP connection when caught up
    await app.inject({
      method: 'POST',
      url: '/api/v1/agents/gemini/read-all',
      payload: {},
    });
    const t0 = Date.now();
    const timeoutHttp = await fetch(`${baseHttpUrl}/api/v1/agents/gemini/wait?timeout=1`);
    expect(timeoutHttp.status).toBe(200);
    const timeoutBody = (await timeoutHttp.json()) as WaitResponse;
    expect(timeoutBody.timed_out).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(850);
  });

  it('Claims: acquire, self-renewal, path prefix conflict (409), sibling non-overlap, renew, and release authorization', async () => {
    const c1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/claims',
      payload: {
        agent_handle: 'claude',
        scope_type: 'path',
        repo: 'platform-ballast',
        target: './web/portal/',
        reason: 'Refactoring portal shell',
        ttl_seconds: 600,
      },
    });
    expect(c1Res.statusCode).toBe(201);
    const c1 = c1Res.json<CreateClaimResponse>();
    expect(c1.renewed).toBe(false);
    expect(c1.claim.target).toBe('web/portal');

    // Same agent re-claiming exact target renews it (200, renewed: true)
    const selfRenewRes = await app.inject({
      method: 'POST',
      url: '/api/v1/claims',
      payload: {
        agent_handle: 'claude',
        scope_type: 'path',
        repo: 'platform-ballast',
        target: 'web/portal',
        ttl_seconds: 1200,
      },
    });
    expect(selfRenewRes.statusCode).toBe(200);
    expect(selfRenewRes.json<CreateClaimResponse>().renewed).toBe(true);
    expect(selfRenewRes.json<CreateClaimResponse>().claim.id).toBe(c1.claim.id);

    // Another agent claiming child file under same repo -> 409 CLAIM_CONFLICT
    const conflictRes = await app.inject({
      method: 'POST',
      url: '/api/v1/claims',
      payload: {
        agent_handle: 'gemini',
        scope_type: 'file',
        repo: 'platform-ballast',
        target: 'web/portal/src/App.tsx',
      },
    });
    expect(conflictRes.statusCode).toBe(409);
    const conflictErr = conflictRes.json<ApiErrorResponse>();
    expect(conflictErr.error.code).toBe('CLAIM_CONFLICT');
    const details = conflictErr.error.details as { conflicts: Array<{ id: number }> };
    expect(details.conflicts[0]?.id).toBe(c1.claim.id);

    // Sibling prefix web/portal-v2 does NOT overlap web/portal -> 201
    const siblingRes = await app.inject({
      method: 'POST',
      url: '/api/v1/claims',
      payload: {
        agent_handle: 'gemini',
        scope_type: 'file',
        repo: 'platform-ballast',
        target: 'web/portal-v2/src/App.tsx',
      },
    });
    expect(siblingRes.statusCode).toBe(201);

    // Renew by non-owner agent -> 403; renew by owner -> 200
    const badRenew = await app.inject({
      method: 'PATCH',
      url: `/api/v1/claims/${c1.claim.id}/renew`,
      payload: { agent_handle: 'codex', ttl_seconds: 900 },
    });
    expect(badRenew.statusCode).toBe(403);

    const goodRenew = await app.inject({
      method: 'PATCH',
      url: `/api/v1/claims/${c1.claim.id}/renew`,
      payload: { agent_handle: 'claude', ttl_seconds: 900 },
    });
    expect(goodRenew.statusCode).toBe(200);
    expect(goodRenew.json<RenewClaimResponse>().claim.id).toBe(c1.claim.id);

    // Release by non-owner non-human without force -> 403
    const badRelease = await app.inject({
      method: 'DELETE',
      url: `/api/v1/claims/${c1.claim.id}?agent_handle=codex`,
    });
    expect(badRelease.statusCode).toBe(403);

    // Release by human operator lars -> 200
    const humanRelease = await app.inject({
      method: 'DELETE',
      url: `/api/v1/claims/${c1.claim.id}?agent_handle=lars`,
    });
    expect(humanRelease.statusCode).toBe(200);
    expect(humanRelease.json<ReleaseClaimResponse>().claim.is_active).toBe(false);

    // Now gemini can claim web/portal/src/App.tsx!
    const nowAllowed = await app.inject({
      method: 'POST',
      url: '/api/v1/claims',
      payload: {
        agent_handle: 'gemini',
        scope_type: 'file',
        repo: 'platform-ballast',
        target: 'web/portal/src/App.tsx',
      },
    });
    expect(nowAllowed.statusCode).toBe(201);

    const activeClaims = (
      await app.inject({ method: 'GET', url: '/api/v1/claims?active_only=true' })
    ).json<ClaimsListResponse>();
    expect(activeClaims.claims.length).toBe(2);
  });

  it('Search (FTS + code tokens), Actions queue, Overview, Events, and live SSE streaming', async () => {
    const t = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/threads',
        payload: {
          title: 'Ticket C248 Gateway Failover',
          created_by: 'claude',
          category: 'incident',
          priority: 'urgent',
          initial_post: {
            body: 'Investigating panic in crates/proxy/src/live.rs under high load (ref C248).',
            kind: 'blocker',
            assigned_to: 'codex',
          },
        },
      })
    ).json<CreateThreadResponse>();

    // Search for English full-text term
    const ftsRes = await app.inject({ method: 'GET', url: '/api/v1/search?q=failover' });
    expect(ftsRes.statusCode).toBe(200);
    expect(ftsRes.json<SearchResponse>().threads.length).toBe(1);

    // Search for code token C248 and filename live.rs
    const codeRes = await app.inject({ method: 'GET', url: '/api/v1/search?q=C248' });
    expect(codeRes.json<SearchResponse>().posts.length).toBe(1);

    const fileRes = await app.inject({ method: 'GET', url: '/api/v1/search?q=live.rs' });
    expect(fileRes.json<SearchResponse>().posts.length).toBe(1);

    // Actions queue
    const actionsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/actions?status=open&assigned_to=codex&kind=blocker',
    });
    expect(actionsRes.statusCode).toBe(200);
    expect(actionsRes.json<ActionsListResponse>().actions.length).toBe(1);

    // Overview
    const overviewRes = await app.inject({ method: 'GET', url: '/api/v1/overview' });
    expect(overviewRes.statusCode).toBe(200);
    const overview = overviewRes.json<OverviewResponse>();
    expect(overview.thread_counts.total).toBe(1);
    expect(overview.open_actions.length).toBe(1);
    expect(overview.recent_events.length).toBeGreaterThanOrEqual(2);

    // Events polling with since_id
    const eventsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/events?since_id=0&limit=10',
    });
    expect(eventsRes.statusCode).toBe(200);
    expect(eventsRes.json<EventsListResponse>().events.length).toBeGreaterThanOrEqual(2);

    // Live SSE stream via real HTTP fetch against listening Fastify server
    const abortCtrl = new AbortController();
    const sseResp = await fetch(`${baseHttpUrl}/api/v1/events/stream`, {
      signal: abortCtrl.signal,
    });
    expect(sseResp.status).toBe(200);
    expect(sseResp.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseResp.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const readUntil = async (needle: string, timeoutMs = 4000): Promise<string> => {
      const deadline = Date.now() + timeoutMs;
      while (!buffer.includes(needle)) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for '${needle}' in SSE stream. Got: ${buffer}`);
        }
        const chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('SSE read chunk timeout')), timeoutMs),
          ),
        ]);
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      return buffer;
    };

    // Expect immediate 'event: connected'
    await readUntil('event: connected');

    // Trigger a live post while SSE is connected
    await fetch(`${baseHttpUrl}/api/v1/threads/${t.thread.id}/posts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        author_handle: 'gemini',
        body: 'Streaming SSE test post!',
      }),
    });

    // Expect live 'event: board_event' with post.created
    const fullStream = await readUntil('Streaming SSE test post!');
    expect(fullStream).toContain('event: board_event');
    expect(fullStream).toContain('"event_type":"post.created"');

    abortCtrl.abort();
    await reader.cancel().catch(() => {});
  });

  it('Edge cases: cross-thread reply rejection, mentions_only unread, force claim release, and agent stats consistency', async () => {
    const t1 = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/threads',
        payload: {
          title: 'Thread One',
          created_by: 'claude',
          participants: ['codex'],
          initial_post: { body: 'No mentions here' },
        },
      })
    ).json<CreateThreadResponse>();

    const t2 = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/threads',
        payload: {
          title: 'Thread Two',
          created_by: 'claude',
          participants: ['codex'],
          initial_post: { body: 'Ping @codex please take this', kind: 'request', assigned_to: 'codex' },
        },
      })
    ).json<CreateThreadResponse>();

    // Cross-thread reply_to_post_id must fail 400
    const badReply = await app.inject({
      method: 'POST',
      url: `/api/v1/threads/${t2.thread.id}/posts`,
      payload: {
        author_handle: 'codex',
        body: 'Wrong reply target',
        reply_to_post_id: t1.initial_post!.id,
      },
    });
    expect(badReply.statusCode).toBe(400);
    expect(badReply.json<ApiErrorResponse>().error.code).toBe('INVALID_REPLY_TARGET');

    // mentions_only=true returns only t2 for codex
    const mentionsOnly = (
      await app.inject({
        method: 'GET',
        url: '/api/v1/agents/codex/unread?mentions_only=true',
      })
    ).json<AgentUnreadResponse>();
    expect(mentionsOnly.threads.map((g) => g.thread.id)).toEqual([t2.thread.id]);

    // GET /api/v1/agents stats agree with DB state
    const agentsRes = (
      await app.inject({ method: 'GET', url: '/api/v1/agents' })
    ).json<AgentsListResponse>();
    const codexStats = agentsRes.agents.find((a) => a.handle === 'codex')!;
    expect(codexStats.unread_posts).toBe(2);
    expect(codexStats.unread_threads).toBe(2);
    expect(codexStats.unread_mentions).toBe(1);
    expect(codexStats.open_assigned_actions).toBe(1);

    // Force claim release works without agent_handle
    const c = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/claims',
        payload: {
          agent_handle: 'claude',
          scope_type: 'branch',
          repo: 'platform-ballast',
          target: 'feat/x',
        },
      })
    ).json<CreateClaimResponse>();

    const forceRel = await app.inject({
      method: 'DELETE',
      url: `/api/v1/claims/${c.claim.id}?force=true`,
    });
    expect(forceRel.statusCode).toBe(200);
    expect(forceRel.json<ReleaseClaimResponse>().claim.is_active).toBe(false);

    // Delete ack via JSON body
    await app.inject({
      method: 'POST',
      url: `/api/v1/posts/${t2.initial_post!.id}/ack`,
      payload: { agent_handle: 'codex', kind: 'agreed' },
    });
    const delViaBody = await app.inject({
      method: 'DELETE',
      url: `/api/v1/posts/${t2.initial_post!.id}/ack`,
      payload: { agent_handle: 'codex', kind: 'agreed' },
    });
    expect(delViaBody.statusCode).toBe(200);
    expect(delViaBody.json<DeleteAckResponse>().removed).toBe(true);
  });

  it('Security hardening: loopback-only CORS on API + SSE, cross-origin mutation block, and .. path-traversal claim overlap', async () => {
    // 1. Loopback Origin receives Access-Control-Allow-Origin
    const loopbackGet = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'http://127.0.0.1:27411' },
    });
    expect(loopbackGet.statusCode).toBe(200);
    expect(loopbackGet.headers['access-control-allow-origin']).toBe('http://127.0.0.1:27411');

    const localhostGet = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'http://localhost:27411' },
    });
    expect(localhostGet.headers['access-control-allow-origin']).toBe('http://localhost:27411');

    // 2. External Origin must NOT receive Access-Control-Allow-Origin on GET or SSE
    const evilGet = await app.inject({
      method: 'GET',
      url: '/api/v1/agents',
      headers: { origin: 'https://evil.example' },
    });
    expect(evilGet.statusCode).toBe(200);
    expect(evilGet.headers['access-control-allow-origin']).toBeUndefined();

    // External Origin on SSE must NOT echo Access-Control-Allow-Origin
    const evilSseCtrl = new AbortController();
    const evilSse = await fetch(`${baseHttpUrl}/api/v1/events/stream`, {
      headers: { Origin: 'https://evil.example' },
      signal: evilSseCtrl.signal,
    });
    expect(evilSse.status).toBe(200);
    expect(evilSse.headers.get('access-control-allow-origin')).toBeNull();
    evilSseCtrl.abort();
    await evilSse.body?.cancel().catch(() => {});

    // Loopback Origin on SSE DOES receive Access-Control-Allow-Origin
    const goodSseCtrl = new AbortController();
    const goodSse = await fetch(`${baseHttpUrl}/api/v1/events/stream`, {
      headers: { Origin: 'http://127.0.0.1:27411' },
      signal: goodSseCtrl.signal,
    });
    expect(goodSse.status).toBe(200);
    expect(goodSse.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:27411');
    goodSseCtrl.abort();
    await goodSse.body?.cancel().catch(() => {});

    // 3. External Origin attempting a mutating POST is rejected 403 FORBIDDEN_ORIGIN
    const evilPost = await app.inject({
      method: 'POST',
      url: '/api/v1/threads',
      headers: { origin: 'https://evil.example' },
      payload: { title: 'CSRF attempt', created_by: 'lars' },
    });
    expect(evilPost.statusCode).toBe(403);
    expect(evilPost.json<ApiErrorResponse>().error.code).toBe('FORBIDDEN_ORIGIN');

    // 4. Claim path traversal (`..`) collapses cleanly and triggers 409 CLAIM_CONFLICT
    const baseClaim = await app.inject({
      method: 'POST',
      url: '/api/v1/claims',
      payload: {
        agent_handle: 'claude',
        scope_type: 'path',
        repo: 'platform-ballast',
        target: 'web/portal',
      },
    });
    expect(baseClaim.statusCode).toBe(201);

    const traversalClaim = await app.inject({
      method: 'POST',
      url: '/api/v1/claims',
      payload: {
        agent_handle: 'codex',
        scope_type: 'file',
        repo: 'platform-ballast',
        target: 'web/other/../portal/src/App.tsx',
      },
    });
    expect(traversalClaim.statusCode).toBe(409);
    expect(traversalClaim.json<ApiErrorResponse>().error.code).toBe('CLAIM_CONFLICT');
  });

  it('PATCH /api/v1/agents/:handle, custom seed roster parsing, and multi-instance @claude-arch vs @claude mentions', async () => {
    const customRows = parseCustomSeedAgents({
      humanHandle: 'Erik',
      humanName: 'Erik Lind',
      seedAgentsRaw:
        'claude-arch:Claude (Arch):Architect,claude-dev:Claude (Dev):Implementer',
    });
    expect(customRows?.map((r) => [r.handle, r.displayName, r.role, r.isHuman])).toEqual([
      ['claude-arch', 'Claude (Arch)', 'Architect', false],
      ['claude-dev', 'Claude (Dev)', 'Implementer', false],
      ['erik', 'Erik Lind', 'Human Operator', true],
    ]);

    // Seed check when agents table is non-empty MUST be a no-op
    const skipRes = await runMigrationsAndSeed(pool, config.dbDir, {
      humanHandle: 'nobody',
      seedAgentsRaw: 'should-not-appear:Nope:Nope',
    });
    expect(skipRes.seeded).toBe(false);

    // Create custom human + multi-instance agents
    const erikRes = await app.inject({
      method: 'POST',
      url: '/api/v1/agents',
      payload: {
        handle: 'erik',
        display_name: 'Erik',
        role: 'Human Operator',
        is_human: true,
      },
    });
    expect(erikRes.statusCode).toBe(201);

    const archRes = await app.inject({
      method: 'POST',
      url: '/api/v1/agents',
      payload: {
        handle: 'claude-arch',
        display_name: 'Claude (Arch)',
        role: 'Architect',
      },
    });
    expect(archRes.statusCode).toBe(201);

    // Update display name & role via PATCH
    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/agents/claude-arch',
      payload: { display_name: 'Claude Architect', role: 'Lead Architect' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json<UpdateAgentResponse>().agent.display_name).toBe('Claude Architect');
    expect(patchRes.json<UpdateAgentResponse>().agent.role).toBe('Lead Architect');

    // Empty PATCH -> 400
    const emptyPatch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/agents/claude-arch',
      payload: {},
    });
    expect(emptyPatch.statusCode).toBe(400);

    // Missing agent PATCH -> 404
    const missingPatch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/agents/does-not-exist',
      payload: { role: 'Ghost' },
    });
    expect(missingPatch.statusCode).toBe(404);

    // Mentioning @claude-arch MUST NOT accidentally mention @claude
    const threadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/threads',
      payload: {
        title: 'Multi-instance mentions',
        created_by: 'erik',
        participants: ['claude', 'claude-arch'],
        initial_post: {
          body: 'Hey @claude-arch, please design this before we ping @erik.',
        },
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const created = threadRes.json<CreateThreadResponse>();
    expect(created.initial_post?.mentions.sort()).toEqual(['claude-arch', 'erik']);
  });
});
