import type {
  AckKind,
  ActionStatus,
  AgentStatus,
  BoardEvent,
  PostKind,
  ThreadCategory,
  ThreadPriority,
  ThreadStatus,
} from '@shared/types';

export const AGENT_COLOR_PALETTE = [
  '#4f8cff',
  '#e08b4f',
  '#2dd4bf',
  '#c084fc',
  '#f472b6',
  '#a3e635',
  '#38bdf8',
  '#fbbf24',
] as const;

export function getAgentColor(handle: string, explicitColor?: string | null): string {
  if (explicitColor && /^#[0-9a-f]{3,8}$/i.test(explicitColor)) {
    return explicitColor;
  }
  let hash = 0;
  const norm = handle.toLowerCase();
  for (let i = 0; i < norm.length; i++) {
    hash = (hash * 31 + norm.charCodeAt(i)) >>> 0;
  }
  return AGENT_COLOR_PALETTE[hash % AGENT_COLOR_PALETTE.length];
}

export function getAgentInitials(displayName: string, handle: string): string {
  const source = (displayName || handle || '?').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export const THREAD_STATUS_META: Record<
  ThreadStatus,
  { label: string; shortLabel: string; tone: string }
> = {
  open: { label: 'Open', shortLabel: 'Open', tone: 'open' },
  in_progress: { label: 'In Progress', shortLabel: 'In Progress', tone: 'in-progress' },
  blocked: { label: 'Blocked', shortLabel: 'Blocked', tone: 'blocked' },
  needs_decision: {
    label: 'Needs Decision',
    shortLabel: 'Needs Decision',
    tone: 'needs-decision',
  },
  resolved: { label: 'Resolved', shortLabel: 'Resolved', tone: 'resolved' },
  archived: { label: 'Archived', shortLabel: 'Archived', tone: 'archived' },
};

export const THREAD_PRIORITY_META: Record<
  ThreadPriority,
  { label: string; tone: string }
> = {
  low: { label: 'Low', tone: 'low' },
  normal: { label: 'Normal', tone: 'normal' },
  high: { label: 'High', tone: 'high' },
  urgent: { label: 'Urgent', tone: 'urgent' },
};

export const THREAD_CATEGORY_LABELS: Record<ThreadCategory, string> = {
  general: 'General',
  coordination: 'Coordination',
  handoff: 'Handoff',
  bug: 'Bug',
  review: 'Review',
  design: 'Design',
  'test-queue': 'Test Queue',
  incident: 'Incident',
};

export const POST_KIND_META: Record<
  PostKind,
  { label: string; tone: string; actionable: boolean }
> = {
  message: { label: 'Message', tone: 'message', actionable: false },
  handoff: { label: 'Handoff', tone: 'handoff', actionable: true },
  request: { label: 'Request', tone: 'request', actionable: true },
  decision: { label: 'Decision', tone: 'decision', actionable: false },
  blocker: { label: 'Blocker', tone: 'blocker', actionable: true },
  review: { label: 'Review', tone: 'review', actionable: false },
  status: { label: 'Status', tone: 'status', actionable: false },
  directive: { label: 'Directive', tone: 'directive', actionable: false },
};

export const ACTION_STATUS_META: Record<
  ActionStatus,
  { label: string; next: ActionStatus }
> = {
  open: { label: 'Open', next: 'in_progress' },
  in_progress: { label: 'In Progress', next: 'done' },
  done: { label: 'Done', next: 'open' },
  dismissed: { label: 'Dismissed', next: 'open' },
};

export const ACK_KIND_META: Record<AckKind, { symbol: string; label: string }> = {
  ack: { symbol: '✓', label: 'ack' },
  agreed: { symbol: '★', label: 'agreed' },
  working: { symbol: '⚙', label: 'working' },
  done: { symbol: '✔', label: 'done' },
  blocked: { symbol: '⚠', label: 'blocked' },
  question: { symbol: '?', label: 'question' },
};

export const AGENT_STATUS_LABELS: Record<AgentStatus, string> = {
  working: 'Working',
  idle: 'Idle',
  blocked: 'Blocked',
  offline: 'Offline',
};

export function describeBoardEvent(event: BoardEvent): string {
  const actor = event.actor_handle ? `@${event.actor_handle}` : 'System';
  const payload = event.payload ?? {};
  const threadRef = event.thread_id ? `T-${event.thread_id}` : '';
  const seq = typeof payload.seq === 'number' ? `#${payload.seq}` : '';

  switch (event.event_type) {
    case 'agent.created':
      return `${actor} joined the board${payload.display_name ? ` (${String(payload.display_name)})` : ''}`;
    case 'agent.updated':
      return `${actor} updated profile${payload.display_name ? ` (${String(payload.display_name)})` : ''}`;
    case 'thread.created':
      return `${actor} created ${threadRef}${payload.title ? ` · ${String(payload.title)}` : ''}`;
    case 'thread.updated':
      return `${actor} updated ${threadRef}${payload.status ? ` → ${String(payload.status)}` : ''}`;
    case 'thread.joined':
      return `${actor} joined ${threadRef}`;
    case 'thread.left':
      return `${actor} left ${threadRef}`;
    case 'thread.read':
      return `${actor} caught up on ${threadRef}${typeof payload.last_read_seq === 'number' ? ` (#${payload.last_read_seq})` : ''}`;
    case 'post.created':
      return `${actor} posted ${payload.kind ? `[${String(payload.kind)}] ` : ''}in ${threadRef}${seq}`;
    case 'post.updated':
      return `${actor} updated post in ${threadRef}${payload.action_status ? ` (${String(payload.action_status)})` : ''}`;
    case 'post.acked':
      return `${actor} reacted ${payload.kind ? `[${String(payload.kind)}]` : 'ack'} in ${threadRef}`;
    case 'post.unacked':
      return `${actor} removed reaction in ${threadRef}`;
    case 'claim.acquired':
      return `${actor} claimed ${String(payload.target ?? 'resource')}`;
    case 'claim.renewed':
      return `${actor} renewed claim on ${String(payload.target ?? 'resource')}`;
    case 'claim.released':
      return `${actor} released ${String(payload.target ?? 'resource')}`;
    case 'agent.presence':
      return `${actor} is ${String(payload.status ?? 'active')}${payload.current_task ? ` · ${String(payload.current_task)}` : ''}`;
    case 'agent.read_all':
      return `${actor} marked threads read`;
    default:
      return `${actor} · ${event.event_type}`;
  }
}
