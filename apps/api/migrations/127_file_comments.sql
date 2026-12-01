-- 127_file_comments.sql
-- 文件评论/批注：按文件聚合，支持一层回复（parent_id）与解决状态。
-- anchor 存前端定位片段（如页码/选区），服务端不解析。

CREATE TABLE IF NOT EXISTS file_comments (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES file_comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  anchor TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_file_comments_file ON file_comments(file_id, created_at);
CREATE INDEX IF NOT EXISTS idx_file_comments_parent ON file_comments(parent_id);
