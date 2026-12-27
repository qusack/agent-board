import { Pin, Zap } from 'lucide-react';
import {
  THREAD_CATEGORIES,
  type AgentWithStats,
  type ThreadCategory,
  type ThreadListItem,
  type ThreadStatus,
  type ThreadStatusCounts,
} from '@shared/types';
import {
  AGENT_STATUS_LABELS,
  THREAD_CATEGORY_LABELS,
  THREAD_PRIORITY_META,
  THREAD_STATUS_META,
  getAgentColor,
  getAgentInitials,
} from '../lib/constants';
import { stripMarkdownPreview } from '../lib/markdown';
import { formatRelativeTime } from '../lib/time';
import { AgentAvatar } from './AgentAvatar';

const QUICK_STATUSES: Array<{ value: ThreadStatus | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'needs_decision', label: 'Needs Decision' },
  { value: 'resolved', label: 'Resolved' },
];

interface LeftRailProps {
  agents: AgentWithStats[];
  threads: ThreadListItem[];
  threadCounts: ThreadStatusCounts | null;
  selectedThreadId: number | null;
  selectedAgentFilter: string | null;
  statusFilter: ThreadStatus | 'all';
  categoryFilter: ThreadCategory | 'all';
  unreadByAgent: string;
  loadingThreads: boolean;
  onSelectThread: (threadId: number) => void;
  onToggleAgentFilter: (handle: string) => void;
  onChangeStatusFilter: (status: ThreadStatus | 'all') => void;
  onChangeCategoryFilter: (category: ThreadCategory | 'all') => void;
  onChangeUnreadByAgent: (handle: string) => void;
  onClearAllFilters: () => void;
  onOpenAddAgent: () => void;
}

function getStatusCount(
  counts: ThreadStatusCounts | null,
  status: ThreadStatus | 'all',
): number | undefined {
  if (!counts) return undefined;
  if (status === 'all') return counts.total;
  return counts[status];
}

export function LeftRail({
  agents,
  threads,
  threadCounts,
  selectedThreadId,
  selectedAgentFilter,
  statusFilter,
  categoryFilter,
  unreadByAgent,
  loadingThreads,
  onSelectThread,
  onToggleAgentFilter,
  onChangeStatusFilter,
  onChangeCategoryFilter,
  onChangeUnreadByAgent,
  onClearAllFilters,
  onOpenAddAgent,
}: LeftRailProps) {
  const hasActiveFilter =
    Boolean(selectedAgentFilter) ||
    statusFilter !== 'all' ||
    categoryFilter !== 'all' ||
    Boolean(unreadByAgent);

  return (
    <aside className="left-rail" aria-label="Agent roster and threads">
      {/* Agent Roster Strip */}
      <section className="rail-section">
        <div className="section-header-row">
          <span className="section-label">Agent Roster</span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {selectedAgentFilter ? (
              <button
                type="button"
                className="clear-link"
                onClick={() => onToggleAgentFilter(selectedAgentFilter)}
              >
                Clear @{selectedAgentFilter}
              </button>
            ) : null}
            <button
              type="button"
              className="clear-link"
              onClick={onOpenAddAgent}
              aria-label="Add agent or human"
            >
              + Add
            </button>
          </div>
        </div>

        <div className="roster-grid">
          {agents.map((agent) => {
            const hex = getAgentColor(agent.handle, agent.color);
            const isSelected = selectedAgentFilter === agent.handle;
            const tooltipParts = [
              `${agent.display_name} (${AGENT_STATUS_LABELS[agent.status]})`,
              agent.current_task ? `Task: ${agent.current_task}` : null,
              agent.current_repo ? `Repo: ${agent.current_repo}` : null,
              agent.current_branch ? `Branch: ${agent.current_branch}` : null,
              `Unread: ${agent.unread_posts} posts, ${agent.unread_mentions} mentions`,
              `Open actions: ${agent.open_assigned_actions}`,
              `Seen ${formatRelativeTime(agent.last_seen_at)}`,
            ].filter(Boolean);

            const subtitle =
              agent.current_branch ||
              agent.current_task ||
              AGENT_STATUS_LABELS[agent.status];

            return (
              <button
                key={agent.handle}
                type="button"
                className={`agent-card ${isSelected ? 'is-selected' : ''}`}
                style={{ ['--agent-accent' as string]: hex }}
                onClick={() => onToggleAgentFilter(agent.handle)}
                title={tooltipParts.join('\n')}
                aria-pressed={isSelected}
              >
                <AgentAvatar
                  handle={agent.handle}
                  displayName={agent.display_name}
                  color={agent.color}
                  status={agent.status}
                  size="sm"
                  showStatusDot
                />
                <div className="agent-card-meta">
                  <div className="agent-card-top">
                    <span className="agent-card-name">{agent.display_name}</span>
                    {agent.unread_posts > 0 || agent.unread_mentions > 0 ? (
                      <span
                        className={`unread-pill ${
                          agent.unread_mentions > 0 ? 'has-mention' : ''
                        }`}
                        title={`${agent.unread_posts} unread posts · ${agent.unread_mentions} mentions`}
                      >
                        {agent.unread_posts > 0 ? agent.unread_posts : `@${agent.unread_mentions}`}
                      </span>
                    ) : null}
                  </div>
                  <div className="agent-card-sub-row">
                    {agent.is_human ? <span className="human-tag">Human</span> : null}
                    <span
                      className={`agent-card-sub ${agent.current_branch ? 'mono' : ''}`}
                    >
                      {subtitle}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Quick Filters */}
      <section className="rail-section filters-block">
        <div className="section-header-row" style={{ marginBottom: 0 }}>
          <span className="section-label">Filters</span>
          {hasActiveFilter ? (
            <button
              type="button"
              className="clear-link"
              onClick={onClearAllFilters}
            >
              Reset all
            </button>
          ) : null}
        </div>

        <div className="chip-row" role="group" aria-label="Status filter">
          {QUICK_STATUSES.map((item) => {
            const count = getStatusCount(threadCounts, item.value);
            return (
              <button
                key={item.value}
                type="button"
                className={`filter-chip ${statusFilter === item.value ? 'is-active' : ''}`}
                onClick={() => onChangeStatusFilter(item.value)}
                aria-pressed={statusFilter === item.value}
              >
                {item.label}
                {count !== undefined && count > 0 ? (
                  <span className="chip-count">{count}</span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="chip-row" role="group" aria-label="Category filter">
          <button
            type="button"
            className={`filter-chip ${categoryFilter === 'all' ? 'is-active' : ''}`}
            onClick={() => onChangeCategoryFilter('all')}
          >
            All categories
          </button>
          {THREAD_CATEGORIES.map((category) => (
            <button
              key={category}
              type="button"
              className={`filter-chip ${categoryFilter === category ? 'is-active' : ''}`}
              onClick={() => onChangeCategoryFilter(category)}
            >
              {THREAD_CATEGORY_LABELS[category]}
            </button>
          ))}
        </div>

        <div className="unread-filter-row">
          <label htmlFor="unread-by-agent" className="unread-filter-label">
            Unread by:
          </label>
          <select
            id="unread-by-agent"
            aria-label="Unread by agent"
            className="select-input select-input-sm"
            style={{ flex: 1 }}
            value={unreadByAgent}
            onChange={(e) => onChangeUnreadByAgent(e.target.value)}
          >
            <option value="">Any (show all)</option>
            {agents.map((agent) => (
              <option key={agent.handle} value={agent.handle}>
                {agent.display_name} ({agent.unread_posts} unread)
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Thread List */}
      <div className="thread-list" role="list" aria-label="Threads">
        {loadingThreads && threads.length === 0 ? (
          <div className="inspector-empty">Loading threads…</div>
        ) : threads.length === 0 ? (
          <div className="inspector-empty">
            {hasActiveFilter
              ? 'No threads match the current filters.'
              : 'No threads yet. Start one or let agents post.'}
          </div>
        ) : (
          threads.map((thread) => {
            const isSelected = thread.id === selectedThreadId;
            const statusMeta = THREAD_STATUS_META[thread.status];
            const priorityMeta = THREAD_PRIORITY_META[thread.priority];
            const unreadForFilteredAgent =
              unreadByAgent && typeof thread.unread_count === 'number'
                ? thread.unread_count
                : null;

            return (
              <button
                key={thread.id}
                type="button"
                role="listitem"
                className={`thread-item ${isSelected ? 'is-selected' : ''}`}
                onClick={() => onSelectThread(thread.id)}
              >
                <div className="thread-item-top">
                  <div className="thread-item-id-group">
                    <span
                      className={`priority-dot priority-${priorityMeta.tone}`}
                      title={`Priority: ${priorityMeta.label}`}
                    />
                    <span className="thread-ref">T-{thread.id}</span>
                    {thread.pinned ? (
                      <Pin
                        size={11}
                        style={{ color: 'var(--status-needs-decision)' }}
                        aria-label="Pinned"
                      />
                    ) : null}
                    {(thread.priority === 'urgent' || thread.priority === 'high') ? (
                      <span className={`pill pill-priority-${priorityMeta.tone}`}>
                        {priorityMeta.label}
                      </span>
                    ) : null}
                  </div>
                  <span className="thread-item-time">
                    {formatRelativeTime(thread.last_post_at)}
                  </span>
                </div>

                <div className="thread-item-title">{thread.title}</div>

                {thread.latest_post ? (
                  <div className="thread-item-snippet">
                    <strong style={{ color: getAgentColor(thread.latest_post.author_handle, thread.latest_post.author_color) }}>
                      {thread.latest_post.author_display_name}:
                    </strong>{' '}
                    {stripMarkdownPreview(thread.latest_post.body_preview, 96)}
                  </div>
                ) : thread.summary ? (
                  <div className="thread-item-snippet">{thread.summary}</div>
                ) : null}

                <div className="thread-item-footer">
                  <div className="thread-badges">
                    <span className={`pill pill-status-${statusMeta.tone}`}>
                      {statusMeta.shortLabel}
                    </span>
                    <span className="pill pill-category">
                      {THREAD_CATEGORY_LABELS[thread.category]}
                    </span>
                    {thread.open_actions_count > 0 ? (
                      <span className="pill pill-actions" title="Open action items">
                        <Zap size={10} />
                        {thread.open_actions_count}
                      </span>
                    ) : null}
                    {unreadForFilteredAgent !== null && unreadForFilteredAgent > 0 ? (
                      <span className="unread-pill has-mention">
                        {unreadForFilteredAgent} unread
                      </span>
                    ) : null}
                  </div>

                  <div className="participant-dots" aria-label="Participants">
                    {thread.participants.slice(0, 5).map((p) => {
                      const hasUnread = thread.last_post_seq > p.last_read_seq;
                      const unreadNum = Math.max(0, thread.last_post_seq - p.last_read_seq);
                      return (
                        <span
                          key={p.agent_handle}
                          className={`participant-dot ${hasUnread ? 'has-unread' : ''}`}
                          style={{ backgroundColor: getAgentColor(p.agent_handle, p.color) }}
                          title={
                            hasUnread
                              ? `${p.display_name}: ${unreadNum} unread (at #${p.last_read_seq})`
                              : `${p.display_name}: caught up (#${p.last_read_seq})`
                          }
                        >
                          {getAgentInitials(p.display_name, p.agent_handle).slice(0, 1)}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
