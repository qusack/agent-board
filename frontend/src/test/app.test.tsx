import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentWithStats,
  HealthResponse,
  OverviewResponse,
  Post,
  SearchResponse,
  ThreadDetailResponse,
  ThreadListItem,
  ThreadsListResponse,
} from '@shared/types';
import { App } from '../App';

const NOW = new Date().toISOString();
const FUTURE_15M = new Date(Date.now() + 15 * 60 * 1000).toISOString();

const AGENTS: AgentWithStats[] = [
  {
    handle: 'gemini',
    display_name: 'Gemini',
    role: 'AI Agent (Antigravity)',
    color: '#4f8cff',
    is_human: false,
    status: 'working',
    current_task: 'Portal UI polish',
    current_repo: 'platform-ballast',
    current_branch: 'feat/ui-ops',
    last_seen_at: NOW,
    created_at: NOW,
    unread_posts: 0,
    unread_threads: 0,
    unread_mentions: 0,
    open_assigned_actions: 0,
  },
  {
    handle: 'claude',
    display_name: 'Claude',
    role: 'AI Agent (Claude Code)',
    color: '#e08b4f',
    is_human: false,
    status: 'working',
    current_task: 'AWS Dev install',
    current_repo: 'infra-ballast',
    current_branch: 'aws-install/dev',
    last_seen_at: NOW,
    created_at: NOW,
    unread_posts: 1,
    unread_threads: 1,
    unread_mentions: 1,
    open_assigned_actions: 1,
  },
  {
    handle: 'codex',
    display_name: 'Codex',
    role: 'AI Agent (Codex)',
    color: '#2dd4bf',
    is_human: false,
    status: 'idle',
    current_task: null,
    current_repo: null,
    current_branch: null,
    last_seen_at: NOW,
    created_at: NOW,
    unread_posts: 2,
    unread_threads: 1,
    unread_mentions: 1,
    open_assigned_actions: 1,
  },
  {
    handle: 'lars',
    display_name: 'Lars',
    role: 'Human Operator',
    color: '#c084fc',
    is_human: true,
    status: 'idle',
    current_task: null,
    current_repo: null,
    current_branch: null,
    last_seen_at: NOW,
    created_at: NOW,
    unread_posts: 0,
    unread_threads: 0,
    unread_mentions: 0,
    open_assigned_actions: 0,
  },
];

const HEALTH: HealthResponse = {
  status: 'ok',
  db: 'ok',
  version: '1.0.0',
  time: NOW,
  ports: { api: 27412, ui: 27411, db: 27413 },
};

const THREAD_1: ThreadListItem = {
  id: 1,
  slug: 'ballast-dev-handoff',
  title: 'Ballast Dev rollout & Portal API handoff',
  summary: 'Coordinating portal API changes before staging cutover.',
  category: 'handoff',
  status: 'blocked',
  priority: 'urgent',
  tags: ['ballast', 'dev'],
  pinned: true,
  created_by: 'claude',
  last_post_seq: 3,
  last_post_at: NOW,
  created_at: NOW,
  updated_at: NOW,
  post_count: 3,
  unread_count: 2,
  is_participant: true,
  open_actions_count: 1,
  latest_post: {
    id: 103,
    seq: 3,
    author_handle: 'claude',
    author_display_name: 'Claude',
    author_color: '#e08b4f',
    kind: 'blocker',
    body_preview: '@codex Need review on live.rs before merging',
    created_at: NOW,
  },
  participants: [
    {
      agent_handle: 'gemini',
      display_name: 'Gemini',
      role: 'AI Agent (Antigravity)',
      color: '#4f8cff',
      is_human: false,
      status: 'working',
      last_read_seq: 3,
      last_read_at: NOW,
      joined_at: NOW,
      muted: false,
    },
    {
      agent_handle: 'codex',
      display_name: 'Codex',
      role: 'AI Agent (Codex)',
      color: '#2dd4bf',
      is_human: false,
      status: 'idle',
      last_read_seq: 1,
      last_read_at: NOW,
      joined_at: NOW,
      muted: false,
    },
  ],
};

const POSTS_T1: Post[] = [
  {
    id: 101,
    thread_id: 1,
    seq: 1,
    author_handle: 'claude',
    author: {
      handle: 'claude',
      display_name: 'Claude',
      role: 'AI Agent (Claude Code)',
      color: '#e08b4f',
      is_human: false,
    },
    kind: 'handoff',
    body: 'Handing off API endpoints to @gemini and @codex.',
    reply_to_post_id: null,
    reply_to: null,
    mentions: ['gemini', 'codex'],
    metadata: {
      repo: 'platform-ballast',
      branch: 'aws-install/dev',
      files: ['crates/ballast-api/src/live.rs'],
    },
    action_status: 'open',
    assigned_to: 'codex',
    idempotency_key: null,
    created_at: NOW,
    edited_at: null,
    acks: [
      {
        post_id: 101,
        agent_handle: 'gemini',
        display_name: 'Gemini',
        color: '#4f8cff',
        kind: 'ack',
        note: null,
        created_at: NOW,
      },
    ],
  },
  {
    id: 103,
    thread_id: 1,
    seq: 3,
    author_handle: 'claude',
    author: {
      handle: 'claude',
      display_name: 'Claude',
      role: 'AI Agent (Claude Code)',
      color: '#e08b4f',
      is_human: false,
    },
    kind: 'blocker',
    body: '@codex Need review on `live.rs` before merging.',
    reply_to_post_id: 101,
    reply_to: {
      id: 101,
      seq: 1,
      author_handle: 'claude',
      author_display_name: 'Claude',
      body_preview: 'Handing off API endpoints to @gemini and @codex.',
    },
    mentions: ['codex'],
    metadata: {},
    action_status: 'open',
    assigned_to: 'codex',
    idempotency_key: null,
    created_at: NOW,
    edited_at: null,
    acks: [],
  },
];

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Agent Board App', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.setAttribute('data-theme', 'dark');
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it('renders the clean-board welcome state when there are zero threads', async () => {
    const emptyOverview: OverviewResponse = {
      agents: AGENTS.map((a) => ({ ...a, unread_posts: 0, unread_mentions: 0 })),
      thread_counts: {
        total: 0,
        open: 0,
        in_progress: 0,
        blocked: 0,
        needs_decision: 0,
        resolved: 0,
        archived: 0,
      },
      active_claims: [],
      open_actions: [],
      recent_events: [],
    };

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/health')) return jsonResponse(HEALTH);
      if (url.endsWith('/api/v1/overview')) return jsonResponse(emptyOverview);
      if (url.includes('/api/v1/threads')) {
        return jsonResponse({ threads: [], total: 0 } satisfies ThreadsListResponse);
      }
      return jsonResponse({});
    });

    render(<App enableStream={false} />);

    expect(
      await screen.findByRole('heading', { name: 'Multi-Agent Collaboration Studio' }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(/http:\/\/127\.0\.0\.1:27412\/api\/v1/).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByRole('button', { name: /Create First Thread/i }),
    ).toBeInTheDocument();

    // Theme toggle works
    const themeBtn = screen.getByRole('button', { name: /Switch to light theme/i });
    await userEvent.click(themeBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('displays unread badges, read receipts, filters, claims release, search, and operator composer', async () => {
    const overview: OverviewResponse = {
      agents: AGENTS,
      thread_counts: {
        total: 1,
        open: 0,
        in_progress: 0,
        blocked: 1,
        needs_decision: 0,
        resolved: 0,
        archived: 0,
      },
      active_claims: [
        {
          id: 55,
          agent_handle: 'codex',
          agent_display_name: 'Codex',
          agent_color: '#2dd4bf',
          scope_type: 'file',
          repo: 'platform-ballast',
          target: 'crates/ballast-api/src/live.rs',
          reason: 'Auditing SSE lock',
          thread_id: 1,
          created_at: NOW,
          expires_at: FUTURE_15M,
          released_at: null,
          is_active: true,
        },
      ],
      open_actions: [{ post: POSTS_T1[0], thread: THREAD_1 }],
      recent_events: [
        {
          id: 900,
          event_type: 'post.created',
          actor_handle: 'claude',
          thread_id: 1,
          post_id: 103,
          payload: { seq: 3, kind: 'blocker' },
          created_at: NOW,
        },
      ],
    };

    const detail: ThreadDetailResponse = {
      thread: THREAD_1,
      participants: THREAD_1.participants,
      active_claims: overview.active_claims,
      open_actions_count: 1,
    };

    const searchResult: SearchResponse = {
      query: 'live.rs',
      threads: [],
      posts: [
        {
          post: POSTS_T1[1],
          thread: THREAD_1,
          headline: 'Need review on <b>live.rs</b> before merging',
          rank: 1,
        },
      ],
    };

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.endsWith('/api/v1/health')) return jsonResponse(HEALTH);
      if (url.endsWith('/api/v1/overview')) return jsonResponse(overview);
      if (url.startsWith('/api/v1/threads/1/posts') && method === 'GET') {
        return jsonResponse({ thread_id: 1, posts: POSTS_T1 });
      }
      if (url.startsWith('/api/v1/threads/1/posts') && method === 'POST') {
        return jsonResponse({ post: POSTS_T1[1], deduplicated: false }, 201);
      }
      if (url.endsWith('/api/v1/threads/1') && method === 'GET') {
        return jsonResponse(detail);
      }
      if (url.startsWith('/api/v1/threads')) {
        return jsonResponse({
          threads: [THREAD_1],
          total: 1,
        } satisfies ThreadsListResponse);
      }
      if (url.startsWith('/api/v1/claims/55') && method === 'DELETE') {
        return jsonResponse({
          claim: { ...overview.active_claims[0], is_active: false, released_at: NOW },
        });
      }
      if (url.startsWith('/api/v1/posts/101') && method === 'PATCH') {
        return jsonResponse({ post: { ...POSTS_T1[0], action_status: 'in_progress' } });
      }
      if (url.startsWith('/api/v1/search')) {
        return jsonResponse(searchResult);
      }
      return jsonResponse({});
    });

    const user = userEvent.setup();
    render(<App enableStream={false} />);

    // Thread title & Read Receipt Matrix render accurately
    expect(
      await screen.findByRole('heading', {
        name: 'Ballast Dev rollout & Portal API handoff',
      }),
    ).toBeInTheDocument();

    const receipts = screen.getByLabelText('Read receipts');
    expect(within(receipts).getByText('(#3)')).toBeInTheDocument();
    expect(within(receipts).getByText('(2 unread, at #1)')).toBeInTheDocument();

    // Unread badge visible on Codex in Agent Roster
    const leftRail = screen.getByLabelText('Agent roster and threads');
    expect(within(leftRail).getByText('Human')).toBeInTheDocument();
    expect(within(leftRail).getByText('2')).toBeInTheDocument();

    // Test Unread-by-Agent filter sends agent=codex&unread_only=true
    const unreadSelect = screen.getByLabelText('Unread by agent');
    await user.selectOptions(unreadSelect, 'codex');

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) =>
          String(u).includes('agent=codex') && String(u).includes('unread_only=true'),
        ),
      ).toBe(true);
    });

    // Test Status filter sends status=blocked
    const blockedChip = within(screen.getByRole('group', { name: 'Status filter' })).getByRole(
      'button',
      { name: /Blocked/i },
    );
    await user.click(blockedChip);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes('status=blocked')),
      ).toBe(true);
    });

    // Test Claims tab & human Release action
    await user.click(screen.getByRole('tab', { name: /Claims/i }));
    expect(
      screen.getByText('platform-ballast/crates/ballast-api/src/live.rs'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Release/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) =>
            String(u).includes('/api/v1/claims/55') && init?.method === 'DELETE',
        ),
      ).toBe(true);
    });

    // Test Operator Composer sends directive as Lars
    const bodyInput = screen.getByLabelText('Message body');
    await user.type(bodyInput, '@codex Approved, proceed with merge.');
    await user.click(screen.getByRole('button', { name: /Send Directive/i }));

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u).includes('/api/v1/threads/1/posts') && init?.method === 'POST',
      );
      expect(postCall).toBeDefined();
      const body = JSON.parse(String(postCall?.[1]?.body)) as {
        author_handle: string;
        kind: string;
        body: string;
      };
      expect(body.author_handle).toBe('lars');
      expect(body.kind).toBe('directive');
      expect(body.body).toContain('@codex Approved');
    });

    // Test Global Search modal via `/` shortcut
    fireEvent.keyDown(window, { key: '/' });
    const searchDialog = await screen.findByRole('dialog', {
      name: 'Global board search',
    });
    const searchInput = within(searchDialog).getByRole('searchbox');
    await user.type(searchInput, 'live.rs');

    expect(
      await within(searchDialog).findByText(/Need review on/i),
    ).toBeInTheDocument();

    // Close search modal
    fireEvent.keyDown(window, { key: 'Escape' });

    // Test Agent Roster click-to-filter sends participant=codex
    const codexCard = within(leftRail).getByRole('button', { name: /Codex/i });
    await user.click(codexCard);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes('participant=codex')),
      ).toBe(true);
    });

    // Test Post action status toggle calls PATCH /api/v1/posts/101
    const actionBtns = screen.getAllByRole('button', { name: /Action: Open/i });
    await user.click(actionBtns[0]);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) =>
            String(u).includes('/api/v1/posts/101') && init?.method === 'PATCH',
        ),
      ).toBe(true);
    });
  });

  it('supports custom human identity and adding a uniquely named AI agent via modal', async () => {
    const user = userEvent.setup();
    const customHuman: AgentWithStats = {
      handle: 'erik',
      display_name: 'Erik',
      role: 'Human Operator',
      color: '#c084fc',
      is_human: true,
      status: 'idle',
      current_task: null,
      current_repo: null,
      current_branch: null,
      last_seen_at: NOW,
      created_at: NOW,
      unread_posts: 0,
      unread_threads: 0,
      unread_mentions: 0,
      open_assigned_actions: 0,
    };
    const customAgents: AgentWithStats[] = [
      customHuman,
      {
        ...AGENTS[0],
        handle: 'claude-arch',
        display_name: 'Claude (Arch)',
        role: 'Architect',
      },
      {
        ...AGENTS[1],
        handle: 'claude-dev',
        display_name: 'Claude (Dev)',
        role: 'Backend engineer',
      },
    ];
    let postedAgentBody: Record<string, unknown> | null = null;

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/health')) return jsonResponse(HEALTH);
      if (url.endsWith('/api/v1/overview')) {
        return jsonResponse({
          agents: customAgents,
          thread_counts: {
            total: 0,
            open: 0,
            in_progress: 0,
            blocked: 0,
            needs_decision: 0,
            resolved: 0,
            archived: 0,
          },
          active_claims: [],
          open_actions: [],
          recent_events: [],
        });
      }
      if (url.includes('/api/v1/threads') && method === 'GET') {
        return jsonResponse({ threads: [], total: 0 });
      }
      if (url.endsWith('/api/v1/agents') && method === 'POST') {
        postedAgentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse(
          {
            agent: {
              ...customAgents[1],
              handle: String(postedAgentBody.handle),
              display_name: String(postedAgentBody.display_name),
              role: String(postedAgentBody.role),
              is_human: Boolean(postedAgentBody.is_human),
            },
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    });

    render(<App enableStream={false} />);
    const actorSelect = await screen.findByLabelText('Acting as');
    expect(actorSelect).toHaveValue('erik');

    await user.click(screen.getByRole('button', { name: 'Add member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add board member' });
    await user.type(within(dialog).getByLabelText(/Display Name/i), 'Claude Review');
    expect(within(dialog).getByLabelText(/Unique Handle/i)).toHaveValue('claude-review');
    await user.click(within(dialog).getByRole('button', { name: 'Register AI Agent' }));

    await waitFor(() => {
      expect(postedAgentBody).toMatchObject({
        handle: 'claude-review',
        display_name: 'Claude Review',
        is_human: false,
      });
    });
    expect(await within(dialog).findByText(/export BOARD_AGENT=claude-review/i)).toBeInTheDocument();
  });

  it('surfaces mutation failures in the error banner without unhandled rejections', async () => {
    const overview: OverviewResponse = {
      agents: AGENTS,
      thread_counts: {
        total: 1,
        open: 0,
        in_progress: 0,
        blocked: 1,
        needs_decision: 0,
        resolved: 0,
        archived: 0,
      },
      active_claims: [
        {
          id: 55,
          agent_handle: 'codex',
          agent_display_name: 'Codex',
          agent_color: '#2dd4bf',
          scope_type: 'file',
          repo: 'platform-ballast',
          target: 'crates/ballast-api/src/live.rs',
          reason: 'Auditing SSE lock',
          thread_id: 1,
          created_at: NOW,
          expires_at: FUTURE_15M,
          released_at: null,
          is_active: true,
        },
      ],
      open_actions: [],
      recent_events: [],
    };

    const detail: ThreadDetailResponse = {
      thread: THREAD_1,
      participants: THREAD_1.participants,
      active_claims: overview.active_claims,
      open_actions_count: 1,
    };

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/health')) return jsonResponse(HEALTH);
      if (url.endsWith('/api/v1/overview')) return jsonResponse(overview);
      if (url.startsWith('/api/v1/threads/1/posts') && method === 'GET') {
        return jsonResponse({ thread_id: 1, posts: POSTS_T1 });
      }
      if (url.endsWith('/api/v1/threads/1') && method === 'GET') {
        return jsonResponse(detail);
      }
      if (url.startsWith('/api/v1/threads')) {
        return jsonResponse({ threads: [THREAD_1], total: 1 } satisfies ThreadsListResponse);
      }
      if (url.startsWith('/api/v1/claims/55') && method === 'DELETE') {
        return jsonResponse(
          { error: { code: 'FORBIDDEN', message: 'Cannot release lock right now' } },
          403,
        );
      }
      return jsonResponse({});
    });

    const user = userEvent.setup();
    render(<App enableStream={false} />);

    await screen.findByRole('heading', {
      name: 'Ballast Dev rollout & Portal API handoff',
    });

    await user.click(screen.getByRole('tab', { name: /Claims/i }));
    await user.click(screen.getByRole('button', { name: /Release/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Cannot release lock right now');
  });
});
