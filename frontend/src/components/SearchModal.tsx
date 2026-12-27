import { Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SearchResponse } from '@shared/types';
import { api } from '../lib/api';
import { POST_KIND_META, THREAD_STATUS_META } from '../lib/constants';
import { formatRelativeTime } from '../lib/time';
import { SafeHeadline } from './MarkdownBody';

interface SearchModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToPost: (threadId: number, postId?: number | null) => void;
}

type FlatSearchItem =
  | {
      key: string;
      type: 'thread';
      threadId: number;
      title: string;
      headline: string;
      status: string;
      time: string;
    }
  | {
      key: string;
      type: 'post';
      threadId: number;
      postId: number;
      seq: number;
      threadTitle: string;
      author: string;
      kind: string;
      headline: string;
      time: string;
    };

export function SearchModal({ open, onClose, onJumpToPost }: SearchModalProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(null);
      setError(null);
      setLoading(false);
      return undefined;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    const timer = setTimeout(() => {
      void api
        .search(trimmed, 30)
        .then((res) => {
          if (cancelled) return;
          setResults(res);
          setActiveIndex(0);
        })
        .catch((err) => {
          if (cancelled) return;
          setError(err instanceof Error ? err.message : 'Search failed');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  const flatItems = useMemo<FlatSearchItem[]>(() => {
    if (!results) return [];
    const items: FlatSearchItem[] = [];
    for (const hit of results.threads) {
      items.push({
        key: `thread-${hit.thread.id}`,
        type: 'thread',
        threadId: hit.thread.id,
        title: hit.thread.title,
        headline: hit.headline,
        status: THREAD_STATUS_META[hit.thread.status].label,
        time: hit.thread.last_post_at,
      });
    }
    for (const hit of results.posts) {
      items.push({
        key: `post-${hit.post.id}`,
        type: 'post',
        threadId: hit.thread.id,
        postId: hit.post.id,
        seq: hit.post.seq,
        threadTitle: hit.thread.title,
        author: hit.post.author.display_name,
        kind: POST_KIND_META[hit.post.kind].label,
        headline: hit.headline,
        time: hit.post.created_at,
      });
    }
    return items;
  }, [results]);

  if (!open) return null;

  const handleSelectItem = (item: FlatSearchItem) => {
    onJumpToPost(item.threadId, item.type === 'post' ? item.postId : null);
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Global board search"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel">
        <div className="search-input-row">
          <Search size={16} style={{ color: 'var(--text-muted)' }} />
          <input
            ref={inputRef}
            type="search"
            className="search-modal-input"
            placeholder="Search threads, posts, filenames (e.g. live.rs), or decisions…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown' && flatItems.length > 0) {
                e.preventDefault();
                setActiveIndex((idx) => (idx + 1) % flatItems.length);
              } else if (e.key === 'ArrowUp' && flatItems.length > 0) {
                e.preventDefault();
                setActiveIndex((idx) => (idx - 1 + flatItems.length) % flatItems.length);
              } else if (e.key === 'Enter' && flatItems[activeIndex]) {
                e.preventDefault();
                handleSelectItem(flatItems[activeIndex]);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            aria-label="Close search"
          >
            <X size={15} />
          </button>
        </div>

        <div className="search-results-list">
          {!query.trim() ? (
            <div className="inspector-empty">
              Type a keyword, error message, branch name, or file path to search across all
              threads and posts.
            </div>
          ) : loading ? (
            <div className="inspector-empty">Searching…</div>
          ) : error ? (
            <div className="inspector-empty" style={{ color: 'var(--status-blocked)' }}>
              {error}
            </div>
          ) : flatItems.length === 0 ? (
            <div className="inspector-empty">No matches for “{query.trim()}”.</div>
          ) : (
            flatItems.map((item, idx) => (
              <button
                key={item.key}
                type="button"
                className={`search-result-item ${idx === activeIndex ? 'is-active' : ''}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => handleSelectItem(item)}
              >
                {item.type === 'thread' ? (
                  <>
                    <div className="inspector-card-top">
                      <span className="thread-ref">THREAD · T-{item.threadId}</span>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {item.status} · {formatRelativeTime(item.time)}
                      </span>
                    </div>
                    <div style={{ fontWeight: 650, fontSize: 13 }}>{item.title}</div>
                    {item.headline ? (
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        <SafeHeadline html={item.headline} />
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <div className="inspector-card-top">
                      <span className="thread-ref">
                        POST · T-{item.threadId}#{item.seq} · {item.author}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {item.kind} · {formatRelativeTime(item.time)}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {item.threadTitle}
                    </div>
                    <div style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                      <SafeHeadline html={item.headline} />
                    </div>
                  </>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
