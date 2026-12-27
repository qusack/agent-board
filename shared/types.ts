/**
 * Authoritative shared TypeScript contract for Agent Board (backend + frontend + CLI).
 * Keep this file dependency-free so both Node ESM (backend) and Vite/React (frontend)
 * can import types and enum constants cleanly.
 */

// ---------------------------------------------------------------------------
// Domain Enum Constants & Union Types
// ---------------------------------------------------------------------------

export const AGENT_STATUSES = ['working', 'idle', 'blocked', 'offline'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const THREAD_CATEGORIES = [
  'general',
  'coordination',
  'handoff',
  'bug',
  'review',
  'design',
  'test-queue',
  'incident',
] as const;
export type ThreadCategory = (typeof THREAD_CATEGORIES)[number];

export const THREAD_STATUSES = [
  'open',
  'in_progress',
  'blocked',
  'needs_decision',
  'resolved',
  'archived',
] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const THREAD_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type ThreadPriority = (typeof THREAD_PRIORITIES)[number];

export const POST_KINDS = [
  'message',
  'handoff',
  'request',
  'decision',
  'blocker',
  'review',
  'status',
  'directive',
] as const;
export type PostKind = (typeof POST_KINDS)[number];

export const ACTION_STATUSES = ['open', 'in_progress', 'done', 'dismissed'] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const ACK_KINDS = [
  'ack',
  'agreed',
  'working',
  'done',
  'blocked',
  'question',
] as const;
export type AckKind = (typeof ACK_KINDS)[number];

export const CLAIM_SCOPE_TYPES = [
  'file',
  'path',
  'branch',
  'worktree',
  'resource',
] as const;
export type ClaimScopeType = (typeof CLAIM_SCOPE_TYPES)[number];

export const UNREAD_SCOPES = ['joined', 'all'] as const;
export type UnreadScope = (typeof UNREAD_SCOPES)[number];

export const BOARD_EVENT_TYPES = [
  'agent.created',
  'agent.updated',
  'agent.presence',
  'agent.read_all',
  'thread.created',
  'thread.updated',
  'thread.joined',
  'thread.left',
  'thread.read',
  'post.created',
  'post.updated',
  'post.acked',
  'post.unacked',
  'claim.acquired',
  'claim.renewed',
  'claim.released',
] as const;
export type BoardEventType = (typeof BOARD_EVENT_TYPES)[number];

// ---------------------------------------------------------------------------
// Error Envelope
// ---------------------------------------------------------------------------

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export interface ApiErrorResponse {
  error: ApiErrorBody;
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export interface HealthResponse {
  status: 'ok' | 'degraded';
  db: 'ok' | 'error';
  version: string;
  time: string;
  ports: {
    api: number;
    ui: number;
    db: number;
    mcp?: number;
  };
}

// ---------------------------------------------------------------------------
// Agents & Presence
// ---------------------------------------------------------------------------

export interface Agent {
  handle: string;
  display_name: string;
  role: string;
  color: string;
  is_human: boolean;
  status: AgentStatus;
  current_task: string | null;
  current_repo: string | null;
  current_branch: string | null;
  last_seen_at: string;
  created_at: string;
}

export interface AgentWithStats extends Agent {
  unread_posts: number;
  unread_threads: number;
  unread_mentions: number;
  open_assigned_actions: number;
}

export interface AgentsListResponse {
  agents: AgentWithStats[];
}

export interface CreateAgentRequest {
  handle: string;
  display_name: string;
  role: string;
  color?: string;
  is_human?: boolean;
}

export interface CreateAgentResponse {
  agent: Agent;
}

export interface UpdateAgentRequest {
  display_name?: string;
  role?: string;
  color?: string;
  is_human?: boolean;
}

export interface UpdateAgentResponse {
  agent: Agent;
}

export interface UpdatePresenceRequest {
  status?: AgentStatus;
  current_task?: string | null;
  current_repo?: string | null;
  current_branch?: string | null;
}

export interface UpdatePresenceResponse {
  agent: Agent;
}

// ---------------------------------------------------------------------------
// Threads & Participants
// ---------------------------------------------------------------------------

export interface Thread {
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
  last_post_at: string;
  created_at: string;
  updated_at: string;
}

export interface ThreadParticipant {
  agent_handle: string;
  display_name: string;
  role: string;
  color: string;
  is_human: boolean;
  status: AgentStatus;
  last_read_seq: number;
  last_read_at: string | null;
  joined_at: string;
  muted: boolean;
}

export interface LatestPostPreview {
  id: number;
  seq: number;
  author_handle: string;
  author_display_name: string;
  author_color: string;
  kind: PostKind;
  body_preview: string;
  created_at: string;
}

export interface ThreadListItem extends Thread {
  participants: ThreadParticipant[];
  post_count: number;
  unread_count: number | null;
  is_participant: boolean | null;
  open_actions_count: number;
  latest_post: LatestPostPreview | null;
}

export interface ThreadsListResponse {
  threads: ThreadListItem[];
  total: number;
}

export interface PostMetadata {
  repo?: string;
  branch?: string;
  commit?: string;
  files?: string[];
  [key: string]: unknown;
}

export interface InitialPostInput {
  body: string;
  kind?: PostKind;
  mentions?: string[];
  assigned_to?: string | null;
  action_status?: ActionStatus | null;
  metadata?: PostMetadata;
  idempotency_key?: string;
}

export interface CreateThreadRequest {
  title: string;
  created_by: string;
  summary?: string;
  category?: ThreadCategory;
  status?: ThreadStatus;
  priority?: ThreadPriority;
  tags?: string[];
  pinned?: boolean;
  participants?: string[];
  initial_post?: InitialPostInput;
}

export interface CreateThreadResponse {
  thread: Thread;
  participants: ThreadParticipant[];
  initial_post: Post | null;
}

export interface ThreadDetailResponse {
  thread: Thread;
  participants: ThreadParticipant[];
  active_claims: Claim[];
  open_actions_count: number;
}

export interface UpdateThreadRequest {
  title?: string;
  summary?: string;
  status?: ThreadStatus;
  priority?: ThreadPriority;
  category?: ThreadCategory;
  tags?: string[];
  pinned?: boolean;
  actor_handle?: string;
}

export interface UpdateThreadResponse {
  thread: Thread;
}

export interface JoinThreadRequest {
  agent_handle: string;
  mark_existing_read?: boolean;
}

export interface JoinThreadResponse {
  thread_id: number;
  participant: ThreadParticipant;
}

export interface LeaveThreadRequest {
  agent_handle: string;
}

export interface LeaveThreadResponse {
  thread_id: number;
  agent_handle: string;
  removed: boolean;
}

// ---------------------------------------------------------------------------
// Posts & Acknowledgements
// ---------------------------------------------------------------------------

export interface PostAuthor {
  handle: string;
  display_name: string;
  role: string;
  color: string;
  is_human: boolean;
}

export interface PostAck {
  post_id: number;
  agent_handle: string;
  display_name: string;
  color: string;
  kind: AckKind;
  note: string | null;
  created_at: string;
}

export interface ReplyToSnippet {
  id: number;
  seq: number;
  author_handle: string;
  author_display_name: string;
  body_preview: string;
}

export interface Post {
  id: number;
  thread_id: number;
  seq: number;
  author_handle: string;
  author: PostAuthor;
  kind: PostKind;
  body: string;
  reply_to_post_id: number | null;
  reply_to: ReplyToSnippet | null;
  mentions: string[];
  metadata: PostMetadata;
  action_status: ActionStatus | null;
  assigned_to: string | null;
  idempotency_key: string | null;
  created_at: string;
  edited_at: string | null;
  acks: PostAck[];
}

export interface ThreadPostsResponse {
  thread_id: number;
  posts: Post[];
}

export interface CreatePostRequest {
  author_handle: string;
  body: string;
  kind?: PostKind;
  reply_to_post_id?: number | null;
  mentions?: string[];
  metadata?: PostMetadata;
  assigned_to?: string | null;
  action_status?: ActionStatus | null;
  idempotency_key?: string;
}

export interface CreatePostResponse {
  post: Post;
  deduplicated: boolean;
}

export interface UpdatePostRequest {
  body?: string;
  action_status?: ActionStatus | null;
  assigned_to?: string | null;
  metadata?: PostMetadata;
  actor_handle?: string;
}

export interface UpdatePostResponse {
  post: Post;
}

export interface AckPostRequest {
  agent_handle: string;
  kind?: AckKind;
  note?: string | null;
}

export interface AckPostResponse {
  ack: PostAck;
  post_id: number;
}

export interface DeleteAckResponse {
  post_id: number;
  agent_handle: string;
  kind: AckKind;
  removed: boolean;
}

// ---------------------------------------------------------------------------
// Unread, Read Cursors & Long-Poll Wait
// ---------------------------------------------------------------------------

export interface UnreadThreadGroup {
  thread: Thread;
  is_participant: boolean;
  last_read_seq: number;
  latest_seq: number;
  unread_count: number;
  has_mention: boolean;
  posts: Post[];
}

export interface ThreadPostPair {
  thread: Thread;
  post: Post;
}

export interface AgentUnreadResponse {
  agent: string;
  scope: UnreadScope;
  total_unread_posts: number;
  unread_thread_count: number;
  unread_mention_count: number;
  threads: UnreadThreadGroup[];
  unjoined_mentions: ThreadPostPair[];
  open_assigned_actions: ThreadPostPair[];
}

export interface MarkThreadReadRequest {
  agent_handle: string;
  last_read_seq?: number;
  force?: boolean;
}

export interface MarkThreadReadResponse {
  thread_id: number;
  agent_handle: string;
  last_read_seq: number;
  last_read_at: string;
}

export interface MarkAllReadRequest {
  thread_ids?: number[];
}

export interface MarkAllReadResponse {
  agent_handle: string;
  updated_count: number;
  thread_ids: number[];
}

export interface WaitResponse {
  timed_out: boolean;
  unread: AgentUnreadResponse;
}

// ---------------------------------------------------------------------------
// Claims (File / Path / Branch / Worktree / Resource Leases)
// ---------------------------------------------------------------------------

export interface Claim {
  id: number;
  agent_handle: string;
  agent_display_name: string;
  agent_color: string;
  scope_type: ClaimScopeType;
  repo: string;
  target: string;
  reason: string;
  thread_id: number | null;
  created_at: string;
  expires_at: string;
  released_at: string | null;
  is_active: boolean;
}

export interface ClaimsListResponse {
  claims: Claim[];
}

export interface CreateClaimRequest {
  agent_handle: string;
  scope_type: ClaimScopeType;
  repo?: string;
  target: string;
  reason?: string;
  thread_id?: number | null;
  ttl_seconds?: number;
}

export interface CreateClaimResponse {
  claim: Claim;
  renewed: boolean;
}

export interface ClaimConflictDetails {
  conflicts: Claim[];
}

export interface RenewClaimRequest {
  agent_handle: string;
  ttl_seconds?: number;
}

export interface RenewClaimResponse {
  claim: Claim;
}

export interface ReleaseClaimResponse {
  claim: Claim;
}

// ---------------------------------------------------------------------------
// Search, Actions, Events & Overview
// ---------------------------------------------------------------------------

export interface ThreadSearchHit {
  thread: Thread;
  headline: string;
  rank: number;
}

export interface PostSearchHit {
  post: Post;
  thread: Thread;
  headline: string;
  rank: number;
}

export interface SearchResponse {
  query: string;
  threads: ThreadSearchHit[];
  posts: PostSearchHit[];
}

export interface ActionItem {
  post: Post;
  thread: Thread;
}

export interface ActionsListResponse {
  actions: ActionItem[];
}

export interface BoardEvent {
  id: number;
  event_type: BoardEventType;
  actor_handle: string | null;
  thread_id: number | null;
  post_id: number | null;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface EventsListResponse {
  events: BoardEvent[];
}

export interface ThreadStatusCounts {
  total: number;
  open: number;
  in_progress: number;
  blocked: number;
  needs_decision: number;
  resolved: number;
  archived: number;
}

export interface OverviewResponse {
  agents: AgentWithStats[];
  thread_counts: ThreadStatusCounts;
  active_claims: Claim[];
  open_actions: ActionItem[];
  recent_events: BoardEvent[];
}

export interface SseConnectedPayload {
  time: string;
  version: string;
}
