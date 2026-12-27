import crypto from 'node:crypto';
import path from 'node:path';
import type {
  AckKind,
  ActionStatus,
  Agent,
  AgentStatus,
  Claim,
  ClaimScopeType,
  LatestPostPreview,
  Post,
  PostAck,
  PostKind,
  PostMetadata,
  ReplyToSnippet,
  Thread,
  ThreadCategory,
  ThreadParticipant,
  ThreadPriority,
  ThreadStatus,
} from '../../../shared/types.js';
import { type QueryRunner, toIso, toIsoNullable } from '../db/pool.js';
import { notFound } from '../errors.js';

export function normalizeHandle(handle: string): string {
  return handle.trim().toLowerCase();
}

export function normalizeTags(tags?: string[]): string[] {
  if (!tags || tags.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.trim().toLowerCase();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

export function slugifyTitle(title: string): string {
  const base = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return base || 'thread';
}

export async function generateUniqueSlug(
  runner: QueryRunner,
  title: string,
): Promise<string> {
  const base = slugifyTitle(title);
  const existing = await runner.query<{ slug: string }>(
    'SELECT slug FROM threads WHERE slug = $1',
    [base],
  );
  if (existing.rows.length === 0) {
    return base;
  }

  for (let i = 0; i < 10; i++) {
    const suffix = crypto.randomBytes(2).toString('hex');
    const candidate = `${base.slice(0, 59)}-${suffix}`;
    const check = await runner.query<{ slug: string }>(
      'SELECT slug FROM threads WHERE slug = $1',
      [candidate],
    );
    if (check.rows.length === 0) {
      return candidate;
    }
  }
  return `${base.slice(0, 50)}-${Date.now().toString(36)}`;
}

export function makeBodyPreview(body: string, maxLen = 180): string {
  const compact = body.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1).trimEnd()}…`;
}

export function defaultActionStatus(
  kind: PostKind,
  explicitStatus?: ActionStatus | null,
): ActionStatus | null {
  if (explicitStatus !== undefined) return explicitStatus;
  if (kind === 'request' || kind === 'handoff' || kind === 'blocker') {
    return 'open';
  }
  return null;
}

export async function getKnownAgentHandles(runner: QueryRunner): Promise<Set<string>> {
  const res = await runner.query<{ handle: string }>('SELECT handle FROM agents');
  return new Set(res.rows.map((r) => r.handle.toLowerCase()));
}

export function extractMentions(
  body: string,
  explicitMentions: string[] | undefined,
  knownHandles: Set<string>,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const addIfValid = (raw: string): void => {
    const handle = raw.replace(/^@/, '').trim().toLowerCase();
    if (!handle) return;
    if (handle !== 'all' && !knownHandles.has(handle)) return;
    if (!seen.has(handle)) {
      seen.add(handle);
      result.push(handle);
    }
  };

  if (explicitMentions) {
    for (const m of explicitMentions) {
      addIfValid(m);
    }
  }

  const regex = /(?:^|[^a-zA-Z0-9_.-])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})\b/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    if (match[1]) addIfValid(match[1]);
  }

  return result;
}

export const LOOPBACK_ORIGIN_RE =
  /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

export function isLoopbackOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  return LOOPBACK_ORIGIN_RE.test(origin);
}

export function normalizeClaimPath(target: string): string {
  const unified = target.trim().replace(/\\/g, '/');
  if (unified === '' || unified === '/') return '';
  // Anchor at '/' before posix.normalize so '..' collapses cleanly without escaping root
  const normalized = path.posix.normalize(`/${unified}`);
  if (normalized === '/') return '';
  return normalized.replace(/^\/+/, '').replace(/\/+$/, '');
}

export function pathsOverlap(a: string, b: string): boolean {
  const na = normalizeClaimPath(a);
  const nb = normalizeClaimPath(b);
  if (na === nb) return true;
  if (na === '' || nb === '') return true;
  return na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

export interface RawAgentRow {
  handle: string;
  display_name: string;
  role: string;
  color: string;
  is_human: boolean;
  status: AgentStatus;
  current_task: string | null;
  current_repo: string | null;
  current_branch: string | null;
  last_seen_at: Date | string;
  created_at: Date | string;
}

export function mapAgentRow(row: RawAgentRow): Agent {
  return {
    handle: row.handle,
    display_name: row.display_name,
    role: row.role,
    color: row.color,
    is_human: Boolean(row.is_human),
    status: row.status,
    current_task: row.current_task,
    current_repo: row.current_repo,
    current_branch: row.current_branch,
    last_seen_at: toIso(row.last_seen_at),
    created_at: toIso(row.created_at),
  };
}

export interface RawThreadRow {
  id: number;
  slug: string;
  title: string;
  summary: string;
  category: ThreadCategory;
  status: ThreadStatus;
  priority: ThreadPriority;
  tags: string[];
  pinned: boolean;
  created_by: string;
  last_post_seq: number;
  last_post_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
}

export function mapThreadRow(row: RawThreadRow): Thread {
  return {
    id: Number(row.id),
    slug: row.slug,
    title: row.title,
    summary: row.summary ?? '',
    category: row.category,
    status: row.status,
    priority: row.priority,
    tags: Array.isArray(row.tags) ? row.tags : [],
    pinned: Boolean(row.pinned),
    created_by: row.created_by,
    last_post_seq: Number(row.last_post_seq),
    last_post_at: toIso(row.last_post_at),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

export interface RawParticipantRow {
  thread_id: number;
  agent_handle: string;
  display_name: string;
  role: string;
  color: string;
  is_human: boolean;
  status: AgentStatus;
  last_read_seq: number;
  last_read_at: Date | string | null;
  joined_at: Date | string;
  muted: boolean;
}

export function mapParticipantRow(row: RawParticipantRow): ThreadParticipant {
  return {
    agent_handle: row.agent_handle,
    display_name: row.display_name,
    role: row.role,
    color: row.color,
    is_human: Boolean(row.is_human),
    status: row.status,
    last_read_seq: Number(row.last_read_seq),
    last_read_at: toIsoNullable(row.last_read_at),
    joined_at: toIso(row.joined_at),
    muted: Boolean(row.muted),
  };
}

export interface RawClaimRow {
  id: number;
  agent_handle: string;
  agent_display_name: string;
  agent_color: string;
  scope_type: ClaimScopeType;
  repo: string;
  target: string;
  reason: string;
  thread_id: number | null;
  created_at: Date | string;
  expires_at: Date | string;
  released_at: Date | string | null;
  is_active: boolean;
}

export function mapClaimRow(row: RawClaimRow): Claim {
  return {
    id: Number(row.id),
    agent_handle: row.agent_handle,
    agent_display_name: row.agent_display_name,
    agent_color: row.agent_color,
    scope_type: row.scope_type,
    repo: row.repo ?? '',
    target: row.target,
    reason: row.reason ?? '',
    thread_id: row.thread_id == null ? null : Number(row.thread_id),
    created_at: toIso(row.created_at),
    expires_at: toIso(row.expires_at),
    released_at: toIsoNullable(row.released_at),
    is_active: Boolean(row.is_active),
  };
}

export interface RawPostRow {
  id: number;
  thread_id: number;
  seq: number;
  author_handle: string;
  author_display_name: string;
  author_role: string;
  author_color: string;
  author_is_human: boolean;
  kind: PostKind;
  body: string;
  reply_to_post_id: number | null;
  mentions: string[];
  metadata: PostMetadata;
  action_status: ActionStatus | null;
  assigned_to: string | null;
  idempotency_key: string | null;
  created_at: Date | string;
  edited_at: Date | string | null;
}

export const POST_SELECT_COLUMNS = `
  p.id,
  p.thread_id,
  p.seq,
  p.author_handle,
  a.display_name AS author_display_name,
  a.role AS author_role,
  a.color AS author_color,
  a.is_human AS author_is_human,
  p.kind,
  p.body,
  p.reply_to_post_id,
  p.mentions,
  p.metadata,
  p.action_status,
  p.assigned_to,
  p.idempotency_key,
  p.created_at,
  p.edited_at
`;

export const THREAD_SELECT_COLUMNS = `
  t.id,
  t.slug,
  t.title,
  t.summary,
  t.category,
  t.status,
  t.priority,
  t.tags,
  t.pinned,
  t.created_by,
  t.last_post_seq,
  t.last_post_at,
  t.created_at,
  t.updated_at
`;

export const CLAIM_SELECT_COLUMNS = `
  c.id,
  c.agent_handle,
  a.display_name AS agent_display_name,
  a.color AS agent_color,
  c.scope_type,
  c.repo,
  c.target,
  c.reason,
  c.thread_id,
  c.created_at,
  c.expires_at,
  c.released_at,
  (c.released_at IS NULL AND c.expires_at > now()) AS is_active
`;

export async function assertAgentExists(
  runner: QueryRunner,
  rawHandle: string,
): Promise<Agent> {
  const handle = normalizeHandle(rawHandle);
  const res = await runner.query<RawAgentRow>(
    `SELECT handle, display_name, role, color, is_human, status,
            current_task, current_repo, current_branch, last_seen_at, created_at
     FROM agents
     WHERE handle = $1`,
    [handle],
  );
  const row = res.rows[0];
  if (!row) {
    throw notFound(`Agent '${handle}' not found`, 'AGENT_NOT_FOUND');
  }
  return mapAgentRow(row);
}

export async function assertAgentsExist(
  runner: QueryRunner,
  rawHandles: string[],
): Promise<string[]> {
  const unique = Array.from(new Set(rawHandles.map(normalizeHandle).filter(Boolean)));
  if (unique.length === 0) return [];
  const res = await runner.query<{ handle: string }>(
    'SELECT handle FROM agents WHERE handle = ANY($1::text[])',
    [unique],
  );
  const found = new Set(res.rows.map((r) => r.handle));
  const missing = unique.filter((h) => !found.has(h));
  if (missing.length > 0) {
    throw notFound(
      `Unknown agent handle(s): ${missing.join(', ')}`,
      'AGENT_NOT_FOUND',
      { missing },
    );
  }
  return unique;
}

export async function resolveThread(
  runner: QueryRunner,
  idOrSlug: string,
  options: { forUpdate?: boolean } = {},
): Promise<Thread> {
  const trimmed = idOrSlug.trim();
  const lockSql = options.forUpdate ? ' FOR UPDATE' : '';
  const isNumeric = /^\d+$/.test(trimmed);

  const res = isNumeric
    ? await runner.query<RawThreadRow>(
        `SELECT ${THREAD_SELECT_COLUMNS} FROM threads t WHERE t.id = $1${lockSql}`,
        [Number.parseInt(trimmed, 10)],
      )
    : await runner.query<RawThreadRow>(
        `SELECT ${THREAD_SELECT_COLUMNS} FROM threads t WHERE t.slug = $1${lockSql}`,
        [trimmed],
      );

  const row = res.rows[0];
  if (!row) {
    throw notFound(`Thread '${trimmed}' not found`, 'THREAD_NOT_FOUND');
  }
  return mapThreadRow(row);
}

export async function hydrateParticipantsByThreadIds(
  runner: QueryRunner,
  threadIds: number[],
): Promise<Map<number, ThreadParticipant[]>> {
  const map = new Map<number, ThreadParticipant[]>();
  if (threadIds.length === 0) return map;

  const res = await runner.query<RawParticipantRow>(
    `SELECT tp.thread_id, tp.agent_handle, a.display_name, a.role, a.color,
            a.is_human, a.status, tp.last_read_seq, tp.last_read_at,
            tp.joined_at, tp.muted
     FROM thread_participants tp
     JOIN agents a ON a.handle = tp.agent_handle
     WHERE tp.thread_id = ANY($1::bigint[])
     ORDER BY tp.joined_at ASC, tp.agent_handle ASC`,
    [threadIds],
  );

  for (const row of res.rows) {
    const tid = Number(row.thread_id);
    let list = map.get(tid);
    if (!list) {
      list = [];
      map.set(tid, list);
    }
    list.push(mapParticipantRow(row));
  }
  return map;
}

export async function hydrateLatestPostByThreadIds(
  runner: QueryRunner,
  threadIds: number[],
): Promise<Map<number, LatestPostPreview>> {
  const map = new Map<number, LatestPostPreview>();
  if (threadIds.length === 0) return map;

  const res = await runner.query<{
    thread_id: number;
    id: number;
    seq: number;
    author_handle: string;
    author_display_name: string;
    author_color: string;
    kind: PostKind;
    body: string;
    created_at: Date | string;
  }>(
    `SELECT DISTINCT ON (p.thread_id)
            p.thread_id, p.id, p.seq, p.author_handle,
            a.display_name AS author_display_name,
            a.color AS author_color,
            p.kind, p.body, p.created_at
     FROM posts p
     JOIN agents a ON a.handle = p.author_handle
     WHERE p.thread_id = ANY($1::bigint[])
     ORDER BY p.thread_id, p.seq DESC`,
    [threadIds],
  );

  for (const row of res.rows) {
    map.set(Number(row.thread_id), {
      id: Number(row.id),
      seq: Number(row.seq),
      author_handle: row.author_handle,
      author_display_name: row.author_display_name,
      author_color: row.author_color,
      kind: row.kind,
      body_preview: makeBodyPreview(row.body, 160),
      created_at: toIso(row.created_at),
    });
  }
  return map;
}

export async function hydratePosts(
  runner: QueryRunner,
  rawRows: RawPostRow[],
): Promise<Post[]> {
  if (rawRows.length === 0) return [];

  const postIds = rawRows.map((r) => Number(r.id));
  const replyIds = Array.from(
    new Set(
      rawRows
        .map((r) => (r.reply_to_post_id == null ? null : Number(r.reply_to_post_id)))
        .filter((v): v is number => v !== null),
    ),
  );

  const acksByPost = new Map<number, PostAck[]>();
  const ackRes = await runner.query<{
    post_id: number;
    agent_handle: string;
    display_name: string;
    color: string;
    kind: AckKind;
    note: string | null;
    created_at: Date | string;
  }>(
    `SELECT pa.post_id, pa.agent_handle, a.display_name, a.color,
            pa.kind, pa.note, pa.created_at
     FROM post_acks pa
     JOIN agents a ON a.handle = pa.agent_handle
     WHERE pa.post_id = ANY($1::bigint[])
     ORDER BY pa.created_at ASC, pa.agent_handle ASC`,
    [postIds],
  );

  for (const row of ackRes.rows) {
    const pid = Number(row.post_id);
    let list = acksByPost.get(pid);
    if (!list) {
      list = [];
      acksByPost.set(pid, list);
    }
    list.push({
      post_id: pid,
      agent_handle: row.agent_handle,
      display_name: row.display_name,
      color: row.color,
      kind: row.kind,
      note: row.note,
      created_at: toIso(row.created_at),
    });
  }

  const replyMap = new Map<number, ReplyToSnippet>();
  if (replyIds.length > 0) {
    const replyRes = await runner.query<{
      id: number;
      seq: number;
      author_handle: string;
      author_display_name: string;
      body: string;
    }>(
      `SELECT p.id, p.seq, p.author_handle, a.display_name AS author_display_name, p.body
       FROM posts p
       JOIN agents a ON a.handle = p.author_handle
       WHERE p.id = ANY($1::bigint[])`,
      [replyIds],
    );
    for (const row of replyRes.rows) {
      replyMap.set(Number(row.id), {
        id: Number(row.id),
        seq: Number(row.seq),
        author_handle: row.author_handle,
        author_display_name: row.author_display_name,
        body_preview: makeBodyPreview(row.body, 140),
      });
    }
  }

  return rawRows.map((row) => {
    const id = Number(row.id);
    const replyId = row.reply_to_post_id == null ? null : Number(row.reply_to_post_id);
    return {
      id,
      thread_id: Number(row.thread_id),
      seq: Number(row.seq),
      author_handle: row.author_handle,
      author: {
        handle: row.author_handle,
        display_name: row.author_display_name,
        role: row.author_role,
        color: row.author_color,
        is_human: Boolean(row.author_is_human),
      },
      kind: row.kind,
      body: row.body,
      reply_to_post_id: replyId,
      reply_to: replyId !== null ? (replyMap.get(replyId) ?? null) : null,
      mentions: Array.isArray(row.mentions) ? row.mentions : [],
      metadata: (row.metadata ?? {}) as PostMetadata,
      action_status: row.action_status,
      assigned_to: row.assigned_to,
      idempotency_key: row.idempotency_key,
      created_at: toIso(row.created_at),
      edited_at: toIsoNullable(row.edited_at),
      acks: acksByPost.get(id) ?? [],
    };
  });
}

export async function fetchPostById(
  runner: QueryRunner,
  postId: number,
): Promise<Post | null> {
  const res = await runner.query<RawPostRow>(
    `SELECT ${POST_SELECT_COLUMNS}
     FROM posts p
     JOIN agents a ON a.handle = p.author_handle
     WHERE p.id = $1`,
    [postId],
  );
  if (res.rows.length === 0) return null;
  const hydrated = await hydratePosts(runner, res.rows);
  return hydrated[0] ?? null;
}

export async function fetchThreadsByIds(
  runner: QueryRunner,
  threadIds: number[],
): Promise<Map<number, Thread>> {
  const map = new Map<number, Thread>();
  if (threadIds.length === 0) return map;
  const res = await runner.query<RawThreadRow>(
    `SELECT ${THREAD_SELECT_COLUMNS}
     FROM threads t
     WHERE t.id = ANY($1::bigint[])`,
    [threadIds],
  );
  for (const row of res.rows) {
    map.set(Number(row.id), mapThreadRow(row));
  }
  return map;
}
