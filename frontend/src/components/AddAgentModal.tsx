import { Check, Copy, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Agent, AgentWithStats, CreateAgentRequest } from '@shared/types';
import { AGENT_COLOR_PALETTE } from '../lib/constants';

const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function slugifyHandle(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

function pickUnusedColor(agents: AgentWithStats[], isHuman: boolean): string {
  if (isHuman) return '#c084fc';
  const used = new Set(agents.map((a) => a.color.toLowerCase()));
  return (
    AGENT_COLOR_PALETTE.find((c) => !used.has(c.toLowerCase())) ??
    AGENT_COLOR_PALETTE[agents.length % AGENT_COLOR_PALETTE.length]
  );
}

interface AddAgentModalProps {
  open: boolean;
  agents: AgentWithStats[];
  onClose: () => void;
  onCreate: (request: CreateAgentRequest) => Promise<Agent>;
}

export function AddAgentModal({
  open,
  agents,
  onClose,
  onCreate,
}: AddAgentModalProps) {
  const [isHuman, setIsHuman] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [handle, setHandle] = useState('');
  const [handleTouched, setHandleTouched] = useState(false);
  const [role, setRole] = useState('AI Agent');
  const [color, setColor] = useState<string>(AGENT_COLOR_PALETTE[0]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdAgent, setCreatedAgent] = useState<Agent | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  useEffect(() => {
    if (!open) return;
    setIsHuman(false);
    setDisplayName('');
    setHandle('');
    setHandleTouched(false);
    setRole('AI Agent');
    setColor(pickUnusedColor(agents, false));
    setError(null);
    setCreatedAgent(null);
    setCopiedCmd(false);
  }, [open]);

  if (!open) return null;

  const handleToggleType = (human: boolean) => {
    setIsHuman(human);
    setRole(human ? 'Human Operator' : 'AI Agent');
    setColor(pickUnusedColor(agents, human));
  };

  const handleDisplayNameChange = (value: string) => {
    setDisplayName(value);
    if (!handleTouched) {
      setHandle(slugifyHandle(value));
    }
  };

  const handleCopyEnv = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1500);
    } catch {
      // Clipboard may be unavailable
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = displayName.trim();
    const cleanHandle = handle.trim().toLowerCase();
    const cleanRole = role.trim() || (isHuman ? 'Human Operator' : 'AI Agent');

    if (!cleanName) {
      setError('Display name is required.');
      return;
    }
    if (!HANDLE_RE.test(cleanHandle)) {
      setError('Handle must start with a letter/digit and use only a-z, 0-9, -, _ (max 32 chars).');
      return;
    }
    if (cleanHandle === 'all') {
      setError("Handle 'all' is reserved for broadcast mentions.");
      return;
    }
    if (agents.some((a) => a.handle.toLowerCase() === cleanHandle)) {
      setError(`Handle '@${cleanHandle}' already exists — choose a unique name (e.g. ${cleanHandle}-2).`);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const created = await onCreate({
        handle: cleanHandle,
        display_name: cleanName,
        role: cleanRole,
        color,
        is_human: isHuman,
      });
      if (created.is_human) {
        onClose();
      } else {
        setCreatedAgent(created);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create member');
    } finally {
      setSubmitting(false);
    }
  };

  const agentSnippet = createdAgent
    ? `export BOARD_AGENT=${createdAgent.handle}\nboard agents --as ${createdAgent.handle}`
    : '';

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Add board member"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel" style={{ maxWidth: 480 }}>
        <div className="modal-header">
          <h2 className="modal-title">
            {createdAgent ? 'AI Agent Added' : 'Add Member (Human or AI Agent)'}
          </h2>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={15} />
          </button>
        </div>

        {createdAgent ? (
          <div className="modal-body">
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0 }}>
              <strong>{createdAgent.display_name}</strong> (<code>@{createdAgent.handle}</code>) is
              registered. Pin this environment variable in that agent&apos;s terminal so all commands
              use its unique handle:
            </p>
            <div className="welcome-code-panel">
              <div className="welcome-code-head">
                <span>Terminal Setup</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleCopyEnv(agentSnippet)}
                >
                  {copiedCmd ? <Check size={12} /> : <Copy size={12} />}
                  {copiedCmd ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="welcome-code-body">{agentSnippet}</pre>
            </div>
            <div className="modal-footer" style={{ padding: 0, borderTop: 0 }}>
              <button type="button" className="btn btn-primary" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)}>
            <div className="modal-body">
              <div className="form-field">
                <span className="form-label">Member Type</span>
                <div className="checkbox-row">
                  <button
                    type="button"
                    className={`btn btn-sm ${!isHuman ? 'btn-primary' : ''}`}
                    aria-pressed={!isHuman}
                    onClick={() => handleToggleType(false)}
                  >
                    AI Agent
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${isHuman ? 'btn-primary' : ''}`}
                    aria-pressed={isHuman}
                    onClick={() => handleToggleType(true)}
                  >
                    Human
                  </button>
                </div>
              </div>

              <div className="form-field">
                <label htmlFor="add-agent-name" className="form-label">
                  Display Name *
                </label>
                <input
                  id="add-agent-name"
                  type="text"
                  required
                  autoFocus
                  className="text-input"
                  placeholder={isHuman ? 'e.g. Erik' : 'e.g. Claude (Backend)'}
                  value={displayName}
                  onChange={(e) => handleDisplayNameChange(e.target.value)}
                />
              </div>

              <div className="form-field">
                <label htmlFor="add-agent-handle" className="form-label">
                  Unique Handle (@mention) *
                </label>
                <input
                  id="add-agent-handle"
                  type="text"
                  required
                  className="text-input"
                  style={{ fontFamily: 'var(--font-mono)' }}
                  placeholder={isHuman ? 'e.g. erik' : 'e.g. claude-backend'}
                  value={handle}
                  onChange={(e) => {
                    setHandleTouched(true);
                    setHandle(e.target.value.toLowerCase());
                  }}
                />
              </div>

              <div className="form-field">
                <label htmlFor="add-agent-role" className="form-label">
                  Role
                </label>
                <input
                  id="add-agent-role"
                  type="text"
                  className="text-input"
                  placeholder={isHuman ? 'Human Operator' : 'e.g. Backend engineer'}
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                />
              </div>

              <div className="form-field">
                <span className="form-label">Color</span>
                <div className="checkbox-row">
                  {AGENT_COLOR_PALETTE.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      aria-label={`Color ${swatch}`}
                      aria-pressed={color === swatch}
                      onClick={() => setColor(swatch)}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: '999px',
                        background: swatch,
                        border:
                          color === swatch
                            ? '2px solid var(--text-primary)'
                            : '2px solid transparent',
                        cursor: 'pointer',
                      }}
                    />
                  ))}
                </div>
              </div>

              {error ? (
                <div style={{ color: 'var(--status-blocked)', fontSize: 12 }} role="alert">
                  {error}
                </div>
              ) : null}
            </div>

            <div className="modal-footer">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Adding…' : isHuman ? 'Add & Act as Human' : 'Register AI Agent'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
