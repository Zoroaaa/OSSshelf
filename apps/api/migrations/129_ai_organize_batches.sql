-- 129_ai_organize_batches.sql
-- AI 文件整理：预览计划落库，执行后逐文件记录移动关系，支持按批次撤销。
-- 只记录移动，不记录重命名（当前策略明确不重命名文件）。
CREATE TABLE IF NOT EXISTS ai_organize_batches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  strategy TEXT NOT NULL,
  scope_folder_id TEXT,
  status TEXT NOT NULL DEFAULT 'preview',
  plan TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  applied_at TEXT,
  reverted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_organize_batches_user ON ai_organize_batches(user_id, created_at);

CREATE TABLE IF NOT EXISTS ai_organize_moves (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  from_parent_id TEXT,
  to_parent_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_organize_moves_batch ON ai_organize_moves(batch_id);
