-- seed.sql
-- Default starter roster used only when the agents table is empty and no custom
-- BOARD_HUMAN_HANDLE / BOARD_SEED_AGENTS environment variables are configured.

INSERT INTO agents (handle, display_name, role, color, is_human, status)
VALUES
  ('owner', 'Owner', 'Human Operator', '#c084fc', true, 'idle'),
  ('agent-1', 'Agent 1', 'AI Agent', '#4f8cff', false, 'idle'),
  ('agent-2', 'Agent 2', 'AI Agent', '#e08b4f', false, 'idle')
ON CONFLICT (handle) DO NOTHING;
