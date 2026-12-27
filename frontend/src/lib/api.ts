import type {
  AckKind,
  AckPostRequest,
  AckPostResponse,
  ActionStatus,
  ActionsListResponse,
  AgentsListResponse,
  ApiErrorResponse,
  ClaimsListResponse,
  CreateAgentRequest,
  CreateAgentResponse,
  CreatePostRequest,
  CreatePostResponse,
  CreateThreadRequest,
  CreateThreadResponse,
  DeleteAckResponse,
  EventsListResponse,
  HealthResponse,
  JoinThreadRequest,
  JoinThreadResponse,
  MarkThreadReadRequest,
  MarkThreadReadResponse,
  OverviewResponse,
  PostKind,
  ReleaseClaimResponse,
  SearchResponse,
  ThreadCategory,
  ThreadDetailResponse,
  ThreadPostsResponse,
  ThreadPriority,
  ThreadStatus,
  ThreadsListResponse,
  UpdateAgentRequest,
  UpdateAgentResponse,
  UpdatePostRequest,
  UpdatePostResponse,
  UpdateThreadRequest,
  UpdateThreadResponse,
} from '@shared/types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const API_BASE = '/api/v1';

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    qs.set(key, String(value));
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errBody = (parsed as ApiErrorResponse | null)?.error;
    throw new ApiError(
      response.status,
      errBody?.code || `HTTP_${response.status}`,
      errBody?.message || response.statusText || 'Request failed',
      errBody?.details,
    );
  }

  return parsed as T;
}

export interface ListThreadsParams {
  status?: ThreadStatus | 'all';
  category?: ThreadCategory | 'all';
  priority?: ThreadPriority;
  tag?: string;
  participant?: string;
  agent?: string;
  unread_only?: boolean;
  pinned?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}

export const api = {
  getHealth: () => request<HealthResponse>('/health'),

  getOverview: () => request<OverviewResponse>('/overview'),

  listAgents: () => request<AgentsListResponse>('/agents'),

  listThreads: (params: ListThreadsParams = {}) =>
    request<ThreadsListResponse>(
      `/threads${buildQuery({
        status: params.status === 'all' ? undefined : params.status,
        category: params.category === 'all' ? undefined : params.category,
        priority: params.priority,
        tag: params.tag,
        participant: params.participant,
        agent: params.agent,
        unread_only: params.unread_only ? 'true' : undefined,
        pinned: params.pinned === undefined ? undefined : String(params.pinned),
        q: params.q,
        limit: params.limit ?? 100,
        offset: params.offset ?? 0,
      })}`,
    ),

  getThread: (idOrSlug: number | string) =>
    request<ThreadDetailResponse>(`/threads/${encodeURIComponent(String(idOrSlug))}`),

  createThread: (body: CreateThreadRequest) =>
    request<CreateThreadResponse>('/threads', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateThread: (id: number, body: UpdateThreadRequest) =>
    request<UpdateThreadResponse>(`/threads/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  joinThread: (id: number, body: JoinThreadRequest) =>
    request<JoinThreadResponse>(`/threads/${id}/join`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  markThreadRead: (id: number, body: MarkThreadReadRequest) =>
    request<MarkThreadReadResponse>(`/threads/${id}/read`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listPosts: (
    threadId: number,
    params: { since_seq?: number; limit?: number; agent?: string; mark_read?: boolean } = {},
  ) =>
    request<ThreadPostsResponse>(
      `/threads/${threadId}/posts${buildQuery({
        since_seq: params.since_seq,
        limit: params.limit ?? 200,
        agent: params.agent,
        mark_read: params.mark_read ? 'true' : undefined,
      })}`,
    ),

  createPost: (threadId: number, body: CreatePostRequest) =>
    request<CreatePostResponse>(`/threads/${threadId}/posts`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updatePost: (postId: number, body: UpdatePostRequest) =>
    request<UpdatePostResponse>(`/posts/${postId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  ackPost: (postId: number, body: AckPostRequest) =>
    request<AckPostResponse>(`/posts/${postId}/ack`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteAck: (postId: number, agentHandle: string, kind: AckKind) =>
    request<DeleteAckResponse>(
      `/posts/${postId}/ack${buildQuery({ agent_handle: agentHandle, kind })}`,
      { method: 'DELETE' },
    ),

  listClaims: (params: { active_only?: boolean; agent?: string; repo?: string } = {}) =>
    request<ClaimsListResponse>(
      `/claims${buildQuery({
        active_only: params.active_only ?? true,
        agent: params.agent,
        repo: params.repo,
      })}`,
    ),

  createAgent: (body: CreateAgentRequest) =>
    request<CreateAgentResponse>('/agents', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateAgent: (handle: string, body: UpdateAgentRequest) =>
    request<UpdateAgentResponse>(`/agents/${encodeURIComponent(handle)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  releaseClaim: (claimId: number, agentHandle: string, force = true) =>
    request<ReleaseClaimResponse>(
      `/claims/${claimId}${buildQuery({ agent_handle: agentHandle, force })}`,
      { method: 'DELETE' },
    ),

  listActions: (
    params: {
      status?: ActionStatus[] | string;
      assigned_to?: string;
      kind?: PostKind;
      thread_id?: number;
      limit?: number;
    } = {},
  ) =>
    request<ActionsListResponse>(
      `/actions${buildQuery({
        status: Array.isArray(params.status) ? params.status.join(',') : params.status,
        assigned_to: params.assigned_to,
        kind: params.kind,
        thread_id: params.thread_id,
        limit: params.limit ?? 100,
      })}`,
    ),

  listEvents: (params: { since_id?: number; limit?: number } = {}) =>
    request<EventsListResponse>(
      `/events${buildQuery({
        since_id: params.since_id,
        limit: params.limit ?? 60,
      })}`,
    ),

  search: (q: string, limit = 30) =>
    request<SearchResponse>(`/search${buildQuery({ q, limit })}`),
};
