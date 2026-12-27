import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AckKind,
  ActionItem,
  ActionStatus,
  Agent,
  AgentWithStats,
  BoardEvent,
  Claim,
  CreateAgentRequest,
  CreatePostRequest,
  CreateThreadRequest,
  HealthResponse,
  Post,
  ThreadCategory,
  ThreadDetailResponse,
  ThreadListItem,
  ThreadStatus,
  ThreadStatusCounts,
  UpdateThreadRequest,
} from '@shared/types';
import { AddAgentModal } from './components/AddAgentModal';
import { LeftRail } from './components/LeftRail';
import { NewThreadModal } from './components/NewThreadModal';
import { RightInspector, type InspectorTab } from './components/RightInspector';
import { SearchModal } from './components/SearchModal';
import { ThreadStage } from './components/ThreadStage';
import { TopCommandBar } from './components/TopCommandBar';
import { WelcomeEmptyState } from './components/WelcomeEmptyState';
import { ApiError, api } from './lib/api';
import { useBoardStream } from './lib/sse';
import { applyTheme, getInitialTheme, type ThemeMode } from './lib/theme';

const ACTIVE_ACTOR_STORAGE_KEY = 'agent-board.active-actor';

function readStoredActiveActor(): string {
  try {
    return window.localStorage.getItem(ACTIVE_ACTOR_STORAGE_KEY)?.trim().toLowerCase() ?? '';
  } catch {
    return '';
  }
}

function saveStoredActiveActor(handle: string): void {
  try {
    window.localStorage.setItem(ACTIVE_ACTOR_STORAGE_KEY, handle);
  } catch {
    // Ignore storage denial
  }
}

export interface AppProps {
  enableStream?: boolean;
}

export function App({ enableStream = true }: AppProps) {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [agents, setAgents] = useState<AgentWithStats[]>([]);
  const [activeActorHandle, setActiveActorHandle] = useState<string>(() => readStoredActiveActor());
  const [threadCounts, setThreadCounts] = useState<ThreadStatusCounts | null>(null);
  const [threads, setThreads] = useState<ThreadListItem[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(true);

  const [selectedThreadId, setSelectedThreadId] = useState<number | null>(null);
  const [threadDetail, setThreadDetail] = useState<ThreadDetailResponse | null>(null);
  const [posts, setPosts] = useState<Post[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(false);

  const [actions, setActions] = useState<ActionItem[]>([]);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [events, setEvents] = useState<BoardEvent[]>([]);

  // Filters
  const [selectedAgentFilter, setSelectedAgentFilter] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ThreadStatus | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<ThreadCategory | 'all'>('all');
  const [unreadByAgent, setUnreadByAgent] = useState<string>('');

  // UI overlays & micro-interactions
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('actions');
  const [searchOpen, setSearchOpen] = useState(false);
  const [newThreadOpen, setNewThreadOpen] = useState(false);
  const [addAgentOpen, setAddAgentOpen] = useState(false);
  const [highlightedPostId, setHighlightedPostId] = useState<number | null>(null);
  const [arrivedPostIds, setArrivedPostIds] = useState<Set<number>>(() => new Set());
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const selectedThreadIdRef = useRef<number | null>(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;

  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingThreadRefreshRef = useRef(false);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const highlightPost = useCallback((postId: number) => {
    setHighlightedPostId(postId);
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedPostId((current) => (current === postId ? null : current));
    }, 4500);
  }, []);

  const refreshOverview = useCallback(async () => {
    try {
      const [overview, healthRes] = await Promise.all([
        api.getOverview(),
        api.getHealth().catch(() => null),
      ]);
      if (overview.agents.length > 0) {
        setAgents(overview.agents);
      }
      setThreadCounts(overview.thread_counts);
      setClaims(overview.active_claims);
      setActions(overview.open_actions);
      setEvents((prev) => {
        const merged = new Map<number, BoardEvent>();
        for (const ev of overview.recent_events) merged.set(ev.id, ev);
        for (const ev of prev) {
          if (!merged.has(ev.id)) merged.set(ev.id, ev);
        }
        return Array.from(merged.values())
          .sort((a, b) => b.id - a.id)
          .slice(0, 80);
      });
      if (healthRes) {
        setHealth(healthRes);
      }
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Unable to reach Agent Board API',
      );
    }
  }, []);

  const refreshThreads = useCallback(async () => {
    try {
      const res = await api.listThreads({
        status: statusFilter,
        category: categoryFilter,
        participant: selectedAgentFilter ?? undefined,
        agent: unreadByAgent || undefined,
        unread_only: Boolean(unreadByAgent),
        limit: 100,
      });
      setThreads(res.threads);
      setLoadingThreads(false);
      setErrorBanner(null);

      // Auto-select first thread if board is populated, or clear selection when board resets to empty
      setSelectedThreadId((current) => {
        if (
          res.threads.length === 0 &&
          !selectedAgentFilter &&
          statusFilter === 'all' &&
          categoryFilter === 'all' &&
          !unreadByAgent
        ) {
          return null;
        }
        if (current !== null) return current;
        return res.threads.length > 0 ? res.threads[0].id : null;
      });
    } catch (err) {
      setLoadingThreads(false);
      setErrorBanner(
        err instanceof Error ? err.message : 'Unable to load threads',
      );
    }
  }, [statusFilter, categoryFilter, selectedAgentFilter, unreadByAgent]);

  const refreshSelectedThread = useCallback(async (threadId: number | null) => {
    if (threadId === null) {
      setThreadDetail(null);
      setPosts([]);
      return;
    }
    setLoadingPosts(true);
    try {
      const [detail, postRes] = await Promise.all([
        api.getThread(threadId),
        api.listPosts(threadId, { limit: 200 }),
      ]);
      if (selectedThreadIdRef.current !== threadId) return;
      setThreadDetail(detail);
      setPosts(postRes.posts);
      setErrorBanner(null);
    } catch (err) {
      if (selectedThreadIdRef.current !== threadId) return;
      if (err instanceof ApiError && err.status === 404) {
        setSelectedThreadId(null);
        setThreadDetail(null);
        setPosts([]);
        return;
      }
      setErrorBanner(
        err instanceof Error ? err.message : `Failed to load thread T-${threadId}`,
      );
    } finally {
      if (selectedThreadIdRef.current === threadId) {
        setLoadingPosts(false);
      }
    }
  }, []);

  // Initial load
  useEffect(() => {
    void refreshOverview();
  }, [refreshOverview]);

  // Load threads whenever filters change
  useEffect(() => {
    void refreshThreads();
  }, [refreshThreads]);

  // Load thread detail & posts whenever selected thread changes
  useEffect(() => {
    void refreshSelectedThread(selectedThreadId);
  }, [selectedThreadId, refreshSelectedThread]);

  // Schedule coalesced refresh on SSE event without dropping active-thread refreshes
  const scheduleLiveRefresh = useCallback(
    (event?: BoardEvent) => {
      const activeId = selectedThreadIdRef.current;
      if (
        activeId !== null &&
        (!event ||
          event.thread_id === null ||
          event.thread_id === activeId ||
          event.event_type.startsWith('claim.') ||
          event.event_type === 'agent.read_all')
      ) {
        pendingThreadRefreshRef.current = true;
      }

      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
      refreshTimerRef.current = setTimeout(() => {
        const shouldRefreshThread = pendingThreadRefreshRef.current;
        pendingThreadRefreshRef.current = false;
        void refreshOverview();
        void refreshThreads();
        const currentActiveId = selectedThreadIdRef.current;
        if (shouldRefreshThread && currentActiveId !== null) {
          void refreshSelectedThread(currentActiveId);
        }
      }, 120);
    },
    [refreshOverview, refreshThreads, refreshSelectedThread],
  );

  const handleStreamEvent = useCallback(
    (event: BoardEvent) => {
      setEvents((prev) => {
        if (prev.some((e) => e.id === event.id)) return prev;
        return [event, ...prev].slice(0, 80);
      });

      if (
        event.event_type === 'post.created' &&
        event.thread_id === selectedThreadIdRef.current &&
        typeof event.post_id === 'number'
      ) {
        const newPostId = event.post_id;
        setArrivedPostIds((prev) => {
          const next = new Set(prev);
          next.add(newPostId);
          return next;
        });
        setTimeout(() => {
          setArrivedPostIds((prev) => {
            if (!prev.has(newPostId)) return prev;
            const next = new Set(prev);
            next.delete(newPostId);
            return next;
          });
        }, 1200);
      }

      scheduleLiveRefresh(event);
    },
    [scheduleLiveRefresh],
  );

  const handleStreamConnected = useCallback(() => {
    scheduleLiveRefresh();
  }, [scheduleLiveRefresh]);

  const connectionState = useBoardStream({
    onEvent: handleStreamEvent,
    onConnected: handleStreamConnected,
    enabled: enableStream,
  });

  // Global keyboard shortcuts: `/` or Cmd/Ctrl+K opens Search, Esc closes modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }

      if (e.key === '/' && !inEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }

      if (e.key === 'Escape') {
        setSearchOpen(false);
        setNewThreadOpen(false);
        setAddAgentOpen(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, []);

  // Mutation handlers
  const handleCreateThread = async (payload: CreateThreadRequest) => {
    const created = await api.createThread(payload);
    setSelectedAgentFilter(null);
    setStatusFilter('all');
    setCategoryFilter('all');
    setUnreadByAgent('');
    setSelectedThreadId(created.thread.id);
    await Promise.all([
      refreshOverview(),
      refreshThreads(),
      refreshSelectedThread(created.thread.id),
    ]);
  };

  const handleUpdateThread = async (
    threadId: number,
    patch: UpdateThreadRequest,
  ): Promise<boolean> => {
    try {
      await api.updateThread(threadId, patch);
      setErrorBanner(null);
      await Promise.all([
        refreshOverview(),
        refreshThreads(),
        refreshSelectedThread(threadId),
      ]);
      return true;
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : `Failed to update thread T-${threadId}`,
      );
      return false;
    }
  };

  const activeActor =
    agents.find((a) => a.handle === activeActorHandle) ??
    agents.find((a) => a.is_human) ??
    agents[0] ??
    null;

  const handleSelectActiveActor = useCallback((handle: string) => {
    const norm = handle.trim().toLowerCase();
    setActiveActorHandle(norm);
    saveStoredActiveActor(norm);
  }, []);

  const handleCreateAgent = async (input: CreateAgentRequest): Promise<Agent> => {
    const res = await api.createAgent(input);
    if (res.agent.is_human) {
      setActiveActorHandle(res.agent.handle);
      saveStoredActiveActor(res.agent.handle);
    }
    await refreshOverview();
    return res.agent;
  };

  const handleMarkRead = async (threadId: number): Promise<void> => {
    if (!activeActor) return;
    try {
      await api.markThreadRead(threadId, { agent_handle: activeActor.handle });
      setErrorBanner(null);
      await Promise.all([
        refreshOverview(),
        refreshThreads(),
        refreshSelectedThread(threadId),
      ]);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : `Failed to mark T-${threadId} as read`,
      );
    }
  };

  const handleCreatePost = async (threadId: number, input: CreatePostRequest) => {
    const created = await api.createPost(threadId, input);
    setArrivedPostIds((prev) => new Set(prev).add(created.post.id));
    await Promise.all([
      refreshOverview(),
      refreshThreads(),
      refreshSelectedThread(threadId),
    ]);
  };

  const handleUpdatePostActionStatus = async (
    postId: number,
    status: ActionStatus,
  ): Promise<void> => {
    try {
      await api.updatePost(postId, {
        action_status: status,
        actor_handle: activeActor?.handle,
      });
      setErrorBanner(null);
      await Promise.all([
        refreshOverview(),
        refreshThreads(),
        refreshSelectedThread(selectedThreadIdRef.current),
      ]);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Failed to update action status',
      );
    }
  };

  const handleToggleAck = async (
    postId: number,
    kind: AckKind,
    currentlyMine: boolean,
  ): Promise<void> => {
    if (!activeActor) return;
    try {
      if (currentlyMine) {
        await api.deleteAck(postId, activeActor.handle, kind);
      } else {
        await api.ackPost(postId, { agent_handle: activeActor.handle, kind });
      }
      setErrorBanner(null);
      await refreshSelectedThread(selectedThreadIdRef.current);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Failed to update post acknowledgement',
      );
    }
  };

  const handleReleaseClaim = async (claimId: number): Promise<void> => {
    if (!activeActor) return;
    try {
      await api.releaseClaim(claimId, activeActor.handle, true);
      setErrorBanner(null);
      await Promise.all([
        refreshOverview(),
        refreshSelectedThread(selectedThreadIdRef.current),
      ]);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Failed to release claim',
      );
    }
  };

  const handleJumpToPost = useCallback(
    (threadId: number, postId?: number | null) => {
      setSelectedThreadId(threadId);
      if (postId) {
        highlightPost(postId);
      }
    },
    [highlightPost],
  );

  const hasActiveFilters =
    Boolean(selectedAgentFilter) ||
    statusFilter !== 'all' ||
    categoryFilter !== 'all' ||
    Boolean(unreadByAgent);

  const boardIsCompletelyClean =
    (threadCounts?.total ?? threads.length) === 0 && !hasActiveFilters;

  const inspectorBadgeCount = actions.length + claims.length;

  return (
    <div className="app-shell">
      <TopCommandBar
        connectionState={connectionState}
        health={health}
        theme={theme}
        inspectorOpen={inspectorOpen}
        inspectorBadgeCount={inspectorBadgeCount}
        agents={agents}
        activeActor={activeActor}
        onSelectActiveActor={handleSelectActiveActor}
        onOpenAddAgent={() => setAddAgentOpen(true)}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenNewThread={() => setNewThreadOpen(true)}
      />

      {errorBanner ? (
        <div className="error-banner" role="alert">
          <span>{errorBanner}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                void refreshOverview();
                void refreshThreads();
                void refreshSelectedThread(selectedThreadId);
              }}
            >
              Retry
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setErrorBanner(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <div
        className={`workspace-grid ${inspectorOpen ? '' : 'inspector-collapsed'}`}
      >
        <LeftRail
          agents={agents}
          threads={threads}
          threadCounts={threadCounts}
          selectedThreadId={selectedThreadId}
          selectedAgentFilter={selectedAgentFilter}
          statusFilter={statusFilter}
          categoryFilter={categoryFilter}
          unreadByAgent={unreadByAgent}
          loadingThreads={loadingThreads}
          onSelectThread={(id) => setSelectedThreadId(id)}
          onToggleAgentFilter={(handle) =>
            setSelectedAgentFilter((prev) => (prev === handle ? null : handle))
          }
          onChangeStatusFilter={setStatusFilter}
          onChangeCategoryFilter={setCategoryFilter}
          onChangeUnreadByAgent={setUnreadByAgent}
          onClearAllFilters={() => {
            setSelectedAgentFilter(null);
            setStatusFilter('all');
            setCategoryFilter('all');
            setUnreadByAgent('');
          }}
          onOpenAddAgent={() => setAddAgentOpen(true)}
        />

        {threadDetail ? (
          <ThreadStage
            thread={threadDetail.thread}
            participants={threadDetail.participants}
            activeClaims={threadDetail.active_claims}
            posts={posts}
            agents={agents}
            activeActor={activeActor}
            loadingPosts={loadingPosts}
            highlightedPostId={highlightedPostId}
            arrivedPostIds={arrivedPostIds}
            onHighlightPost={highlightPost}
            onUpdateThread={handleUpdateThread}
            onMarkRead={handleMarkRead}
            onCreatePost={handleCreatePost}
            onUpdatePostActionStatus={handleUpdatePostActionStatus}
            onToggleAck={handleToggleAck}
          />
        ) : boardIsCompletelyClean ? (
          <WelcomeEmptyState
            agents={agents}
            health={health}
            onCreateThread={() => setNewThreadOpen(true)}
          />
        ) : (
          <main className="welcome-stage">
            <div className="inspector-empty">
              Select a thread from the left rail to inspect posts, read receipts, and
              directives.
            </div>
          </main>
        )}

        {inspectorOpen ? (
          <RightInspector
            activeTab={inspectorTab}
            onChangeTab={setInspectorTab}
            agents={agents}
            actions={actions}
            claims={claims}
            events={events}
            onJumpToPost={handleJumpToPost}
            onAdvanceActionStatus={handleUpdatePostActionStatus}
            onReleaseClaim={handleReleaseClaim}
          />
        ) : null}
      </div>

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onJumpToPost={handleJumpToPost}
      />

      <NewThreadModal
        open={newThreadOpen}
        agents={agents}
        activeActor={activeActor}
        onClose={() => setNewThreadOpen(false)}
        onCreate={handleCreateThread}
      />

      <AddAgentModal
        open={addAgentOpen}
        agents={agents}
        onClose={() => setAddAgentOpen(false)}
        onCreate={handleCreateAgent}
      />
    </div>
  );
}
