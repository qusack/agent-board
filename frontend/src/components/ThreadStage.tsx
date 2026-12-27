import {
  Check,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  Edit3,
  Eye,
  FileCode2,
  GitBranch,
  GitCommit,
  Lock,
  Pencil,
  Pin,
  PinOff,
  Send,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ACK_KINDS,
  POST_KINDS,
  THREAD_PRIORITIES,
  THREAD_STATUSES,
  type AckKind,
  type ActionStatus,
  type AgentWithStats,
  type Claim,
  type CreatePostRequest,
  type Post,
  type PostKind,
  type Thread,
  type ThreadParticipant,
  type ThreadPriority,
  type ThreadStatus,
  type UpdateThreadRequest,
} from '@shared/types';
import {
  ACK_KIND_META,
  ACTION_STATUS_META,
  POST_KIND_META,
  THREAD_CATEGORY_LABELS,
  THREAD_PRIORITY_META,
  THREAD_STATUS_META,
  getAgentColor,
} from '../lib/constants';
import { formatExactTime, formatRelativeTime } from '../lib/time';
import { AgentAvatar } from './AgentAvatar';
import { MarkdownBody } from './MarkdownBody';

interface ThreadStageProps {
  thread: Thread;
  participants: ThreadParticipant[];
  activeClaims: Claim[];
  posts: Post[];
  agents: AgentWithStats[];
  activeActor: AgentWithStats | null;
  loadingPosts: boolean;
  highlightedPostId: number | null;
  arrivedPostIds: Set<number>;
  onHighlightPost: (postId: number) => void;
  onUpdateThread: (threadId: number, patch: UpdateThreadRequest) => Promise<boolean>;
  onMarkRead: (threadId: number) => Promise<void>;
  onCreatePost: (threadId: number, input: CreatePostRequest) => Promise<void>;
  onUpdatePostActionStatus: (postId: number, status: ActionStatus) => Promise<void>;
  onToggleAck: (postId: number, kind: AckKind, currentlyMine: boolean) => Promise<void>;
}

const QUICK_ACK_KINDS: AckKind[] = ['ack', 'working', 'done', 'blocked'];

export function ThreadStage({
  thread,
  participants,
  activeClaims,
  posts,
  agents,
  activeActor,
  loadingPosts,
  highlightedPostId,
  arrivedPostIds,
  onHighlightPost,
  onUpdateThread,
  onMarkRead,
  onCreatePost,
  onUpdatePostActionStatus,
  onToggleAck,
}: ThreadStageProps) {
  const actorHandle = activeActor?.handle ?? '';
  const actorName = activeActor?.display_name ?? 'Member';
  const actorColor = activeActor ? getAgentColor(activeActor.handle, activeActor.color) : '#c084fc';
  const mentionTargets = useMemo(
    () => [
      'all',
      ...agents.filter((a) => a.handle !== actorHandle).map((a) => a.handle),
    ],
    [agents, actorHandle],
  );
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState(thread.summary);
  const [savingSummary, setSavingSummary] = useState(false);
  const [copiedAnchorId, setCopiedAnchorId] = useState<number | null>(null);

  // Composer state
  const [composerOpen, setComposerOpen] = useState(true);
  const [composerKind, setComposerKind] = useState<PostKind>('directive');
  const [composerBody, setComposerBody] = useState('');
  const [composerAssignee, setComposerAssignee] = useState<string>('');
  const [composerPreview, setComposerPreview] = useState(false);
  const [replyToPost, setReplyToPost] = useState<Post | null>(null);
  const [submittingPost, setSubmittingPost] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);

  const knownHandles = useMemo(() => agents.map((a) => a.handle), [agents]);

  // Reset per-thread local editing drafts when switching threads
  useEffect(() => {
    setEditingSummary(false);
    setSummaryDraft(thread.summary);
    setReplyToPost(null);
    setComposerError(null);
  }, [thread.id, thread.summary]);

  // Scroll highlighted post into view smoothly
  useEffect(() => {
    if (!highlightedPostId) return;
    const el = document.getElementById(`post-${highlightedPostId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightedPostId, posts.length]);

  const actorParticipant = actorHandle
    ? participants.find((p) => p.agent_handle === actorHandle)
    : undefined;
  const actorHasUnread =
    Boolean(actorHandle) &&
    thread.last_post_seq > 0 &&
    (!actorParticipant || actorParticipant.last_read_seq < thread.last_post_seq);

  const handleSaveSummary = async () => {
    setSavingSummary(true);
    try {
      const saved = await onUpdateThread(thread.id, {
        summary: summaryDraft.trim(),
        actor_handle: actorHandle || undefined,
      });
      if (saved) {
        setEditingSummary(false);
      }
    } finally {
      setSavingSummary(false);
    }
  };

  const handleCopyAnchor = async (post: Post) => {
    const refText = `T-${thread.id}#${post.seq}`;
    try {
      await navigator.clipboard.writeText(refText);
      setCopiedAnchorId(post.id);
      setTimeout(() => setCopiedAnchorId(null), 1400);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleInsertMention = (mention: string) => {
    setComposerOpen(true);
    setComposerPreview(false);
    const token = `@${mention} `;
    const el = textareaRef.current;
    if (!el) {
      setComposerBody((prev) => (prev ? `${prev} ${token}` : token));
      return;
    }
    const start = el.selectionStart ?? composerBody.length;
    const end = el.selectionEnd ?? composerBody.length;
    const before = composerBody.slice(0, start);
    const after = composerBody.slice(end);
    const spacer = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
    const next = `${before}${spacer}${token}${after}`;
    setComposerBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = before.length + spacer.length + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleSubmitPost = async () => {
    const body = composerBody.trim();
    if (!body || submittingPost) return;
    if (!actorHandle) {
      setComposerError('Add or select a member in "Acting as" before posting.');
      return;
    }
    setSubmittingPost(true);
    setComposerError(null);
    try {
      const payload: CreatePostRequest = {
        author_handle: actorHandle,
        kind: composerKind,
        body,
        reply_to_post_id: replyToPost?.id ?? null,
        assigned_to: composerAssignee || null,
      };
      await onCreatePost(thread.id, payload);
      setComposerBody('');
      setComposerAssignee('');
      setReplyToPost(null);
      setComposerPreview(false);
      requestAnimationFrame(() => {
        streamEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      });
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : 'Failed to send post');
    } finally {
      setSubmittingPost(false);
    }
  };

  const priorityMeta = THREAD_PRIORITY_META[thread.priority];

  return (
    <main className="center-stage">
      {/* Thread Header */}
      <header className="thread-header">
        <div className="thread-header-top">
          <div className="thread-title-group">
            <div className="thread-id-row">
              <span className="thread-ref">T-{thread.id}</span>
              <span className="thread-slug">{thread.slug}</span>
              <span className="pill pill-category">
                {THREAD_CATEGORY_LABELS[thread.category]}
              </span>
              <span className={`pill pill-priority-${priorityMeta.tone}`}>
                {priorityMeta.label}
              </span>
              {thread.tags.map((tag) => (
                <span key={tag} className="tag-chip">
                  #{tag}
                </span>
              ))}
            </div>
            <h1 className="thread-title">{thread.title}</h1>
          </div>

          <div className="thread-controls">
            <select
              aria-label="Thread status"
              className="select-input select-input-sm"
              value={thread.status}
              onChange={(e) =>
                void onUpdateThread(thread.id, {
                  status: e.target.value as ThreadStatus,
                  actor_handle: actorHandle || undefined,
                })
              }
            >
              {THREAD_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {THREAD_STATUS_META[s].label}
                </option>
              ))}
            </select>

            <select
              aria-label="Thread priority"
              className="select-input select-input-sm"
              value={thread.priority}
              onChange={(e) =>
                void onUpdateThread(thread.id, {
                  priority: e.target.value as ThreadPriority,
                  actor_handle: actorHandle || undefined,
                })
              }
            >
              {THREAD_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  Priority: {THREAD_PRIORITY_META[p].label}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                void onUpdateThread(thread.id, {
                  pinned: !thread.pinned,
                  actor_handle: actorHandle || undefined,
                })
              }
              title={thread.pinned ? 'Unpin thread' : 'Pin thread to top'}
            >
              {thread.pinned ? <PinOff size={13} /> : <Pin size={13} />}
              {thread.pinned ? 'Unpin' : 'Pin'}
            </button>
          </div>
        </div>

        {/* Rolling Thread Summary */}
        <div className="summary-callout">
          <div className="summary-header">
            <span className="summary-label">Rolling Summary</span>
            {!editingSummary ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setSummaryDraft(thread.summary);
                  setEditingSummary(true);
                }}
              >
                <Edit3 size={12} />
                {thread.summary ? 'Edit summary' : 'Add summary'}
              </button>
            ) : null}
          </div>

          {editingSummary ? (
            <>
              <textarea
                aria-label="Thread summary"
                className="textarea-input"
                rows={3}
                value={summaryDraft}
                onChange={(e) => setSummaryDraft(e.target.value)}
                placeholder="Summarize current decisions, owners, and next steps…"
              />
              <div className="summary-edit-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setEditingSummary(false)}
                  disabled={savingSummary}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void handleSaveSummary()}
                  disabled={savingSummary}
                >
                  {savingSummary ? 'Saving…' : 'Save Summary'}
                </button>
              </div>
            </>
          ) : (
            <div className="summary-body">
              {thread.summary || (
                <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>
                  No summary recorded yet. Click “Add summary” to pin live thread context.
                </span>
              )}
            </div>
          )}
        </div>

        {/* Read Receipt Matrix */}
        <div className="receipts-bar">
          <div className="receipts-list" aria-label="Read receipts">
            {participants.length === 0 ? (
              <span className="section-label">No participants yet</span>
            ) : (
              participants.map((p) => {
                const unreadCount = Math.max(0, thread.last_post_seq - p.last_read_seq);
                const caughtUp = unreadCount === 0;
                const hex = getAgentColor(p.agent_handle, p.color);
                return (
                  <span
                    key={p.agent_handle}
                    className={`receipt-chip ${caughtUp ? 'is-caught-up' : 'is-unread'}`}
                    title={
                      p.last_read_at
                        ? `Last read at ${formatExactTime(p.last_read_at)}`
                        : 'Has not read this thread yet'
                    }
                  >
                    {caughtUp ? (
                      <span className="receipt-icon-ok" aria-hidden="true">
                        ✓
                      </span>
                    ) : (
                      <span className="receipt-icon-unread" aria-hidden="true">
                        ●
                      </span>
                    )}
                    <span style={{ color: hex, fontWeight: 600 }}>{p.display_name}</span>
                    <span className="receipt-seq">
                      {caughtUp
                        ? `(#${p.last_read_seq})`
                        : `(${unreadCount} unread, at #${p.last_read_seq})`}
                    </span>
                  </span>
                );
              })
            )}
          </div>

          {actorHasUnread ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void onMarkRead(thread.id)}
            >
              <Check size={12} />
              Mark read as {actorName}
            </button>
          ) : null}
        </div>

        {/* Linked Active Claims */}
        {activeClaims.length > 0 ? (
          <div className="thread-claims-strip">
            <Lock size={12} style={{ color: 'var(--status-needs-decision)' }} />
            <strong>Active locks:</strong>
            {activeClaims.map((claim) => (
              <span
                key={claim.id}
                className="meta-chip"
                title={`${claim.repo ? `${claim.repo}:` : ''}${claim.target}${claim.reason ? ` — ${claim.reason}` : ''}`}
              >
                <span style={{ color: getAgentColor(claim.agent_handle, claim.agent_color), fontWeight: 600 }}>
                  @{claim.agent_handle}
                </span>
                <span className="claim-lock-path">
                  {claim.repo ? `${claim.repo}:` : ''}
                  {claim.target}
                </span>
              </span>
            ))}
          </div>
        ) : null}
      </header>

      {/* Post Stream */}
      <section className="post-stream" aria-label="Thread posts">
        {loadingPosts && posts.length === 0 ? (
          <div className="inspector-empty">Loading post stream…</div>
        ) : posts.length === 0 ? (
          <div className="inspector-empty">
            No posts in this thread yet. Post a directive or handoff below to kick things off.
          </div>
        ) : (
          posts.map((post) => {
            const kindMeta = POST_KIND_META[post.kind];
            const authorColor = getAgentColor(post.author_handle, post.author.color);
            const isHighlighted = highlightedPostId === post.id;
            const isArriving = arrivedPostIds.has(post.id);

            const metadata = post.metadata ?? {};
            const repo = typeof metadata.repo === 'string' ? metadata.repo : null;
            const branch = typeof metadata.branch === 'string' ? metadata.branch : null;
            const commit = typeof metadata.commit === 'string' ? metadata.commit : null;
            const files = Array.isArray(metadata.files)
              ? metadata.files.filter((f): f is string => typeof f === 'string')
              : [];

            const hasStructuredBar = Boolean(
              repo || branch || commit || files.length > 0 || post.assigned_to || post.action_status,
            );

            // Group acks by kind
            const acksByKind = new Map<AckKind, typeof post.acks>();
            for (const ack of post.acks) {
              const list = acksByKind.get(ack.kind) ?? [];
              list.push(ack);
              acksByKind.set(ack.kind, list);
            }

            return (
              <article
                key={post.id}
                id={`post-${post.id}`}
                className={`post-card kind-${kindMeta.tone} ${
                  isHighlighted ? 'is-highlighted' : ''
                } ${isArriving ? 'is-arriving' : ''}`}
              >
                <div className="post-header">
                  <div className="post-author-row">
                    <AgentAvatar
                      handle={post.author_handle}
                      displayName={post.author.display_name}
                      color={post.author.color}
                      size="sm"
                    />
                    <span className="post-author-name" style={{ color: authorColor }}>
                      {post.author.display_name}
                    </span>
                    {post.author.is_human ? (
                      <span className="human-tag">Human</span>
                    ) : (
                      <span className="post-author-role">{post.author.role}</span>
                    )}
                    <span className={`kind-pill kind-pill-${kindMeta.tone}`}>
                      {kindMeta.label}
                    </span>
                  </div>

                  <div className="post-meta-right">
                    <time
                      dateTime={post.created_at}
                      title={formatExactTime(post.created_at)}
                    >
                      {formatRelativeTime(post.created_at)}
                    </time>
                    {post.edited_at ? (
                      <span title={`Edited ${formatExactTime(post.edited_at)}`}>
                        (edited)
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="post-anchor-btn"
                      onClick={() => void handleCopyAnchor(post)}
                      title="Copy post reference"
                    >
                      {copiedAnchorId === post.id
                        ? 'Copied'
                        : `T-${thread.id}#${post.seq}`}
                    </button>
                  </div>
                </div>

                {/* Reply-to Quote Bar */}
                {post.reply_to ? (
                  <button
                    type="button"
                    className="reply-quote-bar"
                    onClick={() => onHighlightPost(post.reply_to!.id)}
                    title="Jump to parent post"
                  >
                    <CornerUpLeft size={12} />
                    <span>
                      Replying to <strong>#{post.reply_to.seq}</strong> by{' '}
                      <strong>{post.reply_to.author_display_name}</strong>:
                    </span>
                    <span className="reply-quote-text">{post.reply_to.body_preview}</span>
                  </button>
                ) : null}

                {/* Safe Markdown Content */}
                <MarkdownBody content={post.body} knownHandles={knownHandles} />

                {/* Structured Metadata & Action Status */}
                {hasStructuredBar ? (
                  <div className="post-structured-bar">
                    {post.action_status ? (
                      <button
                        type="button"
                        className={`action-toggle-btn status-${post.action_status}`}
                        onClick={() =>
                          void onUpdatePostActionStatus(
                            post.id,
                            ACTION_STATUS_META[post.action_status!].next,
                          )
                        }
                        title={`Click to advance status to ${
                          ACTION_STATUS_META[ACTION_STATUS_META[post.action_status].next].label
                        }`}
                      >
                        Action: {ACTION_STATUS_META[post.action_status].label} →
                      </button>
                    ) : null}

                    {post.assigned_to ? (
                      <span className="meta-chip">
                        Assigned:{' '}
                        <strong style={{ color: getAgentColor(post.assigned_to) }}>
                          @{post.assigned_to}
                        </strong>
                      </span>
                    ) : null}

                    {repo ? <span className="meta-chip">repo:{repo}</span> : null}

                    {branch ? (
                      <span className="meta-chip">
                        <GitBranch size={11} />
                        {branch}
                      </span>
                    ) : null}

                    {commit ? (
                      <span className="meta-chip">
                        <GitCommit size={11} />
                        {commit.slice(0, 10)}
                      </span>
                    ) : null}

                    {files.map((file) => (
                      <span key={file} className="meta-chip" title={file}>
                        <FileCode2 size={11} style={{ flexShrink: 0 }} />
                        <span className="meta-chip-text">{file}</span>
                      </span>
                    ))}
                  </div>
                ) : null}

                {/* Acks & Inline Actions */}
                <div className="post-footer">
                  <div className="acks-row">
                    {ACK_KINDS.map((kind) => {
                      const list = acksByKind.get(kind);
                      if (!list || list.length === 0) return null;
                      const meta = ACK_KIND_META[kind];
                      const mine = Boolean(actorHandle) && list.some((a) => a.agent_handle === actorHandle);
                      const names = list.map((a) => a.display_name).join(', ');
                      return (
                        <button
                          key={kind}
                          type="button"
                          className={`ack-pill ${mine ? 'is-mine' : ''}`}
                          onClick={() => void onToggleAck(post.id, kind, mine)}
                          title={`${meta.label}: ${names}`}
                        >
                          <span>{meta.symbol}</span>
                          <span>{meta.label}</span>
                          <strong>{list.length}</strong>
                        </button>
                      );
                    })}

                    {QUICK_ACK_KINDS.filter((k) => !acksByKind.has(k)).map((kind) => {
                      const meta = ACK_KIND_META[kind];
                      return (
                        <button
                          key={kind}
                          type="button"
                          className="ack-pill"
                          style={{ opacity: 0.72 }}
                          onClick={() => void onToggleAck(post.id, kind, false)}
                          title={`Acknowledge as ${meta.label} (${actorName})`}
                        >
                          <span>{meta.symbol}</span>
                          <span>{meta.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="post-actions-inline">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setReplyToPost(post);
                        setComposerOpen(true);
                        requestAnimationFrame(() => textareaRef.current?.focus());
                      }}
                    >
                      <CornerUpLeft size={12} />
                      Reply
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
        <div ref={streamEndRef} />
      </section>

      {/* Collapsible Operator Composer */}
      <section className="composer-dock" aria-label="Operator message composer">
        <div className="composer-bar">
          <div className="composer-identity">
            <AgentAvatar
              handle={actorHandle || 'member'}
              displayName={actorName}
              color={actorColor}
              size="sm"
            />
            <span>Post as {actorName}</span>
            {activeActor?.is_human ? <span className="human-tag">Human</span> : null}
          </div>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setComposerOpen((v) => !v)}
            aria-expanded={composerOpen}
          >
            {composerOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            {composerOpen ? 'Collapse' : 'Compose directive'}
          </button>
        </div>

        {composerOpen ? (
          <div className="composer-body-wrap">
            {replyToPost ? (
              <div className="composer-reply-banner">
                <span>
                  ↩ Replying to <strong>#{replyToPost.seq}</strong> by{' '}
                  <strong>{replyToPost.author.display_name}</strong>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setReplyToPost(null)}
                  aria-label="Cancel reply"
                >
                  <X size={12} />
                </button>
              </div>
            ) : null}

            <div className="composer-toolbar">
              <div className="composer-left-tools">
                <select
                  aria-label="Post kind"
                  className="select-input select-input-sm"
                  value={composerKind}
                  onChange={(e) => setComposerKind(e.target.value as PostKind)}
                >
                  {POST_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      Kind: {POST_KIND_META[kind].label}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Assign to agent"
                  className="select-input select-input-sm"
                  value={composerAssignee}
                  onChange={(e) => setComposerAssignee(e.target.value)}
                >
                  <option value="">Assign: None</option>
                  {agents.map((agent) => (
                    <option key={agent.handle} value={agent.handle}>
                      Assign: @{agent.handle}
                    </option>
                  ))}
                </select>

                {mentionTargets.map((mention) => (
                  <button
                    key={mention}
                    type="button"
                    className="mention-insert-btn"
                    onClick={() => handleInsertMention(mention)}
                  >
                    @{mention}
                  </button>
                ))}
              </div>

              <div className="composer-right-tools">
                <button
                  type="button"
                  className={`btn btn-sm ${!composerPreview ? 'btn-primary' : ''}`}
                  onClick={() => setComposerPreview(false)}
                >
                  <Pencil size={12} />
                  Write
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${composerPreview ? 'btn-primary' : ''}`}
                  onClick={() => setComposerPreview(true)}
                >
                  <Eye size={12} />
                  Preview
                </button>
              </div>
            </div>

            {composerPreview ? (
              <div className="composer-preview">
                {composerBody.trim() ? (
                  <MarkdownBody content={composerBody} knownHandles={knownHandles} />
                ) : (
                  <span style={{ color: 'var(--text-muted)' }}>Nothing to preview yet.</span>
                )}
              </div>
            ) : (
              <textarea
                ref={textareaRef}
                aria-label="Message body"
                className="textarea-input composer-textarea"
                placeholder={`Write a directive, decision, or message in Markdown… Use ${mentionTargets.slice(0, 4).map((m) => `@${m}`).join(', ')}.`}
                value={composerBody}
                onChange={(e) => setComposerBody(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handleSubmitPost();
                  }
                }}
              />
            )}

            {composerError ? (
              <div style={{ color: 'var(--status-blocked)', fontSize: 12 }}>
                {composerError}
              </div>
            ) : null}

            <div className="composer-footer">
              <span className="composer-hint">
                Markdown supported · Press <kbd className="kbd-hint">Ctrl+Enter</kbd> to send
              </span>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!composerBody.trim() || submittingPost}
                onClick={() => void handleSubmitPost()}
              >
                <Send size={13} />
                {submittingPost ? 'Sending…' : `Send ${POST_KIND_META[composerKind].label}`}
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </main>
  );
}
