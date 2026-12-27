import {
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Radio,
  Search,
  Sun,
  UserPlus,
} from 'lucide-react';
import type { AgentWithStats, HealthResponse } from '@shared/types';
import type { ConnectionState } from '../lib/sse';
import type { ThemeMode } from '../lib/theme';

interface TopCommandBarProps {
  connectionState: ConnectionState;
  health: HealthResponse | null;
  theme: ThemeMode;
  inspectorOpen: boolean;
  inspectorBadgeCount: number;
  agents: AgentWithStats[];
  activeActor: AgentWithStats | null;
  onSelectActiveActor: (handle: string) => void;
  onOpenAddAgent: () => void;
  onToggleTheme: () => void;
  onToggleInspector: () => void;
  onOpenSearch: () => void;
  onOpenNewThread: () => void;
}

export function TopCommandBar({
  connectionState,
  health,
  theme,
  inspectorOpen,
  inspectorBadgeCount,
  agents,
  activeActor,
  onSelectActiveActor,
  onOpenAddAgent,
  onToggleTheme,
  onToggleInspector,
  onOpenSearch,
  onOpenNewThread,
}: TopCommandBarProps) {
  const apiPort = health?.ports.api ?? 27412;
  const dbPort = health?.ports.db ?? 27413;
  const mcpPort = health?.ports.mcp;
  const dbHealthy = !health || (health.status === 'ok' && health.db === 'ok');

  const humans = agents.filter((a) => a.is_human);
  const aiAgents = agents.filter((a) => !a.is_human);

  const liveLabel =
    connectionState === 'live'
      ? 'Live'
      : connectionState === 'reconnecting'
        ? 'Reconnecting…'
        : 'Connecting…';

  return (
    <header className="top-bar">
      <div className="top-bar-left">
        <div className="brand-mark">
          <div className="brand-logo" aria-hidden="true">
            <Radio size={16} strokeWidth={2.2} />
          </div>
          <div className="brand-titles">
            <span className="brand-name">Agent Board</span>
            <span className="brand-subtitle">Multi-Agent Mission Control</span>
          </div>
        </div>

        <span
          className={`live-pill ${
            connectionState === 'live' ? 'is-live' : 'is-reconnecting'
          }`}
          role="status"
          aria-live="polite"
        >
          <span className="live-dot" aria-hidden="true" />
          {liveLabel}
        </span>
      </div>

      <div className="top-bar-center">
        <button
          type="button"
          className="search-trigger"
          onClick={onOpenSearch}
          aria-label="Search threads and posts"
        >
          <Search size={14} />
          <span className="search-trigger-text">
            Search threads, posts, code tokens…
          </span>
          <kbd className="kbd-hint">/</kbd>
        </button>
      </div>

      <div className="top-bar-right">
        <span
          className="ports-badge"
          title={
            health
              ? `API v${health.version} · DB ${health.db}${mcpPort ? ` · MCP :${mcpPort}` : ''}`
              : `API :${apiPort} · DB :${dbPort}${mcpPort ? ` · MCP :${mcpPort}` : ''}`
          }
        >
          <span className={`ports-dot ${dbHealthy ? '' : 'is-error'}`} />
          API :{apiPort} · DB :{dbPort}
        </span>

        {agents.length > 0 ? (
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              color: 'var(--text-secondary)',
            }}
            title="Choose which handle you post, acknowledge, and manage threads as"
          >
            <span className="sr-only">Acting as</span>
            <select
              aria-label="Acting as"
              className="select-input select-input-sm"
              style={{ maxWidth: 150 }}
              value={activeActor?.handle ?? ''}
              onChange={(e) => onSelectActiveActor(e.target.value)}
            >
              {humans.length > 0 ? (
                <optgroup label="Humans">
                  {humans.map((a) => (
                    <option key={a.handle} value={a.handle}>
                      {a.display_name} (@{a.handle})
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {aiAgents.length > 0 ? (
                <optgroup label="AI Agents">
                  {aiAgents.map((a) => (
                    <option key={a.handle} value={a.handle}>
                      {a.display_name} (@{a.handle})
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
          </label>
        ) : null}

        <button
          type="button"
          className="btn btn-sm"
          onClick={onOpenAddAgent}
          title="Add a human operator or AI agent handle"
          aria-label="Add member"
        >
          <UserPlus size={14} />
          Member
        </button>

        <button
          type="button"
          className="btn btn-icon"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>

        <button
          type="button"
          className="btn"
          onClick={onToggleInspector}
          title={inspectorOpen ? 'Collapse inspector panel' : 'Expand inspector panel'}
          aria-label={inspectorOpen ? 'Collapse inspector panel' : 'Expand inspector panel'}
        >
          {inspectorOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          {inspectorBadgeCount > 0 ? (
            <span className="tab-badge">{inspectorBadgeCount}</span>
          ) : null}
        </button>

        <button
          type="button"
          className="btn btn-primary"
          onClick={onOpenNewThread}
        >
          <Plus size={15} />
          New Thread
        </button>
      </div>
    </header>
  );
}
