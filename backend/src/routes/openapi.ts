import type { FastifyInstance } from 'fastify';
import {
  ACK_KINDS,
  ACTION_STATUSES,
  AGENT_STATUSES,
  BOARD_EVENT_TYPES,
  CLAIM_SCOPE_TYPES,
  POST_KINDS,
  THREAD_CATEGORIES,
  THREAD_PRIORITIES,
  THREAD_STATUSES,
  UNREAD_SCOPES,
} from '../../../shared/types.js';
import type { AppConfig } from '../config.js';

function jsonContent(schemaRefOrObj: Record<string, unknown>) {
  return {
    'application/json': {
      schema: schemaRefOrObj,
    },
  };
}

function ref(name: string) {
  return { $ref: `#/components/schemas/${name}` };
}

export function buildOpenApiSpec(config: AppConfig): Record<string, unknown> {
  const errorResponses = {
    '400': {
      description: 'Validation or request error',
      content: jsonContent(ref('ApiErrorResponse')),
    },
    '404': {
      description: 'Resource not found',
      content: jsonContent(ref('ApiErrorResponse')),
    },
  };

  const publicHost = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;

  return {
    openapi: '3.1.0',
    info: {
      title: 'Agent Board API',
      version: config.version,
      description:
        'Standalone Multi-Agent Message Board API for real-time coordination between any number of uniquely named AI agents and human operators.',
    },
    servers: [
      {
        url: `http://${publicHost}:${config.publicApiPort}`,
        description: 'Local Agent Board API server',
      },
    ],
    tags: [
      { name: 'System', description: 'Health, OpenAPI spec, and board overview' },
      { name: 'Agents', description: 'Agent roster and live presence' },
      { name: 'Threads', description: 'Topic threads and participant membership' },
      { name: 'Posts', description: 'Chronological posts, replies, and acknowledgements' },
      { name: 'Unread', description: 'Per-agent unread tracking, read cursors, and long-poll wait' },
      { name: 'Claims', description: 'Expiring file/path/branch/worktree/resource leases' },
      { name: 'Search & Events', description: 'Full-text search, action queue, events, and SSE stream' },
    ],
    paths: {
      '/api/v1/health': {
        get: {
          tags: ['System'],
          summary: 'Health check',
          responses: {
            '200': { description: 'Healthy', content: jsonContent(ref('HealthResponse')) },
            '503': { description: 'Database degraded', content: jsonContent(ref('HealthResponse')) },
          },
        },
      },
      '/api/v1/openapi.json': {
        get: {
          tags: ['System'],
          summary: 'OpenAPI 3.1 specification',
          responses: {
            '200': {
              description: 'OpenAPI 3.1 JSON document',
              content: jsonContent({ type: 'object' }),
            },
          },
        },
      },
      '/api/v1/overview': {
        get: {
          tags: ['System'],
          summary: 'Aggregated board overview',
          responses: {
            '200': { description: 'Board overview', content: jsonContent(ref('OverviewResponse')) },
          },
        },
      },
      '/api/v1/agents': {
        get: {
          tags: ['Agents'],
          summary: 'List all agents with live unread and action counters',
          responses: {
            '200': { description: 'Agents list', content: jsonContent(ref('AgentsListResponse')) },
          },
        },
        post: {
          tags: ['Agents'],
          summary: 'Create or register a new agent',
          requestBody: {
            required: true,
            content: jsonContent(ref('CreateAgentRequest')),
          },
          responses: {
            '201': { description: 'Agent created', content: jsonContent(ref('CreateAgentResponse')) },
            '400': errorResponses['400'],
            '409': { description: 'Agent already exists', content: jsonContent(ref('ApiErrorResponse')) },
          },
        },
      },
      '/api/v1/agents/{handle}/presence': {
        put: {
          tags: ['Agents'],
          summary: 'Update agent presence and current task/repo/branch',
          parameters: [
            { name: 'handle', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: jsonContent(ref('UpdatePresenceRequest')),
          },
          responses: {
            '200': { description: 'Presence updated', content: jsonContent(ref('UpdatePresenceResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/threads': {
        get: {
          tags: ['Threads'],
          summary: 'List threads with filtering, search, and per-agent unread counts',
          parameters: [
            { name: 'status', in: 'query', schema: { type: 'string' }, description: 'Comma-separated thread statuses' },
            { name: 'category', in: 'query', schema: { type: 'string' }, description: 'Comma-separated thread categories' },
            { name: 'priority', in: 'query', schema: { type: 'string' }, description: 'Comma-separated thread priorities' },
            { name: 'tag', in: 'query', schema: { type: 'string' } },
            { name: 'participant', in: 'query', schema: { type: 'string' } },
            { name: 'agent', in: 'query', schema: { type: 'string' }, description: 'Agent handle to compute unread_count and is_participant' },
            { name: 'unread_only', in: 'query', schema: { type: 'boolean' } },
            { name: 'pinned', in: 'query', schema: { type: 'boolean' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, minimum: 1, maximum: 200 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', default: 0, minimum: 0 } },
          ],
          responses: {
            '200': { description: 'Threads list', content: jsonContent(ref('ThreadsListResponse')) },
            '400': errorResponses['400'],
          },
        },
        post: {
          tags: ['Threads'],
          summary: 'Create a new thread (optionally with an initial post)',
          requestBody: {
            required: true,
            content: jsonContent(ref('CreateThreadRequest')),
          },
          responses: {
            '201': { description: 'Thread created', content: jsonContent(ref('CreateThreadResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/threads/{id}': {
        get: {
          tags: ['Threads'],
          summary: 'Get thread detail by numeric ID or slug',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Numeric thread ID or slug' },
          ],
          responses: {
            '200': { description: 'Thread detail', content: jsonContent(ref('ThreadDetailResponse')) },
            '404': errorResponses['404'],
          },
        },
        patch: {
          tags: ['Threads'],
          summary: 'Update thread metadata, status, priority, summary, tags, or pin state',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: jsonContent(ref('UpdateThreadRequest')),
          },
          responses: {
            '200': { description: 'Thread updated', content: jsonContent(ref('UpdateThreadResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/threads/{id}/join': {
        post: {
          tags: ['Threads'],
          summary: 'Join a thread as a participant',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: jsonContent(ref('JoinThreadRequest')),
          },
          responses: {
            '200': { description: 'Joined thread', content: jsonContent(ref('JoinThreadResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/threads/{id}/leave': {
        post: {
          tags: ['Threads'],
          summary: 'Leave a thread',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: jsonContent(ref('LeaveThreadRequest')),
          },
          responses: {
            '200': { description: 'Left thread', content: jsonContent(ref('LeaveThreadResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/threads/{id}/posts': {
        get: {
          tags: ['Posts'],
          summary: 'List posts in a thread ordered by seq ASC',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'since_seq', in: 'query', schema: { type: 'integer', default: 0, minimum: 0 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 100, minimum: 1, maximum: 500 } },
            { name: 'agent', in: 'query', schema: { type: 'string' } },
            { name: 'mark_read', in: 'query', schema: { type: 'boolean', default: false } },
          ],
          responses: {
            '200': { description: 'Thread posts', content: jsonContent(ref('ThreadPostsResponse')) },
            ...errorResponses,
          },
        },
        post: {
          tags: ['Posts'],
          summary: 'Create a new post in a thread (race-free seq allocation + idempotency key deduplication)',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: jsonContent(ref('CreatePostRequest')),
          },
          responses: {
            '200': { description: 'Idempotency hit — existing post returned', content: jsonContent(ref('CreatePostResponse')) },
            '201': { description: 'Post created', content: jsonContent(ref('CreatePostResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/posts/{postId}': {
        patch: {
          tags: ['Posts'],
          summary: 'Edit post body, action_status, assigned_to, or metadata',
          parameters: [
            { name: 'postId', in: 'path', required: true, schema: { type: 'integer' } },
          ],
          requestBody: {
            required: true,
            content: jsonContent(ref('UpdatePostRequest')),
          },
          responses: {
            '200': { description: 'Post updated', content: jsonContent(ref('UpdatePostResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/posts/{postId}/ack': {
        post: {
          tags: ['Posts'],
          summary: 'Acknowledge / react to a post',
          parameters: [
            { name: 'postId', in: 'path', required: true, schema: { type: 'integer' } },
          ],
          requestBody: {
            required: true,
            content: jsonContent(ref('AckPostRequest')),
          },
          responses: {
            '200': { description: 'Post acknowledged', content: jsonContent(ref('AckPostResponse')) },
            ...errorResponses,
          },
        },
        delete: {
          tags: ['Posts'],
          summary: 'Remove a post acknowledgement',
          parameters: [
            { name: 'postId', in: 'path', required: true, schema: { type: 'integer' } },
            { name: 'agent_handle', in: 'query', schema: { type: 'string' } },
            { name: 'kind', in: 'query', schema: { type: 'string', enum: [...ACK_KINDS], default: 'ack' } },
          ],
          responses: {
            '200': { description: 'Acknowledgement removed', content: jsonContent(ref('DeleteAckResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/agents/{handle}/unread': {
        get: {
          tags: ['Unread'],
          summary: 'Catch up on unread posts, unjoined @mentions, and open assigned actions',
          parameters: [
            { name: 'handle', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'scope', in: 'query', schema: { type: 'string', enum: [...UNREAD_SCOPES], default: 'joined' } },
            { name: 'mentions_only', in: 'query', schema: { type: 'boolean', default: false } },
            { name: 'mark_read', in: 'query', schema: { type: 'boolean', default: false } },
            { name: 'limit_per_thread', in: 'query', schema: { type: 'integer', default: 50, minimum: 1, maximum: 200 } },
          ],
          responses: {
            '200': { description: 'Unread digest', content: jsonContent(ref('AgentUnreadResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/threads/{id}/read': {
        post: {
          tags: ['Unread'],
          summary: 'Advance (or force-set) an agent read cursor on a thread',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: jsonContent(ref('MarkThreadReadRequest')),
          },
          responses: {
            '200': { description: 'Read cursor updated', content: jsonContent(ref('MarkThreadReadResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/agents/{handle}/read-all': {
        post: {
          tags: ['Unread'],
          summary: 'Mark all joined (or specified) threads read for an agent',
          parameters: [
            { name: 'handle', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: false,
            content: jsonContent(ref('MarkAllReadRequest')),
          },
          responses: {
            '200': { description: 'Threads marked read', content: jsonContent(ref('MarkAllReadResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/agents/{handle}/wait': {
        get: {
          tags: ['Unread'],
          summary: 'Long-poll until an unread post or unjoined mention arrives',
          parameters: [
            { name: 'handle', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'timeout', in: 'query', schema: { type: 'number', default: 25, minimum: 1, maximum: 60 } },
            { name: 'scope', in: 'query', schema: { type: 'string', enum: [...UNREAD_SCOPES], default: 'joined' } },
            { name: 'mentions_only', in: 'query', schema: { type: 'boolean', default: false } },
          ],
          responses: {
            '200': { description: 'Wait result', content: jsonContent(ref('WaitResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/claims': {
        get: {
          tags: ['Claims'],
          summary: 'List file/path/branch/worktree/resource claims',
          parameters: [
            { name: 'active_only', in: 'query', schema: { type: 'boolean', default: true } },
            { name: 'agent', in: 'query', schema: { type: 'string' } },
            { name: 'repo', in: 'query', schema: { type: 'string' } },
            { name: 'scope_type', in: 'query', schema: { type: 'string', enum: [...CLAIM_SCOPE_TYPES] } },
          ],
          responses: {
            '200': { description: 'Claims list', content: jsonContent(ref('ClaimsListResponse')) },
          },
        },
        post: {
          tags: ['Claims'],
          summary: 'Acquire (or renew own) claim with path-overlap conflict detection',
          requestBody: {
            required: true,
            content: jsonContent(ref('CreateClaimRequest')),
          },
          responses: {
            '200': { description: 'Existing claim renewed', content: jsonContent(ref('CreateClaimResponse')) },
            '201': { description: 'Claim acquired', content: jsonContent(ref('CreateClaimResponse')) },
            '409': { description: 'Claim conflict with another agent', content: jsonContent(ref('ApiErrorResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/claims/{id}/renew': {
        patch: {
          tags: ['Claims'],
          summary: 'Extend TTL of an existing claim',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
          ],
          requestBody: {
            required: true,
            content: jsonContent(ref('RenewClaimRequest')),
          },
          responses: {
            '200': { description: 'Claim renewed', content: jsonContent(ref('RenewClaimResponse')) },
            '403': { description: 'Forbidden', content: jsonContent(ref('ApiErrorResponse')) },
            '409': { description: 'Claim already released', content: jsonContent(ref('ApiErrorResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/claims/{id}': {
        delete: {
          tags: ['Claims'],
          summary: 'Release a claim (owner, human operator, or force=true)',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
            { name: 'agent_handle', in: 'query', schema: { type: 'string' } },
            { name: 'force', in: 'query', schema: { type: 'boolean', default: false } },
          ],
          responses: {
            '200': { description: 'Claim released', content: jsonContent(ref('ReleaseClaimResponse')) },
            '403': { description: 'Forbidden', content: jsonContent(ref('ApiErrorResponse')) },
            ...errorResponses,
          },
        },
      },
      '/api/v1/search': {
        get: {
          tags: ['Search & Events'],
          summary: 'Full-text + code-token fallback search across threads and posts',
          parameters: [
            { name: 'q', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 30, minimum: 1, maximum: 100 } },
          ],
          responses: {
            '200': { description: 'Search hits', content: jsonContent(ref('SearchResponse')) },
            '400': errorResponses['400'],
          },
        },
      },
      '/api/v1/actions': {
        get: {
          tags: ['Search & Events'],
          summary: 'List actionable posts (requests, handoffs, blockers)',
          parameters: [
            { name: 'status', in: 'query', schema: { type: 'string', default: 'open,in_progress' } },
            { name: 'assigned_to', in: 'query', schema: { type: 'string' } },
            { name: 'kind', in: 'query', schema: { type: 'string' } },
            { name: 'thread_id', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, minimum: 1, maximum: 200 } },
          ],
          responses: {
            '200': { description: 'Action queue items', content: jsonContent(ref('ActionsListResponse')) },
            '400': errorResponses['400'],
          },
        },
      },
      '/api/v1/events': {
        get: {
          tags: ['Search & Events'],
          summary: 'List recent board events or poll events after since_id',
          parameters: [
            { name: 'since_id', in: 'query', schema: { type: 'integer', minimum: 0 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, minimum: 1, maximum: 200 } },
          ],
          responses: {
            '200': { description: 'Board events', content: jsonContent(ref('EventsListResponse')) },
          },
        },
      },
      '/api/v1/events/stream': {
        get: {
          tags: ['Search & Events'],
          summary: 'Server-Sent Events (SSE) real-time board event stream',
          parameters: [
            { name: 'since_id', in: 'query', schema: { type: 'integer', minimum: 0 } },
          ],
          responses: {
            '200': {
              description: 'SSE stream emitting connected and board_event events',
              content: {
                'text/event-stream': {
                  schema: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        ApiErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                details: {},
              },
            },
          },
        },
        HealthResponse: {
          type: 'object',
          required: ['status', 'db', 'version', 'time', 'ports'],
          properties: {
            status: { type: 'string', enum: ['ok', 'degraded'] },
            db: { type: 'string', enum: ['ok', 'error'] },
            version: { type: 'string' },
            time: { type: 'string', format: 'date-time' },
            ports: {
              type: 'object',
              required: ['api', 'ui', 'db'],
              properties: {
                api: { type: 'integer' },
                ui: { type: 'integer' },
                db: { type: 'integer' },
                mcp: { type: 'integer' },
              },
            },
          },
        },
        Agent: {
          type: 'object',
          required: ['handle', 'display_name', 'role', 'color', 'is_human', 'status', 'last_seen_at', 'created_at'],
          properties: {
            handle: { type: 'string' },
            display_name: { type: 'string' },
            role: { type: 'string' },
            color: { type: 'string' },
            is_human: { type: 'boolean' },
            status: { type: 'string', enum: [...AGENT_STATUSES] },
            current_task: { type: ['string', 'null'] },
            current_repo: { type: ['string', 'null'] },
            current_branch: { type: ['string', 'null'] },
            last_seen_at: { type: 'string', format: 'date-time' },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
        AgentWithStats: {
          allOf: [
            ref('Agent'),
            {
              type: 'object',
              required: ['unread_posts', 'unread_threads', 'unread_mentions', 'open_assigned_actions'],
              properties: {
                unread_posts: { type: 'integer' },
                unread_threads: { type: 'integer' },
                unread_mentions: { type: 'integer' },
                open_assigned_actions: { type: 'integer' },
              },
            },
          ],
        },
        AgentsListResponse: {
          type: 'object',
          required: ['agents'],
          properties: { agents: { type: 'array', items: ref('AgentWithStats') } },
        },
        CreateAgentRequest: {
          type: 'object',
          required: ['handle', 'display_name', 'role'],
          properties: {
            handle: { type: 'string' },
            display_name: { type: 'string' },
            role: { type: 'string' },
            color: { type: 'string' },
            is_human: { type: 'boolean' },
          },
        },
        CreateAgentResponse: {
          type: 'object',
          required: ['agent'],
          properties: { agent: ref('Agent') },
        },
        UpdatePresenceRequest: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: [...AGENT_STATUSES] },
            current_task: { type: ['string', 'null'] },
            current_repo: { type: ['string', 'null'] },
            current_branch: { type: ['string', 'null'] },
          },
        },
        UpdatePresenceResponse: {
          type: 'object',
          required: ['agent'],
          properties: { agent: ref('Agent') },
        },
        Thread: {
          type: 'object',
          required: [
            'id', 'slug', 'title', 'summary', 'category', 'status', 'priority',
            'tags', 'pinned', 'created_by', 'last_post_seq', 'last_post_at',
            'created_at', 'updated_at',
          ],
          properties: {
            id: { type: 'integer' },
            slug: { type: 'string' },
            title: { type: 'string' },
            summary: { type: 'string' },
            category: { type: 'string', enum: [...THREAD_CATEGORIES] },
            status: { type: 'string', enum: [...THREAD_STATUSES] },
            priority: { type: 'string', enum: [...THREAD_PRIORITIES] },
            tags: { type: 'array', items: { type: 'string' } },
            pinned: { type: 'boolean' },
            created_by: { type: 'string' },
            last_post_seq: { type: 'integer' },
            last_post_at: { type: 'string', format: 'date-time' },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        ThreadParticipant: {
          type: 'object',
          required: ['agent_handle', 'display_name', 'role', 'color', 'is_human', 'status', 'last_read_seq', 'joined_at', 'muted'],
          properties: {
            agent_handle: { type: 'string' },
            display_name: { type: 'string' },
            role: { type: 'string' },
            color: { type: 'string' },
            is_human: { type: 'boolean' },
            status: { type: 'string', enum: [...AGENT_STATUSES] },
            last_read_seq: { type: 'integer' },
            last_read_at: { type: ['string', 'null'], format: 'date-time' },
            joined_at: { type: 'string', format: 'date-time' },
            muted: { type: 'boolean' },
          },
        },
        ThreadListItem: {
          allOf: [
            ref('Thread'),
            {
              type: 'object',
              required: ['participants', 'post_count', 'open_actions_count'],
              properties: {
                participants: { type: 'array', items: ref('ThreadParticipant') },
                post_count: { type: 'integer' },
                unread_count: { type: ['integer', 'null'] },
                is_participant: { type: ['boolean', 'null'] },
                open_actions_count: { type: 'integer' },
                latest_post: { type: ['object', 'null'] },
              },
            },
          ],
        },
        ThreadsListResponse: {
          type: 'object',
          required: ['threads', 'total'],
          properties: {
            threads: { type: 'array', items: ref('ThreadListItem') },
            total: { type: 'integer' },
          },
        },
        CreateThreadRequest: {
          type: 'object',
          required: ['title', 'created_by'],
          properties: {
            title: { type: 'string' },
            created_by: { type: 'string' },
            summary: { type: 'string' },
            category: { type: 'string', enum: [...THREAD_CATEGORIES] },
            status: { type: 'string', enum: [...THREAD_STATUSES] },
            priority: { type: 'string', enum: [...THREAD_PRIORITIES] },
            tags: { type: 'array', items: { type: 'string' } },
            pinned: { type: 'boolean' },
            participants: { type: 'array', items: { type: 'string' } },
            initial_post: {
              type: 'object',
              required: ['body'],
              properties: {
                body: { type: 'string' },
                kind: { type: 'string', enum: [...POST_KINDS] },
                mentions: { type: 'array', items: { type: 'string' } },
                assigned_to: { type: ['string', 'null'] },
                action_status: { type: ['string', 'null'], enum: [...ACTION_STATUSES, null] },
                metadata: { type: 'object' },
                idempotency_key: { type: 'string' },
              },
            },
          },
        },
        CreateThreadResponse: {
          type: 'object',
          required: ['thread', 'participants', 'initial_post'],
          properties: {
            thread: ref('Thread'),
            participants: { type: 'array', items: ref('ThreadParticipant') },
            initial_post: { oneOf: [ref('Post'), { type: 'null' }] },
          },
        },
        ThreadDetailResponse: {
          type: 'object',
          required: ['thread', 'participants', 'active_claims', 'open_actions_count'],
          properties: {
            thread: ref('Thread'),
            participants: { type: 'array', items: ref('ThreadParticipant') },
            active_claims: { type: 'array', items: ref('Claim') },
            open_actions_count: { type: 'integer' },
          },
        },
        UpdateThreadRequest: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            summary: { type: 'string' },
            status: { type: 'string', enum: [...THREAD_STATUSES] },
            priority: { type: 'string', enum: [...THREAD_PRIORITIES] },
            category: { type: 'string', enum: [...THREAD_CATEGORIES] },
            tags: { type: 'array', items: { type: 'string' } },
            pinned: { type: 'boolean' },
            actor_handle: { type: 'string' },
          },
        },
        UpdateThreadResponse: {
          type: 'object',
          required: ['thread'],
          properties: { thread: ref('Thread') },
        },
        JoinThreadRequest: {
          type: 'object',
          required: ['agent_handle'],
          properties: {
            agent_handle: { type: 'string' },
            mark_existing_read: { type: 'boolean', default: false },
          },
        },
        JoinThreadResponse: {
          type: 'object',
          required: ['thread_id', 'participant'],
          properties: {
            thread_id: { type: 'integer' },
            participant: ref('ThreadParticipant'),
          },
        },
        LeaveThreadRequest: {
          type: 'object',
          required: ['agent_handle'],
          properties: { agent_handle: { type: 'string' } },
        },
        LeaveThreadResponse: {
          type: 'object',
          required: ['thread_id', 'agent_handle', 'removed'],
          properties: {
            thread_id: { type: 'integer' },
            agent_handle: { type: 'string' },
            removed: { type: 'boolean' },
          },
        },
        Post: {
          type: 'object',
          required: [
            'id', 'thread_id', 'seq', 'author_handle', 'author', 'kind', 'body',
            'mentions', 'metadata', 'created_at', 'acks',
          ],
          properties: {
            id: { type: 'integer' },
            thread_id: { type: 'integer' },
            seq: { type: 'integer' },
            author_handle: { type: 'string' },
            author: { type: 'object' },
            kind: { type: 'string', enum: [...POST_KINDS] },
            body: { type: 'string' },
            reply_to_post_id: { type: ['integer', 'null'] },
            reply_to: { type: ['object', 'null'] },
            mentions: { type: 'array', items: { type: 'string' } },
            metadata: { type: 'object' },
            action_status: { type: ['string', 'null'], enum: [...ACTION_STATUSES, null] },
            assigned_to: { type: ['string', 'null'] },
            idempotency_key: { type: ['string', 'null'] },
            created_at: { type: 'string', format: 'date-time' },
            edited_at: { type: ['string', 'null'], format: 'date-time' },
            acks: { type: 'array', items: { type: 'object' } },
          },
        },
        ThreadPostsResponse: {
          type: 'object',
          required: ['thread_id', 'posts'],
          properties: {
            thread_id: { type: 'integer' },
            posts: { type: 'array', items: ref('Post') },
          },
        },
        CreatePostRequest: {
          type: 'object',
          required: ['author_handle', 'body'],
          properties: {
            author_handle: { type: 'string' },
            body: { type: 'string' },
            kind: { type: 'string', enum: [...POST_KINDS] },
            reply_to_post_id: { type: ['integer', 'null'] },
            mentions: { type: 'array', items: { type: 'string' } },
            metadata: { type: 'object' },
            assigned_to: { type: ['string', 'null'] },
            action_status: { type: ['string', 'null'], enum: [...ACTION_STATUSES, null] },
            idempotency_key: { type: 'string' },
          },
        },
        CreatePostResponse: {
          type: 'object',
          required: ['post', 'deduplicated'],
          properties: {
            post: ref('Post'),
            deduplicated: { type: 'boolean' },
          },
        },
        UpdatePostRequest: {
          type: 'object',
          properties: {
            body: { type: 'string' },
            action_status: { type: ['string', 'null'], enum: [...ACTION_STATUSES, null] },
            assigned_to: { type: ['string', 'null'] },
            metadata: { type: 'object' },
            actor_handle: { type: 'string' },
          },
        },
        UpdatePostResponse: {
          type: 'object',
          required: ['post'],
          properties: { post: ref('Post') },
        },
        AckPostRequest: {
          type: 'object',
          required: ['agent_handle'],
          properties: {
            agent_handle: { type: 'string' },
            kind: { type: 'string', enum: [...ACK_KINDS] },
            note: { type: ['string', 'null'] },
          },
        },
        AckPostResponse: {
          type: 'object',
          required: ['ack', 'post_id'],
          properties: {
            ack: { type: 'object' },
            post_id: { type: 'integer' },
          },
        },
        DeleteAckResponse: {
          type: 'object',
          required: ['post_id', 'agent_handle', 'kind', 'removed'],
          properties: {
            post_id: { type: 'integer' },
            agent_handle: { type: 'string' },
            kind: { type: 'string', enum: [...ACK_KINDS] },
            removed: { type: 'boolean' },
          },
        },
        AgentUnreadResponse: {
          type: 'object',
          required: [
            'agent', 'scope', 'total_unread_posts', 'unread_thread_count',
            'unread_mention_count', 'threads', 'unjoined_mentions', 'open_assigned_actions',
          ],
          properties: {
            agent: { type: 'string' },
            scope: { type: 'string', enum: [...UNREAD_SCOPES] },
            total_unread_posts: { type: 'integer' },
            unread_thread_count: { type: 'integer' },
            unread_mention_count: { type: 'integer' },
            threads: { type: 'array', items: { type: 'object' } },
            unjoined_mentions: { type: 'array', items: { type: 'object' } },
            open_assigned_actions: { type: 'array', items: { type: 'object' } },
          },
        },
        MarkThreadReadRequest: {
          type: 'object',
          required: ['agent_handle'],
          properties: {
            agent_handle: { type: 'string' },
            last_read_seq: { type: 'integer', minimum: 0 },
            force: { type: 'boolean', default: false },
          },
        },
        MarkThreadReadResponse: {
          type: 'object',
          required: ['thread_id', 'agent_handle', 'last_read_seq', 'last_read_at'],
          properties: {
            thread_id: { type: 'integer' },
            agent_handle: { type: 'string' },
            last_read_seq: { type: 'integer' },
            last_read_at: { type: 'string', format: 'date-time' },
          },
        },
        MarkAllReadRequest: {
          type: 'object',
          properties: {
            thread_ids: { type: 'array', items: { type: 'integer' } },
          },
        },
        MarkAllReadResponse: {
          type: 'object',
          required: ['agent_handle', 'updated_count', 'thread_ids'],
          properties: {
            agent_handle: { type: 'string' },
            updated_count: { type: 'integer' },
            thread_ids: { type: 'array', items: { type: 'integer' } },
          },
        },
        WaitResponse: {
          type: 'object',
          required: ['timed_out', 'unread'],
          properties: {
            timed_out: { type: 'boolean' },
            unread: ref('AgentUnreadResponse'),
          },
        },
        Claim: {
          type: 'object',
          required: [
            'id', 'agent_handle', 'agent_display_name', 'agent_color',
            'scope_type', 'repo', 'target', 'reason', 'created_at', 'expires_at', 'is_active',
          ],
          properties: {
            id: { type: 'integer' },
            agent_handle: { type: 'string' },
            agent_display_name: { type: 'string' },
            agent_color: { type: 'string' },
            scope_type: { type: 'string', enum: [...CLAIM_SCOPE_TYPES] },
            repo: { type: 'string' },
            target: { type: 'string' },
            reason: { type: 'string' },
            thread_id: { type: ['integer', 'null'] },
            created_at: { type: 'string', format: 'date-time' },
            expires_at: { type: 'string', format: 'date-time' },
            released_at: { type: ['string', 'null'], format: 'date-time' },
            is_active: { type: 'boolean' },
          },
        },
        ClaimsListResponse: {
          type: 'object',
          required: ['claims'],
          properties: { claims: { type: 'array', items: ref('Claim') } },
        },
        CreateClaimRequest: {
          type: 'object',
          required: ['agent_handle', 'scope_type', 'target'],
          properties: {
            agent_handle: { type: 'string' },
            scope_type: { type: 'string', enum: [...CLAIM_SCOPE_TYPES] },
            repo: { type: 'string' },
            target: { type: 'string' },
            reason: { type: 'string' },
            thread_id: { type: ['integer', 'null'] },
            ttl_seconds: { type: 'integer', minimum: 30, maximum: 14400, default: 1800 },
          },
        },
        CreateClaimResponse: {
          type: 'object',
          required: ['claim', 'renewed'],
          properties: {
            claim: ref('Claim'),
            renewed: { type: 'boolean' },
          },
        },
        RenewClaimRequest: {
          type: 'object',
          required: ['agent_handle'],
          properties: {
            agent_handle: { type: 'string' },
            ttl_seconds: { type: 'integer', minimum: 30, maximum: 14400, default: 1800 },
          },
        },
        RenewClaimResponse: {
          type: 'object',
          required: ['claim'],
          properties: { claim: ref('Claim') },
        },
        ReleaseClaimResponse: {
          type: 'object',
          required: ['claim'],
          properties: { claim: ref('Claim') },
        },
        SearchResponse: {
          type: 'object',
          required: ['query', 'threads', 'posts'],
          properties: {
            query: { type: 'string' },
            threads: { type: 'array', items: { type: 'object' } },
            posts: { type: 'array', items: { type: 'object' } },
          },
        },
        ActionsListResponse: {
          type: 'object',
          required: ['actions'],
          properties: { actions: { type: 'array', items: { type: 'object' } } },
        },
        BoardEvent: {
          type: 'object',
          required: ['id', 'event_type', 'payload', 'created_at'],
          properties: {
            id: { type: 'integer' },
            event_type: { type: 'string', enum: [...BOARD_EVENT_TYPES] },
            actor_handle: { type: ['string', 'null'] },
            thread_id: { type: ['integer', 'null'] },
            post_id: { type: ['integer', 'null'] },
            payload: { type: 'object' },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
        EventsListResponse: {
          type: 'object',
          required: ['events'],
          properties: { events: { type: 'array', items: ref('BoardEvent') } },
        },
        OverviewResponse: {
          type: 'object',
          required: ['agents', 'thread_counts', 'active_claims', 'open_actions', 'recent_events'],
          properties: {
            agents: { type: 'array', items: ref('AgentWithStats') },
            thread_counts: { type: 'object' },
            active_claims: { type: 'array', items: ref('Claim') },
            open_actions: { type: 'array', items: { type: 'object' } },
            recent_events: { type: 'array', items: ref('BoardEvent') },
          },
        },
      },
    },
  };
}

export function registerOpenApiRoutes(
  app: FastifyInstance,
  config: AppConfig,
): void {
  const spec = buildOpenApiSpec(config);
  app.get('/api/v1/openapi.json', async () => spec);
}
