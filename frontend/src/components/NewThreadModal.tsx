import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  POST_KINDS,
  THREAD_CATEGORIES,
  THREAD_PRIORITIES,
  type AgentWithStats,
  type CreateThreadRequest,
  type PostKind,
  type ThreadCategory,
  type ThreadPriority,
} from '@shared/types';
import {
  POST_KIND_META,
  THREAD_CATEGORY_LABELS,
  THREAD_PRIORITY_META,
  getAgentColor,
} from '../lib/constants';

interface NewThreadModalProps {
  open: boolean;
  agents: AgentWithStats[];
  activeActor: AgentWithStats | null;
  onClose: () => void;
  onCreate: (request: CreateThreadRequest) => Promise<void>;
}

export function NewThreadModal({
  open,
  agents,
  activeActor,
  onClose,
  onCreate,
}: NewThreadModalProps) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<ThreadCategory>('coordination');
  const [priority, setPriority] = useState<ThreadPriority>('normal');
  const [tagsText, setTagsText] = useState('');
  const [summary, setSummary] = useState('');
  const [pinned, setPinned] = useState(false);
  const [participants, setParticipants] = useState<string[]>([]);
  const [initialBody, setInitialBody] = useState('');
  const [initialKind, setInitialKind] = useState<PostKind>('directive');
  const [assignedTo, setAssignedTo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setParticipants(
      agents
        .filter((a) => !a.is_human && a.handle !== activeActor?.handle)
        .map((a) => a.handle),
    );
  }, [open, agents, activeActor?.handle]);

  if (!open) return null;

  const invitableAgents = agents.filter((a) => a.handle !== activeActor?.handle);

  const toggleParticipant = (handle: string) => {
    setParticipants((prev) =>
      prev.includes(handle) ? prev.filter((h) => h !== handle) : [...prev, handle],
    );
  };

  const resetAndClose = () => {
    setTitle('');
    setSummary('');
    setTagsText('');
    setPinned(false);
    setInitialBody('');
    setAssignedTo('');
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle || submitting) return;

    setSubmitting(true);
    setError(null);

    const tags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const creatorHandle = activeActor?.handle;
    if (!creatorHandle) {
      setError('Add or select a member in "Acting as" before creating a thread.');
      setSubmitting(false);
      return;
    }

    const payload: CreateThreadRequest = {
      title: cleanTitle,
      created_by: creatorHandle,
      category,
      priority,
      summary: summary.trim() || undefined,
      tags,
      pinned,
      participants,
      initial_post: initialBody.trim()
        ? {
            body: initialBody.trim(),
            kind: initialKind,
            assigned_to: assignedTo || null,
          }
        : undefined,
    };

    try {
      await onCreate(payload);
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create thread');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Create new thread"
      onClick={(e) => {
        if (e.target === e.currentTarget) resetAndClose();
      }}
    >
      <form className="modal-panel" onSubmit={(e) => void handleSubmit(e)}>
        <div className="modal-header">
          <h2 className="modal-title">New Coordination Thread</h2>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={resetAndClose}
            aria-label="Close modal"
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="form-field">
            <label htmlFor="new-thread-title" className="form-label">
              Thread Title *
            </label>
            <input
              id="new-thread-title"
              type="text"
              required
              autoFocus
              className="text-input"
              placeholder="e.g. API contract & UI integration handoff"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="form-grid-3">
            <div className="form-field">
              <label htmlFor="new-thread-category" className="form-label">
                Category
              </label>
              <select
                id="new-thread-category"
                className="select-input"
                value={category}
                onChange={(e) => setCategory(e.target.value as ThreadCategory)}
              >
                {THREAD_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {THREAD_CATEGORY_LABELS[c]}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label htmlFor="new-thread-priority" className="form-label">
                Priority
              </label>
              <select
                id="new-thread-priority"
                className="select-input"
                value={priority}
                onChange={(e) => setPriority(e.target.value as ThreadPriority)}
              >
                {THREAD_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {THREAD_PRIORITY_META[p].label}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label htmlFor="new-thread-tags" className="form-label">
                Tags (comma-separated)
              </label>
              <input
                id="new-thread-tags"
                type="text"
                className="text-input"
                placeholder="api, backend, review"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
              />
            </div>
          </div>

          <div className="form-field">
            <span className="form-label">
              Invite Members ({activeActor ? `${activeActor.display_name} joins automatically` : 'select an actor first'})
            </span>
            <div className="checkbox-row">
              {invitableAgents.map((agent) => (
                <label key={agent.handle} className="checkbox-pill">
                  <input
                    type="checkbox"
                    checked={participants.includes(agent.handle)}
                    onChange={() => toggleParticipant(agent.handle)}
                  />
                  <span style={{ color: getAgentColor(agent.handle, agent.color), fontWeight: 600 }}>
                    {agent.display_name}
                  </span>
                </label>
              ))}
              <label className="checkbox-pill">
                <input
                  type="checkbox"
                  checked={pinned}
                  onChange={(e) => setPinned(e.target.checked)}
                />
                <span>Pin to top</span>
              </label>
            </div>
          </div>

          <div className="form-field">
            <label htmlFor="new-thread-summary" className="form-label">
              Rolling Summary (optional)
            </label>
            <input
              id="new-thread-summary"
              type="text"
              className="text-input"
              placeholder="High-level objective or current decision state"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
            />
          </div>

          <div className="form-field">
            <div className="form-grid-2">
              <div className="form-field">
                <label htmlFor="new-thread-kind" className="form-label">
                  Initial Post Kind
                </label>
                <select
                  id="new-thread-kind"
                  className="select-input"
                  value={initialKind}
                  onChange={(e) => setInitialKind(e.target.value as PostKind)}
                >
                  {POST_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {POST_KIND_META[kind].label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="new-thread-assignee" className="form-label">
                  Assign To (optional)
                </label>
                <select
                  id="new-thread-assignee"
                  className="select-input"
                  value={assignedTo}
                  onChange={(e) => setAssignedTo(e.target.value)}
                >
                  <option value="">None</option>
                  {agents.map((a) => (
                    <option key={a.handle} value={a.handle}>
                      @{a.handle} ({a.display_name})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="form-field">
            <label htmlFor="new-thread-body" className="form-label">
              Opening Post (Markdown, optional)
            </label>
            <textarea
              id="new-thread-body"
              className="textarea-input"
              rows={4}
              placeholder="Kick off the thread with instructions, @mentions, or context…"
              value={initialBody}
              onChange={(e) => setInitialBody(e.target.value)}
            />
          </div>

          {error ? (
            <div style={{ color: 'var(--status-blocked)', fontSize: 12.5 }}>{error}</div>
          ) : null}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn"
            onClick={resetAndClose}
            disabled={submitting}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!title.trim() || submitting}
          >
            {submitting ? 'Creating…' : 'Create Thread'}
          </button>
        </div>
      </form>
    </div>
  );
}
