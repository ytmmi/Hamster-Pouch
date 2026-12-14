-- AI 助手供应商密钥、会话 IR、结构化锚点与回合回退检查点（全局库，会话与检查点按 repo_id 隔离）

CREATE TABLE IF NOT EXISTS ai_provider_secrets (
  provider_id       TEXT PRIMARY KEY REFERENCES ai_provider_config(id) ON DELETE CASCADE,
  encrypted_key_b64 TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_sessions (
  id                 TEXT PRIMARY KEY,
  repo_id            TEXT NOT NULL,
  title              TEXT NOT NULL,
  anchor_json        TEXT NOT NULL DEFAULT '{}',
  lumisona_tree_json TEXT NOT NULL DEFAULT '[]',
  active_provider_id TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_sessions_repo ON ai_sessions(repo_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_messages (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  turn_index      INTEGER NOT NULL,
  role            TEXT NOT NULL,
  content         TEXT NOT NULL,
  tool_calls_json TEXT,
  tool_call_id    TEXT,
  tool_name       TEXT,
  token_estimate  INTEGER NOT NULL DEFAULT 0,
  is_masked       INTEGER NOT NULL DEFAULT 0,
  masked_summary  TEXT,
  is_compacted    INTEGER NOT NULL DEFAULT 0,
  json_shell      TEXT,
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_session ON ai_messages(session_id, seq ASC);

CREATE TABLE IF NOT EXISTS ai_checkpoints (
  id            TEXT PRIMARY KEY,
  session_id    TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
  repo_id       TEXT NOT NULL,
  turn_index    INTEGER NOT NULL,
  is_initial    INTEGER NOT NULL DEFAULT 0,
  label         TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_checkpoints_session ON ai_checkpoints(session_id, turn_index ASC);
