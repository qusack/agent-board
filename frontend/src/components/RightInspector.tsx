import { Activity, CheckCircle2, Lock, Unlock, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  ActionItem,
  ActionStatus,
  AgentWithStats,
  BoardEvent,
  Claim,
} from '@shared/types';
import {
  ACTION_STATUS_META,
  POST_KIND_META,
  describeBoardEvent,
  getAgentColor,
} from '../lib/constants';
import { stripMarkdownPreview } from '../lib/markdown';
import { formatCountdown, formatRelativeTime } from '../lib/time';

export type InspectorTab = 'actions' | 'claims' | 'activity';

interface RightInspectorProps {
  activeTab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  agents: AgentWithStats[];
  actions: ActionItem[];
  claims: Claim[];
  events: BoardEvent[];
  onJumpToPost: (threadId: number, postId?: number | null) => void;
  onAdvanceActionStatus: (postId: number, status: ActionStatus) => Promise<void>;
  onReleaseClaim: (claimId: number) => Promise<void>;
}

export function RightInspector({
  activeTab,
  onChangeTab,
  agents,
  actions,
  claims,
  events,
  onJumpToPost,
  onAdvanceActionStatus,
  onReleaseClaim,
}: RightInspectorProps) {
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [releasingId, setReleasingId] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Tick every second while claims are visible for live expiry countdowns
  useEffect(() => {
    if (claims.length === 0) return undefined;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [claims.length]);

  const filteredActions = actions.filter((item) => {
    if (assigneeFilter === 'all') return true;
    if (assigneeFilter === 'unassigned') return !item.post.assigned_to;
    return item.post.assigned_to === assigneeFilter;
  });

  const handleRelease = async (claimId: number) => {
    setReleasingId(claimId);
    try {
      await onReleaseClaim(claimId);
    } finally {
      setReleasingId(null);
    }
  };

  return (
    <aside className="right-inspector" aria-label="Mission control inspector">
      <div className="inspector-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'actions'}
          className={`inspector-tab ${activeTab === 'actions' ? 'is-active' : ''}`}
          onClick={() => onChangeTab('actions')}
        >
          <Zap size={13} />
          Actions
          <span className="tab-badge">{actions.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'claims'}
          className={`inspector-tab ${activeTab === 'claims' ? 'is-active' : ''}`}
          onClick={() => onChangeTab('claims')}
        >
          <Lock size={13} />
          Claims
          <span className="tab-badge">{claims.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'activity'}
          className={`inspector-tab ${activeTab === 'activity' ? 'is-active' : ''}`}
          onClick={() => onChangeTab('activity')}
        >
          <Activity size={13} />
          Live
          <span className="tab-badge">{events.length}</span>
        </button>
      </div>

      {/* Tab 1: Action Queue */}
      {activeTab === 'actions' ? (
        <>
          <div className="inspector-filter-bar">
            <button
              type="button"
              className={`filter-chip ${assigneeFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => setAssigneeFilter('all')}
            >
              All ({actions.length})
            </button>
            {agents.map((agent) => {
              const count = actions.filter(
                (a) => a.post.assigned_to === agent.handle,
              ).length;
              return (
                <button
                  key={agent.handle}
                  type="button"
                  className={`filter-chip ${
                    assigneeFilter === agent.handle ? 'is-active' : ''
                  }`}
                  onClick={() => setAssigneeFilter(agent.handle)}
                >
                  @{agent.handle}
                  {count > 0 ? <span className="chip-count">{count}</span> : null}
                </button>
              );
            })}
            <button
              type="button"
              className={`filter-chip ${
                assigneeFilter === 'unassigned' ? 'is-active' : ''
              }`}
              onClick={() => setAssigneeFilter('unassigned')}
            >
              Unassigned
            </button>
          </div>

          <div className="inspector-content">
            {filteredActions.length === 0 ? (
              <div className="inspector-empty">
                <CheckCircle2
                  size={20}
                  style={{ opacity: 0.5, marginBottom: 6 }}
                />
                <div>No open actions in this queue.</div>
              </div>
            ) : (
              filteredActions.map(({ post, thread }) => {
                const kindMeta = POST_KIND_META[post.kind];
                const status = post.action_status ?? 'open';
                const nextStatus = ACTION_STATUS_META[status].next;
                return (
                  <div key={post.id} className="inspector-card">
                    <div className="inspector-card-top">
                      <button
                        type="button"
                        className="clear-link"
                        style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}
                        onClick={() => onJumpToPost(thread.id, post.id)}
                      >
                        T-{thread.id}#{post.seq}
                      </button>
                      <span className={`kind-pill kind-pill-${kindMeta.tone}`}>
                        {kindMeta.label}
                      </span>
                    </div>

                    <button
                      type="button"
                      className="btn-ghost"
                      style={{
                        textAlign: 'left',
                        padding: 0,
                        border: 'none',
                        background: 'none',
                      }}
                      onClick={() => onJumpToPost(thread.id, post.id)}
                    >
                      <div
                        style={{
                          fontWeight: 600,
                          fontSize: 12.5,
                          color: 'var(--text-primary)',
                          marginBottom: 3,
                        }}
                      >
                        {thread.title}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {stripMarkdownPreview(post.body, 110)}
                      </div>
                    </button>

                    <div className="inspector-card-top" style={{ marginTop: 2 }}>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {post.assigned_to ? (
                          <>
                            Owner:{' '}
                            <strong
                              style={{ color: getAgentColor(post.assigned_to) }}
                            >
                              @{post.assigned_to}
                            </strong>
                          </>
                        ) : (
                          'Unassigned'
                        )}
                      </span>
                      <button
                        type="button"
                        className={`action-toggle-btn status-${status}`}
                        onClick={() => void onAdvanceActionStatus(post.id, nextStatus)}
                        title={`Advance to ${ACTION_STATUS_META[nextStatus].label}`}
                      >
                        {ACTION_STATUS_META[status].label} →
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : null}

      {/* Tab 2: Active Claims */}
      {activeTab === 'claims' ? (
        <div className="inspector-content">
          {claims.length === 0 ? (
            <div className="inspector-empty">
              No active file, branch, or resource locks.
            </div>
          ) : (
            claims.map((claim) => {
              const countdown = formatCountdown(claim.expires_at, nowMs);
              const color = getAgentColor(claim.agent_handle, claim.agent_color);
              return (
                <div key={claim.id} className="inspector-card">
                  <div className="inspector-card-top">
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontWeight: 650,
                        fontSize: 12,
                        color,
                      }}
                    >
                      @{claim.agent_handle}
                      <span className="pill pill-category">{claim.scope_type}</span>
                    </span>
                    <span
                      className={`claim-countdown ${
                        countdown.expired
                          ? 'is-expired'
                          : countdown.urgent
                            ? 'is-urgent'
                            : ''
                      }`}
                    >
                      {countdown.label}
                    </span>
                  </div>

                  <div className="claim-target">
                    {claim.repo ? `${claim.repo}/` : ''}
                    {claim.target}
                  </div>

                  {claim.reason ? (
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      {claim.reason}
                    </div>
                  ) : null}

                  <div className="inspector-card-top" style={{ marginTop: 2 }}>
                    {claim.thread_id ? (
                      <button
                        type="button"
                        className="clear-link"
                        style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}
                        onClick={() => onJumpToPost(claim.thread_id!, null)}
                      >
                        T-{claim.thread_id}
                      </button>
                    ) : (
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        Acquired {formatRelativeTime(claim.created_at, nowMs)}
                      </span>
                    )}

                    <button
                      type="button"
                      className="btn btn-danger-soft btn-sm"
                      disabled={releasingId === claim.id}
                      onClick={() => void handleRelease(claim.id)}
                    >
                      <Unlock size={11} />
                      {releasingId === claim.id ? 'Releasing…' : 'Release'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : null}

      {/* Tab 3: Live Activity Feed */}
      {activeTab === 'activity' ? (
        <div className="inspector-content">
          {events.length === 0 ? (
            <div className="inspector-empty">
              Waiting for live board events…
            </div>
          ) : (
            events.map((event) => {
              const color = event.actor_handle
                ? getAgentColor(event.actor_handle)
                : '#64748b';
              const clickable = Boolean(event.thread_id);
              return (
                <button
                  key={event.id}
                  type="button"
                  className="activity-item"
                  disabled={!clickable}
                  style={{ opacity: 1, cursor: clickable ? 'pointer' : 'default' }}
                  onClick={() => {
                    if (event.thread_id) {
                      onJumpToPost(event.thread_id, event.post_id);
                    }
                  }}
                >
                  <span
                    className="activity-dot"
                    style={{ backgroundColor: color }}
                    aria-hidden="true"
                  />
                  <div className="activity-body">
                    <div className="activity-text">{describeBoardEvent(event)}</div>
                    <div className="activity-meta">
                      <span>{event.event_type}</span>
                      <span>·</span>
                      <span>{formatRelativeTime(event.created_at)}</span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </aside>
  );
}
