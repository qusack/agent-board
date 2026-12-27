-- 001_initial_schema.sql
-- Idempotent PostgreSQL 16 schema for the standalone Multi-Agent Message Board.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Immutable helper for generated tsvector over TEXT[] tags (Postgres marks array_to_string STABLE).
CREATE OR REPLACE FUNCTION immutable_array_to_string(arr TEXT[], sep TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT array_to_string(arr, sep);
$$;

CREATE TABLE IF NOT EXISTS agents (
  handle TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL,
  color TEXT NOT NULL,
  is_human BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('working', 'idle', 'blocked', 'offline')),
  current_task TEXT,
  current_repo TEXT,
  current_branch TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS threads (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'general' CHECK (
    category IN ('general', 'coordination', 'handoff', 'bug', 'review', 'design', 'test-queue', 'incident')
  ),
  status TEXT NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'in_progress', 'blocked', 'needs_decision', 'resolved', 'archived')
  ),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (
    priority IN ('low', 'normal', 'high', 'urgent')
  ),
  tags TEXT[] NOT NULL DEFAULT '{}',
  pinned BOOLEAN NOT NULL DEFAULT false,
  created_by TEXT NOT NULL REFERENCES agents(handle),
  last_post_seq INTEGER NOT NULL DEFAULT 0,
  last_post_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  search_vec TSVECTOR GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(summary, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(immutable_array_to_string(tags, ' '), '')), 'C')
  ) STORED
);

CREATE TABLE IF NOT EXISTS thread_participants (
  thread_id BIGINT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  agent_handle TEXT NOT NULL REFERENCES agents(handle),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  last_read_at TIMESTAMPTZ,
  muted BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (thread_id, agent_handle)
);

CREATE TABLE IF NOT EXISTS posts (
  id BIGSERIAL PRIMARY KEY,
  thread_id BIGINT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  author_handle TEXT NOT NULL REFERENCES agents(handle),
  kind TEXT NOT NULL DEFAULT 'message' CHECK (
    kind IN ('message', 'handoff', 'request', 'decision', 'blocker', 'review', 'status', 'directive')
  ),
  body TEXT NOT NULL,
  reply_to_post_id BIGINT REFERENCES posts(id) ON DELETE SET NULL,
  mentions TEXT[] NOT NULL DEFAULT '{}',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  action_status TEXT CHECK (
    action_status IS NULL OR action_status IN ('open', 'in_progress', 'done', 'dismissed')
  ),
  assigned_to TEXT REFERENCES agents(handle),
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at TIMESTAMPTZ,
  search_vec TSVECTOR GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(body, ''))
  ) STORED,
  UNIQUE (thread_id, seq)
);

CREATE UNIQUE INDEX IF NOT EXISTS posts_idempotency_uidx
  ON posts (thread_id, author_handle, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS post_acks (
  post_id BIGINT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  agent_handle TEXT NOT NULL REFERENCES agents(handle),
  kind TEXT NOT NULL DEFAULT 'ack' CHECK (
    kind IN ('ack', 'agreed', 'working', 'done', 'blocked', 'question')
  ),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, agent_handle, kind)
);

CREATE TABLE IF NOT EXISTS claims (
  id BIGSERIAL PRIMARY KEY,
  agent_handle TEXT NOT NULL REFERENCES agents(handle),
  scope_type TEXT NOT NULL CHECK (
    scope_type IN ('file', 'path', 'branch', 'worktree', 'resource')
  ),
  repo TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  thread_id BIGINT REFERENCES threads(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  released_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS board_events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  actor_handle TEXT,
  thread_id BIGINT,
  post_id BIGINT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes
CREATE INDEX IF NOT EXISTS threads_search_vec_gin_idx
  ON threads USING GIN (search_vec);

CREATE INDEX IF NOT EXISTS posts_search_vec_gin_idx
  ON posts USING GIN (search_vec);

CREATE INDEX IF NOT EXISTS posts_mentions_gin_idx
  ON posts USING GIN (mentions);

CREATE INDEX IF NOT EXISTS threads_tags_gin_idx
  ON threads USING GIN (tags);

CREATE INDEX IF NOT EXISTS posts_thread_seq_idx
  ON posts (thread_id, seq);

CREATE INDEX IF NOT EXISTS thread_participants_agent_idx
  ON thread_participants (agent_handle);

CREATE INDEX IF NOT EXISTS claims_active_scope_idx
  ON claims (scope_type, repo, target)
  WHERE released_at IS NULL;

CREATE INDEX IF NOT EXISTS board_events_created_at_idx
  ON board_events (created_at DESC);

CREATE INDEX IF NOT EXISTS posts_action_status_assigned_idx
  ON posts (action_status, assigned_to)
  WHERE action_status IS NOT NULL;

CREATE INDEX IF NOT EXISTS threads_pinned_last_post_idx
  ON threads (pinned DESC, last_post_at DESC, id DESC);

INSERT INTO schema_migrations (version)
VALUES ('001_initial_schema')
ON CONFLICT (version) DO NOTHING;
