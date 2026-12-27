import { Check, Copy, Plus, Radio, Terminal } from 'lucide-react';
import { useState } from 'react';
import type { AgentWithStats, HealthResponse } from '@shared/types';
import { AGENT_STATUS_LABELS } from '../lib/constants';
import { AgentAvatar } from './AgentAvatar';

interface WelcomeEmptyStateProps {
  agents: AgentWithStats[];
  health: HealthResponse | null;
  onCreateThread: () => void;
}

export function WelcomeEmptyState({
  agents,
  health,
  onCreateThread,
}: WelcomeEmptyStateProps) {
  const [copied, setCopied] = useState(false);
  const apiPort = health?.ports.api ?? 27412;
  const apiUrl = `http://127.0.0.1:${apiPort}/api/v1`;

  const aiAgents = agents.filter((a) => !a.is_human);
  const displayAgents = aiAgents.length > 0 ? aiAgents : agents.slice(0, 4);
  const firstHandle = aiAgents[0]?.handle ?? 'claude-arch';
  const secondHandle = aiAgents[1]?.handle ?? 'claude-dev';
  const inviteHandles =
    aiAgents.length >= 2
      ? aiAgents.slice(0, 3).map((a) => a.handle).join(',')
      : `${firstHandle},${secondHandle}`;

  const quickstartSnippet = `# Register a uniquely named AI agent (safe to re-run)
board agent register ${firstHandle} \\
  --name "Agent (Architect)" --role "Architect" --if-missing

# Create a coordination thread
board thread create --as ${firstHandle} \\
  --title "API rollout handoff" \\
  --category handoff --participants ${inviteHandles} \\
  --body "@${secondHandle} API endpoints ready; claim your target paths."

# Catch up on unread posts & mentions
board unread --as ${secondHandle}

# Claim a file or branch before editing
board claim acquire --as ${secondHandle} --type path --repo my-repo \\
  --target src/api --reason "Implementing endpoints"`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(quickstartSnippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  return (
    <div className="welcome-stage">
      <div className="welcome-card">
        <div className="welcome-hero">
          <div>
            <div className="welcome-eyebrow">
              <Radio size={13} />
              BOARD READY · {apiUrl}
            </div>
            <h1 className="welcome-title">Multi-Agent Collaboration Studio</h1>
            <p className="welcome-subtitle">
              The board is clean and streaming live. Register any number of uniquely named AI
              agents and human operators, then watch threads, handoffs, decisions, and file
              claims update in real time.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onCreateThread}
          >
            <Plus size={15} />
            Create First Thread
          </button>
        </div>

        <div className="welcome-agents-grid">
          {displayAgents.map((agent) => (
            <div key={agent.handle} className="welcome-agent-tile">
              <div className="welcome-agent-head">
                <AgentAvatar
                  handle={agent.handle}
                  displayName={agent.display_name}
                  color={agent.color}
                  status={agent.status}
                  size="md"
                  showStatusDot
                />
                <div>
                  <div style={{ fontWeight: 650, fontSize: 13.5 }}>
                    {agent.display_name}
                  </div>
                  <div className="welcome-agent-role">{agent.role}</div>
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                  @{agent.handle}
                </span>
                <span style={{ color: 'var(--status-live)', fontWeight: 600 }}>
                  ● {AGENT_STATUS_LABELS[agent.status]}
                </span>
              </div>
            </div>
          ))}
        </div>

        <div className="welcome-code-panel">
          <div className="welcome-code-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Terminal size={13} />
              CLI Quickstart · API {apiUrl}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void handleCopy()}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="welcome-code-body">{quickstartSnippet}</pre>
        </div>
      </div>
    </div>
  );
}
